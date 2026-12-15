import type { GetObjectCommandOutput } from "@aws-sdk/client-s3";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const decompress = promisify(gunzip);
const maxManifestBytes = 16 * 1024 * 1024;
const manifestKey =
  /\/checkpoints\/v1\/\d+-[^/]+\/manifests\/\d+-[a-f0-9]{64}\.json$/;

// The pointer's length and digest always describe the original JSON. Leave
// ordinary objects and existing uncompressed manifests byte-for-byte intact.
export async function readCheckpointBody(
  key: string,
  response: Pick<
    GetObjectCommandOutput,
    "Body" | "ContentEncoding" | "ContentLength"
  >,
  signal?: AbortSignal,
) {
  const { Body, ContentEncoding, ContentLength } = response;
  if (!Body) return undefined;
  const compressed =
    ContentEncoding?.toLowerCase() === "gzip" && manifestKey.test(key);
  if (compressed && (!ContentLength || ContentLength > maxManifestBytes)) {
    await Body.transformToWebStream().cancel();
    throw new Error("Invalid compressed checkpoint length");
  }
  const bytes = await Body.transformToByteArray();
  signal?.throwIfAborted();
  if (!compressed) return bytes;
  if (bytes.length !== ContentLength)
    throw new Error("Incomplete compressed checkpoint");
  const decoded = await decompress(bytes, {
    maxOutputLength: maxManifestBytes,
  });
  signal?.throwIfAborted();
  return decoded;
}
