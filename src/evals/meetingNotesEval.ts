import { z } from "zod";
import { config } from "../services/configService";
import { getLangfuseChatPrompt } from "../services/langfusePromptService";
import {
  getLangfuseClient,
  isLangfuseEnabled,
} from "../services/langfuseClient";
import { getModelChoice } from "../services/modelFactory";
import { isRetiredModel } from "../config/modelChoices";
import {
  generateOpenAINotes,
  MEETING_TEXT_MAX_REQUESTS,
} from "../services/openaiTextService";
import { resolveChatParamsForRole } from "../services/openaiModelParams";
import { getEvalDataset } from "./evalDataset";
import { expectedOutputSchema } from "./expectedOutput";
import { gradeMentions } from "./roleMentionGraders";

/**
 * Notes eval cases carry rendered prompt variables rather than a MeetingData
 * object, so a case can be curated by hand or harvested from a downvoted
 * meeting without reconstructing Discord state.
 */
const EvalInputSchema = z.object({
  transcript: z.string(),
  participantRoster: z.string(),
  roles: z.string(),
  serverName: z.string().default("Server X"),
  serverDescription: z.string().default(""),
  voiceChannelName: z.string().default("Channel Y"),
  attendees: z.string().default(""),
  events: z.string().default(""),
  channelNames: z.string().default(""),
  formattedContext: z.string().default(""),
  botDisplayName: z.string().default("Chronote"),
  chatContextInstruction: z
    .string()
    .default(
      "No additional participant chat was captured; rely on transcript and provided context.",
    ),
  chatContextBlock: z.string().default(""),
  allowedUserIds: z.array(z.string()).default([]),
  allowedRoleIds: z.array(z.string()).default([]),
  guildId: z.string().optional(),
});

const ExpectedOutputSchema = expectedOutputSchema({
  expectedUserIds: z.array(z.string()).optional(),
  expectedRoleIds: z.array(z.string()).optional(),
});

type EvalInput = z.infer<typeof EvalInputSchema>;

const generateNotesForEval = async (
  input: EvalInput,
  model: string,
): Promise<string> => {
  const { messages, langfusePrompt } = await getLangfuseChatPrompt({
    name: config.langfuse.notesPromptName,
    variables: {
      formattedContext: input.formattedContext,
      botDisplayName: input.botDisplayName,
      chatContextInstruction: input.chatContextInstruction,
      chatContextBlock: input.chatContextBlock,
      participantRoster: input.participantRoster,
      serverName: input.serverName,
      serverDescription: input.serverDescription,
      voiceChannelName: input.voiceChannelName,
      attendees: input.attendees,
      roles: input.roles,
      events: input.events,
      channelNames: input.channelNames,
      longStoryTargetChars: config.notes.longStoryTargetChars,
      transcript: input.transcript,
    },
  });

  const modelParams = resolveChatParamsForRole({ role: "notes", model });
  return generateOpenAINotes({
    model,
    input: messages,
    modelParams,
    continuation: { maxRequests: MEETING_TEXT_MAX_REQUESTS },
    tracing: {
      traceName: "meeting-notes-eval",
      generationName: "meeting-notes-eval",
      tags: ["feature:notes", "eval"],
      langfusePrompt,
    },
  });
};

async function run() {
  if (!isLangfuseEnabled()) {
    throw new Error("Langfuse keys are required to run evals.");
  }

  const model =
    process.env.LANGFUSE_EVAL_MODEL?.trim() || getModelChoice("notes").model;
  if (isRetiredModel("notes", model)) {
    throw new Error(`Cannot evaluate retired notes model: ${model}`);
  }
  const datasetName = process.env.LANGFUSE_EVAL_DATASET || "meeting-notes";
  const experimentName =
    process.env.LANGFUSE_EVAL_EXPERIMENT ||
    `meeting-notes-${new Date().toISOString().replace(/[:.]/g, "-")}`;

  const langfuse = getLangfuseClient();
  if (!langfuse) {
    throw new Error("Langfuse client is unavailable.");
  }

  const dataset = await getEvalDataset(langfuse, datasetName);

  const result = await dataset.runExperiment({
    name: experimentName,
    task: async (item) =>
      generateNotesForEval(EvalInputSchema.parse(item.input), model),
    evaluators: [
      async ({ input, output, expectedOutput }) => {
        const parsedInput = EvalInputSchema.parse(input);
        const expected = ExpectedOutputSchema.parse(expectedOutput);
        const notes = typeof output === "string" ? output : "";
        return [
          { name: "notes_present", value: notes.trim() ? 1 : 0 },
          ...gradeMentions({
            notes,
            allowedUserIds: parsedInput.allowedUserIds,
            allowedRoleIds: parsedInput.allowedRoleIds,
            guildId: parsedInput.guildId,
            expectedUserIds: expected?.expectedUserIds,
            expectedRoleIds: expected?.expectedRoleIds,
          }),
        ];
      },
    ],
  });

  // Aggregate scores say a run regressed but not why. --items prints each
  // case's generated notes and grades, which is what you need to tell a real
  // failure from a bad case.
  const includeItemResults = process.argv.includes("--items");
  console.log(await result.format({ includeItemResults }));
  await langfuse.shutdown();
}

run().catch((error) => {
  console.error("Eval run failed:", error);
  process.exit(1);
});
