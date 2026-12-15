import { useEffect, useEffectEvent } from "react";

// Event subscriptions are asynchronous. Strict Mode and quick navigation can
// both unmount a subscriber before Tauri returns its unlisten function.
export function useNativeEvent<T>(
  name: string,
  enabled: boolean,
  receive: (payload: T) => void,
) {
  const onEvent = useEffectEvent(receive);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let unsubscribe: (() => void) | undefined;
    void window.__TAURI__?.event
      ?.listen<T>(name, ({ payload }) => {
        if (alive) onEvent(payload);
      })
      .then((remove) => {
        if (alive) unsubscribe = remove;
        else remove();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, [name, enabled]);
}
