/** @jest-environment node */
import { marshall } from "@aws-sdk/util-dynamodb";
import { expect, jest, test } from "@jest/globals";
import {
  createRuntime,
  runTunnelDeployment,
} from "../../scripts/deployment/sandbox-runtime.cjs";

const task = "sandbox-task";
const prefix = "arn:aws:elasticloadbalancing:us-east-1:079358094174:";
const target = prefix + "targetgroup/meeting-notes-sandbox-a/id";
const listener = prefix + "listener/app/meeting-notes-sandbox-api/a/b";

function fixture(overrides = {}, tunnel = false) {
  let time = 1_000_000;
  let reads = 0;
  const svc = {
    status: "ACTIVE",
    serviceArn: "arn:aws:ecs:us-east-1:079358094174:service/sandbox",
    desiredCount: 1,
    runningCount: 1,
    pendingCount: 0,
    taskDefinition: "sandbox:48",
    deployments: [{ id: "deploy-1", rolloutState: "COMPLETED" }],
    loadBalancers: [{ targetGroupArn: target }],
    ...overrides,
  };
  function updateService(input) {
    if (input.desiredCount === 0 && reads < 3)
      throw new Error("Scaled before the capture drained");
    if (input.loadBalancers?.length === 0 && svc.runningCount)
      throw new Error("Detached before the task stopped");
    if (input.desiredCount !== undefined) {
      svc.desiredCount = input.desiredCount;
      svc.runningCount = input.desiredCount;
    }
    if (input.loadBalancers) svc.loadBalancers = input.loadBalancers;
  }
  const aws = jest.fn(async (service, operation, input) => {
    switch (operation) {
      case "get-caller-identity":
        return { Account: "079358094174" };
      case "describe-services":
        return { services: [{ ...svc }] };
      case "describe-task-definition":
        return {
          taskDefinition: {
            containerDefinitions: tunnel
              ? [
                  { name: "cloudflared" },
                  {
                    name: "meeting-notes-sandbox-bot",
                    essential: true,
                    healthCheck: { command: ["CMD", "node"] },
                  },
                ]
              : [],
          },
        };
      case "list-tasks":
        return { taskArns: [task] };
      case "query":
        return {
          Items: [
            marshall({
              taskArn: task,
              ready: true,
              heartbeatAt: Math.floor(time / 1000),
              captures: Number(reads++ === 0),
              finishing: 0,
            }),
          ],
        };
      case "describe-listeners":
        return {
          Listeners: [
            { DefaultActions: [{ Type: "forward", TargetGroupArn: target }] },
          ],
        };
      case "describe-target-health":
        return {
          TargetHealthDescriptions: [{ TargetHealth: { State: "healthy" } }],
        };
      case "update-service":
        updateService(input);
        return { service: svc };
      default:
        throw new Error(`Unexpected ${service} ${operation}`);
    }
  });
  const waitReady = jest.fn();
  const probe = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const runtime = createRuntime({
    probe,
    aws,
    waitReady,
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    routing: () => ({ tunnel, listener_arn: listener, target_group_a: target }),
    log: jest.fn(),
  });
  return { runtime, aws, waitReady, probe, svc };
}

test("drains an active capture, scales to zero, then detaches the target", async () => {
  const { runtime, svc, aws } = fixture();
  await runtime.drain();
  expect(svc).toMatchObject({
    desiredCount: 0,
    runningCount: 0,
    loadBalancers: [],
  });
  expect(
    aws.mock.calls
      .filter(([, operation]) => operation === "update-service")
      .map(([, , input]) => [input.desiredCount, input.loadBalancers]),
  ).toEqual([
    [0, undefined],
    [undefined, []],
  ]);
});

test("parking refuses an active Sandbox rollout without touching the worker", async () => {
  const { runtime, aws } = fixture({
    deployments: [{ id: "deploy-1", rolloutState: "IN_PROGRESS" }],
  });
  await expect(runtime.drain()).rejects.toThrow(
    "Wait for the Sandbox deployment",
  );
  expect(aws.mock.calls.some(([, op]) => op === "update-service")).toBe(false);
});

test("a redeploy after the final idle sample cancels parking", async () => {
  const { runtime, aws, svc } = fixture({ loadBalancers: [] }, true);
  const original = aws.getMockImplementation();
  let checks = 0;
  aws.mockImplementation(async (provider, operation, input) => {
    const result = await original(provider, operation, input);
    if (operation === "query" && ++checks === 3)
      svc.deployments = [{ id: "deploy-2", rolloutState: "COMPLETED" }];
    return result;
  });
  await expect(runtime.drain()).rejects.toThrow("Sandbox changed during drain");
  expect(svc.desiredCount).toBe(1);
  expect(aws.mock.calls.some(([, op]) => op === "update-service")).toBe(false);
});

test("starts the existing task revision against the restored ALB and waits for readiness", async () => {
  const { runtime, svc, waitReady } = fixture({
    desiredCount: 0,
    runningCount: 0,
    loadBalancers: [],
  });
  await runtime.start();
  expect(svc.desiredCount).toBe(1);
  expect(svc.loadBalancers[0].targetGroupArn).toBe(target);
  expect(waitReady).toHaveBeenCalledWith(48);
});

test("refuses another AWS account before accessing the service", async () => {
  const { runtime, aws } = fixture();
  aws.mockResolvedValueOnce({ Account: "123456789012" });
  await expect(runtime.drain()).rejects.toThrow("Use the Sandbox AWS account");
  expect(aws).toHaveBeenCalledTimes(1);
});

test("starts a parked tunnel task and waits for worker and public API", async () => {
  const { runtime, svc, aws, waitReady, probe } = fixture(
    {
      desiredCount: 0,
      runningCount: 0,
      loadBalancers: [],
    },
    true,
  );
  await runtime.start();
  expect(svc.desiredCount).toBe(1);
  expect(svc.loadBalancers).toEqual([]);
  expect(waitReady).toHaveBeenCalledWith(48);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(aws.mock.calls.some(([provider]) => provider === "elbv2")).toBe(false);
});

test("waits for the new worker without waiting for a protected older task to stop", async () => {
  const { runtime, svc, waitReady } = fixture(
    { runningCount: 2, loadBalancers: [] },
    true,
  );
  await runtime.start();
  expect(waitReady).toHaveBeenCalledWith(48);
  expect(svc.runningCount).toBe(2);
});

test("refuses tunnel start if an ALB target is still attached", async () => {
  const { runtime, aws } = fixture({}, true);
  await expect(runtime.start()).rejects.toThrow("detaching");
  expect(
    aws.mock.calls.some(([, operation]) => operation === "update-service"),
  ).toBe(false);
});

test.each([0, 1])(
  "rolls to the new tunnel revision and one desired task in a single ECS write (was %s)",
  async (desiredCount) => {
    const { runtime, aws } = fixture(
      { desiredCount, runningCount: desiredCount, loadBalancers: [] },
      true,
    );
    await runtime.replaceTaskDefinition({
      taskDefinition: "sandbox:49",
      healthCheckGracePeriodSeconds: 300,
    });
    expect(
      aws.mock.calls.filter(([provider]) => provider === "dynamodb"),
    ).toEqual([]);
    expect(
      aws.mock.calls.filter(([, operation]) => operation === "update-service"),
    ).toEqual([
      [
        "ecs",
        "update-service",
        { taskDefinition: "sandbox:49", desiredCount: 1 },
      ],
    ]);
  },
);

test("does not update the service if the candidate has no tunnel connector", async () => {
  const { runtime, aws } = fixture({ loadBalancers: [] });
  await expect(
    runtime.replaceTaskDefinition({ taskDefinition: "sandbox:49" }),
  ).rejects.toThrow("Missing Sandbox tunnel connector");
  expect(
    aws.mock.calls.some(([, operation]) => operation === "update-service"),
  ).toBe(false);
});

test("requires the ECS app health check before a rolling deployment", async () => {
  const { runtime, aws } = fixture({ loadBalancers: [] }, true);
  const original = aws.getMockImplementation();
  aws.mockImplementation(async (provider, operation, input) => {
    if (operation === "describe-task-definition")
      return {
        taskDefinition: { containerDefinitions: [{ name: "cloudflared" }] },
      };
    return original(provider, operation, input);
  });
  await expect(
    runtime.replaceTaskDefinition({ taskDefinition: "sandbox:49" }),
  ).rejects.toThrow("Apply the reviewed Sandbox app health check");
  expect(
    aws.mock.calls.some(([, operation]) => operation === "update-service"),
  ).toBe(false);
});

test("tunnel rollout emits the revision for the workflow JSON output", async () => {
  const result = { revision: 49, previousImage: "old" };
  const output = jest.fn();
  await runTunnelDeployment({
    command: "rollout",
    create: () => ({ rollout: async () => result }),
    output,
  });
  expect(output).toHaveBeenCalledWith(result);
});

test.each([true, false])(
  "only restarts an accepted rollback (%s)",
  async (accepted) => {
    const error = new Error("Rollout remains failed");
    const taskDefinition = "sandbox:50";
    const runtime = {
      replaceTaskDefinition: jest.fn(),
      isCurrentDefinition: jest.fn().mockResolvedValue(accepted),
      start: jest.fn(),
    };
    const create = (aws) => ({
      async rollback() {
        await aws("ecs", "update-service", { taskDefinition });
        throw error;
      },
    });
    await expect(
      runTunnelDeployment({ command: "rollback", create, runtime }),
    ).rejects.toBe(error);
    expect(runtime.isCurrentDefinition).toHaveBeenCalledWith(taskDefinition);
    expect(runtime.start).toHaveBeenCalledTimes(Number(accepted));
  },
);
