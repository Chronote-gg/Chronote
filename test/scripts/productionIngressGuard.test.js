/** @jest-environment node */
import { expect, jest, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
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

function resource(before, after = before) {
  return { before, after, actions: ["no-op"] };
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
    "aws_ecs_service.app_service": resource({
      task_definition: revision,
      desired_count: 1,
    }),
  };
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

test("off can follow prepare only after DNS already points to the working ALB", () => {
  const f = example("off");
  expect(f.check).toThrow();
  expect(f.probe).not.toHaveBeenCalled();
  const route = f.changes[recordAddr];
  route.before = route.after;
  f.live.AliasTarget = { DNSName: host, HostedZoneId: "ZALB" };
  f.check();
  expect(f.probe).toHaveBeenCalledWith(host);
  f.service.loadBalancers = [];
  expect(f.check).toThrow();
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
    if (stage === "retire") {
      expect(f.check).toThrow();
      f.service.loadBalancers = [];
    }
    f.check();
    f.live.AliasTarget.DNSName = "other.test";
    expect(f.check).toThrow();
    f.live.AliasTarget.DNSName = cloud;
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

test.each([
  ["sensitive\\n200", false],
  ['{"status":"healthy"}\n301', false],
  ['{"status":"healthy"}\n200', true],
])(
  "the command keeps the approved HTTPS Host, verifies status and suppresses plan contents, case %#",
  (body, ok) => {
    const f = example();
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
    expect(JSON.stringify(error.mock.calls)).not.toMatch(
      /sensitive|https:|meeting-notes/,
    );
  },
);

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
