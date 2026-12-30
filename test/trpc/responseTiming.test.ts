/** @jest-environment node */
import type { Request, Response } from "express";
import { getMockUser } from "../../src/repositories/mockStore";
import { captureEvent } from "../../src/services/analyticsService";
import { appRouter } from "../../src/trpc/router";
import { timedProcedures } from "../../src/utils/responseTiming";
import { buildCaller } from "../utils/trpcCaller";

jest.mock("../../src/services/analyticsService", () => ({
  captureEvent: jest.fn(),
}));

function httpCaller(dnt?: string, user = getMockUser()) {
  return appRouter.createCaller({
    req: { method: "GET", headers: { dnt } } as Request,
    res: {} as Response,
    user,
  });
}

beforeEach(() => jest.clearAllMocks());

test("all finite procedures have a timing label and subscriptions have none", () => {
  const paths = Object.entries(appRouter._def.procedures)
    .filter(([, procedure]) => procedure._def.type !== "subscription")
    .map(([path]) => path);
  expect(timedProcedures).toEqual(new Set(paths));
});

test("the server records one result per procedure without request or response data", async () => {
  const caller = httpCaller();
  const user = await caller.auth.me();
  await expect(
    caller.ask.startingContext({ serverId: "" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  const expected = (operation: string, outcome: string) => [
    "response_time_measured",
    {
      userId: user?.id,
      properties: {
        event_version: 1,
        layer: "server",
        view: "api",
        operation,
        outcome,
        duration_ms: expect.any(Number),
      },
    },
  ];
  expect(jest.mocked(captureEvent).mock.calls).toEqual([
    expected("auth.me", "success"),
    expected("ask.startingContext", "error"),
  ]);
});

test("DNT, signed-out requests and in-process calls do not create server timings", async () => {
  await httpCaller("1").auth.me();
  await buildCaller().auth.me();
  await appRouter
    .createCaller({
      req: { method: "GET", headers: {} } as Request,
      res: {} as Response,
      user: null,
    })
    .auth.me();
  expect(captureEvent).not.toHaveBeenCalled();
});
