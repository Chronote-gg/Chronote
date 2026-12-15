import { useState, type FormEvent } from "react";
import {
  IconBrandDiscord,
  IconPlus,
  IconUser,
  IconX,
  IconArrowLeft,
} from "@tabler/icons-react";
import type { PersonalRecipients } from "../../../src/types/desktopActions";
import type { DesktopServer } from "../../../src/types/desktopMeetings";
import { CopyButton } from "./StudioParts";
import type { EditorControls } from "./Sharing";

type Target = { kind: "Person" | "Server"; id: string };
type Props = EditorControls & {
  state: PersonalRecipients;
  servers: DesktopServer[];
  url: string;
};
function targets({ userIds, guildIds }: PersonalRecipients): Target[] {
  return [
    ...userIds.map((id) => ({ kind: "Person" as const, id })),
    ...guildIds.map((id) => ({ kind: "Server" as const, id })),
  ];
}
function same(a: Target, b: Target) {
  return a.kind === b.kind && a.id === b.id;
}
function description(target: Target, servers: DesktopServer[]) {
  if (target.kind === "Person") return "Discord user";
  return (
    servers.find((server) => server.id === target.id)?.name ?? "Discord server"
  );
}
function RecipientsList({
  rows,
  servers,
  remove,
  label,
}: {
  rows: Target[];
  servers: DesktopServer[];
  remove?: (target: Target) => void;
  label: string;
}) {
  if (!rows.length) return null;
  return (
    <section className="recipient-group" aria-label={label}>
      <h2>
        {label} <small>{rows.length}</small>
      </h2>
      <ul>
        {rows.map((target) => {
          const { kind, id } = target;
          const Icon = kind === "Person" ? IconUser : IconBrandDiscord;
          return (
            <li className="row" key={kind + id}>
              <Icon aria-hidden />
              <span>
                <strong>{description(target, servers)}</strong>
                <span className="recipient-id">{id}</span>
              </span>
              {remove ? (
                <button
                  className="icon push"
                  aria-label={"Remove " + kind.toLowerCase() + " " + id}
                  title="Remove"
                  onClick={() => remove(target)}
                >
                  <IconX />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
function AddRecipient({
  rows,
  servers,
  add,
  onTyping,
}: {
  rows: Target[];
  servers: DesktopServer[];
  add: (target: Target) => void;
  onTyping: (value: boolean) => void;
}) {
  const [kind, setKind] = useState<Target["kind"]>("Person");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  function update(next: string) {
    setValue(next);
    setError("");
    onTyping(Boolean(next.trim()));
  }
  function change(next: Target["kind"]) {
    setKind(next);
    update("");
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const id = value.trim();
    if (!/^\d{5,25}$/.test(id)) {
      setError("Use a Discord ID with 5 to 25 digits.");
      return;
    }
    const target = { kind, id };
    if (rows.some((row) => same(row, target))) {
      setError("Already on the list.");
      return;
    }
    if (rows.filter((row) => row.kind === kind).length >= 50) {
      setError("You can share with up to 50 people and 50 servers.");
      return;
    }
    add(target);
    update("");
  }
  const label = kind === "Person" ? "Discord user ID" : "Discord server ID";
  return (
    <form className="recipient-form" onSubmit={submit}>
      <div className="row" role="group" aria-label="Recipient type">
        <button
          type="button"
          className="quiet"
          aria-pressed={kind === "Person"}
          onClick={() => change("Person")}
        >
          <IconUser />
          Person
        </button>
        <button
          type="button"
          className="quiet"
          aria-pressed={kind === "Server"}
          onClick={() => change("Server")}
        >
          <IconBrandDiscord />
          Server
        </button>
      </div>
      <div className="row">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={label}
          aria-label={label}
          aria-invalid={!!error}
          aria-describedby="target-help"
          value={value}
          onChange={(e) => update(e.currentTarget.value)}
        />
        <button
          type="submit"
          className="secondary-button"
          disabled={!value.trim()}
        >
          <IconPlus />
          Add
        </button>
      </div>
      {kind === "Server" && servers.length ? (
        <select
          aria-label="Choose a Discord server"
          value={servers.some((s) => s.id === value) ? value : ""}
          onChange={(e) => update(e.currentTarget.value)}
        >
          <option value="">Or choose a server…</option>
          {servers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      ) : null}
      <p className="action-hint" id="target-help">
        {kind === "Server"
          ? "All members of a shared server can open this personal meeting."
          : "In Discord, enable Developer Mode, then right-click a person and copy their user ID."}
      </p>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
export function Recipients({
  state,
  item,
  servers,
  url,
  busy,
  save,
  begin,
}: Props) {
  const original = targets(state);
  const [rows, updateRows] = useState(original);
  function setRows(next: Target[]) {
    begin("edit");
    updateRows(next);
  }
  const [review, setReview] = useState(false);
  const [typing, setTyping] = useState(false);
  const added = rows.filter(
    (target) => !original.some((row) => same(row, target)),
  );
  const removed = original.filter(
    (target) => !rows.some((row) => same(row, target)),
  );
  const dirty = added.length + removed.length > 0;
  function apply() {
    const byKind = (kind: Target["kind"]) =>
      rows.filter((row) => row.kind === kind).map((row) => row.id);
    save({
      kind: "grants",
      serverId: item.serverId,
      id: item.id,
      revision: state.revision,
      userIds: byKind("Person"),
      guildIds: byKind("Server"),
    });
  }
  if (review)
    return (
      <>
        <p className="action-hint">
          Review each Discord ID. New viewers can read this meeting and open any
          available transcript and audio. Removing one way to access it won’t
          remove access through another server.
        </p>
        <RecipientsList rows={added} servers={servers} label="Give access" />
        <RecipientsList
          rows={removed}
          servers={servers}
          label="Remove access"
        />
        <div className="row wrap confirm-row">
          <button
            className="quiet"
            disabled={busy}
            onClick={() => {
              begin("edit");
              setReview(false);
            }}
          >
            <IconArrowLeft />
            Edit list
          </button>
          <button className="primary push" onClick={apply} disabled={busy}>
            {busy ? "Saving…" : "Save sharing"}
          </button>
        </div>
      </>
    );
  return (
    <>
      <p className="action-hint">
        You own this personal meeting. Only you and the people or servers you
        share it with can open the meeting link.
      </p>
      <AddRecipient
        rows={rows}
        servers={servers}
        add={(target) => setRows([...rows, target])}
        onTyping={setTyping}
      />
      {rows.length ? (
        <RecipientsList
          label={dirty ? "Proposed access" : "Shared with"}
          rows={rows}
          servers={servers}
          remove={(target) => setRows(rows.filter((row) => !same(row, target)))}
        />
      ) : (
        <p className="action-hint">
          {dirty
            ? "Saving this list will remove all shared access."
            : "Only you have access."}
        </p>
      )}
      <div className="row wrap confirm-row">
        {dirty ? (
          <button className="quiet" onClick={() => setRows(original)}>
            Undo changes
          </button>
        ) : (
          <CopyButton label="Copy meeting link" value={url} />
        )}
        <button
          className="primary push"
          disabled={!dirty || typing}
          onClick={() => {
            begin("review");
            setReview(true);
          }}
        >
          Review changes
        </button>
      </div>
      {typing ? (
        <small>Add the ID or clear the field before reviewing.</small>
      ) : null}
    </>
  );
}
