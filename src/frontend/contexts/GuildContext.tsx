import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { trpc } from "../services/trpc";
import { useAuth } from "./AuthContext";

export type Guild = {
  id: string;
  name: string;
  icon?: string | null;
  canManage: boolean;
  canBrowse?: boolean;
};

type GuildContextValue = {
  guilds: Guild[];
  selectedGuildId: string | null;
  setSelectedGuildId: (id: string | null) => void;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
};

const GuildContext = createContext<GuildContextValue | undefined>(undefined);
const STORAGE_KEY = "mn-selected-guild";

const clearStoredGuild = () => {
  localStorage.removeItem(STORAGE_KEY);
};

const storeGuild = (id: string | null) => {
  if (id) {
    localStorage.setItem(STORAGE_KEY, id);
  } else {
    clearStoredGuild();
  }
};

const isGuildErrorWithData = (
  error: unknown,
): error is { data?: { code?: string } } =>
  Boolean(error && typeof error === "object" && "data" in error);

const resolveGuildError = (error: unknown) => {
  if (isGuildErrorWithData(error) && error.data?.code === "UNAUTHORIZED") {
    return "auth";
  }
  return "Unable to load your servers. Please re-login with the guilds scope.";
};

const syncSelectedGuild = (options: {
  selectedGuildId: string | null;
  guilds: Guild[];
  setSelectedGuildId: (value: string | null) => void;
}) => {
  const { selectedGuildId, guilds, setSelectedGuildId } = options;
  if (!selectedGuildId || guilds.length === 0) return;
  const stillMember = guilds.some((guild) => guild.id === selectedGuildId);
  if (stillMember) return;
  setSelectedGuildId(null);
  clearStoredGuild();
};

const applyGuildQueryState = (options: {
  authState: string;
  guildsData: Guild[] | null;
  guildError: unknown;
  selectedGuildId: string | null;
  setSelectedGuildId: (value: string | null) => void;
  setError: (value: string | null) => void;
}) => {
  const {
    authState,
    guildsData,
    guildError,
    selectedGuildId,
    setSelectedGuildId,
    setError,
  } = options;
  if (authState === "unauthenticated") {
    setSelectedGuildId(null);
    clearStoredGuild();
    setError("auth");
    return;
  }
  if (guildError) {
    const message = resolveGuildError(guildError);
    if (message === "auth") {
      setError("auth");
    } else {
      console.error("Guild fetch error", guildError);
      setError(message);
    }
    return;
  }
  if (guildsData) {
    syncSelectedGuild({
      selectedGuildId,
      guilds: guildsData,
      setSelectedGuildId,
    });
    setError(null);
  }
};

export function GuildProvider({
  children,
  enabled = true,
}: {
  children: React.ReactNode;
  enabled?: boolean;
}) {
  const [selectedGuildId, setSelectedGuildId] = useState<string | null>(() =>
    localStorage.getItem(STORAGE_KEY),
  );
  const [error, setError] = useState<string | null>(null);
  const {
    state: authState,
    protectedQueriesReady,
    navigationBlocked,
    actorKey,
  } = useAuth();
  const actor = actorKey;
  const [metadataActor, setMetadataActor] = useState<typeof actor>(actor);
  const actorMatches = metadataActor === actor;
  useEffect(() => {
    if (
      !actorMatches ||
      (!protectedQueriesReady &&
        !navigationBlocked &&
        authState === "unauthenticated")
    ) {
      setSelectedGuildId(null);
      clearStoredGuild();
      setMetadataActor(actor);
    }
  }, [
    actor,
    actorMatches,
    protectedQueriesReady,
    navigationBlocked,
    authState,
  ]);
  const guildQuery = trpc.servers.listEligible.useQuery(undefined, {
    retry: false,
    enabled: enabled && authState === "authenticated" && protectedQueriesReady,
    refetchOnWindowFocus: "always",
    refetchInterval: 60_000,
  });
  const guilds = useMemo(() => {
    if (authState !== "authenticated" || guildQuery.error || !enabled)
      return [];
    return (guildQuery.data?.guilds ?? []).map((guild) => ({
      ...guild,
      canManage: guild.canManage ?? false,
    }));
  }, [authState, guildQuery.data, guildQuery.error, enabled]);
  const loading =
    authState === "authenticated"
      ? !protectedQueriesReady || !actorMatches || guildQuery.isLoading
      : authState === "unknown";

  useEffect(() => {
    if (!protectedQueriesReady || !actorMatches) return;
    const data = Array.isArray(guildQuery.data?.guilds)
      ? guildQuery.data?.guilds
      : null;
    applyGuildQueryState({
      authState,
      guildsData: data,
      guildError: guildQuery.error,
      selectedGuildId,
      setSelectedGuildId,
      setError,
    });
  }, [
    authState,
    guildQuery.data,
    guildQuery.error,
    selectedGuildId,
    protectedQueriesReady,
    actorMatches,
  ]);

  const value = useMemo(
    () => ({
      guilds:
        actorMatches && (protectedQueriesReady || navigationBlocked)
          ? guilds
          : [],
      selectedGuildId:
        actorMatches && (protectedQueriesReady || navigationBlocked)
          ? selectedGuildId
          : null,
      setSelectedGuildId: (id: string | null) => {
        if (
          id &&
          (!protectedQueriesReady ||
            !actorMatches ||
            authState !== "authenticated" ||
            (!error &&
              guilds.length > 0 &&
              !guilds.some((guild) => guild.id === id)))
        ) {
          return;
        }
        setSelectedGuildId(id);
        storeGuild(id);
      },
      loading:
        navigationBlocked && actorMatches && !protectedQueriesReady
          ? false
          : loading,
      error,
      refresh: async () => {
        await guildQuery.refetch();
      },
    }),
    [
      authState,
      guilds,
      selectedGuildId,
      loading,
      error,
      guildQuery,
      actorMatches,
      protectedQueriesReady,
      navigationBlocked,
    ],
  );

  return (
    <GuildContext.Provider value={value}>{children}</GuildContext.Provider>
  );
}

export function useGuildContext(): GuildContextValue {
  const ctx = useContext(GuildContext);
  if (!ctx) {
    throw new Error("useGuildContext must be used within GuildProvider");
  }
  return ctx;
}
