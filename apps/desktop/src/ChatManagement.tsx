import { useEffect, useRef, useState } from "react";
import {
  IconArchive,
  IconArrowLeft,
  IconCheck,
  IconRestore,
} from "@tabler/icons-react";
import {
  buildAskUrl,
  buildPublicAskUrl,
} from "../../../src/frontend/utils/askLinks";
import type {
  AskLibrary,
  AskThread,
  ShareVisibility,
} from "../../../src/types/desktopActions";
import { ActionConsent } from "./ActionConsent";
import {
  AudienceChoices,
  PublicCheck,
  chatAudiences,
  allowed,
} from "./Audience";
import { CopyButton } from "./StudioParts";
import {
  ask,
  actionError,
  declined,
  readWhileMounted,
  shareChat,
  uncertain,
} from "./actions";
import type { LibraryAccount } from "./library";
import type { Session } from "./session";
import type { AskState } from "./useAsk";

type Props = {
  account: LibraryAccount;
  serverId: string;
  chat: AskState;
  thread: AskThread;
  session: Session;
  close: () => void;
};
const changed =
  "The chat changed or a reply is in progress. Reload the conversation before making changes.";
function errorText(reason: unknown, writing: boolean) {
  if (declined(reason))
    return "This change isn’t available. Check your permissions, server settings and whether the chat uses a restricted meeting.";
  if (reason === "meeting_changed") return changed;
  if (writing && uncertain(reason))
    return "Chronote couldn’t confirm the change. Reload this chat to check what was saved.";
  return actionError(
    reason,
    "Couldn’t check this conversation. Check your connection.",
  );
}
function useEdit({ thread, serverId, chat, close }: Props) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const address = {
    serverId,
    conversationId: thread.id,
    updatedAt: thread.updatedAt,
  };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function save(request: () => Promise<AskThread>, after: () => void) {
    if (busy || error) return;
    setBusy(true);
    try {
      const result = await request();
      if (!mounted.current) return;
      chat.updated(result);
      after();
    } catch (reason) {
      if (mounted.current) setError(errorText(reason, true));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  function reload() {
    close();
    chat.retry();
  }
  return { address, busy, error, save, reload };
}
function Warning({ error, reload }: { error: string; reload: () => void }) {
  return (
    <div role="alert" className="action-failure">
      {error}
      <button className="secondary-button" onClick={reload}>
        Reload conversation
      </button>
    </div>
  );
}
export function ManageChat(props: Props) {
  const { account, thread, close } = props;
  const { address, error, busy, save, reload } = useEdit(props);
  const [name, setName] = useState(thread.title);
  const title = name.trim();
  const { archived } = thread;
  return (
    <div className="action-surface scroll">
      <section
        className="action-form chat-management"
        aria-label="Manage conversation"
      >
        <div className="row">
          <h1>Manage chat</h1>
          <button className="quiet push" disabled={busy} onClick={close}>
            Cancel
          </button>
        </div>
        {error ? (
          <Warning error={error} reload={reload} />
        ) : (
          <>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (title && title !== thread.title)
                  void save(
                    () => ask(account, { kind: "rename", ...address, title }),
                    close,
                  );
              }}
            >
              <label htmlFor="chat-name">Chat title</label>
              <input
                id="chat-name"
                maxLength={120}
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.currentTarget.value)}
              />
              <div className="row">
                <button
                  className="primary push"
                  disabled={busy || !title || title === thread.title}
                  type="submit"
                >
                  Save title
                </button>
              </div>
            </form>
            <div className="chat-archive confirm-row">
              <p className="action-hint">
                {archived
                  ? "Restore this chat to My chats to continue the conversation."
                  : "Move this conversation to Archived in History. You can restore it later."}
              </p>
              <button
                className="secondary-button"
                disabled={busy || title !== thread.title}
                onClick={() =>
                  save(
                    () =>
                      ask(account, {
                        kind: "archive",
                        ...address,
                        archived: !archived,
                      }),
                    close,
                  )
                }
              >
                {archived ? <IconRestore /> : <IconArchive />}
                {archived ? "Restore chat" : "Archive chat"}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

type Choice = { visibility: ShareVisibility; acknowledgePublic: boolean };
function Review({
  next,
  busy,
  back,
  apply,
}: {
  next: ShareVisibility;
  busy: boolean;
  back: () => void;
  apply: (change: Choice) => void;
}) {
  const [checked, acknowledge] = useState(false);
  const removing = next === "private";
  return (
    <>
      <div className="share-review">
        <h2>
          {removing
            ? "Stop sharing this conversation?"
            : chatAudiences[next].name}
        </h2>
        <p>{chatAudiences[next].body}</p>
        <p>
          {removing
            ? "The link stops working. Sharing this chat again can make its old link work again. People can keep copies they saved."
            : "The whole conversation is visible, including your questions, answers, citations and account name. Anyone who can read it can save a copy. If you add replies from the website, those will be visible too."}
        </p>
      </div>
      {next === "public" ? (
        <PublicCheck
          subject="chat"
          acknowledged={checked}
          acknowledge={acknowledge}
        />
      ) : null}
      <div className="row wrap confirm-row">
        <button className="quiet" onClick={back} disabled={busy}>
          <IconArrowLeft />
          Back
        </button>
        <button
          className="primary push"
          onClick={() =>
            apply({ visibility: next, acknowledgePublic: checked })
          }
          disabled={busy || (next === "public" && !checked)}
        >
          {busy
            ? "Saving…"
            : removing
              ? "Stop sharing"
              : next === "public"
                ? "Share publicly"
                : "Share with server"}
        </button>
      </div>
    </>
  );
}

function usePolicy({ account, serverId, thread }: Props) {
  const [policy, setPolicy] = useState<AskLibrary["policy"]>();
  const [error, setError] = useState("");
  const [{ id, updatedAt }] = useState(thread);
  useEffect(() => {
    setPolicy(undefined);
    setError("");
    return readWhileMounted(
      () => ask(account, { serverId, kind: "settings", conversationId: id }),
      (result) => {
        if (result.current?.updatedAt !== updatedAt) setError(changed);
        else setPolicy(result.policy);
      },
      (reason) => setError(errorText(reason, false)),
    );
  }, [account, serverId, id, updatedAt]);
  return { policy, error };
}

function ShareForm(props: Props & { edit: ReturnType<typeof useEdit> }) {
  const { account, serverId, session, thread } = props;
  const { visibility } = thread;
  const [next, select] = useState(visibility);
  const [review, setReview] = useState(false);
  const [saved, setSaved] = useState(false);
  const { address, error, busy, save, reload } = props.edit;
  const current = usePolicy(props);
  const message = error || current.error;
  const { policy } = current;
  if (message) return <Warning error={message} reload={reload} />;
  if (!policy) return <p role="status">Checking chat sharing…</p>;
  if (review)
    return (
      <Review
        next={next}
        busy={busy}
        back={() => setReview(false)}
        apply={(change) =>
          save(
            () =>
              shareChat(account, { kind: "shareChat", ...address, ...change }),
            () => {
              setReview(false);
              setSaved(true);
            },
          )
        }
      />
    );
  const args = {
    origin: session.endpoints.portal,
    serverId,
    conversationId: thread.id,
  };
  const url =
    visibility === "public"
      ? buildPublicAskUrl(args)
      : buildAskUrl({ ...args, listMode: "shared" });
  const selected = next !== visibility;
  return (
    <>
      {saved ? (
        <p role="status" className="action-success">
          <IconCheck />
          {visibility === "private" ? "Chat is private." : "Chat link ready."}
        </p>
      ) : null}
      <AudienceChoices
        subject="chat"
        visibility={visibility}
        policy={thread.archived ? "off" : policy}
        next={next}
        select={(choice) => {
          setSaved(false);
          select(choice);
        }}
      />
      {selected ? (
        <div className="row wrap confirm-row">
          <button className="quiet" onClick={() => select(visibility)}>
            Cancel
          </button>
          <button className="primary push" onClick={() => setReview(true)}>
            Review chat sharing
          </button>
        </div>
      ) : visibility !== "private" &&
        allowed(policy, visibility) &&
        !thread.archived ? (
        <div className="row confirm-row">
          <span className="push">
            <CopyButton label="Copy chat link" value={url} />
          </span>
        </div>
      ) : null}
    </>
  );
}

export function ShareChat(props: Props) {
  const edit = useEdit(props);
  return (
    <div className="action-surface scroll">
      <section
        className="action-form chat-management"
        aria-label="Share conversation"
      >
        <div className="row">
          <h1>Share chat</h1>
          <button
            className="secondary-button push"
            disabled={edit.busy}
            onClick={props.close}
          >
            Done
          </button>
        </div>
        <strong className="chat-title">{props.thread.title}</strong>
        <ActionConsent channel="chats" session={props.session}>
          <ShareForm {...props} edit={edit} />
        </ActionConsent>
      </section>
    </div>
  );
}
