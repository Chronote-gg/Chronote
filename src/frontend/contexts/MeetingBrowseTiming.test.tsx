import { StrictMode } from "react";
import { renderHook } from "@testing-library/react";
import { track } from "../services/analytics";
import { useMeetingListTiming } from "./MeetingBrowseContext";

jest.mock("../services/analytics", () => ({ track: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

type Visit = { view?: "home" | "meetings"; loading: boolean; error?: boolean };

function openList(initialProps: Visit) {
  return renderHook(
    ({ view, loading, error }: Visit) =>
      useMeetingListTiming(view, loading, Boolean(error)),
    { initialProps, wrapper: StrictMode },
  );
}

test("one list wait per visit excludes background refreshes and disabled routes", async () => {
  const { rerender, unmount } = openList({ loading: false });
  rerender({ view: "home", loading: true });
  await Promise.resolve();
  expect(track).not.toHaveBeenCalled();
  rerender({ view: "home", loading: false });
  rerender({ view: "home", loading: true });
  rerender({ view: "home", loading: false });
  rerender({ view: "meetings", loading: false, error: true });
  unmount();
  await Promise.resolve();
  expect(
    jest
      .mocked(track)
      .mock.calls.map(([, props]) => [
        props?.view,
        props?.operation,
        props?.outcome,
      ]),
  ).toEqual([
    ["home", "meetings.ready", "success"],
    ["meetings", "meetings.ready", "error"],
  ]);
});

test("leaving before results cancels only the previous visit", async () => {
  const { rerender } = openList({ view: "home", loading: true });
  await Promise.resolve();
  expect(track).not.toHaveBeenCalled();
  rerender({ view: "meetings", loading: true });
  await Promise.resolve();
  expect(track).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith(
    "response_time_measured",
    expect.objectContaining({ view: "home", outcome: "cancelled" }),
  );
  rerender({ view: "meetings", loading: false });
  expect(track).toHaveBeenCalledTimes(2);
});
