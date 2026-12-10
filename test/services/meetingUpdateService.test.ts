/** @jest-environment node */
jest.mock("../../src/services/notionAutomationService", () => ({
  maybeAutoSyncMeetingNotes: jest.fn(async () => {}),
}));
jest.mock("../../src/services/meetingUpdateDeliveryWorkerService", () => ({
  verifyMeetingUpdateDeliveryReadiness: jest.fn(async () => {}),
}));
import {
  updateMeetingNotesService,
  updateMeetingNameService,
} from "../../src/services/meetingHistoryService";
import { getMeetingUpdateDeliveryRepository } from "../../src/db";
import { updateSavedMeetingAccess } from "../../src/repositories/savedMeetingAccessRepository";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { maybeAutoSyncMeetingNotes } from "../../src/services/notionAutomationService";
import { updateMeeting } from "../../src/services/meetingUpdateService";
import type { MeetingHistory } from "../../src/types/db";
import {
  regenerationChanges,
  regenerationNotesEdit,
  regenerationPayload,
  regenerationRow,
} from "../repositories/meetingRegenerationContract";
import {
  history,
  key,
  pending,
  pointers,
} from "../types/meetingUpdateDelivery.fixture";

beforeEach(() => {
  resetMockStore();
  jest.clearAllMocks();
});
function fixture() {
  const row = {
    ...history(),
    ...pointers,
    notesVersion: 1,
    contentRevision: 1,
    updateDelivery: pending(),
    notesDelta: { ops: [{ insert: "Old" }] },
  };
  getMockStore().meetingHistoryByGuild.set(key.guildId, [row]);
  return row;
}
const edit = () =>
  updateMeetingNotesService({
    ...key,
    notes: "Edited synthetic notes",
    notesDelta: null,
    notesVersion: 2,
    editedBy: "synthetic-editor",
    expectedPreviousVersion: 1,
    source: {
      type: "manual_import",
      importMode: "replace",
      sourceName: "Synthetic file",
    },
  });
test("acknowledged notes save retains canonical audit and durable requested body without invoking Discord", async () => {
  fixture();
  expect(await edit()).toBe(true);
  const row = await getMeetingUpdateDeliveryRepository().getStrong(key);
  expect(row).toMatchObject({
    notes: "Edited synthetic notes",
    notesVersion: 2,
    contentRevision: 2,
    updateDelivery: {
      parts: { notesBody: { desired: 2, acknowledged: 0 } },
      progress: { kind: "pending" },
    },
  });
  expect(row?.notesDelta).toBeUndefined();
  expect(row?.notesHistory?.at(-1)).toMatchObject({
    version: 2,
    editedBy: "synthetic-editor",
    source: { type: "manual_import", importMode: "replace" },
  });
  expect(maybeAutoSyncMeetingNotes).toHaveBeenCalledTimes(1);
  expect(
    jest.mocked(maybeAutoSyncMeetingNotes).mock.calls[0][0].contentRevision,
  ).toBe(2);
});
test("only a new eligible edit after restoring access requeues Discord publication", async () => {
  const repository = getMeetingUpdateDeliveryRepository();
  const initial = fixture();
  expect(await updateSavedMeetingAccess(initial, [])).toBe(true);
  expect(await edit()).toBe(true);
  const restricted = (await repository.getStrong(key))!;
  expect(restricted).toMatchObject({ accessPublicationPaused: true });
  expect(restricted.updateDeliveryDueAt).toBeUndefined();
  expect(maybeAutoSyncMeetingNotes).not.toHaveBeenCalled();

  expect(await updateSavedMeetingAccess(restricted, null)).toBe(true);
  expect(await repository.getStrong(key)).toMatchObject({
    accessVersion: 2,
    accessPublicationPaused: true,
  });
  expect(
    (await repository.getStrong(key))?.updateDeliveryDueAt,
  ).toBeUndefined();

  expect(
    await updateMeetingNameService({ ...key, meetingName: "Updated title" }),
  ).toBe(true);
  const renamed = (await repository.getStrong(key))!;
  expect(renamed.accessPublicationPaused).toBeUndefined();
  expect(renamed.updateDeliveryDueAt).toEqual(expect.any(Number));
});
test("a current allowed edit can save notes to a restricted meeting", async () => {
  const row = fixture();
  expect(await updateSavedMeetingAccess(row, ["synthetic-editor"])).toBe(true);
  const result = await updateMeeting({
    key,
    actor: { editedBy: "synthetic-editor" },
    expectedAccess: { version: 1 },
    mutation: { kind: "notes", notes: "Restricted notes" },
    notesEdit: { expectedNotesVersion: 1 },
  });
  expect(result).toMatchObject({
    kind: "saved",
    history: { notes: "Restricted notes", accessVersion: 1 },
  });
  expect(maybeAutoSyncMeetingNotes).not.toHaveBeenCalled();
});
test("notes conflict preserves canonical content and intent and invokes no Notion hook", async () => {
  const row = fixture();
  row.notesVersion = 3;
  const before = structuredClone(row);
  expect(await edit()).toBe(false);
  expect(await getMeetingUpdateDeliveryRepository().getStrong(key)).toEqual(
    before,
  );
  expect(maybeAutoSyncMeetingNotes).not.toHaveBeenCalled();
});
test("two concurrent corrections of the same notes version: exactly one is applied", async () => {
  fixture();
  const correction = (notes: string) =>
    updateMeetingNotesService({
      ...key,
      notes,
      notesVersion: 2,
      editedBy: "synthetic-editor",
      expectedPreviousVersion: 1,
    });
  const results = await Promise.all([
    correction("Synthetic correction A"),
    correction("Synthetic correction B"),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const row = await getMeetingUpdateDeliveryRepository().getStrong(key);
  expect(row).toMatchObject({
    notes: results[0] ? "Synthetic correction A" : "Synthetic correction B",
    notesVersion: 2,
    contentRevision: 2,
  });
  expect(
    row?.notesHistory?.filter(({ version }) => version === 2),
  ).toHaveLength(1);
});
test("rename retains pending notes body and requests both titles without a notes version increment", async () => {
  fixture();
  expect(
    await updateMeetingNameService({
      ...key,
      meetingName: "Synthetic renamed meeting",
    }),
  ).toBe(true);
  expect(
    await getMeetingUpdateDeliveryRepository().getStrong(key),
  ).toMatchObject({
    meetingName: "Synthetic renamed meeting",
    notesVersion: 1,
    contentRevision: 2,
    updateDelivery: {
      parts: {
        notesBody: { desired: 1, acknowledged: 0 },
        notesTitle: { desired: 2, acknowledged: 0 },
        summaryTitle: { desired: 2, acknowledged: 0 },
      },
    },
  });
  expect(maybeAutoSyncMeetingNotes).not.toHaveBeenCalled();
});
test("ordinary notes save retains an explicit stored-only publication hold", async () => {
  const row = fixture();
  row.updateDelivery.policy = { kind: "held", reason: "stored_only" };
  expect(await edit()).toBe(true);
  expect(
    await getMeetingUpdateDeliveryRepository().getStrong(key),
  ).toMatchObject({
    contentRevision: 2,
    updateDelivery: { policy: { kind: "held", reason: "stored_only" } },
  });
});
function seedRegeneration(patch: Partial<MeetingHistory> = {}) {
  const row = { ...regenerationRow(), ...patch };
  getMockStore().meetingHistoryByGuild.set(key.guildId, [row]);
  return row;
}
const regenerate = (notes: string | undefined) =>
  updateMeeting({
    key,
    mutation: { kind: "regeneration", changes: regenerationChanges(notes) },
    actor: { editedBy: "requester" },
    notesEdit: notes === undefined ? undefined : regenerationNotesEdit,
    regeneration: regenerationPayload(),
  });
test("regeneration commits through updateMeeting and syncs Notion once", async () => {
  seedRegeneration();
  const result = await regenerate("Regenerated notes");
  expect(result.kind).toBe("saved");
  expect(
    await getMeetingUpdateDeliveryRepository().getStrong(key),
  ).toMatchObject({
    notes: "Regenerated notes",
    notesVersion: 2,
    processingRetry: { status: "succeeded" },
    updateDeliveryQueue: "meeting-update:v1",
  });
  expect(maybeAutoSyncMeetingNotes).toHaveBeenCalledTimes(1);
});
test("regeneration of a never-posted meeting saves for the portal only", async () => {
  seedRegeneration({
    notesChannelId: undefined,
    notesMessageIds: undefined,
    updateDelivery: undefined,
  });
  expect((await regenerate("Regenerated notes")).kind).toBe("saved");
  const saved = await getMeetingUpdateDeliveryRepository().getStrong(key);
  expect(saved?.updateDelivery?.policy).toEqual({ kind: "unpublished" });
  expect(saved).not.toHaveProperty("updateDeliveryQueue");
});
test("summary-only regeneration conflicts before writing when notes moved", async () => {
  const row = seedRegeneration({ notesVersion: 2 });
  expect(await regenerate(undefined)).toEqual({ kind: "conflict" });
  expect(await getMeetingUpdateDeliveryRepository().getStrong(key)).toEqual(
    row,
  );
  expect(maybeAutoSyncMeetingNotes).not.toHaveBeenCalled();
});
