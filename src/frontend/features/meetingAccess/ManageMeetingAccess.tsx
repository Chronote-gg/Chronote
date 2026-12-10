import { useEffect, useState } from "react";
import { Button } from "@mantine/core";
import { useDebouncedValue, useFocusReturn } from "@mantine/hooks";
import { IconLock } from "@tabler/icons-react";
import { trpc } from "../../services/trpc";
import { MeetingAccessModal } from "./MeetingAccessModal";

type Props = {
  serverId: string;
  meetingId: string;
  opened: boolean;
  onOpenedChange: (opened: boolean) => void;
  onSaved: () => void;
};

export function ManageMeetingAccess({
  serverId,
  meetingId,
  opened,
  onOpenedChange,
  onSaved,
}: Props) {
  useFocusReturn({ opened });
  const [search, setSearch] = useState("");
  const [query] = useDebouncedValue(search.trim(), 250);
  const input = { serverId, meetingId };
  const utils = trpc.useUtils();
  const state = trpc.meetingAccess.state.useQuery(input, { retry: false });
  const showMatches = opened && query.length >= 2 && query === search.trim();
  const members = trpc.meetingAccess.searchMembers.useQuery(
    { ...input, query },
    { enabled: showMatches, retry: false },
  );
  const update = trpc.meetingAccess.update.useMutation({
    onSuccess: () => {
      onOpenedChange(false);
      setSearch("");
      onSaved();
      void utils.meetingAccess.state.invalidate(input);
    },
    onError: (error) => {
      if (error.data?.code === "CONFLICT")
        void utils.meetingAccess.state.invalidate(input);
    },
  });

  const close = () => {
    onOpenedChange(false);
    setSearch("");
    update.reset();
  };

  const save = (version: number, restrictedUserIds: string[] | null) => {
    update.mutate({ ...input, version, restrictedUserIds });
  };

  const canManage = !state.isError && state.data?.manageable === true;
  useEffect(() => {
    if (!canManage && opened) onOpenedChange(false);
  }, [canManage, opened, onOpenedChange]);

  if (!canManage || !state.data) return null;

  const saveError = update.error
    ? update.error.data?.code === "CONFLICT"
      ? "Meeting access changed while you were editing. Close and reopen to see the current access."
      : "Couldn’t save meeting access. Try again."
    : undefined;

  return (
    <>
      <Button
        variant="light"
        leftSection={<IconLock size={16} />}
        onClick={() => {
          update.reset();
          onOpenedChange(true);
        }}
      >
        Manage access
      </Button>
      {opened ? (
        <MeetingAccessModal
          state={state.data}
          matches={showMatches ? (members.data?.members ?? []) : []}
          search={search}
          searching={
            search.trim().length >= 2 && (!showMatches || members.isFetching)
          }
          searchFailed={showMatches && members.isError}
          saving={update.isPending}
          saveError={saveError}
          onSearch={setSearch}
          onSave={save}
          onClose={close}
        />
      ) : null}
    </>
  );
}
