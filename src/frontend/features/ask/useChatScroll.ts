import { useEffect, useRef, useState, type RefObject } from "react";

export function useChatScroll(
  viewportRef: RefObject<HTMLDivElement | null>,
  thread: string | null,
  count: number,
  textLength: number,
  pending: boolean,
) {
  const [away, setAway] = useState(false);
  const following = useRef(true);
  const wasPending = useRef(false);
  const visible = count > 0 || pending;
  useEffect(() => {
    const viewport = viewportRef.current;
    following.current = true;
    setAway(false);
    if (!viewport) return;
    let last = viewport.scrollTop;
    function track() {
      if (!viewport) return;
      const distance =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      if (distance <= 32) following.current = true;
      else if (viewport.scrollTop < last) following.current = false;
      setAway(!following.current);
      last = viewport.scrollTop;
    }
    viewport.addEventListener("scroll", track, { passive: true });
    return () => viewport.removeEventListener("scroll", track);
  }, [viewportRef, thread, visible]);

  function jump() {
    const viewport = viewportRef.current;
    if (!viewport) return;
    following.current = true;
    setAway(false);
    viewport.scrollTo({ top: viewport.scrollHeight, behavior: "auto" });
  }

  useEffect(() => {
    const viewport = viewportRef.current;
    if (pending && !wasPending.current) {
      following.current = true;
      setAway(false);
    }
    wasPending.current = pending;
    if (!viewport || !following.current) return;
    viewport.scrollTo({
      top: viewport.scrollHeight,
      behavior:
        pending &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "smooth"
          : "auto",
    });
  }, [viewportRef, thread, count, textLength, pending]);

  return { away, jump };
}
