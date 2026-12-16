/** @jest-environment node */
import { expectSdkAbort, heldSdkRequest } from "../fixtures/sdkAbort";
jest.mock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
import { NodeHttpHandler } from "@smithy/node-http-handler";
import { fetchChannelContext } from "../../src/services/channelContextService";
import { resolveConfigSnapshot } from "../../src/services/unifiedConfigService";
import {
  listRecentMeetingsForChannelService,
  listRecentMeetingsForGuildService,
} from "../../src/services/meetingHistoryService";

jest.mock("../../src/services/configService", () => {
  const actual = jest.requireActual("../../src/services/configService");
  return {
    ...actual,
    config: {
      ...actual.config,
      mock: { ...actual.config.mock, enabled: false },
      database: { ...actual.config.database, useLocalDynamoDB: true },
    },
  };
});

const reads: Array<[string, (signal: AbortSignal) => Promise<unknown>]> = [
  [
    "server config scope",
    (signal) =>
      resolveConfigSnapshot(
        { guildId: "generated-guild" },
        { signal, strict: true },
      ),
  ],
  [
    "channel context scope",
    (signal) =>
      fetchChannelContext("generated-guild", "generated-channel", signal),
  ],
  [
    "channel memory history",
    (signal) =>
      listRecentMeetingsForChannelService(
        "generated-guild",
        "generated-channel",
        2,
        signal,
      ),
  ],
  [
    "guild summary history",
    (signal) =>
      listRecentMeetingsForGuildService("generated-guild", 2, { signal }),
  ],
];
test.each(reads)(
  "%s cancellation settles its actual SDK request",
  async (_name, read) => {
    const request = heldSdkRequest();
    const controller = new AbortController();
    const handler = jest
      .spyOn(NodeHttpHandler.prototype, "handle")
      .mockImplementation(async (_request, options) => {
        expect(options?.abortSignal).toBe(controller.signal);
        return request.waitForAbort(options!.abortSignal!);
      });
    try {
      const task = read(controller.signal);
      await expectSdkAbort({ task, started: request.started, controller });
      expect(request.state.settled).toBe(true);
      expect(request.state.watchdogFired).toBe(false);
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      handler.mockRestore();
    }
  },
);
