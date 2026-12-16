import { lazy, Suspense, useState, type ReactNode } from "react";
import { Alert, Button, Text } from "@mantine/core";
import {
  trackOnboarding,
  type OnboardingEntry,
} from "../../services/onboardingAnalytics";

const Dialog = lazy(() =>
  import("./MeetingMemoryDialog").catch(() => ({
    default: () => (
      <Alert color="orange" role="alert">
        Couldn’t open meeting memory. Refresh the page and try again.
      </Alert>
    ),
  })),
);

export function MeetingMemoryControl({
  serverId,
  serverName,
  entry,
  children,
}: {
  serverId: string;
  serverName?: string;
  entry?: OnboardingEntry;
  children: (open: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState("");
  function start() {
    setResult("");
    if (entry)
      trackOnboarding(
        { serverId, entry },
        { action: "edit", setting: "memory" },
      );
    setOpen(true);
  }
  return (
    <>
      {children(start)}
      {result ? (
        <Text role="status" size="sm" c="teal">
          {result}
        </Text>
      ) : null}
      {open ? (
        <Suspense
          fallback={
            <Text size="sm" role="status">
              Opening meeting memory…
            </Text>
          }
        >
          <Dialog
            serverId={serverId}
            serverName={serverName}
            entry={entry}
            onClose={() => setOpen(false)}
            onSaved={(text: string) => {
              setResult(text);
              setOpen(false);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}

export function ServerMemoryButton({
  serverId,
  disabled,
}: {
  serverId?: string;
  disabled: boolean;
}) {
  if (!serverId) return null;
  return (
    <MeetingMemoryControl key={serverId} serverId={serverId}>
      {(open) => (
        <Button
          size="xs"
          variant="subtle"
          aria-haspopup="dialog"
          onClick={open}
          disabled={disabled}
        >
          Meeting memory
        </Button>
      )}
    </MeetingMemoryControl>
  );
}
