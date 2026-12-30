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

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Math, "random").mockReturnValue(0);
});
afterEach(() => jest.restoreAllMocks());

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
        sample_rate: 0.25,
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

test("the server samples reads before the outcome and keeps mutation errors", async () => {
  jest.mocked(Math.random).mockReturnValue(0.25);
  const caller = httpCaller();
  await expect(caller.auth.me()).resolves.toMatchObject({
    id: getMockUser().id,
  });
  await expect(
    caller.ask.startingContext({ serverId: "" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(captureEvent).not.toHaveBeenCalled();
  await expect(
    caller.ask.setArchived({
      serverId: "",
      conversationId: "",
      archived: true,
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(captureEvent).toHaveBeenCalledTimes(1);
  expect(captureEvent).toHaveBeenCalledWith(
    "response_time_measured",
    expect.objectContaining({
      properties: expect.objectContaining({
        operation: "ask.setArchived",
        outcome: "error",
      }),
    }),
  );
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
