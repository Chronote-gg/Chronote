/** @jest-environment node */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import type { Server } from "node:http";
import { getMockStore } from "../../src/repositories/mockStore";
import { createMeeting } from "../../src/testSupport/mcpMeetingFixture";
import * as storage from "../../src/services/storageService";
import * as artifact from "../../src/services/meetingArtifactAccessService";
import {
  authorizeDesktopToken,
  buildAuthorizeUrl,
  closeServer,
  createDesktopServer,
  mockDesktopUser,
  useDesktopApiFixtures,
} from "../fixtures/desktopApi";

const owner = mockDesktopUser.id;
const key = {
  serverId: "personal:" + owner,
  id: "personal#2026-01-01T00:00:00.000Z",
};
const scopes = "meetings:read audio:read";
let server: Server;
let baseUrl: string;
useDesktopApiFixtures();
async function request(
  scope?: string,
  body: unknown = key,
  resource = "audio",
) {
  const token = await authorizeDesktopToken(baseUrl, scope);
  return fetch(baseUrl + "/api/desktop/" + resource, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: "Bearer " + token.access_token,
    },
    body: JSON.stringify(body),
  });
}
function seed() {
  const history = createMeeting("audio", {
    guildId: key.serverId,
    channelId_timestamp: key.id,
    ownershipScope: "personal",
    ownerUserId: owner,
    audioS3Key: "private-key",
    notes: "Excluded",
  });
  getMockStore().meetingHistoryByGuild.set(key.serverId, [history]);
  getMockStore().objectsByKey.set("private-key", Buffer.alloc(123));
  return history;
}
describe("Desktop audio access", () => {
  beforeEach(() => {
    ({ server, baseUrl } = createDesktopServer());
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await closeServer(server);
  });
  test("ordinary Desktop sign-in leaves playback off and separate consent names the recording access", async () => {
    async function consent(scope?: string) {
      const { authorizeUrl } = buildAuthorizeUrl(
        baseUrl,
        "http://127.0.0.1:49152/auth/callback",
        scope,
      );
      if (!scope) authorizeUrl.searchParams.delete("scope");
      const page = await fetch(authorizeUrl, { redirect: "manual" });
      expect(page.status).toBe(200);
      return page.text();
    }
    const label = "Play audio from meetings you can access";
    expect(await consent()).not.toContain(label);
    expect(await consent(scopes)).toContain(label);
  });
  test("neither meeting consent alone nor audio consent alone can request a recording", async () => {
    seed();
    const sign = jest
      .spyOn(storage, "getSignedObjectUrl")
      .mockResolvedValue(undefined);
    for (const scope of [undefined, "meetings:read", "audio:read"]) {
      const response = await request(scope);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "insufficient_scope" });
    }
    expect(
      (await request(scopes, { kind: "audio", ...key }, "meetings")).status,
    ).toBe(400);
    expect(sign).not.toHaveBeenCalled();
  });
  test("only native playback can request an audio grant and transcript access is independent", async () => {
    seed();
    jest.spyOn(artifact, "resolveMeetingArtifactAccess").mockResolvedValue({
      audioAccessEnabled: true,
      transcriptAccessEnabled: false,
    });
    const audioUrl = "https://storage.invalid/synthetic.mp3";
    const sign = jest
      .spyOn(storage, "getSignedObjectUrl")
      .mockResolvedValue(audioUrl);
    const response = await request(scopes);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      audioUrl,
      audioStartOffsetSeconds: 0,
      contentLength: 123,
    });
    expect(sign).toHaveBeenCalledTimes(1);
    expect(
      (await request(scopes, { kind: "transcript", ...key }, "meetings"))
        .status,
    ).toBe(404);
  });
  test("an owner change, a revoked policy or a malformed identifier blocks access before signing", async () => {
    const history = seed();
    const sign = jest
      .spyOn(storage, "getSignedObjectUrl")
      .mockResolvedValue(undefined);
    const inspect = jest.spyOn(storage, "getStoredObjectMetadata");
    expect((await request(scopes, { ...key, userId: "other" })).status).toBe(
      400,
    );
    history.ownerUserId = "another-owner";
    expect((await request(scopes)).status).toBe(404);
    history.ownerUserId = owner;
    jest.spyOn(artifact, "resolveMeetingArtifactAccess").mockResolvedValue({
      audioAccessEnabled: false,
      transcriptAccessEnabled: true,
    });
    expect((await request(scopes)).status).toBe(404);
    expect(inspect).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });
  test("missing objects and signing failures produce safe errors", async () => {
    seed();
    const sign = jest
      .spyOn(storage, "getSignedObjectUrl")
      .mockResolvedValue(undefined);
    const failure = await request(scopes);
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({ error: "temporarily_unavailable" });
    sign.mockClear();
    getMockStore().objectsByKey.clear();
    expect((await request(scopes)).status).toBe(404);
    expect(sign).not.toHaveBeenCalled();
  });
});
