/** @jest-environment node */
import { buildPausedDesktopDraftMarker } from "../../src/testSupport/personalMediaUploadFixtures";

import { describe, expect, test } from "@jest/globals";
import crypto from "node:crypto";
import { MAXIMUM_MEETING_DURATION } from "../../src/constants";
import { getMockStore } from "../../src/repositories/mockStore";
import {
  createDesktopServer,
  createServer,
  closeServer,
  authorizeDesktopToken,
  expectSuccess,
  mockDesktopUser,
  readJson,
  buildAuthorizeUrl,
  requestDesktopConsent,
  submitDesktopConsent,
  sendMediaForm,
  useDesktopApiFixtures,
} from "../fixtures/desktopApi";

type RecordingSessionSource = {
  sourceId: string;
  kind: string;
  label?: string;
};

type RecordingSessionResponse = {
  uploadId: string;
  sources: Array<{
    sourceId: string;
    kind: string;
    label: string;
  }>;
};

type RecordingSegmentIntentResponse = {
  segment: {
    sourceId: string;
    sequence: number;
    sourceS3Key: string;
    contentType: string;
  };
  uploadRequired: boolean;
  uploadToken?: string;
  upload?: {
    url: string;
    fields: Record<string, string>;
  };
};

type RecordingJobResponse = {
  job: {
    uploadId: string;
    ownerUserId: string;
    status: string;
    uploadOrigin?: string;
    title?: string;
    tags?: string[];
    segmentCount?: number;
    uploadedSegmentCount?: number;
    processedSegmentCount?: number;
    sourceManifest?: Array<{
      sourceId: string;
      kind: string;
      label: string;
    }>;
  };
};

const postRecordingSession = (
  baseUrl: string,
  accessToken: string,
  sources: RecordingSessionSource[],
) =>
  fetch(`${baseUrl}/api/desktop/recordings/session`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ sources }),
  });

const authorizeRecordingSession = async (
  baseUrl: string,
  sources: RecordingSessionSource[],
) => {
  const token = await authorizeDesktopToken(baseUrl);
  const response = await postRecordingSession(
    baseUrl,
    token.access_token,
    sources,
  );
  await expectSuccess(response);
  return { token, session: await readJson<RecordingSessionResponse>(response) };
};

const uploadSegment = async (
  intent: RecordingSegmentIntentResponse,
  body: Buffer,
) => {
  if (!intent.upload) throw new Error("Missing segment upload form");
  await sendMediaForm(
    intent.upload,
    intent.segment.contentType,
    intent.segment.sourceId + ".wav",
    body,
  );
};

const checksumSha256 = (body: Buffer) =>
  crypto.createHash("sha256").update(body).digest("hex");

describe("desktop API", () => {
  useDesktopApiFixtures();

  test("stores unauthenticated desktop authorization redirects as relative paths", async () => {
    const { server, baseUrl, session } = createServer({ authenticated: false });

    try {
      const redirectUri = "http://127.0.0.1:49152/auth/callback";
      const { authorizeUrl } = buildAuthorizeUrl(baseUrl, redirectUri);
      const response = await fetch(authorizeUrl, { redirect: "manual" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/auth/discord");
      expect(session.oauthRedirect).toBe(
        `${authorizeUrl.pathname}${authorizeUrl.search}`,
      );
      expect(session.oauthRedirect).not.toContain(baseUrl);
    } finally {
      await closeServer(server);
    }
  });

  test("asks for consent instead of issuing a code straight away", async () => {
    const { server, baseUrl } = createServer();

    try {
      const redirectUri = "http://127.0.0.1:49152/auth/callback";
      const { authorizeUrl } = buildAuthorizeUrl(baseUrl, redirectUri);
      const response = await fetch(authorizeUrl, { redirect: "manual" });

      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("Connect Chronote Desktop");
      expect(html).toContain(
        "Read your meetings, including transcripts and notes",
      );
      expect(html).toContain(redirectUri);
    } finally {
      await closeServer(server);
    }
  });

  test("refuses to let the consent page be framed", async () => {
    const { server, baseUrl } = createServer();

    try {
      const redirectUri = "http://127.0.0.1:49152/auth/callback";
      const { authorizeUrl } = buildAuthorizeUrl(baseUrl, redirectUri);
      const response = await fetch(authorizeUrl, { redirect: "manual" });

      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
      expect(response.headers.get("x-frame-options")).toBe("DENY");
    } finally {
      await closeServer(server);
    }
  });

  test("keeps parallel consent pages independently approvable", async () => {
    const { server, baseUrl } = createServer();

    try {
      const redirectUri = "http://127.0.0.1:49152/auth/callback";
      const first = await requestDesktopConsent(baseUrl, redirectUri);
      const second = await requestDesktopConsent(baseUrl, redirectUri);

      // The second page opening must not invalidate the first one.
      const firstResponse = await submitDesktopConsent(
        baseUrl,
        first.consentToken,
        "approve",
      );
      expect(firstResponse.status).toBe(302);

      const secondResponse = await submitDesktopConsent(
        baseUrl,
        second.consentToken,
        "approve",
      );
      expect(secondResponse.status).toBe(302);
    } finally {
      await closeServer(server);
    }
  });

  test("returns access_denied when consent is cancelled", async () => {
    const { server, baseUrl } = createServer();

    try {
      const redirectUri = "http://127.0.0.1:49152/auth/callback";
      const { consentToken } = await requestDesktopConsent(
        baseUrl,
        redirectUri,
      );
      const response = await submitDesktopConsent(
        baseUrl,
        consentToken,
        "deny",
      );

      expect(response.status).toBe(302);
      const callbackUrl = new URL(response.headers.get("location") ?? "");
      expect(callbackUrl.origin + callbackUrl.pathname).toBe(redirectUri);
      expect(callbackUrl.searchParams.get("error")).toBe("access_denied");
      expect(callbackUrl.searchParams.get("code")).toBeNull();
    } finally {
      await closeServer(server);
    }
  });

  test("refuses to replay a consent approval", async () => {
    const { server, baseUrl } = createServer();

    try {
      const redirectUri = "http://127.0.0.1:49152/auth/callback";
      const { consentToken } = await requestDesktopConsent(
        baseUrl,
        redirectUri,
      );
      const first = await submitDesktopConsent(
        baseUrl,
        consentToken,
        "approve",
      );
      expect(first.status).toBe(302);

      const replay = await submitDesktopConsent(
        baseUrl,
        consentToken,
        "approve",
      );
      expect(replay.status).toBe(400);
      await expect(readJson<{ error: string }>(replay)).resolves.toEqual(
        expect.objectContaining({ error: "invalid_request" }),
      );
    } finally {
      await closeServer(server);
    }
  });

  test("rate limits invalid tokens even when the caller rotates them", async () => {
    const { server, baseUrl } = createServer();

    try {
      let limited = false;
      // One more attempt than the per-window allowance. Each carries a
      // different bearer value, which would mint its own bucket if the limiter
      // keyed on the token before checking it.
      for (let attempt = 0; attempt <= 61 && !limited; attempt += 1) {
        const response = await fetch(`${baseUrl}/api/desktop/me`, {
          headers: { Authorization: `Bearer desktop_at_rotated-${attempt}` },
        });
        limited = response.status === 429;
      }

      expect(limited).toBe(true);
    } finally {
      await closeServer(server);
    }
  });

  test("requires a desktop bearer with meeting access even when the browser is signed in", async () => {
    const { server, baseUrl } = createDesktopServer();
    try {
      const read = (authorization: string) =>
        fetch(baseUrl + "/api/desktop/meetings", {
          method: "POST",
          headers: { "content-type": "application/json", authorization },
          body: JSON.stringify({
            kind: "detail",
            serverId: "personal:synthetic",
            id: "meeting",
          }),
        });
      expect((await read("")).status).toBe(401);
      const token = await authorizeDesktopToken(
        baseUrl,
        "profile:read personal_uploads:write",
      );
      const response = await read("Bearer " + token.access_token);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "insufficient_scope" });
    } finally {
      await closeServer(server);
    }
  });

  test("limits library reads independently of the account's recording uploads", async () => {
    const { server, baseUrl } = createDesktopServer();
    try {
      const token = await authorizeDesktopToken(baseUrl);
      const read = (body: object) =>
        fetch(baseUrl + "/api/desktop/meetings", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + token.access_token,
          },
          body: JSON.stringify(body),
        });
      const response = await read({
        kind: "browse",
        scope: { kind: "personal" },
        range: "all",
        attendedOnly: false,
        archivedOnly: false,
        timeZoneOffsetMinutes: 0,
      });
      await expectSuccess(response);
      expect(await response.json()).toMatchObject({
        meetings: expect.any(Array),
        servers: expect.any(Array),
      });
      for (let i = 1; i < 60; i++) expect((await read({})).status).toBe(400);
      expect((await read({})).status).toBe(429);
      const upload = await postRecordingSession(baseUrl, token.access_token, [
        { sourceId: "owner_mic", kind: "owner_mic", label: "Me" },
      ]);
      await expectSuccess(upload);
    } finally {
      await closeServer(server);
    }
  });

  test("rejects an upload whose token lacks the scope", async () => {
    const { server, baseUrl } = createServer();

    try {
      const token = await authorizeDesktopToken(baseUrl, "profile:read");
      const response = await postRecordingSession(baseUrl, token.access_token, [
        { sourceId: "owner_mic", kind: "owner_mic", label: "Me" },
      ]);

      expect(response.status).toBe(403);
      await expect(readJson<{ error: string }>(response)).resolves.toEqual(
        expect.objectContaining({ error: "insufficient_scope" }),
      );
    } finally {
      await closeServer(server);
    }
  });

  test("rejects a recording upload without a valid desktop token", async () => {
    const { server, baseUrl } = createServer();

    try {
      const response = await postRecordingSession(
        baseUrl,
        "desktop_at_not-a-real-token",
        [
          {
            sourceId: "owner_mic",
            kind: "owner_mic",
            label: "Me",
          },
        ],
      );
      expect(response.status).toBe(401);
      await expect(readJson<{ error: string }>(response)).resolves.toEqual(
        expect.objectContaining({ error: "invalid_token" }),
      );
    } finally {
      await closeServer(server);
    }
  });

  test("authorizes, uploads, and completes a multi-source desktop recording", async () => {
    const { server, baseUrl } = createDesktopServer();

    try {
      const token = await authorizeDesktopToken(baseUrl);
      expect(token.user).toEqual(mockDesktopUser);
      expect(token.scope.split(" ")).toEqual([
        "profile:read",
        "personal_uploads:write",
        "meetings:read",
      ]);

      const sessionResponse = await postRecordingSession(
        baseUrl,
        token.access_token,
        [
          {
            sourceId: "owner_mic",
            kind: "owner_mic",
            label: "Me",
          },
          {
            sourceId: "system_output",
            kind: "system_output",
            label: "System/Other",
          },
        ],
      );
      await expectSuccess(sessionResponse);
      const session = await readJson<RecordingSessionResponse>(sessionResponse);
      expect(session.sources).toHaveLength(2);

      const ownerBody = Buffer.from([0, 1, 2, 3]);
      const systemBody = Buffer.from([4, 5, 6, 7, 8, 9]);
      const ownerIntentResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/segment-intent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({
            uploadId: session.uploadId,
            sourceId: "owner_mic",
            sequence: 0,
            contentType: "audio/wav",
            fileSize: ownerBody.byteLength,
            checksumSha256: checksumSha256(ownerBody),
            durationMillis: 1000,
            startedAt: "2026-06-15T00:00:00.000Z",
            endedAt: "2026-06-15T00:00:01.000Z",
            originalFileName: "owner_mic.wav",
          }),
        },
      );
      await expectSuccess(ownerIntentResponse);
      const ownerIntent =
        await readJson<RecordingSegmentIntentResponse>(ownerIntentResponse);
      const systemIntentResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/segment-intent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({
            uploadId: session.uploadId,
            sourceId: "system_output",
            sequence: 0,
            contentType: "audio/wav",
            fileSize: systemBody.byteLength,
            checksumSha256: checksumSha256(systemBody),
            durationMillis: 1000,
            startedAt: "2026-06-15T00:00:00.000Z",
            endedAt: "2026-06-15T00:00:01.000Z",
            originalFileName: "system_output.wav",
          }),
        },
      );
      await expectSuccess(systemIntentResponse);
      const systemIntent =
        await readJson<RecordingSegmentIntentResponse>(systemIntentResponse);

      await uploadSegment(ownerIntent, ownerBody);
      await uploadSegment(systemIntent, systemBody);

      for (const intent of [ownerIntent, systemIntent]) {
        const response = await fetch(
          `${baseUrl}/api/desktop/recordings/segment-complete`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token.access_token}`,
            },
            body: JSON.stringify({
              uploadId: session.uploadId,
              sourceId: intent.segment.sourceId,
              sequence: intent.segment.sequence,
              key: intent.segment.sourceS3Key,
              uploadToken: intent.uploadToken,
            }),
          },
        );
        await expectSuccess(response);
      }

      const submitResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/submit`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({
            uploadId: session.uploadId,
            title: "Desktop smoke recording",
            tags: ["desktop", "smoke"],
          }),
        },
      );
      await expectSuccess(submitResponse);
      const completed = await readJson<RecordingJobResponse>(submitResponse);
      expect(completed.job).toEqual(
        expect.objectContaining({
          uploadId: session.uploadId,
          ownerUserId: mockDesktopUser.id,
          status: "queued",
          uploadOrigin: "desktop_recording",
          title: "Desktop smoke recording",
          tags: ["desktop", "smoke"],
          segmentCount: 2,
          uploadedSegmentCount: 2,
          processedSegmentCount: 0,
        }),
      );
      expect(completed.job.sourceManifest).toEqual([
        expect.objectContaining({
          sourceId: "owner_mic",
          kind: "owner_mic",
          label: "Me",
        }),
        expect.objectContaining({
          sourceId: "system_output",
          kind: "system_output",
          label: "System/Other",
        }),
      ]);

      const statusResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/${session.uploadId}`,
        {
          headers: { Authorization: `Bearer ${token.access_token}` },
        },
      );
      await expectSuccess(statusResponse);
      const status = await readJson<RecordingJobResponse>(statusResponse);
      expect(status.job.status).toBe("queued");
      expect(status.job.sourceManifest).toHaveLength(2);
    } finally {
      await closeServer(server);
    }
  });

  test("rejects a recording segment past the maximum length for one source", async () => {
    const { server, baseUrl } = createDesktopServer();

    try {
      const { token, session } = await authorizeRecordingSession(baseUrl, [
        { sourceId: "owner_mic", kind: "owner_mic", label: "Me" },
      ]);

      const body = Buffer.from([0, 1, 2, 3]);
      const response = await fetch(
        `${baseUrl}/api/desktop/recordings/segment-intent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({
            uploadId: session.uploadId,
            sourceId: "owner_mic",
            sequence: 0,
            contentType: "audio/wav",
            fileSize: body.byteLength,
            checksumSha256: checksumSha256(body),
            durationMillis: MAXIMUM_MEETING_DURATION + 1,
            startedAt: new Date(0).toISOString(),
            endedAt: new Date(MAXIMUM_MEETING_DURATION + 1).toISOString(),
          }),
        },
      );
      expect(response.status).toBe(400);
      await expect(readJson<{ error: string }>(response)).resolves.toEqual(
        expect.objectContaining({ error: "too_large" }),
      );
    } finally {
      await closeServer(server);
    }
  });

  test("submits a desktop recording when one registered source has no segments", async () => {
    const { server, baseUrl } = createDesktopServer();

    try {
      const { token, session } = await authorizeRecordingSession(baseUrl, [
        { sourceId: "owner_mic", kind: "owner_mic", label: "Me" },
        {
          sourceId: "system_output",
          kind: "system_output",
          label: "System/Other",
        },
      ]);

      const ownerBody = Buffer.from([0, 1, 2, 3]);
      const ownerIntentResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/segment-intent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({
            uploadId: session.uploadId,
            sourceId: "owner_mic",
            sequence: 0,
            contentType: "audio/wav",
            fileSize: ownerBody.byteLength,
            checksumSha256: checksumSha256(ownerBody),
            durationMillis: 1000,
            startedAt: "2026-06-15T00:00:00.000Z",
            endedAt: "2026-06-15T00:00:01.000Z",
            originalFileName: "owner_mic.wav",
          }),
        },
      );
      await expectSuccess(ownerIntentResponse);
      const ownerIntent =
        await readJson<RecordingSegmentIntentResponse>(ownerIntentResponse);
      await uploadSegment(ownerIntent, ownerBody);

      const completeResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/segment-complete`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({
            uploadId: session.uploadId,
            sourceId: ownerIntent.segment.sourceId,
            sequence: ownerIntent.segment.sequence,
            key: ownerIntent.segment.sourceS3Key,
            uploadToken: ownerIntent.uploadToken,
          }),
        },
      );
      await expectSuccess(completeResponse);

      const submitResponse = await fetch(
        `${baseUrl}/api/desktop/recordings/submit`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token.access_token}`,
          },
          body: JSON.stringify({ uploadId: session.uploadId }),
        },
      );
      await expectSuccess(submitResponse);
      const completed = await readJson<RecordingJobResponse>(submitResponse);
      expect(completed.job).toEqual(
        expect.objectContaining({
          uploadId: session.uploadId,
          status: "queued",
          uploadOrigin: "desktop_recording",
          segmentCount: 1,
          uploadedSegmentCount: 1,
          processedSegmentCount: 0,
        }),
      );
      expect(completed.job.sourceManifest).toHaveLength(2);
    } finally {
      await closeServer(server);
    }
  });

  test("rejects duplicate source IDs when creating a desktop recording session", async () => {
    const { server, baseUrl } = createDesktopServer();

    try {
      const token = await authorizeDesktopToken(baseUrl);
      const response = await postRecordingSession(baseUrl, token.access_token, [
        {
          sourceId: "owner_mic",
          kind: "owner_mic",
        },
        {
          sourceId: "owner_mic",
          kind: "owner_mic",
        },
      ]);
      expect(response.status).toBe(400);
      await expect(readJson<{ error: string }>(response)).resolves.toEqual(
        expect.objectContaining({ error: "invalid_request" }),
      );
    } finally {
      await closeServer(server);
    }
  });
  test("desktop mutations return stable paused conflicts and status preserves the raw original", async () => {
    const { server, baseUrl } = createDesktopServer();
    try {
      const { token, session } = await authorizeRecordingSession(baseUrl, [
        { sourceId: "mic", kind: "owner_mic" },
      ]);
      const headers = {
        Authorization: "Bearer " + token.access_token,
        "Content-Type": "application/json",
      };
      const original = structuredClone(
        getMockStore().personalMediaUploadsById.get(session.uploadId),
      );
      const marker = buildPausedDesktopDraftMarker(
        { uploadId: session.uploadId, ownerUserId: mockDesktopUser.id },
        { operationId: "private-operation" },
      );
      getMockStore().deploymentControlRecords.set(
        JSON.stringify([marker.pk, marker.sk]),
        marker,
      );
      const segmentInput = {
        uploadId: session.uploadId,
        sourceId: "mic",
        sequence: 0,
        contentType: "audio/wav",
        fileSize: 10,
        checksumSha256: "a".repeat(64),
        durationMillis: 1000,
        startedAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:00:01.000Z",
      };
      for (const [route, body] of [
        ["segment-intent", segmentInput],
        [
          "segment-complete",
          {
            uploadId: session.uploadId,
            sourceId: "mic",
            sequence: 0,
            key: "synthetic/key",
            uploadToken: "synthetic-token",
          },
        ],
        ["submit", { uploadId: session.uploadId }],
      ] as const) {
        const response = await fetch(
          baseUrl + "/api/desktop/recordings/" + route,
          { method: "POST", headers, body: JSON.stringify(body) },
        );
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({
          error: "paused",
          message:
            "This draft is preserved and paused. Recovery is not available yet.",
        });
      }
      const status = await fetch(
        baseUrl + "/api/desktop/recordings/" + session.uploadId,
        { headers },
      );
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({
        job: {
          ...original,
          status: "paused",
          retryable: false,
          errorMessage:
            "This draft is preserved and paused. Recovery is not available yet.",
        },
      });
      expect(
        getMockStore().personalMediaUploadsById.get(session.uploadId),
      ).toEqual(original);
    } finally {
      await closeServer(server);
    }
  });
});
