import type {
  ActionChannel,
  ActionRequests,
  AskLine,
  AskThread,
  AskMessages,
  AskProgress,
  PersonalRecipients,
  ServerLink,
} from "../../src/types/desktopActions";
import type {
  DesktopDelivery,
  DesktopEditState,
} from "../../src/types/desktopMeetings";
import type { Scenario, Example } from "./studioData";

export type ActionArgs = {
  [K in ActionChannel]: {
    channel: K;
    request: ActionRequests[K];
    userId: string;
  };
}[ActionChannel];
type Context = {
  options: Scenario;
  versions: Map<string, DesktopEditState>;
  log: (name: string, value: string) => void;
  hint: (message: string) => void;
};
type Interaction = {
  run: (action: ActionArgs) => unknown;
  delivery: (id: string) => DesktopDelivery | undefined;
  counts: (id: string) => { people: number; servers: number } | undefined;
};
declare global {
  interface Window {
    studioActions: (context: Context) => Interaction;
  }
}

// Playwright and the standalone, offline example inject this function before the app starts.
export function installStudioActions() {
  window.studioActions = ({ options, versions, log, hint }) => {
    const { meetings } = options.data;
    const settings = options.actions ?? {};
    const deliveries = new Map<string, DesktopDelivery[]>();
    const recipients = new Map<string, PersonalRecipients>();
    const links = new Map<string, ServerLink>();
    const proposals = new Map<
      string,
      { id: string; notes: string; notesVersion: number }
    >();
    const histories = new Map<string, ReturnType<typeof createHistory>>();
    function historyFor(serverId: string) {
      const existing = histories.get(serverId);
      if (existing) return existing;
      const created = createHistory();
      histories.set(serverId, created);
      return created;
    }
    const writes = new Map<string, number>();
    const drop = new Set(settings.drop ?? []);
    function count(name: string) {
      const next = (writes.get(name) ?? 0) + 1;
      writes.set(name, next);
      log(name, String(next));
    }
    function find(key: { serverId: string; id: string }) {
      const item = meetings.find(
        (row) => row.serverId === key.serverId && row.id === key.id,
      );
      if (!item) throw "meeting_unavailable";
      return item;
    }
    function readSharing(item: Example): ServerLink | PersonalRecipients {
      if (item.personal)
        return (
          recipients.get(item.id) ?? {
            kind: "personal",
            revision: "0",
            userIds: [],
            guildIds: [],
          }
        );
      return (
        links.get(item.id) ?? {
          kind: "server",
          visibility: "private",
          shareId: null,
          accessVersion: 0,
          policy: settings.policy ?? "public",
        }
      );
    }
    function sharing(input: ActionRequests["sharing"]) {
      const current = readSharing(find(input));
      if (input.kind === "read") return current;
      if (settings.conflict) throw "meeting_changed";
      count("sharingWrites");
      if (input.kind === "grants") {
        if (current.kind !== "personal" || current.revision !== input.revision)
          throw "meeting_changed";
        const next: PersonalRecipients = {
          kind: "personal",
          userIds: input.userIds,
          guildIds: input.guildIds,
          revision: crypto.randomUUID(),
        };
        recipients.set(input.id, next);
        return next;
      }
      if (
        current.kind !== "server" ||
        current.shareId !== input.expectedShareId
      )
        throw "meeting_changed";
      const visibility =
        input.kind === "rotate" ? current.visibility : input.visibility;
      if (
        input.kind === "visibility" &&
        visibility === "public" &&
        !input.acknowledgePublic
      )
        throw "invalid_request";
      const next = {
        ...current,
        visibility,
        shareId: visibility === "private" ? null : crypto.randomUUID(),
      };
      links.set(input.id, next);
      return next;
    }
    function propose(item: Example, notesVersion: number, text: string) {
      if (settings.noChange) return { changed: false };
      const proposalId = crypto.randomUUID();
      const proposed = item.notes + "\n\n## Correction\n\n" + text;
      proposals.set(proposalId, { id: item.id, notes: proposed, notesVersion });
      if (options.preview)
        hint("Simulated correction. Your request is added as a sample note.");
      return {
        changed: true,
        proposed,
        proposalId,
        diff:
          "  " +
          item.notes.split("\n").at(-1) +
          "\n+ \n+ ## Correction\n+ \n+ " +
          text,
        expiresAtMs: Date.now() + (settings.expiry ?? 900000),
      };
    }
    function correction(input: ActionRequests["corrections"]) {
      const item = find(input);
      const edit = versions.get(item.id) ?? {
        notesVersion: 1,
        contentRevision: 0,
        accessVersion: 0,
        archived: false,
      };
      if (input.kind === "suggest")
        return propose(item, edit.notesVersion, input.suggestion);
      const pending = proposals.get(input.proposalId);
      if (!pending || pending.id !== item.id) throw "meeting_unavailable";
      if (settings.conflict || pending.notesVersion !== edit.notesVersion)
        throw "meeting_changed";
      count("applied");
      item.notes = pending.notes;
      versions.set(item.id, {
        ...edit,
        notesVersion: edit.notesVersion + 1,
        contentRevision: edit.contentRevision + 1,
      });
      proposals.delete(input.proposalId);
      const desiredRevision = edit.contentRevision + 1;
      const delivery: DesktopDelivery = {
        desiredRevision,
        status: item.personal ? "unpublished" : "pending",
      };
      if (!item.personal)
        deliveries.set(
          item.id,
          settings.delivery ?? [
            delivery,
            { desiredRevision, status: "synced" },
          ],
        );
      return { saved: true, delivery };
    }
    function createHistory() {
      const threads = new Map<string, AskMessages>();
      const runs = new Map<string, AskProgress>();
      const preferences = {
        agent: !settings.legacyAsk,
        policy: settings.chatPolicy ?? "public",
      };
      function exampleSource(
        serverId: string,
        id: string | undefined,
        index: number,
      ) {
        const sample = meetings.find(
          (item) =>
            item.serverId === serverId &&
            item.status === "complete" &&
            !item.personal &&
            (!id || item.id === id),
        );
        if (!sample) throw "meeting_unavailable";
        const eventId = sample.turns.find(
          (turn) => turn.offsetSeconds === 140,
        )?.id;
        const query = new URLSearchParams({
          meetingServerId: serverId,
          meetingId: sample.id,
        });
        if (eventId) query.set("eventId", eventId);
        const url =
          (options.preview
            ? "https://preview.invalid"
            : "http://127.0.0.1:5173") +
          "/portal/meetings?" +
          query;
        const summary = eventId
          ? "The rehearsal starts at **10** with a sound check. Robin will send the updated schedule this afternoon."
          : (sample.summary ?? sample.notes);
        return {
          text: summary + " [" + index + "](" + url + ")",
          citation: { index, meetingId: sample.id, serverId, eventId },
        };
      }
      function sampleReply(
        input: Extract<ActionRequests["ask"], { kind: "start" }>,
      ): AskProgress {
        const { serverId, conversationId, question, contextMeetingIds } = input;
        log("attachments", JSON.stringify(contextMeetingIds));
        const sources = (
          contextMeetingIds.length ? contextMeetingIds : [undefined]
        ).map((id, i) => exampleSource(serverId, id, i + 1));
        const past = threads.get(conversationId);
        const conversation: AskThread = {
          id: conversationId,
          visibility: "private",
          archived: false,
          title: past?.conversation.title ?? question,
          updatedAt: new Date().toISOString(),
        };
        const lines: AskLine[] = [
          {
            id: crypto.randomUUID(),
            createdAt: conversation.updatedAt,
            role: "user",
            text: question,
          },
          {
            id: crypto.randomUUID(),
            createdAt: conversation.updatedAt,
            role: "chronote",
            text: sources.map((s) => s.text).join("\n\n"),
            citations: sources.map((s) => s.citation),
          },
        ];
        return { status: "completed", text: "", conversation, messages: lines };
      }
      function saveReply(reply: AskProgress) {
        const { conversation, messages } = reply;
        if (conversation && messages) {
          const previous = threads.get(conversation.id)?.messages ?? [];
          if (!previous.some((line) => line.id === messages[0].id))
            threads.set(conversation.id, {
              conversation,
              messages: [...previous, ...messages],
            });
        }
        return reply;
      }
      const sharedExample: AskMessages = {
        conversation: {
          id: "shared-example",
          title: "Who will check the schedule?",
          updatedAt: new Date().toISOString(),
          visibility: "server",
          archived: false,
        },
        messages: [
          {
            id: "q",
            createdAt: new Date().toISOString(),
            role: "user",
            text: "Who will check the schedule?",
          },
          {
            id: "a",
            createdAt: new Date().toISOString(),
            role: "chronote",
            text: "The host will send the schedule this afternoon.",
          },
        ],
      };
      function editThread(
        input:
          | Extract<ActionRequests["ask"], { kind: "rename" | "archive" }>
          | ActionRequests["chats"],
      ) {
        const row = threads.get(input.conversationId);
        if (!row) throw "meeting_unavailable";
        if (settings.conflict || row.conversation.updatedAt !== input.updatedAt)
          throw "meeting_changed";
        const current = row.conversation;
        const change =
          input.kind === "rename"
            ? { title: input.title }
            : input.kind === "archive"
              ? { archived: input.archived }
              : { visibility: input.visibility };
        if (input.kind === "shareChat") {
          if (settings.shareDenied) throw "not_allowed";
          if (input.visibility === "public" && !input.acknowledgePublic)
            throw "invalid_request";
          count("chatShares");
          if (options.preview)
            hint("Simulated link. This chat is only visible in the demo.");
        }
        row.conversation = {
          ...current,
          ...change,
          updatedAt: new Date().toISOString(),
        };
        return row.conversation;
      }
      function checkReply(id: string) {
        const current = runs.get(id);
        if (!current || settings.denyStatus) throw "meeting_unavailable";
        if (settings.holdAsk && current.status !== "stopped")
          return {
            status: "running",
            text: "Reviewing the rehearsal schedule…",
          };
        return saveReply(current);
      }
      function startReply(
        input: Extract<ActionRequests["ask"], { kind: "start" }>,
      ) {
        count("questions");
        if (settings.failFollowup && input.continuation)
          return { status: "failed", text: "" };
        const reply = sampleReply(input);
        if (!preferences.agent) return saveReply(reply);
        runs.set(input.requestId, reply);
        return { status: "running", text: "", activity: "meetings" };
      }
      function readThread(id: string) {
        count("threadReads");
        if (settings.denyThread) throw "not_allowed";
        const thread = threads.get(id);
        if (!thread) throw "meeting_unavailable";
        return thread;
      }
      function ask(input: ActionRequests["ask"]) {
        switch (input.kind) {
          case "settings":
            return {
              ...preferences,
              current: input.conversationId
                ? threads.get(input.conversationId)?.conversation
                : undefined,
            };
          case "list":
            count("histories");
            return {
              ...preferences,
              threads: Array.from(threads.values(), (t) => t.conversation),
            };
          case "archive":
          case "rename":
            return editThread(input);
          case "shared":
            return [sharedExample.conversation];
          case "readShared":
            return sharedExample;
          case "feedback":
            count("answerRatings");
            log("rating", input.rating);
            return { saved: true };
          case "thread":
            return readThread(input.conversationId);
          case "start":
            return startReply(input);
          case "stop": {
            const stopped: AskProgress = { status: "stopped", text: "" };
            runs.set(input.requestId, stopped);
            return stopped;
          }
          case "status":
            return checkReply(input.requestId);
        }
      }
      return { ask, editThread };
    }
    function run(args: ActionArgs) {
      if (settings.denied === args.channel) throw "not_allowed";
      let result: unknown;
      switch (args.channel) {
        case "ask":
          result = historyFor(args.request.serverId).ask(args.request);
          break;
        case "sharing":
          result = sharing(args.request);
          break;
        case "corrections":
          result = correction(args.request);
          break;
        case "chats":
          result = historyFor(args.request.serverId).editThread(args.request);
          break;
      }
      if (drop.delete(args.request.kind)) throw "temporarily_unavailable";
      return result;
    }
    function counts(id: string) {
      const current = recipients.get(id);
      if (current)
        return {
          people: current.userIds.length,
          servers: current.guildIds.length,
        };
    }
    function delivery(id: string) {
      const current = deliveries.get(id);
      if (current && current.length > 1) return current.shift();
      return current?.[0];
    }
    return { run, counts, delivery };
  };
}
