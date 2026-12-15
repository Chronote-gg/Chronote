/** @jest-environment node */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import {
  useAction,
  fixtureMeeting,
  personal,
  accountId,
} from "../fixtures/desktopActions";
import * as prompts from "../../src/services/langfusePromptService";
import * as ai from "../../src/services/openaiTextService";
import * as summaries from "../../src/services/meetingSummaryService";
import * as storage from "../../src/services/storageService";
import { getMeetingHistoryService } from "../../src/services/meetingHistoryService";

describe("Desktop review and apply", () => {
  const act = useAction("corrections", "notes_corrections:write");
  const suggest = {
    kind: "suggest",
    ...personal,
    notesVersion: 1,
    suggestion: "Move the time to two.",
  };
  const current = () =>
    getMeetingHistoryService(personal.serverId, personal.id);
  const proposed = "## Decisions\n\nMeet at two.";
  const apply = (proposalId: string) =>
    act({ kind: "apply", proposalId, ...personal });
  beforeEach(() => {
    jest
      .spyOn(prompts, "getLangfuseChatPrompt")
      .mockResolvedValue({ messages: [], source: "fallback" });
    jest.spyOn(ai, "generateOpenAIText").mockResolvedValue(proposed);
    jest
      .spyOn(summaries, "generateMeetingSummaries")
      .mockResolvedValue({ summarySentence: "Time changed." });
  });
  test("generating is read-only for notes, approved edits use the real save and cannot be replayed", async () => {
    const before = fixtureMeeting(personal, { transcriptS3Key: "fixture-key" });
    jest.spyOn(storage, "fetchJsonFromS3").mockResolvedValue({
      text: "synthetic passage for internal verification",
    });
    const review = await (await act(suggest)).json();
    expect(review).toEqual({
      changed: true,
      proposalId: expect.any(String),
      proposed,
      diff: expect.stringContaining("Meet at two."),
      expiresAtMs: expect.any(Number),
    });
    expect(review.diff).toContain("Meet at noon.");
    expect(JSON.stringify(review)).not.toContain("synthetic passage");
    expect((await current())?.notes).toEqual(before.notes);
    expect(summaries.generateMeetingSummaries).not.toHaveBeenCalled();
    expect(await (await apply(review.proposalId)).json()).toEqual({
      saved: true,
      delivery: { desiredRevision: 1, status: "unpublished" },
    });
    expect(await current()).toMatchObject({
      notes: proposed,
      notesVersion: 2,
      suggestionsHistory: [
        expect.objectContaining({
          source: "desktop",
          baseNotesVersion: 1,
          resultingNotesVersion: 2,
        }),
      ],
    });
    expect((await apply(review.proposalId)).status).toBe(404);
    expect(summaries.generateMeetingSummaries).toHaveBeenCalledTimes(1);
  });
  test("no change yields no proposal and a provider failure never echoes private details", async () => {
    const meeting = fixtureMeeting();
    jest
      .mocked(ai.generateOpenAIText)
      .mockResolvedValueOnce(meeting.notes ?? "")
      .mockRejectedValueOnce(new Error("provider private details"));
    expect(await (await act(suggest)).json()).toEqual({ changed: false });
    const error = await act(suggest);
    expect(error.status).toBe(503);
    expect(await error.json()).toEqual({ error: "action_unconfirmed" });
    expect((await current())?.notesVersion).toBeUndefined();
  });
  test("declines stale versions before generation and during review", async () => {
    const row = fixtureMeeting();
    expect((await act({ ...suggest, notesVersion: 2 })).status).toBe(409);
    expect(ai.generateOpenAIText).not.toHaveBeenCalled();
    const review = await (await act(suggest)).json();
    const mismatch = await act({
      ...personal,
      id: "wrong",
      kind: "apply",
      proposalId: review.proposalId,
    });
    expect(mismatch.status).toBe(400);
    row.notesVersion = 2;
    row.notes = "Newer edit";
    expect((await apply(review.proposalId)).status).toBe(409);
    expect(summaries.generateMeetingSummaries).not.toHaveBeenCalled();
    expect((await current())?.notes).toEqual("Newer edit");
  });
  test("rechecks access during generation and before applying", async () => {
    const row = fixtureMeeting();
    jest.mocked(ai.generateOpenAIText).mockImplementationOnce(async () => {
      row.accessVersion = 1;
      return proposed;
    });
    expect((await act(suggest)).status).toBe(409);
    const review = await (await act(suggest)).json();
    row.ownerUserId = "another";
    row.accessGrants = [{ targetType: "user", userId: accountId }];
    expect((await apply(review.proposalId)).status).toBe(403);
    expect((await act(suggest)).status).toBe(403);
    expect(summaries.generateMeetingSummaries).not.toHaveBeenCalled();
  });
});
