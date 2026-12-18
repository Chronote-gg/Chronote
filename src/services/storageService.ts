import type { NodeJsClient } from "@smithy/types";
import { Readable } from "node:stream";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import {
  storedArtifactSchema,
  type StoredArtifact,
} from "../types/storedArtifact";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "./configService";
import {
  compressCheckpointManifest,
  readCheckpointBody,
} from "./checkpointManifestStorage";
import { getMockStore } from "../repositories/mockStore";
import { MOCK_STORAGE_UPLOAD_PATH } from "../constants";

export type SignedUploadPost = {
  url: string;
  fields: Record<string, string>;
};

export type StoredObjectMetadata = {
  contentLength?: number;
  contentType?: string;
};

export class StoredObjectMetadataError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StoredObjectMetadataError";
  }
}

const storageCredentials =
  config.storage.accessKeyId.length > 0 &&
  config.storage.secretAccessKey.length > 0
    ? {
        accessKeyId: config.storage.accessKeyId,
        secretAccessKey: config.storage.secretAccessKey,
      }
    : undefined;

const s3Client = new S3Client({
  region: config.storage.awsRegion,
  endpoint: config.storage.endpoint,
  forcePathStyle: config.storage.forcePathStyle,
  ...(storageCredentials ? { credentials: storageCredentials } : {}),
});

const buildMockUploadPost = (
  key: string,
  contentType: string,
  maxBytes: number,
): SignedUploadPost => ({
  url: `${config.mcp.publicBaseUrl}${MOCK_STORAGE_UPLOAD_PATH}`,
  fields: {
    key,
    "Content-Type": contentType,
    "x-chronote-max-bytes": String(maxBytes),
  },
});

export type StorageWriteOptions = {
  signal?: AbortSignal;
  immutable?: boolean;
  onAcknowledged?: (receipt: { key: string; versionId: string | null }) => void;
};

function acknowledgeUpload(
  options: StorageWriteOptions,
  key: string,
  versionId: string | undefined,
) {
  options.onAcknowledged?.({ key, versionId: versionId ?? null });
}

function storeMockObject(
  key: string,
  body: string | Uint8Array,
  immutable?: boolean,
) {
  const objects = getMockStore().objectsByKey;
  if (immutable && objects.has(key)) return undefined;
  objects.set(key, typeof body === "string" ? body : Buffer.from(body));
  return key;
}

export async function uploadObjectToS3(
  key: string,
  body: string | Uint8Array | Buffer,
  contentType: string,
  options: StorageWriteOptions & { compressCheckpointManifest?: boolean } = {},
): Promise<string | undefined> {
  if (options.signal?.aborted) return undefined;
  if (config.mock.enabled) return storeMockObject(key, body, options.immutable);

  if (!config.storage.transcriptBucket) {
    console.warn("TRANSCRIPTS_BUCKET not set; skipping upload to S3.");
    return undefined;
  }

  try {
    const encoded =
      options.immutable && options.compressCheckpointManifest
        ? await compressCheckpointManifest(key, body, contentType)
        : undefined;
    options.signal?.throwIfAborted();
    const payload = encoded ?? body;

    const receipt = await s3Client.send(
      new PutObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
        Body: payload,
        ContentType: contentType,
        ContentLength: Buffer.byteLength(payload),
        ...(encoded ? { ContentEncoding: "gzip" } : {}),
        ...(options.immutable ? { IfNoneMatch: "*" } : {}),
      }),
      { abortSignal: options.signal },
    );
    acknowledgeUpload(options, key, receipt.VersionId);
    return key;
  } catch (error) {
    if (!options.immutable)
      console.error("Failed to upload object to S3", error);
    return undefined;
  }
}

async function readStoredArtifactDigest(
  stream: ReadableStream<Uint8Array>,
  maximumBytes: number,
  signal?: AbortSignal,
) {
  const reader = stream.getReader();
  const hash = createHash("sha256");
  let byteLength = 0;
  try {
    signal?.throwIfAborted();
    for (;;) {
      const next = await reader.read();
      signal?.throwIfAborted();
      if (next.done) break;
      byteLength += next.value.byteLength;
      if (byteLength > maximumBytes)
        throw new StoredObjectMetadataError(
          "Stored artifact exceeds expected length",
        );
      hash.update(next.value);
    }
    return { byteLength, checksumSha256: hash.digest("hex") };
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function verifyStoredArtifact(
  reference: StoredArtifact,
  signal?: AbortSignal,
): Promise<void> {
  storedArtifactSchema.parse(reference);
  signal?.throwIfAborted();
  let byteLength: number;
  let checksumSha256: string;
  if (config.mock.enabled) {
    const bytes = getMockStore().objectsByKey.get(reference.key);
    if (bytes === undefined)
      throw new StoredObjectMetadataError("Stored artifact is missing");
    byteLength = Buffer.byteLength(bytes);
    checksumSha256 = createHash("sha256").update(bytes).digest("hex");
  } else {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: reference.key,
        ...(reference.versionId ? { VersionId: reference.versionId } : {}),
      }),
      { abortSignal: signal },
    );
    if (!response.Body)
      throw new StoredObjectMetadataError("Stored artifact is unavailable");
    const stream = response.Body.transformToWebStream();
    if (reference.versionId && response.VersionId !== reference.versionId) {
      await stream.cancel();
      throw new StoredObjectMetadataError(
        "Stored artifact version is unavailable",
      );
    }
    ({ byteLength, checksumSha256 } = await readStoredArtifactDigest(
      stream,
      reference.byteLength,
      signal,
    ));
  }
  signal?.throwIfAborted();
  if (
    byteLength !== reference.byteLength ||
    checksumSha256 !== reference.checksumSha256
  )
    throw new StoredObjectMetadataError(
      "Stored artifact checksum or length differs",
    );
}

/** Ordinary uploads retain their direct-acknowledgment contract. Cleanup opts into readback. */
export async function uploadVerifiedObjectToS3(
  key: string,
  body: string | Uint8Array | Buffer,
  contentType: string,
  options: StorageWriteOptions = {},
): Promise<StoredArtifact | undefined> {
  let acknowledged: { key: string; versionId: string | null } | undefined;
  const uploaded = await uploadObjectToS3(key, body, contentType, {
    signal: options.signal,
    immutable: options.immutable,
    onAcknowledged(receipt) {
      acknowledged = receipt;
      options.onAcknowledged?.(receipt);
    },
  });
  if (!uploaded) return undefined;
  if (!config.mock.enabled && (!acknowledged || acknowledged.key !== key))
    throw new StoredObjectMetadataError(
      "Direct artifact acknowledgment unavailable",
    );
  const reference = storedArtifactSchema.parse({
    key: uploaded,
    versionId: acknowledged?.versionId ?? null,
    byteLength: Buffer.byteLength(body),
    checksumSha256: createHash("sha256").update(body).digest("hex"),
  });
  await verifyStoredArtifact(reference, options.signal);
  return reference;
}

const isMissingKeyError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const maybe = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    maybe.name === "NoSuchKey" ||
    maybe.Code === "NoSuchKey" ||
    maybe.name === "NotFound" ||
    maybe.$metadata?.httpStatusCode === 404
  );
};

async function fetchObjectAsString(
  key: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted();
  if (config.mock.enabled) {
    const mockObject = getMockStore().objectsByKey.get(key);
    return Buffer.isBuffer(mockObject)
      ? mockObject.toString("utf8")
      : mockObject;
  }

  if (!config.storage.transcriptBucket) {
    console.warn("TRANSCRIPTS_BUCKET not set; cannot fetch object from S3.");
    return undefined;
  }

  try {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
      }),
      { abortSignal: signal },
    );

    const body = response.Body;
    if (!body) return undefined;

    const text = await body.transformToString();
    signal?.throwIfAborted();
    return text;
  } catch (error) {
    signal?.throwIfAborted();
    if (isMissingKeyError(error)) {
      return undefined;
    }
    console.error("Failed to fetch object from S3", error);
  }

  return undefined;
}

/**
 * Permanently removes every version and delete marker under one prefix in the
 * versioned transcripts bucket. Callers must pass a validated folder prefix
 * ending in "/"; see `meetingArtifactPrefixes`.
 */
export async function deleteAllObjectVersionsUnderPrefix(
  prefix: string,
  client: Pick<S3Client, "send"> = s3Client,
  signal?: AbortSignal,
): Promise<number> {
  if (!prefix.endsWith("/") || prefix === "/")
    throw new Error("Refusing to delete an unbounded S3 prefix");
  if (config.mock.enabled) {
    const objects = getMockStore().objectsByKey;
    const keys = [...objects.keys()].filter((key) => key.startsWith(prefix));
    keys.forEach((key) => objects.delete(key));
    return keys.length;
  }
  const Bucket = config.storage.transcriptBucket;
  if (!Bucket) throw new Error("Transcript bucket is not configured");
  let deleted = 0;
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const page = await client.send(
      new ListObjectVersionsCommand({
        Bucket,
        Prefix: prefix,
        KeyMarker,
        VersionIdMarker,
      }),
      { abortSignal: signal },
    );
    const Objects = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]
      .filter((entry) => entry.Key?.startsWith(prefix))
      .map((entry) => ({ Key: entry.Key, VersionId: entry.VersionId }));
    if (Objects.length > 0) {
      const result = await client.send(
        new DeleteObjectsCommand({ Bucket, Delete: { Objects, Quiet: true } }),
        { abortSignal: signal },
      );
      if (result.Errors?.length)
        throw new Error(
          `S3 refused ${result.Errors.length} object version deletions`,
        );
      deleted += Objects.length;
    }
    KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
    VersionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
  } while (KeyMarker);
  return deleted;
}

export async function fetchJsonFromS3<T>(
  key: string,
  signal?: AbortSignal,
): Promise<T | undefined> {
  const raw = await fetchObjectAsString(key, signal);
  signal?.throwIfAborted();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error("Failed to parse JSON from S3", error);
    return undefined;
  }
}

export async function getSignedUploadUrl(
  key: string,
  contentType: string,
  expiresInSeconds: number = 300,
): Promise<string | undefined> {
  if (!config.storage.transcriptBucket) {
    return undefined;
  }
  try {
    return await getSignedUrl(
      s3Client,
      new PutObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
        ContentType: contentType,
      }),
      { expiresIn: expiresInSeconds },
    );
  } catch (error) {
    console.error("Failed to generate signed upload URL", error);
    return undefined;
  }
}

export async function getSignedUploadPost(
  key: string,
  contentType: string,
  maxBytes: number,
  expiresInSeconds: number = 300,
): Promise<SignedUploadPost | undefined> {
  if (config.mock.enabled) {
    return buildMockUploadPost(key, contentType, maxBytes);
  }

  if (!config.storage.transcriptBucket) {
    return undefined;
  }
  try {
    return await createPresignedPost(s3Client, {
      Bucket: config.storage.transcriptBucket,
      Key: key,
      Conditions: [
        ["content-length-range", 1, maxBytes],
        ["eq", "$Content-Type", contentType],
      ],
      Fields: {
        "Content-Type": contentType,
      },
      Expires: expiresInSeconds,
    });
  } catch (error) {
    console.error("Failed to generate signed upload POST", error);
    return undefined;
  }
}

export async function getStoredObjectMetadata(
  key: string,
  signal?: AbortSignal,
): Promise<StoredObjectMetadata | undefined> {
  if (config.mock.enabled) {
    const mockObject = getMockStore().objectsByKey.get(key);
    return mockObject
      ? {
          contentLength: Buffer.isBuffer(mockObject)
            ? mockObject.byteLength
            : Buffer.byteLength(mockObject),
        }
      : undefined;
  }

  if (!config.storage.transcriptBucket) {
    console.warn("TRANSCRIPTS_BUCKET not set; cannot inspect object in S3.");
    return undefined;
  }

  try {
    const response = await s3Client.send(
      new HeadObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
      }),
      { abortSignal: signal },
    );
    return {
      contentLength: response.ContentLength,
      contentType: response.ContentType,
    };
  } catch (error) {
    if (isMissingKeyError(error)) return undefined;
    console.error("Failed to inspect object in S3", error);
    throw new StoredObjectMetadataError("Failed to inspect object in S3.", {
      cause: error,
    });
  }
}

export async function openAudioBody(
  key: string,
  range: { start: number; end: number },
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (config.mock.enabled) {
    const data = getMockStore().objectsByKey.get(key);
    if (!data) return;
    return Readable.from([
      Buffer.from(data).subarray(range.start, range.end + 1),
    ]);
  }
  const client = s3Client as NodeJsClient<S3Client>;
  const result = await client.send(
    new GetObjectCommand({
      Bucket: config.storage.transcriptBucket,
      Key: key,
      Range: "bytes=" + range.start + "-" + range.end,
    }),
    { abortSignal: signal },
  );
  return result.Body;
}

export async function getSignedObjectUrl(
  key: string,
  expiresInSeconds: number = 900,
): Promise<string | undefined> {
  if (!config.storage.transcriptBucket) {
    return undefined;
  }
  try {
    return await getSignedUrl(
      s3Client,
      new GetObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
      }),
      { expiresIn: expiresInSeconds },
    );
  } catch (error) {
    console.error("Failed to sign S3 object URL", error);
    return undefined;
  }
}

export async function downloadObjectToFile(
  key: string,
  destinationPath: string,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  if (config.mock.enabled) {
    const mockObject = getMockStore().objectsByKey.get(key);
    if (!mockObject) return false;
    await fs.writeFile(destinationPath, mockObject);
    return true;
  }

  if (!config.storage.transcriptBucket) {
    console.warn("TRANSCRIPTS_BUCKET not set; cannot download object from S3.");
    return false;
  }
  try {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
      }),
      { abortSignal: signal },
    );
    const body = response.Body;
    if (!body) return false;
    const bytes = await body.transformToByteArray();
    signal?.throwIfAborted();
    await fs.writeFile(destinationPath, bytes);
    signal?.throwIfAborted();
    return true;
  } catch (error) {
    signal?.throwIfAborted();
    console.error("Failed to download object from S3", error);
    return false;
  }
}

/** Bytes are verified by checkpoint callers. Existing text/file error behavior is unchanged. */
export async function fetchObjectBytesFromS3(
  key: string,
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  signal?.throwIfAborted();
  if (config.mock.enabled) {
    const value = getMockStore().objectsByKey.get(key);
    return value === undefined ? undefined : Buffer.from(value);
  }
  if (!config.storage.transcriptBucket) return undefined;
  try {
    const response = await s3Client.send(
      new GetObjectCommand({
        Bucket: config.storage.transcriptBucket,
        Key: key,
      }),
      { abortSignal: signal },
    );
    return await readCheckpointBody(key, response, signal);
  } catch (error) {
    if (isMissingKeyError(error)) return undefined;
    throw new StoredObjectMetadataError("Failed to read checkpoint object", {
      cause: error,
    });
  }
}
