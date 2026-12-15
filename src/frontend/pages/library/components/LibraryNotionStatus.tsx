import { Anchor, Group, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useId } from "react";
import { trpc } from "../../../services/trpc";

export function LibraryNotionStatus({ serverId }: { serverId: string }) {
  const navigate = useNavigate();
  const messageId = useId();
  const { data } = trpc.notion.automationStatus.useQuery({ serverId });
  const automation = data?.automation;
  if (!data?.configured || !automation) return null;
  if (
    automation.enabled &&
    automation.ownerConnected &&
    !automation.lastError
  ) {
    return null;
  }
  return (
    <Group gap="xs" data-testid="library-notion-status">
      <Text id={messageId} size="sm">
        {automation.enabled
          ? "Notion exports need attention."
          : "Notion exports are paused."}
      </Text>
      <Anchor
        component="button"
        type="button"
        size="sm"
        aria-describedby={messageId}
        onClick={() =>
          void navigate({
            to: "/portal/server/$serverId/settings",
            params: { serverId },
          })
        }
      >
        Review settings
      </Anchor>
    </Group>
  );
}
