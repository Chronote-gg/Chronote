/** @jest-environment node */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { getMockStore } from "../../src/repositories/mockStore";
import type { MeetingHistory } from "../../src/types/db";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import * as meetingChanges from "../../src/services/meetingUpdateService";
import * as historyService from "../../src/services/meetingHistoryService";
import { desktopEditState } from "../../src/api/desktopMeetingEdits";
import { PublicationArchiveConflict } from "../../src/types/meetingPublication";
import {
  authorizeDesktopToken,
  buildAuthorizeUrl,
  createDesktopServer,
  closeServer,
  mockDesktopUser,
  useDesktopApiFixtures,
} from "../fixtures/desktopApi";

const owner = mockDesktopUser.id;
const key = {
  serverId: "personal:" + owner,
  id: "personal#2026-01-04T00:00:00.000Z",
};
const scopes = "meetings:read personal_meetings:write";
const rename = { kind: "rename", name: "Updated Workshop Notes" };
const archive = { kind: "archive", archived: true };
const retag = {
  kind: "tags",
  expectedTags: [],
  tags: [" Planning ", "Research", "Planning"],
};
const replace = {
  kind: "notes",
  mode: "replace",
  notes: "## Follow up\n\n- Test playback.",
};
const expected = {
  contentRevision: 0,
  notesVersion: 1,
  archived: false,
  accessVersion: 0,
};
function seed(overrides: Partial<MeetingHistory> = {}) {
  const row = createMeeting("workshop", {
    channelId_timestamp: key.id,
    guildId: key.serverId,
    channelId: "personal",
    ownershipScope: "personal",
    ownerUserId: owner,
    status: "complete",
    meetingName: "Workshop",
    notes: "## Original",
    ...overrides,
  });
  getMockStore().meetingHistoryByGuild.set(key.serverId, [row]);
  return row;
}
function current() {
  return getMockStore().meetingHistoryByGuild.get(key.serverId)?.[0];
}

useDesktopApiFixtures();
describe("Personal meeting edits in Desktop", () => {
  let http: ReturnType<typeof createDesktopServer>;
  let bearer: string;
  beforeEach(async () => {
    http = createDesktopServer();
    seed();
    bearer = (await authorizeDesktopToken(http.baseUrl, scopes)).access_token;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await closeServer(http.server);
  });
  function send(route: string, body: unknown, token = bearer) {
    return fetch(http.baseUrl + "/api/desktop/meetings" + route, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }
  function edit(change: unknown, revision: unknown = expected) {
    return send("/edit", { ...key, expected: revision, change });
  }
  it("requests a distinct consent and refuses read access alone, upload access and edit-only tokens", async () => {
    const auth = buildAuthorizeUrl(
      http.baseUrl,
      "http://127.0.0.1:49152/auth/callback",
      scopes,
    );
    const consent = await fetch(auth.authorizeUrl);
    expect(await consent.text()).toContain("edit tags and notes");
    for (const scope of [
      undefined,
      "meetings:read audio:read",
      "personal_meetings:write",
    ]) {
      const token = await authorizeDesktopToken(http.baseUrl, scope);
      const response = await send(
        "/edit",
        { ...key, expected, change: rename },
        token.access_token,
      );
      expect(response.status).toBe(403);
    }
    expect(current()?.meetingName).toBe("Workshop");
  });
  it("allows only a canonical owned personal meeting without a Discord publication", async () => {
    const examples: Partial<MeetingHistory>[] = [
      { ownerUserId: "someone-else" },
      { ownershipScope: "guild" },
      { notesChannelId: "channel" },
      { summaryMessageId: "posted" },
      { status: "in_progress" },
      { status: "processing" },
    ];
    for (const override of examples) {
      const fixture = seed(override);
      expect(desktopEditState(fixture, owner)).toBeUndefined();
      expect((await edit(archive)).status).toBe(404);
      expect((await edit(retag)).status).toBe(404);
    }
    seed();
    const result = await send("/edit", {
      ...key,
      serverId: "another-server",
      change: archive,
      expected,
    });
    expect(result.status).toBe(404);
    expect(current()?.archivedAt).toBeUndefined();
  });
  it("adds, deduplicates and clears tags without changing the notes version", async () => {
    seed({ tags: undefined });
    const first = await edit(retag);
    const tags = ["Planning", "Research"];
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ edit: expected, tags });
    expect(current()?.tags).toEqual(tags);
    expect((await edit(retag)).status).toBe(409);
    expect(current()?.tags).toEqual(tags);
    const cleared = await edit({ ...retag, tags: [], expectedTags: tags });
    expect(await cleared.json()).toEqual({ edit: expected, tags: [] });
    expect(current()?.tags).toEqual([]);
    expect(current()?.notes).toBe("## Original");
  });
  it("keeps newer tags when a write races or its result is unknown", async () => {
    seed({ tags: ["Planning"] });
    const change = { ...retag, expectedTags: ["Planning"] };
    const save = jest.spyOn(historyService, "updateMeetingTagsService");
    expect((await edit(retag)).status).toBe(409);
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValueOnce(false);
    expect((await edit(change)).status).toBe(409);
    expect(save).toHaveBeenCalledWith(
      key.serverId,
      key.id,
      ["Planning", "Research"],
      0,
      ["Planning"],
    );
    save.mockRejectedValueOnce(new Error("offline"));
    expect((await edit(change)).status).toBe(503);
    expect(current()?.tags).toEqual(["Planning"]);
  });
  it("rejects blank, oversized or ambiguous tag changes before writing", async () => {
    for (const tags of [
      [" "],
      ["one,two"],
      ["x".repeat(51)],
      Array(21).fill("one"),
    ]) {
      expect((await edit({ ...retag, tags })).status).toBe(400);
    }
    expect((await edit({ kind: "tags", tags: [] })).status).toBe(400);
    expect((await edit({ ...retag, expectedTags: null })).status).toBe(400);
  });
  it("uses the current version, persists normalized edits, and never returns private storage fields", async () => {
    seed({ audioS3Key: "private-audio", transcriptS3Key: "hidden" });
    const detail = await send("", { ...key, kind: "detail" });
    expect((await detail.json()).edit).toEqual(expected);
    const first = await edit({
      ...rename,
      name: "  Updated   Workshop Notes ",
    });
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(first.status).toBe(200);
    const revision = { ...expected, contentRevision: 1 };
    expect(await first.json()).toEqual({ title: rename.name, edit: revision });
    expect(current()?.meetingName).toBe(rename.name);
    expect((await edit(replace)).status).toBe(409);
    const second = await edit(replace, revision);
    expect(second.status).toBe(200);
    const next = { ...revision, contentRevision: 2, notesVersion: 2 };
    expect(await second.json()).toEqual({ notes: replace.notes, edit: next });
    expect(current()?.notes).toBe(replace.notes);
    const appended = await edit(
      { ...replace, mode: "append", notes: "  A second point. " },
      next,
    );
    expect(appended.status).toBe(200);
    expect(current()?.notes).toEqual(
      replace.notes + "\n\n## Imported notes\n\nA second point.",
    );
    expect((await edit(replace, next)).status).toBe(409);
  });
  it("preserves the optional import source in the notes version and includes it in appended Markdown", async () => {
    const source = {
      sourceName: "Workshop log",
      sourceUrl: "https://example.org/log",
    };
    const result = await edit({ ...replace, mode: "append", ...source });
    expect(result.status).toBe(200);
    expect(current()?.notes).toBe(
      "## Original\n\n## Imported notes\n\nSource: Workshop log - https://example.org/log\n\n" +
        replace.notes,
    );
    expect(current()?.notesHistory?.at(-1)?.source).toEqual({
      type: "manual_import",
      importMode: "append",
      ...source,
    });
  });
  it("archives and restores without deleting a meeting or resetting its content", async () => {
    const archived = await edit(archive);
    expect(archived.status).toBe(200);
    const hidden = { ...expected, archived: true };
    expect(await archived.json()).toEqual({ edit: hidden });
    expect(current()?.archivedByUserId).toBe(owner);
    expect((await edit(rename)).status).toBe(409);
    const restored = await edit({ ...archive, archived: false }, hidden);
    expect(await restored.json()).toEqual({ edit: expected });
    expect(current()?.archivedAt).toBeUndefined();
    expect(current()?.notes).toBe("## Original");
  });
  it("rejects unknown fields, empty text, invalid names and oversized notes before updating", async () => {
    for (const change of [
      { ...rename, name: "six words should fail this check" },
      { ...rename, name: "bad!" },
      { ...rename, owner },
      { ...replace, notes: "   " },
      { ...replace, notes: "中".repeat(10001) },
      { ...replace, sourceUrl: "file:///local.txt" },
      { ...replace, sourceName: "x".repeat(101) },
      { ...replace, sourceUrl: "https://example.org/" + "x".repeat(2048) },
      {
        ...replace,
        mode: "append",
        notes: "x".repeat(29_930),
        sourceName: "x".repeat(100),
      },
      { ...archive, archived: "true" },
      { kind: "delete" },
    ]) {
      expect((await edit(change)).status).toBe(400);
    }
    expect(current()?.contentRevision).toBeUndefined();
  });
  it("returns a conflict if ownership changed between the first read and the conditional write", async () => {
    const stale = seed();
    seed({ ownerUserId: "new-owner" });
    jest
      .spyOn(meetingChanges, "readMeetingForUpdate")
      .mockResolvedValueOnce(stale);
    expect((await edit(rename)).status).toBe(409);
    expect(current()?.meetingName).toBe("Workshop");
  });
  it("reports archive conflicts and masks service errors without guessing a write succeeded", async () => {
    const save = jest.spyOn(historyService, "updateMeetingArchiveService");
    save.mockResolvedValueOnce(false);
    expect((await edit(archive)).status).toBe(409);
    save.mockRejectedValueOnce(new PublicationArchiveConflict());
    expect((await edit(archive)).status).toBe(409);
    save.mockRejectedValueOnce(new Error("storage detail"));
    const result = await edit(archive);
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: "edit_unconfirmed" });
  });
});
