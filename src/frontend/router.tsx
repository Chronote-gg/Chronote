import { GuildProvider } from "./contexts/GuildContext";
import { meetingBrowseSearchSchema } from "./utils/meetingBrowseSearch";
import {
  defaultParseSearch,
  lazyRouteComponent,
  Navigate,
  Outlet,
  RootRoute,
  Route,
  Router,
  useRouterState,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { z } from "zod";
import {
  PURCHASE_SOURCES,
  RECORDING_LIMIT_TYPES,
  RECORDING_LIMIT_SURFACES,
} from "../utils/purchaseAnalytics";
import MarketingLayout from "./layouts/MarketingLayout";
import { lazy, Suspense, useEffect } from "react";
import { useAuth } from "./contexts/AuthContext";

const PortalLayout = lazyRouteComponent(() => import("./layouts/PortalLayout"));
const SuperAdminLayout = lazyRouteComponent(
  () => import("./layouts/SuperAdminLayout"),
);
const PortalServerLayout = lazyRouteComponent(
  () => import("./layouts/PortalServerLayout"),
);
const ServerSelect = lazyRouteComponent(() => import("./pages/ServerSelect"));
const Home = lazy(() => import("./pages/Home"));
const Join = lazyRouteComponent(() => import("./pages/Join"));
const PromoLanding = lazyRouteComponent(() => import("./pages/PromoLanding"));
const Upgrade = lazyRouteComponent(() => import("./pages/Upgrade"));
const UpgradeServerSelect = lazyRouteComponent(
  () => import("./pages/UpgradeServerSelect"),
);
const UpgradeSuccess = lazyRouteComponent(
  () => import("./pages/UpgradeSuccess"),
);
const PortalHome = lazyRouteComponent(() => import("./pages/PortalHome"));
const MyMeetings = lazyRouteComponent(() => import("./pages/MyMeetings"));
const PersonalUpload = lazyRouteComponent(
  () => import("./pages/PersonalUpload"),
);
const PersonalSettings = lazyRouteComponent(
  () => import("./pages/PersonalSettings"),
);
const MeetingDetail = lazyRouteComponent(() => import("./pages/MeetingDetail"));
const Library = lazyRouteComponent(() => import("./pages/Library"));
const Ask = lazyRouteComponent(() => import("./pages/Ask"));
const PublicAsk = lazyRouteComponent(() => import("./pages/PublicAsk"));
const PublicMeeting = lazyRouteComponent(() => import("./pages/PublicMeeting"));
const Billing = lazyRouteComponent(() => import("./pages/Billing"));
const Settings = lazyRouteComponent(() => import("./pages/Settings"));
const LiveMeeting = lazyRouteComponent(() => import("./pages/LiveMeeting"));
const AdminHome = lazyRouteComponent(() => import("./pages/AdminHome"));
const AdminConfig = lazyRouteComponent(() => import("./pages/AdminConfig"));
const AdminEntitlements = lazyRouteComponent(
  () => import("./pages/AdminEntitlements"),
);
const AdminFeedback = lazyRouteComponent(() => import("./pages/AdminFeedback"));
const ContactFeedback = lazyRouteComponent(
  () => import("./pages/ContactFeedback"),
);

function RootLayout() {
  const { onPublicNavigation } = useAuth();
  const path = useRouterState({ select: (state) => state.location.pathname });
  useEffect(() => {
    if (!/^\/(portal|admin|live)(\/|$)/.test(path)) onPublicNavigation();
  }, [path, onPublicNavigation]);
  return (
    <GuildProvider enabled={!path.startsWith("/portal/meetings/")}>
      <Outlet />
    </GuildProvider>
  );
}

const rootRoute = new RootRoute({
  component: RootLayout,
});

const marketingRoute = new Route({
  getParentRoute: () => rootRoute,
  id: "marketing",
  component: MarketingLayout,
});

const optionalStringParam = z
  .preprocess((value) => {
    if (value === undefined || value === null) return undefined;
    return String(value);
  }, z.string())
  .optional();

const booleanParamValues = new Map<string, boolean>([
  ["true", true],
  ["1", true],
  ["false", false],
  ["0", false],
]);

const optionalBooleanParam = z.preprocess((value) => {
  if (value === undefined || value === null) return undefined;
  if (value === true || value === false) return value;
  const parsed = booleanParamValues.get(String(value).toLowerCase());
  return parsed;
}, z.boolean().optional());

const portalMeetingSearchSchema = z.object({
  meetingId: optionalStringParam,
  eventId: optionalStringParam,
  fullScreen: optionalBooleanParam,
}).parse;

const recordingLimitSearch = {
  limitType: z.enum(RECORDING_LIMIT_TYPES).optional().catch(undefined),
  limitSurface: z.enum(RECORDING_LIMIT_SURFACES).optional().catch(undefined),
};

function HomeEntry() {
  const { state } = useAuth();
  const { pathname, hash } = useRouterState({ select: (s) => s.location });
  if (pathname === "/" && hash !== "home" && hash !== "plans") {
    if (state === "unknown") return null;
    if (state === "authenticated") return <Navigate to="/portal" replace />;
  }
  return (
    <Suspense fallback={null}>
      <Home />
    </Suspense>
  );
}

const homeRoute = new Route({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomeEntry,
});

const joinSearchSchema = z.object({
  serverId: z
    .string()
    .regex(/^\d{17,20}$/)
    .optional(),
  historyId: z
    .string()
    .regex(/^\d{17,20}#.+$/)
    .max(512)
    .optional(),
});

const joinRoute = new Route({
  getParentRoute: () => marketingRoute,
  path: "join",
  component: Join,
  validateSearch: (search): z.infer<typeof joinSearchSchema> => {
    const parsed = joinSearchSchema.safeParse(search);
    return parsed.success
      ? parsed.data
      : { serverId: undefined, historyId: undefined };
  },
});

const promoRoute = new Route({
  getParentRoute: () => marketingRoute,
  path: "promo/$code",
  component: PromoLanding,
});

const upgradeRoute = new Route({
  getParentRoute: () => marketingRoute,
  path: "upgrade",
  component: Upgrade,
  validateSearch: z.object({
    ...recordingLimitSearch,
    source: z.enum(PURCHASE_SOURCES).catch("unknown").optional(),
    promo: z.string().optional(),
    offerChoice: z.enum(["automatic", "promotion"]).optional(),
    serverId: optionalStringParam,
    plan: z.enum(["basic", "pro"]).optional(),
    interval: z.enum(["month", "year"]).optional(),
    canceled: z
      .preprocess((value) => {
        if (value === "true") return true;
        if (value === "false") return false;
        return value;
      }, z.boolean().optional())
      .optional(),
  }).parse,
});

const upgradeSelectRoute = new Route({
  getParentRoute: () => marketingRoute,
  path: "upgrade/select-server",
  component: UpgradeServerSelect,
  validateSearch: z.object({
    ...recordingLimitSearch,
    source: z.enum(PURCHASE_SOURCES).catch("unknown").optional(),
    promo: z.string().optional(),
    offerChoice: z.enum(["automatic", "promotion"]).optional(),
    serverId: optionalStringParam,
    plan: z.enum(["basic", "pro"]).optional(),
    interval: z.enum(["month", "year"]).optional(),
    canceled: z
      .preprocess((value) => {
        if (value === "true") return true;
        if (value === "false") return false;
        return value;
      }, z.boolean().optional())
      .optional(),
  }).parse,
});

const upgradeSuccessRoute = new Route({
  getParentRoute: () => marketingRoute,
  path: "upgrade/success",
  component: UpgradeSuccess,
  validateSearch: z.object({
    ...recordingLimitSearch,
    source: z.enum(PURCHASE_SOURCES).catch("unknown").optional(),
    promo: z.string().optional(),
    offerChoice: z.enum(["automatic", "promotion"]).optional(),
    serverId: optionalStringParam,
    plan: z.enum(["basic", "pro"]).optional(),
    interval: z.enum(["month", "year"]).optional(),
    session_id: z.string().optional(),
  }).parse,
});

const liveMeetingRoute = new Route({
  getParentRoute: () => rootRoute,
  path: "live/$guildId/$meetingId",
  component: LiveMeeting,
});

const adminRoute = new Route({
  getParentRoute: () => rootRoute,
  path: "admin",
  component: SuperAdminLayout,
});

const portalRoute = new Route({
  getParentRoute: () => rootRoute,
  path: "portal",
  component: PortalLayout,
});

const portalIndexRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "/",
  component: PortalHome,
  validateSearch: z.object({
    range: z.coerce
      .string()
      .pipe(z.enum(["today", "7", "30"]))
      .optional()
      .catch(undefined),
  }).parse,
});

const portalSelectRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "select-server",
  component: ServerSelect,
  validateSearch: z.object({ promo: z.string().optional() }).parse,
});

const portalMyMeetingsRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "meetings",
  component: MyMeetings,
  validateSearch: meetingBrowseSearchSchema.parse,
});

const portalPersonalUploadRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "upload",
  component: PersonalUpload,
});

const portalPersonalSettingsRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "settings",
  component: PersonalSettings,
});

const portalMeetingDetailRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "meetings/$serverId/$meetingId",
  component: MeetingDetail,
  validateSearch: z.object({
    eventId: optionalStringParam,
    fullScreen: optionalBooleanParam,
  }).parse,
});

const portalServerRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "server/$serverId",
  component: PortalServerLayout,
  validateSearch: portalMeetingSearchSchema,
});

const portalLibraryRoute = new Route({
  getParentRoute: () => portalServerRoute,
  path: "library",
  component: Library,
  validateSearch: z.object({
    meetingId: optionalStringParam,
    eventId: optionalStringParam,
    fullScreen: optionalBooleanParam,
  }).parse,
});

const askSearchSchema = z.object({
  newChat: optionalBooleanParam,
  list: z.enum(["mine", "shared", "archived"]).optional(),
  conversationId: z.string().optional(),
  conversationServerId: optionalStringParam,
  messageId: z.string().optional(),
  meetingId: optionalStringParam,
  eventId: optionalStringParam,
  fullScreen: optionalBooleanParam,
}).parse;

const portalAccountAskRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "ask",
  component: Ask,
  validateSearch: askSearchSchema,
});

const portalAskRoute = new Route({
  getParentRoute: () => portalServerRoute,
  path: "ask",
  component: Ask,
  validateSearch: askSearchSchema,
});

const publicAskSearchSchema = z.object({
  messageId: z.string().optional(),
}).parse;

const publicAskRoute = new Route({
  getParentRoute: () => rootRoute,
  path: "share/ask/$serverId/$conversationId",
  component: PublicAsk,
  validateSearch: publicAskSearchSchema,
});

const publicMeetingRoute = new Route({
  getParentRoute: () => rootRoute,
  path: "share/meeting/$serverId/$shareId",
  component: PublicMeeting,
});

const portalBillingRoute = new Route({
  getParentRoute: () => portalServerRoute,
  path: "billing",
  component: Billing,
  validateSearch: z.object({
    plan: z.enum(["basic", "pro"]).optional(),
    promo: z.string().optional(),
    offerChoice: z.enum(["automatic", "promotion"]).optional(),
    interval: z.enum(["month", "year"]).optional(),
    source: z.enum(PURCHASE_SOURCES).catch("unknown").optional(),
    ...recordingLimitSearch,
  }).parse,
});

function PortalSettings() {
  const { serverId } = useParams({ from: "/portal/server/$serverId" });
  const { channelId } = useSearch({
    from: "/portal/server/$serverId/settings",
  });
  return (
    <Settings key={serverId} serverId={serverId} ruleChannelId={channelId} />
  );
}

const portalSettingsRoute = new Route({
  getParentRoute: () => portalServerRoute,
  path: "settings",
  component: PortalSettings,
  validateSearch: z.object({
    channelId: optionalStringParam,
  }).parse,
});

function PortalAdminConfigRedirect() {
  return <Navigate to="/admin/config" />;
}

function PortalAdminFeedbackRedirect() {
  return <Navigate to="/admin/feedback" />;
}

const portalAdminConfigRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "admin/config",
  component: PortalAdminConfigRedirect,
});

const portalAdminFeedbackRoute = new Route({
  getParentRoute: () => portalRoute,
  path: "admin/feedback",
  component: PortalAdminFeedbackRedirect,
});

const adminIndexRoute = new Route({
  getParentRoute: () => adminRoute,
  path: "/",
  component: AdminHome,
});

const adminConfigRoute = new Route({
  getParentRoute: () => adminRoute,
  path: "config",
  component: AdminConfig,
});

const adminEntitlementsRoute = new Route({
  getParentRoute: () => adminRoute,
  path: "entitlements",
  component: AdminEntitlements,
});

const adminFeedbackRoute = new Route({
  getParentRoute: () => adminRoute,
  path: "feedback",
  component: AdminFeedback,
});

const contactFeedbackRoute = new Route({
  getParentRoute: () => marketingRoute,
  path: "feedback",
  component: ContactFeedback,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  marketingRoute.addChildren([
    joinRoute,
    promoRoute,
    upgradeRoute,
    upgradeSelectRoute,
    upgradeSuccessRoute,
    contactFeedbackRoute,
  ]),
  liveMeetingRoute,
  adminRoute.addChildren([
    adminIndexRoute,
    adminConfigRoute,
    adminEntitlementsRoute,
    adminFeedbackRoute,
  ]),
  publicAskRoute,
  publicMeetingRoute,
  portalRoute.addChildren([
    portalIndexRoute,
    portalSelectRoute,
    portalMyMeetingsRoute,
    portalAccountAskRoute,
    portalPersonalUploadRoute,
    portalPersonalSettingsRoute,
    portalMeetingDetailRoute,
    portalServerRoute.addChildren([
      portalLibraryRoute,
      portalAskRoute,
      portalBillingRoute,
      portalSettingsRoute,
    ]),
    portalAdminConfigRoute,
    portalAdminFeedbackRoute,
  ]),
]);

export const router = new Router({
  routeTree,
  parseSearch: (searchString) => {
    const search = defaultParseSearch(searchString) as Record<string, unknown>;
    const params = new URLSearchParams(searchString);
    // Discord identifiers exceed safe integer precision when JSON-parsed.
    for (const key of [
      "serverId",
      "meetingServerId",
      "meetingId",
      "eventId",
      "channelId",
    ]) {
      const values = params.getAll(key);
      if (values.length === 1 && /^\d+$/.test(values[0])) {
        search[key] = values[0];
      }
    }
    return search;
  },
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
