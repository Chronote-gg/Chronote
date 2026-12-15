import type { GetObjectCommandOutput } from "@aws-sdk/client-s3";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

const compress = promisify(gzip);
const decompress = promisify(gunzip);
const maxManifestBytes = 16 * 1024 * 1024;
const manifestKey =
  /\/checkpoints\/v1\/\d+-[^/]+\/manifests\/\d+-[a-f0-9]{64}\.json$/;

// Keep small manifests and anything beyond the reader limit in plain JSON.
// Compression can fail before the put. Never retry an ambiguous write with a
// different body under the same immutable key.
export async function compressCheckpointManifest(
  key: string,
  body: string | Uint8Array,
  contentType: string,
) {
  if (
    typeof body === "string" ||
    contentType !== "application/json" ||
    !manifestKey.test(key) ||
    body.byteLength < 16 * 1024 ||
    body.byteLength > maxManifestBytes
  )
    return undefined;
  try {
    const encoded = await compress(body, { level: 3 });
    return encoded.length < body.byteLength ? encoded : undefined;
  } catch {
    console.warn("Checkpoint manifest compression failed. Saving plain JSON.");
    return undefined;
  }
}

type StoredResponse = Pick<
  GetObjectCommandOutput,
  "Body" | "ContentEncoding" | "ContentLength"
>;

function checkDeclaredSize(response: StoredResponse) {
  const { Body, ContentLength, ContentEncoding } = response;
  const marked = ContentEncoding?.split(",").some(
    (value) => value.trim().toLowerCase() === "gzip",
  );
  if (marked && (!ContentLength || ContentLength > maxManifestBytes)) {
    // A failed or stalled discard must not hold up recovery.
    void Promise.resolve()
      .then(() => Body?.transformToWebStream().cancel())
      .catch(() => undefined);
    throw new Error("Invalid compressed checkpoint length");
  }
  return marked;
}

// Only checkpoint readers interpret storage encoding. Keep manifests on the
// immutable upload and byte-read path. Generic artifact verification hashes
// stored bytes, whereas a checkpoint's digest and length describe the JSON.
export async function readCheckpointBody(
  key: string,
  response: StoredResponse,
  signal?: AbortSignal,
) {
  const { Body, ContentLength } = response;
  if (!Body) {
    signal?.throwIfAborted();
    return undefined;
  }
  const manifest = manifestKey.test(key);
  const marked = manifest && checkDeclaredSize(response);
  const bytes = await Body.transformToByteArray();
  signal?.throwIfAborted();
  if (!manifest) return bytes;
  // A transport can strip a header or already have inflated the body. JSON
  // cannot start with the two gzip signature bytes.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    if (marked && bytes.length > maxManifestBytes)
      throw new Error("Oversized decoded checkpoint");
    return bytes;
  }
  if (bytes.length !== ContentLength || bytes.length > maxManifestBytes)
    throw new Error("Invalid compressed checkpoint length");
  const decoded = await decompress(bytes, {
    maxOutputLength: maxManifestBytes,
  });
  signal?.throwIfAborted();
  return decoded;
}
