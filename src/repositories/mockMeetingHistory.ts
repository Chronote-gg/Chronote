import type { AuthedProfile } from "../trpc/context";
import type { ChatEntry } from "../types/chat";
import type { MeetingHistory, FeedbackRecord } from "../types/db";

export const mockVoiceChannels = {
  general: "100000000000000811",
  secondary: "100000000000000812",
  tabletop: "100000000000000813",
  otherGeneral: "100000000000000814",
  otherRoom: "100000000000000815",
};

export function buildMockMeetingHistory(
  mockUser: AuthedProfile,
  baseNowMs: number,
  baseNowIso: string,
) {
  const objectsByKey = new Map<string, string | Buffer>();
  const feedbackByTarget = new Map<string, FeedbackRecord[]>();
  const meetingHistoryByGuild = new Map<string, MeetingHistory[]>();
  const buildMeeting = (params: {
    guildId: string;
    channelId: string;
    minutesAgo: number;
    notes: string;
    tags?: string[];
    textChannelId: string;
    meetingIdSuffix: string;
    archived?: boolean;
  }): MeetingHistory => {
    const timestamp = new Date(
      baseNowMs - params.minutesAgo * 60 * 1000,
    ).toISOString();
    const channelId_timestamp = `${params.channelId}#${timestamp}`;
    const transcriptKey = `mock/transcripts/${params.guildId}/${params.channelId}-${params.meetingIdSuffix}.json`;

    const chatJsonKey =
      params.meetingIdSuffix === "ddm-1"
        ? `mock/chats/${params.guildId}/${params.channelId}-${params.meetingIdSuffix}.json`
        : undefined;
    if (chatJsonKey) {
      const meetingTimestampMs = Date.parse(timestamp);
      const chatAuthor = {
        id: mockUser.id,
        username: "mockuser",
        displayName: "MockUser",
        serverNickname: "MockUser",
        tag: "MockUser#0001",
      };
      const chatEntries: ChatEntry[] = [
        {
          type: "message",
          source: "chat",
          user: chatAuthor,
          channelId: params.textChannelId,
          timestamp: new Date(meetingTimestampMs + 15_000).toISOString(),
          messageId: "mock-chat-1",
          attachments: [
            {
              id: "mock-attachment-1",
              name: "diagram.png",
              size: 34_818,
              url: "https://cdn.discordapp.com/attachments/mock/diagram.png",
              contentType: "image/png",
              width: 1024,
              height: 768,
            },
            {
              id: "mock-attachment-2",
              name: "notes.pdf",
              size: 158_240,
              url: "https://cdn.discordapp.com/attachments/mock/notes.pdf",
              contentType: "application/pdf",
            },
          ],
        },
        {
          type: "message",
          source: "chat",
          user: chatAuthor,
          channelId: params.textChannelId,
          timestamp: new Date(meetingTimestampMs + 30_000).toISOString(),
          messageId: "mock-chat-2",
          content: "Uploaded the updated map + notes.",
        },
      ];
      objectsByKey.set(chatJsonKey, JSON.stringify(chatEntries, null, 2));
    }
    const transcriptSpeakers = ["GM", "Rin", "Ada", "Chronote"];
    const transcriptLines = [
      { speaker: "GM", text: "The party returns to the vault entrance." },
      { speaker: "Rin", text: "We should secure allies before midnight." },
      { speaker: "Ada", text: "I want a favor in return." },
      ...Array.from({ length: 36 }, (_, index) => ({
        speaker: transcriptSpeakers[index % transcriptSpeakers.length],
        text: `Extended transcript detail ${index + 1} for timeline overflow.`,
      })),
    ];
    const transcriptLineIntervalMs = 60 * 1000;
    const segments = transcriptLines.map((line, index) => ({
      userId: `mock-${line.speaker.toLowerCase()}`,
      username: line.speaker.toLowerCase(),
      displayName: line.speaker,
      serverNickname: line.speaker,
      tag: line.speaker,
      startedAt: new Date(
        Date.parse(timestamp) + index * transcriptLineIntervalMs,
      ).toISOString(),
      text: line.text,
    }));
    objectsByKey.set(
      transcriptKey,
      JSON.stringify(
        {
          generatedAt: baseNowIso,
          segments,
          text: transcriptLines
            .map((line) => `${line.speaker}: ${line.text}`)
            .join("\n"),
        },
        null,
        2,
      ),
    );
    return {
      guildId: params.guildId,
      channelId_timestamp,
      meetingId: `meeting-${params.meetingIdSuffix}`,
      channelId: params.channelId,
      timestamp,
      tags: params.tags ?? [],
      notes: params.notes,
      chatS3Key: chatJsonKey,
      participants: [
        {
          id: mockUser.id,
          username: "mockuser",
          displayName: "MockUser",
          serverNickname: "MockUser",
          tag: "MockUser#0001",
        },
        {
          id: "999999999999999999",
          username: "chronote",
          displayName: "Chronote",
          serverNickname: "Chronote",
          tag: "Chronote#0000",
        },
      ],
      attendees: ["MockUser", "Chronote"],
      duration: 52 * 60,
      transcribeMeeting: true,
      generateNotes: true,
      notesChannelId: params.textChannelId,
      notesMessageIds: ["1451653357407174727"],
      transcriptS3Key: transcriptKey,
      archivedAt: params.archived ? baseNowIso : undefined,
      archivedByUserId: params.archived ? mockUser.id : undefined,
    };
  };
  const LONG_NOTES_LINE_COUNT = 40;
  const LONG_NOTES_BLOCK = Array.from(
    { length: LONG_NOTES_LINE_COUNT },
    (_, index) =>
      `Detail ${index + 1}: Follow-up notes from the meeting timeline.`,
  ).join("\n");
  meetingHistoryByGuild.set("1249723747896918109", [
    buildMeeting({
      guildId: "1249723747896918109",
      channelId: mockVoiceChannels.tabletop,
      minutesAgo: 60 * 24,
      meetingIdSuffix: "ddm-1",
      textChannelId: "text-1",
      tags: ["campaign", "heist", "npc"],
      notes: [
        "Meeting Summary (Banana / Indigo)",
        "Decision: revisit the vault after securing allies.",
        "Action: Rin posts the map + loot sheet in #campaign-info.",
        "Next time: Sunday 7pm (voice).",
        "Highlights + attendance included.",
        "",
        "Extended notes:",
        LONG_NOTES_BLOCK,
      ].join("\n"),
    }),
    buildMeeting({
      guildId: "1249723747896918109",
      channelId: mockVoiceChannels.secondary,
      minutesAgo: 60 * 48,
      meetingIdSuffix: "ddm-2",
      textChannelId: "text-3",
      tags: ["raid", "loot"],
      notes:
        "Chapter 01 - The Lemonade Stand at Dusk\nHighlights: The crew split gems evenly and banked the relic.\nAction items: verify ward timing, confirm sewer layout.",
    }),
    buildMeeting({
      guildId: "1249723747896918109",
      channelId: mockVoiceChannels.general,
      minutesAgo: 60 * 72,
      meetingIdSuffix: "ddm-3",
      textChannelId: "text-2",
      tags: ["community", "staff"],
      archived: true,
      notes:
        "Chapter 01 - Crossed Wires\nSummary: Staff aligned on moderation changes, event schedule, and follow-ups.",
    }),
  ]);
  meetingHistoryByGuild.set("111111111111111111", [
    buildMeeting({
      guildId: "111111111111111111",
      channelId: mockVoiceChannels.otherGeneral,
      minutesAgo: 60 * 36,
      meetingIdSuffix: "crew-1",
      textChannelId: "text-a",
      tags: ["community", "events"],
      notes:
        "Chapter 01 - Counting In\nSummary: Event planning sync with action items and next steps.",
    }),
  ]);

  const feedbackTimestamp = baseNowIso;
  const firstMeeting = meetingHistoryByGuild.get("1249723747896918109")?.[0];
  if (firstMeeting) {
    const pk = `TARGET#meeting_summary#${firstMeeting.channelId_timestamp}`;
    feedbackByTarget.set(pk, [
      {
        pk,
        sk: `USER#${mockUser.id}`,
        type: "feedback",
        targetType: "meeting_summary",
        targetId: firstMeeting.channelId_timestamp,
        guildId: firstMeeting.guildId,
        channelId: firstMeeting.channelId,
        meetingId: firstMeeting.meetingId,
        notesVersion: firstMeeting.notesVersion,
        summarySentence: firstMeeting.summarySentence,
        summaryLabel: firstMeeting.summaryLabel,
        rating: "up",
        comment: "Clear summary and next steps.",
        source: "web",
        createdAt: feedbackTimestamp,
        updatedAt: feedbackTimestamp,
        userId: mockUser.id,
        userTag: `${mockUser.username}#${mockUser.discriminator}`,
        displayName: mockUser.username,
      },
    ]);
  }

  return { objectsByKey, meetingHistoryByGuild, feedbackByTarget };
}
