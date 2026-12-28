/** @jest-environment node */
import { marshall } from "@aws-sdk/util-dynamodb";
import { listAskConversations } from "../../src/repositories/askConversationStorage";
import { dynamoDbClient } from "../../src/repositories/dynamoClient";

afterEach(() => {
  jest.restoreAllMocks();
});

test("history follows DynamoDB pages within the requested user and server", async () => {
  const cursor = marshall({ pk: "USER#reader#GUILD#server", sk: "CONV#one" });
  const send = jest
    .spyOn(dynamoDbClient, "send")
    .mockImplementationOnce(async () => ({
      Items: [marshall({ conversationId: "one" })],
      LastEvaluatedKey: cursor,
    }))
    .mockImplementationOnce(async () => ({
      Items: [marshall({ conversationId: "two" })],
    }));
  expect(await listAskConversations("reader", "server")).toEqual([
    { conversationId: "one" },
    { conversationId: "two" },
  ]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0]).toMatchObject({
    input: {
      ExclusiveStartKey: cursor,
      ExpressionAttributeValues: marshall({
        ":pk": "USER#reader#GUILD#server",
        ":prefix": "CONV#",
      }),
    },
  });
});
