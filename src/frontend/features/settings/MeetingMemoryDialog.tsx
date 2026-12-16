import { useEffect, useState } from "react";
import { Alert, Button, Group, Modal, Stack, Text } from "@mantine/core";
import {
  trackOnboarding,
  type OnboardingEntry,
} from "../../services/onboardingAnalytics";
import { trpc } from "../../services/trpc";

const fresh = {
  retry: false,
  staleTime: 0,
  gcTime: 0,
  refetchOnWindowFocus: false,
};
const receipts = {
  enable: "Meeting memory is on for new meetings.",
  disable: "Meeting history is off for new notes.",
  reset: "Memory cleared. Only new meetings can add topics.",
};
type Change = keyof typeof receipts;
type Policy = { enabled: boolean; epoch: string | null; available: boolean };
type Props = {
  serverId: string;
  serverName?: string;
  entry?: OnboardingEntry;
  onClose: () => void;
  onSaved: (text: string) => void;
};

function TopicList({ serverId, epoch }: { serverId: string; epoch: string }) {
  const review = trpc.config.reviewMemory.useQuery({ serverId, epoch }, fresh);
  if (review.isError)
    return (
      <Text size="sm" role="alert">
        Couldn’t load topics. Reopen meeting memory to try again.
      </Text>
    );
  if (review.isFetching || !review.data)
    return (
      <Text size="sm" role="status">
        Checking recent meetings…
      </Text>
    );
  return (
    <Stack gap="xs">
      <Text size="xs" c="dimmed">
        From the last 12 meetings on this server. You’ll only see topics from
        meetings you can open.
      </Text>
      {review.data.length ? (
        review.data.map(({ topic, timestamp }) => (
          <Group
            key={timestamp + topic}
            gap="sm"
            align="baseline"
            wrap="nowrap"
          >
            <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
              {new Date(timestamp).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </Text>
            <Text size="sm" dir="auto" style={{ overflowWrap: "anywhere" }}>
              {topic}
            </Text>
          </Group>
        ))
      ) : (
        <Text size="sm" role="status">
          No recent topics to show.
        </Text>
      )}
    </Stack>
  );
}

function ConfirmChange({
  confirm,
  saving,
  onCancel,
  onConfirm,
}: {
  confirm: "reset" | "disable";
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <>
      <Text fw={600}>
        {confirm === "reset"
          ? "Clear earlier topics?"
          : "Turn off meeting history?"}
      </Text>
      <Text size="sm">
        Chronote will stop using earlier topics in future notes.{" "}
        {confirm === "reset" ? "New meetings can still add topics. " : ""}Your
        meetings and the server context you wrote will stay as they are.
      </Text>
      <Group justify="flex-end">
        <Button variant="subtle" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button color="red" loading={saving} onClick={onConfirm}>
          {confirm === "reset" ? "Clear memory" : "Turn off history"}
        </Button>
      </Group>
    </>
  );
}

function MemoryChoices({
  policy,
  serverId,
  save,
  saving,
}: {
  policy: Policy;
  serverId: string;
  save: (action: Change) => void;
  saving: boolean;
}) {
  const [confirm, setConfirm] = useState<"reset" | "disable">();
  const [show, setShow] = useState(false);
  if (confirm)
    return (
      <ConfirmChange
        confirm={confirm}
        saving={saving}
        onCancel={() => setConfirm(undefined)}
        onConfirm={() => save(confirm)}
      />
    );
  const active = policy.enabled && policy.available;
  return (
    <>
      <Text size="sm">{memoryStatus(policy)}</Text>
      <Text size="sm">
        Meeting memory helps Chronote follow recurring projects. It can use up
        to five short topics from the last 30 days, only when the voice channel
        and notes channel both match.
      </Text>
      <Text size="sm" c="dimmed">
        Only new meetings contribute. Private meetings are excluded. You can
        clear topics anytime without changing your notes or server context.
      </Text>
      {active && policy.epoch ? (
        <>
          <Button
            variant="light"
            aria-expanded={show}
            onClick={() => setShow(!show)}
          >
            {show ? "Hide topics" : "Review recent topics"}
          </Button>
          {show ? <TopicList serverId={serverId} epoch={policy.epoch} /> : null}
        </>
      ) : null}
      <Group justify="flex-end">
        {(policy.enabled || policy.epoch === null) && (
          <Button
            variant="subtle"
            disabled={saving}
            onClick={() => setConfirm("disable")}
          >
            Turn off history
          </Button>
        )}
        {policy.enabled ? (
          <Button
            variant="light"
            disabled={saving}
            onClick={() => setConfirm("reset")}
          >
            Clear memory
          </Button>
        ) : policy.available ? (
          <Button loading={saving} onClick={() => save("enable")}>
            Turn on meeting memory
          </Button>
        ) : null}
      </Group>
    </>
  );
}

function memoryStatus(policy: Policy) {
  if (!policy.available) return "Meeting memory is currently unavailable.";
  if (policy.enabled) return "Meeting memory is on.";
  if (policy.epoch === null)
    return "Chronote currently uses excerpts from recent meetings in the same voice channel. Turn on meeting memory to replace those excerpts with short topics.";
  return "Meeting history is off. Chronote uses only the current meeting and the context you provide.";
}

export default function MeetingMemoryDialog({
  serverId,
  serverName,
  entry,
  onClose,
  onSaved,
}: Props) {
  const current = trpc.config.meetingMemory.useQuery({ serverId }, fresh);
  const change = trpc.config.changeMemory.useMutation();
  const [failed, setFailed] = useState(false);
  const saving = change.isPending;
  useEffect(() => {
    if (current.isError && entry)
      trackOnboarding(
        { entry, serverId },
        { action: "load_failed", setting: "memory" },
      );
  }, [entry, current.isError, serverId]);
  async function save(action: Change) {
    if (!current.data || saving || current.isFetching) return;
    try {
      await change.mutateAsync({ serverId, action, epoch: current.data.epoch });
    } catch {
      setFailed(true);
      if (entry)
        trackOnboarding(
          { entry, serverId },
          { action: "save_failed", setting: "memory" },
        );
      return;
    }
    if (entry)
      trackOnboarding(
        { entry, serverId },
        { action: "saved", setting: "memory" },
      );
    onSaved(receipts[action]);
  }
  return (
    <Modal
      opened
      title="Meeting memory"
      onClose={saving ? () => {} : onClose}
      closeOnEscape={!saving}
      closeOnClickOutside={!saving}
      withCloseButton={!saving}
      centered
    >
      <Stack gap="md" className="ph-no-capture ph-mask">
        {serverName ? (
          <Text size="sm" c="dimmed" style={{ overflowWrap: "anywhere" }}>
            {serverName}
          </Text>
        ) : null}
        {failed || current.isError ? (
          <Alert color="orange" role="alert">
            Couldn’t confirm the current settings. Reload them before making
            another change.
            <Button
              variant="subtle"
              onClick={() => {
                setFailed(false);
                void current.refetch();
              }}
            >
              Reload settings
            </Button>
          </Alert>
        ) : current.isFetching || !current.data ? (
          <Text role="status">Checking settings…</Text>
        ) : (
          <MemoryChoices
            policy={current.data}
            serverId={serverId}
            saving={saving}
            save={save}
          />
        )}
      </Stack>
    </Modal>
  );
}
