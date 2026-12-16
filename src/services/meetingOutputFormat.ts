import { MODEL_SELECTION_OPTIONS } from "../config/modelChoices";
import type { OpenAITextFormat } from "./openaiTextService";

// A frozen recording may use a dated snapshot or a deployment-only model.
export function supportsMeetingSchema(
  role: "notes" | "meetingSummary",
  model: string,
) {
  const family = model.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, "");
  return (
    family !== "gpt-5.2-pro" && MODEL_SELECTION_OPTIONS[role].includes(family)
  );
}

export function meetingSummaryFormat(
  model: string,
  selectTopic?: boolean,
): OpenAITextFormat {
  if (!selectTopic || !supportsMeetingSchema("meetingSummary", model))
    return { kind: "json_object" };

  // The schema requires every key. Null preserves the option to decline
  // a topic or omit a summary field when there is insufficient evidence.
  return {
    kind: "json_schema",
    name: "meeting_summary_with_topic",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["summarySentence", "summaryLabel", "memoryTopic"],
      properties: {
        summarySentence: { type: ["string", "null"] },
        summaryLabel: { type: ["string", "null"] },
        memoryTopic: { type: ["string", "null"] },
      },
    },
  };
}
