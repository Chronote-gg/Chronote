import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { isAskRunActive } from "../../../types/askRun";
import { trpc } from "../../services/trpc";
import { startWebTiming } from "../../services/responseTiming";
import type {
  AskConversation,
  AskMessage,
  AskMeetingSelection,
} from "../../../types/ask";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../trpc/router";

type CompletedAsk = {
  conversationId: string;
  conversation: AskConversation;
  messages: AskMessage[];
};
type Send = {
  serverId: string;
  conversationId?: string;
  question: string;
  contextMeetingIds?: AskMeetingSelection[];
};
type Snapshot = inferRouterOutputs<AppRouter>["ask"]["startRun"];
type Scope = {
  userId: string | null;
  serverId: string | null;
  conversationId: string | null;
  surface?: "home" | "ask";
};
type Address = { serverId: string; conversationId: string; runId: string };
type RequestAddress = {
  serverId: string;
  conversationId: string;
  requestId: string;
};
type RestoredChat = { conversationId: string; followUp: boolean };
const storagePrefix = "chronote-ask-run:";

class AnswerStopped extends Error {
  constructor() {
    super("Answer stopped.");
  }
}

function timeQuestion(view: "home" | "ask") {
  const firstText = startWebTiming({
    layer: "journey",
    operation: "ask.firstText",
    view,
  });
  const answer = startWebTiming({
    layer: "journey",
    operation: "ask.answer",
    view,
  });
  return {
    onText: () => firstText("success"),
    finish(outcome: "success" | "error" | "cancelled") {
      // A completed result may arrive without a separate streaming update.
      firstText(outcome);
      answer(outcome);
    },
  };
}

export function useAskRun(scope: Scope, onStopUnconfirmed?: () => void) {
  const utils = trpc.useUtils();
  const scopeKey = JSON.stringify([
    scope.userId,
    scope.serverId,
    scope.conversationId,
    scope.surface,
  ]);
  const [displayScope, setDisplayScope] = useState(scopeKey);
  const [pending, setPending] = useState<"restoring" | "asking" | null>(null);
  const [text, setText] = useState("");
  const [question, setQuestion] = useState("");
  const [activity, setActivity] = useState<string>();
  const [recoveredResult, setRecoveredResult] = useState<CompletedAsk | null>(
    null,
  );
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [restoredChat, setRestoredChat] = useState<RestoredChat | null>(null);
  const generation = useRef(0);
  const identity = useRef<{
    conversationId: string;
    requestId: string;
  } | null>(null);
  const stopRun = useRef<(() => void | Promise<void>) | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const previousUser = useRef(scope.userId);
  const userPrefix = `${storagePrefix}${scope.userId ?? ""}:`;
  const serverPrefix = `${userPrefix}${scope.serverId ?? ""}:`;
  // Each composer resumes its own unfinished question. A known thread still uses its ID.
  const newPointer = serverPrefix + (scope.surface === "home" ? "home" : "new");
  const save = (
    snapshot: { conversationId: string; requestId: string; runId?: string },
    followUp: boolean,
  ) => {
    if (!scope.userId) return;
    sessionStorage.setItem(
      `${serverPrefix}${snapshot.conversationId}`,
      JSON.stringify({
        runId: snapshot.runId,
        requestId: snapshot.requestId,
        followUp,
      }),
    );
    if (!scope.conversationId)
      sessionStorage.setItem(newPointer, snapshot.conversationId);
  };
  const forget = (conversationId: string) => {
    sessionStorage.removeItem(`${serverPrefix}${conversationId}`);
    if (sessionStorage.getItem(newPointer) === conversationId)
      sessionStorage.removeItem(newPointer);
  };
  // The server can accept the question even if the start response is lost.
  const stopAfterStart = async (
    start: Promise<Snapshot>,
    request: RequestAddress,
  ) => {
    const run = await start.catch(() =>
      utils.client.ask.getRunByRequest.query(request),
    );
    if (!run) throw new Error("Couldn’t verify the request.");
    if (!isAskRunActive(run.status)) return;
    await utils.client.ask.stopRun.mutate({
      serverId: request.serverId,
      conversationId: run.conversationId,
      runId: run.runId,
    });
  };
  const waitForStart = (
    start: Promise<Snapshot>,
    request: RequestAddress,
    sendGeneration: number,
  ) =>
    new Promise<Snapshot>((resolve, reject) => {
      stopRun.current = () => {
        stopRun.current = null;
        identity.current = null;
        forget(request.conversationId);
        setActivity(undefined);
        reject(new AnswerStopped());
        void stopAfterStart(start, request).catch(() => {
          if (generation.current === sendGeneration) onStopUnconfirmed?.();
        });
      };
      start.then(resolve, reject);
    });
  const follow = (
    accepted: Snapshot,
    sendGeneration: number,
    onText?: () => void,
  ): Promise<CompletedAsk> => {
    const address: Address = {
      serverId: scope.serverId ?? "",
      conversationId: accepted.conversationId,
      runId: accepted.runId,
    };
    setQuestion(accepted.question);
    setText(accepted.text);
    const settled = (snapshot: Snapshot): Promise<CompletedAsk> => {
      identity.current = null;
      forget(snapshot.conversationId);
      if (snapshot.status === "completed" && snapshot.result)
        return Promise.resolve(snapshot.result);
      if (snapshot.status === "stopped")
        return Promise.reject(new AnswerStopped());
      const reason =
        snapshot.status === "interrupted"
          ? "Answer interrupted. Send again to retry."
          : "Couldn’t finish the answer. Try again.";
      return Promise.reject(new Error(reason));
    };
    if (!isAskRunActive(accepted.status)) return settled(accepted);
    setPending("asking");
    stopRun.current = async () => {
      setActivity("Stopping");
      await utils.client.ask.stopRun.mutate(address);
    };
    return new Promise<CompletedAsk>((resolve, reject) => {
      let ended = false;
      let reconnecting = false;
      let reconnectStarted = 0;
      let timer: ReturnType<typeof setTimeout>;
      const finish = () => {
        ended = true;
        clearTimeout(timer);
        subscription.unsubscribe();
        cancel.current = null;
      };
      const receive = (snapshot: Snapshot) => {
        if (ended || generation.current !== sendGeneration) return;
        setText(snapshot.text);
        if (snapshot.text) onText?.();
        setActivity(
          snapshot.activity ??
            (snapshot.status === "queued" ? "Queued" : "Thinking"),
        );
        if (isAskRunActive(snapshot.status)) return;
        finish();
        resolve(settled(snapshot));
      };
      const poll = async () => {
        if (ended) return;
        if (Date.now() - reconnectStarted > 120_000) {
          finish();
          reject(new Error("Connection lost. Reload to check the answer."));
          return;
        }
        try {
          receive(await utils.client.ask.getRun.query(address));
        } catch {
          if (ended || generation.current !== sendGeneration) return;
          setText("");
          setActivity("Connection lost. Reconnecting...");
        }
        if (!ended)
          timer = setTimeout(() => {
            void poll();
          }, 2000);
      };
      const reconnect = () => {
        if (ended || reconnecting) return;
        reconnecting = true;
        reconnectStarted = Date.now();
        void poll();
      };
      const subscription = utils.client.ask.watchRun.subscribe(address, {
        onData: receive,
        onError: reconnect,
        onComplete: reconnect,
      });
      cancel.current = () => {
        finish();
        reject(new DOMException("Scope changed", "AbortError"));
      };
      receive(accepted);
    });
  };
  const clearRun = () => {
    identity.current = null;
    stopRun.current = null;
    setPending(null);
    setText("");
    setQuestion("");
    setActivity(undefined);
    setRecoveredResult(null);
    setRecoveryError(null);
    setRestoredChat(null);
  };
  useEffect(() => {
    generation.current += 1;
    setDisplayScope(scopeKey);
    const currentGeneration = generation.current;
    clearRun();
    if (previousUser.current && previousUser.current !== scope.userId) {
      const prefix = `${storagePrefix}${previousUser.current}:`;
      for (const key of Object.keys(sessionStorage))
        if (key.startsWith(prefix)) sessionStorage.removeItem(key);
    }
    previousUser.current = scope.userId;
    const conversationId =
      scope.conversationId ?? sessionStorage.getItem(newPointer);
    const saved =
      conversationId && scope.userId && scope.serverId
        ? sessionStorage.getItem(`${serverPrefix}${conversationId}`)
        : null;
    if (saved && conversationId) {
      const restore = async () => {
        setPending("restoring");
        setActivity("Reconnecting…");
        try {
          const parsed = z
            .object({
              runId: z.string().min(1).max(128).optional(),
              requestId: z.string().min(1).max(128),
              followUp: z.boolean().default(false),
            })
            .parse(JSON.parse(saved));
          identity.current = { conversationId, requestId: parsed.requestId };
          setRestoredChat({ conversationId, followUp: parsed.followUp });
          const snapshot = parsed.runId
            ? await utils.client.ask.getRun.query({
                serverId: scope.serverId ?? "",
                conversationId,
                runId: parsed.runId,
              })
            : await utils.client.ask.getRunByRequest.query({
                serverId: scope.serverId ?? "",
                conversationId,
                requestId: parsed.requestId,
              });
          if (generation.current !== currentGeneration) return;
          if (!snapshot) {
            setRecoveryError(
              "The previous send is unconfirmed. Send the same question again to retry its saved request.",
            );
            return;
          }
          save(snapshot, parsed.followUp);
          const result = await follow(snapshot, currentGeneration);
          if (generation.current === currentGeneration)
            setRecoveredResult(result);
        } catch (error) {
          if (
            generation.current === currentGeneration &&
            !(error instanceof DOMException && error.name === "AbortError")
          )
            setRecoveryError(
              error instanceof Error
                ? error.message
                : "Unable to reconnect to the saved run.",
            );
        } finally {
          if (generation.current === currentGeneration) {
            setPending(null);
            stopRun.current = null;
          }
        }
      };
      void restore();
    }
    return () => {
      generation.current += 1;
      cancel.current?.();
    };
  }, [scope.userId, scope.serverId, scope.conversationId, scope.surface]);

  const mutateAsync = async (input: Send): Promise<CompletedAsk> => {
    const timing = timeQuestion(scope.surface ?? "ask");
    const sendGeneration = ++generation.current;
    if (!identity.current)
      identity.current = {
        conversationId:
          input.conversationId ??
          restoredChat?.conversationId ??
          crypto.randomUUID(),
        requestId: crypto.randomUUID(),
      };
    const sendIdentity = identity.current;
    const followUp = Boolean(input.conversationId || restoredChat?.followUp);
    setPending("asking");
    setText("");
    setRecoveredResult(null);
    setQuestion(input.question);
    setActivity("Starting");
    setRecoveryError(null);
    try {
      save(sendIdentity, followUp);
      const request = { serverId: input.serverId, ...sendIdentity };
      const start = utils.client.ask.startRun.mutate({
        ...input,
        ...request,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      const accepted = await waitForStart(start, request, sendGeneration);
      if (sendGeneration !== generation.current)
        throw new DOMException("Scope changed", "AbortError");
      save(accepted, followUp);
      const result = await follow(accepted, sendGeneration, timing.onText);
      timing.finish("success");
      return result;
    } catch (error) {
      timing.finish(
        error instanceof AnswerStopped || sendGeneration !== generation.current
          ? "cancelled"
          : "error",
      );
      throw error;
    } finally {
      if (sendGeneration === generation.current) {
        stopRun.current = null;
        setPending(null);
      }
    }
  };
  const reset = () => {
    generation.current += 1;
    cancel.current?.();
    sessionStorage.removeItem(newPointer);
    clearRun();
  };
  const currentScope = displayScope === scopeKey;
  return {
    mutateAsync,
    reset,
    isPending: currentScope && pending !== null,
    text: currentScope ? text : "",
    question: currentScope ? question : "",
    activity: currentScope ? activity : undefined,
    canStop: currentScope && pending === "asking",
    stop: async () => stopRun.current?.(),
    // A first question has an ID for retries but no saved history until it succeeds.
    recoveredConversationId:
      currentScope && restoredChat?.followUp
        ? restoredChat.conversationId
        : null,
    recoveredResult: currentScope ? recoveredResult : null,
    recoveryError: currentScope ? recoveryError : null,
  };
}
