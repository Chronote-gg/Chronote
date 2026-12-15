import { UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import { meetingAccessVersionCondition } from "./meetingAccessVersionCondition";

export function meetingTagUpdate(
  table: string,
  params: {
    guildId: string;
    channelId_timestamp: string;
    tags: string[];
    expectedAccessVersion: number;
    expectedTags?: string[];
  },
) {
  const {
    guildId,
    channelId_timestamp,
    tags,
    expectedAccessVersion,
    expectedTags,
  } = params;
  const names = { "#timestamp": "channelId_timestamp", "#tags": "tags" };
  const values: Record<string, unknown> = { ":tags": tags };
  const accessCondition = meetingAccessVersionCondition(
    expectedAccessVersion,
    names,
    values,
  );
  let condition = `attribute_exists(#timestamp) AND ${accessCondition}`;
  if (expectedTags) {
    values[":expectedTags"] = expectedTags;
    condition += expectedTags.length
      ? " AND #tags = :expectedTags"
      : " AND (attribute_not_exists(#tags) OR #tags = :expectedTags)";
  }
  return new UpdateItemCommand({
    TableName: table,
    Key: marshall({ guildId, channelId_timestamp }),
    UpdateExpression: "SET #tags = :tags",
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: marshall(values),
    ConditionExpression: condition,
  });
}
