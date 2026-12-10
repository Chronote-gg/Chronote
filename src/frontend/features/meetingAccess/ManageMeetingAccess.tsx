import { useEffect, useState } from "react";
import { Button } from "@mantine/core";
import { useDebouncedValue, useFocusReturn } from "@mantine/hooks";
import { IconLock } from "@tabler/icons-react";
import { trpc } from "../../services/trpc";
import { MeetingAccessModal } from "./MeetingAccessModal";
import { MeetingAccessAvailability } from "./MeetingAccessAvailability";

type Props = {
  serverId: string;
  meetingId: string;
  opened: boolean;
  onOpenedChange: (opened: boolean) => void;
  onSaved: () => void;
};

function useAccessMemberSearch(
  input: { serverId: string; meetingId: string },
  opened: boolean,
) {
  const [search, setSearch] = useState("");
  const text = search.trim();
  const [query] = useDebouncedValue(text, 250);
  const showMatches = opened && query.length >= 2 && query === text;
  const result = trpc.meetingAccess.searchMembers.useQuery(
    { ...input, query },
    { enabled: showMatches, retry: false },
  );

  return {
    matches: showMatches ? (result.data?.members ?? []) : [],
    search,
    searching: text.length >= 2 && (!showMatches || result.isFetching),
    searchFailed: showMatches && result.isError,
    onSearch: setSearch,
  };
}

function accessSaveError(error: { data?: { code?: string } | null } | null) {
  if (!error) return undefined;
  if (error.data?.code === "CONFLICT")
    return "Meeting access changed while you were editing. Close and reopen to see the current access.";
  return "Couldn’t save meeting access. Try again.";
}

export function ManageMeetingAccess({
  serverId,
  meetingId,
  opened,
  onOpenedChange,
  onSaved,
}: Props) {
  useFocusReturn({ opened });
  const input = { serverId, meetingId };
  const utils = trpc.useUtils();
  const state = trpc.meetingAccess.state.useQuery(input, { retry: false });
  const picker = useAccessMemberSearch(input, opened);
  const update = trpc.meetingAccess.update.useMutation({
    onSuccess: () => {
      onOpenedChange(false);
      picker.onSearch("");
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
    picker.onSearch("");
    update.reset();
  };

  const save = (version: number, restrictedUserIds: string[] | null) => {
    update.mutate({ ...input, version, restrictedUserIds });
  };

  const canManage = !state.isError && state.data?.manageable === true;
  useEffect(() => {
    if (!canManage && opened) onOpenedChange(false);
  }, [canManage, opened, onOpenedChange]);

  if (!canManage || !state.data)
    return (
      <MeetingAccessAvailability
        manageable={state.data?.manageable}
        errorCode={state.error?.data?.code}
        checking={state.isFetching}
        onRetry={() => void state.refetch()}
      />
    );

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
          {...picker}
          saving={update.isPending}
          saveError={accessSaveError(update.error)}
          onSave={save}
          onClose={close}
        />
      ) : null}
    </>
  );
}
