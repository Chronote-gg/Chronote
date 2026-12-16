import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { onFCP, onINP, onLCP, type LCPMetric } from "web-vitals";
import reportWebVitals from "../../src/frontend/reportWebVitals";
import { track } from "../../src/frontend/services/analytics";

jest.mock("web-vitals", () => ({
  onFCP: jest.fn(),
  onLCP: jest.fn(),
  onINP: jest.fn(),
}));
jest.mock("../../src/frontend/services/analytics", () => ({
  track: jest.fn(),
}));

afterEach(() => {
  jest.clearAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("reportWebVitals", () => {
  test("records all three timings against the initial route, even after client navigation", () => {
    window.history.replaceState(null, "", "/join?serverId=123&via=welcome");
    reportWebVitals();
    const observer = jest.mocked(onLCP).mock.calls[0][0];
    expect(onFCP).toHaveBeenCalledWith(observer);
    expect(onINP).toHaveBeenCalledWith(observer);
    window.history.replaceState(null, "", "/portal/meetings");
    observer({
      name: "LCP",
      value: 784.9,
      id: "example",
      entries: [{ name: "sensitive-element" }],
    } as LCPMetric);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("portal_performance", {
      entry: "join",
      metric: "LCP",
      duration_ms: 785,
    });
  });

  test("skips observers for individual meetings and private links", () => {
    window.history.replaceState(null, "", "/portal/meetings/server/id");
    reportWebVitals();
    expect(onFCP).not.toHaveBeenCalled();
    expect(onLCP).not.toHaveBeenCalled();
    expect(onINP).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });
});
