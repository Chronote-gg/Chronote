export const RESPONSE_TIME_EVENT = "response_time_measured";
export const QUERY_TIMING_SAMPLE_RATE = 0.25;

// Only registered, finite RPCs are eligible. Never log paths built from a URL,
// a query, or a subscription with a lifetime controlled by the user.
export const timedProcedures: ReadonlySet<string> = new Set([
  "adminEntitlements.create",
  "adminEntitlements.list",
  "adminEntitlements.revoke",
  "adminFeedback.list",
  "ask.ask",
  "ask.contextAccess",
  "ask.getConversation",
  "ask.getPublicConversation",
  "ask.getRun",
  "ask.getRunByRequest",
  "ask.getSharedConversation",
  "ask.listConversations",
  "ask.listSharedConversations",
  "ask.references",
  "ask.rename",
  "ask.searchMeetings",
  "ask.setArchived",
  "ask.setVisibility",
  "ask.settings",
  "ask.startRun",
  "ask.startingContext",
  "ask.stopRun",
  "auth.me",
  "autorecord.add",
  "autorecord.list",
  "autorecord.remove",
  "billing.cancelChange",
  "billing.cancelRenewalPayment",
  "billing.change",
  "billing.checkout",
  "billing.confirmChange",
  "billing.me",
  "billing.portal",
  "billing.prepareChange",
  "billing.reactivateRenewal",
  "billing.renewal",
  "channelContexts.clear",
  "channelContexts.list",
  "channelContexts.set",
  "config.clearServerOverride",
  "config.global",
  "config.publishGlobal",
  "config.registry",
  "config.server",
  "config.setServerOverride",
  "contactFeedback.getUploadUrl",
  "contactFeedback.list",
  "contactFeedback.submit",
  "context.clear",
  "context.get",
  "context.set",
  "dictionary.clear",
  "dictionary.commitTeaching",
  "dictionary.list",
  "dictionary.previewTeaching",
  "dictionary.remove",
  "dictionary.upsert",
  "feedback.submitAsk",
  "feedback.submitSummary",
  "meetingAccess.preview",
  "meetingAccess.searchMembers",
  "meetingAccess.state",
  "meetingAccess.update",
  "meetingShares.getPublicMeeting",
  "meetingShares.getShareState",
  "meetingShares.getSharedMeeting",
  "meetingShares.rotate",
  "meetingShares.setVisibility",
  "meetingShares.settings",
  "meetings.applyNotesCorrection",
  "meetings.delete",
  "meetings.detail",
  "meetings.firstMeeting",
  "meetings.importNotes",
  "meetings.list",
  "meetings.myList",
  "meetings.openLink",
  "meetings.personalShareState",
  "meetings.rename",
  "meetings.resolveLiveLink",
  "meetings.setArchived",
  "meetings.setPersonalShareGrants",
  "meetings.suggestNotesCorrection",
  "meetings.updateNotes",
  "notion.automationStatus",
  "notion.destinationPages",
  "notion.disableAutomation",
  "notion.exportMeeting",
  "notion.exportStatus",
  "notion.retryAutomationExport",
  "notion.saveAutomationConfig",
  "notion.status",
  "notion.syncMeeting",
  "personalUploads.completeUpload",
  "personalUploads.createUploadIntent",
  "personalUploads.getStatus",
  "pricing.plans",
  "serverAccess.channel",
  "serverAccess.channels",
  "serverAccess.get",
  "serverAccess.roles",
  "serverAccess.save",
  "serverAccess.saveChannel",
  "servers.channels",
  "servers.listEligible",
  "serviceAccounts.create",
  "serviceAccounts.list",
  "serviceAccounts.revoke",
]);

export type TimingOutcome = "success" | "error" | "cancelled";
export type WebView =
  | "home"
  | "meetings"
  | "meeting"
  | "ask"
  | "servers"
  | "billing"
  | "settings"
  | "upload"
  | "live"
  | "public"
  | "admin"
  | "other";

export type WebTimingTarget =
  | { layer: "client"; operation: string; view: WebView }
  | {
      layer: "journey";
      operation: "meetings.ready" | "ask.firstText" | "ask.answer";
      view: WebView;
    };

type TimingTarget =
  | WebTimingTarget
  | { layer: "server"; operation: string; view: "api" | "bot" }
  | {
      layer: "browser";
      operation: "TTFB" | "FCP" | "LCP" | "INP";
      view: WebView;
    };

type TimingProperties = TimingTarget & {
  event_version: number;
  outcome: TimingOutcome;
  duration_ms: number;
  sample_rate?: number;
};

export function responseTimeProperties(
  target: TimingTarget,
  outcome: TimingOutcome,
  elapsed: number,
): TimingProperties | undefined {
  if (!Number.isFinite(elapsed) || elapsed < 0) return;
  return {
    ...target,
    event_version: 1,
    outcome,
    duration_ms: Math.round(elapsed),
  };
}

export function startResponseTimer(
  target: TimingTarget,
  capture: (properties: TimingProperties) => void,
  sampleRate = 1,
) {
  // Decide before the request runs so slow responses and errors have the
  // same chance of being measured as fast successes.
  if (sampleRate < 1 && Math.random() >= sampleRate) return () => undefined;
  const started = performance.now();
  let done = false;
  return (outcome: TimingOutcome) => {
    if (done) return;
    done = true;
    const properties = responseTimeProperties(
      target,
      outcome,
      performance.now() - started,
    );
    if (!properties) return;
    if (sampleRate < 1) properties.sample_rate = sampleRate;
    capture(properties);
  };
}
