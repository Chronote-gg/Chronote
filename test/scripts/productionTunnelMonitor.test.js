/** @jest-environment node */
import assert from "node:assert/strict";
import { test } from "@jest/globals";
import {
  connectorsHealthy,
  edgeErrors,
  routeHealthy,
} from "../../_infra/lambda/production_tunnel.mjs";

const env = {
  API: "api.example.test",
  EDGE: "edge.example.test",
  ORIGIN: "origin.example.test",
};
const healthy = {
  status: 200,
  body: JSON.stringify({ status: "healthy" }),
  headers: { "x-amz-cf-id": "edge", "cf-cache-status": "DYNAMIC" },
};

const routed = {
  status: 204,
  headers: {
    ...healthy.headers,
    "x-chronote-ingress": "production-tunnel",
    "cache-control": "private, no-store, no-transform",
  },
};

function probeResponse(host, path) {
  if (host === env.ORIGIN) return { status: 403 };
  return path === "/health" ? healthy : routed;
}

test("the shadow check keeps production TLS identity and serving also checks the real DNS record", async () => {
  const destinations = [];
  const fetch = async (host, sni, path) => {
    destinations.push([host, sni, path]);
    return probeResponse(host, path);
  };
  assert.equal(await routeHealthy(env, fetch), true);
  assert.deepEqual(destinations, [
    [env.ORIGIN, env.ORIGIN, "/health"],
    [env.EDGE, env.API, "/health"],
    [env.EDGE, env.API, "/api/ingress-health"],
  ]);
  assert.equal(await routeHealthy({ ...env, ACTIVE: "true" }, fetch), true);
  assert.deepEqual(destinations.slice(-2), [
    [env.API, env.API, "/health"],
    [env.API, env.API, "/api/ingress-health"],
  ]);
});

test("the probe rejects an exposed origin, ALB fallback, cached success and a starting worker", async () => {
  assert.equal(
    await routeHealthy(env, async (host, _sni, path) =>
      host === env.ORIGIN ? healthy : probeResponse(host, path),
    ),
    false,
  );
  for (const response of [
    { ...healthy, headers: {} },
    { ...healthy, headers: { ...healthy.headers, age: "13" } },
    { ...healthy, body: '{"status":"starting"}' },
    { ...healthy, status: 502 },
  ]) {
    assert.equal(
      await routeHealthy(env, async (host, _sni, path) =>
        host === env.EDGE && path === "/health"
          ? response
          : probeResponse(host, path),
      ),
      false,
    );
  }
});

test.each([env.EDGE, env.API])(
  "a good worker cannot mask a broken Express route at %s",
  async (target) => {
    for (const response of [
      { status: 403 },
      healthy,
      {
        ...routed,
        headers: { ...routed.headers, "x-chronote-ingress": "other" },
      },
      { ...routed, headers: { ...routed.headers, "cache-control": "public" } },
      { ...routed, headers: { ...routed.headers, "cf-cache-status": "HIT" } },
    ]) {
      const request = async (host, _sni, path) =>
        host === target && path === "/api/ingress-health"
          ? response
          : probeResponse(host, path);
      assert.equal(
        await routeHealthy({ ...env, ACTIVE: "true" }, request),
        false,
      );
    }
  },
);

test("both generations need healthy connectors after their startup grace", () => {
  const now = Date.now();
  const current = {
    desiredStatus: "RUNNING",
    taskDefinitionArn: "worker:8",
    startedAt: new Date(now - 360_000),
    lastStatus: "RUNNING",
    healthStatus: "HEALTHY",
    containers: [
      {
        name: "production-cloudflared",
        lastStatus: "RUNNING",
        healthStatus: "HEALTHY",
      },
    ],
  };
  const newTask = { ...current, startedAt: new Date(now), containers: [] };
  assert.equal(connectorsHealthy([], now), false);
  assert.equal(connectorsHealthy([newTask], now), false);
  assert.equal(connectorsHealthy([current, newTask], now), true);
  assert.equal(connectorsHealthy([current, newTask], now + 345_000), true);
  assert.equal(connectorsHealthy([current, newTask], now + 360_000), false);
  assert.equal(connectorsHealthy([current, current], now), true);

  const pulling = {
    ...newTask,
    startedAt: undefined,
    createdAt: new Date(now),
  };
  for (const lastStatus of ["PROVISIONING", "PENDING", "ACTIVATING"]) {
    const task = { ...pulling, lastStatus };
    assert.equal(connectorsHealthy([task], now), false);
    assert.equal(connectorsHealthy([current, task], now + 359_999), true);
    assert.equal(connectorsHealthy([current, task], now + 360_000), false);
    for (const createdAt of [undefined, new Date(NaN), new Date(now + 1)]) {
      assert.equal(
        connectorsHealthy([current, { ...task, createdAt }], now),
        false,
      );
    }
  }
  // A real RUNNING task needs its own start time, even with a creation time.
  assert.equal(connectorsHealthy([current, pulling], now), false);
  const started = { ...newTask, createdAt: new Date(now - 360_000) };
  assert.equal(connectorsHealthy([current, started], now + 345_000), true);
  assert.equal(
    connectorsHealthy([current, { ...started, lastStatus: "STOPPING" }], now),
    false,
  );

  const previous = {
    ...current,
    taskDefinitionArn: "worker:7",
    containers: [],
  };
  const closing = { ...previous, desiredStatus: "STOPPED" };
  const pair = [current, previous];
  assert.equal(connectorsHealthy(pair, now), false);
  assert.equal(connectorsHealthy(pair, now, "worker:6"), false);
  assert.equal(connectorsHealthy(pair, now, "worker:7"), true);
  assert.equal(connectorsHealthy([previous], now, "worker:7"), false);
  assert.equal(connectorsHealthy([current, closing], now), true);
  assert.equal(connectorsHealthy([closing], now), false);

  const failed = {
    ...previous,
    containers: [{ name: "production-cloudflared", lastStatus: "STOPPED" }],
  };
  assert.equal(connectorsHealthy([current, failed], now, "worker:7"), false);
  const earlyFailure = { ...failed, startedAt: new Date(now) };
  assert.equal(connectorsHealthy([current, earlyFailure], now), false);
  for (const task of [
    { ...newTask, healthStatus: "UNHEALTHY" },
    {
      ...newTask,
      containers: [{ ...current.containers[0], healthStatus: "UNHEALTHY" }],
    },
  ]) {
    assert.equal(connectorsHealthy([current, task], now), false);
  }
});

test("minute weighting distinguishes bursts from a trickle and refuses missing telemetry", () => {
  const end = Date.now();
  const before = (minutes) => new Date(end - 60_000 * minutes);
  const requests = [
    { Timestamp: before(50), Sum: 4 },
    { Timestamp: before(1), Sum: 100 },
  ];
  const rates = [
    { Timestamp: before(1), Average: 4 },
    { Timestamp: before(50), Average: 25 },
  ];
  assert.deepEqual(edgeErrors(requests, rates, end), {
    EdgeBurst: 4,
    EdgeSustained: 5,
  });
  assert.throws(() => edgeErrors(requests, [], end), /Incomplete/);
  assert.throws(() => edgeErrors(requests, rates, end + 300_000), /Stale/);
});
