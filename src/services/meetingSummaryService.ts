import { startObservation } from "@langfuse/tracing";
import { isLangfuseTracingEnabled } from "./langfuseClient";
import { compileSavedChatPrompt } from "./savedRecordingPrompt";
import type { MeetingNotesInput } from "../types/meeting-data";
import { config } from "./configService";
import type { SpanContext } from "@opentelemetry/api";
import { formatLongDate } from "../utils/time";
import { getLangfuseChatPrompt } from "./langfusePromptService";
import { generateOpenAIText } from "./openaiTextService";
import { getModelChoice } from "./modelFactory";
import { resolveChatParamsForRole } from "./openaiModelParams";
import type { ModelParamConfig } from "../config/types";
import { listRecentMeetingNamesForPrompt } from "./meetingNameService";
import { MEMORY_SUMMARY_INSTRUCTION, validTopic } from "./meetingMemoryTopics";
import { meetingSummaryFormat } from "./meetingOutputFormat";
import { GUIDED_DEMO_CONTEXT } from "./chronoteDemo";

export type MeetingSummaries = {
  memoryTopic?: string;
  summarySentence?: string;
  summaryLabel?: string;
};

type MeetingSummaryInput = {
  selectTopic?: boolean;
  recentMeetingNames?: string;
  savedPrompt?: MeetingNotesInput["savedSummary"];
  frozenModel?: NonNullable<
    MeetingNotesInput["frozenModels"]
  >["meetingSummary"];
  captureNotice?: string;
  meetingContext?: string;
  signal?: AbortSignal;
  guildId?: string;
  notes: string;
  serverName: string;
  channelName: string;
  tags?: string[];
  now?: Date;
  meetingId?: string;
  previousSummarySentence?: string;
  previousSummaryLabel?: string;
  parentSpanContext?: SpanContext;
  modelParams?: ModelParamConfig;
  modelOverride?: string;
};

function normalizeSummarySentence(value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const normalizedSentence = trimmed;
  if (!normalizedSentence) return undefined;
  const MAX_LENGTH = 320;
  return normalizedSentence.length > MAX_LENGTH
    ? `${normalizedSentence.slice(0, MAX_LENGTH - 3).trimEnd()}...`
    : normalizedSentence;
}

function normalizeSummaryLabel(value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 5) return undefined;
  if (!/^[A-Za-z0-9 ]+$/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function parseMeetingSummaryResponse(
  content: string,
  selectTopic = false,
): MeetingSummaries | undefined {
  if (!content || !content.trim()) return undefined;
  try {
    const parsed = JSON.parse(content) as {
      summarySentence?: string;
      summaryLabel?: string;
      memoryTopic?: unknown;
    };
    const summarySentence = normalizeSummarySentence(parsed.summarySentence);
    const summaryLabel = normalizeSummaryLabel(parsed.summaryLabel);
    if (!summarySentence && !summaryLabel) {
      return undefined;
    }
    return {
      summarySentence,
      summaryLabel,
      ...(selectTopic && validTopic(parsed.memoryTopic)
        ? { memoryTopic: parsed.memoryTopic }
        : {}),
    };
  } catch (error) {
    console.error("Failed to parse meeting summaries:", error);
    return undefined;
  }
}

function guidedDemoSummaryMessages(context: string | undefined) {
  return context === GUIDED_DEMO_CONTEXT
    ? [
        {
          role: "system" as const,
          content:
            "This recording is a guided Chronote demo. Start summaryLabel with the word Demo and follow it with the actual topic, within five words total. In summarySentence, briefly identify the recording as a demo and describe what was discussed. Stay grounded in the notes.",
        },
      ]
    : [];
}

function extraSummaryInstructions(input: MeetingSummaryInput) {
  const messages = guidedDemoSummaryMessages(input.meetingContext);
  if (input.selectTopic)
    messages.push({ role: "system", content: MEMORY_SUMMARY_INSTRUCTION });
  return messages;
}

async function prepareSummaryPrompt(input: MeetingSummaryInput) {
  const now = input.now ?? new Date();
  const tagLine = input.tags?.length ? input.tags.join(", ") : "None";
  const previousSentence = input.previousSummarySentence?.trim();
  const previousLabel = input.previousSummaryLabel?.trim();
  const recentMeetingNames =
    input.recentMeetingNames ??
    input.savedPrompt?.recentMeetingNames ??
    (await listRecentMeetingNamesForPrompt({
      guildId: input.guildId,
      excludeMeetingId: input.meetingId,
      signal: input.signal,
    }));

  const previousSummaryBlock =
    previousSentence || previousLabel
      ? `Previous summary sentence: ${previousSentence || "(none)"}\nPrevious summary label: ${previousLabel || "(none)"}`
      : "Previous summaries: (none)";

  const variables = {
    todayLabel: formatLongDate(now),
    serverName: input.serverName,
    channelName: input.channelName,
    tagLine,
    recentMeetingNames,
    previousSummaryBlock,
    notes: input.notes,
  };
  const { messages, langfusePrompt } = input.savedPrompt
    ? compileSavedChatPrompt(input.savedPrompt.prompt, variables)
    : await getLangfuseChatPrompt({
        name: config.langfuse.meetingSummaryPromptName,
        variables,
      });
  if (input.captureNotice)
    messages.push({ role: "system", content: input.captureNotice });
  messages.push(...extraSummaryInstructions(input));

  return { messages, langfusePrompt };
}
// Answers measured at 57 to 83 tokens. Reasoning counts against the cap and a
// truncated JSON answer cannot be continued, so leave room for it.
const MEETING_SUMMARY_MAX_OUTPUT_TOKENS = 1_000;

export async function generateMeetingSummaries(
  input: MeetingSummaryInput,
): Promise<MeetingSummaries> {
  input.signal?.throwIfAborted();
  const { messages, langfusePrompt } = await prepareSummaryPrompt(input);

  try {
    const overrides = input.modelOverride
      ? {
          meetingSummary: {
            provider: "openai" as const,
            model: input.modelOverride,
          },
        }
      : undefined;
    const modelChoice =
      input.frozenModel ?? getModelChoice("meetingSummary", overrides);
    const chatParams =
      input.frozenModel?.params ??
      resolveChatParamsForRole({
        role: "meetingSummary",
        model: modelChoice.model,
        config: input.modelParams,
      });
    input.signal?.throwIfAborted();
    const content = await generateOpenAIText({
      model: modelChoice.model,
      input: messages,
      modelParams: chatParams,
      format: meetingSummaryFormat(modelChoice.model, input.selectTopic),
      maxOutputTokens: MEETING_SUMMARY_MAX_OUTPUT_TOKENS,
      signal: input.signal,
      tracing: {
        traceName: "meeting-summary",
        generationName: "meeting-summary",
        tags: ["feature:meeting_summary"],
        metadata: {
          serverName: input.serverName,
          channelName: input.channelName,
        },
        langfusePrompt,
        parentSpanContext: input.parentSpanContext,
      },
    });
    input.signal?.throwIfAborted();
    const summaries =
      parseMeetingSummaryResponse(content, input.selectTopic) ?? {};
    try {
      if (
        isLangfuseTracingEnabled() &&
        (summaries.summarySentence || summaries.summaryLabel)
      )
        startObservation(
          "meeting-summary-final-artifact",
          {
            input: messages,
            output: {
              summarySentence: summaries.summarySentence,
              summaryLabel: summaries.summaryLabel,
            },
          },
          { asType: "span", parentSpanContext: input.parentSpanContext },
        ).end();
    } catch {
      console.warn("Final summary telemetry unavailable");
    }
    return summaries;
  } catch (error) {
    input.signal?.throwIfAborted();
    console.error("Failed to generate meeting summaries:", error);
    return {};
  }
}
