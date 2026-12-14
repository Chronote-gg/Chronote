import type { AuthedProfile } from "../context";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { guildMemberProcedure, manageGuildProcedure, router } from "../trpc";
import { getAskConversationRepository } from "../../repositories/askConversationRepository";
import { submitAskFeedback } from "../../services/askFeedbackService";
import { submitMeetingSummaryFeedback } from "../../services/summaryFeedbackService";

const feedbackInput = z.object({
  serverId: z.string(),
  rating: z.enum(["up", "down"]),
  comment: z.string().max(1000).optional(),
});

function feedbackActor(user: AuthedProfile) {
  const { id, username, discriminator } = user;
  return {
    userId: id,
    userTag:
      discriminator && discriminator !== "0"
        ? username + "#" + discriminator
        : username,
    displayName: user.global_name ?? username,
    source: "web" as const,
  };
}

// Meeting summaries are posted to shared channels, so feedback is admin-only.
const submitSummary = manageGuildProcedure
  .input(feedbackInput.extend({ meetingId: z.string() }))
  .mutation(async ({ ctx, input }) => {
    const feedback = await submitMeetingSummaryFeedback({
      guildId: input.serverId,
      channelIdTimestamp: input.meetingId,
      ...feedbackActor(ctx.user),
      rating: input.rating,
      comment: input.comment,
    });
    if (!feedback.ok) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Meeting access required.",
      });
    }

    return { ok: true };
  });

// Ask feedback is scoped to the requesting member, so member access is enough.
const submitAsk = guildMemberProcedure
  .input(
    feedbackInput.extend({ conversationId: z.string(), messageId: z.string() }),
  )
  .mutation(async ({ ctx, input }) => {
    const userId = ctx.user.id;
    const repo = getAskConversationRepository();
    const conversation = await repo.getConversation(
      userId,
      input.serverId,
      input.conversationId,
    );
    if (!conversation) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Ask conversation not found.",
      });
    }

    const messages = await repo.listMessages(
      userId,
      input.serverId,
      input.conversationId,
    );
    const targetMessage = messages.find(
      (message) => message.id === input.messageId,
    );
    if (!targetMessage || targetMessage.role !== "chronote") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Ask response not found.",
      });
    }

    await submitAskFeedback({
      guildId: input.serverId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      ...feedbackActor(ctx.user),
      rating: input.rating,
      comment: input.comment,
    });

    return { ok: true };
  });

export const feedbackRouter = router({
  submitSummary,
  submitAsk,
});
