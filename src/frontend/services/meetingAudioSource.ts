import { buildApiUrl } from "./apiClient";

export function meetingAudioSource(url: string) {
  if (!url.startsWith("/api/meetings/")) return { src: url };
  return {
    src: new URL(buildApiUrl(url), window.location.origin).href,
    crossOrigin: "use-credentials" as const,
  };
}
