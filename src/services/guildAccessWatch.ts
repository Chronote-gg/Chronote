const watches = new Map<string, Set<() => void>>();

export function invalidateGuildAccess(guildId: string) {
  for (const invalidate of watches.get(guildId) ?? []) invalidate();
}

// A gateway event can arrive while a read is in flight. Never reuse that result.
// The interval also covers changes received by a different process.
export function watchGuildAccess(
  guildId: string,
  verify: () => Promise<boolean>,
  now = Date.now,
) {
  let closed = false;
  let validUntil = 0;
  let revision = 0;
  const listeners = watches.get(guildId) ?? new Set<() => void>();
  watches.set(guildId, listeners);
  const invalidate = () => {
    validUntil = 0;
    revision++;
  };
  listeners.add(invalidate);
  const current = () => !closed && now() < validUntil;
  return {
    current,
    async allowed() {
      if (closed) return false;
      if (current()) return true;
      const started = revision;
      const expires = now() + 30_000;
      try {
        if (!(await verify()) || closed || revision !== started) return false;
        validUntil = expires;
        return current();
      } catch {
        return false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.delete(invalidate);
      if (!listeners.size) watches.delete(guildId);
    },
  };
}
