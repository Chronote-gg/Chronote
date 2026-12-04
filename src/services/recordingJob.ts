import { createHash } from "node:crypto";
import type { RecordingCheckpoint } from "../types/recordingCheckpoint";
export function makeRecordingJob(
  checkpoint: RecordingCheckpoint,
  omittedAudio: number[],
  rendererVersion?: string,
) {
  const selection = createHash("sha256")
    .update(omittedAudio.join(","))
    .digest("hex");
  return {
    id: `${checkpoint.manifest.checksumSha256}-${selection}`,
    omittedAudio,
    ...(rendererVersion && { rendererVersion }),
    state: "pending" as const,
  };
}

export function checkpointRecordingKey(
  checkpoint: RecordingCheckpoint,
  jobId: string,
) {
  return `${checkpoint.artifactFolder}renders/${jobId}.mp3`;
}
