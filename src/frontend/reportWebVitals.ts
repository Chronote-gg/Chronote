import { onFCP, onLCP, onINP, type Metric } from "web-vitals";
import { track } from "./services/analytics";

const pages = new Map([
  ["/", "home"],
  ["/join", "join"],
  ["/portal/meetings", "meetings"],
]);

function initialPage(path: string) {
  return /^\/portal\/server\/[^/]+\/ask\/?$/.test(path)
    ? "ask"
    : pages.get(path);
}

// Web Vitals describe the whole document, including client-side navigation.
// Pin the initial route and never pass through URLs, elements or metric IDs.
export function reportMetric(
  page: string,
  metric: Pick<Metric, "name" | "value">,
) {
  const entry = initialPage(page);
  if (
    !entry ||
    !["FCP", "LCP", "INP"].includes(metric.name) ||
    !Number.isFinite(metric.value) ||
    metric.value < 0
  )
    return;
  track("portal_performance", {
    entry,
    metric: metric.name,
    duration_ms: Math.round(metric.value),
  });
}

export default function reportWebVitals() {
  const page = window.location.pathname;
  if (!initialPage(page)) return;
  const record = (metric: Metric) => reportMetric(page, metric);
  onFCP(record);
  onLCP(record);
  onINP(record);
}
