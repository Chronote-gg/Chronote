import { onFCP, onLCP, onTTFB, onINP, type Metric } from "web-vitals";
import {
  RESPONSE_TIME_EVENT,
  responseTimeProperties,
  type WebView,
} from "../utils/responseTiming";
import { track } from "./services/analytics";

type ReportHandler = (metric: Pick<Metric, "name" | "value">) => void;

// A document can outlive several SPA routes. Keep its original entry view
// even when the browser reports the metric on page hide.
export function reportEntryTiming(view: WebView): ReportHandler {
  return ({ name, value }) => {
    if (name === "CLS") return;
    const properties = responseTimeProperties(
      { layer: "browser", operation: name, view },
      "success",
      value,
    );
    if (properties) track(RESPONSE_TIME_EVENT, properties);
  };
}

const reportWebVitals = (onPerfEntry?: ReportHandler) => {
  if (!onPerfEntry) return;
  onFCP(onPerfEntry);
  onLCP(onPerfEntry);
  onTTFB(onPerfEntry);
  onINP(onPerfEntry);
};

export default reportWebVitals;
