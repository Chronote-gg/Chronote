/** @jest-environment node */
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
import {
  digest,
  fixture,
  input,
  ownership,
  segment,
} from "../fixtures/recordingCheckpoint";
import { config } from "../../src/services/configService";
test("metadata-only manifest loading never follows context or audio references", async () => {
  const f = fixture();
  const context = Buffer.from("private context must not be read");
  const first = await f.service.flush({
    ...input,
    artifacts: [
      ...input.artifacts,
      {
        kind: "context",
        sourceId: "context",
        sequence: 1,
        coverage: { kind: "unknown" },
        contentType: "application/json",
        bytes: context,
        checksumSha256: digest(context),
      },
    ],
  });
  if (first.kind !== "committed") throw new Error("Fixture checkpoint failed");
  f.read.mockClear();
  const manifest = await f.service.readMetadata(first.checkpoint);
  expect(manifest.artifacts).toHaveLength(2);
  expect(f.read.mock.calls).toEqual([
    [first.checkpoint.manifest.key, undefined],
  ]);
});

test("a failed recovery cannot enable compression by losing its pointer on retry", async () => {
  const saved = await fixture().service.flush(input);
  if (saved.kind !== "committed") throw new Error("stored checkpoint");
  const f = fixture();
  const producer = f.service.createProducerSession();
  const flag = jest.replaceProperty(
    config.storage,
    "compressCheckpointManifests",
    true,
  );
  try {
    // The recovered pointer is known, but its object is missing from this store.
    const start = { ...input, ownership, signal: new AbortController().signal };
    await expect(
      producer.flush({ ...start, previous: saved.checkpoint }),
    ).resolves.toMatchObject({ kind: "preservation_failed" });
    const retry = await producer.flush(start);
    if (retry.kind !== "committed") throw new Error("retry checkpoint");
    const put = f.upload.mock.calls.find(
      ([key]) => key === retry.checkpoint.manifest.key,
    );
    expect(put?.at(3)).toMatchObject({ compressCheckpointManifest: false });
  } finally {
    flag.restore();
  }
});

test("a new producer pins the compression choice and resumed captures stay plain", async () => {
  const flag = jest.replaceProperty(
    config.storage,
    "compressCheckpointManifests",
    true,
  );
  try {
    const f = fixture();
    const producer = f.service.createProducerSession();
    const start = { ...input, ownership, signal: new AbortController().signal };
    const first = await producer.flush(start);
    if (first.kind !== "committed") throw new Error("initial checkpoint");
    const manifestUpload = (key: string, compressed: boolean) => {
      const upload = f.upload.mock.calls.find(([name]) => name === key);
      expect(upload?.at(3)).toMatchObject({
        immutable: true,
        compressCheckpointManifest: compressed,
      });
    };
    manifestUpload(first.checkpoint.manifest.key, true);
    expect(f.upload).not.toHaveBeenCalledWith(
      expect.stringContaining("/audio/"),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ compressCheckpointManifest: true }),
    );
    flag.replaceValue(false);
    const second = await producer.flush({
      ...start,
      previous: first.checkpoint,
      artifacts: [{ ...segment, sequence: 1 }],
    });
    if (second.kind !== "committed") throw new Error("second checkpoint");
    manifestUpload(second.checkpoint.manifest.key, true);
    flag.replaceValue(true);
    const recovery = f.service.createProducerSession();
    // A failed first attempt can precede discovery of a stored checkpoint.
    await expect(
      recovery.flush({ ...start, signal: AbortSignal.abort() }),
    ).resolves.toMatchObject({ kind: "preservation_failed" });
    const resumed = await recovery.flush({
      ...start,
      previous: second.checkpoint,
      artifacts: [{ ...segment, sequence: 2 }],
    });
    if (resumed.kind !== "committed") throw new Error("resumed checkpoint");
    manifestUpload(resumed.checkpoint.manifest.key, false);
  } finally {
    flag.restore();
  }
});
