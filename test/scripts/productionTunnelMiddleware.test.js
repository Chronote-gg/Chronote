import { expect, jest, test } from "@jest/globals";
import { EventEmitter } from "node:events";
import process from "node:process";
import { productionTunnel } from "../../src/middleware/productionTunnel";

function run(
  peer,
  viewer = "2001:db8::1",
  host = "chronote-prod-tunnel.basicbit.net",
  path = "/api/example",
  origin = "chronote-prod-tunnel.basicbit.net",
) {
  const req = {
    method: "GET",
    path,
    socket: { remoteAddress: peer },
    headers: {
      host,
      "x-chronote-viewer-ip": viewer,
      "x-forwarded-for": "spoofed, 192.0.2.5",
      "x-forwarded-host": "other.example.test",
      "x-forwarded-proto": "http",
      authorization: "example",
      "stripe-signature": "signature",
      cookie: "session=example",
      "x-csrf-token": "example-token",
      forwarded: "for=spoofed",
    },
  };
  const res = Object.assign(new EventEmitter(), {
    setHeader: jest.fn(),
    sendStatus: jest.fn(),
    end: jest.fn(),
  });
  const next = jest.fn();
  productionTunnel(origin)(req, res, next);
  return { req, res, next };
}

test("tunneled requests preserve auth, CSRF and signatures with the verified viewer address and scheme", () => {
  const { req, res, next } = run("::ffff:127.0.0.1");
  expect(next).toHaveBeenCalledTimes(1);
  expect(req.headers).toEqual({
    host: "api.chronote.gg",
    "x-forwarded-host": "api.chronote.gg",
    "x-forwarded-proto": "https",
    "x-forwarded-for": "2001:db8::1",
    authorization: "example",
    "stripe-signature": "signature",
    cookie: "session=example",
    "x-csrf-token": "example-token",
  });
  expect(res.setHeader).toHaveBeenCalledWith(
    "Cache-Control",
    expect.stringContaining("no-store"),
  );
});

test("only validated connector requests receive the uncached API probe marker", () => {
  const path = "/api/ingress-health";
  const { next, res } = run("127.0.0.1", "192.0.2.1", undefined, path);
  expect(next).not.toHaveBeenCalled();
  expect(res.statusCode).toBe(204);
  expect(res.end).toHaveBeenCalledWith();
  expect(res.setHeader).toHaveBeenCalledWith(
    "X-Chronote-Ingress",
    "production-tunnel",
  );
  expect(res.setHeader).toHaveBeenCalledWith(
    "Cache-Control",
    expect.stringContaining("no-store"),
  );
  const broken = run("127.0.0.1", "", undefined, path);
  expect(broken.res.sendStatus).toHaveBeenCalledWith(403);
  expect(broken.res.setHeader).not.toHaveBeenCalled();
  const alb = run("10.0.2.3", "192.0.2.1", undefined, path);
  expect(alb.next).toHaveBeenCalled();
  expect(alb.res.setHeader).not.toHaveBeenCalled();
});

test("the tunnel accepts exactly the configured origin and refuses missing configuration", () => {
  const origin = "other.example.test";
  const peer = "127.0.0.1";
  expect(
    run(peer, undefined, origin, undefined, origin).next,
  ).toHaveBeenCalled();
  expect(
    run(peer, undefined, undefined, undefined, origin).res.sendStatus,
  ).toHaveBeenCalledWith(403);
  expect(() => productionTunnel(undefined)).toThrow(/origin/i);
  expect(() => productionTunnel("")).toThrow(/origin/i);
});

test("ALB requests cannot select a spoofed tunnel identity", () => {
  const { req, next } = run("10.0.2.3");
  expect(next).toHaveBeenCalledTimes(1);
  expect(req.headers["x-forwarded-for"]).toBe("spoofed, 192.0.2.5");
});

test.each([
  ["client", "chronote-prod-tunnel.basicbit.net"],
  ["192.0.2.4", "unknown.example.test"],
  ["192.0.2.4, 192.0.2.5", "chronote-prod-tunnel.basicbit.net"],
])("rejects unexpected connector headers", (viewer, host) => {
  const { next, res } = run("127.0.0.1", viewer, host);
  expect(next).not.toHaveBeenCalled();
  expect(res.sendStatus).toHaveBeenCalledWith(403);
});

test("the application 5xx signal includes no route, viewer, cookie or payload", () => {
  const { res } = run("127.0.0.1");
  const write = jest.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    res.statusCode = 404;
    res.emit("finish");
    res.statusCode = 503;
    res.emit("finish");
    expect(write.mock.calls).toEqual([
      ['{"ChronoteProductionTunnel":"Origin5xx"}\n'],
    ]);
  } finally {
    write.mockRestore();
  }
});
