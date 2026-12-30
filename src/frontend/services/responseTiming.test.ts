import { createTRPCClient, TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../trpc/router";
import { track } from "./analytics";
import { advanceAuthRequestGeneration } from "./authRecovery";
import {
  currentView,
  responseTimingLink,
  startWebTiming,
  timeLiveRequest,
} from "./responseTiming";

jest.mock("./analytics", () => ({ track: jest.fn() }));

beforeEach(() => {
  jest.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test.each([
  ["/portal/", "home"],
  ["/portal/meetings?meetingId=hidden", "meetings"],
  ["/portal/meetings/server-secret/hidden", "meeting"],
  ["/portal/server/server-secret/ask", "ask"],
  ["/portal/ask?conversationId=hidden", "ask"],
  ["/portal/server/server-secret/billing", "billing"],
  ["/portal/server/server-secret/settings", "settings"],
  ["/share/meeting/server-secret/hidden", "public"],
  ["/private/hidden", "other"],
])("classifies %s with a fixed view", (path, view) => {
  window.history.replaceState(null, "", path);
  expect(currentView()).toBe(view);
});

test("captures the dispatch view once, omitting question, URL, input and response", async () => {
  window.history.replaceState(null, "", "/portal/ask?conversationId=hidden");
  const clock = jest.spyOn(performance, "now").mockReturnValue(12);
  const transport: TRPCLink<AppRouter> = () => () =>
    observable((observer) => {
      window.history.replaceState(null, "", "/portal/");
      clock.mockReturnValue(135.7);
      observer.next({ result: { data: { title: "secret" } } });
      observer.complete();
    });
  const client = createTRPCClient<AppRouter>({
    links: [responseTimingLink, transport],
  });
  await client.ask.searchMeetings.query({
    serverId: "private",
    query: "personal question",
  });
  expect(jest.mocked(track).mock.calls).toEqual([
    [
      "response_time_measured",
      {
        layer: "client",
        operation: "ask.searchMeetings",
        view: "ask",
        sample_rate: 0.25,
        event_version: 1,
        outcome: "success",
        duration_ms: 124,
      },
    ],
  ]);
});

test("a skipped query still runs and does not suppress mutation timings", async () => {
  jest.mocked(Math.random).mockReturnValue(0.25);
  const transport: TRPCLink<AppRouter> = () => () =>
    observable((observer) => {
      observer.next({ result: { data: "ok" } });
      observer.complete();
    });
  const client = createTRPCClient<AppRouter>({
    links: [responseTimingLink, transport],
  });
  await expect(client.auth.me.query()).resolves.toBe("ok");
  expect(track).not.toHaveBeenCalled();
  await client.ask.setArchived.mutate({
    serverId: "guild",
    conversationId: "chat",
    archived: true,
  });
  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith(
    "response_time_measured",
    expect.objectContaining({
      operation: "ask.setArchived",
      outcome: "success",
    }),
  );
});

test.each([false, true])(
  "tracks failed and aborted operations separately (aborted %s)",
  async (aborted) => {
    const controller = new AbortController();
    const transport: TRPCLink<AppRouter> = () => () =>
      observable((observer) => {
        if (aborted) controller.abort();
        observer.error(new TRPCClientError("private message"));
      });
    const client = createTRPCClient<AppRouter>({
      links: [responseTimingLink, transport],
    });
    await expect(
      client.auth.me.query(undefined, { signal: controller.signal }),
    ).rejects.toThrow("private message");
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith(
      "response_time_measured",
      expect.objectContaining({
        operation: "auth.me",
        outcome: aborted ? "cancelled" : "error",
      }),
    );
    expect(JSON.stringify(jest.mocked(track).mock.calls)).not.toContain(
      "private message",
    );
  },
);

test("excludes subscriptions and results from a previous user", () => {
  const terminal: TRPCLink<AppRouter> = () => () => observable(() => {});
  const client = createTRPCClient<AppRouter>({
    links: [responseTimingLink, terminal],
  });
  const stream = client.ask.watchRun.subscribe(
    { serverId: "server", conversationId: "chat", runId: "run" },
    { onData: jest.fn() },
  );
  stream.unsubscribe();
  const finish = startWebTiming({
    layer: "journey",
    operation: "meetings.ready",
    view: "home",
  });
  advanceAuthRequestGeneration();
  finish("success");
  expect(track).not.toHaveBeenCalled();
});

test("live controls time every click and preserve responses and failures", async () => {
  jest.mocked(Math.random).mockReturnValue(0.99);
  const result = { status: "ok" };
  const error = new Error("conflict");
  await expect(
    timeLiveRequest("live.status", async () => result),
  ).resolves.toBe(result);
  await expect(
    timeLiveRequest("live.end", async () => {
      throw error;
    }),
  ).rejects.toBe(error);
  expect(
    jest
      .mocked(track)
      .mock.calls.map(([, properties]) => [
        properties?.operation,
        properties?.outcome,
      ]),
  ).toEqual([
    ["live.status", "success"],
    ["live.end", "error"],
  ]);
});

test("an aborted live request is cancelled and preserves the original rejection", async () => {
  const abort = new DOMException("Stopped", "AbortError");
  await expect(
    timeLiveRequest("live.status", () => Promise.reject(abort)),
  ).rejects.toBe(abort);
  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith(
    "response_time_measured",
    expect.objectContaining({ operation: "live.status", outcome: "cancelled" }),
  );
});
