import { z } from "zod";
import { normalizeTags, sameTags } from "../utils/tags";
import type { Response } from "express";
import type { MeetingHistory } from "../types/db";
import type {
  DesktopEditState,
  PersonalMeetingReceipt,
} from "../types/desktopMeetings";
import { readMeetingUpdateRevisions } from "../types/meetingUpdateDelivery";
import {
  initialMeetingUpdatePolicy,
  PublicationArchiveConflict,
} from "../types/meetingPublication";
import {
  updateMeetingArchiveService,
  updateMeetingTagsService,
} from "../services/meetingHistoryService";
import { createMeetingMentionReplacer } from "../services/meetingMentionService";
import {
  readMeetingForUpdate,
  updateMeeting,
  type MeetingUpdateActionInput,
} from "../services/meetingUpdateService";
import {
  normalizeMeetingName,
  resolveUniqueMeetingName,
} from "../services/meetingNameService";
import {
  runRuntimeApiOperation,
  type RuntimeApiOperation,
} from "../services/runtimeApiOperationService";
import {
  buildPersonalMeetingGuildId,
  resolveMeetingOwnerUserId,
} from "../utils/meetingOwnership";
import {
  buildImportedMeetingNotes,
  normalizeImportedNotes,
  normalizeImportedNotesSource,
  NOTES_EDITOR_MARKDOWN_BYTE_LIMIT,
} from "../utils/importedNotes";
import { importNotesSourceFields } from "../utils/importedNotesSchema";
import { resolveCaptureStatus } from "../utils/meetingCaptureNotice";

const id = z.string().trim().min(1).max(256);
const expected = z.strictObject({
  contentRevision: z.int().nonnegative(),
  notesVersion: z.int().positive(),
  accessVersion: z.int().nonnegative(),
  archived: z.boolean(),
});
const change = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("archive"), archived: z.boolean() }),
  z.strictObject({
    kind: z.literal("tags"),
    tags: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(50)
          .refine((tag) => !tag.includes(",")),
      )
      .max(20),
    expectedTags: z.array(z.string().max(100)).max(20),
  }),
  z.strictObject({
    kind: z.literal("rename"),
    name: z.string().trim().min(1).max(60),
  }),
  z.strictObject({
    kind: z.literal("notes"),
    mode: z.enum(["replace", "append"]),
    notes: z.string().min(1).max(NOTES_EDITOR_MARKDOWN_BYTE_LIMIT),
    ...importNotesSourceFields,
  }),
]);
const editRequest = z.strictObject({ id, serverId: id, expected, change });
type Request = z.infer<typeof editRequest>;
type Edit = Request["change"];
type Content = Pick<MeetingUpdateActionInput, "mutation" | "notesEdit">;
const conflict = { error: "meeting_changed" } as const;

export function desktopEditState(
  history: MeetingHistory,
  owner: string,
): DesktopEditState | undefined {
  if (
    history.guildId !== buildPersonalMeetingGuildId(owner) ||
    resolveMeetingOwnerUserId(history) !== owner
  )
    return;
  if (
    history.ownershipScope !== "personal" ||
    history.notesChannelId ||
    history.summaryMessageId
  )
    return;
  if (initialMeetingUpdatePolicy(history).kind !== "unpublished") return;
  const status = resolveCaptureStatus(history);
  if (status !== "complete" && status !== "interrupted") return;
  return {
    ...readMeetingUpdateRevisions(history),
    accessVersion: history.accessVersion ?? 0,
    archived: Boolean(history.archivedAt),
  };
}

function sameRevision(
  current: DesktopEditState | undefined,
  expected: DesktopEditState,
) {
  return (
    current?.contentRevision === expected.contentRevision &&
    current.notesVersion === expected.notesVersion &&
    current.accessVersion === expected.accessVersion &&
    current.archived === expected.archived
  );
}

async function contentMutation(
  history: MeetingHistory,
  change: Extract<Edit, { kind: "rename" | "notes" }>,
  signal: AbortSignal,
): Promise<Content | undefined> {
  if (change.kind === "rename") {
    const desiredName = normalizeMeetingName(change.name);
    if (!desiredName) return;
    const meetingName = await resolveUniqueMeetingName({
      guildId: history.guildId,
      desiredName,
      excludeMeetingId: history.meetingId,
      signal,
    });
    return { mutation: { kind: "rename", meetingName } };
  }
  const importedNotes = normalizeImportedNotes(change.notes);
  if (!importedNotes) return;
  const source = normalizeImportedNotesSource(change);
  const combined = buildImportedMeetingNotes({
    currentNotes: history.notes,
    importedNotes,
    mode: change.mode,
    source,
  });
  const notes = (await createMeetingMentionReplacer(history)).toMarkdown(
    combined,
  );
  if (
    !notes.trim() ||
    Buffer.byteLength(notes, "utf8") > NOTES_EDITOR_MARKDOWN_BYTE_LIMIT
  )
    return;
  return {
    mutation: { kind: "notes", notes, notesDelta: null },
    notesEdit: {
      expectedNotesVersion: history.notesVersion ?? 1,
      source: { type: "manual_import", importMode: change.mode, ...source },
    },
  };
}

async function saveTags(
  history: MeetingHistory,
  state: DesktopEditState,
  change: Extract<Edit, { kind: "tags" }>,
  operation: RuntimeApiOperation,
) {
  if (!sameTags(history.tags, change.expectedTags)) return conflict;
  const tags = normalizeTags(change.tags) ?? [];
  const saved = await operation.mutate(() =>
    updateMeetingTagsService(
      history.guildId,
      history.channelId_timestamp,
      tags,
      state.accessVersion,
      change.expectedTags,
    ),
  );
  return saved ? { edit: state, tags } : conflict;
}

async function saveArchive(
  user: string,
  key: MeetingUpdateActionInput["key"],
  state: DesktopEditState,
  archived: boolean,
  operation: RuntimeApiOperation,
) {
  if (archived === state.archived) return { edit: state };
  const saved = await operation.mutate(() =>
    updateMeetingArchiveService({
      ...key,
      archived,
      archivedByUserId: user,
      expectedAccessVersion: state.accessVersion,
    }),
  );
  return saved ? { edit: { ...state, archived } } : conflict;
}

async function save(
  user: string,
  input: Request,
  operation: RuntimeApiOperation,
) {
  if (input.serverId !== buildPersonalMeetingGuildId(user))
    return { error: "meeting_unavailable" };
  const key = { guildId: input.serverId, channelId_timestamp: input.id };
  const history = await operation.read(() =>
    readMeetingForUpdate(key, operation.signal),
  );
  if (
    !history ||
    history.channelId_timestamp !== input.id ||
    history.guildId !== input.serverId
  )
    return { error: "meeting_unavailable" };
  const state = desktopEditState(history, user);
  if (!state) return { error: "meeting_unavailable" };
  if (!sameRevision(state, input.expected)) return conflict;
  const { change } = input;
  if (change.kind === "archive") {
    return saveArchive(user, key, state, change.archived, operation);
  }
  if (change.kind === "tags")
    return saveTags(history, state, change, operation);
  const content = await contentMutation(history, change, operation.signal);
  if (!content)
    return {
      error: change.kind === "notes" ? "invalid_notes" : "invalid_name",
    };
  const result = await updateMeeting({
    ...content,
    key,
    operation,
    actor: { editedBy: user },
    expectedAccess: { version: history.accessVersion },
    canUpdate: (row) =>
      sameRevision(desktopEditState(row, user), input.expected),
  });
  if (result.kind === "conflict") return conflict;
  const updated = desktopEditState(result.history, user);
  if (!updated) return conflict;
  const receipt: PersonalMeetingReceipt = { edit: updated };
  if (change.kind === "rename") receipt.title = result.history.meetingName;
  else receipt.notes = result.history.notes;
  return receipt;
}

export async function serveDesktopEdit(
  res: Response,
  user: string,
  body: unknown,
) {
  res.set("Cache-Control", "private, no-store");
  const parsed = editRequest.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  try {
    const result = await runRuntimeApiOperation("desktop.edit", (operation) =>
      save(user, parsed.data, operation),
    );
    if ("error" in result) {
      const status =
        result.error === "meeting_unavailable"
          ? 404
          : result.error === "meeting_changed"
            ? 409
            : 400;
      res.status(status).json(result);
      return;
    }
    res.json(result);
  } catch (error) {
    if (error instanceof PublicationArchiveConflict) {
      res.status(409).json(conflict);
      return;
    }
    res.status(503).json({ error: "edit_unconfirmed" });
  }
}
