/** @jest-environment node */
import { describe, expect, test } from "@jest/globals";
import crypto from "node:crypto";
import {
  PERSONAL_MEDIA_UPLOAD_MAX_BYTES,
  PERSONAL_MEDIA_UPLOAD_RATE_LIMIT_MAX,
} from "../../src/constants";
import type { PersonalMediaUploadIntent } from "../../src/services/personalMediaUploadService";
import {
  createDesktopServer,
  closeServer,
  authorizeDesktopToken,
  expectSuccess,
  mockDesktopUser,
  readJson,
  sendMediaForm,
  useDesktopApiFixtures,
  type TokenResponse,
} from "../fixtures/desktopApi";

const sendMedia = (baseUrl: string, token: TokenResponse, input: unknown) =>
  fetch(baseUrl + "/api/desktop/media", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token.access_token,
    },
    body: JSON.stringify(input),
  });

const videoIntent = { kind: "intent", contentType: "video/mp4", fileSize: 10 };

describe("desktop API", () => {
  useDesktopApiFixtures();

  test("imports an existing video through the personal upload service and reads its status", async () => {
    const { baseUrl, server } = createDesktopServer();
    try {
      const token = await authorizeDesktopToken(
        baseUrl,
        "personal_uploads:write",
      );
      const media = Buffer.from("test media");
      const opened = await sendMedia(baseUrl, token, videoIntent);
      await expectSuccess(opened);
      expect(opened.headers.get("cache-control")).toContain("no-store");
      const intent = await readJson<PersonalMediaUploadIntent>(opened);
      expect(intent).toMatchObject({
        mediaKind: "video",
        fileSize: media.length,
      });
      const { uploadId, key, uploadToken } = intent;
      const input = {
        kind: "complete",
        uploadId,
        key,
        uploadToken,
        originalFileName: "scene.mp4",
        title: "Video notes",
        tags: ["Planning"],
      };
      const before = await sendMedia(baseUrl, token, input);
      expect(before.status).toBe(400);
      expect(await before.json()).toMatchObject({ error: "missing_object" });
      await sendMediaForm(
        intent.upload,
        intent.contentType,
        input.originalFileName,
        media,
      );
      const invalid = await sendMedia(baseUrl, token, {
        ...input,
        uploadToken: "invalid",
      });
      expect(invalid.status).toBe(400);
      const submitted = await sendMedia(baseUrl, token, input);
      await expectSuccess(submitted);
      const job = {
        uploadId,
        status: "queued",
        ownerUserId: mockDesktopUser.id,
        title: input.title,
        tags: input.tags,
        originalFileName: input.originalFileName,
      };
      expect(await submitted.json()).toMatchObject({ job });
      const status = await fetch(
        baseUrl + "/api/desktop/recordings/" + uploadId,
        { headers: { Authorization: "Bearer " + token.access_token } },
      );
      expect(await status.json()).toMatchObject({ job });
      const duplicate = await sendMedia(baseUrl, token, input);
      expect(duplicate.status).toBe(400);
      expect(await duplicate.json()).toMatchObject({ error: "invalid_state" });
    } finally {
      await closeServer(server);
    }
  });

  test("desktop file imports require upload access and enforce the portal's file limits before signing", async () => {
    const { baseUrl, server } = createDesktopServer();
    try {
      const reader = await authorizeDesktopToken(baseUrl, "meetings:read");
      expect((await sendMedia(baseUrl, reader, videoIntent)).status).toBe(403);
      const token = await authorizeDesktopToken(baseUrl);
      for (const input of [
        { ...videoIntent, fileSize: 0 },
        { ...videoIntent, fileSize: PERSONAL_MEDIA_UPLOAD_MAX_BYTES + 1 },
        { ...videoIntent, contentType: "text/html" },
        { ...videoIntent, userId: "unexpected" },
        { ...videoIntent, path: "unexpected" },
        {
          kind: "complete",
          uploadId: crypto.randomUUID(),
          uploadToken: "placeholder",
          key: "source",
          originalFileName: "../anything.mp4",
        },
      ]) {
        const response = await sendMedia(baseUrl, token, input);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          error: "invalid_request",
        });
      }
      const limit = {
        kind: "intent",
        contentType: "audio/wav",
        fileSize: PERSONAL_MEDIA_UPLOAD_MAX_BYTES,
      };
      await expectSuccess(await sendMedia(baseUrl, token, limit));
    } finally {
      await closeServer(server);
    }
  });

  test("desktop imports share the website's media intent rate limit across sessions", async () => {
    const { baseUrl, server } = createDesktopServer();
    try {
      const token = await authorizeDesktopToken(baseUrl);
      for (let n = 0; n < PERSONAL_MEDIA_UPLOAD_RATE_LIMIT_MAX; n++) {
        await expectSuccess(await sendMedia(baseUrl, token, videoIntent));
      }
      const second = await authorizeDesktopToken(baseUrl);
      const blocked = await sendMedia(baseUrl, second, videoIntent);
      expect(blocked.status).toBe(429);
      expect(await blocked.json()).toMatchObject({ error: "rate_limited" });
    } finally {
      await closeServer(server);
    }
  });
});
