"use strict";

const { execFileSync } = require("node:child_process");
const { unmarshall } = require("@aws-sdk/util-dynamodb");
const { awsCli, createDeploy, parseArguments } = require("./deploy.cjs");

const cluster = "meeting-notes-sandbox-bot-cluster";
const serviceName = "meeting-notes-sandbox-bot-service";
const account = "079358094174";
const serviceArgs = { cluster, service: serviceName };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function activeTarget(listener) {
  const forward = listener?.DefaultActions?.find(
    (action) => action.Type === "forward",
  );
  const groups = forward?.ForwardConfig?.TargetGroups?.filter(
    ({ Weight }) => Weight > 0,
  );
  if (!groups) return forward?.TargetGroupArn;
  if (groups.length === 1) return groups[0].TargetGroupArn;
}

function createRuntime({ aws, routing, waitReady, probe, now, sleep, log }) {
  async function service() {
    const { services } = await aws("ecs", "describe-services", {
      cluster,
      services: [serviceName],
    });
    const [current] = services ?? [];
    if (
      current?.status !== "ACTIVE" ||
      !current.serviceArn?.startsWith(
        `arn:aws:ecs:us-east-1:${account}:service/`,
      )
    )
      throw new Error("Expected the active Sandbox ECS service");
    return current;
  }

  async function until(label, timeoutMs, observe) {
    const deadline = now() + timeoutMs;
    while (!(await observe())) {
      if (now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
      await sleep(10_000);
    }
  }

  async function verifyIdentity() {
    if ((await aws("sts", "get-caller-identity", {})).Account !== account)
      throw new Error("Use the Sandbox AWS account");
  }

  async function activeRoute() {
    const {
      listener_arn: listener,
      target_group_a: primary,
      target_group_b: spare,
    } = routing();
    const albPrefix = `arn:aws:elasticloadbalancing:us-east-1:${account}:`;
    if (
      !listener?.startsWith(
        albPrefix + "listener/app/meeting-notes-sandbox-",
      ) ||
      !primary?.startsWith(albPrefix + "targetgroup/meeting-notes-sandbox-")
    )
      throw new Error(
        "Restore the Sandbox ALB through a reviewed local plan first",
      );

    const { Listeners } = await aws("elbv2", "describe-listeners", {
      ListenerArns: [listener],
    });
    const target = activeTarget(Listeners?.[0]);
    if (!target || ![primary, spare].includes(target))
      throw new Error(
        "Expected the Sandbox listener to forward to one managed target group",
      );

    return { listener, target };
  }

  async function start() {
    await verifyIdentity();
    const current = await service();
    if (routing().tunnel) {
      await startTunnel(current);
      return;
    }
    const { listener, target } = await activeRoute();
    const bound = current.loadBalancers ?? [];
    const alreadyBound =
      bound.length === 1 && bound[0].targetGroupArn === target;
    if (!alreadyBound && current.desiredCount !== 0)
      throw new Error(
        "Drain the running service before changing its target group",
      );
    if (!alreadyBound || current.desiredCount !== 1) {
      await aws("ecs", "update-service", {
        ...serviceArgs,
        desiredCount: 1,
        healthCheckGracePeriodSeconds: 300,
        ...(alreadyBound
          ? {}
          : {
              loadBalancers: [
                {
                  targetGroupArn: target,
                  containerName: "meeting-notes-sandbox-bot",
                  containerPort: 3001,
                },
              ],
            }),
      });
    }
    await until(
      "ECS and the Sandbox target group to be healthy",
      15 * 60_000,
      async () => {
        const live = await service();
        const { TargetHealthDescriptions: targets } = await aws(
          "elbv2",
          "describe-target-health",
          { TargetGroupArn: target },
        );
        return (
          live.runningCount === 1 &&
          live.pendingCount === 0 &&
          (targets ?? []).some(
            ({ TargetHealth }) => TargetHealth?.State === "healthy",
          )
        );
      },
    );
    await waitReady(Number((await service()).taskDefinition.split(":").at(-1)));
    log(`Current Sandbox deployment listener: ${listener}`);
    log("Sandbox is ready.");
  }

  async function requireConnector(definition, checkAppHealth = false) {
    const { taskDefinition } = await aws("ecs", "describe-task-definition", {
      taskDefinition: definition,
    });
    const containers = taskDefinition?.containerDefinitions ?? [];
    if (!containers.some(({ name }) => name === "cloudflared"))
      throw new Error("Missing Sandbox tunnel connector");
    if (
      checkAppHealth &&
      !containers.some(
        ({ name, essential, healthCheck }) =>
          name === "meeting-notes-sandbox-bot" &&
          essential &&
          healthCheck?.command?.length,
      )
    )
      throw new Error(
        "Apply the reviewed Sandbox app health check before deploying",
      );
  }

  async function startTunnel(current) {
    if (current.loadBalancers?.length)
      throw new Error(
        "Tunnel start requires detaching the Sandbox service from the ALB",
      );
    await requireConnector(current.taskDefinition);
    if (current.desiredCount !== 1)
      await aws("ecs", "update-service", { ...serviceArgs, desiredCount: 1 });
    await until(
      "the Sandbox service to start a task",
      15 * 60_000,
      async () => {
        const live = await service();
        return (
          live.runningCount >= 1 &&
          live.pendingCount === 0 &&
          live.taskDefinition === current.taskDefinition
        );
      },
    );
    await waitReady(Number(current.taskDefinition.split(":").at(-1)));
    await until("a fresh Sandbox tunnel health response", 5 * 60_000, probe);
    log("Sandbox tunnel and worker are ready.");
  }

  async function idle(current) {
    if (current.pendingCount !== 0) return false;
    if (current.runningCount === 0) return true;
    const { taskArns } = await aws("ecs", "list-tasks", {
      cluster,
      serviceName,
      desiredStatus: "RUNNING",
    });
    if (!taskArns?.length || taskArns.length !== current.runningCount)
      return false;
    const { Items } = await aws("dynamodb", "query", {
      TableName: "meeting-notes-sandbox-DeploymentControlTable",
      KeyConditionExpression: "pk = :workers",
      ExpressionAttributeValues: { ":workers": { S: "WORKERS" } },
      ConsistentRead: true,
    });
    const records = (Items ?? []).map((item) => unmarshall(item));
    return taskArns.every((taskArn) =>
      records.some(
        (record) =>
          record.taskArn === taskArn &&
          record.ready === true &&
          record.heartbeatAt >= Math.floor(now() / 1000) - 30 &&
          record.captures === 0 &&
          record.finishing === 0,
      ),
    );
  }

  // A drain can outlive a test session. Do not park a replacement release,
  // including a redeploy of the same task definition.
  function deployment(current) {
    const [active, other] = current.deployments ?? [];
    if (!active?.id || other || active.rolloutState !== "COMPLETED")
      throw new Error(
        "Wait for the Sandbox deployment to finish before parking",
      );
    return active.id;
  }

  async function scaleToZero(expected) {
    const before = await service();
    if (deployment(before) !== expected || before.pendingCount !== 0)
      throw new Error("Sandbox changed during drain. Check with testers first");
    if (before.desiredCount !== 0)
      await aws("ecs", "update-service", {
        ...serviceArgs,
        desiredCount: 0,
      });
    // ECS observes the task's native protection. Never forcibly clear it or
    // stop a task here, including if a capture starts during the final check.
    await until("the service to reach zero tasks", 160 * 60_000, async () => {
      const live = await service();
      return (
        live.desiredCount === 0 &&
        live.runningCount === 0 &&
        live.pendingCount === 0
      );
    });
  }

  async function drain() {
    await verifyIdentity();
    const expected = deployment(await service());
    let idlePolls = 0;
    await until("two idle worker checks", 160 * 60_000, async () => {
      const current = await service();
      if (deployment(current) !== expected)
        throw new Error(
          "Sandbox changed during drain. Check with testers first",
        );
      if (!(await idle(current))) {
        idlePolls = 0;
        return false;
      }
      return ++idlePolls === 2;
    });
    await scaleToZero(expected);
    if ((await service()).loadBalancers?.length)
      await aws("ecs", "update-service", {
        ...serviceArgs,
        loadBalancers: [],
        healthCheckGracePeriodSeconds: 0,
      });
    await until("the service to detach from the ALB", 10 * 60_000, async () => {
      const live = await service();
      return (
        live.desiredCount === 0 &&
        live.runningCount === 0 &&
        live.pendingCount === 0 &&
        !live.loadBalancers?.length
      );
    });
    log("Sandbox is parked with no running or pending ECS tasks.");
  }

  async function replaceTaskDefinition(params) {
    await verifyIdentity();
    if ((await service()).loadBalancers?.length)
      throw new Error("Detach the Sandbox ALB before a tunnel rollout");
    await requireConnector(params.taskDefinition, true);
    const replacement = { ...params, desiredCount: 1 };
    delete replacement.healthCheckGracePeriodSeconds;
    return aws("ecs", "update-service", replacement);
  }

  return {
    start,
    drain,
    replaceTaskDefinition,
    async isCurrentDefinition(definition) {
      return (await service()).taskDefinition === definition;
    },
  };
}

async function runTunnelDeployment({
  command,
  options,
  create,
  runtime,
  output,
}) {
  let rollbackDefinition;
  const deploy = create(async (provider, operation, params) => {
    if (
      provider !== "ecs" ||
      operation !== "update-service" ||
      !params.taskDefinition
    )
      return awsCli(provider, operation, params);
    if (command === "rollback") rollbackDefinition = params.taskDefinition;
    return runtime.replaceTaskDefinition(params);
  });
  try {
    const result = await deploy[command](options);
    if (result !== undefined) output(result);
  } finally {
    // The deploy command reports failure even after an accepted image rollback.
    if (
      rollbackDefinition &&
      (await runtime.isCurrentDefinition(rollbackDefinition))
    )
      await runtime.start();
  }
}

async function main(command, ...argv) {
  const tunnel = process.env.SANDBOX_TUNNEL_MODE === "true";
  if (!["start", "drain", "rollout", "rollback"].includes(command))
    throw new Error(
      "Usage: node scripts/deployment/sandbox-runtime.cjs <start|drain|rollout|rollback>",
    );
  process.env.AWS_REGION = "us-east-1";
  process.env.AWS_DEFAULT_REGION = "us-east-1";
  const output = (value) => console.log(JSON.stringify(value));
  const create = (aws) =>
    createDeploy({
      aws,
      env: {
        ECS_CLUSTER: cluster,
        ECS_SERVICE: serviceName,
        ECS_TASK_FAMILY: "meeting-notes-sandbox-bot-task",
        ENABLE_FINISH_WORKER_VERSIONS:
          process.env.ENABLE_FINISH_WORKER_VERSIONS,
        FINISH_WORKER_VERSIONS: process.env.FINISH_WORKER_VERSIONS,
        SECRETS_PREFIX: "meeting-notes-sandbox",
        DEPLOYMENT_CONTROL_TABLE:
          "meeting-notes-sandbox-DeploymentControlTable",
      },
      now: Date.now,
      sleep: pause,
      log: console.error,
      output,
    });
  const runtime = createRuntime({
    aws: awsCli,
    now: Date.now,
    sleep: pause,
    log: console.error,
    async probe() {
      try {
        const response = await fetch(
          "https://api.sandbox.chronote.gg/health?probe=" + Date.now(),
          {
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          },
        );
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
    routing() {
      if (tunnel) return { tunnel: true };
      const options = {
        encoding: "utf8",
        env: { ...process.env, TF_WORKSPACE: "sandbox" },
      };
      return JSON.parse(
        execFileSync(
          "terraform",
          ["-chdir=_infra", "output", "-json", "deployment_routing"],
          options,
        ),
      );
    },
    waitReady: (release) => create(awsCli).waitReady({ release }),
  });
  if (command === "start" || command === "drain") {
    await runtime[command]();
    return;
  }
  if (!tunnel)
    throw new Error("This rollout command is only for the Sandbox tunnel");
  await runTunnelDeployment({
    command,
    options: parseArguments([command, ...argv]).options,
    create,
    runtime,
    output,
  });
}

if (require.main === module)
  main(...process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { createRuntime, runTunnelDeployment };
