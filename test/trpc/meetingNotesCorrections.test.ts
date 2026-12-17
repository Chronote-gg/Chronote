/** @jest-environment node */
import {
  routerMeetingId as meetingId,
  stubRouterNotes,
} from "./meetingsRouter.fixture";
import { beforeEach, describe, expect, test, jest } from "@jest/globals";
import { revokeAccessDuringCorrection } from "./meetingCorrectionAccessRace.fixture";
import { updateMeeting } from "../../src/services/meetingUpdateService";
import { savedUpdate } from "./meetingUpdateResult.fixture";
import { completedTextResponse } from "../../src/testSupport/openaiResponse";
import { verifyCorrectionDisconnect } from "../fixtures/correctionDisconnect";
import {
  updateDiscordMessage,
  createDiscordMessage,
  deleteDiscordMessage,
} from "../../src/services/discordMessageService";
import type { MeetingHistory } from "../../src/types/db";
import { getMockUser } from "../../src/repositories/mockStore";
import { appRouter } from "../../src/trpc/router";
import {
  ensureManageGuildWithUserToken,
  ensureUserInGuild,
} from "../../src/services/guildAccessService";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";
import { generateMeetingSummaries } from "../../src/services/meetingSummaryService";
import { fetchJsonFromS3 } from "../../src/services/storageService";
import { createOpenAIClient } from "../../src/services/openaiClient";
import { getLangfuseChatPrompt } from "../../src/services/langfusePromptService";
import {
  getModelChoice,
  type ModelChoice,
} from "../../src/services/modelFactory";
import {
  resolveChatParamsForRole,
  resolveModelParamsForContext,
} from "../../src/services/openaiModelParams";
import { resolveModelChoicesForContext } from "../../src/services/modelChoiceService";
import {
  ensureUserCanManageChannel,
  ensureUserCanViewChannel,
} from "../../src/services/discordPermissionsService";
import { ensureUserCanAccessMeeting } from "../../src/services/meetingAccessService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";
import { resolveMeetingArtifactAccess } from "../../src/services/meetingArtifactAccessService";
import { createDictionaryTeachingTokenStore } from "../../src/services/dictionaryTeachingTokenStore";
import {
  listBotGuildsCached,
  listGuildChannelsCached,
} from "../../src/services/discordCacheService";
import { buildCaller } from "../utils/trpcCaller";

describe("meetings notes correction mutations", () => {
  const mockedEnsureManageGuild = jest.mocked(ensureManageGuildWithUserToken);
  const mockedEnsureUserInGuild = jest.mocked(ensureUserInGuild);
  const mockedGetMeetingHistory = jest.mocked(getMeetingHistoryService);
  const mockedFetchJsonFromS3 = jest.mocked(fetchJsonFromS3);
  const mockedGenerateMeetingSummaries = jest.mocked(generateMeetingSummaries);
  const mockedCreateOpenAIClient = jest.mocked(createOpenAIClient);
  const mockedGetLangfuseChatPrompt = jest.mocked(getLangfuseChatPrompt);
  const mockedGetModelChoice = jest.mocked(getModelChoice);
  const mockedResolveChatParamsForRole = jest.mocked(resolveChatParamsForRole);
  const mockedResolveModelParamsForContext = jest.mocked(
    resolveModelParamsForContext,
  );
  const mockedResolveModelChoicesForContext = jest.mocked(
    resolveModelChoicesForContext,
  );
  const mockedEnsureUserCanViewChannel = jest.mocked(ensureUserCanViewChannel);
  const mockedEnsureUserCanManageChannel = jest.mocked(
    ensureUserCanManageChannel,
  );
  const mockedEnsureMeetingAccess = jest.mocked(ensureUserCanAccessMeeting);
  const mockedCheckMeetingAccess = jest.mocked(checkUserMeetingAccess);
  const mockedListBotGuilds = jest.mocked(listBotGuildsCached);
  const mockedListGuildChannels = jest.mocked(listGuildChannelsCached);
  const mockedResolveMeetingArtifactAccess = jest.mocked(
    resolveMeetingArtifactAccess,
  );

  const mockedUpdateMeeting = jest.mocked(updateMeeting);

  beforeEach(() => {
    jest.resetAllMocks();
    mockedEnsureManageGuild.mockResolvedValue(true);
    mockedEnsureUserInGuild.mockResolvedValue(true);
    mockedEnsureUserCanViewChannel.mockResolvedValue(true);
    mockedEnsureUserCanManageChannel.mockResolvedValue(true);
    mockedEnsureMeetingAccess.mockResolvedValue(true);
    mockedCheckMeetingAccess.mockResolvedValue({
      allowed: true,
      via: "channel_permissions",
    });
    mockedListBotGuilds.mockResolvedValue([
      { id: "guild-1", name: "Mock guild" },
    ]);
    mockedListGuildChannels.mockResolvedValue([
      { id: "channel-1", name: "voice", type: 2 },
      { id: "text-1", name: "notes", type: 0 },
    ]);
    mockedResolveMeetingArtifactAccess.mockResolvedValue({
      transcriptAccessEnabled: true,
      audioAccessEnabled: true,
    });
    mockedGetLangfuseChatPrompt.mockResolvedValue({
      messages: [{ role: "user", content: "prompt" }],
      langfusePrompt: undefined,
      source: "fallback",
    });
    const modelChoice: ModelChoice = { provider: "openai", model: "gpt-test" };
    mockedGetModelChoice.mockReturnValue(modelChoice);
    mockedResolveChatParamsForRole.mockReturnValue({});
    mockedResolveModelParamsForContext.mockResolvedValue({
      meetingSummary: {
        samplingMode: "reasoning",
        reasoningEffort: "none",
      },
      notesCorrection: {
        samplingMode: "reasoning",
        reasoningEffort: "none",
      },
    });
    mockedResolveModelChoicesForContext.mockResolvedValue({
      meetingSummary: undefined,
      notesCorrection: undefined,
    });
    const createResponse = jest.fn(async () =>
      completedTextResponse("Updated notes"),
    );
    mockedCreateOpenAIClient.mockReturnValue({
      responses: { create: createResponse },
    } as unknown as ReturnType<typeof createOpenAIClient>);
    mockedGenerateMeetingSummaries.mockResolvedValue({
      summarySentence: "New summary sentence",
      summaryLabel: "New summary label",
    });
  });

  function stubCorrectionSource(
    overrides: Partial<MeetingHistory> = {},
    transcript = "Transcript",
  ) {
    const history = stubRouterNotes(overrides);
    mockedFetchJsonFromS3.mockResolvedValueOnce({ text: transcript });
    return history;
  }

  test("actual HTTP correction keeps running after the client disconnects", async () => {
    let release!: (value: unknown) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const provider = new Promise((resolve) => {
      release = resolve;
    });
    mockedGetMeetingHistory.mockResolvedValue({
      guildId: "guild-1",
      channelId_timestamp: "channel-1#2025-01-01",
      meetingId: "synthetic",
      notes: "Original",
      notesVersion: 1,
    } as MeetingHistory);
    mockedCreateOpenAIClient.mockReturnValue({
      responses: {
        create: () => {
          entered();
          return provider;
        },
      },
    } as unknown as ReturnType<typeof createOpenAIClient>);
    await verifyCorrectionDisconnect({
      router: appRouter,
      started,
      release,
    });
  });
  test.each([true, false])(
    "actual canonical action ACK=%s settles without caller Discord mutations",
    async (acknowledged) => {
      const meetingId = "channel-1#2025-01-01";
      mockedGetMeetingHistory.mockResolvedValue({
        guildId: "guild-1",
        channelId_timestamp: meetingId,
        channelId: "channel-1",
        meetingId: "synthetic",
        notes: "Original",
        notesVersion: 1,
        notesChannelId: "synthetic-text",
        notesMessageIds: ["synthetic-old"],
      } as MeetingHistory);
      const token = await buildCaller().meetings.suggestNotesCorrection({
        serverId: "guild-1",
        meetingId,
        suggestion: "Fix",
      });
      let release!: () => void,
        reject!: (error: Error) => void,
        entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      mockedUpdateMeeting.mockImplementationOnce((input) => {
        if (!input.operation)
          throw new Error("Correction action requires runtime operation");
        return input.operation.mutate(() => {
          entered();
          return new Promise<ReturnType<typeof savedUpdate>>(
            (resolve, fail) => {
              release = () => resolve(savedUpdate());
              reject = fail;
            },
          );
        });
      });
      const task = buildCaller()
        .meetings.applyNotesCorrection({
          serverId: "guild-1",
          meetingId,
          token: token.token,
        })
        .catch((error: unknown) => error);
      try {
        await started;
        if (acknowledged) release();
        else reject(new Error("Synthetic lost canonical ACK"));
        await task;
        expect(updateDiscordMessage).not.toHaveBeenCalled();
        expect(createDiscordMessage).not.toHaveBeenCalled();
        expect(deleteDiscordMessage).not.toHaveBeenCalled();
      } finally {
        release();
        await task;
      }
    },
  );

  test("suggestNotesCorrection returns a diff and token", async () => {
    stubCorrectionSource();

    const result = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "Fix that one thing",
    });

    expect(result.token).toEqual(expect.any(String));
    expect(result.changed).toBe(true);
    expect(result.diff).toContain("- Old notes");
    expect(result.diff).toContain("+ Updated notes");
  });

  test("suggestNotesCorrection caps the diff line count", async () => {
    stubCorrectionSource();

    const updated = Array.from(
      { length: 1000 },
      (_, idx) => `Line ${idx + 1}`,
    ).join("\n");
    mockedCreateOpenAIClient.mockReturnValue({
      responses: { create: async () => completedTextResponse(updated) },
    } as unknown as ReturnType<typeof createOpenAIClient>);

    const result = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "Make it long",
    });

    expect(result.changed).toBe(true);
    expect(result.diff.split("\n").length).toBe(600);
  });

  test("suggestNotesCorrection preserves blank-line changes in diff", async () => {
    stubCorrectionSource({ notes: "Line 1\nLine 2" });

    const createResponse = jest.fn(async () =>
      completedTextResponse("Line 1\n\nLine 2"),
    );
    mockedCreateOpenAIClient.mockReturnValue({
      responses: { create: createResponse },
    } as unknown as ReturnType<typeof createOpenAIClient>);

    const result = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "Insert a blank line",
    });

    expect(result.changed).toBe(true);
    expect(result.diff.length).toBeGreaterThan(0);
    expect(result.diff.split("\n").some((line) => line === "+ ")).toBe(true);
  });

  test("suggestNotesCorrection throws when generation fails", async () => {
    stubCorrectionSource();

    mockedCreateOpenAIClient.mockReturnValue({
      responses: {
        create: async () => {
          throw new Error("boom");
        },
      },
    } as unknown as ReturnType<typeof createOpenAIClient>);

    await expect(
      buildCaller().meetings.suggestNotesCorrection({
        serverId: "guild-1",
        meetingId,
        suggestion: "Fix it",
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });

  test("applyNotesCorrection rejects a revocation during summary generation and clears pending", async () => {
    const history = stubCorrectionSource({ summarySentence: "Prev sentence" });
    const suggestion = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "Fix it",
    });
    const read = revokeAccessDuringCorrection(history);
    await expect(
      buildCaller().meetings.applyNotesCorrection({
        serverId: "guild-1",
        meetingId,
        token: suggestion.token,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await read())?.notes).toBe("Old notes");
    await expect(
      buildCaller().meetings.applyNotesCorrection({
        serverId: "guild-1",
        meetingId,
        token: suggestion.token,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("applyNotesCorrection records provenance and offers bounded teaching context", async () => {
    stubCorrectionSource(
      {
        notes: "John Smith owns the Apollo rollout.",
        notesVersion: 3,
        summarySentence: "Previous summary",
        summaryLabel: "Apollo rollout",
      },
      "Jon Smythe from Apollo owns the rollout.",
    );
    const createResponse = jest.fn(async () =>
      completedTextResponse("Jon Smythe owns the Apollo rollout."),
    );
    mockedCreateOpenAIClient.mockReturnValue({
      responses: { create: createResponse },
    } as unknown as ReturnType<typeof createOpenAIClient>);

    const suggestion = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "John Smith should be Jon Smythe.",
    });
    mockedUpdateMeeting.mockResolvedValueOnce(savedUpdate());

    const result = await buildCaller().meetings.applyNotesCorrection({
      serverId: "guild-1",
      meetingId,
      token: suggestion.token,
    });

    expect(result.dictionaryTeachingContextToken).toEqual(expect.any(String));
    expect(result.dictionaryTeachingContextExpiresAtMs).toEqual(
      expect.any(Number),
    );
    expect(result.dictionaryTeachingInstruction).toBe(
      "John Smith should be Jon Smythe.",
    );
    expect(mockedUpdateMeeting).toHaveBeenCalledWith(
      expect.objectContaining({
        mutation: expect.objectContaining({ kind: "correction" }),
        notesEdit: expect.objectContaining({
          expectedNotesVersion: 3,
          source: {
            type: "notes_correction",
            correctionId: expect.any(String),
          },
          suggestion: expect.objectContaining({
            correctionId: expect.any(String),
            source: "web",
            baseNotesVersion: 3,
            resultingNotesVersion: 4,
          }),
        }),
        signal: expect.any(AbortSignal),
        operation: expect.objectContaining({ signal: expect.any(AbortSignal) }),
      }),
    );
  });

  test("omits transcript excerpts from teaching context when transcript access is disabled", async () => {
    stubCorrectionSource(
      {
        notes: "John Smith owns the Apollo rollout.",
        notesVersion: 3,
      },
      "Jon Smythe from Apollo owns the rollout.",
    );
    mockedResolveMeetingArtifactAccess.mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: true,
    });
    mockedUpdateMeeting.mockResolvedValueOnce(savedUpdate());

    const suggestion = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "John Smith should be Jon Smythe.",
    });
    const result = await buildCaller().meetings.applyNotesCorrection({
      serverId: "guild-1",
      meetingId,
      token: suggestion.token,
    });

    const context = await createDictionaryTeachingTokenStore({
      maxPending: 200,
    }).getContext(result.dictionaryTeachingContextToken!);
    expect(context?.context.notesDiff).toBeTruthy();
    expect(context?.context.transcriptExcerpt).toBeUndefined();
  });

  test("does not retain dictionary teaching context for a correction requester without Manage Server", async () => {
    const user = getMockUser();
    stubCorrectionSource(
      {
        notes: "John Smith owns the Apollo rollout.",
        notesVersion: 1,
        meetingCreatorId: user.id,
      },
      "Jon Smythe owns the Apollo rollout.",
    );
    mockedUpdateMeeting.mockResolvedValueOnce(savedUpdate());
    mockedEnsureManageGuild.mockResolvedValue(false);

    const suggestion = await buildCaller(user).meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "John Smith should be Jon Smythe.",
    });
    const result = await buildCaller(user).meetings.applyNotesCorrection({
      serverId: "guild-1",
      meetingId,
      token: suggestion.token,
    });

    expect(result).toEqual({
      ok: true,
      kind: "saved",
      delivery: savedUpdate().delivery,
      dictionaryTeachingContextToken: undefined,
      dictionaryTeachingContextExpiresAtMs: undefined,
      dictionaryTeachingInstruction: "John Smith should be Jon Smythe.",
    });
  });

  test("applyNotesCorrection rejects applying someone else's token", async () => {
    stubCorrectionSource();
    const suggestion = await buildCaller().meetings.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "Fix it",
    });

    const otherUser = {
      ...getMockUser(),
      id: "other-user",
      username: "OtherUser",
    };

    await expect(
      buildCaller(otherUser).meetings.applyNotesCorrection({
        serverId: "guild-1",
        meetingId,
        token: suggestion.token,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("rejects a mismatched correction target before reading history and preserves the original token", async () => {
    stubCorrectionSource();
    const caller = buildCaller().meetings;
    const { token } = await caller.suggestNotesCorrection({
      serverId: "guild-1",
      meetingId,
      suggestion: "Fix it",
    });
    mockedGetMeetingHistory.mockClear();
    await expect(
      caller.applyNotesCorrection({
        serverId: "guild-1",
        meetingId: "other-meeting",
        token,
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Correction request does not match meeting.",
    });
    expect(mockedGetMeetingHistory).not.toHaveBeenCalled();
    expect(mockedUpdateMeeting).not.toHaveBeenCalled();

    mockedUpdateMeeting.mockResolvedValueOnce(savedUpdate());
    await expect(
      caller.applyNotesCorrection({ serverId: "guild-1", meetingId, token }),
    ).resolves.toMatchObject({ ok: true, kind: "saved" });
  });

  test("removes the pending correction when its meeting disappears", async () => {
    stubCorrectionSource();
    const caller = buildCaller().meetings;
    const target = { serverId: "guild-1", meetingId };
    const { token } = await caller.suggestNotesCorrection({
      ...target,
      suggestion: "Fix it",
    });
    mockedGetMeetingHistory.mockResolvedValueOnce(undefined);

    await expect(
      caller.applyNotesCorrection({ ...target, token }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "Meeting not found",
    });
    await expect(
      caller.applyNotesCorrection({ ...target, token }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "This correction request has expired.",
    });
    expect(mockedUpdateMeeting).not.toHaveBeenCalled();
  });
});
