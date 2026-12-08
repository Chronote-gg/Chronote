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
const requestTimeoutMs = 1_500;
const publishJobs = new WeakMap<MeetingData, Promise<void>>();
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
  sentence: string | undefined,
) {
  if (!active(meeting, messageId)) return;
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
  if (!first || meeting.liveDescriptionEdit) return;
  const embed = new EmbedBuilder(first as APIEmbed);
  const originalFields = embed.data.fields ?? [];
  const fields = originalFields.filter(({ name }) => name !== fieldName);
  if (sentence) {
    fields.push({
      name: fieldName,
      value: escapeMarkdown(sentence).replaceAll("@", "@\u200b"),
    });
  } else if (fields.length === originalFields.length) {
    return;
  }
  embed.setFields(fields);
  const payload = {
    embeds: [embed.toJSON(), ...extras],
    allowed_mentions: { parse: [] },
  };

  // Retire the delivery destination before PATCH. A late PATCH may still
  // reach the recording card, whose ID stays valid for its active controls.
  const editRetired = async () => {
    const alreadyRetired = meeting.retiredStartMessageId === messageId;
    if (
      !alreadyRetired &&
      !(await writeStartMessageId(
        meeting,
        "",
        MEETING_STATUS.IN_PROGRESS,
        AbortSignal.timeout(requestTimeoutMs),
      ))
    )
      return;
    meeting.retiredStartMessageId = messageId;
    if (active(meeting, messageId)) {
      await transport
        .updateMessage({
          ...target,
          payload,
          signal: AbortSignal.timeout(requestTimeoutMs),
        })
        .catch((error: unknown) => {
          if (!(
            error instanceof DiscordMessageHttpError &&
            error.status >= 400 &&
            error.status < 500
          ))
            throw error;
        });
    }
    // A later successful preview cannot resolve an earlier ambiguous PATCH.
    if (
      !alreadyRetired &&
      (await writeStartMessageId(
        meeting,
        messageId,
        MEETING_STATUS.IN_PROGRESS,
        AbortSignal.timeout(requestTimeoutMs),
      ))
    ) {
      meeting.retiredStartMessageId = undefined;
    }
  };
  const reserved = editRetired();
  meeting.liveDescriptionEdit = reserved.catch(() => undefined);
  try {
    await reserved;
  } finally {
    meeting.liveDescriptionEdit = undefined;
  }
}

export function publishLiveMeetingDescription(
  meeting: MeetingData,
  sentence: string | undefined,
): void {
  const messageId = meeting.startMessageId;
  if (!messageId) return;
  const previous = publishJobs.get(meeting) ?? Promise.resolve();
  const job = previous
    .then(() => editPreview(meeting, messageId, sentence))
    .catch(() => {
      console.warn("Live description recording card update failed", {
        meetingId: meeting.meetingId,
      });
    });
  publishJobs.set(meeting, job);
  void job.then(() => {
    if (publishJobs.get(meeting) === job) publishJobs.delete(meeting);
  });
}
