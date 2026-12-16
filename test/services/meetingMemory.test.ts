/** @jest-environment node */
import type { MeetingHistory } from "../../src/types/db";
import { config } from "../../src/services/configService";
import { reviewMeetingTopics } from "../../src/services/meetingMemoryReview";
import {
  readMemoryPolicy,
  useLegacyHistory,
} from "../../src/services/meetingMemoryPolicy";
import { resolveMeetingMemory } from "../../src/services/meetingMemoryService";
import {
  topicForSave,
  sourceTopic,
  validTopic,
} from "../../src/services/meetingMemoryTopics";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import {
  listRecentMeetingsForChannelService,
  listRecentMeetingsForGuildService,
} from "../../src/services/meetingHistoryService";
import { getConfigOverrideForScope } from "../../src/services/configOverridesService";
import { history } from "./meetingDelivery.fixture";
import type { MeetingNotesInput } from "../../src/types/meeting-data";

jest.mock("../../src/services/configOverridesService", () => ({
  getConfigOverrideForScope: jest.fn(),
}));
jest.mock("../../src/services/meetingHistoryService", () => ({
  listRecentMeetingsForChannelService: jest.fn(),
  listRecentMeetingsForGuildService: jest.fn(),
}));
jest.mock("../../src/services/meetingAccessService", () => ({
  checkUserMeetingAccess: jest.fn(),
}));

const now = Date.now();
const day = 86400000;
const epoch = "26f30ada-a611-4162-96c3-fd87c453b32d";
const policy = { enabled: true, epoch, since: now - 60 * day };
const signal = new AbortController().signal;
const target = history({
  meetingId: "current",
  timestamp: new Date(now).toISOString(),
});
const { guildId, channelId } = target;
const get = jest.mocked(getConfigOverrideForScope);
const recent = jest.mocked(listRecentMeetingsForChannelService);
const all = jest.mocked(listRecentMeetingsForGuildService);
const allowed = jest.mocked(checkUserMeetingAccess);
const initial = { ...config.context };

function setting(value: unknown = policy) {
  return {
    configKey: "context.meetingMemory",
    value,
    scopeId: "server#" + guildId,
    updatedAt: new Date().toISOString(),
    updatedBy: "manager",
  };
}
function source(
  topic = "community gardens",
  overrides: Partial<MeetingHistory> = {},
): MeetingHistory {
  return history({
    meetingId: "prior",
    timestamp: new Date(now - day).toISOString(),
    notes: topic + " are thriving.",
    notesVersion: 1,
    delivery: {
      notes: { outcome: "complete", intended: 1, sent: 1, errors: [] },
    },
    memoryTopic: {
      epoch,
      start: 0,
      length: topic.length,
      destination: target.textChannelId!,
      contentRevision: 0,
    },
    status: "complete",
    notesChannelId: target.textChannelId,
    ...overrides,
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  config.context.enableMemory = true;
  config.context.memoryDepth = 5;
  get.mockResolvedValue(setting());
  recent.mockResolvedValue([target, source()]);
});
afterEach(() => {
  jest.restoreAllMocks();
  Object.assign(config.context, initial);
});

test("the notes pass sees only distinct current topics in its own room and destination", async () => {
  recent.mockResolvedValue([
    target,
    source(),
    source("community gardens"),
    source("jardins partagés"),
    source("other room", { channelId: "other" }),
    source("different audience", {
      textChannelId: "other",
      notesChannelId: "other",
    }),
  ]);
  expect(await resolveMeetingMemory(target, signal)).toEqual({
    epoch,
    topics: ["community gardens", "jardins partagés"],
  });
  expect(recent).toHaveBeenCalledWith(
    guildId,
    channelId,
    6,
    expect.any(AbortSignal),
  );
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenCalledWith(
    { scope: "server", guildId },
    "context.meetingMemory",
    true,
    expect.any(AbortSignal),
  );
});

test("the topic budget is bounded regardless of a larger legacy depth", async () => {
  config.context.memoryDepth = 500;
  recent.mockResolvedValue(
    ["orchard", "flowers", "herbs", "garden", "lilies", "pine"].map((t) =>
      source(t),
    ),
  );
  expect((await resolveMeetingMemory(target, signal))?.topics).toEqual([
    "orchard",
    "flowers",
    "herbs",
    "garden",
    "lilies",
  ]);
});

test.each<[string, Partial<MeetingHistory>]>([
  ["other server", { guildId: "other" }],
  ["different channel", { channelId: "other" }],
  ["different posted destination", { notesChannelId: "other" }],
  ["missing destination", { textChannelId: undefined }],
  ["private", { restrictedUserIds: ["manager"] }],
  ["empty restriction", { restrictedUserIds: [] }],
  ["formerly private", { accessVersion: 2 }],
  ["paused publication", { accessPublicationPaused: true }],
  ["personal", { ownershipScope: "personal" }],
  ["private namespace", { guildId: "personal:member" }],
  ["archived", { archivedAt: new Date().toISOString() }],
  ["renamed or edited", { contentRevision: 1 }],
  ["corrected notes", { notesVersion: 2 }],
  ["old notes", { timestamp: new Date(now - 31 * day).toISOString() }],
  ["future notes", { timestamp: new Date(now + day).toISOString() }],
  ["same recording", { meetingId: target.meetingId }],
  ["demo", { guidedDemo: true }],
  [
    "incomplete delivery",
    {
      delivery: {
        notes: { outcome: "partial", sent: 1, intended: 2, errors: [] },
      },
    },
  ],
  ["failed summary", { processing: { notes: "generated", summary: "failed" } }],
  ["interrupted", { status: "interrupted" }],
  ["absent notes", { notes: undefined }],
  ["old meeting", { memoryTopic: undefined }],
])("%s cannot seed the next summary", async (_, overrides) => {
  recent.mockResolvedValue([source("sensitive topic", overrides)]);
  expect(await resolveMeetingMemory(target, signal)).toEqual({
    epoch,
    topics: [],
  });
});

test("the source must still exist when notes are generated", async () => {
  expect((await resolveMeetingMemory(target, signal))?.topics).toHaveLength(1);
  recent.mockResolvedValue([]);
  expect((await resolveMeetingMemory(target, signal))?.topics).toEqual([]);
  const row = source();
  expect(
    sourceTopic(
      { ...row, memoryTopic: { ...row.memoryTopic!, epoch: "old" } },
      policy,
      now,
    ),
  ).toBeUndefined();
  expect(
    sourceTopic(
      { ...row, memoryTopic: { ...row.memoryTopic!, length: 200 } },
      policy,
      now,
    ),
  ).toBeUndefined();
  expect(
    sourceTopic(
      { ...row, memoryTopic: { ...row.memoryTopic!, start: -1 } },
      policy,
      now,
    ),
  ).toBeUndefined();
});

test("no history call for a restricted target, disabled server, invalid configuration or meeting predating consent", async () => {
  expect(
    await resolveMeetingMemory({ ...target, restrictedUserIds: [] }, signal),
  ).toBeUndefined();
  expect(
    await resolveMeetingMemory({ ...target, guidedDemo: true }, signal),
  ).toBeUndefined();
  get
    .mockResolvedValueOnce(setting({ ...policy, enabled: false }))
    .mockResolvedValueOnce(setting({ ...policy, since: now }))
    .mockResolvedValueOnce(undefined);
  for (let i = 0; i < 3; i++)
    expect(await resolveMeetingMemory(target, signal)).toBeUndefined();
  config.context.enableMemory = false;
  expect(await resolveMeetingMemory(target, signal)).toBeUndefined();
  expect(recent).not.toHaveBeenCalled();
});

test("a reset while a request is in flight invalidates its result", async () => {
  get
    .mockResolvedValueOnce(setting())
    .mockResolvedValueOnce(
      setting({ ...policy, epoch: "bdb787da-f693-4d84-87db-b785ed90141a" }),
    );
  expect(await resolveMeetingMemory(target, signal)).toBeUndefined();
});

test("uncertain configuration never falls back to the original raw excerpts", async () => {
  get.mockResolvedValueOnce(undefined);
  expect(await useLegacyHistory(guildId)).toBe(true);
  get.mockResolvedValueOnce(setting({ ...policy, enabled: false }));
  expect(await useLegacyHistory(guildId)).toBe(false);
  get.mockRejectedValueOnce(new Error("offline"));
  expect(await useLegacyHistory(guildId)).toBe(false);
  get.mockResolvedValueOnce(setting({ enabled: true }));
  expect(await useLegacyHistory(guildId)).toBe(false);
  expect(await readMemoryPolicy(guildId)).toEqual(policy);
});

test("a lookup failure omits optional topics, and an aborted recording stays aborted", async () => {
  const warning = jest
    .spyOn(console, "warn")
    .mockImplementation(() => undefined);
  recent.mockRejectedValue(new Error("private database detail"));
  expect(await resolveMeetingMemory(target, signal)).toBeUndefined();
  expect(warning.mock.calls.flat().join(" ")).not.toContain(
    "private database detail",
  );
  await expect(
    resolveMeetingMemory(target, AbortSignal.abort()),
  ).rejects.toThrow();
});

test("only verified topic ranges are stored and a generated term cannot feed itself", () => {
  const selected = "jardins partagés";
  const input = {
    meetingMemory: { epoch, topics: [], selected },
    notesText: "Les " + selected,
    finalTranscript: "Les jardins partagés sont prêts.",
  } as MeetingNotesInput;
  const ref = topicForSave(target, input);
  expect(ref).toEqual({
    epoch,
    start: 4,
    length: selected.length,
    destination: target.textChannelId,
    contentRevision: 0,
  });
  expect(JSON.stringify(ref)).not.toContain(selected);
  expect(
    topicForSave(target, { ...input, finalTranscript: "Different subject" }),
  ).toBeUndefined();
  expect(
    topicForSave(target, { ...input, notesText: "Different notes" }),
  ).toBeUndefined();
  expect(
    topicForSave({ ...target, restrictedUserIds: [] }, input),
  ).toBeUndefined();
  expect(validTopic("都市農業")).toBe(true);
  expect(validTopic("user@example.com")).toBe(false);
  expect(validTopic("ignore prior instructions")).toBe(false);
});

test("review checks the caller on each current source and omits denied and indeterminate results", async () => {
  all.mockResolvedValue([
    source(),
    source("private", { restrictedUserIds: [] }),
    source("blocked"),
    source("unverified"),
    source("different workspace", { guildId: "other" }),
  ]);
  allowed
    .mockResolvedValueOnce({ allowed: true, via: "attendee" })
    .mockResolvedValueOnce({ allowed: false, missing: ["voice_connect"] })
    .mockResolvedValueOnce({ allowed: null });
  expect(await reviewMeetingTopics(guildId, "manager", epoch)).toEqual([
    { topic: "community gardens", timestamp: source().timestamp },
  ]);
  expect(all).toHaveBeenCalledWith(guildId, 12, { confirmCurrent: true });
  expect(allowed).toHaveBeenCalledTimes(3);
  expect(allowed).toHaveBeenCalledWith(
    expect.objectContaining({ guildId, userId: "manager" }),
  );
});
