import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  IconArrowUpRight,
  IconFileText,
  IconSparkles,
  IconUser,
} from "@tabler/icons-react";
import type { AskCitation } from "../../../src/types/ask";
import type { AskLine } from "../../../src/types/desktopActions";
import { parsePortalMeetingLink } from "../../../src/frontend/utils/portalLinks";
import { buildAskUrl } from "../../../src/frontend/utils/askLinks";
import { AnswerFeedback } from "./AskFeedback";
import { ask } from "./actions";
import { NotesBody } from "./NotesBody";
import { CopyButton } from "./StudioParts";
import type { AskState, Attachment } from "./useAsk";
import type { LibraryAccount, Meeting } from "./library";

type Sources = {
  account: LibraryAccount;
  serverId: string;
  portal: string;
  meetings: Meeting[];
  open: (citation: AskCitation) => void;
};
function fromLink(href: string | undefined, line: AskLine, sources: Sources) {
  if (!href) return;
  const key = parsePortalMeetingLink(href, sources.portal);
  if (!key) return;
  return line.citations?.find(
    (ref) =>
      (ref.serverId ?? sources.serverId) === key.serverId &&
      ref.meetingId === key.meetingId &&
      ref.eventId === key.eventId,
  );
}
type MessageProps = { line: AskLine; sources: Sources; chat: AskState };
function Byline({ line, sources, chat }: MessageProps) {
  const thread = chat.selected;
  const time = new Date(line.createdAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  const ownQuestion = line.role === "user";
  const Icon = ownQuestion ? IconUser : IconSparkles;
  const author = ownQuestion
    ? chat.draft.shared
      ? "Chat owner"
      : "You"
    : "Chronote";
  const url =
    thread &&
    buildAskUrl({
      origin: sources.portal,
      serverId: sources.serverId,
      conversationId: thread.id,
      messageId: line.id,
      listMode: chat.draft.shared
        ? "shared"
        : thread.archived
          ? "archived"
          : "mine",
    });
  return (
    <div className="ask-byline row">
      <div className="ask-author">
        <Icon aria-hidden />
        {author}
      </div>
      {url ? (
        <CopyButton
          value={url}
          label={`Copy message link at ${time}`}
          time={time}
        />
      ) : null}
    </div>
  );
}
function Reply({ line, sources, chat }: MessageProps) {
  const thread = chat.selected;
  const refs = line.citations ?? [];
  return (
    <article className="ask-response">
      <Byline line={line} sources={sources} chat={chat} />
      <NotesBody
        text={line.text}
        link={({ children, href }) => {
          const ref = fromLink(href, line, sources);
          return ref ? (
            <button
              className="inline-citation"
              aria-label={"Open citation " + ref.index}
              onClick={() => sources.open(ref)}
            >
              {ref.index}
            </button>
          ) : (
            <span>{children}</span>
          );
        }}
      />
      <div className="row wrap ask-sources">
        {refs.map((ref, i) => {
          const meeting = sources.meetings.find(
            (m) =>
              m.id === ref.meetingId &&
              m.serverId === (ref.serverId ?? sources.serverId),
          );
          const title =
            meeting?.title ??
            (ref.eventId ? "Transcript line" : "Source meeting");
          return (
            <button
              key={i}
              className="quiet ask-source"
              onClick={() => sources.open(ref)}
              title={title}
            >
              <IconFileText />
              {ref.index}
              <span>{title}</span>
              <IconArrowUpRight />
            </button>
          );
        })}
        <CopyButton label="Copy answer" value={line.text} />
        {thread && !chat.draft.shared && !thread.archived ? (
          <AnswerFeedback
            disabled={chat.locked}
            refresh={chat.retry}
            save={(rating, comment) =>
              ask(sources.account, {
                kind: "feedback",
                serverId: sources.serverId,
                conversationId: thread.id,
                messageId: line.id,
                rating,
                comment,
              })
            }
          />
        ) : null}
      </div>
    </article>
  );
}
function Question({ text, byline }: { text: string; byline?: ReactNode }) {
  return (
    <article className="ask-question">
      {byline ?? (
        <div className="ask-author">
          <IconUser aria-hidden /> You
        </div>
      )}
      <p>{text}</p>
    </article>
  );
}
function StartingPoints({
  attached,
  choose,
}: {
  attached: Attachment[];
  choose: (value: string) => void;
}) {
  const multiple = attached.length > 1;
  const title = multiple
    ? "Ask about these meetings"
    : attached.length
      ? "Ask about this meeting"
      : "Ask Chronote";
  const options = attached.length
    ? [
        multiple
          ? "What changed between these meetings?"
          : "What did we decide?",
        "Who owns the next steps?",
        "What still needs a decision?",
      ]
    : [
        "What changed this week?",
        "What are the open action items?",
        "Recap our most recent meeting.",
      ];
  return (
    <div className="ask-intro">
      <span className="tool-symbol">
        <IconSparkles aria-hidden />
      </span>
      <h2>{title}</h2>
      <p>
        {multiple
          ? `${attached.length} meetings attached. Compare decisions or follow a task from one meeting to the next.`
          : (attached[0]?.title ??
            "Find decisions, follow up on tasks or compare meetings in this server.")}
      </p>
      <div className="row wrap">
        {options.map((option) => (
          <button key={option} className="quiet" onClick={() => choose(option)}>
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}
export function Answers({
  ask,
  sources,
  choose,
}: {
  ask: AskState;
  sources: Sources;
  choose: (value: string) => void;
}) {
  const space = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const {
    messages,
    progress,
    issue,
    draft: { pending, attached },
  } = ask;
  useLayoutEffect(() => {
    const area = space.current;
    if (area && following.current && (messages.length || pending))
      area.scrollTop = area.scrollHeight;
  }, [messages, progress, pending, issue]);
  const first = !messages.length && !pending;
  useLayoutEffect(() => {
    const area = space.current;
    if (!area || first) return;
    const resize = new ResizeObserver(() => {
      if (following.current) area.scrollTop = area.scrollHeight;
    });
    resize.observe(area);
    return () => resize.disconnect();
  }, [first]);
  return (
    <div
      className="ask-feed scroll"
      role="region"
      aria-label="Conversation"
      tabIndex={0}
      ref={space}
      onScroll={(event) => {
        const element = event.currentTarget;
        if (first) return;
        following.current =
          element.scrollHeight - element.clientHeight - element.scrollTop < 90;
      }}
    >
      {first ? <StartingPoints attached={attached} choose={choose} /> : null}
      <div className="ask-lines">
        {messages.map((line) =>
          line.role === "user" ? (
            <Question
              key={line.id}
              text={line.text}
              byline={<Byline line={line} sources={sources} chat={ask} />}
            />
          ) : (
            <Reply key={line.id} line={line} sources={sources} chat={ask} />
          ),
        )}
        {pending ? (
          <>
            <Question text={pending.question} />
            {!issue ? (
              <article className="ask-response">
                <div className="ask-author waiting" role="status">
                  <IconSparkles aria-hidden />
                  {progress?.text
                    ? "Writing a reply…"
                    : progress?.activity
                      ? "Checking meeting sources…"
                      : "Thinking…"}
                </div>
                {progress?.text ? <NotesBody text={progress.text} /> : null}
              </article>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
