import { jest } from "@jest/globals";

function queryInvalidation() {
  return { invalidate: jest.fn<(input: unknown) => Promise<void>>() };
}

function conversationUtils() {
  return { ...queryInvalidation(), setData: jest.fn() };
}

export function buildTrpcUtils() {
  return {
    billing: {
      me: { setData: jest.fn() },
      renewal: {
        invalidate: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      },
      change: {
        setData: jest.fn(),
        invalidate: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      },
    },

    ask: {
      listConversations: conversationUtils(),
      listSharedConversations: conversationUtils(),
      getConversation: conversationUtils(),
      getSharedConversation: conversationUtils(),
    },
    meetings: {
      list: queryInvalidation(),
      detail: queryInvalidation(),
    },
    notion: {
      exportStatus: queryInvalidation(),
      automationStatus: queryInvalidation(),
    },
    serviceAccounts: { list: queryInvalidation() },
    servers: { channels: queryInvalidation() },
    context: { get: queryInvalidation() },
    autorecord: { list: queryInvalidation() },
    channelContexts: { list: queryInvalidation() },
    dictionary: { list: queryInvalidation() },
    config: {
      server: queryInvalidation(),
      global: queryInvalidation(),
    },
  };
}

export function resetTrpcUtils(utils: ReturnType<typeof buildTrpcUtils>) {
  for (const query of Object.values(utils.ask)) {
    query.invalidate.mockReset();
    query.invalidate.mockResolvedValue(undefined);
    query.setData.mockReset();
  }
  for (const query of [
    utils.meetings.list,
    utils.meetings.detail,
    utils.notion.exportStatus,
    utils.notion.automationStatus,
    utils.servers.channels,
    utils.context.get,
    utils.autorecord.list,
    utils.channelContexts.list,
    utils.dictionary.list,
    utils.config.server,
    utils.config.global,
  ]) {
    query.invalidate.mockReset();
    query.invalidate.mockResolvedValue(undefined);
  }
}
