/** @jest-environment node */
import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import { updateMeetingTags } from "../src/db";

const send = jest.spyOn(DynamoDBClient.prototype, "send");
beforeEach(() => send.mockReset());
afterAll(() => send.mockRestore());

function command() {
  expect(send).toHaveBeenCalledTimes(1);
  const [write] = send.mock.calls[0];
  if (!(write instanceof UpdateItemCommand))
    throw new Error("Expected tag update");
  return write.input;
}

test("a tag edit checks the exact displayed list and the authorized access revision in one write", async () => {
  await expect(
    updateMeetingTags("private", "item", ["New"], 3, ["Old"]),
  ).resolves.toBe(true);
  expect(command()).toMatchObject({
    UpdateExpression: "SET #tags = :tags",
    ConditionExpression:
      "attribute_exists(#timestamp) AND #accessVersion = :expectedAccessVersion AND #tags = :expectedTags",
    ExpressionAttributeNames: {
      "#tags": "tags",
      "#accessVersion": "accessVersion",
    },
    ExpressionAttributeValues: marshall({
      ":tags": ["New"],
      ":expectedAccessVersion": 3,
      ":expectedTags": ["Old"],
    }),
  });
});
test("an initially empty list can be missing on older meetings", async () => {
  await updateMeetingTags("private", "item", ["New"], 0, []);
  const input = command();
  expect(input.ConditionExpression).toContain(
    "AND (attribute_not_exists(#tags) OR #tags = :expectedTags)",
  );
  expect(input.ExpressionAttributeValues?.[":expectedTags"]).toEqual({ L: [] });
});
test("callers without a displayed list still check access and do not bind unused values", async () => {
  await updateMeetingTags("server", "item", [], 1);
  const input = command();
  expect(input.ConditionExpression).toBe(
    "attribute_exists(#timestamp) AND #accessVersion = :expectedAccessVersion",
  );
  expect(input.ExpressionAttributeValues).toEqual(
    marshall({ ":tags": [], ":expectedAccessVersion": 1 }),
  );
});
test("only a conditional rejection is a conflict", async () => {
  send.mockImplementationOnce(() => {
    throw Object.assign(new Error("conflict"), {
      name: "ConditionalCheckFailedException",
    });
  });
  await expect(
    updateMeetingTags("private", "item", [], 0, ["Old"]),
  ).resolves.toBe(false);
  send.mockImplementationOnce(() => {
    throw new Error("offline");
  });
  await expect(
    updateMeetingTags("private", "item", [], 0, ["Old"]),
  ).rejects.toThrow("offline");
});
