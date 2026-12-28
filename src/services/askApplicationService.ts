import { createAskRunService, runIdentity } from "./askRunService";
import { answerQuestionService } from "./askService";
import type { AskAgentProvenance } from "./askAgentTools";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import {
  type AskRunInput,
  type AskRunScope,
  type AskRunSnapshot,
} from "../types/askRun";
import {
  canReadSavedAskSources,
  persistCompletedAskRun,
} from "./askConversationService";
import { config } from "./configService";

type PrivateState = { history: AgentMessage[]; provenance: AskAgentProvenance };
let runs: ReturnType<typeof createAskRunService> | undefined;
function service() {
  return (runs ??= createAskRunService({
    onCompleted: project,
    async execute(input) {
      const prior = input.privateState as PrivateState | undefined;
      const answer = await answerQuestionService({
        guildId: input.guildId,
        channelId: "",
        viewerUserId: input.userId,
        conversationId: input.conversationId,
        timezone: input.timezone,
        question: input.question,
        contextMeetingIds: input.contextMeetingIds,
        agentHistory: prior?.history,
        provenance: prior?.provenance,
        signal: input.signal,
        onTextDelta: input.onTextDelta,
        onStreamSources: input.onStreamSources,
        onToolActivity: input.onToolActivity,
      });
      return {
        result: {
          answer: answer.answer,
          citations: answer.citations,
          sourceMeetingIds: answer.sourceMeetingIds,
          sourceMeetings: answer.sourceMeetings,
        },
        privateState: {
          history: answer.history,
          provenance: answer.provenance,
        },
      };
    },
  }));
}
export type AskApplicationSnapshot = Omit<
  AskRunSnapshot,
  "result" | "streamSources"
> & {
  result?: Awaited<ReturnType<typeof persistCompletedAskRun>>;
};
async function project(
  scope: AskRunScope,
  run: AskRunSnapshot,
): Promise<AskApplicationSnapshot> {
  const { streamSources, ...visible } = run;
  if (run.status !== "completed" || !run.result) {
    const allowText =
      run.text &&
      streamSources &&
      (await canReadSavedAskSources(
        scope.guildId,
        [{ sourceMeetings: streamSources }],
        scope.userId,
      ));
    return { ...visible, text: allowText ? run.text : "", result: undefined };
  }
  const sourceMeetingIds = Array.isArray(run.result.sourceMeetingIds)
    ? run.result.sourceMeetingIds.filter(
        (id): id is string => typeof id === "string",
      )
    : [];
  const sourceMessages = [
    {
      sourceMeetingIds,
      sourceMeetings: run.result.sourceMeetings,
      citations: run.result.citations,
    },
  ];
  const canRead = () =>
    canReadSavedAskSources(scope.guildId, sourceMessages, scope.userId);
  const denied = {
    ...visible,
    text: "",
    status: "failed" as const,
    result: undefined,
  };
  if (!(await canRead())) return denied;
  const result = await persistCompletedAskRun({
    ...scope,
    requestId: run.requestId,
    question: run.question,
    createdAt: run.createdAt,
    completedAt: run.updatedAt,
    result: {
      answer: run.result.answer,
      citations: run.result.citations,
      sourceMeetings: run.result.sourceMeetings,
      sourceMeetingIds,
    },
  });
  return (await canRead()) ? { ...visible, result } : denied;
}
export async function startAskApplicationRun(input: AskRunInput) {
  if (!config.ask.agentEnabled && !config.mock.enabled)
    throw new Error("The Ask agent is not enabled yet.");
  return project(input, await service().start(input));
}
export async function getAskApplicationRun(
  input: AskRunScope & { runId: string },
) {
  return project(input, await service().get(input));
}
export async function stopAskApplicationRun(
  input: AskRunScope & { runId: string },
) {
  return project(input, await service().stop(input));
}

export async function getAskApplicationRunByRequest(
  input: AskRunScope & { requestId: string },
) {
  try {
    return await getAskApplicationRun({ ...input, runId: runIdentity(input) });
  } catch (error) {
    if (error instanceof Error && error.message === "Ask run not found")
      return null;
    throw error;
  }
}
