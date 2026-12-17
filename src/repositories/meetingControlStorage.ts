import { GetItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import {
  createDynamoDeploymentControlRepository,
  createMockDeploymentControlRepository,
} from "./deploymentControlRepository";
import { getMeetingHistoryTransitionRepository } from "./meetingHistoryTransitions";
import { createDynamoMeetingUpdateDeliveryRepository } from "./meetingUpdateDeliveryRepository";
import { createMockMeetingUpdateDeliveryRepository } from "./mockMeetingUpdateDeliveryRepository";
import { config } from "../services/configService";
import type { ActiveMeetingLease } from "../types/db";
import { getMockStore } from "./mockStore";
import type { HistoryTransition } from "../types/meetingHistoryTransition";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";

export function controlTableNames() {
  return {
    deploymentControl: tableName("DeploymentControlTable"),
    meetingHistory: tableName("MeetingHistoryTable"),
    activeMeeting: tableName("ActiveMeetingTable"),
    personalMediaUpload: tableName("PersonalMediaUploadJobTable"),
  };
}

export function getDeploymentControlRepository() {
  if (!config.mock.enabled)
    return createDynamoDeploymentControlRepository(
      dynamoDbClient,
      controlTableNames(),
    );
  const store = getMockStore();
  return createMockDeploymentControlRepository(store.deploymentControlRecords);
}

export function getMeetingUpdateDeliveryRepository() {
  if (!config.mock.enabled)
    return createDynamoMeetingUpdateDeliveryRepository(
      dynamoDbClient,
      controlTableNames(),
    );
  const store = getMockStore();
  return createMockMeetingUpdateDeliveryRepository(
    store.meetingHistoryByGuild,
    store.personalMediaUploadsById,
  );
}

export const transitionMeetingHistory = (input: HistoryTransition) =>
  getMeetingHistoryTransitionRepository().transitionMeetingHistory(input);

export async function getActiveMeetingLease(
  guildId: string,
  signal?: AbortSignal,
): Promise<ActiveMeetingLease | undefined> {
  signal?.throwIfAborted();
  if (config.mock.enabled)
    return getMockStore().activeMeetingLeases.get(guildId);
  const params: GetItemCommand["input"] = {
    TableName: tableName("ActiveMeetingTable"),
    Key: marshall({ guildId }),
    ConsistentRead: true,
  };
  const command = new GetItemCommand(params);
  const result = await dynamoDbClient.send(command, { abortSignal: signal });
  if (result.Item) {
    return unmarshall(result.Item) as ActiveMeetingLease;
  }
  return undefined;
}

export async function requestActiveMeetingEnd(
  guildId: string,
  meetingId: string,
  requestedByUserId: string,
  requestedAt: string,
  endReason?: ActiveMeetingLease["endReason"],
): Promise<boolean> {
  const updateParts = [
    "#endRequestedAt = if_not_exists(#endRequestedAt, :endRequestedAt)",
    "#endRequestedByUserId = if_not_exists(#endRequestedByUserId, :endRequestedByUserId)",
    "#updatedAt = :updatedAt",
  ];
  const expressionAttributeNames: Record<string, string> = {
    "#endRequestedAt": "endRequestedAt",
    "#endRequestedByUserId": "endRequestedByUserId",
    "#updatedAt": "updatedAt",
    "#meetingId": "meetingId",
  };
  const expressionAttributeValues: Record<string, unknown> = {
    ":endRequestedAt": requestedAt,
    ":endRequestedByUserId": requestedByUserId,
    ":updatedAt": requestedAt,
    ":meetingId": meetingId,
  };
  if (endReason) {
    updateParts.push("#endReason = if_not_exists(#endReason, :endReason)");
    expressionAttributeNames["#endReason"] = "endReason";
    expressionAttributeValues[":endReason"] = endReason;
  }
  const params: UpdateItemCommand["input"] = {
    TableName: tableName("ActiveMeetingTable"),
    Key: marshall({ guildId }),
    UpdateExpression: `SET ${updateParts.join(", ")}`,
    ConditionExpression:
      "#meetingId = :meetingId AND (attribute_not_exists(#endRequestedAt) OR #endRequestedByUserId = :endRequestedByUserId)",
    ExpressionAttributeNames: expressionAttributeNames,
    ExpressionAttributeValues: marshall(expressionAttributeValues, {
      removeUndefinedValues: true,
    }),
  };
  const command = new UpdateItemCommand(params);
  try {
    await dynamoDbClient.send(command);
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) {
      return false;
    }
    throw error;
  }
}
