import { describe, expect, jest, test } from "@jest/globals";
import reportWebVitals, {
  reportEntryTiming,
} from "../../src/frontend/reportWebVitals";
import { track } from "../../src/frontend/services/analytics";
import { onCLS, onFCP, onINP, onLCP, onTTFB } from "web-vitals";

jest.mock("../../src/frontend/services/analytics", () => ({
  track: jest.fn(),
}));
jest.mock("web-vitals", () => ({
  onCLS: jest.fn(),
  onFCP: jest.fn(),
  onLCP: jest.fn(),
  onTTFB: jest.fn(),
  onINP: jest.fn(),
}));

describe("reportWebVitals", () => {
  test("invokes web vitals callbacks when handler is provided", () => {
    const handler = jest.fn();
    reportWebVitals(handler);
    expect(onCLS).not.toHaveBeenCalled();
    expect(onFCP).toHaveBeenCalledWith(handler);
    expect(onLCP).toHaveBeenCalledWith(handler);
    expect(onTTFB).toHaveBeenCalledWith(handler);
    expect(onINP).toHaveBeenCalledWith(handler);
  });

  test("only millisecond values reach analytics, with no entry data or metric ID", () => {
    const report = reportEntryTiming("home");
    report({ name: "CLS", value: 0.1 });
    report({ name: "FCP", value: -1 });
    report({ name: "LCP", value: NaN });
    const metric = {
      name: "INP" as const,
      value: 123.6,
      id: "hidden",
      entries: [{ name: "sensitive" }],
    };
    report(metric);
    expect(jest.mocked(track).mock.calls).toEqual([
      [
        "response_time_measured",
        {
          layer: "browser",
          operation: "INP",
          view: "home",
          event_version: 1,
          duration_ms: 124,
          outcome: "success",
        },
      ],
    ]);
  });

  test("does nothing when handler is missing", () => {
    if (jest.isMockFunction(onCLS)) onCLS.mockClear();
    if (jest.isMockFunction(onFCP)) onFCP.mockClear();
    if (jest.isMockFunction(onLCP)) onLCP.mockClear();
    if (jest.isMockFunction(onTTFB)) onTTFB.mockClear();
    if (jest.isMockFunction(onINP)) onINP.mockClear();

    reportWebVitals();
    expect(onCLS).not.toHaveBeenCalled();
    expect(onFCP).not.toHaveBeenCalled();
    expect(onLCP).not.toHaveBeenCalled();
    expect(onTTFB).not.toHaveBeenCalled();
    expect(onINP).not.toHaveBeenCalled();
  });
});
