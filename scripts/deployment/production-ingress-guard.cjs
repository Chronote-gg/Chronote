"use strict";

// Run on the saved production plan, both before storage and immediately before
// Apply. Terraform ignores the live ECS binding and HTTPS listener weights.
const { execFileSync } = require("node:child_process");
const API = "api.chronote.gg";
const BOT = "meeting-notes-prod-bot";
const ALB = "meeting-notes-prod-api";
const REGION = "us-east-1";

function verify(condition) {
  if (!condition) throw new Error("Unsafe production ingress transition");
}

function one(items) {
  verify(Array.isArray(items) && items.length === 1);
  return items[0];
}

function dns(name) {
  return name.toLowerCase().replace(/\.$/, "");
}

function alias(record, name, zone) {
  const target = one(record.alias);
  verify(dns(record.name) === API && record.type === "A");
  verify(dns(target.name) === dns(name) && target.zone_id === zone);
}

function verifyZone(aws, record) {
  const id = record.zone_id;
  verify(/^Z[A-Z0-9]+$/.test(id));
  const { HostedZone } = aws("route53", "get-hosted-zone", { Id: id });
  verify(
    HostedZone.Id === "/hostedzone/" + id &&
      HostedZone.Config.PrivateZone === false,
  );
  verify(dns(HostedZone.Name) === "chronote.gg");
  const { ResourceRecordSets } = aws("route53", "list-resource-record-sets", {
    HostedZoneId: id,
    StartRecordName: API,
    StartRecordType: "A",
  });
  const live = ResourceRecordSets[0];
  verify(dns(live.Name) === API && live.Type === "A" && !live.SetIdentifier);
  alias(record, live.AliasTarget.DNSName, live.AliasTarget.HostedZoneId);
}

// Route stability and service stability are different. A count update requires
// one completed deployment. Only an untouched service may overlap during drain.
function keepsServingRoute(changes, stage) {
  const route = changes["aws_route53_record.api_alias[0]"];
  const edge = changes["aws_cloudfront_distribution.production_tunnel_api[0]"];
  const alb = changes["aws_lb.api_alb[0]"];
  if (stage === "retire" ? alb : !alb) return false;
  if (one(edge.actions) !== (stage === "off" ? "delete" : "no-op"))
    return false;
  if (one(route.actions) !== "no-op") return false;
  const previous = one(route.before.alias);
  alias(route.after, previous.name, previous.zone_id);
  return Object.entries(changes).every(
    ([address, change]) =>
      !/^aws_lb(?:_listener|_target_group)?\.api_/.test(address) ||
      one(change.actions) === "no-op",
  );
}

function checkBinding(planned, live) {
  verify(Array.isArray(planned) && planned.length === live.length);
  if (planned.length === 0) return;
  const binding = one(live);
  const expected = one(planned);
  verify(
    binding.containerName === expected.container_name &&
      binding.containerPort === expected.container_port &&
      binding.targetGroupArn === expected.target_group_arn,
  );
}

function verifyCount(live, { before, after, actions }, allowScale) {
  verify(live.desiredCount === before.desired_count);
  if (after.desired_count === live.desiredCount) return;
  verify(allowScale && one(actions) === "update");
  verify(Number.isSafeInteger(after.desired_count) && after.desired_count > 0);
}

function verifyService(aws, account, service, { stableRoute, stage }) {
  const allowOverlap = stableRoute && one(service.actions) === "no-op";
  // The off recovery path removes a parallel edge. Never scale during it.
  const allowScale = stableRoute && stage !== "off";
  const cluster = BOT + "-cluster";
  const name = BOT + "-service";
  const result = aws("ecs", "describe-services", { cluster, services: [name] });
  const live = one(result.services);
  const primary = one(
    live.deployments.filter((item) => item.status === "PRIMARY"),
  );
  verify(
    live.serviceArn ===
      `arn:aws:ecs:${REGION}:${account}:service/${cluster}/${name}`,
  );
  verify(live.status === "ACTIVE" && live.desiredCount > 0);
  verify(live.runningCount >= live.desiredCount);
  verify(primary.taskDefinition === live.taskDefinition);
  verifyCount(live, service, allowScale);
  for (const planned of [service.before, service.after]) {
    verify(live.taskDefinition === planned.task_definition);
    checkBinding(planned.load_balancer, live.loadBalancers);
  }
  if (!allowOverlap) {
    verify(live.runningCount === live.desiredCount && live.pendingCount === 0);
    verify(one(live.deployments).rolloutState === "COMPLETED");
  }
  return { live, allowOverlap };
}

function unchanged(change, arn) {
  verify(
    one(change.actions) === "no-op" &&
      change.before.arn === arn &&
      change.after.arn === arn,
  );
}

function rollbackBalancer(aws, prefix, change) {
  const lb = one(
    aws("elbv2", "describe-load-balancers", { Names: [ALB] }).LoadBalancers,
  );
  verify(
    lb.LoadBalancerName === ALB &&
      lb.Type === "application" &&
      lb.Scheme === "internet-facing",
  );
  verify(
    lb.State.Code === "active" &&
      lb.LoadBalancerArn.startsWith(prefix + "loadbalancer/app/" + ALB + "/"),
  );
  verify(
    /^meeting-notes-prod-api-\d+\.us-east-1\.elb\.amazonaws\.com$/.test(
      dns(lb.DNSName),
    ),
  );
  unchanged(change, lb.LoadBalancerArn);
  return lb;
}

function boundTarget(prefix, changes, service) {
  const binding = one(service.loadBalancers);
  verify(binding.containerName === BOT && binding.containerPort === 3001);
  const target = binding.targetGroupArn;
  const spare = target.startsWith(prefix + "targetgroup/" + ALB + "-spare/");
  verify(spare || target.startsWith(prefix + "targetgroup/" + ALB + "-tg/"));
  unchanged(
    changes[
      spare
        ? "aws_lb_target_group.api_spare_tg[0]"
        : "aws_lb_target_group.api_tg[0]"
    ],
    target,
  );
  return target;
}

function verifyListener(aws, changes, lb, target) {
  const { Listeners } = aws("elbv2", "describe-listeners", {
    LoadBalancerArn: lb.LoadBalancerArn,
  });
  const listener = one(Listeners.filter((item) => item.Port === 443));
  verify(
    listener.Protocol === "HTTPS" &&
      listener.LoadBalancerArn === lb.LoadBalancerArn,
  );
  unchanged(changes["aws_lb_listener.api_https[0]"], listener.ListenerArn);
  const action = one(listener.DefaultActions);
  verify(action.Type === "forward");
  const active = one(
    action.ForwardConfig.TargetGroups.filter((group) => group.Weight > 0),
  );
  verify(active.TargetGroupArn === target);
}

function verifyTargets(aws, target, service, allowOverlap) {
  const { TargetHealthDescriptions } = aws("elbv2", "describe-target-health", {
    TargetGroupArn: target,
  });
  if (!allowOverlap)
    verify(TargetHealthDescriptions.length === service.desiredCount);
  verify(TargetHealthDescriptions.every((item) => item.Target.Port === 3001));
  const healthy = TargetHealthDescriptions.filter(
    (item) => item.TargetHealth.State === "healthy",
  );
  verify(healthy.length >= service.desiredCount);
}

function verifyPreviousRoute(account, stage, before, edge, alb) {
  verify(
    edge.arn === `arn:aws:cloudfront::${account}:distribution/${edge.id}` &&
      edge.aliases.includes(API),
  );
  if (dns(one(before.alias).name) === dns(edge.domain_name)) {
    // Direct off would delete the previous edge while clients still resolve it.
    verify(stage !== "off");
    alias(before, edge.domain_name, edge.hosted_zone_id);
  } else {
    verify(stage !== "retire");
    alias(before, alb.before.dns_name, alb.before.zone_id);
  }
}

function verifyProductionIngress(
  plan,
  account,
  aws,
  probe,
  checking = () => {},
) {
  const changes = Object.fromEntries(
    plan.resource_changes.map((r) => [r.address, r.change]),
  );
  // Terraform 1.17.1 includes defaulted variables in the saved plan. Never
  // infer "off" when the plan is missing its routing decision.
  checking("stage");
  const stage = plan.variables?.PRODUCTION_TUNNEL_STAGE?.value;
  verify(["off", "prepare", "serve", "retire"].includes(stage));
  checking("alias");
  const edge =
    changes["aws_cloudfront_distribution.production_tunnel_api[0]"]?.before;
  const route = changes["aws_route53_record.api_alias[0]"];
  const alb = changes["aws_lb.api_alb[0]"];
  // No existing tunnel and no edge alias: initial bootstrap or the original ALB.
  if (!edge && ["off", "prepare"].includes(stage)) {
    if (route?.before)
      alias(route.before, alb.before.dns_name, alb.before.zone_id);
    return;
  }
  verify(
    /^\d{12}$/.test(account) &&
      edge &&
      route.before.zone_id === route.after.zone_id,
  );
  verifyPreviousRoute(account, stage, route.before, edge, alb);
  checking("zone");
  verifyZone(aws, route.before);
  checking("plan");
  const stableRoute = keepsServingRoute(changes, stage);
  checking("service");
  const { live, allowOverlap } = verifyService(
    aws,
    account,
    changes["aws_ecs_service.app_service"],
    { stableRoute, stage },
  );
  if (stage === "serve" || stage === "retire") {
    checking("alias");
    alias(route.after, edge.domain_name, edge.hosted_zone_id);
    if (stage === "retire") {
      checking("binding");
      verify(live.loadBalancers.length === 0);
    }
    return;
  }
  verify(stage === "prepare" || stage === "off");
  const prefix = `arn:aws:elasticloadbalancing:${REGION}:${account}:`;
  checking("balancer");
  const lb = rollbackBalancer(aws, prefix, alb);
  checking("alias");
  alias(route.after, lb.DNSName, lb.CanonicalHostedZoneId);
  checking("binding");
  const target = boundTarget(prefix, changes, live);
  checking("listener");
  verifyListener(aws, changes, lb, target);
  checking("target-health");
  verifyTargets(aws, target, live, allowOverlap);
  checking("probe");
  verify(probe(dns(lb.DNSName)));
}

function readJson(command, args) {
  return JSON.parse(
    execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 90000,
      maxBuffer: 128 * 1024 * 1024,
    }),
  );
}

function readAws(service, operation, params) {
  return readJson("aws", [
    service,
    operation,
    "--region",
    REGION,
    "--cli-input-json",
    JSON.stringify(params),
    "--output",
    "json",
    "--no-cli-pager",
    "--no-paginate",
  ]);
}

function probeHealth(host) {
  // Only the validated live ALB can be used here. Keep API Host, SNI and
  // chain verification. Do not follow redirects or print the response body.
  const result = execFileSync(
    "curl",
    [
      "--disable",
      "--noproxy",
      "*",
      "--silent",
      "--max-time",
      "5",
      "--connect-to",
      API + ":443:" + host + ":443",
      "--write-out",
      "\\n%{http_code}",
      "https://" + API + "/health",
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 7000,
      maxBuffer: 16384,
    },
  );
  return (
    result.endsWith("\n200") &&
    JSON.parse(result.slice(0, -4)).status === "healthy"
  );
}

if (require.main === module) {
  // Only fixed phase names may reach the log, even if a CLI throws.
  let phase = "plan";
  try {
    const plan = readJson("terraform", [
      "-chdir=_infra",
      "show",
      "-json",
      "tfplan",
    ]);
    verifyProductionIngress(
      plan,
      process.env.EXPECTED_ACCOUNT_ID,
      readAws,
      probeHealth,
      (name) => {
        phase = name;
      },
    );
  } catch {
    // Even an exception from terraform show may contain secrets.
    console.error(
      `Production ingress check failed (${phase}). Check the saved plan and live route before retrying.`,
    );
    process.exitCode = 1;
  }
}
module.exports = { verifyProductionIngress };
