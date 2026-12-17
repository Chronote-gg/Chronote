/** @jest-environment node */
import { createHash } from "node:crypto";
import { history } from "../fixtures/meetingHistory";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { currentMember } from "../../src/testSupport/meetingReader";
import { queryMeetingSearchCandidates } from "../../src/repositories/meetingSearchRepository";
import { getMeetingHistoryRepository } from "../../src/repositories/meetingHistoryRepository";
import { meetingSearchSourceRevision } from "../../src/services/meetingSearchProjectionService";
import {
  readTranscriptPassageForUser,
  searchTranscriptsForUser,
} from "../../src/services/meetingSearchService";
import { resolveMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { auditMeetingAccess } from "../../src/services/meetingAccessAudit";
import { MeetingSearchError } from "../../src/types/meetingSearch";

jest.mock("../../src/services/configService", () => {
  const { config } = jest.requireActual<
    typeof import("../../src/services/configService")
  >("../../src/services/configService");
  return {
    config: {
      ...config,
      search: { ...config.search, enabled: true },
      server: { ...config.server, sessionSecret: "synthetic-only" },
    },
  };
});
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
jest.mock("../../src/services/meetingAccessAudit", () => ({
  auditMeetingAccess: jest.fn(),
}));
jest.mock("../../src/services/meetingArtifactAccessService", () => ({
  resolveMeetingArtifactAccess: jest.fn(),
}));
jest.mock("../../src/services/meetingMentionService", () => ({
  createMeetingMentionReplacer: async () => ({ toText: (s: string) => s }),
}));
jest.mock("../../src/services/searchEmbeddingService", () => ({
  embedSearchText: async () => [],
}));
jest.mock("../../src/repositories/meetingSearchRepository", () => ({
  queryMeetingSearchCandidates: jest.fn(),
}));

const principal = { userId: "actor", serverIds: [history.guildId] };
const transcript = "synthetic text";
const meetingIds = Array.from({ length: 25 }, (_, index) => ({
  serverId: history.guildId,
  id: `voice-${index}#${history.timestamp}`,
}));
function recording(id: string) {
  return {
    ...history,
    meetingId: id,
    channelId_timestamp: id,
    participants: [{ id: principal.userId, username: "actor" }],
    transcript,
  };
}
function candidate(ref: (typeof meetingIds)[number]) {
  return {
    key: ref.id,
    meeting: ref,
    sourceRevision: meetingSearchSourceRevision(recording(ref.id)),
    transcriptHash: createHash("sha256").update(transcript).digest("hex"),
    start: 0,
    end: transcript.length,
  };
}
const ranked = { candidates: meetingIds.map(candidate), windowLimited: false };
const search = (signal?: AbortSignal) =>
  searchTranscriptsForUser(
    principal,
    { query: "text", meetingIds, pageSize: 25 },
    signal,
  );
const deliveries = () =>
  jest
    .mocked(auditMeetingAccess)
    .mock.calls.map(([event]) => event)
    .filter((event) => String(event.action) === "search_passage");
beforeEach(() => {
  jest.clearAllMocks();
  jest
    .spyOn(getMeetingHistoryRepository(), "getStrong")
    .mockImplementation(async (key) => recording(key.channelId_timestamp));
  jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
  jest.mocked(resolveMeetingArtifactAccess).mockResolvedValue({
    transcriptAccessEnabled: true,
    audioAccessEnabled: false,
  });
  jest.mocked(queryMeetingSearchCandidates).mockResolvedValue(ranked);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("a 25-meeting search shares current authority within each phase and refreshes before delivery", async () => {
  expect((await search()).hits).toHaveLength(25);
  expect(readGuildPrincipal).toHaveBeenCalledTimes(3);
  expect(deliveries()).toHaveLength(25);
});
test("revocation during ranking withholds every passage before materializing results", async () => {
  jest.mocked(queryMeetingSearchCandidates).mockImplementationOnce(async () => {
    jest.mocked(readGuildPrincipal).mockResolvedValue(false);
    return ranked;
  });
  expect((await search()).hits).toEqual([]);
  expect(deliveries()).toEqual([]);
  expect(readGuildPrincipal).toHaveBeenCalledTimes(2);
});
test("aborting a permission lookup stops this partition before ranking", async () => {
  const controller = new AbortController();
  jest.mocked(readGuildPrincipal).mockImplementationOnce(async () => {
    controller.abort(new Error("cancelled"));
    return currentMember();
  });
  await expect(search(controller.signal)).rejects.toThrow("cancelled");
  expect(resolveMeetingArtifactAccess).not.toHaveBeenCalled();
  expect(queryMeetingSearchCandidates).not.toHaveBeenCalled();
  expect(deliveries()).toHaveLength(0);
});
test("the search deadline applies inside a partition and leaves the unranked references resumable", async () => {
  jest.useFakeTimers({ now: 0 });
  jest.mocked(readGuildPrincipal).mockImplementationOnce(async () => {
    jest.setSystemTime(11000);
    return currentMember();
  });
  const page = await search();
  expect(queryMeetingSearchCandidates).not.toHaveBeenCalled();
  expect(page.hits).toEqual([]);
  expect(page.nextCursor).toEqual(expect.any(String));
  const resumed = await searchTranscriptsForUser(principal, {
    query: "text",
    meetingIds,
    pageSize: 25,
    cursor: page.nextCursor ?? undefined,
  });
  expect(resumed.hits).toHaveLength(25);
});
test("a direct transcript passage is audited only after the final permission check", async () => {
  const meeting = meetingIds[0];
  await readTranscriptPassageForUser(principal, { meeting });
  expect(deliveries()).toEqual([
    {
      action: "search_passage",
      outcome: "allow",
      actor: principal.userId,
      guildId: meeting.serverId,
      resource: meeting.id,
    },
  ]);
  jest.mocked(resolveMeetingArtifactAccess).mockResolvedValue({
    transcriptAccessEnabled: false,
    audioAccessEnabled: false,
  });
  await expect(
    readTranscriptPassageForUser(principal, { meeting }),
  ).rejects.toBeInstanceOf(MeetingSearchError);
  expect(deliveries()).toHaveLength(1);
});
