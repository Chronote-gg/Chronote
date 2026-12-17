import { buildApiUrl } from "./apiClient";

export function connectNotion() {
  const redirect = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const url = `${buildApiUrl("/api/notion/connect")}?redirect=${encodeURIComponent(
    redirect,
  )}`;
  window.location.assign(url);
}
