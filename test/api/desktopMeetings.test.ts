/** @jest-environment node */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import express from "express";
import { CHECKPOINT } from "../services/meetingFinish.fixture";
import type { Server } from "node:http";
import { serveDesktopMeetings } from "../../src/api/desktopMeetings";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import * as storage from "../../src/services/storageService";
import * as artifact from "../../src/services/meetingArtifactAccessService";
import * as live from "../../src/services/mcpMeetingControlService";
import { MEETING_CONTROL_COMMAND_TYPES } from "../../src/types/meetingControl";

const actor = "synthetic-owner";
const key = {
  serverId: "personal:" + actor,
  id: "personal#2026-01-01T00:00:00.000Z",
};
let server: Server;
const previous = config.mock.enabled;
function read(body: unknown) {
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing test server address");
  return fetch("http://127.0.0.1:" + address.port + "/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function seed() {
  const example = createMeeting("test", {
    guildId: key.serverId,
    channelId_timestamp: key.id,
    ownershipScope: "personal",
    ownerUserId: actor,
    transcriptS3Key: "hidden-json",
    audioS3Key: "private-audio",
    status: "interrupted",
    processing: {
      transcription: "partial",
      summary: "skipped",
      notes: "skipped",
    },
  });
  getMockStore().meetingHistoryByGuild.set(key.serverId, [example]);
  return example;
}
describe("Desktop meeting reads", () => {
  beforeEach(async () => {
    config.mock.enabled = true;
    resetMockStore();
    const app = express();
    app.use(express.json());
    app.post("/", async (req, res) =>
      serveDesktopMeetings(res, actor, req.body),
    );
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, "127.0.0.1", (error) =>
        error ? reject(error) : resolve(),
      );
    });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetMockStore();
    config.mock.enabled = previous;
  });

  test("reads only the owner's meeting and keeps audio, tokens and the transcript out of detail", async () => {
    const serverId = "personal:" + actor;
    const own = createMeeting("owned", {
      guildId: serverId,
      channelId: "personal",
      ownerUserId: actor,
      ownershipScope: "personal",
      meetingName: "Project review",
      notes: "## Tasks",
      transcript: "Synthetic transcript",
      audioS3Key: "private-audio",
      tags: ["review"],
    });
    const other = createMeeting("unshared", {
      guildId: "personal:other",
      ownerUserId: "other",
      ownershipScope: "personal",
      notes: "Private text",
    });
    const history = getMockStore().meetingHistoryByGuild;
    history.set(serverId, [own]);
    history.set(other.guildId, [other]);
    const item = { serverId, id: own.channelId_timestamp };
    const detail = await read({ kind: "detail", ...item });
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toBe("private, no-store");
    const data = await detail.json();
    expect(data).toMatchObject({
      title: "Project review",
      delivery: { desiredRevision: 0, status: "unpublished" },
      notes: "## Tasks",
      personal: true,
      personalShares: { people: 0, servers: 0 },
      tags: ["review"],
      transcriptEnabled: true,
    });
    expect(JSON.stringify(data)).not.toMatch(
      /private-audio|Synthetic transcript|access_token|S3Key/,
    );
    const transcript = await read({ kind: "transcript", ...item });
    expect(transcript.status).toBe(200);
    expect(await transcript.json()).toMatchObject({
      fallbackText: "Synthetic transcript",
    });
    for (const kind of ["detail", "transcript"]) {
      const denied = await read({
        kind,
        serverId: other.guildId,
        id: other.channelId_timestamp,
      });
      expect(denied.status).toBe(404);
      expect(await denied.json()).toEqual({ error: "meeting_unavailable" });
      expect((await read({ kind, ...item, userId: "other" })).status).toBe(400);
    }
    expect((await read({ kind: "remove", ...item })).status).toBe(400);
  });

  test("only owners get personal sharing counts and no one gets recipient identities", async () => {
    const own = seed();
    own.accessGrants = [
      { targetType: "user", userId: "first-recipient" },
      { targetType: "user", userId: "first-recipient" },
      { targetType: "user", userId: "second-recipient" },
      {
        targetType: "guild",
        guildId: "group-recipient",
        sharedByUserId: "hidden-actor",
      },
    ];
    const response = await read({ kind: "detail", ...key });
    expect(response.status).toBe(200);
    const owner = await response.json();
    expect(owner).toMatchObject({ personalShares: { people: 2, servers: 1 } });
    expect(JSON.stringify(owner)).not.toMatch(
      /accessGrants|recipient|hidden-actor/,
    );
    const sharedId = "personal:author";
    const shared = createMeeting("shared", {
      guildId: sharedId,
      ownerUserId: "author",
      ownershipScope: "personal",
      accessGrants: [
        ...own.accessGrants,
        { targetType: "user", userId: actor },
      ],
    });
    getMockStore().meetingHistoryByGuild.set(sharedId, [shared]);
    const other = await read({
      kind: "detail",
      serverId: sharedId,
      id: shared.channelId_timestamp,
    });
    expect(other.status).toBe(200);
    const guest = await other.json();
    expect(guest).toMatchObject({ personal: true });
    expect(JSON.stringify(guest)).not.toMatch(
      /personalShares|accessGrants|recipient|hidden-actor/,
    );
  });

  test("a transcript policy change blocks storage reads even after detail succeeded", async () => {
    seed();
    const fetchArtifact = jest
      .spyOn(storage, "fetchJsonFromS3")
      .mockResolvedValue({ text: "no" });
    const first = await read({ kind: "detail", ...key });
    expect(await first.json()).toMatchObject({
      status: "interrupted",
      captureNotice: expect.stringContaining("interrupted"),
    });
    expect(fetchArtifact).not.toHaveBeenCalled();
    jest.spyOn(artifact, "resolveMeetingArtifactAccess").mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: false,
    });
    expect((await read({ kind: "transcript", ...key })).status).toBe(404);
    expect(fetchArtifact).not.toHaveBeenCalled();
  });

  test("timeline keeps speaker separation and omits storage references", async () => {
    const example = seed();
    const segments = ["Me", "Speaker 1", "Speaker 2"].map((displayName, i) => ({
      userId: "synthetic-" + i,
      displayName,
      text: "Line " + i,
      source: "desktop_recording",
      startedAt: new Date(
        Date.parse(example.timestamp) + i * 7000,
      ).toISOString(),
    }));
    jest
      .spyOn(storage, "fetchJsonFromS3")
      .mockResolvedValue({ segments, text: "Duplicate text" });
    const result = await read({ kind: "transcript", ...key });
    expect(result.status).toBe(200);
    const timeline = await result.json();
    expect(timeline.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ speaker: "Me", text: "Line 0" }),
        expect.objectContaining({
          speaker: "Speaker 1",
          text: "Line 1",
          offsetSeconds: 7,
        }),
        expect.objectContaining({
          speaker: "Speaker 2",
          text: "Line 2",
          offsetSeconds: 14,
        }),
      ]),
    );
    expect(JSON.stringify(timeline)).not.toMatch(
      /hidden-json|private-audio|Duplicate text/,
    );
  });

  test("a late start keeps chapter times on the audio clock only while audio is available", async () => {
    const example = seed();
    example.recordingJob = { state: "done", id: "render", omittedAudio: [] };
    example.checkpoint = {
      ...CHECKPOINT,
      capture: {
        ...CHECKPOINT.capture,
        reservedAt: example.timestamp,
        captureStartedAt: new Date(
          Date.parse(example.timestamp) + 5000,
        ).toISOString(),
      },
    };
    example.chapters = {
      audioKey: "private-audio",
      transcriptKey: "hidden-json",
      entries: [{ title: "Review checklist", seconds: 16.2 }],
    };
    jest.spyOn(storage, "fetchJsonFromS3").mockResolvedValue({ segments: [] });
    const timeline = await read({ kind: "transcript", ...key });
    expect(timeline.status).toBe(200);
    expect(await timeline.json()).toMatchObject({
      chapters: example.chapters.entries,
      audioStartOffsetSeconds: 5,
    });
    jest.spyOn(artifact, "resolveMeetingArtifactAccess").mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: false,
    });
    const restricted = await read({ kind: "transcript", ...key });
    expect(restricted.status).toBe(200);
    const text = await restricted.text();
    expect(JSON.parse(text).chapters).toEqual([]);
    expect(text).not.toMatch(
      /Review checklist|audioStartOffsetSeconds|private-audio/,
    );
  });

  test("service failures do not expose private details to the renderer", async () => {
    seed();
    jest
      .spyOn(storage, "fetchJsonFromS3")
      .mockRejectedValue(Error("private-storage-key"));
    const response = await read({ ...key, kind: "transcript" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "temporarily_unavailable" });
  });
  test("live reads are bound to one owner, server and meeting and exclude queue metadata", async () => {
    const input = { serverId: "server", meetingId: "room" };
    const query = { kind: "live", ...input, afterEventId: "earlier" };
    const event = {
      id: "line",
      type: "voice",
      time: "00:01",
      text: "Synthetic test",
    };
    const response = {
      requestId: "private-control-id",
      queueStatus: "completed",
      commandType: MEETING_CONTROL_COMMAND_TYPES.GET_LIVE_TRANSCRIPT,
      createdAt: "",
      updatedAt: "",
      result: { ...input, events: [event], hasMore: false },
    } as const;
    const service = jest.spyOn(live, "getMcpLiveMeetingTranscript");
    service.mockResolvedValue({
      ...response,
      result: { ...input, events: [event], hasMore: false },
    });
    const valid = await read(query);
    expect(await valid.json()).toEqual({ events: [event], hasMore: false });
    expect(service).toHaveBeenCalledWith({
      userId: actor,
      request: { ...input, afterEventId: "earlier", limit: 100 },
    });
    for (const change of [
      { meetingId: "new-room" },
      { serverId: "elsewhere" },
    ]) {
      const other = await read({ ...query, ...change });
      expect(other.status).toBe(409);
      expect(await other.json()).toEqual({ error: "live_unavailable" });
    }
    expect((await read({ ...query, userId: "another-user" })).status).toBe(400);
  });
});
