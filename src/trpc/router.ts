import { router } from "./trpc";
import { askRouter } from "./routers/ask";
import { authRouter } from "./routers/auth";
import { autorecordRouter } from "./routers/autorecord";
import { billingRouter } from "./routers/billing";
import { channelContextsRouter } from "./routers/channelContexts";
import { configRouter } from "./routers/config";
import { contextRouter } from "./routers/context";
import { dictionaryRouter } from "./routers/dictionary";
import { contactFeedbackRouter } from "./routers/contactFeedback";
import { feedbackRouter } from "./routers/feedback";
import { adminEntitlementsRouter } from "./routers/adminEntitlements";
import { adminFeedbackRouter } from "./routers/adminFeedback";
import { meetingsRouter } from "./routers/meetings";
import { meetingSharesRouter } from "./routers/meetingShares";
import { meetingAccessRouter } from "./routers/meetingAccess";
import { notionRouter } from "./routers/notion";
import { personalUploadsRouter } from "./routers/personalUploads";
import { pricingRouter } from "./routers/pricing";
import { serverAccessRouter } from "./routers/serverAccess";
import { serversRouter } from "./routers/servers";
import { serviceAccountsRouter } from "./routers/serviceAccounts";

export const appRouter = router({
  ask: askRouter,
  auth: authRouter,
  autorecord: autorecordRouter,
  billing: billingRouter,
  channelContexts: channelContextsRouter,
  config: configRouter,
  contactFeedback: contactFeedbackRouter,
  context: contextRouter,
  dictionary: dictionaryRouter,
  feedback: feedbackRouter,
  adminEntitlements: adminEntitlementsRouter,
  adminFeedback: adminFeedbackRouter,
  meetings: meetingsRouter,
  meetingShares: meetingSharesRouter,
  meetingAccess: meetingAccessRouter,
  notion: notionRouter,
  personalUploads: personalUploadsRouter,
  pricing: pricingRouter,
  servers: serversRouter,
  serverAccess: serverAccessRouter,
  serviceAccounts: serviceAccountsRouter,
});

export type AppRouter = typeof appRouter;
