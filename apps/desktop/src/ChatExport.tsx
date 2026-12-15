import { useState } from "react";
import { IconDownload } from "@tabler/icons-react";
import {
  buildAskThreadExport,
  formatAskThreadText,
} from "../../../src/frontend/utils/askExport";
import type { AskThread } from "../../../src/types/desktopActions";
import type { LibraryAccount } from "./library";
import { ask, actionError, declined } from "./actions";
import { SaveCopyDialog, type ChatFormat } from "./SaveCopyDialog";

type Props = {
  account: LibraryAccount;
  serverId: string;
  thread: AskThread;
  disabled: boolean;
  refresh: () => void;
};
const choices: { value: ChatFormat; label: string; hint: string }[] = [
  { value: "ask-text", label: "Plain text", hint: ".txt" },
  { value: "ask-json", label: "Chat data", hint: "JSON · .json" },
];

async function prepare(
  { account, serverId, thread, refresh }: Props,
  format: ChatFormat,
) {
  const { conversation, messages } = await ask(account, {
    kind: "thread",
    serverId,
    conversationId: thread.id,
  }).catch((reason: unknown) => {
    if (declined(reason)) refresh();
    throw new Error(
      actionError(
        reason,
        "Couldn’t confirm access to this conversation. Try again.",
      ),
    );
  });
  if (
    conversation.id !== thread.id ||
    conversation.updatedAt !== thread.updatedAt
  )
    throw new Error(
      "This conversation changed. Open it again in History before saving a copy.",
    );
  const data = buildAskThreadExport({ serverId, conversation, messages });
  return {
    format,
    title: conversation.title,
    contents:
      format === "ask-text"
        ? formatAskThreadText(data)
        : JSON.stringify(data, null, 2),
  };
}

export function ChatExport(props: Props) {
  const [open, setOpen] = useState(false);
  const [format, choose] = useState<ChatFormat>("ask-text");
  return (
    <>
      <button
        className="icon"
        title="Export chat"
        aria-label="Export chat"
        disabled={props.disabled}
        onClick={() => setOpen(true)}
      >
        <IconDownload />
      </button>
      {open ? (
        <SaveCopyDialog
          account={props.account}
          title="Export chat"
          name={props.thread.title}
          close={() => setOpen(false)}
          choices={choices}
          value={format}
          choose={choose}
          prepare={() => prepare(props, format)}
          detail={
            format === "ask-json"
              ? "Includes the saved conversation, message IDs, timestamps and citations. The copy stays on your computer."
              : "Includes saved questions, answers and timestamps. Your unsent draft stays out of the file."
          }
        />
      ) : null}
    </>
  );
}
