/** @jest-environment node */
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import session from "express-session";
import { DynamoSessionStore } from "../../src/services/sessionStore";
import { config } from "../../src/services/configService";

const send = jest.spyOn(DynamoDBClient.prototype, "send");
const now = 1820000000;
const store = new DynamoSessionStore();
const sessionData = { cookie: new session.Cookie({ maxAge: 5000 }) };
beforeEach(() => {
  jest.spyOn(Date, "now").mockReturnValue(now * 1000);
  send.mockReset();
});
afterAll(() => jest.restoreAllMocks());

test.each([now - 1, now])(
  "expired sessions are rejected before DynamoDB removes the row (%i)",
  async (expiresAt) => {
    send.mockResolvedValueOnce({
      Item: marshall({ expiresAt, data: "no longer valid" }),
    } as never);
    const callback = jest.fn();
    await store.get("key", callback);
    expect(send).toHaveBeenCalledWith(expect.any(GetItemCommand));
    expect(callback).toHaveBeenCalledWith(null, null);
  },
);

test("both new and returning sessions use the configured lifetime", async () => {
  send.mockResolvedValueOnce({} as never);
  await store.set("key", sessionData);
  const item = {
    sid: "key",
    expiresAt: now + config.server.sessionTtlSeconds,
    data: JSON.stringify(sessionData),
  };
  expect(send.mock.calls[0][0].input).toMatchObject({ Item: marshall(item) });
  send.mockResolvedValueOnce({ Item: marshall(item) } as never);
  const callback = jest.fn();
  await store.get("key", callback);
  expect(callback).toHaveBeenCalledWith(
    null,
    expect.objectContaining({
      cookie: expect.objectContaining({
        originalMaxAge: config.server.sessionTtlSeconds * 1000,
      }),
    }),
  );
});

test("a late touch never recreates a deleted session or replaces the latest credentials", async () => {
  send.mockRejectedValueOnce(
    new ConditionalCheckFailedException({
      $metadata: {},
      message: "No session",
    }),
  );
  const callback = jest.fn();
  await store.touch("key", sessionData, callback);
  expect(callback).toHaveBeenCalledWith();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(expect.any(UpdateItemCommand));
  expect(send.mock.calls[0][0].input).toMatchObject({
    UpdateExpression: "SET expiresAt = :next",
    ConditionExpression: "expiresAt > :now AND expiresAt <= :next",
    ExpressionAttributeValues: marshall({
      ":now": now,
      ":next": now + config.server.sessionTtlSeconds,
    }),
  });
});

test("session renewals report store errors", async () => {
  const error = new Error("unavailable");
  send.mockRejectedValueOnce(error);
  const callback = jest.fn();
  await store.touch("key", sessionData, callback);
  expect(callback).toHaveBeenCalledWith(error);
});
