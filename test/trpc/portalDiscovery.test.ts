/** @jest-environment node */
import { resetMockStore, getMockStore } from "../../src/repositories/mockStore";
import { config } from "../../src/services/configService";
import {
  getGuildMemberCached,
  listGuildChannelsCached,
  listGuildRolesCached,
  listUserGuildsCached,
  listBotGuildsCached,
} from "../../src/services/discordCacheService";
import { DiscordApiError } from "../../src/services/discordService";
import { startAskApplicationRun } from "../../src/services/askApplicationService";
import { readGuildPrincipal } from "../../src/services/guildHistoryAuthorityService";
import { listMcpServersForUser } from "../../src/services/mcpMeetingServers";
import { resolvePortalMemberships } from "../../src/services/portalAudienceService";
import {
  portalCandidates,
  createPortalDiscovery,
} from "../../src/services/portalGuildDiscovery";
import { currentMember } from "../../src/testSupport/meetingReader";
import { buildCaller } from "../utils/trpcCaller";

jest.mock("../../src/services/discordCacheService", () => ({
  listBotGuildsCached: jest.fn(),
  listUserGuildsCached: jest.fn(),
  getGuildMemberCached: jest.fn(),
  listGuildChannelsCached: jest.fn(),
  listGuildRolesCached: jest.fn(),
}));
jest.mock("../../src/services/guildHistoryAuthorityService", () => ({
  readGuildPrincipal: jest.fn(),
}));
jest.mock("../../src/services/askApplicationService", () => ({
  startAskApplicationRun: jest.fn(),
}));

beforeEach(() => {
  jest.resetAllMocks();
  config.mock.enabled = true;
  resetMockStore();
  const [first, second] = getMockStore().userGuilds;
  jest.mocked(listUserGuildsCached).mockResolvedValue([first, second]);
  jest
    .mocked(listBotGuildsCached)
    .mockResolvedValue([first, { id: "unrelated", name: "Another server" }]);
  jest.mocked(readGuildPrincipal).mockResolvedValue(currentMember());
});

const question = {
  conversationId: "chat",
  requestId: "request",
  question: "Which day did we choose?",
};
const routes = {
  navigation: () => buildCaller().servers.listEligible(),
  meetings: () =>
    buildCaller().meetings.myList({
      mode: "accessible",
      range: "all",
      limit: 5,
    }),
  history: () => buildCaller().ask.listConversations({}),
  questions: () => buildCaller().ask.startingContext({}),
};

it.each(Object.entries(routes))(
  "%s checks fresh access only for shared Discord servers",
  async (_, query) => {
    await query();
    const { user, userGuilds } = getMockStore();
    expect(listUserGuildsCached).toHaveBeenCalledTimes(1);
    expect(listBotGuildsCached).toHaveBeenCalledTimes(1);
    expect(getGuildMemberCached).not.toHaveBeenCalled();
    const lookups = jest
      .mocked(readGuildPrincipal)
      .mock.calls.map(([input]) => input);
    expect(lookups).toContainEqual(
      expect.objectContaining({ guildId: userGuilds[0].id, userId: user.id }),
    );
    expect(lookups).not.toContainEqual(
      expect.objectContaining({ guildId: "unrelated" }),
    );
  },
);

it("fills free discovery slots behind a slow lookup and preserves server order", async () => {
  const guilds = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    name: "Server",
  }));
  const slow = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  jest.mocked(readGuildPrincipal).mockImplementation(async ({ guildId }) => {
    peak = Math.max(peak, ++active);
    if (guildId === "0") await slow.promise;
    else await Promise.resolve();
    active--;
    if (guildId === "1") return false;
    if (guildId === "6") return null;
    return currentMember();
  });
  const pending = resolvePortalMemberships(guilds, "user");
  await new Promise<void>((resolve) => setImmediate(resolve));
  const started = jest.mocked(readGuildPrincipal).mock.calls.length;
  slow.resolve();
  const memberships = await pending;
  expect(started).toBe(guilds.length);
  expect(peak).toBe(4);
  expect(memberships.map(({ id }) => id)).toEqual([
    "0",
    "2",
    "3",
    "4",
    "5",
    "7",
  ]);
});

it("never grants access based on a cached list or retries a failure by probing every server", async () => {
  jest.mocked(readGuildPrincipal).mockResolvedValue(false);
  await expect(routes.navigation()).resolves.toEqual({ guilds: [] });
  jest
    .mocked(listUserGuildsCached)
    .mockRejectedValueOnce(new DiscordApiError(429, "limited"));
  await expect(routes.history()).rejects.toMatchObject({
    code: "TOO_MANY_REQUESTS",
  });
  jest.mocked(listBotGuildsCached).mockRejectedValueOnce(new Error("offline"));
  await expect(routes.meetings()).rejects.toMatchObject({
    code: "BAD_GATEWAY",
  });
  expect(getGuildMemberCached).not.toHaveBeenCalled();
});

it.each([401, 403])(
  "requests sign-in when Discord rejects the user's server lookup with %i",
  async (status) => {
    jest
      .mocked(listUserGuildsCached)
      .mockRejectedValue(new DiscordApiError(status, "user denied"));
    for (const query of Object.values(routes)) {
      await expect(query()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    await expect(buildCaller().ask.startRun(question)).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      cause: { reason: "DISCORD_GRANT_REQUIRED" },
    });
    expect(startAskApplicationRun).not.toHaveBeenCalled();
    expect(readGuildPrincipal).not.toHaveBeenCalled();
  },
);

it.each([
  [401, "BAD_GATEWAY"],
  [403, "BAD_GATEWAY"],
  [429, "TOO_MANY_REQUESTS"],
  [503, "BAD_GATEWAY"],
])(
  "keeps bot lookup errors (%i) separate from sign-in",
  async (status, code) => {
    jest
      .mocked(listBotGuildsCached)
      .mockRejectedValueOnce(new DiscordApiError(status, "bot unavailable"));
    await expect(routes.navigation()).rejects.toMatchObject({ code });
  },
);

it("lets a later Ask tool retry a failed lookup while sharing concurrent calls and successes", async () => {
  const { user, userGuilds } = getMockStore();
  const guild = userGuilds[0];
  const error = new DiscordApiError(429, "limited");
  const load = jest.fn(async () => [guild]).mockRejectedValueOnce(error);
  const run = createPortalDiscovery(user.id, load);
  const list = () => listMcpServersForUser(user.id);
  await run(async () => {
    const failed = { status: "rejected", reason: error };
    expect(await Promise.allSettled([list(), list()])).toEqual([
      failed,
      failed,
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    await expect(list()).resolves.toEqual([
      expect.objectContaining({ id: guild.id }),
    ]);
    await expect(portalCandidates(user.id)).resolves.toEqual([guild]);
    expect(load).toHaveBeenCalledTimes(2);
  });
  expect(getGuildMemberCached).not.toHaveBeenCalled();
});

it("checks account discovery before launch and shares it with deferred tools without writing the request session", async () => {
  const session = {};
  const caller = buildCaller(undefined, session);
  const afterResponse = Promise.withResolvers<void>();
  let tool: ReturnType<typeof listMcpServersForUser> | undefined;
  jest.mocked(startAskApplicationRun).mockImplementationOnce(async (input) => {
    tool = afterResponse.promise.then(() =>
      listMcpServersForUser(input.userId),
    );
    return {
      ...question,
      runId: "run",
      status: "queued",
      text: "",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    };
  });
  await caller.ask.startRun(question);
  const lookupsBeforeResponse =
    jest.mocked(listUserGuildsCached).mock.calls.length;
  afterResponse.resolve();
  await expect(tool).resolves.toEqual([
    expect.objectContaining({ id: getMockStore().userGuilds[0].id }),
  ]);
  expect(session).toEqual({});
  expect(lookupsBeforeResponse).toBe(1);
  expect(listUserGuildsCached).toHaveBeenCalledTimes(1);
  expect(listBotGuildsCached).toHaveBeenCalledTimes(1);
  expect(readGuildPrincipal).toHaveBeenCalled();
});

it("leaves signed out and account settings requests free of server discovery", async () => {
  await expect(
    buildCaller(null).ask.listConversations({}),
  ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  await buildCaller().ask.settings({});
  expect(listBotGuildsCached).not.toHaveBeenCalled();
  expect(listUserGuildsCached).not.toHaveBeenCalled();
});

it("keeps parallel requests and their deferred lookups isolated, including for the same actor", async () => {
  const requests = ["one", "two"].map((id) => {
    const candidates = [{ id, name: id }];
    const lookup = jest.fn(async () => candidates);
    const run = createPortalDiscovery("actor", lookup);
    return run(async () => {
      await Promise.resolve();
      expect(portalCandidates("someone-else")).toBeUndefined();
      const calls = [
        portalCandidates("actor"),
        run(() => portalCandidates("actor")),
      ];
      expect(await Promise.all(calls)).toEqual([candidates, candidates]);
      expect(lookup).toHaveBeenCalledTimes(1);
    });
  });
  await Promise.all(requests);
  expect(portalCandidates("actor")).toBeUndefined();
});

it("checks both servers when a manager switches channel lists in the same session", async () => {
  const { userGuilds } = getMockStore();
  jest
    .mocked(readGuildPrincipal)
    .mockResolvedValue(currentMember("guild_owner"));
  jest.mocked(listBotGuildsCached).mockResolvedValue(userGuilds);
  jest.mocked(listGuildChannelsCached).mockResolvedValue([]);
  jest.mocked(listGuildRolesCached).mockResolvedValue([]);
  jest.mocked(getGuildMemberCached).mockResolvedValue({ roles: [] });
  const caller = buildCaller();
  for (const guild of userGuilds.slice(0, 2)) {
    await expect(
      caller.servers.channels({ serverId: guild.id }),
    ).resolves.toMatchObject({ voiceChannels: [], textChannels: [] });
  }
  expect(listGuildChannelsCached).toHaveBeenCalledTimes(2);
});
