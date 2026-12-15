import {
  applyCorrection,
  suggestCorrection,
} from "../trpc/routers/meetingCorrections";
import { createMeetingMentionReplacer } from "../services/meetingMentionService";
import type { RuntimeApiOperation } from "../services/runtimeApiOperationService";
import type {
  ActionRequests,
  CorrectionPreview,
  CorrectionReceipt,
} from "../types/desktopActions";
import type { DesktopActor } from "./desktopAccess";

export async function desktopCorrections(
  actor: DesktopActor,
  input: ActionRequests["corrections"],
  operation: RuntimeApiOperation,
): Promise<CorrectionPreview | CorrectionReceipt> {
  const ctx = {
    source: "desktop" as const,
    user: { id: actor.userId, username: actor.username },
    operation,
  };
  const key = { serverId: input.serverId, meetingId: input.id };
  if (input.kind === "apply") {
    const result = await applyCorrection(ctx, {
      ...key,
      token: input.proposalId,
    });
    const { desiredRevision, status } = result.delivery;
    return { saved: true, delivery: { desiredRevision, status } };
  }
  const { token, diff, changed, history, newNotes, expiresAtMs } =
    await suggestCorrection(ctx, {
      ...key,
      notesVersion: input.notesVersion,
      suggestion: input.suggestion,
    });
  if (!changed) return { changed: false };
  const mentions = await createMeetingMentionReplacer(history);
  return {
    changed: true,
    proposalId: token,
    expiresAtMs,
    proposed: mentions.toMarkdown(newNotes),
    diff: mentions.toText(diff),
  };
}
