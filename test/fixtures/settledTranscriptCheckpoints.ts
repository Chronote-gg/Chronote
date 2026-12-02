import { readCheckpointTranscription } from "../../src/services/checkpointTranscriptionReader";
import { completedTranscriptionSchema } from "../../src/types/recordingContent";
import type {
  CheckpointArtifact,
  CheckpointArtifactInput,
} from "../../src/types/recordingCheckpoint";

export async function readTestTranscript(artifacts: CheckpointArtifactInput[]) {
  const refs: CheckpointArtifact[] = [];
  const objects = new Map<string, Uint8Array>();
  for (const artifact of artifacts) {
    if (
      artifact.kind !== "transcription_delta" &&
      artifact.kind !== "transcription"
    )
      continue;
    const key = String(artifact.sequence);
    objects.set(key, artifact.bytes);
    refs.push({
      ...artifact,
      object: {
        key,
        byteLength: artifact.bytes.byteLength,
        checksumSha256: artifact.checksumSha256,
      },
    });
  }
  const first = refs[0];
  if (!first) throw new Error("Missing transcript checkpoint");
  const { capture } = completedTranscriptionSchema.parse(
    JSON.parse(Buffer.from(objects.get(first.object.key)!).toString("utf8")),
  );
  const result = await readCheckpointTranscription(
    refs,
    capture,
    async ({ key }) => objects.get(key),
  );
  if (!result) throw new Error("Missing verified transcript checkpoint");
  return result;
}
