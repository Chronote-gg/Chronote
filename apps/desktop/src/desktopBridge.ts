export const invoke = <T>(command: string, args?: Record<string, unknown>) => {
  const tauriInvoke = window.__TAURI__?.core.invoke;
  if (!tauriInvoke) {
    return Promise.reject(
      new Error("Chronote Desktop is not running inside Tauri."),
    );
  }
  return tauriInvoke<T>(command, args);
};

export const formatError = (err: unknown, fallback: string) => {
  if (err instanceof Error) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
};
