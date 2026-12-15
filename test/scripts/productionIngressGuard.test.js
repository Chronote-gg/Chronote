/** @jest-environment node */
import { expect, jest, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";
import { verifyProductionIngress } from "../../scripts/deployment/production-ingress-guard.cjs";

const account = "123456789012";
const api = "api.chronote.gg";
const variant = "meeting-notes-prod-api";
const bot = "meeting-notes-prod-bot";
const ecs = "arn:aws:ecs:us-east-1:" + account + ":";
const elb = "arn:aws:elasticloadbalancing:us-east-1:" + account + ":";
const host = variant + "-123456789.us-east-1.elb.amazonaws.com";
const cloud = "example.cloudfront.net";
const lbArn = elb + "loadbalancer/app/" + variant + "/123456789abcdef0";
const listener =
  elb + "listener/app/" + variant + "/123456789abcdef0/123456789abcdef0";
const revision = ecs + "task-definition/" + bot + "-task:7";
const edgeAddr = "aws_cloudfront_distribution.production_tunnel_api[0]";
const recordAddr = "aws_route53_record.api_alias[0]";
const albAddr = "aws_lb.api_alb[0]";
const serviceAddr = "aws_ecs_service.app_service";

function resource(before, after = before) {
  return { before, after, actions: [before === after ? "no-op" : "update"] };
}
function record(name, zone_id) {
  return {
    name: api,
    type: "A",
    zone_id: "ZPUBLIC",
    alias: [{ name, zone_id }],
  };
}
function example(stage = "prepare", spare = false) {
  const target =
    elb +
    "targetgroup/" +
    variant +
    (spare ? "-spare/" : "-tg/") +
    "abc1234567890123";
  const edge = record(cloud, "ZEDGE");
  const alb = record(host, "ZALB");
  const changes = {
    [edgeAddr]: resource({
      id: "TEST",
      arn: "arn:aws:cloudfront::" + account + ":distribution/TEST",
      domain_name: cloud,
      hosted_zone_id: "ZEDGE",
      aliases: [api],
    }),
    [recordAddr]: resource(
      edge,
      stage === "prepare" || stage === "off" ? alb : edge,
    ),
    [albAddr]: resource({ arn: lbArn, dns_name: host, zone_id: "ZALB" }),
    "aws_lb_listener.api_https[0]": resource({ arn: listener }),
    [spare
      ? "aws_lb_target_group.api_spare_tg[0]"
      : "aws_lb_target_group.api_tg[0]"]: resource({ arn: target }),
    [serviceAddr]: resource({
      task_definition: revision,
      desired_count: 1,
      load_balancer:
        stage === "retire"
          ? []
          : [
              {
                container_name: bot,
                container_port: 3001,
                target_group_arn: target,
              },
            ],
    }),
  };
  if (stage === "off") changes[edgeAddr].actions = ["delete"];
  const service = {
    serviceArn: ecs + "service/" + bot + "-cluster/" + bot + "-service",
    taskDefinition: revision,
    status: "ACTIVE",
    desiredCount: 1,
    runningCount: 1,
    pendingCount: 0,
    deployments: [
      {
        status: "PRIMARY",
        rolloutState: "COMPLETED",
        taskDefinition: revision,
      },
    ],
    loadBalancers: [
      { containerName: bot, containerPort: 3001, targetGroupArn: target },
    ],
  };
  const zone = {
    Id: "/hostedzone/ZPUBLIC",
    Name: "chronote.gg.",
    Config: { PrivateZone: false },
  };
  const live = {
    Name: api + ".",
    Type: "A",
    AliasTarget: { DNSName: cloud + ".", HostedZoneId: "ZEDGE" },
  };
  const lb = {
    LoadBalancerArn: lbArn,
    LoadBalancerName: variant,
    Type: "application",
    Scheme: "internet-facing",
    State: { Code: "active" },
    DNSName: host,
    CanonicalHostedZoneId: "ZALB",
  };
  const weights = [
    { TargetGroupArn: target, Weight: 100 },
    { TargetGroupArn: "other", Weight: 0 },
  ];
  const https = {
    Port: 443,
    Protocol: "HTTPS",
    LoadBalancerArn: lbArn,
    ListenerArn: listener,
    DefaultActions: [
      { Type: "forward", ForwardConfig: { TargetGroups: weights } },
    ],
  };
  const health = { Target: { Port: 3001 }, TargetHealth: { State: "healthy" } };
  const results = {
    "describe-services": { services: [service] },
    "get-hosted-zone": { HostedZone: zone },
    "list-resource-record-sets": { ResourceRecordSets: [live] },
    "describe-load-balancers": { LoadBalancers: [lb] },
    "describe-listeners": { Listeners: [https] },
    "describe-target-health": { TargetHealthDescriptions: [health] },
  };
  const aws = jest.fn((_, operation) => results[operation]);
  const probe = jest.fn(() => true);
  const plan = () => ({
    variables: { PRODUCTION_TUNNEL_STAGE: { value: stage } },
    resource_changes: Object.entries(changes).map(([address, change]) => ({
      address,
      change,
    })),
  });
  const check = () => verifyProductionIngress(plan(), account, aws, probe);
  return {
    service,
    zone,
    live,
    lb,
    weights,
    health,
    changes,
    aws,
    probe,
    plan,
    check,
    target,
    results,
  };
}

test("a missing saved stage cannot be mistaken for the default route", () => {
  const f = example("off");
  delete f.changes[edgeAddr];
  const plan = f.plan();
  delete plan.variables.PRODUCTION_TUNNEL_STAGE;
  expect(() => verifyProductionIngress(plan, account, f.aws, f.probe)).toThrow(
    "Unsafe production ingress transition",
  );
  expect(f.aws).not.toHaveBeenCalled();
  expect(f.probe).not.toHaveBeenCalled();
});

test("bootstrap and unchanged ALB-only production need no live ingress reads", () => {
  const f = example("off");
  delete f.changes[edgeAddr];
  const route = f.changes[recordAddr];
  route.before = null;
  f.check();
  route.before = route.after;
  f.check();
  expect(f.aws).not.toHaveBeenCalled();
  expect(f.probe).not.toHaveBeenCalled();
});

test.each([false, true])(
  "rollback verifies active ECS binding and healthy weighted group (spare %s)",
  (spare) => {
    const f = example("prepare", spare);
    f.check();
    expect(f.aws).toHaveBeenCalledWith("elbv2", "describe-target-health", {
      TargetGroupArn: f.target,
    });
    expect(f.probe).toHaveBeenCalledWith(host);
  },
);

function keepAlb(f) {
  const alb = f.changes[recordAddr].after;
  f.changes[recordAddr] = resource(alb);
  f.live.AliasTarget = { DNSName: host, HostedZoneId: "ZALB" };
}

function overlap(f) {
  f.service.runningCount++;
  f.service.deployments[0].rolloutState = "IN_PROGRESS";
  f.service.deployments.push({
    status: "ACTIVE",
    taskDefinition: revision + "0",
  });
}

test("off can follow prepare only after DNS already points to the working ALB", () => {
  const f = example("off");
  expect(f.check).toThrow();
  expect(f.probe).not.toHaveBeenCalled();
  keepAlb(f);
  f.check();
  expect(f.probe).toHaveBeenCalledWith(host);
  f.service.loadBalancers = [];
  expect(f.check).toThrow();
});

test.each(["off", "prepare"])(
  "%s can keep the working ALB while a connector fails and an older task serves",
  (stage) => {
    const f = example(stage);
    keepAlb(f);
    overlap(f);
    f.service.pendingCount = 1;
    const targets =
      f.results["describe-target-health"].TargetHealthDescriptions;
    targets.push({
      Target: { Port: 3001 },
      TargetHealth: { State: "unhealthy" },
    });
    f.check();
    expect(f.probe).toHaveBeenCalledWith(host);
    f.health.TargetHealth.State = "draining";
    expect(f.check).toThrow();
  },
);

test.each([
  ["an ECS update", (f) => (f.changes[serviceAddr].actions = ["update"])],
  ["missing binding", (f) => delete f.changes[serviceAddr].after.load_balancer],
  [
    "a different group",
    (f) =>
      (f.changes[serviceAddr].after.load_balancer[0].target_group_arn =
        "other"),
  ],
  ["a DNS update", (f) => (f.changes[recordAddr].actions = ["update"])],
  ["a failed HTTPS probe", (f) => f.probe.mockReturnValue(false)],
])("recovery during overlap rejects %s", (_, change) => {
  const f = example("off");
  keepAlb(f);
  overlap(f);
  change(f);
  expect(f.check).toThrow();
});

test.each(["serve", "retire"])(
  "unrelated changes can proceed during drain after %s",
  (stage) => {
    const f = example(stage);
    if (stage === "retire") {
      f.service.loadBalancers = [];
      delete f.changes[albAddr];
    }
    overlap(f);
    f.check();
    f.changes[edgeAddr].actions = ["update"];
    expect(f.check).toThrow();
  },
);

function scalePlan(stage = "serve", from = 1, to = 2) {
  const f = example(stage);
  if (stage === "prepare" || stage === "off") keepAlb(f);
  if (stage === "retire") {
    f.service.loadBalancers = [];
    delete f.changes[albAddr];
  }
  const before = { ...f.changes[serviceAddr].before, desired_count: from };
  f.changes[serviceAddr] = resource(before, { ...before, desired_count: to });
  f.service.desiredCount = f.service.runningCount = from;
  return f;
}

test.each(["prepare", "serve", "retire"])(
  "stable %s checks the current capacity before scaling",
  (stage) => {
    const f = scalePlan(stage);
    f.check();
    f.service.desiredCount = f.service.runningCount = 2;
    expect(f.check).toThrow();
  },
);

test("a separate reduction checks the current service before applying", () => {
  const f = scalePlan("retire", 2, 1);
  f.check();
  f.service.runningCount = 1;
  expect(f.check).toThrow();
});

test.each([0, -1, 1.5, null, "2", undefined])(
  "rejects an invalid or unknown target count %p",
  (count) => {
    const f = scalePlan();
    f.changes[serviceAddr].after.desired_count = count;
    expect(f.check).toThrow();
  },
);

test.each([
  ["overlapping tasks", overlap],
  ["pending tasks", (f) => f.service.pendingCount++],
  ["a DNS update", (f) => (f.changes[recordAddr].actions = ["update"])],
  ["an edge update", (f) => (f.changes[edgeAddr].actions = ["update"])],
  ["ALB retirement", (f) => (f.changes[albAddr].actions = ["delete"])],
  [
    "service replacement",
    (f) => (f.changes[serviceAddr].actions = ["delete", "create"]),
  ],
  [
    "a changed revision",
    (f) => (f.changes[serviceAddr].after.task_definition = "new"),
  ],
  [
    "a changed binding",
    (f) => (f.changes[serviceAddr].after.load_balancer = []),
  ],
])("cannot combine a count change with %s", (_, change) => {
  const f = scalePlan();
  change(f);
  expect(f.check).toThrow();
});

test("parallel edge removal cannot scale even when DNS stays on the ALB", () => {
  expect(scalePlan("off").check).toThrow();
});

test("moving DNS back to the ALB still requires a stable deployment", () => {
  const f = example("prepare");
  overlap(f);
  expect(f.check).toThrow();
  expect(f.probe).not.toHaveBeenCalled();
});

test.each([
  ["wrong zone", (f) => (f.zone.Name = "other.test.")],
  ["private zone", (f) => (f.zone.Config.PrivateZone = true)],
  ["changed alias", (f) => (f.live.AliasTarget.DNSName = "wrong.example")],
  ["wrong alias zone", (f) => (f.live.AliasTarget.HostedZoneId = "ZOTHER")],
  ["wrong API", (f) => (f.changes[recordAddr].after.name = "other.test")],
  ["unmanaged prior edge", (f) => delete f.changes[edgeAddr]],
  ["unrelated distribution", (f) => (f.changes[edgeAddr].before.arn = "other")],
  [
    "wrong account",
    (f) => (f.lb.LoadBalancerArn = lbArn.replace(account, "999999999999")),
  ],
  [
    "untrusted probe host",
    (f) => {
      f.lb.DNSName = "other.test";
      f.changes[recordAddr].after.alias[0].name = "other.test";
    },
  ],
  [
    "replacement ALB",
    (f) => (f.changes[albAddr].actions = ["delete", "create"]),
  ],
  ["detached service", (f) => (f.service.loadBalancers = [])],
  [
    "foreign group",
    (f) => (f.service.loadBalancers[0].targetGroupArn = "other"),
  ],
  ["split listener", (f) => (f.weights[1].Weight = 5)],
  ["wrong listener", (f) => (f.weights[0].TargetGroupArn = "other")],
  [
    "empty group",
    (f) => (f.results["describe-target-health"].TargetHealthDescriptions = []),
  ],
  ["unhealthy target", (f) => (f.health.TargetHealth.State = "unhealthy")],
  ["wrong port", (f) => (f.health.Target.Port = 3002)],
])("rejects %s before any direct network probe", (_, change) => {
  const f = example();
  change(f);
  expect(f.check).toThrow();
  expect(f.probe).not.toHaveBeenCalled();
});

test("failed direct HTTPS cannot authorize rollback", () => {
  const f = example();
  f.probe.mockReturnValue(false);
  expect(f.check).toThrow();
  expect(f.probe).toHaveBeenCalledWith(host);
});

test.each(["serve", "retire"])(
  "%s rechecks ECS stability and exact revision at Apply",
  (stage) => {
    const f = example(stage);
    if (stage === "serve") {
      f.changes[recordAddr] = resource(
        record(host, "ZALB"),
        record(cloud, "ZEDGE"),
      );
      f.live.AliasTarget = { DNSName: host, HostedZoneId: "ZALB" };
    } else {
      f.changes[albAddr].actions = ["delete"];
      expect(f.check).toThrow();
      f.service.loadBalancers = [];
    }
    f.check();
    const saved = f.live.AliasTarget.DNSName;
    f.live.AliasTarget.DNSName = "other.test";
    expect(f.check).toThrow();
    f.live.AliasTarget.DNSName = saved;
    const primary = f.service.deployments[0];
    f.service.deployments.push({ ...primary, status: "ACTIVE" });
    expect(f.check).toThrow();
    f.service.deployments.pop();
    primary.rolloutState = "IN_PROGRESS";
    expect(f.check).toThrow();
    primary.rolloutState = "COMPLETED";
    primary.taskDefinition = f.service.taskDefinition = revision + "1";
    expect(f.check).toThrow();
    expect(f.probe).not.toHaveBeenCalled();
  },
);

function runGuard(f, body) {
  const command = readFileSync(
    "scripts/deployment/production-ingress-guard.cjs",
    "utf8",
  );
  const execFileSync = jest.fn((program, args) => {
    if (program === "terraform") return JSON.stringify(f.plan());
    if (program === "aws") return JSON.stringify(f.aws(...args));
    return body;
  });
  const module = {};
  const error = jest.fn();
  const require = Object.assign(() => ({ execFileSync }), { main: module });
  const process = { env: { EXPECTED_ACCOUNT_ID: account } };
  runInNewContext(command, { module, require, process, console: { error } });
  return { execFileSync, process, error };
}

test.each([
  [
    "plan",
    (f) => {
      f.plan = () => {
        throw new Error("private plan contents");
      };
    },
  ],
  ["stage", (f) => (f.plan = () => ({ resource_changes: [] }))],
  [
    "alias",
    (f) => {
      delete f.changes[edgeAddr];
      f.changes[recordAddr].before.alias[0].name = "private";
    },
  ],
  ["zone", (f) => (f.zone.Name = "private")],
  ["service", (f) => (f.service.taskDefinition = "private")],
  ["balancer", (f) => (f.lb.DNSName = "private")],
  ["binding", (f) => delete f.changes["aws_lb_target_group.api_tg[0]"]],
  ["listener", (f) => (f.weights[1].Weight = 5)],
  ["target-health", (f) => (f.health.TargetHealth.State = "private")],
])(
  "the command identifies the %s check without copying input",
  (label, change) => {
    const f = example();
    change(f);
    const { error, process, execFileSync } = runGuard(f);
    expect(process.exitCode).toBe(1);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("(" + label + ")"),
    );
    expect(JSON.stringify(error.mock.calls)).not.toMatch(
      /private|meeting-notes|arn:aws/,
    );
    expect(
      execFileSync.mock.calls.some(([command]) => command === "curl"),
    ).toBe(false);
  },
);

test.each([
  ["sensitive\\n200", false],
  ['{"status":"healthy"}\n301', false],
  ['{"status":"healthy"}\n200', true],
])(
  "the command keeps the approved HTTPS Host, verifies status and suppresses plan contents, case %#",
  (body, ok) => {
    const f = example();
    const { execFileSync, process, error } = runGuard(f, body);
    expect(execFileSync).toHaveBeenLastCalledWith(
      "curl",
      expect.arrayContaining([
        "--connect-to",
        api + ":443:" + host + ":443",
        "https://" + api + "/health",
      ]),
      expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"] }),
    );
    expect(process.exitCode).toBe(ok ? undefined : 1);
    expect(error).toHaveBeenCalledTimes(ok ? 0 : 1);
    if (!ok)
      expect(error).toHaveBeenCalledWith(expect.stringContaining("(probe)"));
    expect(JSON.stringify(error.mock.calls)).not.toMatch(
      /sensitive|https:|meeting-notes/,
    );
  },
);

test("the production ingress guard is unreachable from Sandbox Apply", () => {
  const { jobs } = parse(
    readFileSync(".github/workflows/terraform-apply.yml", "utf8"),
  );
  const callers = Object.keys(jobs).filter((name) =>
    jobs[name].steps?.some((step) =>
      step.run?.includes("production-ingress-guard.cjs"),
    ),
  );
  expect(callers).toEqual(["apply"]);
  expect(jobs.apply.if).toBe("inputs.environment == 'production'");
});

test.each(["plan", "apply"])(
  "production Terraform %s runs fail-closed before storing or applying",
  (action) => {
    const source = readFileSync(
      ".github/workflows/terraform-" + action + ".yml",
      "utf8",
    );
    const guard =
      "node scripts/deployment/production-ingress-guard.cjs || exit 1";
    expect(source).toContain("EXPECTED_ACCOUNT_ID: ${{ vars.AWS_ACCOUNT_ID }}");
    expect(source.indexOf(guard)).toBeGreaterThan(
      source.indexOf("terraform -chdir=_infra init"),
    );
    expect(source.indexOf(guard)).toBeLessThan(
      source.indexOf(
        action === "plan"
          ? "- name: Store plan"
          : "terraform -chdir=_infra apply",
      ),
    );
  },
);
