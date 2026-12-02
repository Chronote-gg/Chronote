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

function fixture(overrides = {}, tunnel = false, initialReads = 0) {
  let time = 1_000_000;
  let reads = initialReads;
  const svc = {
    status: "ACTIVE",
    serviceArn: "arn:aws:ecs:us-east-1:079358094174:service/sandbox",
    desiredCount: 1,
    runningCount: 1,
    pendingCount: 0,
    taskDefinition: "sandbox:48",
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
            containerDefinitions: tunnel ? [{ name: "cloudflared" }] : [],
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

test("refuses tunnel start if an ALB target is still attached", async () => {
  const { runtime, aws } = fixture({}, true);
  await expect(runtime.start()).rejects.toThrow("detaching");
  expect(
    aws.mock.calls.some(([, operation]) => operation === "update-service"),
  ).toBe(false);
});

test("deployment replacement uses native scaling without the manual parking readiness checks", async () => {
  const { runtime, aws } = fixture({ loadBalancers: [] }, true, 3);
  const defined = {
    taskDefinition: "sandbox:49",
    healthCheckGracePeriodSeconds: 300,
  };
  await runtime.replaceTaskDefinition(defined);
  expect(
    aws.mock.calls.filter(([provider]) => provider === "dynamodb"),
  ).toHaveLength(1);
  expect(aws).toHaveBeenLastCalledWith("ecs", "update-service", {
    taskDefinition: "sandbox:49",
  });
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

test.each([1, 0])(
  "restores the original desired count when ECS rejects the revision switch (%s)",
  async (desiredCount) => {
    const { runtime, aws, svc } = fixture(
      { desiredCount, runningCount: desiredCount, loadBalancers: [] },
      true,
      3,
    );
    const original = aws.getMockImplementation();
    const error = new Error("ECS rejected the replacement");
    aws.mockImplementation(async (provider, operation, input) => {
      if (operation === "update-service" && input.taskDefinition) throw error;
      return original(provider, operation, input);
    });
    await expect(
      runtime.replaceTaskDefinition({ taskDefinition: "sandbox:49" }),
    ).rejects.toBe(error);
    expect(svc.taskDefinition).toBe("sandbox:48");
    expect(svc.desiredCount).toBe(desiredCount);
  },
);

test("restores service if the first observation after scaling to zero fails", async () => {
  const { runtime, aws, svc } = fixture({ loadBalancers: [] }, true, 3);
  const original = aws.getMockImplementation();
  const error = new Error("Transient service read failure");
  aws.mockImplementation(async (provider, operation, input) => {
    const response = await original(provider, operation, input);
    if (operation === "update-service" && input.desiredCount === 0)
      aws.mockRejectedValueOnce(error);
    return response;
  });
  await expect(
    runtime.replaceTaskDefinition({ taskDefinition: "sandbox:49" }),
  ).rejects.toBe(error);
  expect(svc.taskDefinition).toBe("sandbox:48");
  expect(svc.desiredCount).toBe(1);
});

test("an active Sandbox capture refuses replacement before any ECS write", async () => {
  const { runtime, aws, svc } = fixture({ loadBalancers: [] }, true);
  await expect(
    runtime.replaceTaskDefinition({ taskDefinition: "sandbox:49" }),
  ).rejects.toThrow("Sandbox is recording");
  expect(svc.desiredCount).toBe(1);
  expect(
    aws.mock.calls.some(([, operation]) => operation === "update-service"),
  ).toBe(false);
});

test("a task that stays protected after the preflight restores desired count on timeout", async () => {
  const { runtime, aws, svc } = fixture({ loadBalancers: [] }, true, 3);
  const original = aws.getMockImplementation();
  aws.mockImplementation(async (provider, operation, input) => {
    if (operation === "update-service" && input.desiredCount === 0) {
      svc.desiredCount = 0;
      return { service: svc };
    }
    return original(provider, operation, input);
  });
  await expect(
    runtime.replaceTaskDefinition({ taskDefinition: "sandbox:49" }),
  ).rejects.toThrow("Timed out waiting for the service to reach zero tasks");
  expect(svc.desiredCount).toBe(1);
  expect(svc.taskDefinition).toBe("sandbox:48");
  expect(aws.mock.calls.length).toBeLessThan(50);
});
