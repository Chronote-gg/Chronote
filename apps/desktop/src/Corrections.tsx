import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  IconArrowLeft,
  IconCheck,
  IconChevronDown,
  IconFileText,
  IconRefresh,
  IconSparkles,
} from "@tabler/icons-react";
import type {
  CorrectionPreview,
  CorrectionReceipt,
} from "../../../src/types/desktopActions";
import type { DesktopMeetingDetails } from "../../../src/types/desktopMeetings";
import type { MeetingKey, LibraryAccount } from "./library";
import { actionError, correct, declined, uncertain } from "./actions";
import { NotesBody } from "./NotesBody";
import "./corrections.css";

type Proposal = Extract<CorrectionPreview, { changed: true }>;
type Props = {
  account: LibraryAccount;
  item: MeetingKey;
  meeting: DesktopMeetingDetails;
  finish: (receipt?: CorrectionReceipt) => void;
  writing: (active: boolean) => void;
};
type Issue = { message: string; reload?: boolean };

function issueFor(reason: unknown, applying: boolean): Issue {
  if (reason === "meeting_changed")
    return {
      message:
        "The notes or meeting access changed. Reload the meeting and review a fresh proposal.",
      reload: true,
    };
  if (declined(reason))
    return {
      message: applying
        ? "The proposal expired or is no longer available to this account. Reload the notes before generating another."
        : "You can’t correct these notes with this account.",
      reload: true,
    };
  if (applying && uncertain(reason))
    return {
      message:
        "Chronote couldn’t confirm the save. Reload the notes to see whether the correction was applied.",
      reload: true,
    };
  return {
    message: actionError(
      reason,
      "Couldn’t generate a proposal. Your instructions are still here.",
    ),
  };
}

function useProposalTime(expiresAtMs: number) {
  const [expired, setExpired] = useState(() => Date.now() >= expiresAtMs);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setExpired(true),
      Math.max(0, expiresAtMs - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAtMs]);
  return expired;
}
function Difference({ diff }: { diff: string }) {
  return (
    <div
      className="correction-diff"
      aria-label="Removed and added lines"
      role="group"
    >
      {diff.split("\n").map((line, i) => {
        if (line.startsWith("+ ")) return <ins key={i}>{line}</ins>;
        if (line.startsWith("- ")) return <del key={i}>{line}</del>;
        return <span key={i}>{line}</span>;
      })}
    </div>
  );
}
function CorrectionHeading({
  notes,
  review,
}: {
  notes: string;
  review: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <div className="row wrap correction-heading">
        <h1>{review ? "Review correction" : "Suggest a correction"}</h1>
        <button
          className="correction-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Current notes <IconChevronDown />
        </button>
      </div>
      {expanded && (
        <section
          className="correction-reference proposal-text"
          aria-label="Current notes"
        >
          <NotesBody text={notes} />
        </section>
      )}
    </>
  );
}
function ReviewNotice({
  busy,
  expired,
  discord,
  expiresAtMs,
}: {
  busy: boolean;
  expired: boolean;
  discord: boolean;
  expiresAtMs: number;
}) {
  if (busy)
    return (
      <p className="action-hint" role="status">
        Saving notes and updating the summary…
      </p>
    );
  if (expired)
    return (
      <p className="action-hint" role="status">
        This proposal expired. Revise the request to generate a new one.
      </p>
    );
  const deadline = new Date(expiresAtMs);
  return (
    <p className="action-hint">
      {discord
        ? "May update Discord posts and connected exports."
        : "Review the changes."}{" "}
      <span className="correction-expiry">
        Expires at{" "}
        <time dateTime={deadline.toISOString()}>
          {deadline.toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          })}
        </time>
        .
      </span>
    </p>
  );
}
export function CorrectionReview({
  children,
  scrollRef,
  discord,
  proposal,
  busy,
  apply,
  revise,
  locked,
}: {
  children?: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
  discord: boolean;
  proposal: Proposal;
  busy: boolean;
  apply: () => void;
  revise: () => void;
  locked: boolean;
}) {
  const notice = useId();
  const [full, setFull] = useState(false);
  const expired = useProposalTime(proposal.expiresAtMs);
  return (
    <>
      <div
        className="correction-content scroll"
        role="region"
        aria-label="Review proposed changes"
        tabIndex={0}
        ref={scrollRef}
      >
        {children}
        <div
          className="row wrap proposal-switch"
          role="group"
          aria-label="Proposal view"
        >
          <button aria-pressed={!full} onClick={() => setFull(false)}>
            Changes
          </button>
          <button aria-pressed={full} onClick={() => setFull(true)}>
            <IconFileText />
            Proposed notes
          </button>
        </div>
        {full ? (
          <section aria-label="Proposed notes" className="proposal-text">
            <NotesBody text={proposal.proposed} />
          </section>
        ) : (
          <Difference diff={proposal.diff} />
        )}
      </div>
      {!locked && (
        <footer className="correction-decision">
          <div id={notice}>
            <ReviewNotice
              busy={busy}
              expired={expired}
              discord={discord}
              expiresAtMs={proposal.expiresAtMs}
            />
          </div>
          <div className="row wrap">
            <button className="quiet" onClick={revise} disabled={busy}>
              <IconArrowLeft />
              Revise request
            </button>
            <button
              className="primary push"
              aria-describedby={notice}
              onClick={apply}
              disabled={busy || expired}
            >
              <IconCheck />
              {busy ? "Applying…" : "Apply correction"}
            </button>
          </div>
        </footer>
      )}
    </>
  );
}
function CorrectionIssue({
  issue,
  reload,
}: {
  issue: Issue;
  reload: () => void;
}) {
  return (
    <div role="alert" className="action-failure">
      {issue.message}
      {issue.reload ? (
        <button className="secondary-button" onClick={reload}>
          <IconRefresh />
          Reload notes
        </button>
      ) : null}
    </div>
  );
}

function Instruction({
  field,
  suggestion,
  busy,
  locked,
  unchanged,
  submit,
  change,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  suggestion: string;
  busy: boolean;
  locked: boolean;
  unchanged: boolean;
  submit: () => void;
  change: (value: string) => void;
}) {
  return (
    <>
      <p className="action-hint">
        Chronote uses the current notes and any saved transcript, even when
        transcript viewing is off. Review the result before changing the
        meeting.
      </p>
      <div className="correction-instruction">
        <label htmlFor="correction-instruction">What should change?</label>
        <textarea
          id="correction-instruction"
          ref={field}
          value={suggestion}
          rows={5}
          maxLength={1500}
          placeholder="For example, the check-in moved to Thursday at 10."
          disabled={busy || locked}
          onChange={(e) => change(e.currentTarget.value)}
        />
        <small>{suggestion.length} / 1,500</small>
      </div>
      {unchanged ? (
        <p className="action-hint" role="status">
          No changes proposed. Try a more specific correction.
        </p>
      ) : null}
      {!locked ? (
        <div className="row wrap confirm-row">
          <button
            className="primary push"
            disabled={!suggestion.trim() || busy}
            onClick={submit}
          >
            <IconSparkles />
            {busy ? "Generating…" : "Generate proposal"}
          </button>
        </div>
      ) : null}
    </>
  );
}

function CorrectionForm({ meeting, account, item, finish, writing }: Props) {
  const [suggestion, setSuggestion] = useState("");
  const [preview, setPreview] = useState<CorrectionPreview>();
  const [issue, setIssue] = useState<Issue>();
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const proposal = preview?.changed ? preview : undefined;
  const notesVersion = meeting.notesVersion;
  const { id, serverId } = item;
  async function submit() {
    if (!notesVersion || busy || !suggestion.trim() || issue?.reload) return;
    setBusy(true);
    setIssue(undefined);
    try {
      if (proposal) {
        if (Date.now() >= proposal.expiresAtMs) {
          setIssue({
            message: "The proposal has expired. Revise your request.",
          });
          return;
        }
        writing(true);
        const receipt = await correct(account, {
          kind: "apply",
          id,
          serverId,
          proposalId: proposal.proposalId,
        });
        if (frame.current) finish(receipt);
      } else {
        setPreview(
          await correct(account, {
            kind: "suggest",
            id,
            serverId,
            suggestion: suggestion.trim(),
            notesVersion,
          }),
        );
      }
    } catch (reason) {
      setIssue(issueFor(reason, Boolean(proposal)));
    } finally {
      if (proposal) writing(false);
      setBusy(false);
      frame.current?.scrollTo({ top: 0 });
    }
  }
  function revise() {
    setIssue(undefined);
    setPreview(undefined);
    window.requestAnimationFrame(() => field.current?.focus());
  }
  useEffect(() => {
    if (proposal) frame.current?.focus({ preventScroll: true });
  }, [proposal]);
  const heading = (
    <>
      <CorrectionHeading review={!!proposal} notes={meeting.notes} />
      {issue && <CorrectionIssue issue={issue} reload={() => finish()} />}
    </>
  );
  return (
    <section
      className="action-form correction-editor"
      aria-label="Notes correction"
    >
      {proposal ? (
        <CorrectionReview
          scrollRef={frame}
          discord={!meeting.personal}
          proposal={proposal}
          busy={busy}
          apply={submit}
          revise={revise}
          locked={!!issue?.reload}
        >
          {heading}
          <p className="instruction-quote">{suggestion}</p>
        </CorrectionReview>
      ) : (
        <div ref={frame} className="correction-content scroll">
          {heading}
          <Instruction
            field={field}
            suggestion={suggestion}
            busy={busy}
            locked={!!issue?.reload}
            unchanged={preview?.changed === false}
            submit={submit}
            change={(value) => {
              setSuggestion(value);
              setPreview(undefined);
              setIssue(undefined);
            }}
          />
          {busy && (
            <span role="status" className="action-hint">
              Checking the correction against the meeting…
            </span>
          )}
        </div>
      )}
    </section>
  );
}
export function Corrections(props: Props) {
  return (
    <div className="correction-layout">
      <aside
        className="correction-original scroll"
        aria-label="Current notes"
        tabIndex={0}
      >
        <h2>Current notes</h2>
        <NotesBody text={props.meeting.notes} />
      </aside>
      <CorrectionForm {...props} />
    </div>
  );
}
