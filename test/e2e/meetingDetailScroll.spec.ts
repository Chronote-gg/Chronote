import { expect, test } from "./fixtures";
import { unifiedDetail } from "../../src/frontend/storybook/unifiedMeetingsFixtures";
import { mockUnifiedMeetings } from "./unifiedMeetingsMocks";
import { visualContext } from "./visualUtils";
import { mockGuilds } from "./mockData";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";

test.describe("meeting detail scroll", () => {
  test("fullscreen transcript timeline scrolls (desktop)", async ({
    serverSelectPage,
    libraryPage,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.goto("/portal/select-server");
    await serverSelectPage.openServerByName(mockGuilds.ddm.name);
    await libraryPage.waitForLoaded();

    await libraryPage.openFirstMeeting();
    const drawerDialog = page.getByRole("dialog");
    await expect(drawerDialog).toBeVisible();

    await libraryPage.drawerFullscreenToggle().click();

    const timelineViewport = libraryPage.drawerTimelineViewport();
    await expect(timelineViewport).toBeVisible();
    await expect(libraryPage.drawerTimelineEvents().first()).toBeVisible();

    const leftScrollArea = page.getByTestId("meeting-detail-left-scroll");
    await expect(leftScrollArea).toBeVisible();

    const drawerBox = await drawerDialog.boundingBox();
    expect(drawerBox).not.toBeNull();

    const leftBox = await leftScrollArea.boundingBox();
    const rightBox = await timelineViewport.boundingBox();
    expect(leftBox).not.toBeNull();
    expect(rightBox).not.toBeNull();
    // At desktop sizes we expect the fullscreen layout to stay side-by-side
    // (not stacked), so the transcript viewport should overlap the left panel
    // vertically.
    expect(rightBox!.y).toBeLessThan(leftBox!.y + leftBox!.height);

    const metrics = await timelineViewport.evaluate((el) => ({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));

    expect(metrics.clientHeight).toBeLessThanOrEqual(drawerBox!.height);
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

    await timelineViewport.hover();
    await page.mouse.wheel(0, 600);

    await expect
      .poll(async () => timelineViewport.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(metrics.scrollTop);
  });

  test("notes, audio and transcript share the drawer scroll on mobile", async ({
    serverSelectPage,
    libraryPage,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto("/portal/select-server");
    await serverSelectPage.openServerByName(mockGuilds.ddm.name);
    await libraryPage.waitForLoaded();

    await libraryPage.openFirstMeeting();
    const drawerDialog = page.getByRole("dialog");
    const firstRow = libraryPage.drawerTimelineEvents().first();
    await expect(drawerDialog).toBeVisible();
    await expect(firstRow).toBeVisible();

    await expect(libraryPage.drawerFullscreenToggle()).toHaveCount(0);
    await expect(libraryPage.drawerSummaryViewport()).toHaveCount(0);

    const drawerScroll = libraryPage.drawerContent();
    const timelineViewport = libraryPage.drawerTimelineViewport();
    const metrics = await drawerScroll.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

    await page.getByRole("button", { name: "Audio", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Meeting audio" }),
    ).toBeFocused();
    await expect
      .poll(() => drawerScroll.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    await drawerScroll.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.getByRole("button", { name: "Transcript", exact: true }).click();
    await expect(firstRow).toBeInViewport();
    expect(
      await timelineViewport.evaluate((el) => ({
        range: el.scrollHeight - el.clientHeight,
        top: el.scrollTop,
      })),
    ).toEqual({ range: 0, top: 0 });
    const top = await drawerScroll.evaluate((el) => el.scrollTop);
    await firstRow.hover();
    await page.mouse.wheel(0, 400);
    await expect
      .poll(() => drawerScroll.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(top);
  });
});

for (const visual of ["0", "1"]) {
  test(`compact summary keeps its real scroll boundary with visual=${visual}`, async ({
    page,
    libraryPage,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const sentinel = "Final bounded capture note";
    const meeting = {
      id: "capture-containment#2026-01-01",
      meetingId: "capture-containment-session",
      meetingName: "Bounded capture review",
      channelId: "111111111111111111",
      channelName: "Planning",
      timestamp: "2026-01-01T00:00:00.000Z",
      duration: 600,
      tags: [],
      notes:
        Array.from(
          { length: 40 },
          (_, index) => `- Capture decision ${index + 1} remains readable.`,
        ).join("\n") + `\n\n${sentinel}`,
    };
    await mockFirstMeetingRequests(page, {
      "meetings.myList": () => ({
        meetings: [{ ...meeting, serverId: mockGuilds.ddm.id }],
        hasMore: false,
        discoveryComplete: true,
        nextCursor: null,
      }),
      "meetings.detail": () => ({
        meeting: {
          ...meeting,
          status: "complete",
          summarySentence:
            "A readable summary with all remaining notes available below.",
          notesVersion: 1,
          attendees: ["Speaker A", "Speaker B"],
          events: [],
          audioAccessEnabled: false,
          transcriptAccessEnabled: true,
          updateDelivery: {
            status: "held",
            reason: "initial_publication_unsettled",
            pollable: false,
            desiredRevision: 1,
            syncedRevision: null,
            lastSuccess: null,
          },
        },
      }),
    });
    await page.goto(
      `/portal/server/${mockGuilds.ddm.id}/library?visual=${visual}`,
    );
    await libraryPage.waitForLoaded();
    await libraryPage.openFirstMeeting();
    await expect(page.getByTestId("meeting-update-delivery")).toHaveText(
      "Chronote couldn’t confirm the first Discord post.",
    );
    await expect
      .poll(() => page.locator("html").getAttribute("data-visual-mode"))
      .toBe(visual === "1" ? "true" : null);

    const viewport = libraryPage.drawerSummaryViewport();
    const panel = page.getByTestId("meeting-summary-scroll").locator("..");
    const attendees = page
      .getByText("Attendees", { exact: true })
      .locator("../..");
    const metrics = await viewport.evaluate((node) => ({
      height: node.clientHeight,
      content: node.scrollHeight,
      overflowY: getComputedStyle(node).overflowY,
      top: node.getBoundingClientRect().top,
      bottom: node.getBoundingClientRect().bottom,
    }));
    expect(["auto", "scroll"]).toContain(metrics.overflowY);
    expect(metrics.height).toBeGreaterThan(64);
    expect(metrics.content).toBeGreaterThan(metrics.height);
    const panelBox = await panel.boundingBox();
    expect(panelBox).not.toBeNull();
    expect(metrics.top).toBeGreaterThanOrEqual(panelBox!.y);
    expect(metrics.bottom).toBeLessThanOrEqual(panelBox!.y + panelBox!.height);
    await expect(
      page.getByRole("button", { name: "Copy summary as Markdown" }),
    ).toBeInViewport();
    await expect(
      page.getByText("Capture decision 1 remains readable.", {
        exact: true,
      }),
    ).toBeInViewport();

    const lastNote = page.getByText(sentinel, { exact: true });
    await expect(lastNote).not.toBeInViewport();
    await viewport.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect
      .poll(() => viewport.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    await expect(lastNote).toBeInViewport();
    await viewport.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(lastNote).not.toBeInViewport();

    const outer = page.getByTestId("meeting-detail-compact-scroll");
    const outerMetrics = await outer.evaluate((node) => ({
      height: node.clientHeight,
      content: node.scrollHeight,
    }));
    expect(outerMetrics.content).toBeGreaterThan(outerMetrics.height);
    await outer.evaluate((node) => {
      node.scrollTop = 60;
    });
    await expect
      .poll(() => outer.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    await outer.evaluate((node) => {
      node.scrollTop = 0;
    });

    const summaryBox = await panel.boundingBox();
    const attendeesBox = await attendees.boundingBox();
    expect(summaryBox).not.toBeNull();
    expect(attendeesBox).not.toBeNull();
    expect(attendeesBox!.y).toBeGreaterThanOrEqual(
      summaryBox!.y + summaryBox!.height,
    );
    await expect(panel).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({
      path: testInfo.outputPath(`bounded-summary-visual-${visual}.png`),
      clip: {
        x: summaryBox!.x,
        y: summaryBox!.y,
        width: summaryBox!.width,
        height: summaryBox!.height,
      },
    });
    await attendees.scrollIntoViewIfNeeded();
    await expect(attendees).toBeInViewport({ ratio: 0.99 });
    expect(await outer.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  });
}

test.describe(() => {
  test.use(visualContext({ width: 1024, height: 760 }));
  test("a short recap appears once without stretching the drawer panel", async ({
    page,
    libraryPage,
  }) => {
    const summarySentence = "The review is on Friday.";
    await mockUnifiedMeetings(page);
    await mockFirstMeetingRequests(page, {
      "meetings.detail": (url) => ({
        meeting: {
          ...unifiedDetail(url).meeting,
          summarySentence,
          notes: summarySentence + " Bring the new build.",
        },
      }),
    });
    await page.goto("/portal/meetings");
    await libraryPage.openFirstMeeting();
    const panel = libraryPage.drawer().getByTestId("meeting-summary");
    await expect(panel.getByText(summarySentence)).toHaveCount(1);
    await expect(panel.getByText(/Bring the new build/)).toBeInViewport();
    expect((await panel.boundingBox())!.height).toBeLessThan(160);
  });

  test("saved notes lead the drawer and fullscreen view with chapters collapsed @visual", async ({
    page,
    libraryPage,
  }) => {
    await mockUnifiedMeetings(page, { scenario: "chapters" });
    await page.goto("/portal/meetings");
    await libraryPage.openFirstMeeting();
    const drawer = libraryPage.drawer();
    const summary = drawer.getByTestId("meeting-summary");
    const audio = drawer.getByTestId("meeting-audio");
    const chapters = audio.locator("details");
    for (const fullscreen of [false, true]) {
      if (fullscreen) await libraryPage.drawerFullscreenToggle().click();
      await expect(
        summary.getByRole("heading", { name: "Summary" }),
      ).toBeInViewport();
      await expect(summary.getByText(/Decision 1:/)).toBeInViewport();
      await expect(chapters.locator("summary")).toHaveText(/Chapters/);
      await expect(chapters).toHaveJSProperty("open", false);
      expect((await summary.boundingBox())!.y).toBeLessThan(
        (await audio.boundingBox())!.y,
      );
    }
    const transcript = libraryPage.drawerTimelineViewport();
    await expect(transcript).toBeVisible();
    const left = (await summary.boundingBox())!;
    const right = (await transcript.boundingBox())!;
    expect(left.width).toBeGreaterThan(right.width);
    expect(left.x + left.width).toBeLessThan(right.x);
    if (process.env.PW_VISUAL === "true")
      await expect(drawer).toHaveScreenshot("meeting-summary-fullscreen.png", {
        animations: "disabled",
      });
  });
});
