import { useState } from "react";
import { useDebouncedValue } from "@mantine/hooks";
import { trpc } from "../../services/trpc";
export function useAccessMemberSearch(
  input: { serverId: string; meetingId: string },
  opened: boolean,
) {
  const [search, setSearch] = useState("");
  const text = search.trim();
  const [query] = useDebouncedValue(text, 250);
  const showMatches = opened && query.length >= 2 && query === text;
  const result = trpc.meetingAccess.searchMembers.useQuery(
    { ...input, query },
    { enabled: showMatches, retry: false, gcTime: 0, staleTime: 0 },
  );

  return {
    matches: showMatches && !result.error ? (result.data?.members ?? []) : [],
    search,
    searching: text.length >= 2 && (!showMatches || result.isFetching),
    searchFailed: showMatches && result.isError,
    onSearch: setSearch,
  };
}
