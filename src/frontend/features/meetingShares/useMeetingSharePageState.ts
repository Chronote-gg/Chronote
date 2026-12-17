import { useParams } from "@tanstack/react-router";
import type { MeetingCapturePresentation } from "../../../utils/meetingCaptureNotice";
import { trpc } from "../../services/trpc";
import { useAuth } from "../../contexts/AuthContext";
import type { MeetingEvent } from "../../../types/meetingTimeline";

type MeetingShareVisibility = "server" | "public";

export type MeetingShareMeta = {
  shareId: string;
  visibility: MeetingShareVisibility;
  sharedAt?: string;
  sharedByTag?: string;
};

export type SharedMeeting = MeetingCapturePresentation & {
  title: string;
  summarySentence?: string;
  summaryLabel?: string;
  timestamp: string;
  duration: number;
  tags: string[];
  notes: string;
  transcript: string;
  transcriptAccessEnabled?: boolean;
  archivedAt?: string;
  attendees: string[];
  events: MeetingEvent[];
};

export type MeetingSharePageState = {
  meeting: SharedMeeting | null;
  share: MeetingShareMeta | null;
  isLoading: boolean;
  hasError: boolean;
  needsAuthHint: boolean;
  authState: ReturnType<typeof useAuth>["state"];
};

type MeetingShareRouteParams = {
  serverId?: string;
  shareId?: string;
};

function loadingShare(
  authState: MeetingSharePageState["authState"],
  signedIn: boolean,
  query: {
    isLoading: boolean;
    isFetchedAfterMount: boolean;
    isFetching: boolean;
  },
) {
  if (authState !== "authenticated") return authState === "unknown";
  return (
    !signedIn ||
    query.isLoading ||
    (!query.isFetchedAfterMount && query.isFetching)
  );
}

export function useMeetingSharePageState(): MeetingSharePageState {
  const auth = useAuth();
  const { serverId, shareId }: MeetingShareRouteParams = useParams({
    strict: false,
  });
  const signedIn = auth.state === "authenticated" && auth.protectedQueriesReady;
  const query = trpc.meetingShares.getSharedMeeting.useQuery(
    { serverId: serverId ?? "", shareId: shareId ?? "" },
    {
      enabled: signedIn && !!serverId && !!shareId,
      retry: false,
      gcTime: 0,
      refetchOnMount: "always",
      refetchInterval: 30_000,
    },
  );
  const data =
    signedIn && !query.error && query.isFetchedAfterMount
      ? query.data
      : undefined;
  const isLoading = loadingShare(auth.state, signedIn, query);
  return {
    meeting: data?.meeting ?? null,
    share: data?.share ?? null,
    isLoading,
    hasError: !isLoading && !data,
    needsAuthHint: auth.state === "unauthenticated",
    authState: auth.state,
  };
}
