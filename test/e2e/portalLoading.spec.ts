import { expect, test } from "@playwright/test";
import { mockUnifiedMeetings } from "./unifiedMeetingsMocks";

test("browsing waits for neither the wordmark font nor the meeting viewer", async ({
  page,
}) => {
  await mockUnifiedMeetings(page);
  const calls: string[] = [];
  let viewerRequests = 0;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  page.on("request", (request) => {
    const paths = new URL(request.url()).pathname.split("/trpc/")[1];
    if (paths) calls.push(...decodeURIComponent(paths).split(","));
  });
  await page.route("https://fonts.googleapis.com/**", async (route) => {
    await waiting;
    await route.fulfill({ contentType: "text/css", body: "" });
  });
  await page.route("**/*MeetingDetailDrawer*", async (route) => {
    if (route.request().resourceType() === "script") {
      viewerRequests++;
      await waiting;
    }
    await route.continue();
  });

  try {
    await page.goto("/portal/meetings?scope=guild&serverId=engineering", {
      waitUntil: "commit",
    });
    const row = page.getByTestId("library-meeting-row").first();
    await expect(row).toContainText("Engineering planning");
    expect(viewerRequests).toBe(0);
    expect(calls).not.toContain("meetings.detail");

    await row.hover();
    await expect.poll(() => viewerRequests).toBe(1);
    expect(calls).not.toContain("meetings.detail");

    await row.click();
    await expect(
      page.getByRole("dialog", { name: "Opening meeting" }),
    ).toBeVisible();
    await expect.poll(() => calls.includes("meetings.detail")).toBe(true);
    expect(viewerRequests).toBe(1);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    release();
  }

  await page.getByTestId("library-meeting-row").first().click();
  await expect(page.getByTestId("meeting-drawer-content")).toContainText(
    "Decision 1",
  );
  expect(calls.filter((name) => name === "meetings.myList")).toHaveLength(1);
  expect(calls.filter((name) => name === "meetings.detail")).toHaveLength(1);
});

test("a failed viewer download leaves the list usable", async ({ page }) => {
  await mockUnifiedMeetings(page);
  await page.route("**/*MeetingDetailDrawer*", (route) => route.abort());
  await page.goto("/portal/meetings?scope=guild&serverId=engineering");
  const row = page.getByTestId("library-meeting-row").first();
  await row.click();
  await expect(page.getByRole("alert")).toContainText("couldn’t load");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toContainText("Engineering planning");
});

test.describe("touchscreen browsing", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  for (const mode of ["available", "empty", "data saver"] as const) {
    test(`prepares only the code needed for ${mode}`, async ({ page }) => {
      await mockUnifiedMeetings(page, {
        scenario: mode === "empty" ? "empty" : "mixed",
      });
      if (mode === "data saver") {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "connection", {
            value: { saveData: true },
          });
        });
      }
      const calls: string[] = [];
      page.on("request", (r) => calls.push(new URL(r.url()).pathname));
      await page.goto("/portal/meetings?scope=guild&serverId=engineering");
      const row = page.getByTestId("library-meeting-row").first();
      const result =
        mode === "empty" ? page.getByTestId("first-meeting-empty-state") : row;
      await expect(result).toBeVisible();
      const viewerIndex = () =>
        calls.findIndex((path) => path.includes("MeetingDetailDrawer"));
      const listIndex = calls.findIndex((path) =>
        path.includes("meetings.myList"),
      );
      expect(listIndex).toBeGreaterThan(-1);
      if (mode === "available") {
        await expect.poll(viewerIndex).toBeGreaterThan(listIndex);
      } else {
        expect(viewerIndex()).toBe(-1);
      }
      expect(calls.some((path) => path.includes("meetings.detail"))).toBe(
        false,
      );
      if (mode !== "empty") {
        await row.tap();
        await expect(page.getByTestId("meeting-drawer-content")).toContainText(
          "Decision 1",
        );
      }
    });
  }
});
