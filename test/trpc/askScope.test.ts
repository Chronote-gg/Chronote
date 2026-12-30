/** @jest-environment node */
import { CONFIG_KEYS } from "../../src/config/keys";
import { getMeetingHistoryRepository } from "../../src/repositories/meetingHistoryRepository";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { resolveAskPrincipal } from "../../src/services/askAccessService";
import { config } from "../../src/services/configService";
import { setConfigOverrideForScope } from "../../src/services/configOverridesService";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { currentMember } from "../../src/testSupport/meetingReader";
import { ALL_MEETINGS, askMeetingKey } from "../../src/types/ask";
import { buildPersonalMeetingGuildId } from "../../src/utils/meetingOwnership";
import { buildCaller } from "../utils/trpcCaller";

jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));

const memberAccess = (guildId: string, enabled: boolean) =>
  setConfigOverrideForScope(
    { scope: "server", guildId },
    CONFIG_KEYS.ask.membersEnabled,
    enabled,
    "manager",
  );

beforeEach(() => {
  config.mock.enabled = true;
  resetMockStore();
  jest
    .mocked(readGuildPrincipal)
    .mockReset()
    .mockResolvedValue(currentMember());
});

async function setupSources() {
  const { user, userGuilds, meetingHistoryByGuild } = getMockStore();
  const [first, second] = userGuilds;
  const template = meetingHistoryByGuild.get(first.id)![0];
  const sharedFields = {
    ...template,
    additionalReaderIds: [user.id],
    archivedAt: undefined,
  };
  meetingHistoryByGuild.clear();
  const a = {
    ...sharedFields,
    guildId: first.id,
    meetingName: "First source",
    attendees: ["Example A"],
  };
  const b = {
    ...sharedFields,
    guildId: second.id,
    meetingName: "Second source",
    attendees: ["Example B"],
  };
  const personal = {
    ...sharedFields,
    guildId: buildPersonalMeetingGuildId(user.id),
    meetingName: "Personal source",
    ownerUserId: user.id,
    ownershipScope: "personal" as const,
    attendees: ["Example C"],
  };
  for (const meeting of [a, b, personal])
    meetingHistoryByGuild.set(meeting.guildId, [meeting]);
  await memberAccess(first.id, true);
  await memberAccess(second.id, true);
  const id = template.channelId_timestamp;
  return {
    user,
    a,
    b,
    personal,
    refs: [a, b, personal].map((row) => ({ serverId: row.guildId, id })),
  };
}

test("the starting picker discovers only its three rows and preserves recency order", async () => {
  const { a } = await setupSources();
  const { meetingHistoryByGuild } = getMockStore();
  meetingHistoryByGuild.clear();
  const rows = Array.from({ length: 10 }, (_, i) => {
    const timestamp = new Date(Date.now() - i * 60_000).toISOString();
    return {
      ...a,
      timestamp,
      channelId_timestamp: `${a.channelId}#${timestamp}`,
      meetingName: `Meeting ${i}`,
    };
  });
  meetingHistoryByGuild.set(a.guildId, rows);
  const read = jest.spyOn(getMeetingHistoryRepository(), "get");
  const verify = jest.spyOn(getMeetingHistoryRepository(), "getStrong");
  try {
    const page = await buildCaller().ask.startingContext({});
    expect(page.meetings.map((row) => row.id)).toEqual(
      rows.slice(0, 3).map((row) => row.channelId_timestamp),
    );
    expect(read).toHaveBeenCalledTimes(3);
    expect(verify).toHaveBeenCalledTimes(6);
  } finally {
    verify.mockRestore();
    read.mockRestore();
  }
});

test("the picker and references recheck permission after discovery and before delivery", async () => {
  const { a } = await setupSources();
  const { ask } = buildCaller();
  let checks = 0;
  jest
    .mocked(readGuildPrincipal)
    .mockImplementation(async ({ guildId }) =>
      guildId === a.guildId && ++checks === 3 ? false : currentMember(),
    );
  const page = await ask.startingContext({});
  expect(page.meetings.some((row) => row.serverId === a.guildId)).toBe(false);
  expect(checks).toBe(3);
  checks = 0;
  jest
    .mocked(readGuildPrincipal)
    .mockImplementation(async ({ guildId }) =>
      guildId === a.guildId && ++checks === 2 ? false : currentMember(),
    );
  const { people } = await ask.references({});
  expect(people).not.toContain("Example A");
  expect(people).toContain("Example B");
  expect(checks).toBe(2);
});

test("an unscoped Ask only discovers servers the current reader can use and personal meetings", async () => {
  const { user, a, b, personal, refs } = await setupSources();
  const { ask } = buildCaller();
  await expect(ask.settings({})).resolves.toMatchObject({
    askSharingPolicy: "off",
  });
  await expect(
    resolveAskPrincipal(user.id, ALL_MEETINGS),
  ).resolves.toMatchObject({
    userId: user.id,
    scope: { kind: "all" },
    serverIds: expect.arrayContaining([a.guildId, b.guildId]),
  });
  const context = await ask.startingContext({});
  expect(context.meetings.map((item) => item.serverId).sort()).toEqual(
    [a.guildId, b.guildId, personal.guildId].sort(),
  );
  await expect(ask.contextAccess({ meetingIds: refs })).resolves.toEqual(
    refs.map(askMeetingKey),
  );
  await memberAccess(b.guildId, false);
  const narrowed = await ask.startingContext({});
  expect(narrowed.meetings.map((item) => item.serverId).sort()).toEqual(
    [a.guildId, personal.guildId].sort(),
  );
  await expect(ask.contextAccess({ meetingIds: refs })).resolves.toEqual([
    askMeetingKey(refs[0]),
    askMeetingKey(refs[2]),
  ]);
  await expect(
    ask.startingContext({ serverId: b.guildId }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  const { people } = await ask.references({});
  expect(people).toEqual(expect.arrayContaining(["Example A", "Example C"]));
  expect(people).not.toContain("Example B");
  jest
    .mocked(readGuildPrincipal)
    .mockResolvedValue(currentMember("guild_administrator"));
  await expect(ask.contextAccess({ meetingIds: refs })).resolves.toEqual(
    refs.map(askMeetingKey),
  );
});

test("an untitled meeting keeps its channel label when switching to one server", async () => {
  const { a } = await setupSources();
  a.meetingName = "";
  a.summaryLabel = undefined;
  a.summarySentence = undefined;
  const { ask } = buildCaller();
  const account = await ask.startingContext({});
  const filtered = await ask.startingContext({ serverId: a.guildId });
  const title = account.meetings.find(
    (row) => row.serverId === a.guildId,
  )?.title;
  expect(title).toMatch(/^Meeting in .+/);
  expect(filtered.meetings).toHaveLength(1);
  expect(filtered.meetings[0].title).toBe(title);
});

test("losing every server still allows a personal meeting without a server filter", async () => {
  const { personal, refs } = await setupSources();
  jest.mocked(readGuildPrincipal).mockResolvedValue(false);
  const { ask } = buildCaller();
  const context = await ask.startingContext({});
  expect(context.meetings.map((item) => item.serverId)).toEqual([
    personal.guildId,
  ]);
  await expect(ask.contextAccess({ meetingIds: refs })).resolves.toEqual([
    askMeetingKey(refs[2]),
  ]);
  personal.archivedAt = new Date().toISOString();
  await expect(ask.contextAccess({ meetingIds: refs })).resolves.toEqual([]);
  personal.archivedAt = undefined;
  personal.ownerUserId = "another-user";
  await expect(ask.contextAccess({ meetingIds: refs })).resolves.toEqual([]);
});

test("private chats have their own history, cannot be shared, and still require sign-in", async () => {
  const { ask } = buildCaller();
  const { conversationId } = await ask.ask({ question: "What did we decide?" });
  const account = await ask.listConversations({});
  expect(account.conversations).toContainEqual(
    expect.objectContaining({ id: conversationId, serverId: ALL_MEETINGS }),
  );
  const serverId = getMockStore().userGuilds[0].id;
  await memberAccess(serverId, true);
  await expect(
    ask.getConversation({ serverId, conversationId }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    ask.listSharedConversations({ serverId: ALL_MEETINGS }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    ask.setVisibility({
      serverId: ALL_MEETINGS,
      conversationId,
      visibility: "server",
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    ask.getPublicConversation({ serverId: ALL_MEETINGS, conversationId }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const other = buildCaller({ ...getMockStore().user, id: "another-user" });
  await expect(
    other.ask.getConversation({ conversationId }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(buildCaller(null).ask.settings({})).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  await expect(buildCaller(null).ask.references({})).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
});

test("invalid or ambiguous selections fail before a question is stored", async () => {
  const { a, refs } = await setupSources();
  const { ask } = buildCaller();
  const question = "Compare decisions";
  const serverId = a.guildId;
  const priorChats = await ask.listConversations({ serverId });
  const priorHistory = await ask.listConversations({});
  await expect(
    ask.ask({ question, contextMeetingIds: [refs[0].id] }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    ask.ask({ question, serverId, contextMeetingIds: [refs[1]] }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    ask.startRun({
      question,
      serverId,
      conversationId: "draft",
      requestId: "send",
      contextMeetingIds: [refs[2]],
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    ask.contextAccess({
      meetingIds: [{ serverId: ALL_MEETINGS, id: refs[0].id }],
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(ask.listConversations({})).resolves.toEqual(priorHistory);
  await expect(ask.listConversations({ serverId })).resolves.toEqual(
    priorChats,
  );
});

test("history merges only my readable chats by last activity and keeps the origin of matching IDs", async () => {
  const { user, a, b } = await setupSources();
  const { ask } = buildCaller();
  const { askConversationsByKey, askMessagesByConversation } = getMockStore();
  const seed = (serverId: string, day: number, owner = user.id) => {
    const updatedAt = new Date(Date.UTC(2025, 0, day)).toISOString();
    const key = `USER#${owner}#GUILD#${serverId}`;
    askConversationsByKey.set(key, [
      {
        id: "same",
        title: "Notes",
        summary: "Summary",
        createdAt: updatedAt,
        updatedAt,
        archivedAt: serverId === b.guildId ? updatedAt : undefined,
      },
    ]);
    return key;
  };
  seed(ALL_MEETINGS, 2);
  const firstKey = seed(a.guildId, 1);
  seed(b.guildId, 3);
  seed(a.guildId, 4, "someone-else");
  const history = async () =>
    (await ask.listConversations({})).conversations.map((row) => row.serverId);
  expect(await history()).toEqual([b.guildId, ALL_MEETINGS, a.guildId]);
  const single = await ask.listConversations({ serverId: b.guildId });
  expect(single.conversations).toMatchObject([
    { serverId: b.guildId, id: "same", archivedAt: expect.any(String) },
  ]);
  await memberAccess(b.guildId, false);
  expect(await history()).toEqual([ALL_MEETINGS, a.guildId]);
  askMessagesByConversation.set(firstKey + "#same", [
    {
      id: "answer",
      role: "chronote",
      text: "Response",
      createdAt: a.timestamp,
      sourceMeetingIds: [a.channelId_timestamp],
    },
  ]);
  expect(await history()).toEqual([ALL_MEETINGS, a.guildId]);
  getMockStore().meetingHistoryByGuild.delete(a.guildId);
  expect(await history()).toEqual([ALL_MEETINGS]);
  askMessagesByConversation.delete(firstKey + "#same");
  jest.mocked(readGuildPrincipal).mockResolvedValue(false);
  expect(await history()).toEqual([ALL_MEETINGS]);
});
