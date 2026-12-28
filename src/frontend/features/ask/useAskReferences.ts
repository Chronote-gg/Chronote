import { useState, useCallback } from "react";
import { trpc } from "../../services/trpc";
import type { Reference } from "./references";
import { refreshAccess } from "./useAskConversationQueries";

export function useAskReferences(serverId: string | null) {
  const [requested, setRequested] = useState<string | null>(null);
  const requestReferences = useCallback(
    () => setRequested(serverId),
    [serverId],
  );
  const enabled = Boolean(serverId && serverId === requested);
  const query = trpc.ask.references.useQuery(
    { serverId: serverId ?? "" },
    { ...refreshAccess, enabled },
  );
  const labels =
    enabled && query.isFetchedAfterMount && !query.error
      ? query.data
      : undefined;
  const references: Reference[] = labels
    ? [
        ...labels.channels.map((name): Reference => ({ kind: "#", name })),
        ...labels.people.map((name): Reference => ({ kind: "@", name })),
      ]
    : [];
  return {
    references,
    loadingReferences: enabled && query.isFetching,
    requestReferences,
    referenceError: enabled && query.isError,
  };
}
