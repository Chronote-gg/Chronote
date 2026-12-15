import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ask,
  actionError,
  declined,
  readWhileMounted,
  uncertain,
} from "./actions";
import type { LibraryAccount } from "./library";
import type {
  AskResponses,
  AskLine,
  AskProgress,
  AskThread,
} from "../../../src/types/desktopActions";

export type Attachment = { id: string; title: string };
type Pending = {
  requestId: string;
  conversationId: string;
  question: string;
  agent: boolean;
};
type Draft = {
  prompt: string;
  attached: Attachment[];
  threadId?: string;
  shared?: boolean;
  pending?: Pending;
};
export type AskDrafts = Map<string, Draft>;
type Options = {
  account: LibraryAccount;
  serverId: string;
  drafts: AskDrafts;
  origin?: Attachment;
};
type AskIssue = { message: string; check?: boolean; reload?: boolean };
const empty: Draft = { prompt: "", attached: [] };
const waitLimit = 120000;
const unavailable =
  "Ask or the requested conversation is unavailable to this account. Check the selected server and your access.";
function askError(error: unknown): string {
  if (declined(error)) return unavailable;
  if (error === "meeting_changed")
    return "Another question is already in progress. Reopen the conversation to see the latest reply.";
  return actionError(error, "Couldn’t reach Ask. Check your connection.");
}
function merge(current: AskLine[], received: AskLine[]) {
  const ids = new Set(current.map((line) => line.id));
  return [...current, ...received.filter((line) => !ids.has(line.id))];
}
type Target = Pick<Draft, "threadId" | "shared">;
type Restored = {
  library: AskResponses["settings"];
  lines: AskLine[];
  selected?: AskThread;
  missing?: boolean;
};
async function restore(
  account: LibraryAccount,
  serverId: string,
  { threadId, shared }: Target,
): Promise<Restored> {
  const library = await ask(account, { kind: "settings", serverId });
  if (!threadId) return { library, lines: [] };
  try {
    const thread = await ask(account, {
      kind: shared ? "readShared" : "thread",
      serverId,
      conversationId: threadId,
    });
    return { library, lines: thread.messages, selected: thread.conversation };
  } catch (reason) {
    if (declined(reason)) return { library, lines: [], missing: true };
    throw reason;
  }
}
const fresh = (origin?: Attachment): Draft => ({
  prompt: "",
  attached: origin ? [origin] : [],
});
function initialDraft(saved: Draft | undefined, origin?: Attachment) {
  if (
    !saved ||
    (!saved.threadId &&
      !saved.pending &&
      !saved.prompt &&
      !saved.attached.length)
  )
    return fresh(origin);
  return saved;
}

export function useAsk({ account, serverId, drafts, origin }: Options) {
  const key = JSON.stringify([serverId, origin?.id]);
  const [draft, setDraft] = useState<Draft>(() =>
    initialDraft(drafts.get(key), origin),
  );
  const [library, setLibrary] = useState<AskResponses["settings"]>();
  const [messages, setMessages] = useState<AskLine[]>([]);
  const [issue, setIssue] = useState<AskIssue>();
  const [progress, setProgress] = useState<AskProgress>();
  const [busy, setBusy] = useState<"opening" | "sending" | "stopping" | "">(
    "opening",
  );
  const [revision, reload] = useState(0);
  const [check, recheck] = useState(0);
  const thread = useRef<Target>({
    threadId: draft.threadId,
    shared: draft.shared,
  });
  const [selected, setSelected] = useState<AskThread>();
  const readOnly = Boolean(
    draft.shared ||
    selected?.archived ||
    (selected && selected.visibility !== "private"),
  );
  const deadline = useRef(0);
  const { pending } = draft;
  useLayoutEffect(() => {
    drafts.set(key, draft);
  }, [draft, drafts, key]);
  useEffect(() => {
    setBusy("opening");
    setIssue(undefined);
    setMessages([]);
    setProgress(undefined);
    return readWhileMounted(
      () => restore(account, serverId, thread.current),
      (result) => {
        setLibrary(result.library);
        setSelected(result.selected);
        setMessages(result.lines);
        if (result.missing) {
          setDraft((previous) => ({
            ...empty,
            prompt: previous.pending?.question ?? previous.prompt,
          }));
          thread.current = {};
          setIssue({ message: unavailable });
        }
      },
      (reason) => {
        setLibrary(undefined);
        setIssue({ message: askError(reason), reload: true });
      },
      () => {
        setBusy("");
        deadline.current = Date.now() + waitLimit;
      },
    );
  }, [account, serverId, revision]);

  function open(next?: string, shared = false) {
    thread.current = { threadId: next, shared };
    setDraft(next ? { ...empty, ...thread.current } : fresh(origin));
    setSelected(undefined);
    setIssue(undefined);
    setMessages([]);
    setProgress(undefined);
    if (next) {
      setBusy("opening");
      reload((n) => n + 1);
    }
  }
  function pauseChat(message: string) {
    setSelected(undefined);
    setLibrary(undefined);
    setProgress(undefined);
    setMessages([]);
    setIssue({ message, reload: true });
  }
  function unavailableChat() {
    const prompt = pending?.question ?? draft.prompt;
    thread.current = {};
    setDraft({ ...empty, prompt });
    pauseChat(unavailable);
  }
  function updated(saved: AskThread) {
    thread.current = { threadId: saved.id };
    setSelected(saved);
  }
  function release(run: Pending, message: string) {
    setDraft((current) => ({
      ...current,
      prompt: run.question,
      pending: undefined,
    }));
    setIssue({ message });
    setProgress(undefined);
  }
  function receive(run: Pending, next: AskProgress) {
    if (next.status === "queued" || next.status === "running") {
      setProgress(next);
      return;
    }
    if (next.status !== "completed" || !next.conversation || !next.messages) {
      if (next.status === "stopped")
        return release(
          run,
          "Reply stopped. Edit your question or send it again.",
        );
      release(run, "The reply didn’t finish. Your question is still here.");
      if (draft.threadId)
        pauseChat(
          "The reply didn’t finish. Reload the conversation to check access. Your question is saved as a draft.",
        );
      return;
    }
    const saved = next.conversation;
    updated(saved);
    setMessages((value) => merge(value, next.messages ?? []));
    setProgress(undefined);
    setIssue(undefined);
    setDraft((current) => ({
      ...current,
      threadId: saved.id,
      pending: undefined,
      prompt: "",
    }));
  }
  function missed(reason: unknown) {
    if (declined(reason)) return unavailableChat();
    setIssue({
      check: true,
      message: actionError(
        reason,
        "We couldn’t confirm the reply. Check its status without sending the question again.",
      ),
    });
  }

  useEffect(() => {
    if (!pending || busy || issue || !library) return;
    if (!pending.agent) {
      setIssue({
        message:
          "Reopen conversation history to check whether your last question was saved.",
        check: true,
      });
      return;
    }
    if (Date.now() >= deadline.current) {
      setIssue({
        message:
          "Automatic checks paused. Check for a reply or stop this request.",
        check: true,
      });
      return;
    }
    let active = true;
    const { conversationId, requestId } = pending;
    const timer = window.setTimeout(
      () => {
        void ask(account, {
          kind: "status",
          conversationId,
          requestId,
          serverId,
        })
          .then((next) => {
            if (active) receive(pending, next);
          })
          .catch((reason) => {
            if (active) missed(reason);
          });
      },
      progress ? 1500 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [account, pending, busy, issue, library, serverId, check, progress]);

  async function send() {
    const question = draft.prompt.trim();
    if (!question || !library || busy || pending || readOnly) return;
    const run: Pending = {
      question,
      requestId: crypto.randomUUID(),
      conversationId: draft.threadId ?? crypto.randomUUID(),
      agent: library.agent,
    };
    setBusy("sending");
    setIssue(undefined);
    setProgress(undefined);
    setDraft({ ...draft, prompt: "", pending: run });
    try {
      const next = await ask(account, {
        kind: "start",
        serverId,
        question,
        conversationId: run.conversationId,
        requestId: run.requestId,
        continuation: !!draft.threadId,
        contextMeetingIds: draft.attached.map((m) => m.id),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      deadline.current = Date.now() + waitLimit;
      receive(run, next);
    } catch (reason) {
      if (draft.threadId && declined(reason)) return unavailableChat();
      if (!uncertain(reason)) {
        release(
          run,
          declined(reason)
            ? "Ask or an attached meeting is no longer available. Check access or remove the meeting."
            : askError(reason),
        );
      } else if (!run.agent) {
        setIssue({
          check: true,
          message:
            "Check your conversation history for the reply before sending another question.",
        });
      }
    } finally {
      setBusy("");
    }
  }
  async function stop() {
    if (!pending?.agent || busy) return;
    setBusy("stopping");
    setIssue(undefined);
    try {
      const { requestId, conversationId } = pending;
      receive(
        pending,
        await ask(account, {
          kind: "stop",
          requestId,
          conversationId,
          serverId,
        }),
      );
    } catch (reason) {
      missed(reason);
    } finally {
      setBusy("");
    }
  }
  function retry() {
    setIssue(undefined);
    deadline.current = Date.now() + waitLimit;
    if (pending?.agent && issue?.check) recheck((i) => i + 1);
    else reload((i) => i + 1);
  }
  return {
    draft,
    library,
    messages,
    busy,
    issue,
    progress,
    selected,
    readOnly,
    updated,
    locked: !!busy || !!pending,
    historyLocked: !!busy || (!!pending && (pending.agent || !issue?.check)),
    send,
    stop,
    open,
    retry,
    abandon: () => {
      if (pending)
        release(
          pending,
          "The request may still finish. Check History before sending again.",
        );
    },
    compose: (prompt: string) => setDraft((value) => ({ ...value, prompt })),
    attach: (attached: Attachment[]) =>
      setDraft((value) => ({ ...value, attached })),
  };
}
export type AskState = ReturnType<typeof useAsk>;
