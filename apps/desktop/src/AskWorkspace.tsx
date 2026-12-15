import { useRef, useState, type RefObject } from "react";
import {
  IconArrowUp,
  IconCirclePlus,
  IconHistory,
  IconShare,
  IconPencil,
  IconPlus,
  IconSquare,
} from "@tabler/icons-react";
import { ChatExport } from "./ChatExport";
import { ActionConsent } from "./ActionConsent";
import { Answers } from "./AskAnswer";
import { AskMeetings, ContextChips } from "./AskMeetings";
import { useAsk, type AskDrafts, type AskState } from "./useAsk";
import type { AskRoute, Route } from "./MeetingLibrary";
import type { Library } from "./library";
import { AskHistory, chatLabel } from "./AskHistory";
import { ManageChat, ShareChat } from "./ChatManagement";
import type { Session } from "./session";
import { BackButton, PortalLink } from "./StudioParts";
import "./ask.css";

type Props = {
  route: AskRoute;
  session: Session;
  library: Library;
  drafts: AskDrafts;
  recording: boolean;
  go: (next: Route) => void;
  back: () => void;
};
type Panel = "history" | "attach" | "chat" | "manage" | "sharing";
type AskControl = { ask: AskState; show: (view: Panel) => void };
function ChatTools({
  ask,
  show,
  start,
  library,
  route,
  recording,
}: AskControl &
  Pick<Props, "library" | "route" | "recording"> & { start: () => void }) {
  const thread = ask.selected;
  const { Icon, label } = chatLabel(thread);
  const owner = thread && !ask.draft.shared;
  const manage = owner && thread.visibility === "private";
  const share = owner && (!thread.archived || thread.visibility !== "private");
  const title = thread?.title ?? "Private conversation";
  return (
    <div className="ask-toolbar row">
      <h1 className="ask-private" title={title}>
        <Icon aria-hidden />
        <span>{title}</span>
      </h1>
      <div className="row push chat-tools">
        {manage ? (
          <button
            className="icon"
            aria-label="Manage chat"
            title="Manage chat"
            onClick={() => show("manage")}
            disabled={ask.locked}
          >
            <IconPencil />
          </button>
        ) : null}
        {owner && !recording ? (
          <ChatExport
            account={library.account}
            serverId={route.serverId}
            thread={thread}
            disabled={ask.locked}
            refresh={ask.retry}
          />
        ) : null}
        {share ? (
          <button
            className="quiet"
            aria-label="Share chat"
            title={"Share chat (" + label + ")"}
            onClick={() => show("sharing")}
            disabled={ask.locked}
          >
            <IconShare />
            <span>Share</span>
          </button>
        ) : null}
        <button
          className="quiet"
          aria-label="History"
          title="History"
          disabled={ask.historyLocked}
          onClick={() => show("history")}
        >
          <IconHistory />
          <span>History</span>
        </button>
        <button
          className="quiet"
          aria-label="New chat"
          title="New chat"
          disabled={ask.locked}
          onClick={start}
        >
          <IconPlus />
          <span>New chat</span>
        </button>
      </div>
    </div>
  );
}
function AudienceNotice({ ask }: { ask: AskState }) {
  const { selected, draft } = ask;
  let detail =
    "People with Ask access in this server can read this chat. Make it private to continue.";
  if (draft.shared)
    detail = "Shared with you. Only the owner can change this conversation.";
  else if (selected?.archived)
    detail = "Archived. Restore this conversation in Manage chat to continue.";
  else if (selected?.visibility === "public")
    detail =
      "Anyone with the public link can read this chat. Make it private to continue.";
  return (
    <p className="chat-audience" role="status">
      {detail}
    </p>
  );
}
function Problem({ ask }: { ask: AskState }) {
  const {
    issue,
    draft: { pending },
  } = ask;
  if (!issue) return null;
  return (
    <div role="alert" className="ask-problem">
      <span>{issue.message}</span>
      {issue.reload ? (
        <button className="quiet" onClick={ask.retry}>
          {ask.draft.threadId ? "Reload chat" : "Retry"}
        </button>
      ) : null}
      {issue.check && pending ? (
        <div className="row wrap">
          {pending.agent ? (
            <button className="quiet" onClick={ask.retry}>
              Check reply
            </button>
          ) : null}
          <button className="quiet" onClick={ask.abandon}>
            Return to draft
          </button>
        </div>
      ) : null}
    </div>
  );
}
function Composer({
  ask,
  show,
  field,
}: { field: RefObject<HTMLTextAreaElement | null> } & AskControl) {
  const {
    draft: { prompt, pending, attached },
    locked,
    compose,
    send,
  } = ask;
  return (
    <div className="ask-composer">
      <Problem ask={ask} />
      <div className="ask-input">
        <ContextChips ask={ask} />
        <textarea
          ref={field}
          aria-label="Question"
          placeholder={pending ? "Waiting for the reply…" : "Ask a question…"}
          rows={2}
          value={prompt}
          disabled={locked}
          maxLength={10000}
          onChange={(event) => compose(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return;
            event.preventDefault();
            if (!event.repeat) void send();
          }}
        />
        <div className="row ask-input-tools">
          <button
            className="quiet"
            onClick={() => show("attach")}
            disabled={locked}
          >
            {attached.length === 3 ? <IconPencil /> : <IconCirclePlus />}
            {attached.length === 3 ? "Edit attachments" : "Attach meeting"}
          </button>
          <small className="push">Shift+Enter for a new line</small>
          {pending?.agent ? (
            <button
              className="secondary-button ask-stop"
              disabled={!!ask.busy}
              onClick={ask.stop}
            >
              <IconSquare />
              Stop reply
            </button>
          ) : (
            <button
              className="primary ask-send"
              disabled={locked || !prompt.trim()}
              onClick={send}
              aria-label="Send question"
              title="Send question (Enter)"
            >
              <IconArrowUp />
            </button>
          )}
        </div>
      </div>
      <p className="ask-disclosure">
        Ask can use other accessible meetings in this server. Check answers
        against their sources.
      </p>
    </div>
  );
}
function Chat(props: Props) {
  const { route, session, library, drafts, go } = props;
  const { serverId, origin } = route;
  const ask = useAsk({
    account: library.account,
    serverId,
    drafts,
    origin: origin && { id: origin.key.id, title: origin.title },
  });
  const [panel, show] = useState<Panel>("chat");
  const field = useRef<HTMLTextAreaElement>(null);
  function choose(text: string) {
    ask.compose(text);
    field.current?.focus();
  }
  if (ask.busy === "opening")
    return (
      <div className="blank" role="status">
        Opening conversations…
      </div>
    );
  if (!ask.library)
    return (
      <div className="blank">
        <Problem ask={ask} />
        <PortalLink
          session={session}
          path={"/portal/server/" + encodeURIComponent(serverId) + "/ask"}
        >
          Open Ask in Chronote
        </PortalLink>
      </div>
    );
  if (panel === "attach")
    return (
      <AskMeetings
        ask={ask}
        serverId={serverId}
        account={library.account}
        close={() => show("chat")}
      />
    );
  const close = () => show("chat");
  const settings = {
    chat: ask,
    account: library.account,
    serverId,
    session,
    close,
  };
  if (panel === "history") return <AskHistory {...settings} />;
  const thread = ask.selected;
  if (thread && !ask.draft.shared) {
    if (panel === "sharing") return <ShareChat {...settings} thread={thread} />;
    if (panel === "manage") return <ManageChat {...settings} thread={thread} />;
  }
  return (
    <>
      <ChatTools
        route={route}
        library={library}
        recording={props.recording}
        ask={ask}
        show={show}
        start={() => {
          ask.open();
          window.requestAnimationFrame(() => field.current?.focus());
        }}
      />
      <Answers
        ask={ask}
        choose={choose}
        sources={{
          account: library.account,
          serverId,
          portal: session.endpoints.portal,
          meetings: [...library.page.meetings, ...library.recent],
          open: (ref) =>
            go({
              page: "meeting",
              key: { serverId: ref.serverId ?? serverId, id: ref.meetingId },
              eventId: ref.eventId,
              fromAsk: route,
            }),
        }}
      />
      {ask.readOnly ? (
        <AudienceNotice ask={ask} />
      ) : (
        <Composer ask={ask} show={show} field={field} />
      )}
    </>
  );
}
export function AskWorkspace(props: Props) {
  const { session, route, go, library, back } = props;
  const { serverId, origin } = route;
  const servers = library.page.servers;
  const selected = servers.find((s) => s.id === serverId);
  return (
    <section className="ask-workspace action-frame" aria-label="Ask Chronote">
      <div className="action-top row">
        <BackButton
          label={origin ? "Back to meeting" : "My meetings"}
          back={back}
        />
        <select
          className="push"
          value={serverId}
          aria-label="Ask in server"
          onChange={(e) => go({ page: "ask", serverId: e.currentTarget.value })}
        >
          {!selected ? <option value={serverId}>{serverId}</option> : null}
          {servers.map((server) => (
            <option key={server.id} value={server.id}>
              {server.name}
            </option>
          ))}
        </select>
      </div>
      <ActionConsent channel="ask" session={session}>
        <Chat {...props} />
      </ActionConsent>
    </section>
  );
}
