"use strict";

const { execFileSync } = require("node:child_process");
const { unmarshall } = require("@aws-sdk/util-dynamodb");
const { awsCli, createDeploy } = require("./deploy.cjs");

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

function createRuntime({ aws, routing, waitReady, now, sleep, log }) {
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

  async function drain() {
    await verifyIdentity();
    let idlePolls = 0;
    await until("two idle worker checks", 160 * 60_000, async () => {
      if (!(await idle(await service()))) {
        idlePolls = 0;
        return false;
      }
      return ++idlePolls === 2;
    });
    const before = await service();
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
    log(
      "Sandbox ECS is at zero and detached. The ALB can now be removed with a reviewed local plan.",
    );
  }

  return { start, drain };
}

async function main(command) {
  if (!["start", "drain"].includes(command))
    throw new Error(
      "Usage: node scripts/deployment/sandbox-runtime.cjs <start|drain>",
    );
  process.env.AWS_REGION = "us-east-1";
  process.env.AWS_DEFAULT_REGION = "us-east-1";
  const deploy = createDeploy({
    aws: awsCli,
    env: {
      ECS_CLUSTER: cluster,
      ECS_SERVICE: serviceName,
      DEPLOYMENT_CONTROL_TABLE: "meeting-notes-sandbox-DeploymentControlTable",
    },
    now: Date.now,
    sleep: pause,
    log: console.log,
  });
  await createRuntime({
    aws: awsCli,
    now: Date.now,
    sleep: pause,
    log: console.log,
    routing() {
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
    waitReady: (release) => deploy.waitReady({ release }),
  })[command]();
}

if (require.main === module)
  main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });

module.exports = { createRuntime };
