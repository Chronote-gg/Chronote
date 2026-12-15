import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGuildContext } from "../../contexts/GuildContext";
import { trpc } from "../../services/trpc";
import type { AskContextMeeting } from "./AskStartingState";

type Preview =
  | { meeting: AskContextMeeting; message?: never; retry?: never }
  | { message: string; meeting?: never; retry?: () => void };

function useMeetingPreview(
  serverId: string,
  id: string,
  pending: boolean,
): Preview {
  const { selectedGuildId, loading } = useGuildContext();
  const matching = serverId === selectedGuildId;
  const query = trpc.ask.linkedMeeting.useQuery(
    { serverId, id },
    {
      enabled: matching && !loading && !pending,
      retry: false,
      gcTime: 0,
      refetchOnMount: "always",
      refetchOnWindowFocus: false,
    },
  );
  if (pending) return { message: "Wait for the current answer to finish." };
  const unavailable = {
    message: "This meeting is unavailable to your account.",
  };
  if (!loading && !matching) return unavailable;
  if (loading || query.isPending || query.isFetching)
    return { message: "Checking meeting access..." };
  if (query.isError) {
    const code = query.error.data?.code;
    if (code === "FORBIDDEN" || code === "UNAUTHORIZED") return unavailable;
    return {
      message: "Couldn’t check access. Try again or close this window.",
      retry: () => void query.refetch(),
    };
  }
  if (query.data?.id !== id) return unavailable;
  return { meeting: query.data };
}

type LinkActions = {
  pending: boolean;
  onUse: (meeting: AskContextMeeting) => void;
};

export function AskMeetingLink({
  id,
  ...actions
}: LinkActions & { id?: string }) {
  if (!id) return null;
  return <LinkedMeetingDialog key={id} id={id} {...actions} />;
}

function LinkedMeetingDialog({
  id,
  pending,
  onUse,
}: LinkActions & { id: string }) {
  const { serverId } = useParams({ from: "/portal/server/$serverId/ask" });
  const navigate = useNavigate();
  const {
    meeting: available,
    message,
    retry,
  } = useMeetingPreview(serverId, id, pending);
  const close = () =>
    void navigate({
      to: "/portal/server/$serverId/ask",
      params: { serverId },
      replace: true,
      search: (prev) => ({ ...prev, contextMeetingId: undefined }),
    });
  return (
    <Modal
      opened
      centered
      title="Ask about this meeting"
      closeButtonProps={{ "aria-label": "Close meeting preview" }}
      onClose={close}
      size="sm"
    >
      <Stack gap="md">
        {available ? (
          <>
            <Stack gap={2}>
              <Text fw={600} style={{ overflowWrap: "anywhere" }}>
                {available.title}
              </Text>
              <Text c="dimmed" size="sm">
                {new Date(available.timestamp).toLocaleString()}
              </Text>
            </Stack>
            <Text size="sm">
              Add this meeting to a new chat. You can remove it before sending
              your question.
            </Text>
          </>
        ) : (
          <Text role="status" size="sm">
            {message}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={close}>
            {available ? "Cancel" : "Close"}
          </Button>
          {retry ? <Button onClick={retry}>Try again</Button> : null}
          {available ? (
            <Button
              onClick={() => {
                onUse(available);
                close();
              }}
            >
              Use meeting
            </Button>
          ) : null}
        </Group>
      </Stack>
    </Modal>
  );
}
