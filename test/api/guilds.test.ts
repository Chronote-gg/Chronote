/** @jest-environment node */

import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import express from "express";
import {
  listenApiServer,
  closeServer,
  requestJson,
} from "../../src/testSupport/apiServer";
import { SERVER_CONTEXT_KEYS } from "../../src/config/keys";
import {
  clearConfigOverrideForScope,
  setConfigOverrideForScope,
} from "../../src/services/configOverridesService";
import { registerGuildRoutes } from "../../src/api/guilds";
import {
  ensureBotInGuild,
  ensureManageGuildWithUserToken,
} from "../../src/services/guildAccessService";
import { listGuildChannelsCached } from "../../src/services/discordCacheService";

jest.mock("../../src/services/configOverridesService", () => ({
  setConfigOverrideForScope: jest.fn(),
  clearConfigOverrideForScope: jest.fn(),
}));

jest.mock("../../src/services/guildAccessService", () => ({
  ensureBotInGuild: jest.fn(),
  ensureManageGuildWithUserToken: jest.fn(),
}));

jest.mock("../../src/services/discordCacheService", () => ({
  listBotGuildsCached: jest.fn(),
  listGuildChannelsCached: jest.fn(),
  listUserGuildsCached: jest.fn(),
}));

const mockedEnsureBotInGuild = jest.mocked(ensureBotInGuild);
const mockedEnsureManageGuild = jest.mocked(ensureManageGuildWithUserToken);
const mockedListGuildChannels = jest.mocked(listGuildChannelsCached);

const createServer = () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as { isAuthenticated?: () => boolean }).isAuthenticated = () => true;
    req.user = { id: "user-1", accessToken: "token" };
    req.session = {} as never;
    next();
  });
  registerGuildRoutes(app);
  return listenApiServer(app);
};

const postContext = async (updates: Record<string, unknown>) => {
  const { server, baseUrl } = createServer();
  try {
    const response = await fetch(`${baseUrl}/api/guilds/guild-1/context`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    await closeServer(server);
  }
};

describe("guild REST routes", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    mockedEnsureBotInGuild.mockResolvedValue(true);
    mockedListGuildChannels.mockResolvedValue([
      { id: "voice-1", name: "Voice", type: 2, position: 2 },
      { id: "text-1", name: "Text", type: 0, position: 1 },
    ]);
  });

  test("requires Manage Server for the legacy channel list route", async () => {
    mockedEnsureManageGuild.mockResolvedValue(false);
    const { server, baseUrl } = createServer();
    try {
      const response = await requestJson(
        `${baseUrl}/api/guilds/guild-1/channels`,
      );

      expect(response.statusCode).toBe(403);
      expect(JSON.parse(response.body)).toEqual({
        error: "Manage Guild required",
      });
      expect(mockedListGuildChannels).not.toHaveBeenCalled();
    } finally {
      await closeServer(server);
    }
  });

  test("returns channels to users with Manage Server", async () => {
    mockedEnsureManageGuild.mockResolvedValue(true);
    const { server, baseUrl } = createServer();
    try {
      const response = await requestJson(
        `${baseUrl}/api/guilds/guild-1/channels`,
      );

      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({
        voiceChannels: [{ id: "voice-1", name: "Voice" }],
        textChannels: [{ id: "text-1", name: "Text" }],
      });
    } finally {
      await closeServer(server);
    }
  });

  test("checks Manage Guild before looking up the bot or applying context updates", async () => {
    mockedEnsureManageGuild.mockResolvedValue(false);
    await expect(postContext({ context: "notes" })).resolves.toEqual({
      status: 403,
      body: { error: "Manage Guild required" },
    });
    expect(mockedEnsureBotInGuild).not.toHaveBeenCalled();
    expect(setConfigOverrideForScope).not.toHaveBeenCalled();
    expect(clearConfigOverrideForScope).not.toHaveBeenCalled();
  });

  test("does not update context while the bot is absent", async () => {
    mockedEnsureManageGuild.mockResolvedValue(true);
    mockedEnsureBotInGuild.mockResolvedValue(false);
    await expect(postContext({ context: "notes" })).resolves.toEqual({
      status: 400,
      body: { error: "Bot is not in that guild" },
    });
    expect(setConfigOverrideForScope).not.toHaveBeenCalled();
    expect(clearConfigOverrideForScope).not.toHaveBeenCalled();
  });

  test("rejects an empty context update without clearing overrides", async () => {
    mockedEnsureManageGuild.mockResolvedValue(true);
    await expect(postContext({})).resolves.toEqual({
      status: 400,
      body: { error: "No updates provided" },
    });
    expect(setConfigOverrideForScope).not.toHaveBeenCalled();
    expect(clearConfigOverrideForScope).not.toHaveBeenCalled();
  });

  test("trims instructions, clears the channel and normalizes tags in request order", async () => {
    mockedEnsureManageGuild.mockResolvedValue(true);
    await expect(
      postContext({
        context: "  Weekly notes  ",
        defaultNotesChannelId: null,
        defaultTags: [" review ", "review", "", "meeting"],
      }),
    ).resolves.toEqual({ status: 200, body: { ok: true } });

    const scope = { scope: "server", guildId: "guild-1" };
    const set = jest.mocked(setConfigOverrideForScope);
    const clear = jest.mocked(clearConfigOverrideForScope);
    expect(set.mock.calls).toEqual([
      [scope, SERVER_CONTEXT_KEYS.context, "Weekly notes", "user-1"],
      [scope, SERVER_CONTEXT_KEYS.defaultTags, "review, meeting", "user-1"],
    ]);
    expect(clear.mock.calls).toEqual([
      [scope, SERVER_CONTEXT_KEYS.defaultNotesChannelId],
    ]);
    const [instructions, tags] = set.mock.invocationCallOrder;
    const [channel] = clear.mock.invocationCallOrder;
    expect(instructions).toBeLessThan(channel);
    expect(channel).toBeLessThan(tags);
  });

  test("clears blank context and tags while leaving omitted settings alone", async () => {
    mockedEnsureManageGuild.mockResolvedValue(true);
    await expect(
      postContext({ context: "   ", defaultTags: [" "] }),
    ).resolves.toEqual({
      status: 200,
      body: { ok: true },
    });
    const scope = { scope: "server", guildId: "guild-1" };
    expect(jest.mocked(clearConfigOverrideForScope).mock.calls).toEqual([
      [scope, SERVER_CONTEXT_KEYS.context],
      [scope, SERVER_CONTEXT_KEYS.defaultTags],
    ]);
    expect(setConfigOverrideForScope).not.toHaveBeenCalled();
  });
});
