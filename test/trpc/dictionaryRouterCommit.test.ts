import {
  buildDictionaryCaller,
  captureEvent,
  dictionaryService,
  drafts,
  tokenStore,
  useDictionaryRouterMocks,
} from "./dictionaryRouter.fixture";
import { getMockStore, getMockUser } from "../../src/repositories/mockStore";
import type {
  DictionaryTeachingDraft,
  DictionaryTeachingCommitEntry,
} from "../../src/types/dictionaryTeaching";
import type { DictionaryEntry } from "../../src/types/db";

type SettingsDraft = Pick<
  DictionaryTeachingDraft,
  "draftId" | "preferredTerm" | "action"
> &
  Partial<DictionaryTeachingDraft>;

function storeSettingsDrafts(token: string, ...proposals: SettingsDraft[]) {
  drafts.set(token, {
    guildId: "guild-1",
    requesterId: getMockUser().id,
    expiresAtMs: Date.now() + 60_000,
    source: "settings",
    drafts: proposals.map((proposal) => ({
      observedForms: [],
      description: null,
      ambiguity: null,
      evidence: [],
      ...proposal,
    })),
    model: {
      model: "gpt-5-mini",
      promptName: "chronote-dictionary-teaching-chat",
    },
  });
}

function storeContactDraft(token: string, draftId: string) {
  storeSettingsDrafts(token, {
    draftId,
    preferredTerm: "Jon Smythe",
    action: "create",
  });
}

async function storeConflictingContactDraft(token: string, draftId: string) {
  const existing = await dictionaryService.upsertDictionaryEntryService({
    guildId: "guild-1",
    term: "Jonathan Smythe",
    observedForms: ["Jon Smythe"],
    userId: getMockUser().id,
  });
  storeSettingsDrafts(token, {
    draftId,
    action: "conflict",
    preferredTerm: "Jon Smythe",
    description: "Apollo contact",
    ambiguity: "This spelling conflicts with an existing entry.",
    existingEntry: existing,
  });
  return existing;
}

function storeProjectUpdate(
  token: string,
  draftId: string,
  existingEntry: DictionaryEntry,
  observedForms: string[] = [],
) {
  storeSettingsDrafts(token, {
    draftId,
    action: "update",
    preferredTerm: "Apollo",
    description: "Existing project",
    observedForms,
    existingEntry,
  });
}

function commitTeaching(
  token: string,
  entries: DictionaryTeachingCommitEntry[],
) {
  return buildDictionaryCaller().dictionary.commitTeaching({
    serverId: "guild-1",
    token,
    entries,
  });
}

describe("dictionary teaching router", () => {
  useDictionaryRouterMocks();

  test("rejects commit entries that were not in the draft", async () => {
    const token = "30000000-0000-4000-8000-000000000001";
    storeContactDraft(token, "10000000-0000-4000-8000-000000000001");

    await expect(
      commitTeaching(token, [
        {
          draftId: "99999999-0000-4000-8000-000000000999",
          preferredTerm: "Injected term",
        },
      ]),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  test("rejects the same teaching draft submitted more than once", async () => {
    const token = "31000000-0000-4000-8000-000000000001";
    const draftId = "11000000-0000-4000-8000-000000000001";
    storeContactDraft(token, draftId);

    await expect(
      commitTeaching(token, [
        { draftId, preferredTerm: "Jon Smythe" },
        { draftId, preferredTerm: "Jane Smythe" },
      ]),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Each teaching draft can be approved only once.",
    });
    expect(
      await dictionaryService.listDictionaryEntriesService("guild-1"),
    ).toEqual([]);
  });

  test("commits approved edits with scoped provenance", async () => {
    const token = "40000000-0000-4000-8000-000000000001";
    const draftId = "10000000-0000-4000-8000-000000000001";
    drafts.set(token, {
      guildId: "guild-1",
      requesterId: getMockUser().id,
      expiresAtMs: Date.now() + 60_000,
      source: "notes_correction",
      meetingId: "channel-1#date",
      correctionId: "50000000-0000-4000-8000-000000000001",
      drafts: [
        {
          draftId,
          preferredTerm: "Jon Smythe",
          observedForms: ["John Smith"],
          description: "Apollo contact",
          ambiguity: null,
          evidence: [],
          action: "create",
        },
      ],
      model: {
        model: "gpt-5-mini",
        promptName: "chronote-dictionary-teaching-chat",
        promptVersion: 1,
      },
    });

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Jon Smythe",
        observedForms: ["John Smith"],
        description: "Apollo account manager",
      },
    ]);

    expect(result.results[0]).toMatchObject({ ok: true });
    expect(result.results[0].entry).toMatchObject({
      term: "Jon Smythe",
      definition: "Apollo account manager",
      observedForms: ["John Smith"],
      lastTeaching: {
        method: "llm_assisted",
        source: "notes_correction",
        meetingId: "channel-1#date",
        approvedBy: getMockUser().id,
      },
    });
    expect(tokenStore.deleteDraft).toHaveBeenCalledWith(token);
  });

  test("returns successful writes when completed-draft cleanup fails", async () => {
    const token = "41000000-0000-4000-8000-000000000001";
    const draftId = "41000000-0000-4000-8000-000000000002";
    storeContactDraft(token, draftId);
    tokenStore.deleteDraft.mockRejectedValueOnce(
      new Error("temporary cleanup failure"),
    );
    const warn = jest.spyOn(console, "warn").mockImplementation();

    const result = await commitTeaching(token, [
      { draftId, preferredTerm: "Jon Smythe" },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: true,
      entry: { term: "Jon Smythe" },
    });
    expect(warn).toHaveBeenCalledWith(
      "Failed deleting completed dictionary teaching draft",
      expect.any(Error),
    );
  });

  test("rejects duplicate exact spellings in one approval batch", async () => {
    const token = "60000000-0000-4000-8000-000000000001";
    storeSettingsDrafts(
      token,
      {
        draftId: "70000000-0000-4000-8000-000000000001",
        preferredTerm: "Jon Smythe",
        action: "create",
      },
      {
        draftId: "70000000-0000-4000-8000-000000000002",
        preferredTerm: "Jane Smythe",
        action: "create",
      },
    );

    await expect(
      commitTeaching(token, [
        {
          draftId: "70000000-0000-4000-8000-000000000001",
          preferredTerm: "Jon Smythe",
          observedForms: [],
        },
        {
          draftId: "70000000-0000-4000-8000-000000000002",
          preferredTerm: " jon   smythe ",
          observedForms: [],
        },
      ]),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Each approved entry needs unique exact spelling.",
    });
  });

  test("rejects an edit that would update an unreviewed existing entry", async () => {
    const existing = await buildDictionaryCaller().dictionary.upsert({
      serverId: "guild-1",
      term: "Apollo",
      definition: "Existing project",
    });
    const token = "80000000-0000-4000-8000-000000000001";
    const draftId = "80000000-0000-4000-8000-000000000002";
    storeSettingsDrafts(token, {
      draftId,
      preferredTerm: "Jon Smythe",
      description: "New contact",
      action: "create",
    });

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Apollo",
        description: "Overwritten project",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("existing entry"),
    });
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries).toContainEqual(existing.entry);
    expect(tokenStore.deleteDraft).not.toHaveBeenCalled();
  });

  test("rejects an edit that collides with another entry's observed form", async () => {
    const existing = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      observedForms: ["A polo"],
      userId: getMockUser().id,
    });
    const token = "82000000-0000-4000-8000-000000000001";
    const draftId = "82000000-0000-4000-8000-000000000002";
    storeContactDraft(token, draftId);

    const result = await commitTeaching(token, [
      { draftId, preferredTerm: "A polo", observedForms: [] },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("observed forms"),
    });
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries).toEqual([existing]);
    expect(tokenStore.deleteDraft).not.toHaveBeenCalled();
  });

  test("rejects renaming a reviewed update to an unused exact spelling", async () => {
    const existing = await buildDictionaryCaller().dictionary.upsert({
      serverId: "guild-1",
      term: "Apollo",
      definition: "Existing project",
    });
    const token = "82500000-0000-4000-8000-000000000001";
    const draftId = "82500000-0000-4000-8000-000000000002";
    storeProjectUpdate(token, draftId, existing.entry);

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Artemis",
        description: "Renamed project",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("changed from the reviewed"),
    });
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries).toEqual([existing.entry]);
    expect(tokenStore.deleteDraft).not.toHaveBeenCalled();
  });

  test("allows a conflict draft to be corrected to unused exact spelling", async () => {
    const token = "82600000-0000-4000-8000-000000000001";
    const draftId = "82600000-0000-4000-8000-000000000002";
    await storeConflictingContactDraft(token, draftId);

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Jon Smythe Jr",
        description: "Apollo contact",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: true,
      entry: { term: "Jon Smythe Jr" },
    });
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries.map((entry) => entry.term)).toEqual([
      "Jon Smythe Jr",
      "Jonathan Smythe",
    ]);
  });

  test("rejects an unchanged conflict draft that still claims an observed form", async () => {
    const token = "82600000-0000-4000-8000-000000000011";
    const draftId = "82600000-0000-4000-8000-000000000012";
    const existing = await storeConflictingContactDraft(token, draftId);

    const result = await commitTeaching(token, [
      { draftId, preferredTerm: "Jon Smythe" },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("conflicts with another entry"),
    });
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries).toEqual([existing]);
  });

  test("sanitizes unexpected dictionary save errors", async () => {
    const token = "82600000-0000-4000-8000-000000000021";
    const draftId = "82600000-0000-4000-8000-000000000022";
    storeContactDraft(token, draftId);
    jest
      .spyOn(dictionaryService, "upsertDictionaryEntryService")
      .mockRejectedValueOnce(
        new Error(
          "AccessDenied for arn:aws:dynamodb:us-east-1:123456789012:table/private",
        ),
      );
    const errorLog = jest.spyOn(console, "error").mockImplementation();

    const result = await commitTeaching(token, [
      { draftId, preferredTerm: "Jon Smythe" },
    ]);

    expect(result.results[0]).toEqual({
      draftId,
      ok: false,
      error: "This dictionary entry could not be saved. Try again.",
    });
    expect(errorLog).toHaveBeenCalledWith(
      "Failed saving dictionary teaching entry",
      expect.objectContaining({
        guildId: "guild-1",
        draftId,
        error: expect.any(Error),
      }),
    );
  });

  test("rejects observed-form conflicts within one approval batch", async () => {
    const token = "82700000-0000-4000-8000-000000000001";
    const firstDraftId = "82700000-0000-4000-8000-000000000002";
    const secondDraftId = "82700000-0000-4000-8000-000000000003";
    storeSettingsDrafts(
      token,
      {
        draftId: firstDraftId,
        preferredTerm: "Apollo",
        observedForms: ["A polo"],
        action: "create",
      },
      {
        draftId: secondDraftId,
        preferredTerm: "A polo",
        action: "create",
      },
    );

    const result = await commitTeaching(token, [
      {
        draftId: firstDraftId,
        preferredTerm: "Apollo",
        observedForms: ["A polo"],
      },
      {
        draftId: secondDraftId,
        preferredTerm: "A polo",
        observedForms: [],
      },
    ]);

    expect(result.results).toHaveLength(2);
    expect(result.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          draftId: firstDraftId,
          ok: false,
          error: expect.stringContaining("same approval batch"),
        }),
        expect.objectContaining({
          draftId: secondDraftId,
          ok: false,
          error: expect.stringContaining("same approval batch"),
        }),
      ]),
    );
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries).toEqual([]);
    expect(tokenStore.deleteDraft).not.toHaveBeenCalled();
  });

  test("rejects an update when the reviewed entry changed after preview", async () => {
    const reviewed = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      definition: "Reviewed description",
      userId: getMockUser().id,
    });
    const current = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      definition: "Concurrent admin edit",
      userId: "other-admin",
    });
    const token = "83000000-0000-4000-8000-000000000001";
    const draftId = "83000000-0000-4000-8000-000000000002";
    storeSettingsDrafts(token, {
      draftId,
      preferredTerm: "Apollo",
      description: "Reviewed description",
      action: "update",
      existingEntry: { ...reviewed, updatedAt: "2000-01-01T00:00:00.000Z" },
    });

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Apollo",
        description: "Stale reviewer overwrite",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("changed after the proposal"),
    });
    const list = await buildDictionaryCaller().dictionary.list({
      serverId: "guild-1",
    });
    expect(list.entries).toEqual([current]);
    expect(tokenStore.deleteDraft).not.toHaveBeenCalled();
  });

  test("rejects an update when the reviewed entry was deleted", async () => {
    const reviewed = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      definition: "Reviewed description",
      userId: getMockUser().id,
    });
    await buildDictionaryCaller().dictionary.remove({
      serverId: "guild-1",
      term: "Apollo",
    });
    const token = "84000000-0000-4000-8000-000000000001";
    const draftId = "84000000-0000-4000-8000-000000000002";
    storeSettingsDrafts(token, {
      draftId,
      preferredTerm: "Apollo",
      description: reviewed.definition,
      action: "update",
      existingEntry: reviewed,
    });

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Apollo",
        description: "Would recreate the deleted entry",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("was deleted after the proposal"),
    });
    expect(
      await dictionaryService.listDictionaryEntriesService("guild-1"),
    ).toEqual([]);
    expect(tokenStore.deleteDraft).not.toHaveBeenCalled();
  });

  test("clears an existing description when the reviewer submits an empty value", async () => {
    const existing = await buildDictionaryCaller().dictionary.upsert({
      serverId: "guild-1",
      term: "Apollo",
      definition: "Existing project",
    });
    const token = "90000000-0000-4000-8000-000000000001";
    const draftId = "90000000-0000-4000-8000-000000000002";
    storeSettingsDrafts(token, {
      draftId,
      preferredTerm: existing.entry.term,
      description: existing.entry.definition,
      action: "update",
      existingEntry: existing.entry,
    });

    const result = await commitTeaching(token, [
      { draftId, preferredTerm: "Apollo", description: "" },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: true,
      entry: { term: "Apollo", definition: undefined },
    });
  });

  test("does not count preserved stored observed forms as reviewer edits", async () => {
    const existing = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      definition: "Existing project",
      observedForms: ["A polo"],
      userId: getMockUser().id,
    });
    jest.mocked(captureEvent).mockClear();
    const token = "91000000-0000-4000-8000-000000000001";
    const draftId = "91000000-0000-4000-8000-000000000002";
    storeProjectUpdate(token, draftId, existing);

    await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Apollo",
        observedForms: [],
        description: "Existing project",
      },
    ]);

    expect(captureEvent).toHaveBeenCalledWith(
      "dictionary_teaching_committed",
      expect.objectContaining({
        properties: expect.objectContaining({ edited_draft_count: 0 }),
      }),
    );
  });

  test("rechecks preserved observed forms against concurrent entries", async () => {
    const existing = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      definition: "Existing project",
      observedForms: ["A polo"],
      userId: getMockUser().id,
    });
    const token = "91500000-0000-4000-8000-000000000001";
    const draftId = "91500000-0000-4000-8000-000000000002";
    storeProjectUpdate(token, draftId, existing);
    const store = getMockStore();
    store.dictionaryEntriesByGuild.set("guild-1", [
      existing,
      {
        guildId: "guild-1",
        termKey: "a polo",
        term: "A polo",
        createdAt: "2025-01-01T00:00:00.000Z",
        createdBy: "other-admin",
        updatedAt: "2025-01-01T00:00:00.000Z",
        updatedBy: "other-admin",
      },
    ]);
    store.dictionaryRevisionByGuild.set(
      "guild-1",
      (store.dictionaryRevisionByGuild.get("guild-1") ?? 0) + 1,
    );

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Apollo",
        observedForms: [],
        description: "Existing project",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("conflicts with another entry"),
    });
  });

  test("rejects a new observed form when an entry is at capacity", async () => {
    const existing = await dictionaryService.upsertDictionaryEntryService({
      guildId: "guild-1",
      term: "Apollo",
      definition: "Existing project",
      observedForms: [
        "Old one",
        "Old two",
        "Old three",
        "Old four",
        "Old five",
      ],
      userId: getMockUser().id,
    });
    const token = "92000000-0000-4000-8000-000000000001";
    const draftId = "92000000-0000-4000-8000-000000000002";
    storeProjectUpdate(token, draftId, existing, ["New form"]);

    const result = await commitTeaching(token, [
      {
        draftId,
        preferredTerm: "Apollo",
        observedForms: ["New form"],
        description: "Existing project",
      },
    ]);

    expect(result.results[0]).toMatchObject({
      ok: false,
      error: expect.stringContaining("maximum 5 observed forms"),
    });
    expect(
      (await dictionaryService.listDictionaryEntriesService("guild-1"))[0]
        .observedForms,
    ).toEqual(["Old one", "Old two", "Old three", "Old four", "Old five"]);
  });
});
