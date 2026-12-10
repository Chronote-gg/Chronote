// Stored, frozen or environment choices of a retired model run on the role's
// current default instead of failing.
export const RETIRED_CHAT_MODELS = [
  "gpt-4o-mini",
  "gpt-5",
  "gpt-5-2025-08-07",
  "gpt-5-mini",
  "gpt-5-mini-2025-08-07",
  "gpt-5-nano",
  "gpt-5-nano-2025-08-07",
];
// Unprompted these hallucinate on non-speech (ADR-20261116).
export const RETIRED_TRANSCRIPTION_MODELS = [
  "gpt-4o-transcribe",
  "gpt-4o-mini-transcribe",
];
