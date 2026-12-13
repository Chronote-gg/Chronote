import { MEETING_STATUS } from "../../../../types/meetingLifecycle";
import type { LiveMeetingStatus } from "../../../../types/liveMeeting";
import { ManageMeetingAccess } from "../../../features/meetingAccess/ManageMeetingAccess";
import { trpc } from "../../../services/trpc";

const activeStatuses: ReadonlySet<LiveMeetingStatus> = new Set([
  MEETING_STATUS.STARTING,
  MEETING_STATUS.IN_PROGRESS,
  MEETING_STATUS.PROCESSING,
]);

type Props = {
  drawerOpened: boolean;
  serverId: string | null;
  meetingId: string | null;
  ownershipScope?: "guild" | "personal";
  canManageGuild: boolean;
  status: LiveMeetingStatus;
  opened: boolean;
  onOpenedChange: (opened: boolean) => void;
  invalidateMeetingLists: () => Promise<void>;
};

export function MeetingDrawerAccess({
  drawerOpened,
  serverId,
  meetingId,
  ownershipScope,
  canManageGuild,
  status,
  opened,
  onOpenedChange,
  invalidateMeetingLists,
}: Props) {
  const utils = trpc.useUtils();
  if (!drawerOpened || !canManageGuild || !serverId || !meetingId) return null;
  if (ownershipScope === "personal" || serverId.startsWith("personal:"))
    return null;
  if (activeStatuses.has(status)) return null;

  return (
    <ManageMeetingAccess
      opened={opened}
      onOpenedChange={onOpenedChange}
      serverId={serverId}
      meetingId={meetingId}
      onSaved={() => {
        const input = { serverId, meetingId };
        // Clear cached protected data before fetching under the new rules.
        void utils.meetings.detail.reset(input);
        void utils.meetingShares.getShareState.reset(input);
        void invalidateMeetingLists();
      }}
    />
  );
}
