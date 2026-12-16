import {
  buildDictionaryCaller,
  captureEvent,
  contexts,
  tokenStore,
  useDictionaryRouterMocks,
} from "./dictionaryRouter.fixture";
import { getMockUser } from "../../src/repositories/mockStore";
import { ensureManageGuildWithUserToken } from "../../src/services/guildAccessService";
import { generateDictionaryTeachingDrafts } from "../../src/services/dictionaryTeachingService";
import {
  resolveServerAttendeeAccessEnabled,
  resolveServerMeetingArtifactAccess,
} from "../../src/services/meetingArtifactAccessService";
import { checkUserMeetingAccess } from "../../src/services/meetingAccessService";

describe("dictionary teaching router", () => {
  useDictionaryRouterMocks();

  test("requires Manage Server permission", async () => {
    jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(false);

    await expect(
      buildDictionaryCaller().dictionary.previewTeaching({
        serverId: "guild-1",
        instruction: "The exact name is Jon Smythe.",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("stores an expiring editable preview without raw instruction text", async () => {
    const result = await buildDictionaryCaller().dictionary.previewTeaching({
      serverId: "guild-1",
      instruction: "The exact name is Jon Smythe, not John Smith.",
    });

    expect(result.drafts[0].preferredTerm).toBe("Jon Smythe");
    expect(tokenStore.setDraft).toHaveBeenCalledTimes(1);
    const stored = tokenStore.setDraft.mock.calls[0][1];
    expect(stored).not.toHaveProperty("instruction");
    expect(stored).toMatchObject({
      guildId: "guild-1",
      requesterId: getMockUser().id,
      source: "settings",
    });
  });

  test.each([
    { headers: { dnt: "1" }, doNotTrack: false },
    { headers: {}, doNotTrack: true },
  ])(
    "does not capture teaching analytics when browser DNT is enabled",
    async ({ headers, doNotTrack }) => {
      jest.mocked(captureEvent).mockClear();
      const caller = buildDictionaryCaller(getMockUser(), headers);
      const preview = await caller.dictionary.previewTeaching({
        serverId: "guild-1",
        instruction: "The exact name is Jon Smythe, not John Smith.",
        doNotTrack,
      });

      const [draft] = preview.drafts;
      if (draft.preferredTerm === null) {
        throw new Error("Expected a teaching draft with a term to approve.");
      }

      await caller.dictionary.commitTeaching({
        serverId: "guild-1",
        token: preview.token,
        doNotTrack,
        entries: [
          {
            draftId: draft.draftId,
            preferredTerm: draft.preferredTerm,
            observedForms: draft.observedForms,
            description: draft.description ?? undefined,
          },
        ],
      });

      expect(captureEvent).not.toHaveBeenCalledWith(
        "dictionary_teaching_previewed",
        expect.anything(),
      );
      expect(captureEvent).not.toHaveBeenCalledWith(
        "dictionary_teaching_committed",
        expect.anything(),
      );
      expect(captureEvent).not.toHaveBeenCalledWith(
        "dictionary_updated",
        expect.anything(),
      );
    },
  );

  test("rejects a correction context owned by another user", async () => {
    const token = "20000000-0000-4000-8000-000000000001";
    contexts.set(token, {
      guildId: "guild-1",
      requesterId: "other-user",
      expiresAtMs: Date.now() + 60_000,
      context: { source: "notes_correction" },
    });

    await expect(
      buildDictionaryCaller().dictionary.previewTeaching({
        serverId: "guild-1",
        instruction: "The exact name is Jon Smythe.",
        correctionContextToken: token,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  test("keeps correction context available while the user revises the request", async () => {
    const token = "20000000-0000-4000-8000-000000000002";
    contexts.set(token, {
      guildId: "guild-1",
      requesterId: getMockUser().id,
      expiresAtMs: Date.now() + 60_000,
      context: {
        source: "notes_correction",
        notesDiff: "+ Jon Smythe",
      },
    });

    const input = {
      serverId: "guild-1",
      instruction: "The exact name is Jon Smythe.",
      correctionContextToken: token,
    };
    await buildDictionaryCaller().dictionary.previewTeaching(input);
    await buildDictionaryCaller().dictionary.previewTeaching(input);

    expect(tokenStore.deleteContext).not.toHaveBeenCalled();
    expect(generateDictionaryTeachingDrafts).toHaveBeenCalledTimes(2);
  });

  test("strips stored transcript context when access is disabled before preview", async () => {
    const token = "20000000-0000-4000-8000-000000000003";
    contexts.set(token, {
      guildId: "guild-1",
      requesterId: getMockUser().id,
      expiresAtMs: Date.now() + 60_000,
      context: {
        source: "notes_correction",
        meetingId: "meeting-1",
        notesDiff: "+ Jon Smythe",
        transcriptExcerpt: "Jon Smythe from Apollo owns the rollout.",
      },
    });
    jest.mocked(resolveServerMeetingArtifactAccess).mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: true,
    });

    await buildDictionaryCaller().dictionary.previewTeaching({
      serverId: "guild-1",
      instruction: "The exact name is Jon Smythe.",
      correctionContextToken: token,
    });

    expect(resolveServerMeetingArtifactAccess).toHaveBeenCalledWith("guild-1");
    expect(generateDictionaryTeachingDrafts).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          notesDiff: "+ Jon Smythe",
          transcriptExcerpt: undefined,
        }),
      }),
    );
  });

  test("resolves mentions before correction evidence reaches the model", async () => {
    const token = "20000000-0000-4000-8000-000000000005";
    contexts.set(token, {
      guildId: "guild-1",
      requesterId: getMockUser().id,
      expiresAtMs: Date.now() + 60_000,
      context: {
        source: "notes_correction",
        meetingId: "meeting-1",
        notesDiff: "+ <@123> asked <@&456>",
        transcriptExcerpt: "<@123> owns the rollout.",
      },
    });

    await buildDictionaryCaller().dictionary.previewTeaching({
      serverId: "guild-1",
      instruction: "The exact name is Jon Smythe.",
      correctionContextToken: token,
    });

    expect(generateDictionaryTeachingDrafts).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({
          notesDiff: "+ @Alice asked @Leads",
          transcriptExcerpt: "@Alice owns the rollout.",
        }),
      }),
    );
  });

  test("rejects stored correction context after meeting access is revoked", async () => {
    const token = "20000000-0000-4000-8000-000000000004";
    contexts.set(token, {
      guildId: "guild-1",
      requesterId: getMockUser().id,
      expiresAtMs: Date.now() + 60_000,
      context: {
        source: "notes_correction",
        meetingId: "meeting-1",
        notesDiff: "+ Jon Smythe",
      },
    });
    jest.mocked(checkUserMeetingAccess).mockResolvedValue({
      allowed: false,
      missing: ["voice_connect"],
    });
    jest.mocked(resolveServerAttendeeAccessEnabled).mockResolvedValue(false);

    await expect(
      buildDictionaryCaller().dictionary.previewTeaching({
        serverId: "guild-1",
        instruction: "The exact name is Jon Smythe.",
        correctionContextToken: token,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(checkUserMeetingAccess).toHaveBeenCalledWith(
      expect.objectContaining({ attendeeOverrideEnabled: false }),
    );
    expect(generateDictionaryTeachingDrafts).not.toHaveBeenCalled();
  });
});
