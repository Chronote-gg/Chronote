/** @jest-environment node */
import { afterEach, describe, expect, jest, test } from "@jest/globals";

jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { fixture, input } from "../fixtures/recordingCheckpoint";
import { createRecordingCheckpointService } from "../../src/services/recordingCheckpointService";
import { MOCK_STORAGE_UPLOAD_PATH } from "../../src/constants";
import { resetMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import {
  deleteAllObjectVersionsUnderPrefix,
  fetchObjectBytesFromS3,
  downloadObjectToFile,
  getSignedUploadPost,
  getStoredObjectMetadata,
  uploadObjectToS3,
  uploadVerifiedObjectToS3,
} from "../../src/services/storageService";

jest.mock("@aws-sdk/s3-presigned-post", () => ({
  createPresignedPost: jest.fn(async () => ({
    url: "https://s3.example.com/upload",
    fields: { key: "contact-feedback/test.png" },
  })),
}));

const mockedCreatePresignedPost = jest.mocked(createPresignedPost);
const originalTranscriptBucket = Object.getOwnPropertyDescriptor(
  config.storage,
  "transcriptBucket",
);
const originalMockEnabled = Object.getOwnPropertyDescriptor(
  config.mock,
  "enabled",
);

describe("storageService upload POST signing", () => {
  test("verifies uploaded bytes incrementally from the exact acknowledged version", async () => {
    useRemoteStorage();
    const body = Buffer.from("verified audio");
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async (command) => {
        if (command instanceof PutObjectCommand)
          return { VersionId: "version-verified" };
        expect(command).toBeInstanceOf(GetObjectCommand);
        expect(command.input).toMatchObject({
          Key: "audio",
          VersionId: "version-verified",
        });
        return {
          VersionId: "version-verified",
          Body: {
            transformToWebStream: () =>
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(body.subarray(0, 4));
                  controller.enqueue(body.subarray(4));
                  controller.close();
                },
              }),
          },
        };
      });
    expect(await uploadVerifiedObjectToS3("audio", body, "audio/mpeg")).toEqual(
      {
        key: "audio",
        versionId: "version-verified",
        byteLength: body.length,
        checksumSha256: createHash("sha256").update(body).digest("hex"),
      },
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  test.each(["corrupt", "short", "oversized", "missing", "wrong-version"])(
    "a %s readback cannot produce a verified receipt",
    async (failure) => {
      useRemoteStorage();
      jest
        .spyOn(S3Client.prototype, "send")
        .mockImplementation(async (command) => {
          if (command instanceof PutObjectCommand)
            return { VersionId: "version-verified" };
          if (failure === "missing") return {};
          const bytes = Buffer.from(
            failure === "short"
              ? "ab"
              : failure === "oversized"
                ? "abcd"
                : failure === "corrupt"
                  ? "xyz"
                  : "abc",
          );
          return {
            VersionId:
              failure === "wrong-version" ? "other" : "version-verified",
            Body: {
              transformToWebStream: () =>
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                  },
                }),
            },
          };
        });
      await expect(
        uploadVerifiedObjectToS3("audio", "abc", "audio/mpeg"),
      ).rejects.toThrow();
    },
  );

  test("lost upload acknowledgment never authorizes verification by reading the key", async () => {
    useRemoteStorage();
    jest.spyOn(console, "error").mockImplementation(() => {});
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => {
        throw new Error("ACK lost");
      });
    expect(
      await uploadVerifiedObjectToS3("audio", "abc", "audio/mpeg"),
    ).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("abort after a held verification read preserves request ownership until the read settles", async () => {
    useRemoteStorage();
    const controller = new AbortController();
    let release!: () => void;
    jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async (command) => {
        if (command instanceof PutObjectCommand)
          return { VersionId: "version-verified" };
        return {
          VersionId: "version-verified",
          Body: {
            transformToWebStream: () =>
              new ReadableStream<Uint8Array>({
                start(stream) {
                  release = () => {
                    stream.enqueue(Buffer.from("abc"));
                    stream.close();
                  };
                },
              }),
          },
        };
      });
    let settled = false;
    const pending = uploadVerifiedObjectToS3("audio", "abc", "audio/mpeg", {
      signal: controller.signal,
    }).finally(() => {
      settled = true;
    });
    const rejected = expect(pending).rejects.toThrow("stop");
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort(new Error("stop"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    release();
    await rejected;
  });
  test("returns only a direct upload acknowledgment and never repairs a lost acknowledgment with a read", async () => {
    useRemoteStorage();
    const acknowledgment = jest.fn();
    const options = { onAcknowledged: acknowledgment };
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({ VersionId: "version-7" }));
    expect(
      await uploadObjectToS3("transcript", "abc", "application/json", options),
    ).toBe("transcript");
    expect(acknowledgment).toHaveBeenCalledWith({
      key: "transcript",
      versionId: "version-7",
    });
    acknowledgment.mockClear();
    send.mockRejectedValueOnce(new Error("ACK lost") as never);
    expect(
      await uploadObjectToS3("transcript", "abc", "application/json", options),
    ).toBeUndefined();
    expect(acknowledgment).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetMockStore();
    if (originalTranscriptBucket) {
      Object.defineProperty(
        config.storage,
        "transcriptBucket",
        originalTranscriptBucket,
      );
    }
    if (originalMockEnabled) {
      Object.defineProperty(config.mock, "enabled", originalMockEnabled);
    }
    mockedCreatePresignedPost.mockClear();
  });

  test("deletes every version and delete marker under a folder prefix, across pages", async () => {
    useRemoteStorage();
    const prefix = "guild/channel_m1_2026/";
    const send = jest.fn(async (command: unknown) => {
      if (command instanceof ListObjectVersionsCommand)
        return command.input.KeyMarker
          ? {
              IsTruncated: false,
              Versions: [{ Key: `${prefix}transcript.json`, VersionId: "v3" }],
            }
          : {
              IsTruncated: true,
              NextKeyMarker: `${prefix}audio.mp3`,
              NextVersionIdMarker: "v2",
              Versions: [{ Key: `${prefix}audio.mp3`, VersionId: "v1" }],
              DeleteMarkers: [{ Key: `${prefix}audio.mp3`, VersionId: "v2" }],
            };
      return {};
    });
    const client = { send } as unknown as S3Client;
    await expect(
      deleteAllObjectVersionsUnderPrefix(prefix, client),
    ).resolves.toBe(3);
    const deletes = send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof DeleteObjectsCommand);
    expect(deletes.map((command) => command.input.Delete?.Objects)).toEqual([
      [
        { Key: `${prefix}audio.mp3`, VersionId: "v1" },
        { Key: `${prefix}audio.mp3`, VersionId: "v2" },
      ],
      [{ Key: `${prefix}transcript.json`, VersionId: "v3" }],
    ]);
    const lists = send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof ListObjectVersionsCommand);
    expect(lists.map((command) => command.input.Prefix)).toEqual([
      prefix,
      prefix,
    ]);
  });

  test("refuses an unbounded prefix and surfaces per-object S3 errors", async () => {
    useRemoteStorage();
    const send = jest.fn(async (command: unknown) =>
      command instanceof ListObjectVersionsCommand
        ? { Versions: [{ Key: "a/b/c", VersionId: "v1" }] }
        : { Errors: [{ Key: "a/b/c", Code: "AccessDenied" }] },
    );
    const client = { send } as unknown as S3Client;
    await expect(
      deleteAllObjectVersionsUnderPrefix("a/b", client),
    ).rejects.toThrow("unbounded");
    await expect(
      deleteAllObjectVersionsUnderPrefix("/", client),
    ).rejects.toThrow("unbounded");
    await expect(
      deleteAllObjectVersionsUnderPrefix("a/b/", client),
    ).rejects.toThrow("refused 1");
  });

  test("adds content type and content length constraints to presigned POST policy", async () => {
    useRemoteStorage();

    const result = await getSignedUploadPost(
      "contact-feedback/test.png",
      "image/png",
      20,
      300,
    );

    expect(result).toEqual({
      url: "https://s3.example.com/upload",
      fields: { key: "contact-feedback/test.png" },
    });
    expect(mockedCreatePresignedPost).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        Bucket: "test-bucket",
        Key: "contact-feedback/test.png",
        Conditions: [
          ["content-length-range", 1, 20],
          ["eq", "$Content-Type", "image/png"],
        ],
        Fields: { "Content-Type": "image/png" },
        Expires: 300,
      }),
    );
  });

  test("returns a local upload POST in mock mode without S3", async () => {
    useLocalStorage();

    const result = await getSignedUploadPost(
      "personal-media-uploads/user-1/upload-1/source.wav",
      "audio/wav",
      1234,
      300,
    );

    expect(result).toEqual({
      url: `${config.mcp.publicBaseUrl}${MOCK_STORAGE_UPLOAD_PATH}`,
      fields: {
        key: "personal-media-uploads/user-1/upload-1/source.wav",
        "Content-Type": "audio/wav",
        "x-chronote-max-bytes": "1234",
      },
    });
    expect(mockedCreatePresignedPost).not.toHaveBeenCalled();
  });

  test("stores and downloads binary objects in mock mode without S3", async () => {
    useLocalStorage();
    const key = "personal-media-uploads/user-1/upload-1/source.wav";
    const body = Buffer.from([0, 1, 2, 255, 16, 32]);

    await expect(uploadObjectToS3(key, body, "audio/wav")).resolves.toBe(key);
    await expect(getStoredObjectMetadata(key)).resolves.toEqual({
      contentLength: body.byteLength,
    });

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "chronote-test-"));
    const destination = path.join(tempDir, "source.wav");
    try {
      await expect(downloadObjectToFile(key, destination)).resolves.toBe(true);
      await expect(fs.readFile(destination)).resolves.toEqual(body);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
  test("checkpoint immutability preserves the first mock object while ordinary writes still replace it", async () => {
    Object.defineProperty(config.mock, "enabled", {
      get: () => true,
      configurable: true,
    });
    const json = Buffer.from(JSON.stringify({ text: "ab".repeat(9000) }));
    const key = `test/checkpoints/v1/1-test/manifests/1-${createHash("sha256").update(json).digest("hex")}.json`;
    const options = { immutable: true, compressCheckpointManifest: true };
    await uploadObjectToS3(key, json, "application/json", options);
    await expect(
      uploadObjectToS3(key, "replacement", "text/plain", options),
    ).resolves.toBeUndefined();
    expect(Buffer.from((await fetchObjectBytesFromS3(key))!).equals(json)).toBe(
      true,
    );
    await uploadObjectToS3(key, "ordinary", "text/plain");
    expect(Buffer.from((await fetchObjectBytesFromS3(key))!).toString()).toBe(
      "ordinary",
    );
  });
  test("a plain and a gzipped checkpoint recover the same manifest and reject a changed digest", async () => {
    const { repository, objects, service } = fixture();
    const saved = await service.flush(input);
    if (saved.kind !== "committed") throw new Error("Checkpoint not saved");
    const { checkpoint } = saved;
    const plain = objects.get(checkpoint.manifest.key)!;
    const expected = await service.readMetadata(checkpoint);
    const reader = createRecordingCheckpointService({
      repository,
      objects: {
        read: fetchObjectBytesFromS3,
        upload: uploadObjectToS3,
        inspect: getStoredObjectMetadata,
      },
    });
    useRemoteStorage();
    const changed = Buffer.from(plain);
    changed[0] ^= 1;
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({}));
    for (const encoded of [false, true]) {
      send.mockImplementationOnce(async () =>
        storedBody(encoded ? gzipSync(plain) : plain, encoded),
      );
      await expect(reader.readMetadata(checkpoint)).resolves.toEqual(expected);
    }
    send.mockImplementationOnce(async () => storedBody(gzipSync(changed)));
    await expect(reader.readMetadata(checkpoint)).rejects.toThrow(
      "manifest was not preserved",
    );
  });

  test("only manifest keys opt into gzip and malformed or oversized data cannot be read", async () => {
    useRemoteStorage();
    const key = `folder/checkpoints/v1/3-owner/manifests/7-${"a".repeat(64)}.json`;
    const bytes = gzipSync("original");
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => storedBody(bytes));
    await expect(fetchObjectBytesFromS3("folder/audio")).resolves.toEqual(
      bytes,
    );
    for (const invalid of [
      bytes.subarray(0, -2),
      gzipSync(Buffer.alloc(16 * 1024 * 1024 + 1)),
    ]) {
      send.mockImplementationOnce(async () => storedBody(invalid));
      await expect(fetchObjectBytesFromS3(key)).rejects.toThrow(
        "Failed to read checkpoint",
      );
    }
    for (const cancel of [
      jest.fn(() => Promise.reject(new Error("already closed"))),
      jest.fn(() => new Promise<void>(() => {})),
    ]) {
      send.mockImplementationOnce(async () => ({
        ContentEncoding: " GZip, identity ",
        ContentLength: 17 * 1024 * 1024,
        Body: { transformToWebStream: () => ({ cancel }) },
      }));
      await expect(fetchObjectBytesFromS3(key)).rejects.toThrow(
        "Failed to read checkpoint",
      );
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  });

  test("manifest decoding tolerates a stripped header or an already decoded response", async () => {
    useRemoteStorage();
    const key = `folder/checkpoints/v1/3-owner/manifests/7-${"a".repeat(64)}.json`;
    const json = Buffer.from('{"revision":7}');
    const encoded = gzipSync(json);
    jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementationOnce(async () => storedBody(encoded, false))
      .mockImplementationOnce(async () => ({
        ...storedBody(json),
        ContentLength: encoded.length,
      }));
    for (let i = 0; i < 2; i++)
      await expect(fetchObjectBytesFromS3(key)).resolves.toEqual(json);
  });

  test("only an opted-in immutable manifest uses the shorter gzip payload", async () => {
    useRemoteStorage();
    const key = `test/checkpoints/v1/1-owner/manifests/1-${"f".repeat(64)}.json`;
    const json = "application/json";
    const raw = Buffer.from(JSON.stringify({ text: "abc".repeat(6000) }));
    const options = { immutable: true, compressCheckpointManifest: true };
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({}));
    await expect(uploadObjectToS3(key, raw, json, options)).resolves.toBe(key);
    const stored = (send.mock.calls[0][0] as PutObjectCommand).input;
    const encoded = stored.Body as Buffer;
    expect(stored).toMatchObject({
      ContentEncoding: "gzip",
      ContentLength: encoded.length,
      ContentType: json,
      IfNoneMatch: "*",
    });
    expect(encoded.length).toBeLessThan(raw.length);
    expect(gunzipSync(encoded)).toEqual(raw);
    send.mockImplementationOnce(async (command) => {
      expect(command).toBeInstanceOf(GetObjectCommand);
      expect(command.input).toMatchObject({
        Bucket: stored.Bucket,
        Key: stored.Key,
      });
      return { ...stored, Body: storedBody(encoded).Body };
    });
    await expect(fetchObjectBytesFromS3(key)).resolves.toEqual(raw);

    // A lost receipt must not trigger a second write with a different encoding.
    send.mockClear().mockImplementationOnce(async () => {
      throw new Error("lost receipt");
    });
    await expect(
      uploadObjectToS3(key, raw, json, options),
    ).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);

    for (const [path, bytes, type, settings] of [
      [key, raw, json, { immutable: true }],
      [key, raw, json, { ...options, immutable: false }],
      ["folder/context.json", raw, json, options],
      [key, raw, "audio/pcm", options],
      [key, Buffer.alloc(16 * 1024 - 1), json, options],
      [key, Buffer.alloc(16 * 1024 * 1024 + 1), json, options],
      [key, randomBytes(16 * 1024), json, options],
    ] as const) {
      send.mockClear();
      await expect(uploadObjectToS3(path, bytes, type, settings)).resolves.toBe(
        path,
      );
      const plain = (send.mock.calls[0][0] as PutObjectCommand).input;
      expect(plain.ContentEncoding).toBeUndefined();
      expect(plain.Body).toBe(bytes);
      expect(plain.ContentLength).toBe(bytes.length);
    }
  });

  test("compression failure warns without exposing the manifest or error", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    await jest.isolateModulesAsync(async () => {
      const zlib = jest.requireActual<typeof import("node:zlib")>("node:zlib");
      jest.spyOn(zlib, "gzip").mockImplementationOnce(() => {
        throw new Error("private compressor details");
      });
      const { compressCheckpointManifest } =
        await import("../../src/services/checkpointManifestStorage");
      await expect(
        compressCheckpointManifest(
          `private/checkpoints/v1/1-owner/manifests/2-${"a".repeat(64)}.json`,
          Buffer.alloc(16 * 1024, "private"),
          "application/json",
        ),
      ).resolves.toBeUndefined();
    });
    expect(warn.mock.calls).toEqual([
      ["Checkpoint manifest compression failed. Saving plain JSON."],
    ]);
  });

  test("cancelling compression suppresses the put and acknowledgment", async () => {
    useRemoteStorage();
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({}));
    const controller = new AbortController();
    const onAcknowledged = jest.fn();
    const pending = uploadObjectToS3(
      `test/checkpoints/v1/1-owner/manifests/2-${"a".repeat(64)}.json`,
      Buffer.alloc(128 * 1024),
      "application/json",
      {
        immutable: true,
        compressCheckpointManifest: true,
        signal: controller.signal,
        onAcknowledged,
      },
    );
    controller.abort();
    await expect(pending).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(onAcknowledged).not.toHaveBeenCalled();
  });

  test("checkpoint upload uses existing SDK immutable condition and actual AbortSignal", async () => {
    useRemoteStorage();
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({}));
    const controller = new AbortController();
    await expect(
      uploadObjectToS3("checkpoint", Buffer.from("generated"), "audio/ogg", {
        immutable: true,
        signal: controller.signal,
      }),
    ).resolves.toBe("checkpoint");
    expect(send).toHaveBeenCalledWith(expect.any(PutObjectCommand), {
      abortSignal: controller.signal,
    });
    expect(send.mock.calls[0][0].input).toMatchObject({ IfNoneMatch: "*" });
    controller.abort();
    await expect(
      uploadObjectToS3("checkpoint2", "generated", "text/plain", {
        signal: controller.signal,
      }),
    ).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });
  test("storage read passes actual signal and ordinary upload failures still return undefined", async () => {
    useRemoteStorage();
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({
        Body: { transformToByteArray: async () => Buffer.from("generated") },
      }));
    const signal = new AbortController().signal;
    expect(await fetchObjectBytesFromS3("checkpoint", signal)).toEqual(
      Buffer.from("generated"),
    );
    expect(send).toHaveBeenCalledWith(expect.any(GetObjectCommand), {
      abortSignal: signal,
    });
    send.mockImplementation(async () => {
      throw new Error("synthetic unavailable");
    });
    jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      uploadObjectToS3("ordinary", "generated", "text/plain"),
    ).resolves.toBeUndefined();
    await expect(fetchObjectBytesFromS3("checkpoint")).rejects.toThrow(
      "Failed to read checkpoint",
    );
  });
  test("download retains a held SDK body after abort and never writes its late bytes", async () => {
    Object.defineProperty(config.mock, "enabled", {
      get: () => false,
      configurable: true,
    });
    Object.defineProperty(config.storage, "transcriptBucket", {
      get: () => "synthetic-bucket",
      configurable: true,
    });
    let releaseBody!: (value: Uint8Array) => void;
    const body = new Promise<Uint8Array>((resolve) => {
      releaseBody = resolve;
    });
    const readBody = jest.fn(() => body);
    const send = jest
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(async () => ({
        Body: { transformToByteArray: readBody },
      }));
    const write = jest.spyOn(fs, "writeFile").mockResolvedValue();
    const controller = new AbortController();
    let settled = false;
    const download = downloadObjectToFile(
      "synthetic-key",
      "synthetic-unused-path",
      controller.signal,
    );
    const observed = download.finally(() => {
      settled = true;
    });
    const rejected = expect(observed).rejects.toThrow("synthetic stop");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(readBody).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.any(GetObjectCommand), {
      abortSignal: controller.signal,
    });
    controller.abort(new Error("synthetic stop"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    releaseBody(Buffer.from("synthetic late body"));
    await rejected;
    expect(write).not.toHaveBeenCalled();
  });
});

function storedBody(bytes: Buffer, gzip = true) {
  return {
    ContentEncoding: gzip ? "gzip" : undefined,
    ContentLength: bytes.length,
    Body: { transformToByteArray: async () => bytes },
  };
}

function useLocalStorage() {
  Object.defineProperty(config.mock, "enabled", {
    get: () => true,
    configurable: true,
  });
  Object.defineProperty(config.storage, "transcriptBucket", {
    get: () => "local-transcripts",
    configurable: true,
  });
}

function useRemoteStorage() {
  Object.defineProperty(config.mock, "enabled", {
    get: () => false,
    configurable: true,
  });
  Object.defineProperty(config.storage, "transcriptBucket", {
    get: () => "test-bucket",
    configurable: true,
  });
}
