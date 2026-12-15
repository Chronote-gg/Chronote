import type { UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import type { MeetingAccessGrant } from "../types/db";
export type GrantUpdate = {
  guildId: string;
  channelId_timestamp: string;
  accessGrants: MeetingAccessGrant[];
  expectedGrants?: MeetingAccessGrant[] | null;
};

export function meetingGrantUpdate(
  TableName: string,
  params: GrantUpdate,
): UpdateItemCommand["input"] {
  const { guildId, channelId_timestamp, accessGrants, expectedGrants } = params;
  const condition =
    expectedGrants === undefined
      ? ""
      : expectedGrants === null
        ? " AND attribute_not_exists(#accessGrants)"
        : " AND #accessGrants = :expected";
  return {
    TableName,
    Key: marshall({ guildId, channelId_timestamp }),
    UpdateExpression:
      "SET #accessGrants = :accessGrants, #updatedAt = :updatedAt",
    ConditionExpression: "attribute_exists(#channelIdTimestamp)" + condition,
    ExpressionAttributeNames: {
      "#accessGrants": "accessGrants",
      "#updatedAt": "updatedAt",
      "#channelIdTimestamp": "channelId_timestamp",
    },
    ExpressionAttributeValues: marshall(
      {
        ":accessGrants": accessGrants,
        ":updatedAt": new Date().toISOString(),
        ":expected": expectedGrants ?? undefined,
      },
      { removeUndefinedValues: true },
    ),
  };
}
