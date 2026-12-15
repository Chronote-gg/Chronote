/** @jest-environment node */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { createTRPCClient, httpLink } from "@trpc/client";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { appRouter } from "../../src/trpc/router";
import { getMockUser } from "../../src/repositories/mockStore";
import * as membership from "../../src/services/guildAccessService";
import * as channels from "../../src/services/discordPermissionsService";
import * as sharing from "../../src/services/meetingShareManagement";
import * as artifacts from "../../src/services/meetingArtifactAccessService";
import * as ask from "../../src/services/askSettings";
import * as questions from "../../src/services/askService";
import * as prompts from "../../src/services/langfusePromptService";
import * as ai from "../../src/services/openaiTextService";
import * as summaries from "../../src/services/meetingSummaryService";
import { expectSuccess, readJson } from "../fixtures/desktopApi";
import {
  useActions,
  guildFixture,
  fixtureMeeting,
  guild,
  personal,
} from "../fixtures/desktopActions";
import type {
  ActionRequests,
  AskThread,
  AskProgress,
  CorrectionPreview,
  PersonalRecipients,
  ServerLink,
} from "../../src/types/desktopActions";

const viewerId = "234567";
const forbidden = { data: { code: "FORBIDDEN" } };
const missing = { data: { code: "NOT_FOUND" } };

describe("Desktop changes seen through the portal", () => {
  const { app, origin, approve, post } = useActions();
  const { serverId } = guild;
  let token: string;
  beforeEach(async () => {
    guildFixture();
    token = await approve(
      "meetings:read ask:write ask_shares:write meeting_shares:write notes_corrections:write",
    );
    jest.spyOn(membership, "ensureUserInGuild").mockResolvedValue(true);
    jest
      .spyOn(membership, "ensureManageGuildWithUserToken")
      .mockResolvedValue(false);
    jest
      .spyOn(sharing, "resolveMeetingSharePolicy")
      .mockResolvedValue({ meetingSharingPolicy: "public" });
    app().use(
      "/trpc",
      createExpressMiddleware({
        router: appRouter,
        createContext: ({ req, res }) => ({
          req,
          res,
          user: req.headers["x-fixture-viewer"]
            ? { ...getMockUser(), id: viewerId }
            : null,
        }),
      }),
    );
  });

  function portal(signedIn = true) {
    return createTRPCClient<typeof appRouter>({
      links: [
        httpLink({
          url: origin() + "/trpc",
          headers: signedIn ? { "x-fixture-viewer": "member" } : {},
        }),
      ],
    });
  }
  async function send<T>(
    route: keyof ActionRequests,
    request: ActionRequests[keyof ActionRequests],
  ) {
    const result = await post(route, request, token);
    await expectSuccess(result);
    return readJson<T>(result);
  }
  async function serverLink(input: ActionRequests["sharing"]) {
    const result = await send<ServerLink>("sharing", input);
    if (!result.shareId) throw Error("A link was expected");
    return { serverId, shareId: result.shareId };
  }
  test("server links require sign-in and channel access, and rotation invalidates the previous URL", async () => {
    const allowed = jest
      .spyOn(channels, "ensureUserCanViewChannel")
      .mockResolvedValue(false);
    const first = await serverLink({
      kind: "visibility",
      ...guild,
      accessVersion: 0,
      expectedShareId: null,
      visibility: "server",
      acknowledgePublic: false,
    });
    const member = portal().meetingShares;
    const guest = portal(false).meetingShares;
    await expect(guest.getSharedMeeting.query(first)).rejects.toMatchObject({
      data: { code: "UNAUTHORIZED" },
    });
    await expect(guest.getPublicMeeting.query(first)).rejects.toMatchObject(
      missing,
    );
    await expect(member.getSharedMeeting.query(first)).rejects.toMatchObject(
      forbidden,
    );
    allowed.mockResolvedValue(true);
    await expect(member.getSharedMeeting.query(first)).resolves.toMatchObject({
      meeting: { title: "Planning" },
    });
    const second = await serverLink({
      ...guild,
      kind: "rotate",
      accessVersion: 0,
      expectedShareId: first.shareId,
    });
    await expect(member.getSharedMeeting.query(first)).rejects.toMatchObject(
      missing,
    );
    await expect(member.getSharedMeeting.query(second)).resolves.toMatchObject({
      share: { visibility: "server" },
    });
    jest.mocked(membership.ensureUserInGuild).mockResolvedValue(false);
    await expect(member.getSharedMeeting.query(second)).rejects.toMatchObject(
      forbidden,
    );
  });

  test("a public link follows the transcript policy and immediately stops resolving after revocation", async () => {
    guildFixture({
      transcriptS3Key: "test-transcript",
      audioS3Key: "test-audio",
    });
    jest.spyOn(artifacts, "resolveMeetingArtifactAccess").mockResolvedValue({
      transcriptAccessEnabled: false,
      audioAccessEnabled: false,
    });
    const publish = {
      kind: "visibility",
      ...guild,
      accessVersion: 0,
      acknowledgePublic: true,
    } as const;
    const key = await serverLink({
      ...publish,
      visibility: "public",
      expectedShareId: null,
    });
    const guest = portal(false).meetingShares;
    const result = await guest.getPublicMeeting.query(key);
    expect(result.meeting).toMatchObject({
      notes: expect.stringContaining("Meet at noon."),
      transcript: "",
      transcriptAccessEnabled: false,
    });
    expect(JSON.stringify(result)).not.toMatch(/test-transcript|test-audio/);
    await send("sharing", {
      ...publish,
      visibility: "private",
      expectedShareId: key.shareId,
    });
    await expect(guest.getPublicMeeting.query(key)).rejects.toMatchObject(
      missing,
    );
  });

  test("a personal recipient sees only applied corrections and loses access when removed", async () => {
    fixtureMeeting();
    const details = () =>
      portal().meetings.detail.query({
        serverId: personal.serverId,
        meetingId: personal.id,
      });
    const { revision } = await send<PersonalRecipients>("sharing", {
      ...personal,
      kind: "read",
    });
    await expect(details()).rejects.toMatchObject(forbidden);
    const grant = { ...personal, kind: "grants" as const, guildIds: [] };
    const saved = await send<PersonalRecipients>("sharing", {
      ...grant,
      revision,
      userIds: [viewerId],
    });
    jest
      .spyOn(prompts, "getLangfuseChatPrompt")
      .mockResolvedValue({ messages: [], source: "fallback" });
    jest
      .spyOn(ai, "generateOpenAIText")
      .mockResolvedValue("## Decisions\n\nMeet on Wednesday.");
    jest
      .spyOn(summaries, "generateMeetingSummaries")
      .mockResolvedValue({ summarySentence: "Wednesday meeting." });
    const review = await send<CorrectionPreview>("corrections", {
      kind: "suggest",
      ...personal,
      notesVersion: 1,
      suggestion: "Correct the day.",
    });
    if (!review.changed) throw Error("Expected a proposal");
    expect((await details()).meeting).toMatchObject({
      notesVersion: 1,
      notes: expect.stringContaining("Meet at noon."),
      personalShareManageable: false,
    });
    await send("corrections", {
      ...personal,
      kind: "apply",
      proposalId: review.proposalId,
    });
    expect((await details()).meeting).toMatchObject({
      notesVersion: 2,
      notes: review.proposed,
    });
    await send("sharing", { ...grant, revision: saved.revision, userIds: [] });
    await expect(details()).rejects.toMatchObject(forbidden);
  });

  test("the same Ask answer moves from private to server to public and back to private", async () => {
    jest.spyOn(ask, "resolveAskSettings").mockResolvedValue({
      askMembersEnabled: true,
      agentEnabled: false,
      searchEnabled: true,
      askSharingPolicy: "public",
    });
    const text = "The meeting starts at noon.";
    jest
      .spyOn(questions, "answerQuestionService")
      .mockResolvedValue({ answer: text, sourceMeetingIds: [guild.id] });
    const ref = { serverId, conversationId: randomUUID() };
    const reply = await send<AskProgress>("ask", {
      ...ref,
      kind: "start",
      requestId: randomUUID(),
      contextMeetingIds: [guild.id],
      continuation: false,
      question: "When do we meet?",
    });
    if (!reply.conversation) throw Error("Expected a completed conversation");
    const edit = (
      { updatedAt }: AskThread,
      visibility: AskThread["visibility"],
    ) =>
      send<AskThread>("chats", {
        kind: "shareChat",
        ...ref,
        updatedAt,
        visibility,
        acknowledgePublic: visibility === "public",
      });
    const shared = () => portal().ask.getSharedConversation.query(ref);
    const published = () => portal(false).ask.getPublicConversation.query(ref);
    await expect(shared()).rejects.toMatchObject(missing);
    const server = await edit(reply.conversation, "server");
    expect((await shared()).messages.at(-1)?.text).toBe(text);
    await expect(published()).rejects.toMatchObject(missing);
    const everyone = await edit(server, "public");
    expect((await published()).messages.at(-1)?.text).toBe(text);
    await edit(everyone, "private");
    await expect(published()).rejects.toMatchObject(missing);
    await expect(shared()).rejects.toMatchObject(missing);
  });
});
