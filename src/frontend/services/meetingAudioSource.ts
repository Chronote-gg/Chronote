import { buildApiUrl } from "./apiClient";

// Personal recordings get a new signature on each read. The object path stays the same.
export function meetingAudioKey(url: string) {
  return url.split("?", 1)[0];
}

export function meetingAudioSource(url: string) {
  if (!url.startsWith("/api/meetings/")) return { src: url };
  return {
    src: new URL(buildApiUrl(url), window.location.origin).href,
    crossOrigin: "use-credentials" as const,
  };
}
