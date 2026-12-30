import { act, renderHook } from "@testing-library/react";
import { useAskRun } from "../useAskRun";
import { track } from "../../../services/analytics";

jest.mock("../../../services/analytics", () => ({ track: jest.fn() }));

const completed = {
  conversationId: "conversation",
  conversation: {
    id: "conversation",
    title: "Question",
    summary: "",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  },
  messages: [],
};
const snapshot = {
  runId: "run",
  requestId: "request",
  conversationId: "conversation",
  status: "running",
  question: "Question",
  text: "",
  activity: "Working...",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  result: completed,
};
const start = jest.fn();
const read = jest.fn();
const readByRequest = jest.fn();
const stop = jest.fn();
const unsubscribe = jest.fn();
let receive: (value: typeof snapshot) => void;
let disconnect: () => void;
const subscribe = jest.fn((_input, handlers) => {
  receive = handlers.onData;
  disconnect = handlers.onError;
  return { unsubscribe };
});
jest.mock("../../../services/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        ask: {
          startRun: { mutate: start },
          getRun: { query: read },
          getRunByRequest: { query: readByRequest },
          stopRun: { mutate: stop },
          watchRun: { subscribe },
        },
      },
    }),
  },
}));

beforeEach(() => {
  sessionStorage.clear();
  jest.clearAllMocks();
  start.mockResolvedValue(snapshot);
  stop.mockResolvedValue(snapshot);
});

function renderScopedRun(scope = "server", onStopUnconfirmed?: () => void) {
  return renderHook(
    ({ scope }) =>
      useAskRun(
        { userId: "user", serverId: scope, conversationId: null },
        onStopUnconfirmed,
      ),
    { initialProps: { scope } },
  );
}

type Run = { current: ReturnType<typeof useAskRun> };

async function beginQuestion(result: Run, serverId = "server") {
  let pending: Promise<unknown> = Promise.resolve();
  await act(async () => {
    pending = result.current.mutateAsync({
      serverId,
      question: "Question",
    });
    await Promise.resolve();
  });
  return { pending };
}

async function beginDelayedQuestion(onStopUnconfirmed?: () => void) {
  const first = Promise.withResolvers<typeof snapshot>();
  start.mockReturnValueOnce(first.promise);
  const { result, rerender } = renderScopedRun("server", onStopUnconfirmed);
  const { pending } = await beginQuestion(result);
  return { first, result, rerender, pending, sent: start.mock.calls[0][0] };
}

async function stopDuringStart(result: Run, pending: Promise<unknown>) {
  expect(result.current.canStop).toBe(true);
  const stopped = expect(pending).rejects.toThrow("Answer stopped.");
  await act(async () => {
    await result.current.stop();
    await stopped;
  });
  expect(result.current.isPending).toBe(false);
  expect(result.current.canStop).toBe(false);
  expect(stop).not.toHaveBeenCalled();
}

test("Home measures submit to first text and completion separately, ignoring thinking and repeated chunks", async () => {
  const { result } = renderHook(() =>
    useAskRun({
      userId: "user",
      serverId: "server",
      conversationId: null,
      surface: "home",
    }),
  );
  const { pending } = await beginQuestion(result);
  act(() => receive(snapshot));
  expect(track).not.toHaveBeenCalled();
  act(() => receive({ ...snapshot, text: "A" }));
  act(() => receive({ ...snapshot, text: "An answer" }));
  expect(track).toHaveBeenCalledTimes(1);
  await act(async () => {
    receive({ ...snapshot, status: "completed" });
    await pending;
  });
  expect(jest.mocked(track).mock.calls).toEqual(
    ["ask.firstText", "ask.answer"].map((operation) => [
      "response_time_measured",
      {
        operation,
        layer: "journey",
        event_version: 1,
        view: "home",
        outcome: "success",
        duration_ms: expect.any(Number),
      },
    ]),
  );
});

test("streams answer text and stops the same run independently", async () => {
  const { result } = renderHook(() =>
    useAskRun({ userId: "user", serverId: "server", conversationId: null }),
  );
  expect(result.current.canStop).toBe(false);
  const { pending } = await beginQuestion(result);
  expect(result.current.canStop).toBe(true);
  act(() => receive({ ...snapshot, text: "An answer" }));
  expect(result.current.text).toBe("An answer");
  expect(result.current.isPending).toBe(true);
  await act(async () => {
    await result.current.stop();
  });
  expect(stop).toHaveBeenCalledWith({
    serverId: "server",
    conversationId: "conversation",
    runId: "run",
  });
  await act(async () => {
    receive({ ...snapshot, status: "completed" });
    await expect(pending).resolves.toEqual(completed);
  });
  expect(unsubscribe).toHaveBeenCalled();
  expect(result.current.isPending).toBe(false);
  expect(result.current.canStop).toBe(false);
});

test("stopping during start frees the composer and stops only the late run", async () => {
  const { first, result, pending, sent } = await beginDelayedQuestion();
  const saved = `chronote-ask-run:user:server:${sent.conversationId}`;
  expect(sessionStorage.getItem(saved)).toContain(sent.requestId);
  await stopDuringStart(result, pending);
  expect(
    jest.mocked(track).mock.calls.map(([, properties]) => properties?.outcome),
  ).toEqual(["cancelled", "cancelled"]);
  expect(sessionStorage.getItem(saved)).toBeNull();
  expect(sessionStorage.getItem("chronote-ask-run:user:server:new")).toBeNull();

  const next = await beginQuestion(result);
  expect(start.mock.calls[1][0].requestId).not.toBe(sent.requestId);
  act(() => receive({ ...snapshot, text: "New answer" }));
  await act(async () => {
    first.resolve({ ...snapshot, ...sent, runId: "late", status: "queued" });
  });
  expect(stop).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledWith({
    serverId: "server",
    conversationId: sent.conversationId,
    runId: "late",
  });
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(result.current.text).toBe("New answer");
  expect(result.current.isPending).toBe(true);
  expect(sessionStorage.getItem(saved)).toBeNull();
  await act(async () => {
    receive({ ...snapshot, status: "completed" });
    await next.pending;
  });
});

test("a lost start response after Stop checks the original request without resending", async () => {
  const { first, result, pending, sent } = await beginDelayedQuestion();
  const { conversationId, requestId, serverId } = sent;
  await stopDuringStart(result, pending);
  readByRequest.mockResolvedValueOnce({
    ...snapshot,
    conversationId,
    requestId,
  });
  await act(async () => first.reject(new Error("Lost response")));
  expect(readByRequest).toHaveBeenCalledWith({
    serverId,
    conversationId,
    requestId,
  });
  expect(stop).toHaveBeenCalledWith({
    serverId,
    conversationId,
    runId: snapshot.runId,
  });
  expect(start).toHaveBeenCalledTimes(1);
  expect(subscribe).not.toHaveBeenCalled();
  expect(sessionStorage).toHaveLength(0);
});

test("stopping a question that already finished does not reopen it", async () => {
  const { first, result, pending } = await beginDelayedQuestion();
  await stopDuringStart(result, pending);
  await act(async () => first.resolve({ ...snapshot, status: "completed" }));
  expect(stop).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(result.current.recoveredResult).toBeNull();
  expect(sessionStorage).toHaveLength(0);
});

test.each([false, true])(
  "an unconfirmed stop warns only for the current question (resent: %s)",
  async (resend) => {
    stop.mockRejectedValueOnce(new Error("Connection lost"));
    const unconfirmed = jest.fn();
    const { first, result, pending } = await beginDelayedQuestion(unconfirmed);
    await stopDuringStart(result, pending);
    if (resend) {
      start.mockResolvedValueOnce({ ...snapshot, status: "completed" });
      const next = await beginQuestion(result);
      await next.pending;
    }
    await act(async () => first.resolve(snapshot));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(unconfirmed).toHaveBeenCalledTimes(resend ? 0 : 1);
  },
);

test("switching scopes during start leaves the original question available for recovery", async () => {
  const { first, result, rerender, pending, sent } =
    await beginDelayedQuestion();
  const { conversationId, requestId } = sent;
  rerender({ scope: "other" });
  await act(async () => {
    first.resolve({ ...snapshot, conversationId, requestId });
    await expect(pending).rejects.toHaveProperty("name", "AbortError");
  });
  expect(sessionStorage.getItem("chronote-ask-run:user:server:new")).toBe(
    conversationId,
  );
  expect(
    sessionStorage.getItem(`chronote-ask-run:user:server:${conversationId}`),
  ).toContain(requestId);
  expect(result.current.canStop).toBe(false);
  expect(stop).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

test("uncertain sends retain request and conversation identities on retry", async () => {
  start.mockRejectedValueOnce(new Error("Connection lost"));
  const { result } = renderHook(() =>
    useAskRun({ userId: "user", serverId: "server", conversationId: null }),
  );
  const input = { serverId: "server", question: "Question" };
  await act(async () => {
    await expect(result.current.mutateAsync(input)).rejects.toThrow(
      "Connection lost",
    );
  });
  start.mockResolvedValue({ ...snapshot, status: "completed" });
  await act(async () => {
    await result.current.mutateAsync(input);
  });
  expect(start.mock.calls[0][0]).toEqual(start.mock.calls[1][0]);
  expect(start.mock.calls[0][0].timezone).toBe(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
});

test("stream disconnect reads canonical saved state", async () => {
  read.mockResolvedValue({ ...snapshot, status: "completed" });
  const { result } = renderHook(() =>
    useAskRun({ userId: "user", serverId: "server", conversationId: null }),
  );
  const { pending } = await beginQuestion(result);
  await act(async () => {
    disconnect();
    await pending;
  });
  expect(read).toHaveBeenCalledWith({
    serverId: "server",
    conversationId: "conversation",
    runId: "run",
  });
});

test("scope changes detach old results and clear answer text", async () => {
  const { result, rerender } = renderScopedRun("a");
  const { pending } = await beginQuestion(result, "a");
  const rejected = expect(pending).rejects.toHaveProperty("name", "AbortError");
  rerender({ scope: "b" });
  await rejected;
  act(() => receive({ ...snapshot, text: "Old private text" }));
  expect(result.current.text).toBe("");
  expect(result.current.isPending).toBe(false);
});

const savedRunKey = "chronote-ask-run:user:server:conversation";
async function reloadRun(saved: typeof snapshot) {
  sessionStorage.setItem(
    savedRunKey,
    JSON.stringify({ runId: "run", requestId: "request" }),
  );
  read.mockResolvedValueOnce(saved);
  const { result } = renderHook(() =>
    useAskRun({
      userId: "user",
      serverId: "server",
      conversationId: "conversation",
    }),
  );
  await act(async () => {
    await Promise.resolve();
  });
  return result;
}

test("reload restores an interrupted question without subscribing or resending", async () => {
  const result = await reloadRun({
    ...snapshot,
    question: "What changed?",
    status: "interrupted",
  });
  expect(result.current.isPending).toBe(false);
  expect(result.current.question).toBe("What changed?");
  expect(result.current.recoveryError).toContain("Send again");
  expect(sessionStorage.getItem(savedRunKey)).toBeNull();
  expect(subscribe).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

test("reload resumes the saved identity without sending another question", async () => {
  const result = await reloadRun(snapshot);
  expect(start).not.toHaveBeenCalled();
  expect(result.current.isPending).toBe(true);
  await act(async () => {
    receive({ ...snapshot, status: "completed" });
    await Promise.resolve();
  });
  expect(result.current.recoveredResult).toEqual(completed);
  expect(sessionStorage.getItem(savedRunKey)).toBeNull();
});

test("a resumed follow-up that fails while streaming keeps its thread until the scope changes", async () => {
  sessionStorage.setItem(
    "chronote-ask-run:user:server:new",
    snapshot.conversationId,
  );
  sessionStorage.setItem(
    savedRunKey,
    JSON.stringify({ runId: "run", requestId: "request", followUp: true }),
  );
  read.mockResolvedValueOnce(snapshot);
  const { result, rerender } = renderScopedRun();
  await act(async () => {
    await Promise.resolve();
    receive({ ...snapshot, status: "failed" });
  });
  expect(result.current.recoveryError).toContain("Try again");
  expect(result.current.recoveredConversationId).toBe("conversation");
  expect(sessionStorage.getItem(savedRunKey)).toBeNull();
  expect(start).not.toHaveBeenCalled();
  start.mockResolvedValueOnce({ ...snapshot, status: "completed" });
  const input = { serverId: "server", question: snapshot.question };
  await act(async () => {
    await result.current.mutateAsync(input);
  });
  const retry = start.mock.calls[0][0];
  expect(retry.conversationId).toBe(snapshot.conversationId);
  expect(retry.requestId).not.toBe(snapshot.requestId);
  rerender({ scope: "another" });
  expect(result.current.recoveredConversationId).toBeNull();
  start.mockResolvedValueOnce({ ...snapshot, status: "completed" });
  await act(async () => {
    await result.current.mutateAsync({ ...input, serverId: "another" });
  });
  expect(start.mock.calls[1][0].conversationId).not.toBe(
    snapshot.conversationId,
  );
});

test("signout clears only the signed-in user's saved run identities", () => {
  const { rerender } = renderHook<
    ReturnType<typeof useAskRun>,
    { userId: string | null }
  >(
    ({ userId }) =>
      useAskRun({ userId, serverId: "server", conversationId: null }),
    { initialProps: { userId: "user" } },
  );
  sessionStorage.setItem(
    "chronote-ask-run:user:server:conversation",
    JSON.stringify({ runId: "run" }),
  );
  sessionStorage.setItem(
    "chronote-ask-run:other:server:conversation",
    JSON.stringify({ runId: "other" }),
  );
  rerender({ userId: null });
  expect(
    sessionStorage.getItem("chronote-ask-run:user:server:conversation"),
  ).toBeNull();
  expect(
    sessionStorage.getItem("chronote-ask-run:other:server:conversation"),
  ).not.toBeNull();
});

test("a lost start response followed by reload recovers its original run without a second send", async () => {
  start.mockRejectedValueOnce(new Error("Lost response"));
  const first = renderHook(() =>
    useAskRun({ userId: "user", serverId: "server", conversationId: null }),
  );
  await act(async () => {
    await expect(
      first.result.current.mutateAsync({
        serverId: "server",
        question: "Question",
      }),
    ).rejects.toThrow("Lost response");
  });
  const sent = start.mock.calls[0][0];
  const saved = JSON.parse(
    sessionStorage.getItem(
      `chronote-ask-run:user:server:${sent.conversationId}`,
    ) ?? "{}",
  );
  expect(saved).toEqual({ requestId: sent.requestId, followUp: false });
  first.unmount();
  readByRequest.mockResolvedValue(snapshot);
  const restored = renderHook(() =>
    useAskRun({ userId: "user", serverId: "server", conversationId: null }),
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(readByRequest).toHaveBeenCalledWith({
    serverId: "server",
    conversationId: sent.conversationId,
    requestId: sent.requestId,
  });
  expect(start).toHaveBeenCalledTimes(1);
  await act(async () => {
    receive({ ...snapshot, status: "completed" });
    await Promise.resolve();
  });
  expect(restored.result.current.recoveredResult).toEqual(completed);
});

test("an unknown send after reload keeps the outbound identities for deliberate retry", async () => {
  sessionStorage.setItem(
    "chronote-ask-run:user:server:new",
    "original-conversation",
  );
  sessionStorage.setItem(
    "chronote-ask-run:user:server:original-conversation",
    JSON.stringify({ requestId: "original-request" }),
  );
  readByRequest.mockResolvedValue(null);
  const { result } = renderHook(() =>
    useAskRun({ userId: "user", serverId: "server", conversationId: null }),
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(result.current.recoveryError).toContain(
    "previous send is unconfirmed",
  );
  expect(start).not.toHaveBeenCalled();
  start.mockResolvedValue({ ...snapshot, status: "completed" });
  await act(async () => {
    await result.current.mutateAsync({
      serverId: "server",
      question: "Question",
    });
  });
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      conversationId: "original-conversation",
      requestId: "original-request",
    }),
  );
});

test("a rejected poll from an old scope cannot clear the next run", async () => {
  let rejectOldPoll: (reason: Error) => void = () => undefined;
  read.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectOldPoll = reject;
      }),
  );
  const { result, rerender } = renderScopedRun();
  const old = await beginQuestion(result);
  act(() => disconnect());
  const oldStopped = expect(old.pending).rejects.toHaveProperty(
    "name",
    "AbortError",
  );
  rerender({ scope: "next" });
  await oldStopped;
  const next = await beginQuestion(result, "next");
  act(() =>
    receive({ ...snapshot, text: "New answer", activity: "New run activity" }),
  );
  await act(async () => {
    rejectOldPoll(new Error("Old poll failed"));
    await Promise.resolve();
  });
  const latestText = result.current.text;
  const latestActivity = result.current.activity;
  await act(async () => {
    receive({ ...snapshot, status: "completed" });
    await next.pending;
  });
  expect(latestText).toBe("New answer");
  expect(latestActivity).toBe("New run activity");
});
