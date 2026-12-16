import { Center, Drawer, Loader, Text } from "@mantine/core";
import { useEffect, useState, type ComponentProps } from "react";
import { trpc } from "../../../services/trpc";
import { uiOverlays } from "../../../uiTokens";

type Viewer = typeof import("./MeetingDetailDrawer");
type Props = ComponentProps<Viewer["default"]>;

// Only code survives navigation. Meeting data stays in the session-scoped query cache.
let loaded: Viewer | undefined;
let loading: Promise<Viewer | null> | undefined;

export function prepareMeetingDrawer() {
  loading ??= import("./MeetingDetailDrawer").then(
    (module) => {
      loaded = module;
      return module;
    },
    () => {
      loading = undefined;
      return null;
    },
  );
  return loading;
}

// Touchscreens don't have a hover interval to warm the code before a tap.
export function useTouchMeetingDrawer(hasMeetings: boolean) {
  useEffect(() => {
    if (
      !hasMeetings ||
      !window.matchMedia?.("(pointer: coarse) and (hover: none)").matches
    )
      return;
    const { connection } = navigator as Navigator & {
      connection?: { saveData?: boolean };
    };
    if (!connection?.saveData) void prepareMeetingDrawer();
  }, [hasMeetings]);
}

function OpeningMeeting({
  selectedGuildId,
  selectedMeetingId,
  onClose,
  failed,
}: Props & { failed: boolean }) {
  // Begin the authorized read in parallel with the viewer download.
  trpc.meetings.detail.useQuery(
    { serverId: selectedGuildId ?? "", meetingId: selectedMeetingId ?? "" },
    { enabled: Boolean(selectedGuildId && selectedMeetingId && !failed) },
  );

  return (
    <Drawer
      opened
      onClose={onClose}
      position="right"
      size="xl"
      title={failed ? "Couldn’t open meeting" : "Opening meeting"}
      overlayProps={uiOverlays.modal}
      transitionProps={{ duration: 0 }}
    >
      {failed ? (
        <Text role="alert">
          The meeting viewer couldn’t load. Refresh this page to try again.
        </Text>
      ) : (
        <Center py="xl" role="status">
          <Loader color="brand" size="sm" />
          <Text ml="sm">Loading meeting…</Text>
        </Center>
      )}
    </Drawer>
  );
}

function SelectedMeeting(props: Props) {
  const [viewer, setViewer] = useState<Viewer | null | undefined>(loaded);
  useEffect(() => {
    if (viewer !== undefined) return;
    let current = true;
    void prepareMeetingDrawer().then((module) => {
      if (current) setViewer(module);
    });
    return () => {
      current = false;
    };
  }, [viewer]);

  if (!viewer) return <OpeningMeeting {...props} failed={viewer === null} />;
  const DrawerContents = viewer.default;
  return <DrawerContents {...props} />;
}

export default function MeetingDrawerRoute(props: Props) {
  return props.opened ? <SelectedMeeting {...props} /> : null;
}
