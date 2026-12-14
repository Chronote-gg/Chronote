/** @jest-environment node */
import { expect, jest, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { check } from "../../scripts/deployment/production-tunnel.cjs";
import { requireProductionRoute } from "../../scripts/deployment/production-route.cjs";
import {
  FAMILY,
  NEW_IMAGE,
  harness,
  taskDefinition,
  worker,
} from "./deployHarness.fixture.js";

const connector = {
  name: "production-cloudflared",
  image: "example:template",
  healthCheck: { command: ["CMD", "node", "probe"] },
  secrets: [{ name: "TUNNEL_CRED_CONTENTS", valueFrom: "test-reference" }],
};
const definition = taskDefinition(8, "example:template");
definition.containerDefinitions.push(connector);

test("the viewer function rejects other hosts and replaces spoofed IPs", () => {
  const handler = runInNewContext(
    readFileSync("_infra/functions/production-tunnel-viewer.js", "utf8") +
      "\nhandler",
  );
  const headers = {
    host: { value: "unrelated.example" },
    "x-chronote-viewer-ip": {
      value: "192.0.2.9",
      multiValue: [{ value: "bad" }],
    },
    authorization: { value: "example" },
  };
  const request = { method: "POST", headers, uri: "/mcp" };
  const viewer = { ip: "2001:db8::1" };
  expect(handler({ request, viewer }).statusCode).toBe(403);
  headers.host.value = "api.chronote.gg";
  expect(handler({ request, viewer })).toBe(request);
  expect(headers["x-chronote-viewer-ip"]).toEqual({ value: viewer.ip });
  expect(headers.authorization.value).toBe("example");
});

test("wait starts the connector on the loopback startup signal before registry readiness", async () => {
  const probe = jest
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const pause = jest.fn();
  expect(await check("wait", probe, pause)).toBe(true);
  expect(pause).toHaveBeenCalledTimes(1);
  expect(probe.mock.calls).toEqual([
    ["http://127.0.0.1:3001/internal/connector-start"],
    ["http://127.0.0.1:3001/internal/connector-start"],
  ]);
});

test("later connector failure is reported independently of recording worker health", async () => {
  const probe = jest.fn(async (url) => url === "http://127.0.0.1:3001/health");
  expect(await check("service", probe)).toBe(true);
  expect(probe).toHaveBeenCalledWith("http://127.0.0.1:3001/health", 5000);
  expect(await check("connector", probe)).toBe(false);
  expect(probe).toHaveBeenLastCalledWith("http://127.0.0.1:20241/ready");
  expect(await check("service", async () => false)).toBe(false);
});

test("the connector never advertises an app that fails to start", async () => {
  const clock = jest.spyOn(Date, "now").mockReturnValue(1000);
  try {
    const pause = jest.fn(async () => {
      clock.mockReturnValue(301000);
    });
    expect(await check("wait", async () => false, pause)).toBe(false);
    expect(pause).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test("an unbound production service cannot deploy a revision without the checked connector", () => {
  expect(() =>
    requireProductionRoute(
      {},
      taskDefinition(6, NEW_IMAGE),
      "meeting-notes-prod",
    ),
  ).toThrow(/checked tunnel/);
  expect(() =>
    requireProductionRoute({}, definition, "meeting-notes-prod"),
  ).not.toThrow();
});

test("a rollout pins the connector to the bot image, keeping credential references separate", async () => {
  const h = harness({ definitions: { [FAMILY]: definition } });
  await h.deploy.rollout({ image: NEW_IMAGE });
  const containers = h.named("ecs.register-task-definition")[0].params
    .containerDefinitions;
  expect(containers[0].image).toBe(NEW_IMAGE);
  expect(containers[0].secrets).toBeUndefined();
  expect(containers[2]).toEqual({ ...connector, image: NEW_IMAGE });
});

function connectorRollout(describeTasks) {
  const current = {
    taskArn: "task/current",
    taskDefinitionArn: definition.taskDefinitionArn,
    desiredStatus: "RUNNING",
    lastStatus: "RUNNING",
    group: "service:example-service",
    healthStatus: "HEALTHY",
    containers: [
      { ...connector, lastStatus: "RUNNING", healthStatus: "UNKNOWN" },
    ],
  };
  return harness({
    describeTasks,
    registry: (clock) => [
      worker("new", {
        release: 8,
        taskArn: current.taskArn,
        heartbeatAt: clock / 1000,
      }),
    ],
    definitions: { [FAMILY + ":8"]: definition },
    tasks: [
      current,
      {
        ...current,
        taskArn: "task/previous",
        containers: [{ ...connector, healthStatus: "HEALTHY" }],
      },
    ],
    onSleep: () => {
      current.containers[0].healthStatus = "HEALTHY";
    },
  });
}

test("a ready worker record and a healthy previous connector cannot certify the incoming task", async () => {
  const h = connectorRollout();
  await h.deploy.waitReady({ release: 8 });
  expect(h.named("ecs.describe-tasks")).toHaveLength(2);
  expect(h.named("ecs.describe-tasks")[0].params.tasks).toEqual([
    "task/current",
  ]);
});

test("one failed connector read waits for a fresh heartbeat and task check", async () => {
  const describe = jest.fn().mockRejectedValueOnce(new Error("private detail"));
  const h = connectorRollout(describe);
  describe.mockResolvedValue({ tasks: h.state.tasks });
  await h.deploy.waitReady({ release: 8 });
  expect(describe).toHaveBeenCalledTimes(2);
  expect(h.named("dynamodb.query")).toHaveLength(2);
  expect(h.logs.join(" ")).not.toContain("private detail");
});

test("an unreadable connector never earns readiness and times out", async () => {
  const h = connectorRollout(
    jest.fn().mockRejectedValue(new Error("unavailable")),
  );
  await expect(h.deploy.waitReady({ release: 8 })).rejects.toThrow(
    /No ready worker/,
  );
  expect(h.elapsed()).toBe(15 * 60_000);
});
