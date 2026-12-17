import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  applyVisualDefaults,
  visualContext,
  waitForVisualReady,
} from "./visualUtils";

const runVisual = process.env.PW_VISUAL === "true";
const desktopUrl = "http://127.0.0.1:1420";

type DesktopMockState = {
  user: {
    id: string;
    username: string;
    avatar: string | null;
    scopes: string[];
  } | null;
  recording: {
    isRecording: boolean;
    startedAt?: string;
  };
  signals: {
    isRecording: boolean;
    sources: Array<{
      sourceId: string;
      kind: string;
      label: string;
      peakLevel: number;
      rmsLevel: number;
      sampleCount: number;
      updatedAtEpochMs: number;
    }>;
  };
  job: {
    uploadId: string;
    status: "queued" | "processing" | "complete" | "paused";
    errorMessage?: string;
    meetingGuildId?: string;
    channelIdTimestamp?: string;
  } | null;
  uploadStatusChecks: number;
};

type DesktopRecordingSignal = DesktopMockState["signals"]["sources"][number];

const expectDesktopScreenshot = async (
  page: Page,
  name: string,
): Promise<void> => {
  await waitForVisualReady(page);
  await expect(page).toHaveScreenshot(`${name}.png`, {
    fullPage: true,
    maxDiffPixels: 200,
  });
};

const installDesktopMock = async (
  page: Page,
  options: { paused?: boolean; pausedOnPoll?: boolean; update?: string } = {},
): Promise<void> => {
  await page.addInitScript((options) => {
    const state = {
      user: null,
      recording: { isRecording: false },
      signals: { isRecording: false, sources: [] },
      job: null,
      uploadStatusChecks: 0,
    } satisfies DesktopMockState;

    const devices = [
      {
        id: "mic-default",
        name: "USB Podcast Mic",
        direction: "input",
        isDefaultCommunications: true,
      },
      {
        id: "mic-webcam",
        name: "Webcam Microphone",
        direction: "input",
        isDefaultCommunications: false,
      },
      {
        id: "speaker-default",
        name: "Studio Headphones",
        direction: "output",
        isDefaultCommunications: true,
      },
      {
        id: "speaker-hdmi",
        name: "HDMI Display Audio",
        direction: "output",
        isDefaultCommunications: false,
      },
    ];

    const mockUser = {
      id: "user-visual",
      username: "Visual Tester",
      avatar: null,
      scopes: ["profile:read", "personal_uploads:write", "meetings:read"],
    };
    const signalListeners = new Set<
      (event: { payload: DesktopRecordingSignal }) => void
    >();
    let signalTimer: number | undefined;

    const emitSignals = () => {
      for (const source of state.signals.sources) {
        for (const listener of signalListeners) {
          listener({
            payload: {
              ...source,
              updatedAtEpochMs: Date.now(),
            },
          });
        }
      }
    };

    const stopSignals = () => {
      if (signalTimer !== undefined) {
        window.clearInterval(signalTimer);
        signalTimer = undefined;
      }
    };

    const startSignals = () => {
      stopSignals();
      signalTimer = window.setInterval(emitSignals, 33);
      window.setTimeout(emitSignals, 0);
    };

    const getUploadStatus = () => {
      state.uploadStatusChecks += 1;
      window.localStorage.setItem(
        "uploadStatusChecks",
        String(state.uploadStatusChecks),
      );
      if (options.pausedOnPoll) {
        state.job = {
          uploadId: "00000000-0000-4000-8000-000000000001",
          status: "paused",
          meetingGuildId: "personal:user-visual",
          channelIdTimestamp: "personal#2025-01-01T12:00:00.000Z",
          errorMessage:
            "This draft is preserved and paused. Recovery is not available yet.",
        };
        return { job: state.job };
      }
      state.job = {
        uploadId: "00000000-0000-4000-8000-000000000001",
        status: state.uploadStatusChecks >= 3 ? "complete" : "processing",
        meetingGuildId:
          state.uploadStatusChecks >= 2 ? "personal:user-visual" : undefined,
        channelIdTimestamp:
          state.uploadStatusChecks >= 2
            ? "personal#2025-01-01T12:00:00.000Z"
            : undefined,
      };
      return { job: state.job };
    };

    const getRetainedRecordings = () =>
      options.paused
        ? [
            {
              recordingId: "original-recording",
              title: "Saved planning call",
              startedAt: "2025-01-01T12:00:00.000Z",
              stoppedAt: "2025-01-01T12:10:00.000Z",
              retainedAt: "2025-01-01T12:10:00.000Z",
              tags: ["planning"],
              status: "paused",
              errorMessage:
                "This draft is preserved and paused. Recovery is not available yet.",
              localPath: "C:\\Recordings\\original-recording",
              sources: [
                {
                  sourceId: "owner_mic",
                  kind: "owner_mic",
                  label: "Me",
                  fileSize: 1048576,
                  segmentCount: 10,
                  uploadedSegmentCount: 8,
                },
              ],
            },
          ]
        : [];

    const retainedAction = (command: string) => {
      window.localStorage.setItem("retainedAction", command);
      if (command === "retry_retained_recording")
        throw new Error("Paused drafts must not retry");
      return null;
    };

    const invokeUpdate = (command: string) => {
      if (command === "desktop_updates_enabled") return Boolean(options.update);
      if (command === "check_desktop_update") return options.update ?? null;
      if (command === "install_desktop_update") {
        throw new Error("The update is no longer available.");
      }
      throw new Error(`Unhandled desktop command: ${command}`);
    };

    const desktopWindow = window as unknown as {
      __TAURI__: {
        core: {
          invoke: (command: string) => Promise<unknown>;
        };
        event: {
          listen: (
            event: string,
            handler: (event: { payload: DesktopRecordingSignal }) => void,
          ) => Promise<() => void>;
        };
      };
    };

    desktopWindow.__TAURI__ = {
      core: {
        async invoke(command: string) {
          if (
            command === "retry_retained_recording" ||
            command === "open_retained_recording"
          ) {
            return retainedAction(command);
          }
          if (command === "get_session") return state.user;
          if (command === "get_recording_status") return state.recording;
          if (command === "list_audio_devices") return devices;
          if (command === "login") {
            state.user = mockUser;
            return {
              user: state.user,
              sessionPersisted: true,
            };
          }
          if (command === "logout") {
            state.user = null;
            return null;
          }
          if (command === "list_retained_recordings")
            return getRetainedRecordings();
          if (command === "start_recording") {
            state.recording = {
              isRecording: true,
              startedAt: "2025-01-01T12:00:00.000Z",
            };
            state.signals = {
              isRecording: true,
              sources: [
                {
                  sourceId: "owner_mic",
                  kind: "owner_mic",
                  label: "Me",
                  peakLevel: 0.74,
                  rmsLevel: 0.24,
                  sampleCount: 48000,
                  updatedAtEpochMs: Date.now(),
                },
                {
                  sourceId: "system_output",
                  kind: "system_output",
                  label: "System/Other",
                  peakLevel: 0.41,
                  rmsLevel: 0.16,
                  sampleCount: 48000,
                  updatedAtEpochMs: Date.now(),
                },
              ],
            };
            startSignals();
            return state.recording;
          }
          if (command === "stop_and_upload_recording") {
            state.recording = { isRecording: false };
            state.signals = { isRecording: false, sources: [] };
            stopSignals();
            state.job = {
              uploadId: "00000000-0000-4000-8000-000000000001",
              status: options.paused ? "paused" : "queued",
              errorMessage: options.paused
                ? "This draft is preserved and paused. Recovery is not available yet."
                : undefined,
            };
            return { job: state.job };
          }
          if (command === "get_upload_status") return getUploadStatus();
          return invokeUpdate(command);
        },
      },
      event: {
        async listen(event, handler) {
          if (event !== "recording-source-signal") {
            throw new Error(`Unhandled desktop event: ${event}`);
          }
          signalListeners.add(handler);
          return () => signalListeners.delete(handler);
        },
      },
    };
  }, options);
};

test.describe("desktop visual regression", () => {
  test.skip(!runVisual, "Visual regression disabled");

  test.use(visualContext({ width: 1280, height: 800 }));

  test.beforeEach(async ({ page }) => {
    await applyVisualDefaults(page);
  });

  test("desktop recorder flow @visual", async ({ page }) => {
    await installDesktopMock(page);
    await page.goto(desktopUrl);
    await expect(
      page.getByRole("heading", {
        name: "Sign in to record",
      }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await expect(page.getByRole("heading", { name: "Recorder" })).toBeVisible();
    await expect(page.getByText("Signed in as Visual Tester")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open Chronote meetings" }),
    ).toHaveAttribute("href", "http://127.0.0.1:5173/portal/meetings");
    await page.getByLabel("Title").fill("Design review");
    await page.getByLabel("Tags").fill("desktop, visual");

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Microphone").selectOption("mic-default");
    await page.getByLabel("System output").selectOption("speaker-default");
    await page.getByRole("button", { name: "Hide settings" }).click();

    await page.getByRole("button", { name: "Record" }).click();
    await expect(
      page.getByRole("button", { name: "Stop and upload" }),
    ).toBeVisible();
    await expect(page.getByText("Recording started.")).toBeVisible();
    await expect(page.getByLabel("Mic signal level")).toHaveAttribute(
      "aria-valuenow",
      "74",
    );
    await expect(page.getByLabel("System/Other signal level")).toHaveAttribute(
      "aria-valuenow",
      "41",
    );
    await expectDesktopScreenshot(page, "desktop-recording");

    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(page.getByText("Upload received.")).toBeVisible();
    await expect(
      page.getByText(
        "Processing your meeting. This will update when notes are ready.",
      ),
    ).toBeVisible();
    await expect(page.getByText("Checking processing status...")).toBeVisible();
    await expect(
      page.getByText("Your meeting is processing. You can open it now."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toHaveAttribute(
      "href",
      "http://127.0.0.1:5173/portal/meetings/personal%3Auser-visual/personal%232025-01-01T12%3A00%3A00.000Z",
    );
    await expect(page.getByText("Your meeting is ready.")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toHaveAttribute(
      "href",
      "http://127.0.0.1:5173/portal/meetings/personal%3Auser-visual/personal%232025-01-01T12%3A00%3A00.000Z",
    );
  });

  test("desktop controls stay reachable by keyboard with enlarged text @visual", async ({
    page,
  }) => {
    await installDesktopMock(page);
    await page.setViewportSize({ width: 1080, height: 760 });
    await page.goto(desktopUrl);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await page
      .getByRole("button", { name: "Sign in with Chronote" })
      .press("Enter");
    const record = page.getByRole("button", { name: "Record", exact: true });
    const close = page.getByRole("button", { name: "Close window" });
    await expect(record).toBeVisible();
    await expect(close).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 720, height: 560 });
    await expect(close).toBeInViewport({ ratio: 1 });
    const brand = page.locator("header strong");
    await expect(brand).toHaveText("Chronote Desktop");
    expect(await brand.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await record.focus();
    await page.keyboard.press("Tab");
    const title = page.getByLabel("Title");
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 1 });
    expect(
      await title.evaluate(
        (el) =>
          el.matches(":focus-visible") &&
          getComputedStyle(el).outlineStyle !== "none",
      ),
    ).toBe(true);
    await page.keyboard.press("Shift+Tab");
    await expect(record).toBeFocused();
    await page.keyboard.press("Enter");
    const stop = page.getByRole("button", { name: "Stop and upload" });
    await expect(stop).toBeInViewport({ ratio: 1 });
    const header = await page.locator("header").first().boundingBox();
    const action = await stop.boundingBox();
    expect(action!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
    await stop.press("Enter");
    await expect(page.getByText("Upload received.")).toBeVisible();
  });

  test("desktop recorder narrow layout @visual", async ({ page }) => {
    await installDesktopMock(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(desktopUrl);
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await expect(page.getByText("Signed in as Visual Tester")).toBeVisible();
    await expectDesktopScreenshot(page, "desktop-mobile-ready");
  });

  test("desktop update waits for recording and surfaces a withdrawn offer @visual", async ({
    page,
  }) => {
    await installDesktopMock(page, { update: "0.1.2" });
    await page.goto(desktopUrl);
    await expect(page.getByText("Version 0.1.2 is available.")).toBeVisible();
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    const install = page.getByRole("button", { name: "Install and restart" });
    await expect(install).toBeEnabled();

    await page.getByRole("button", { name: "Record" }).click();
    await expect(install).toBeDisabled();
    await expect(
      page.getByRole("status").filter({
        hasText: "Finish recording or uploading before installing the update.",
      }),
    ).toBeVisible();

    await waitForVisualReady(page);
    await expect(
      page.getByRole("region", { name: "Desktop updates" }),
    ).toHaveScreenshot("desktop-update-recording.png");

    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(install).toBeEnabled();
    await install.click();
    await expect(
      page.getByText("The update is no longer available."),
    ).toBeVisible();
  });

  test("desktop retained paused draft @visual", async ({ page }) => {
    await installDesktopMock(page, { paused: true, pausedOnPoll: false });
    await page.goto(desktopUrl);
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await expect(
      page.getByText(
        "This draft is preserved and paused. Recovery is not available yet.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry upload" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Open folder" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Delete", exact: true }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "Open folder" }).click();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("retainedAction")))
      .toBe("open_retained_recording");
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Stop and upload" }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(page.getByText("Draft paused.")).toBeVisible();
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await page.waitForTimeout(2300);
    expect(
      await page.evaluate(() => localStorage.getItem("uploadStatusChecks")),
    ).toBeNull();
    await expect(
      page.getByRole("button", { name: "Record", exact: true }),
    ).toBeEnabled();
  });

  test("desktop paused status stops polling @visual", async ({ page }) => {
    await installDesktopMock(page, { paused: false, pausedOnPoll: true });
    await page.goto(desktopUrl);
    await page.getByRole("button", { name: "Sign in with Chronote" }).click();
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await page.getByRole("button", { name: "Stop and upload" }).click();
    await expect(page.getByText("Draft paused.")).toBeVisible();
    await expect(page.getByText("Upload received.")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Open created meeting" }),
    ).toHaveCount(0);
    await expect(
      page.getByText(
        "This draft is preserved and paused. Recovery is not available yet.",
      ),
    ).toBeVisible();
    await page.waitForTimeout(2300);
    expect(
      await page.evaluate(() => localStorage.getItem("uploadStatusChecks")),
    ).toBe("1");
    await expect(
      page.getByRole("button", { name: "Record", exact: true }),
    ).toBeEnabled();
  });
});
