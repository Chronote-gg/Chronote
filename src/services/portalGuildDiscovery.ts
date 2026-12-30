import { AsyncLocalStorage } from "node:async_hooks";
import type { DiscordGuild } from "../repositories/types";

type Discovery = {
  userId: string;
  candidates: () => Promise<DiscordGuild[]>;
};

// Agent tools run after the HTTP response. Keep the OAuth lookup local to
// this call chain, out of stored runs, agent inputs and shared MCP caches.
const discovery = new AsyncLocalStorage<Discovery>();

export function createPortalDiscovery(
  userId: string,
  load: () => Promise<DiscordGuild[]>,
) {
  let pending: Promise<DiscordGuild[]> | undefined;
  function candidates() {
    pending ??= load().catch((error: unknown) => {
      // A later tool in the same run can try again after a failed lookup.
      pending = undefined;
      throw error;
    });
    return pending;
  }
  const scope = { userId, candidates };
  return <T>(run: () => T) => discovery.run(scope, run);
}

export function portalCandidates(userId: string) {
  const current = discovery.getStore();
  return current?.userId === userId ? current.candidates() : undefined;
}
