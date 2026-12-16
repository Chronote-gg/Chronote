import { beforeEach, describe, expect, test, jest } from "@jest/globals";
import type { DictionaryEntry, MeetingHistory } from "../../src/types/db";
import type { MeetingRuntimeConfig } from "../../src/config/types";
import type { MeetingData } from "../../src/types/meeting-data";
import { CONFIG_KEYS } from "../../src/config/keys";
import {
  FAST_SILENCE_THRESHOLD,
  MAX_SNIPPET_LENGTH,
  MINIMUM_TRANSCRIPTION_LENGTH,
  NOISE_GATE_APPLY_TO_FAST,
  NOISE_GATE_APPLY_TO_SLOW,
  NOISE_GATE_ENABLED,
  NOISE_GATE_MIN_ACTIVE_WINDOWS,
  NOISE_GATE_MIN_PEAK_ABOVE_NOISE_DB,
  NOISE_GATE_PEAK_DBFS,
  NOISE_GATE_WINDOW_MS,
  SILENCE_THRESHOLD,
  TRANSCRIPTION_HARD_SILENCE_DBFS,
  TRANSCRIPTION_RATE_MAX_SECONDS,
  TRANSCRIPTION_RATE_MAX_SYLLABLES_PER_SECOND,
  TRANSCRIPTION_RATE_MIN_SYLLABLES,
  TRANSCRIPTION_RATE_MIN_WORDS,
} from "../../src/constants";
import {
  buildMeetingContext,
  collectMeetingContext,
  formatContextForPrompt,
} from "../../src/services/contextService";
import { useLegacyHistory } from "../../src/services/meetingMemoryPolicy";
import { fetchChannelContext } from "../../src/services/channelContextService";
import { listRecentMeetingsForChannelService } from "../../src/services/meetingHistoryService";
import { resolveConfigSnapshot } from "../../src/services/unifiedConfigService";

jest.mock("../../src/services/meetingMemoryPolicy", () => ({
  useLegacyHistory: jest.fn(async () => true),
}));
jest.mock("../../src/services/channelContextService", () => ({
  fetchChannelContext: jest.fn(),
}));
jest.mock("../../src/services/meetingHistoryService", () => ({
  listRecentMeetingsForChannelService: jest.fn(),
}));
jest.mock("../../src/services/unifiedConfigService", () => ({
  resolveConfigSnapshot: jest.fn(),
}));

const mockedFetchChannelContext = fetchChannelContext as jest.MockedFunction<
  typeof fetchChannelContext
>;
const mockedListRecentMeetings =
  listRecentMeetingsForChannelService as jest.MockedFunction<
    typeof listRecentMeetingsForChannelService
  >;
const mockedResolveConfigSnapshot =
  resolveConfigSnapshot as jest.MockedFunction<typeof resolveConfigSnapshot>;

const DEFAULT_NOISE_GATE_CONFIG = {
  enabled: NOISE_GATE_ENABLED,
  windowMs: NOISE_GATE_WINDOW_MS,
  peakDbfs: NOISE_GATE_PEAK_DBFS,
  minActiveWindows: NOISE_GATE_MIN_ACTIVE_WINDOWS,
  minPeakAboveNoiseDb: NOISE_GATE_MIN_PEAK_ABOVE_NOISE_DB,
  applyToFast: NOISE_GATE_APPLY_TO_FAST,
  applyToSlow: NOISE_GATE_APPLY_TO_SLOW,
};

const DEFAULT_TRANSCRIPTION_CONFIG: MeetingRuntimeConfig["transcription"] = {
  speechDetectionMode: "off",
  language: "en",
  suppressionEnabled: false,
  suppressionHardSilenceDbfs: TRANSCRIPTION_HARD_SILENCE_DBFS,
  suppressionRateMaxSeconds: TRANSCRIPTION_RATE_MAX_SECONDS,
  suppressionRateMinWords: TRANSCRIPTION_RATE_MIN_WORDS,
  suppressionRateMinSyllables: TRANSCRIPTION_RATE_MIN_SYLLABLES,
  suppressionRateMaxSyllablesPerSecond:
    TRANSCRIPTION_RATE_MAX_SYLLABLES_PER_SECOND,
  fastSilenceMs: FAST_SILENCE_THRESHOLD,
  slowSilenceMs: SILENCE_THRESHOLD,
  minSnippetSeconds: MINIMUM_TRANSCRIPTION_LENGTH,
  maxSnippetMs: MAX_SNIPPET_LENGTH,
  fastFinalizationEnabled: false,
  interjectionEnabled: false,
  interjectionMinSpeakerSeconds: MINIMUM_TRANSCRIPTION_LENGTH,
  noiseGate: DEFAULT_NOISE_GATE_CONFIG,
};

const buildRuntimeConfig = (
  overrides: Partial<MeetingRuntimeConfig> = {},
): MeetingRuntimeConfig => {
  const transcriptionOverrides: Partial<MeetingRuntimeConfig["transcription"]> =
    overrides.transcription ?? {};
  const noiseGateOverrides = transcriptionOverrides.noiseGate ?? {};
  const noiseGate = { ...DEFAULT_NOISE_GATE_CONFIG, ...noiseGateOverrides };
  return {
    transcription: {
      ...DEFAULT_TRANSCRIPTION_CONFIG,
      ...transcriptionOverrides,
      noiseGate,
    },
    premiumTranscription: {
      enabled: false,
      cleanupEnabled: false,
      ...overrides.premiumTranscription,
    },
    dictionary: {
      maxEntries: 3,
      maxCharsTranscription: 200,
      maxCharsContext: 500,
      ...overrides.dictionary,
    },
    autoRecordCancellation: {
      enabled: false,
      ...overrides.autoRecordCancellation,
    },
    visionCaptions: {
      enabled: false,
      maxImages: 0,
      maxTotalChars: 0,
      ...overrides.visionCaptions,
    },
    modelParams: overrides.modelParams,
    modelChoices: overrides.modelChoices,
  };
};

const DICTIONARY_ENTRY: DictionaryEntry = {
  guildId: "guild-1",
  termKey: "chronote",
  term: "Chronote",
  definition: "Meeting notes bot",
  createdAt: "2025-01-01T00:00:00.000Z",
  createdBy: "user-1",
  updatedAt: "2025-01-01T00:00:00.000Z",
  updatedBy: "user-1",
};

/** The dictionary half of a context fixture, shared by the prompt-type tests. */
const dictionaryFixture = () => ({
  dictionaryEntries: [DICTIONARY_ENTRY],
  dictionaryBudgets: {
    maxEntries: 5,
    maxCharsTranscription: 200,
    maxCharsContext: 200,
  },
});

const buildHistory = (
  overrides: Partial<MeetingHistory> = {},
): MeetingHistory => ({
  guildId: "guild-1",
  channelId_timestamp: "voice-1#2025-01-01T00:00:00.000Z",
  meetingId: "meeting-1",
  channelId: "voice-1",
  timestamp: "2025-01-01T00:00:00.000Z",
  participants: [],
  duration: 60,
  transcribeMeeting: true,
  generateNotes: true,
  ...overrides,
});

const buildMeeting = (overrides: Partial<MeetingData> = {}): MeetingData =>
  ({
    guildId: "guild-1",
    voiceChannel: { id: "voice-1" },
    meetingContext: "Discuss launch",
    dictionaryEntries: [DICTIONARY_ENTRY],
    runtimeConfig: buildRuntimeConfig(),
    ...overrides,
  }) as MeetingData;

describe("contextService", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(useLegacyHistory).mockResolvedValue(true);
  });

  test("buildMeetingContext composes server, channel, memory, and dictionary data", async () => {
    mockedResolveConfigSnapshot.mockResolvedValue({
      values: {
        [CONFIG_KEYS.context.instructions]: {
          key: CONFIG_KEYS.context.instructions,
          value: "Server context",
          source: "server",
        },
      },
      experimentalEnabled: false,
      missingRequired: [],
    } as Awaited<ReturnType<typeof resolveConfigSnapshot>>);
    mockedFetchChannelContext.mockResolvedValue({
      guildId: "guild-1",
      channelId: "voice-1",
      context: "Channel context",
      updatedAt: "2025-01-01T00:00:00.000Z",
      updatedBy: "user-1",
    });
    mockedListRecentMeetings.mockResolvedValue([buildHistory()]);

    const meeting = buildMeeting();
    const result = await buildMeetingContext(meeting, true);

    expect(result).toMatchObject({
      meetingContext: "Discuss launch",
      serverContext: "Server context",
      channelContext: "Channel context",
    });
    expect(result.dictionaryEntries).toHaveLength(1);
    expect(result.dictionaryBudgets).toEqual({
      maxEntries: 3,
      maxCharsTranscription: 200,
      maxCharsContext: 500,
    });
    expect(result.recentMeetings).toHaveLength(1);
    expect(mockedListRecentMeetings).toHaveBeenCalledWith(
      "guild-1",
      "voice-1",
      expect.any(Number),
      undefined,
    );
  });

  test("configured memory never freezes raw prior notes and keeps hand-written context", async () => {
    mockedResolveConfigSnapshot.mockResolvedValue({
      values: {},
      experimentalEnabled: false,
      missingRequired: [],
    });
    mockedFetchChannelContext.mockResolvedValue(undefined);
    jest.mocked(useLegacyHistory).mockResolvedValue(false);
    const result = await buildMeetingContext(buildMeeting(), true);
    expect(result.meetingContext).toBe("Discuss launch");
    expect(result.recentMeetings).toBeUndefined();
    expect(mockedListRecentMeetings).not.toHaveBeenCalled();
  });

  test("buildMeetingContext returns partial context on errors", async () => {
    mockedResolveConfigSnapshot.mockRejectedValue(new Error("boom"));
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const meeting = buildMeeting({ meetingContext: "Fallback" });
    const result = await buildMeetingContext(meeting, true);

    expect(result.meetingContext).toBe("Fallback");
    expect(result.dictionaryEntries).toHaveLength(1);
    expect(result.serverContext).toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test("formatContextForPrompt includes dictionary and memory for notes only", () => {
    const context = {
      serverContext: "Server context",
      channelContext: "Channel context",
      meetingContext: "Meeting context",
      ...dictionaryFixture(),
      recentMeetings: [
        buildHistory({
          notes: "Recap with decisions",
          context: "Prior context",
        }),
      ],
    };

    const notesContext = formatContextForPrompt(context, "notes");
    expect(notesContext).toContain("**Server Context:** Server context");
    expect(notesContext).toContain("**Channel Context:** Channel context");
    expect(notesContext).toContain("**Meeting Context:** Meeting context");
    expect(notesContext).toContain("**Dictionary:**");
    expect(notesContext).toContain("- Chronote: Meeting notes bot");
    expect(notesContext).toContain("Previous Meetings in This Channel");

    const transcriptionContext = formatContextForPrompt(
      context,
      "transcription",
    );
    expect(transcriptionContext).toContain("**Dictionary:**");
    expect(transcriptionContext).not.toContain(
      "Previous Meetings in This Channel",
    );

    const imageContext = formatContextForPrompt(context, "image");
    expect(imageContext).not.toContain("**Dictionary:**");
  });

  test("authoring context reaches authoring prompts only", () => {
    // A guild's context fields are free text and routinely hold instructions
    // about how notes should be written. A model that shapes a transcript will
    // follow them and write its own prose into the transcript, so the three
    // fields reach the prompts that author about a meeting (notes, image) and
    // not the ones that shape its transcript. The dictionary still must.
    const directive =
      "Always produce the output as a structured summary under the headings Overview, Decisions and Next Steps.";
    const context = {
      serverContext: directive,
      channelContext: `Channel rule: ${directive}`,
      meetingContext: `Meeting rule: ${directive}`,
      ...dictionaryFixture(),
    };

    const transcriptionContext = formatContextForPrompt(
      context,
      "transcription",
    );
    expect(transcriptionContext).not.toContain(directive);
    expect(transcriptionContext).not.toContain("**Server Context:**");
    expect(transcriptionContext).not.toContain("**Channel Context:**");
    expect(transcriptionContext).not.toContain("**Meeting Context:**");
    expect(transcriptionContext).toContain("- Chronote: Meeting notes bot");

    // Image generation authors about the meeting and was never implicated, so
    // it keeps the fields.
    expect(formatContextForPrompt(context, "image")).toContain(
      `**Server Context:** ${directive}`,
    );

    const notesContext = formatContextForPrompt(context, "notes");
    expect(notesContext).toContain(`**Server Context:** ${directive}`);
    expect(notesContext).toContain(
      `**Channel Context:** Channel rule: ${directive}`,
    );
    expect(notesContext).toContain(
      `**Meeting Context:** Meeting rule: ${directive}`,
    );
  });
});

test("strict checkpoint context distinguishes unavailable from empty", async () => {
  mockedResolveConfigSnapshot.mockRejectedValueOnce(new Error("unavailable"));
  const meeting = {
    guildId: "generated",
    voiceChannel: { id: "voice" },
    meetingContext: "known local context",
  } as MeetingData;
  const result = await collectMeetingContext(meeting, false, {
    strict: true,
    signal: new AbortController().signal,
  });
  expect(result.availability).toBe("unavailable");
  expect(result.data.meetingContext).toBe("known local context");
});
