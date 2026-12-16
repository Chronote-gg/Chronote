/** @jest-environment node */
import express from "express";
import { SERVER_CONTEXT_KEYS as keys } from "../../src/config/keys";
import { getMockUser } from "../../src/repositories/mockStore";
import {
  ensureBotInGuild,
  ensureManageGuildWithUserToken,
} from "../../src/services/guildAccessService";
import {
  clearConfigOverrideForScope,
  setConfigOverrideForScope,
} from "../../src/services/configOverridesService";
import { contextRouter } from "../../src/trpc/routers/context";

jest.mock("../../src/services/guildAccessService", () => ({
  ensureBotInGuild: jest.fn(),
  ensureManageGuildWithUserToken: jest.fn(),
}));
jest.mock("../../src/services/configOverridesService", () => ({
  clearConfigOverrideForScope: jest.fn(),
  setConfigOverrideForScope: jest.fn(),
}));

const serverId = "context-guild";
const scope = { scope: "server", guildId: serverId };
function caller() {
  const app = express();
  return contextRouter.createCaller({
    req: Object.assign(app.request, { session: {} }),
    res: app.response,
    user: getMockUser(),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(ensureBotInGuild).mockResolvedValue(true);
  jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(true);
});

test("context.set writes supplied settings in order and preserves false", async () => {
  const actor = getMockUser().id;
  await expect(
    caller().set({
      serverId,
      context: "  Agenda  ",
      defaultNotesChannelId: "notes",
      defaultTags: ["one", "", " one", "two "],
      liveVoiceEnabled: true,
      liveVoiceCommandsEnabled: false,
      liveVoiceTtsVoice: "voice",
      chatTtsEnabled: false,
      chatTtsVoice: "chat",
      askMembersEnabled: false,
      askSharingPolicy: "off",
    }),
  ).resolves.toEqual({ ok: true });

  expect(jest.mocked(setConfigOverrideForScope).mock.calls).toEqual([
    [scope, keys.context, "Agenda", actor],
    [scope, keys.defaultNotesChannelId, "notes", actor],
    [scope, keys.defaultTags, "one, two", actor],
    [scope, keys.liveVoiceEnabled, true, actor],
    [scope, keys.liveVoiceCommandsEnabled, false, actor],
    [scope, keys.liveVoiceTtsVoice, "voice", actor],
    [scope, keys.chatTtsEnabled, false, actor],
    [scope, keys.chatTtsVoice, "chat", actor],
    [scope, keys.askMembersEnabled, false, actor],
    [scope, keys.askSharingPolicy, "off", actor],
  ]);
  expect(clearConfigOverrideForScope).not.toHaveBeenCalled();
});

test("context.set clears explicit empty overrides and leaves omitted values alone", async () => {
  await caller().set({
    serverId,
    context: "   ",
    defaultNotesChannelId: null,
    defaultTags: ["", " "],
    liveVoiceTtsVoice: "",
    chatTtsVoice: null,
  });

  expect(jest.mocked(clearConfigOverrideForScope).mock.calls).toEqual([
    [scope, keys.context],
    [scope, keys.defaultNotesChannelId],
    [scope, keys.defaultTags],
    [scope, keys.liveVoiceTtsVoice],
    [scope, keys.chatTtsVoice],
  ]);
  expect(setConfigOverrideForScope).not.toHaveBeenCalled();
});

test.each([
  {
    reason: "missing Manage Guild",
    manager: false,
    bot: true,
    code: "FORBIDDEN",
  },
  { reason: "absent bot", manager: true, bot: false, code: "BAD_REQUEST" },
])(
  "context.set rejects $reason before changing overrides",
  async ({ manager, bot, code }) => {
    jest.mocked(ensureManageGuildWithUserToken).mockResolvedValue(manager);
    jest.mocked(ensureBotInGuild).mockResolvedValue(bot);
    await expect(
      caller().set({ serverId, context: "update", chatTtsVoice: null }),
    ).rejects.toMatchObject({ code });
    expect(ensureBotInGuild).toHaveBeenCalledTimes(manager ? 1 : 0);
    expect(setConfigOverrideForScope).not.toHaveBeenCalled();
    expect(clearConfigOverrideForScope).not.toHaveBeenCalled();
  },
);
