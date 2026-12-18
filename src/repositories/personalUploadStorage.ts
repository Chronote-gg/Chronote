import {
  type AttributeValue,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  UpdateItemCommand,
  type TransactWriteItemsCommandInput,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import { completeConditionalCancellation } from "./deploymentControlErrors";
import { classifyDeploymentTransactionError } from "./deploymentControlRepository";
import { parseMeetingUpdateHistory } from "./meetingUpdateDeliveryState";
import { listUnpausedPersonalMediaUploadJobs } from "./personalMediaUploadQueue";
import {
  buildPendingSegmentTransaction,
  buildPersonalMediaClaimTransaction,
  buildPersonalSegmentTransitionTransaction,
  buildPersonalUploadSubmissionTransaction,
  buildPersonalClaimCheck,
} from "../services/personalUploadTransactions";
import type {
  MeetingHistory,
  PersonalMediaClaim,
  PersonalMediaUploadJobRecord,
  PersonalRecordingSegmentRecord,
} from "../types/db";
import { canonicalFieldsSupersededAfter } from "../types/meetingCanonicalContent";
import { personalCanonicalWriter } from "../types/meetingCanonicalWriter";
import {
  publicationSnapshot,
  publicationSnapshotCondition,
} from "../types/meetingPublication";
import type { PersonalHistoryWriteResult } from "../types/personalHistoryWrite";
import { requireUnpausedDesktopDraft } from "./pausedDesktopDraft";
import { dynamoDbClient, tableName } from "./dynamoClient";
import { isConditionalCheckFailed } from "./dynamoConditionFailure";
import { getDeploymentControlRepository } from "./meetingControlStorage";

const PERSONAL_MEDIA_UPLOAD_STATUS_UPDATED_AT_INDEX = "StatusUpdatedAtIndex";

export async function writePersonalMediaUploadJob(
  job: PersonalMediaUploadJobRecord,
): Promise<void> {
  // A transaction, not a plain put, so the SDK's idempotency token makes a retried lost response succeed instead of reporting a committed intent as a duplicate.
  if (
    !(await sendPersonalTransaction({
      TransactItems: [
        {
          Put: {
            TableName: tableName("PersonalMediaUploadJobTable"),
            Item: marshall(job, { removeUndefinedValues: true }),
            ConditionExpression: "attribute_not_exists(uploadId)",
          },
        },
      ],
    }))
  )
    throw new Error("Personal upload already exists");
}

/** True when committed, false when one of the transaction's own conditions refused it. */
async function sendPersonalTransaction(
  transaction: TransactWriteItemsCommandInput,
): Promise<boolean> {
  try {
    await dynamoDbClient.send(new TransactWriteItemsCommand(transaction));
    return true;
  } catch (error) {
    if (
      completeConditionalCancellation(
        error,
        transaction.TransactItems?.length ?? 0,
      )
    )
      return false;
    throw error;
  }
}

export async function getPersonalMediaUploadJob(
  uploadId: string,
): Promise<PersonalMediaUploadJobRecord | undefined> {
  const result = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("PersonalMediaUploadJobTable"),
      Key: marshall({ uploadId }),
      ConsistentRead: true,
    }),
  );
  return result.Item
    ? (unmarshall(result.Item) as PersonalMediaUploadJobRecord)
    : undefined;
}

export async function submitPersonalMediaUploadJob(
  job: PersonalMediaUploadJobRecord,
): Promise<boolean> {
  return sendPersonalTransaction(
    buildPersonalUploadSubmissionTransaction(job, {
      deploymentControl: tableName("DeploymentControlTable"),
      personalMediaUpload: tableName("PersonalMediaUploadJobTable"),
    }),
  );
}

export function personalMediaClaimForJob(
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
): PersonalMediaClaim {
  if (!job.processingClaimId || !job.attempts)
    throw new Error("Personal processing claim is missing");
  return {
    uploadId: job.uploadId,
    instanceId,
    attempt: job.attempts,
    claimId: job.processingClaimId,
    nowEpochSeconds: Math.floor(Date.now() / 1000),
  };
}

export function personalProcessingHistoryFields(
  history: MeetingHistory,
  existing?: MeetingHistory,
) {
  const superseded = existing
    ? canonicalFieldsSupersededAfter(existing, history.contentRevision ?? 0)
    : new Set<string>();
  if (!superseded) return undefined;
  return Object.entries(history).filter(
    ([key, value]) =>
      value !== undefined &&
      ![
        "guildId",
        "channelId_timestamp",
        "accessGrants",
        "archivedAt",
        "archivedByUserId",
        "contentRevision",
        "contentMutation",
        "updateDelivery",
        "updateDeliveryQueue",
        "updateDeliveryDueAt",
        "publicationRepair",
      ].includes(key) &&
      !superseded.has(key),
  );
}

export async function writePersonalHistoryUnderClaim(
  history: MeetingHistory,
  claim: PersonalMediaClaim,
  terminalJob?: PersonalMediaUploadJobRecord,
): Promise<PersonalHistoryWriteResult> {
  history = { ...history, canonicalWriter: personalCanonicalWriter(claim) };
  const observed = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("MeetingHistoryTable"),
      Key: marshall({
        guildId: history.guildId,
        channelId_timestamp: history.channelId_timestamp,
      }),
      ConsistentRead: true,
    }),
  );
  const existing = observed.Item
    ? parseMeetingUpdateHistory(unmarshall(observed.Item))
    : undefined;
  const expected = existing
    ? publicationSnapshotCondition(
        publicationSnapshot(existing),
        "personalPublication",
      )
    : undefined;
  const fields = personalProcessingHistoryFields(history, existing);
  if (!fields) return { kind: "stale" };
  const names: Record<string, string> = {
    "#status": "status",
    ...expected?.names,
  };
  const values: Record<string, unknown> = {
    ":meeting": history.meetingId,
    ":owner": history.ownerUserId,
    ":personal": "personal",
    ":processing": "processing",
    ...expected?.values,
  };
  fields.forEach(([key, value], index) => {
    names[`#f${index}`] = key;
    values[`:f${index}`] = value;
  });
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          terminalJob
            ? {
                Put: {
                  TableName: tableName("PersonalMediaUploadJobTable"),
                  Item: marshall(terminalJob, { removeUndefinedValues: true }),
                  ConditionExpression: buildPersonalClaimCheck(claim, "unused")
                    .ConditionCheck.ConditionExpression,
                  ExpressionAttributeNames: buildPersonalClaimCheck(
                    claim,
                    "unused",
                  ).ConditionCheck.ExpressionAttributeNames,
                  ExpressionAttributeValues: buildPersonalClaimCheck(
                    claim,
                    "unused",
                  ).ConditionCheck.ExpressionAttributeValues,
                },
              }
            : buildPersonalClaimCheck(
                claim,
                tableName("PersonalMediaUploadJobTable"),
              ),
          {
            Update: {
              TableName: tableName("MeetingHistoryTable"),
              Key: marshall({
                guildId: history.guildId,
                channelId_timestamp: history.channelId_timestamp,
              }),
              UpdateExpression: `SET ${fields.map((_, index) => `#f${index} = :f${index}`).join(", ")}`,
              ConditionExpression: existing
                ? "(meetingId = :meeting AND ownerUserId = :owner AND ownershipScope = :personal AND #status = :processing) AND " +
                  expected?.condition
                : "attribute_not_exists(guildId)",
              ExpressionAttributeNames: existing
                ? names
                : Object.fromEntries(
                    Object.entries(names).filter(([key]) => key !== "#status"),
                  ),
              ExpressionAttributeValues: marshall(
                existing
                  ? values
                  : Object.fromEntries(
                      Object.entries(values).filter(
                        ([key]) =>
                          ![
                            ":meeting",
                            ":owner",
                            ":personal",
                            ":processing",
                          ].includes(key),
                      ),
                    ),
              ),
            },
          },
        ],
      }),
    );
    return {
      kind: "committed",
      history: parseMeetingUpdateHistory({
        ...existing,
        guildId: history.guildId,
        channelId_timestamp: history.channelId_timestamp,
        ...Object.fromEntries(fields),
      }),
    };
  } catch (error) {
    if (classifyDeploymentTransactionError(error) === "stale")
      return { kind: "stale" };
    throw error;
  }
}

export async function writePersonalSegmentUnderClaim(
  segment: PersonalRecordingSegmentRecord,
  claim: PersonalMediaClaim,
): Promise<boolean> {
  if (segment.uploadId !== claim.uploadId) return false;
  try {
    await dynamoDbClient.send(
      new TransactWriteItemsCommand({
        TransactItems: [
          buildPersonalClaimCheck(
            claim,
            tableName("PersonalMediaUploadJobTable"),
          ),
          {
            Put: {
              TableName: tableName("PersonalRecordingSegmentTable"),
              Item: marshall(segment, { removeUndefinedValues: true }),
              ConditionExpression: "ownerUserId = :owner",
              ExpressionAttributeValues: marshall({
                ":owner": segment.ownerUserId,
              }),
            },
          },
        ],
      }),
    );
    return true;
  } catch (error) {
    if (classifyDeploymentTransactionError(error) === "stale") return false;
    throw error;
  }
}

export async function getPersonalRecordingSegment(
  uploadId: string,
  segmentKey: string,
): Promise<PersonalRecordingSegmentRecord | undefined> {
  const result = await dynamoDbClient.send(
    new GetItemCommand({
      TableName: tableName("PersonalRecordingSegmentTable"),
      Key: marshall({ uploadId, segmentKey }),
    }),
  );
  return result.Item
    ? (unmarshall(result.Item) as PersonalRecordingSegmentRecord)
    : undefined;
}

export async function listPersonalRecordingSegments(
  uploadId: string,
): Promise<PersonalRecordingSegmentRecord[]> {
  const segments: PersonalRecordingSegmentRecord[] = [];
  let exclusiveStartKey: Record<string, AttributeValue> | undefined;
  do {
    const result = await dynamoDbClient.send(
      new QueryCommand({
        TableName: tableName("PersonalRecordingSegmentTable"),
        KeyConditionExpression: "#uploadId = :uploadId",
        ExpressionAttributeNames: { "#uploadId": "uploadId" },
        ExpressionAttributeValues: marshall({ ":uploadId": uploadId }),
        ExclusiveStartKey: exclusiveStartKey,
        ScanIndexForward: true,
      }),
    );
    segments.push(
      ...(result.Items ?? []).map(
        (item) => unmarshall(item) as PersonalRecordingSegmentRecord,
      ),
    );
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return segments;
}

export async function preparePersonalRecordingSegment(
  segment: PersonalRecordingSegmentRecord,
  expectedStatus: "pending_upload" | "failed" | undefined,
): Promise<boolean> {
  return sendPersonalTransaction(
    buildPendingSegmentTransaction(segment, expectedStatus, {
      deploymentControl: tableName("DeploymentControlTable"),
      personalMediaUpload: tableName("PersonalMediaUploadJobTable"),
      personalRecordingSegment: tableName("PersonalRecordingSegmentTable"),
    }),
  );
}

export async function transitionPersonalRecordingSegment(
  segment: PersonalRecordingSegmentRecord,
  expectedStatus: PersonalRecordingSegmentRecord["status"],
): Promise<boolean> {
  return sendPersonalTransaction(
    buildPersonalSegmentTransitionTransaction(segment, expectedStatus, {
      deploymentControl: tableName("DeploymentControlTable"),
      personalRecordingSegment: tableName("PersonalRecordingSegmentTable"),
    }),
  );
}

export async function listClaimablePersonalMediaUploadJobs(options: {
  instanceId: string;
  nowEpochSeconds: number;
  maxAttempts: number;
  limit: number;
}): Promise<PersonalMediaUploadJobRecord[]> {
  return listUnpausedPersonalMediaUploadJobs(
    dynamoDbClient,
    {
      uploadTable: tableName("PersonalMediaUploadJobTable"),
      statusIndex: PERSONAL_MEDIA_UPLOAD_STATUS_UPDATED_AT_INDEX,
      control: getDeploymentControlRepository(),
    },
    options,
  );
}

export async function claimPersonalMediaUploadJob(options: {
  uploadId: string;
  instanceId: string;
  nowEpochSeconds: number;
  claimExpiresAt: number;
  updatedAt: string;
  maxAttempts: number;
  claimId: string;
  expectedAttempts: number;
}): Promise<PersonalMediaUploadJobRecord | undefined> {
  const previous = await getPersonalMediaUploadJob(options.uploadId);
  if (!previous) return undefined;
  await requireUnpausedDesktopDraft(getDeploymentControlRepository(), previous);
  if (
    previous.processingClaimId === options.claimId &&
    previous.processingOwnerInstanceId === options.instanceId &&
    previous.status === "processing"
  )
    return (previous.claimExpiresAt ?? 0) >= options.nowEpochSeconds
      ? previous
      : undefined;
  if ((previous.attempts ?? 0) !== options.expectedAttempts) return undefined;
  const attempt = options.expectedAttempts + 1;
  const prefix = `personal/${previous.ownerUserId}/${previous.uploadId}/attempt-${attempt}/`;
  const next: PersonalMediaUploadJobRecord = {
    ...previous,
    status: "processing",
    processingOwnerInstanceId: options.instanceId,
    processingClaimId: options.claimId,
    attempts: attempt,
    claimExpiresAt: options.claimExpiresAt,
    updatedAt: options.updatedAt,
    processingStartedAt: previous.processingStartedAt ?? options.updatedAt,
    artifactAttempts: {
      ...previous.artifactAttempts,
      [attempt]: {
        prefix,
        audioS3Key: `${prefix}audio.mp3`,
        transcriptS3Key: `${prefix}transcript.json`,
      },
    },
  };
  const transaction = buildPersonalMediaClaimTransaction(
    { ...options, job: next },
    {
      deploymentControl: tableName("DeploymentControlTable"),
      personalMediaUpload: tableName("PersonalMediaUploadJobTable"),
    },
  );
  return (await sendPersonalTransaction(transaction)) ? next : undefined;
}

export async function renewPersonalMediaUploadJobClaim(
  options: PersonalMediaClaim & { claimExpiresAt: number; updatedAt: string },
): Promise<boolean> {
  const check = buildPersonalClaimCheck(
    options,
    tableName("PersonalMediaUploadJobTable"),
  ).ConditionCheck;
  try {
    await dynamoDbClient.send(
      new UpdateItemCommand({
        ...check,
        UpdateExpression: "SET claimExpiresAt = :expiry, updatedAt = :updated",
        ExpressionAttributeValues: {
          ...check.ExpressionAttributeValues,
          ...marshall({
            ":expiry": options.claimExpiresAt,
            ":updated": options.updatedAt,
          }),
        },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}
export async function updateClaimedPersonalMediaUploadJobProgress(
  options: PersonalMediaClaim & {
    segmentCount: number;
    uploadedSegmentCount: number;
    processedSegmentCount: number;
    updatedAt: string;
  },
): Promise<boolean> {
  const check = buildPersonalClaimCheck(
    options,
    tableName("PersonalMediaUploadJobTable"),
  ).ConditionCheck;
  try {
    await dynamoDbClient.send(
      new UpdateItemCommand({
        ...check,
        UpdateExpression:
          "SET segmentCount = :segments, uploadedSegmentCount = :uploaded, processedSegmentCount = :processed, updatedAt = :updated",
        ExpressionAttributeValues: {
          ...check.ExpressionAttributeValues,
          ...marshall({
            ":segments": options.segmentCount,
            ":uploaded": options.uploadedSegmentCount,
            ":processed": options.processedSegmentCount,
            ":updated": options.updatedAt,
          }),
        },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}
export async function writeClaimedPersonalMediaUploadJob(
  job: PersonalMediaUploadJobRecord,
  instanceId: string,
): Promise<boolean> {
  const check = buildPersonalClaimCheck(
    personalMediaClaimForJob(job, instanceId),
    tableName("PersonalMediaUploadJobTable"),
  ).ConditionCheck;
  try {
    await dynamoDbClient.send(
      new PutItemCommand({
        TableName: check.TableName,
        ConditionExpression: check.ConditionExpression,
        ExpressionAttributeNames: check.ExpressionAttributeNames,
        ExpressionAttributeValues: check.ExpressionAttributeValues,
        Item: marshall(job, { removeUndefinedValues: true }),
      }),
    );
    return true;
  } catch (error) {
    if (isConditionalCheckFailed(error)) return false;
    throw error;
  }
}

/** Deletes an upload job and every recording segment row under it. */
export async function deletePersonalUploadRecords(
  uploadId: string,
): Promise<void> {
  for (const segment of await listPersonalRecordingSegments(uploadId)) {
    await dynamoDbClient.send(
      new DeleteItemCommand({
        TableName: tableName("PersonalRecordingSegmentTable"),
        Key: marshall({ uploadId, segmentKey: segment.segmentKey }),
      }),
    );
  }
  await dynamoDbClient.send(
    new DeleteItemCommand({
      TableName: tableName("PersonalMediaUploadJobTable"),
      Key: marshall({ uploadId }),
    }),
  );
}
