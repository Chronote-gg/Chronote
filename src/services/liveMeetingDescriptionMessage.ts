import { EmbedBuilder, escapeMarkdown, type APIEmbed } from "discord.js";
import type { MeetingData } from "../types/meeting-data";
import { MEETING_STATUS } from "../types/meetingLifecycle";
import { config } from "./configService";
import {
  createDiscordMessageTransport,
  discordEditorMessageSchema,
  DiscordMessageHttpError,
} from "./discordMessageEditor";
import { resolveServerMeetingArtifactAccess } from "./meetingArtifactAccessService";
import { writeStartMessageId } from "./meetingStartMessage";

const fieldName = "Meeting so far";
const pending = new WeakMap<MeetingData, Promise<void>>();
const requestTimeoutMs = 1_500;
const active = (meeting: MeetingData, messageId: string) =>
  !meeting.finishing &&
  !meeting.finished &&
  !meeting.cancelled &&
  !meeting.ownershipSignal?.aborted &&
  meeting.startMessageId === messageId;

function hasEndButton(components: Record<string, unknown>[]): boolean {
  return components.some(
    (row) =>
      Array.isArray(row.components) &&
      row.components.some(
        (button: { custom_id?: string } | null) =>
          button?.custom_id === "end_meeting",
      ),
  );
}

async function editPreview(
  meeting: MeetingData,
  messageId: string,
  sentence: string,
) {
  const access = await resolveServerMeetingArtifactAccess(meeting.guildId);
  if (!access.transcriptAccessEnabled || !active(meeting, messageId)) return;
  const transport = createDiscordMessageTransport({
    token: config.discord.botToken,
  });
  const target = { channelId: meeting.textChannel.id, messageId };
  const received = discordEditorMessageSchema.safeParse(
    await transport.getMessage({
      ...target,
      signal: AbortSignal.timeout(requestTimeoutMs),
    }),
  );
  if (
    !received.success ||
    !hasEndButton(received.data.components) ||
    !active(meeting, messageId)
  )
    return;
  const [first, ...extras] = received.data.embeds;
  if (!first || pending.has(meeting)) return;
  const embed = new EmbedBuilder(first as APIEmbed);
  const fields = (embed.data.fields ?? []).filter(
    ({ name }) => name !== fieldName,
  );
  embed.setFields(...fields, {
    name: fieldName,
    value: escapeMarkdown(sentence).replaceAll("@", "@\u200b"),
  });
  const payload = {
    embeds: [embed.toJSON(), ...extras],
    allowed_mentions: { parse: [] },
  };

  // Retire the destination durably before PATCH. A crash or ambiguous response
  // leaves final delivery free to post elsewhere while a late PATCH can only
  // touch the recording card. Reattach it after a definite response.
  const reserved = writeStartMessageId(
    meeting,
    "",
    MEETING_STATUS.IN_PROGRESS,
    AbortSignal.timeout(requestTimeoutMs),
  ).then(async (fenced) => {
    if (!fenced) return;
    try {
      if (active(meeting, messageId)) {
        await transport.updateMessage({
          ...target,
          payload,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
      }
    } catch (error) {
      if (!(
        error instanceof DiscordMessageHttpError &&
        error.status >= 400 &&
        error.status < 500
      )) {
        if (meeting.startMessageId === messageId)
          meeting.startMessageId = undefined;
        throw error;
      }
    }
    await writeStartMessageId(
      meeting,
      messageId,
      MEETING_STATUS.IN_PROGRESS,
      AbortSignal.timeout(requestTimeoutMs),
    );
  });
  pending.set(meeting, reserved);
  try {
    await reserved;
  } finally {
    pending.delete(meeting);
  }
}

export function publishLiveMeetingDescription(
  meeting: MeetingData,
  sentence: string,
): void {
  const messageId = meeting.startMessageId;
  if (!messageId) return;
  void editPreview(meeting, messageId, sentence).catch(() => {
    console.warn("Live description recording card update failed", {
      meetingId: meeting.meetingId,
    });
  });
}

export async function waitForLiveDescriptionEdit(
  meeting: MeetingData,
): Promise<void> {
  await pending.get(meeting)?.catch(() => undefined);
}
