/** @jest-environment node */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import { config } from "../../src/services/configService";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import { getMockStore } from "../../src/repositories/mockStore";
import * as index from "../../src/repositories/meetingSearchRepository";
import * as embeddings from "../../src/services/searchEmbeddingService";
import * as search from "../../src/services/meetingSearchService";
import { meetingSearchSourceRevision } from "../../src/services/meetingSearchProjectionService";
import { buildPersonalMeetingGuildId } from "../../src/utils/meetingOwnership";
import {
  authorizeDesktopToken,
  closeServer,
  createDesktopServer,
  mockDesktopUser,
  useDesktopApiFixtures,
} from "../fixtures/desktopApi";

const owner = mockDesktopUser.id;
const serverId = buildPersonalMeetingGuildId(owner);
const input = {
  kind: "search",
  scope: { kind: "personal" },
  text: "checklist",
  includeArchived: false,
} as const;
const browse = {
  kind: "browse",
  scope: input.scope,
  range: "all",
  archivedOnly: false,
  attendedOnly: false,
  timeZoneOffsetMinutes: 0,
};
const enabled = config.search.enabled;
const arn = config.search.meetingIndexArn;
let desktop: ReturnType<typeof createDesktopServer>;
let token: string;
useDesktopApiFixtures();

function read(body: unknown, access = token) {
  return fetch(desktop.baseUrl + "/api/desktop/meetings", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: "Bearer " + access,
    },
    body: JSON.stringify(body),
  });
}

function seed() {
  const own = createMeeting("review", {
    guildId: serverId,
    channelId: "personal",
    ownerUserId: owner,
    ownershipScope: "personal",
    meetingName: "Weekly review",
    notes:
      "Excluded opening " +
      "draft ".repeat(180) +
      "Read the checklist before Friday.",
    transcript: "Unrelated speech.",
    audioS3Key: "private-path",
  });
  const other = createMeeting("restricted", {
    guildId: buildPersonalMeetingGuildId("other"),
    ownerUserId: "other",
    ownershipScope: "personal",
    meetingName: "Hidden meeting",
    notes: "Hidden checklist",
  });
  for (const item of [own, other])
    getMockStore().meetingHistoryByGuild.set(item.guildId, [item]);
  const candidates = [own, other].map((record) => ({
    key: "internal-index",
    meeting: { serverId: record.guildId, id: record.channelId_timestamp },
    sourceRevision: meetingSearchSourceRevision(record),
  }));
  jest.mocked(index.queryMeetingSearchCandidates).mockResolvedValue({
    candidates,
    windowLimited: false,
    nextToken: undefined,
  });
  return candidates[0].meeting;
}

describe("Desktop retained notes", () => {
  beforeEach(async () => {
    config.search.enabled = true;
    config.search.meetingIndexArn = "synthetic-index";
    jest.spyOn(embeddings, "embedSearchText").mockResolvedValue([1, 2]);
    jest.spyOn(index, "queryMeetingSearchCandidates").mockResolvedValue({
      candidates: [],
      windowLimited: false,
      nextToken: undefined,
    });
    desktop = createDesktopServer();
    token = (await authorizeDesktopToken(desktop.baseUrl, "meetings:read"))
      .access_token;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    config.search.enabled = enabled;
    config.search.meetingIndexArn = arn;
    await closeServer(desktop.server);
  });

  test("the real meeting access service checks each result again and returns a bounded excerpt", async () => {
    const key = seed();
    expect(await (await read(browse)).json()).toMatchObject({
      searchAvailable: true,
    });
    const response = await read(input);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const page = await response.json();
    expect(index.queryMeetingSearchCandidates).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "meeting", meetingIds: [key] }),
    );
    expect(page).toMatchObject({
      hits: [
        {
          key,
          title: "Weekly review",
          source: "Personal",
          excerpt: expect.stringContaining("Read the checklist"),
        },
      ],
      partial: true,
      nextCursor: null,
    });
    expect(JSON.stringify(page)).not.toMatch(
      /Excluded opening|Hidden|Unrelated speech|private-path|notesRevision|internal-index|audioS3Key/,
    );
  });

  test("a disabled or unconfigured index never starts an embedding and ordinary reads still work", async () => {
    const settings: [boolean, string][] = [
      [false, arn],
      [true, ""],
    ];
    for (const [active, name] of settings) {
      config.search.enabled = active;
      config.search.meetingIndexArn = name;
      expect(await (await read(browse)).json()).toMatchObject({
        searchAvailable: false,
      });
      expect((await read(input)).status).toBe(503);
    }
    expect(embeddings.embedSearchText).not.toHaveBeenCalled();
  });

  test("rejects missing scope, forged actors, unknown servers, stale cursors and oversized input before searching", async () => {
    const limited = await authorizeDesktopToken(
      desktop.baseUrl,
      "profile:read",
    );
    expect((await read(input, limited.access_token)).status).toBe(403);
    for (const changes of [
      { userId: "other" },
      { text: "  " },
      { text: "a".repeat(257) },
      { cursor: "invalid" },
      { meetingIds: [{ serverId, id: "forged" }] },
    ]) {
      expect((await read({ ...input, ...changes })).status).toBe(400);
    }
    expect(
      (await read({ ...input, scope: { kind: "guild", serverId: "unknown" } }))
        .status,
    ).toBe(404);
    expect(embeddings.embedSearchText).not.toHaveBeenCalled();
    expect(index.queryMeetingSearchCandidates).not.toHaveBeenCalled();
  });

  test("uses the signed-in account for every page and distinguishes incomplete and keyword-only results", async () => {
    const spy = jest.spyOn(search, "searchMeetingsForUser").mockResolvedValue({
      hits: [],
      nextCursor: "next",
      coverage: {
        status: "partial",
        semanticStatus: "unavailable",
        ranking: "authorized_partition_order",
        windowLimited: true,
      },
    });
    const response = await read({
      ...input,
      text: "  checklist  ",
      includeArchived: true,
      cursor: "first",
    });
    expect(await response.json()).toEqual({
      hits: [],
      nextCursor: "next",
      partial: true,
      keywordOnly: true,
    });
    expect(spy).toHaveBeenCalledWith(
      { userId: owner, scope: input.scope, serverIds: [] },
      {
        query: "checklist",
        filters: { archive: "all" },
        pageSize: 8,
        cursor: "first",
      },
      expect.any(AbortSignal),
    );
  });

  test("the per-account allowance is shared across tokens and leaves the library available", async () => {
    const second = await authorizeDesktopToken(
      desktop.baseUrl,
      "meetings:read",
    );
    for (let i = 0; i < 8; i++) expect((await read(input)).status).toBe(200);
    expect((await read(input, second.access_token)).status).toBe(429);
    expect((await read(browse)).status).toBe(200);
    expect(embeddings.embedSearchText).toHaveBeenCalledTimes(8);
  });
});
