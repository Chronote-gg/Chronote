import { updateMeetingArchiveInDynamo } from "./repositories/meetingArchiveStorage";
import * as interactionReceiptStorage from "./repositories/interactionReceiptStorage";
import * as meetingControlStorage from "./repositories/meetingControlStorage";
import * as personalUploadStorage from "./repositories/personalUploadStorage";
import * as paymentStorage from "./repositories/paymentStorage";
import * as guildSubscriptionStorage from "./repositories/guildSubscriptionStorage";
import * as purchaseAttemptStorage from "./repositories/purchaseAttemptStorage";
import * as offerUsageStorage from "./repositories/offerUsageStorage";
import * as renewalStorage from "./repositories/renewalStorage";
import * as meetingHistoryStorage from "./repositories/meetingHistoryStorage";
import * as guildSettingsStorage from "./repositories/guildSettingsStorage";
import * as speechSettingsStorage from "./repositories/speechSettingsStorage";
import * as dictionaryStorage from "./repositories/dictionaryStorage";
import * as askConversationStorage from "./repositories/askConversationStorage";
import * as feedbackStorage from "./repositories/feedbackStorage";
import { readDynamoIndexStatus } from "./repositories/dynamoIndexStatus";
import { config } from "./services/configService";
import { dynamoDbClient, tableName } from "./repositories/dynamoClient";

export { dynamoDbClient } from "./repositories/dynamoClient";

export {
  getGuildShareIndexMetadataStrong,
  inventoryGuildShareIndexMetadataPage,
  meetingShareIndexRepairTarget,
  meetingUserIndexPointerExistsStrong,
} from "./repositories/meetingShareIndexStorage";

export {
  getMeetingBrowseCursorState,
  putMeetingBrowseCursorState,
} from "./repositories/meetingBrowseCursorStorage";

export {
  writeMeetingUserIndexRecords,
  deleteMeetingUserIndexRecords,
  getMeetingUserIndexRecordsForUserInRange,
} from "./repositories/meetingUserIndexStorage";

export {
  getAskConversation,
  listAskMessages,
} from "./repositories/askConversationRead";

export {
  deleteMeetingShareByMeetingId,
  deleteMeetingShareByShareId,
  getMeetingShareByMeetingId,
  getMeetingShareByShareId,
  writeMeetingShare,
  writeMeetingShareByMeeting,
} from "./repositories/meetingShareStorage";

export {
  getMeetingHistoryTimestampPage,
  getMeetingUserIndexTimestampPage,
} from "./repositories/meetingBrowseStorage";

const indexStatus = (table: string, indexName: string) =>
  readDynamoIndexStatus(dynamoDbClient, {
    mock: config.mock.enabled,
    tableName: tableName(table),
    indexName,
  });

export const getMeetingUpdateDeliveryIndexStatus = () =>
  indexStatus("MeetingHistoryTable", "UpdateDeliveryDueIndex");

export const getRenewalRecoveryIndexStatus = () =>
  indexStatus("GuildSubscriptionTable", "RenewalRecoveryDueIndex");

export async function updateMeetingArchive(params: {
  guildId: string;
  channelId_timestamp: string;
  archived: boolean;
  archivedByUserId: string;
  expectedAccessVersion?: number;
}): Promise<boolean> {
  return updateMeetingArchiveInDynamo(
    dynamoDbClient,
    tableName("MeetingHistoryTable"),
    params,
  );
}

// Keep the public functions writable for callers that spy on the CommonJS module.
export const {
  getInteractionReceipt,
  tryCreateInteractionReceipt,
  releaseInteractionReceipt,
} = interactionReceiptStorage;

export const {
  controlTableNames,
  getDeploymentControlRepository,
  getMeetingUpdateDeliveryRepository,
  transitionMeetingHistory,
  getActiveMeetingLease,
  requestActiveMeetingEnd,
} = meetingControlStorage;

export const {
  writePersonalMediaUploadJob,
  getPersonalMediaUploadJob,
  submitPersonalMediaUploadJob,
  personalMediaClaimForJob,
  personalProcessingHistoryFields,
  writePersonalHistoryUnderClaim,
  writePersonalSegmentUnderClaim,
  getPersonalRecordingSegment,
  listPersonalRecordingSegments,
  preparePersonalRecordingSegment,
  transitionPersonalRecordingSegment,
  listClaimablePersonalMediaUploadJobs,
  claimPersonalMediaUploadJob,
  renewPersonalMediaUploadJobClaim,
  updateClaimedPersonalMediaUploadJobProgress,
  writeClaimedPersonalMediaUploadJob,
  deletePersonalUploadRecords,
} = personalUploadStorage;

export const {
  writePaymentTransaction,
  getPaymentTransaction,
  tryCreateStripeWebhookEvent,
  deleteStripeWebhookEvent,
  getStripeWebhookEvent,
  claimStripeWebhookEvent,
  finishStripeWebhookEvent,
  admitStripeWebhookEvent,
  failStripeWebhookEvent,
} = paymentStorage;

export const {
  scanGuildSubscriptionPage,
  writeGuildSubscription,
  getGuildSubscription,
  compareAndWriteGuildSubscription,
  writeEntitlementGrant,
  getEntitlementGrant,
  listEntitlementGrants,
  listActiveEntitlementGrantsForGuild,
  revokeEntitlementGrant,
} = guildSubscriptionStorage;

export const { readPurchaseAttempt, compareAndWritePurchaseAttempt } =
  purchaseAttemptStorage;

export const {
  readOfferUsage,
  compareAndWriteOfferUsage,
  readHistoricalOfferImport,
  compareAndWriteHistoricalOfferImport,
  readHistoryWriterBoundary,
  compareAndWriteHistoryWriterBoundary,
  removeHistoryWriterBoundary,
} = offerUsageStorage;

export const {
  readRenewalRecord,
  claimRenewalOperation,
  writeRenewalOperation,
  claimBillingChangeOperation,
  writeBillingChangeOperation,
  writeRenewalRecoveryRecord,
  listDueRenewalRecoveries,
} = renewalStorage;

export const {
  writeAccessLog,
  getAccessLog,
  writeRecordingTranscript,
  getRecordingTranscript,
  writeMeetingHistory,
  getRecentMeetingsForChannel,
  getRecentMeetingsForGuild,
  getMeetingsForGuildInRange,
  getMeetingUsageForGuildInRange,
  getMeetingHistory,
  getMeetingHistoryIncludingDeleted,
  replaceMeetingWithDeletedStub,
  updateMeetingTags,
  updateMeetingAccessGrants,
} = meetingHistoryStorage;

export const {
  writeAutoRecordSetting,
  getAutoRecordSetting,
  getAllAutoRecordSettings,
  scanAutoRecordSettings,
  deleteAutoRecordSetting,
  scanAutoRecordSettingsForRecordAll,
  writeServerContext,
  getServerContext,
  deleteServerContext,
  writeChannelContext,
  getChannelContext,
  getAllChannelContexts,
  scanChannelContexts,
  deleteChannelContext,
  scanServerContexts,
  writeConfigOverride,
  deleteConfigOverride,
  listConfigOverrides,
  scanConfigOverridesByScopePrefix,
  writeGuildInstaller,
  writeGuildInstallerIfAbsent,
  writeGuildInstallerForMembership,
  deleteGuildInstaller,
  getGuildInstaller,
  writeOnboardingState,
  getOnboardingState,
  deleteOnboardingState,
} = guildSettingsStorage;

export const {
  writeUserSpeechSettings,
  getUserSpeechSettings,
  deleteUserSpeechSettings,
  getChatTtsMonthlyUsage,
  tryReserveChatTtsMonthlyUsage,
  releaseChatTtsMonthlyUsageReservation,
} = speechSettingsStorage;

export const {
  acquireDictionaryLock,
  releaseDictionaryLock,
  renewDictionaryLock,
  getDictionaryRevision,
  writeDictionaryEntry,
  getDictionaryEntry,
  listDictionaryEntries,
  deleteDictionaryEntry,
  clearDictionaryEntries,
} = dictionaryStorage;

export const {
  listAskConversations,
  writeAskConversation,
  writeAskMessage,
  listAskConversationShares,
  getAskConversationShare,
  writeAskConversationShare,
  deleteAskConversationShare,
} = askConversationStorage;

export const {
  writeContactFeedback,
  listContactFeedback,
  writeFeedback,
  getFeedback,
  listFeedbackByTargetType,
  deleteFeedbackForTarget,
} = feedbackStorage;
