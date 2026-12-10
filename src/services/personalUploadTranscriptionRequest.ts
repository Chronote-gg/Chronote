import type { TranscriptionCreateParamsNonStreaming } from "openai/resources/audio";
import { createOpenAIClient } from "./openaiClient";
import { withTranscriptionInput } from "./transcriptionInput";

export const transcribePersonalUploadFile = async (
  filePath: string,
  model: string,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const openAIClient = createOpenAIClient({
    traceName: "personal-media-upload-transcription",
    generationName: "personal-media-upload-transcription",
    tags: ["feature:personal_upload", "feature:transcription"],
  });
  return withTranscriptionInput(filePath, async (input) => {
    const request: TranscriptionCreateParamsNonStreaming<"json"> = {
      file: input,
      model,
      temperature: 0,
      response_format: "json",
    };
    const transcription = await openAIClient.audio.transcriptions.create(
      request,
      signal ? { signal } : undefined,
    );
    signal?.throwIfAborted();
    return transcription.text ?? "";
  });
};
