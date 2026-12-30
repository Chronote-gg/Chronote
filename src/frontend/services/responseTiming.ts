import type { TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import type { AppRouter } from "../../trpc/router";
import {
  QUERY_TIMING_SAMPLE_RATE,
  RESPONSE_TIME_EVENT,
  startResponseTimer,
  timedProcedures,
  type WebTimingTarget,
  type WebView,
} from "../../utils/responseTiming";
import { track } from "./analytics";
import { getAuthRequestGeneration } from "./authRecovery";

const views: [RegExp, WebView][] = [
  [/^\/portal\/?$/, "home"],
  [/^\/portal\/meetings\/[^/]+\//, "meeting"],
  [/^\/portal\/(?:meetings|server\/[^/]+\/library)\/?$/, "meetings"],
  [/^\/portal\/(?:server\/[^/]+\/)?ask\/?$/, "ask"],
  [/^\/portal\/select-server\/?$/, "servers"],
  [/^\/(?:upgrade|portal\/server\/[^/]+\/billing)(?:\/|$)/, "billing"],
  [/^\/portal\/(?:server\/[^/]+\/)?settings\/?$/, "settings"],
  [/^\/portal\/upload\/?$/, "upload"],
  [/^\/live\//, "live"],
  [/^\/(?:portal\/)?admin(?:\/|$)/, "admin"],
  [/^\/(?:$|share\/|promo\/|join\/?$)/, "public"],
];

export function currentView(): WebView {
  const pathname = globalThis.location?.pathname ?? "";
  return views.find(([pattern]) => pattern.test(pathname))?.[1] ?? "other";
}

export function startWebTiming(target: WebTimingTarget, sampleRate = 1) {
  const generation = getAuthRequestGeneration();
  return startResponseTimer(
    target,
    (properties) => {
      if (generation === getAuthRequestGeneration())
        track(RESPONSE_TIME_EVENT, properties);
    },
    sampleRate,
  );
}

export const responseTimingLink: TRPCLink<AppRouter> =
  () =>
  ({ op, next }) => {
    if (op.type === "subscription" || !timedProcedures.has(op.path))
      return next(op);
    return observable((observer) => {
      const finish = startWebTiming(
        {
          layer: "client",
          operation: op.path,
          view: currentView(),
        },
        op.type === "query" ? QUERY_TIMING_SAMPLE_RATE : 1,
      );
      const subscription = next(op).subscribe({
        next(value) {
          finish("success");
          observer.next(value);
        },
        error(error) {
          finish(op.signal?.aborted ? "cancelled" : "error");
          observer.error(error);
        },
        complete: () => observer.complete(),
      });
      return () => {
        finish("cancelled");
        subscription.unsubscribe();
      };
    });
  };

export async function timeLiveRequest<T>(
  operation: "live.status" | "live.end",
  request: () => Promise<T>,
): Promise<T> {
  const finish = startWebTiming({ layer: "client", operation, view: "live" });
  try {
    const result = await request();
    finish("success");
    return result;
  } catch (error) {
    finish(
      error instanceof DOMException && error.name === "AbortError"
        ? "cancelled"
        : "error",
    );
    throw error;
  }
}
