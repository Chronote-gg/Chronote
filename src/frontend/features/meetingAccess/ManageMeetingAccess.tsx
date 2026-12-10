import { useEffect, useState } from "react";
import { Button } from "@mantine/core";
import { useDebouncedValue, useFocusReturn } from "@mantine/hooks";
import { IconLock } from "@tabler/icons-react";
import { trpc } from "../../services/trpc";
import { MeetingAccessModal } from "./MeetingAccessModal";
import { MeetingAccessAvailability } from "./MeetingAccessAvailability";
import { MeetingAccessRosterStatus } from "./MeetingAccessRosterStatus";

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

type AccessEditorProps = {
  input: { serverId: string; meetingId: string };
  picker: ReturnType<typeof useAccessMemberSearch>;
  saving: boolean;
  saveError?: string;
  onSave: (version: number, restrictedUserIds: string[] | null) => void;
  onClose: () => void;
};

function rosterLoadError(errorCode?: string, manageable?: boolean) {
  if (errorCode === "TOO_MANY_REQUESTS")
    return "Discord is rate limiting member lookups. Try again shortly.";
  if (errorCode) return "Couldn’t load meeting members. Try again.";
  if (manageable === false)
    return "Meeting access is temporarily unavailable. Try again shortly.";
}

function MeetingAccessEditor({
  input,
  picker,
  saving,
  saveError,
  onSave,
  onClose,
}: AccessEditorProps) {
  const roster = trpc.meetingAccess.state.useQuery(
    { ...input, includeMembers: true },
    { retry: false, refetchOnMount: "always" },
  );
  // Build a draft only after a roster read made for this opening.
  const current = roster.isFetchedAfterMount && roster.isSuccess && roster.data;

  if (current && current.manageable)
    return (
      <MeetingAccessModal
        state={current}
        {...picker}
        saving={saving}
        saveError={saveError}
        onSave={onSave}
        onClose={onClose}
      />
    );

  return (
    <MeetingAccessModal
      onClose={onClose}
      rosterStatus={
        <MeetingAccessRosterStatus
          message={
            roster.isFetching
              ? undefined
              : rosterLoadError(
                  roster.error?.data?.code ??
                    (roster.isError ? "UNKNOWN" : undefined),
                  current ? current.manageable : undefined,
                )
          }
          onRetry={() => void roster.refetch()}
          onClose={onClose}
        />
      }
    />
  );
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
  const state = trpc.meetingAccess.state.useQuery(
    { ...input, includeMembers: false },
    { retry: false },
  );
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
        <MeetingAccessEditor
          input={input}
          picker={picker}
          saving={update.isPending}
          saveError={accessSaveError(update.error)}
          onSave={save}
          onClose={close}
        />
      ) : null}
    </>
  );
}
