import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import {
  getMeetingsForGuildInRange,
  getMeetingUsageForGuildInRange,
  getRecentMeetingsForGuild,
} from "../src/db";
import { listAllMeetingsForGuildService } from "../src/services/meetingHistoryService";
import { config } from "../src/services/configService";

const send = jest.spyOn(DynamoDBClient.prototype, "send");
beforeEach(() => send.mockReset());
afterAll(() => send.mockRestore());

test("history pagination passes the deadline to the SDK and stops after a late page", async () => {
  const controller = new AbortController();
  send.mockImplementationOnce(async () => {
    controller.abort();
    return {
      Items: [],
      LastEvaluatedKey: marshall({ guildId: "guild-1" }),
    } as never;
  });
  const mockEnabled = config.mock.enabled;
  config.mock.enabled = false;
  try {
    await expect(
      listAllMeetingsForGuildService("guild-1", controller.signal),
    ).rejects.toThrow();
  } finally {
    config.mock.enabled = mockEnabled;
  }
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
});

test("an expired deadline starts no history query", async () => {
  await expect(
    getMeetingsForGuildInRange(
      "guild-1",
      "2020",
      "2030",
      undefined,
      AbortSignal.abort(),
    ),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

test("ordinary callers still receive every history page", async () => {
  send.mockResolvedValueOnce({
    Items: [marshall({ meetingId: "first" })],
    LastEvaluatedKey: marshall({ guildId: "guild-1" }),
  } as never);
  send.mockResolvedValueOnce({
    Items: [marshall({ meetingId: "second" })],
  } as never);
  await expect(
    getMeetingsForGuildInRange("guild-1", "2020", "2030"),
  ).resolves.toEqual([{ meetingId: "first" }, { meetingId: "second" }]);
  expect(send).toHaveBeenCalledTimes(2);
});

test.each([
  {
    name: "range",
    read: () => getMeetingsForGuildInRange("guild-1", "2020", "2030", 2),
    filtered: true,
  },
  {
    name: "recent",
    read: () => getRecentMeetingsForGuild("guild-1", 2),
    filtered: true,
  },
  {
    name: "usage range",
    read: () => getMeetingUsageForGuildInRange("guild-1", "2020", "2030", 2),
    filtered: false,
  },
])(
  "$name reads keep paging past filtered stubs to fill the limit",
  async ({ read, filtered }) => {
    send.mockResolvedValueOnce({
      Items: [marshall({ meetingId: "first" })],
      LastEvaluatedKey: marshall({ guildId: "guild-1", meetingId: "first" }),
    } as never);
    send.mockResolvedValueOnce({
      Items: [marshall({ meetingId: "third" })],
      LastEvaluatedKey: marshall({ guildId: "guild-1", meetingId: "third" }),
    } as never);
    await expect(read()).resolves.toEqual([
      { meetingId: "first" },
      { meetingId: "third" },
    ]);
    const inputs = send.mock.calls.map(([command]) => command.input);
    expect(inputs.map((input) => input.Limit)).toEqual([2, 1]);
    expect(inputs[0].FilterExpression).toBe(
      filtered ? "attribute_not_exists(deletedAt)" : undefined,
    );
  },
);

test("the deleted stub put pins each background writer it observed", async () => {
  const { deletedStubPutCondition } =
    await import("../src/repositories/meetingHistoryStorage");
  const none = deletedStubPutCondition({
    deliveryRevision: undefined,
    processingRetry: undefined,
    recordingJob: undefined,
  });
  expect(none.ConditionExpression).toContain(
    "attribute_not_exists(#delivery) AND attribute_not_exists(#retry) AND attribute_not_exists(#render)",
  );
  const seen = deletedStubPutCondition({
    deliveryRevision: "rev-1",
    processingRetry: { jobId: "job-1" } as never,
    recordingJob: { id: "render-1" } as never,
  });
  expect(seen.ConditionExpression).toContain(
    "#delivery.#revision = :delivery AND #retry = :retry AND #render = :render",
  );
  expect(Object.keys(seen.ExpressionAttributeValues)).toEqual(
    expect.arrayContaining([":delivery", ":retry", ":render"]),
  );
});
