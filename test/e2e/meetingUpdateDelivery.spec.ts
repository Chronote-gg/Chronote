import { expect, test } from "./fixtures";
import { mockGuilds } from "./mockData";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";
import type { MeetingUpdatePublicDelivery } from "../../src/services/meetingUpdateStatus";

for (const width of [1280, 390]) {
  test(`one saved import stays visible while Discord updates at ${width}px`, async ({
    page,
    libraryPage,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    const row = {
      id: "synthetic#2026-01-01",
      serverId: mockGuilds.ddm.id,
      meetingId: "synthetic-session",
      channelId: "111111111111111111",
      channelName: "Planning",
      timestamp: "2026-01-01T00:00:00.000Z",
      duration: 600,
      tags: [],
      notes: "Original synthetic notes",
      meetingName: "Synthetic delivery check",
      audioAvailable: false,
      transcriptAvailable: true,
    };
    const notes =
      "## Saved canonical update\n" +
      Array.from(
        { length: 80 },
        (_, i) => `- Synthetic saved decision ${i + 1}.`,
      ).join("\n");
    const pending: MeetingUpdatePublicDelivery = {
      status: "pending",
      reason: null,
      pollable: true,
      desiredRevision: 2,
      syncedRevision: null,
      lastSuccess: null,
    };
    let saves = 0;
    let savedReads = 0;
    let release: (() => void) | undefined;
    const permissionToSync = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mockFirstMeetingRequests(page, {
      "meetings.myList": () => ({
        meetings: [row],
        hasMore: false,
        nextCursor: null,
        discoveryComplete: true,
      }),
      "meetings.importNotes": () => {
        saves++;
        return { ok: true, kind: "saved", delivery: pending };
      },
      "meetings.detail": async () => {
        if (saves) savedReads++;
        const waitingForSync = savedReads >= 2;
        if (waitingForSync) await permissionToSync;
        return {
          meeting: {
            ...row,
            status: "complete",
            notes: saves ? notes : row.notes,
            notesVersion: saves ? 2 : 1,
            events: [],
            attendees: [],
            audioAccessEnabled: false,
            transcriptAccessEnabled: true,
            updateDelivery: waitingForSync
              ? {
                  ...pending,
                  status: "synced",
                  reason: null,
                  pollable: false,
                  syncedRevision: 2,
                  lastSuccess: { at: 1767225600, contentRevision: 2 },
                }
              : saves
                ? pending
                : {
                    ...pending,
                    desiredRevision: 0,
                    status: "held",
                    reason: "legacy_publication_unknown",
                    pollable: false,
                  },
          },
        };
      },
    });
    await page.goto(`/portal/server/${mockGuilds.ddm.id}/library`);
    await libraryPage.waitForLoaded();
    await libraryPage.openFirstMeeting();
    await expect(
      page.getByRole("button", { name: "Copy summary as Markdown" }),
    ).toBeVisible();
    await expect(page.getByTestId("meeting-update-delivery")).toHaveCount(0);
    await page.getByRole("button", { name: "Notes actions" }).click();
    await page.getByRole("menuitem", { name: "Import notes" }).click();
    const importer = page.getByRole("dialog", { name: "Import notes" });
    await importer
      .getByRole("textbox", { name: "Notes", exact: true })
      .fill(notes);
    await importer
      .getByRole("button", { name: "Import notes", exact: true })
      .click();
    await expect(importer).toBeHidden();
    const status = page.getByTestId("meeting-update-delivery");
    await expect(status).toContainText("Saved. Updating Discord.");
    await expect(
      page.getByRole("heading", {
        name: "Saved canonical update",
        exact: true,
      }),
    ).toBeVisible();
    await expect(status).not.toContainText("Saved. Discord is up to date.");
    await expect
      .poll(() => savedReads, { timeout: 15000 })
      .toBeGreaterThanOrEqual(2);
    await expect(
      page.getByRole("heading", {
        name: "Saved canonical update",
        exact: true,
      }),
    ).toBeVisible();
    await expect(status).toContainText("Saved. Updating Discord.");
    const summaryViewport = libraryPage.drawerSummaryViewport();
    if (width === 390) await expect(summaryViewport).toHaveCount(0);
    const viewport =
      width === 390 ? libraryPage.drawerContent() : summaryViewport;
    const scroll = await viewport.evaluate((el) => {
      const canScroll = el.scrollHeight > el.clientHeight;
      el.scrollTop = 200;
      return { canScroll, top: el.scrollTop };
    });
    expect(scroll.canScroll).toBe(true);
    expect(scroll.top).toBeGreaterThan(0);
    release?.();
    await expect(status).toContainText("Saved. Discord is up to date.");
    expect(saves).toBe(1);
    await page.getByRole("button", { name: "Notes actions" }).click();
    await page.getByRole("menuitem", { name: "Edit notes" }).click();
    const editor = page.getByRole("dialog", { name: "Edit notes" });
    await editor
      .getByRole("button", { name: "Save notes" })
      .scrollIntoViewIfNeeded();
    await expect(
      editor.getByRole("button", { name: "Save notes" }),
    ).toBeInViewport();
    await expect(
      editor.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeInViewport();
    await page.screenshot({
      path: testInfo.outputPath(`editor-${width}.png`),
    });
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(saves).toBe(1);
    const copy = page.getByRole("button", { name: "Copy summary as Markdown" });
    await copy.scrollIntoViewIfNeeded();
    const hit = await copy.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const line = node.parentElement
        ?.querySelector('[role="separator"]')
        ?.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        gap: line ? box.left - line.right : 0,
        left: node.contains(
          document.elementFromPoint(box.left + 5, box.top + box.height / 2),
        ),
        right: node.contains(
          document.elementFromPoint(box.right - 5, box.top + box.height / 2),
        ),
      };
    });
    expect(hit.width).toBeGreaterThanOrEqual(44);
    expect(hit.height).toBeGreaterThanOrEqual(44);
    expect(hit.gap).toBeGreaterThanOrEqual(6);
    expect(hit.left && hit.right).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`drawer-${width}.png`),
    });
  });
}
