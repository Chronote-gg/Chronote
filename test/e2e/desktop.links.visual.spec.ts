import { expect, test, type Page } from "@playwright/test";
import {
  buildPortalMeetingUrl,
  buildPortalMeetingsUrl,
} from "../../src/utils/portalLinks";
import { studioData } from "../desktop/studioData";
import {
  configureStudio,
  button,
  copyRehearsalMoment,
  emit,
  heading,
  list,
  nav,
  open,
  stop,
  time,
} from "../desktop/studioPage";

const picker = (page: Page) =>
  page.getByRole("combobox", { name: "Find or paste a meeting link" });
const option = (page: Page) =>
  page.getByRole("option").filter({ hasText: /Showcase rehearsal/ });
const serverId = "sample-studio";
const target = studioData(Date.parse(time)).meetings.find(
  (m) => m.title === "Showcase rehearsal",
);
if (!target) throw new Error("Missing rehearsal meeting");
const id = target.id;
const origin = (page: Page) =>
  nav(page)
    .getByRole("link", { name: "Open Chronote meetings" })
    .evaluate((el) => new URL(el.getAttribute("href") || "").origin);
async function openOutsideList(page: Page, holdServerLookup = false) {
  const data = studioData(Date.parse(time));
  data.meetings.sort((a, b) => Number(b.personal) - Number(a.personal));
  await open(page, { data, pageSize: 1, holdServerLookup });
  await expect(
    nav(page).getByRole("button", { name: /Weekly planning/ }),
  ).toBeVisible();
}
async function jump(page: Page, link: string) {
  await page.keyboard.press("Control+k");
  await expect(picker(page)).toBeFocused();
  await picker(page).fill(link);
  await picker(page).press("Enter");
}

test.describe("Desktop quick open @visual", () => {
  configureStudio();

  test("returning from an older meeting restores focus, filters and scroll position", async ({
    page,
  }) => {
    await open(page, { pageSize: 2 });
    await button(page, "My meetings").click();
    const filters = button(page, "Filters");
    await filters.click();
    await button(page, "Load more").click();
    const results = list(page);
    const row = results.getByRole("button", { name: /Showcase rehearsal/ });
    await row.focus();
    const top = () => results.evaluate((element) => element.scrollTop);
    const saved = await top();
    expect(saved).toBeGreaterThan(0);
    await row.press("Enter");
    await expect(heading(page, "Showcase rehearsal")).toBeVisible();
    const back = page
      .locator(".meeting-view")
      .getByRole("button", { name: "My meetings" });
    await back.click();
    await page.mouse.move(1, 1);
    await expect(row).toBeFocused();
    await expect(row).not.toHaveCSS("box-shadow", "none");
    await expect(filters).toHaveAttribute("aria-expanded", "true");
    expect(await top()).toBe(saved);
    await expect(results.locator(".meeting-row")).toHaveCount(4);
  });

  test("the reader shortcut respects an open dialog and keeps the selected row visible after a resize", async ({
    page,
  }) => {
    await open(page);
    await button(page, "My meetings").click();
    const row = list(page).getByRole("button", { name: /Monthly review/ });
    await row.click();
    await expect(heading(page, "Monthly review")).toBeVisible();
    await button(page, "Export meeting").click();
    const dialog = page.getByRole("dialog", { name: "Export meeting" });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 420 });
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport({ ratio: 1 });
  });

  test("meeting origin follows the selected Discord meeting and clears on personal meetings", async ({
    page,
  }) => {
    await open(page);
    await nav(page)
      .getByRole("button", { name: /Showcase rehearsal/ })
      .click();
    const source = page
      .locator(".meeting-view")
      .getByText("Example studio / Voice lounge", { exact: true });
    await expect(source).toBeVisible();
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await expect(heading(page, "Weekly planning")).toBeVisible();
    await expect(source).toHaveCount(0);
    await expect(
      page.locator(".metadata").getByText("Personal", { exact: true }),
    ).toBeVisible();
  });

  test("a short sidebar keeps Stop accessible and Escape returns focus to its trigger", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Record").click();
    await page.setViewportSize({ width: 390, height: 420 });
    const menu = button(page, "Show sidebar");
    await menu.click();
    const drawer = nav(page);
    await expect(
      drawer.getByRole("heading", { level: 1, name: "Workspace" }),
    ).toBeVisible();
    const dock = page.locator(".recording-dock");
    const [panel, controls] = await Promise.all([
      drawer.boundingBox(),
      dock.boundingBox(),
    ]);
    if (!panel || !controls) throw Error("Missing sidebar or controls");
    expect(panel.y + panel.height).toBeLessThanOrEqual(controls.y + 1);
    await expect(button(page, "Close sidebar")).toBeFocused();
    const guild = drawer.getByRole("button", {
      name: "Example studio",
      exact: true,
    });
    await guild.scrollIntoViewIfNeeded();
    await expect(guild).toBeInViewport({ ratio: 1 });
    const header = await drawer.locator(".rail-top").boundingBox();
    expect(header?.y).toBe(panel.y);
    await stop(page).click({ trial: true });
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await menu.press("Enter");
    await page.setViewportSize({ width: 1040, height: 740 });
    await expect(page.locator(".stage")).not.toHaveAttribute("inert", "");
    await button(page, "My meetings").click();
    await expect(page.locator(".library-page")).toBeVisible();
    await expect(stop(page)).toBeEnabled();
  });

  test("Ctrl+K finds loaded meetings by keyboard and keeps the recorder in reach", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Record").click();
    await button(page, "Open meeting, Ctrl+K").click();
    const input = picker(page);
    await expect(input).toBeFocused();
    await input.fill("showcase");
    await expect(option(page)).toHaveAttribute("aria-selected", "true");
    await input.fill("");
    await input.press("ArrowUp");
    await input.press("ArrowDown");
    await expect(
      page.getByRole("option", { name: /Community call/ }),
    ).toHaveAttribute("aria-selected", "true");
    await input.press("Enter");
    await expect(page.getByText(/covered courtyard/)).toBeVisible();
    await expect(stop(page)).toBeEnabled();
    await page.getByLabel("Layout").selectOption("Compact");
    await page.setViewportSize({ width: 390, height: 420 });
    await page.keyboard.press("Control+k");
    await expect(input).toBeInViewport({ ratio: 1 });
    await input.fill("Showcase");
    await expect(option(page)).toBeInViewport({ ratio: 1 });
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    await expect(stop(page)).toBeInViewport();
  });

  test("a copied timestamp reopens the matching row in the same meeting", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          readText: () => {
            sessionStorage.setItem("readClipboard", "yes");
            return Promise.resolve("");
          },
          writeText: (text: string) => {
            sessionStorage.setItem("link", text);
            return Promise.resolve();
          },
        },
      });
    });
    await copyRehearsalMoment(page);
    const link = await page.evaluate(
      () => sessionStorage.getItem("link") ?? "",
    );
    expect(link).toContain("?eventId=message");
    const line = page.locator('[data-turn="message"]');
    for (const attempt of [1, 2]) {
      await button(page, "Notes").click();
      await jump(page, link);
      await expect(line, "Opening timestamp " + attempt).toBeFocused();
      await expect(line).toBeInViewport();
      await expect(button(page, "Copy link to Alex at 02:30")).toHaveAttribute(
        "tabindex",
        "0",
      );
    }
    expect(
      await page.evaluate(() => sessionStorage.getItem("readClipboard")),
    ).toBeNull();
    await button(page, "Filter transcript").click();
    await page.keyboard.press("Control+k");
    await expect(picker(page)).toHaveCount(0);
    await expect(
      page.getByRole("dialog", { name: "Filter transcript" }),
    ).toBeVisible();
  });

  test("a linked line and tabs are unobstructed while recording at minimum height", async ({
    page,
  }) => {
    await open(page);
    const baseUrl = await origin(page);
    await button(page, "Record").click();
    await page.setViewportSize({ width: 390, height: 420 });
    await jump(
      page,
      buildPortalMeetingUrl({
        baseUrl,
        guildId: serverId,
        meetingId: id,
        eventId: "message",
      }),
    );
    const row = page.locator('[data-turn="message"]');
    await expect(row).toBeFocused();
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Back to top")).toBeVisible();
    const overlap = await row.locator("p").evaluate((text) => {
      const line = text.getBoundingClientRect();
      const pill = document.querySelector(".jump")?.getBoundingClientRect();
      if (!pill) throw new Error("Expected a jump control");
      return (
        Math.max(
          0,
          Math.min(pill.right, line.right) - Math.max(pill.left, line.left),
        ) *
        Math.max(
          0,
          Math.min(pill.bottom, line.bottom) - Math.max(pill.top, line.top),
        )
      );
    });
    expect(overlap).toBe(0);
    await expect(row.locator("p")).toBeInViewport({ ratio: 1 });
    const clipping = await page
      .locator(".meeting-header")
      .evaluate((header) => header.scrollHeight - header.clientHeight);
    expect(clipping).toBe(0);
    await expect(button(page, "Transcript")).toBeInViewport({ ratio: 1 });
    await button(page, "Back to top").click();
    await expect(page.locator('[data-turn="join"]')).toBeInViewport();
    await button(page, "Back to recording").click();
    await expect(stop(page)).toBeEnabled();
  });

  test("an unloaded portal meeting and a library link use normal detail access", async ({
    page,
  }) => {
    await open(page, { pageSize: 1 });
    const baseUrl = await origin(page);
    await expect(nav(page).getByText("Showcase rehearsal")).toHaveCount(0);
    await jump(
      page,
      buildPortalMeetingsUrl({
        baseUrl,
        scope: { kind: "all" },
        meetingServerId: serverId,
        meetingId: id,
      }),
    );
    await expect(heading(page, "Run of show")).toBeVisible();
    await jump(
      page,
      baseUrl +
        "/portal/server/" +
        serverId +
        "/library?" +
        new URLSearchParams({ meetingId: id, eventId: "spoken" }),
    );
    await expect(page.locator('[data-turn="spoken"]')).toBeFocused();
    await jump(
      page,
      buildPortalMeetingUrl({
        baseUrl,
        guildId: serverId,
        meetingId: id,
        eventId: "outdated",
      }),
    );
    await expect(page.getByText(/linked line isn’t/)).toBeVisible();
    await expect(button(page, "Search transcript")).toBeEnabled();
    await emit(page, "deny-transcript", true);
    await jump(
      page,
      buildPortalMeetingUrl({
        baseUrl,
        guildId: serverId,
        meetingId: id,
        eventId: "message",
      }),
    );
    await expect(heading(page, "Transcript access is off")).toBeVisible();
    await expect(page.getByText(/reserved until noon/)).toHaveCount(0);
    await jump(
      page,
      buildPortalMeetingUrl({
        baseUrl,
        guildId: "wrong-server",
        meetingId: id,
      }),
    );
    await expect(
      page.getByText(/no longer available to your account/),
    ).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("lastPortal")),
    ).toBeNull();
  });

  test("only the configured origin opens and public, malformed or credential-bearing links never make a request", async ({
    page,
  }) => {
    await open(page);
    const root = await origin(page);
    await page.keyboard.press("Control+k");
    const read = () =>
      page.evaluate(() => [
        localStorage.getItem("lastRead"),
        localStorage.getItem("lastPortal"),
      ]);
    await expect.poll(read).toEqual(["browse", null]);
    const url = new URL(root);
    url.username = "example";
    for (const value of [
      "https://different.invalid/portal/meetings/example/meeting",
      url.origin + "/share/meeting/sample/public",
      url.href + "portal/meetings/example/meeting",
      root + "/portal/meetings/bad/%E0%A4%A",
      root + "/portal/meetings/other%2Fserver/meeting",
      root + "/live/studio/%E0%A4%A",
    ]) {
      await picker(page).fill(value);
      await picker(page).press("Enter");
      await expect(page.getByText(/Paste a meeting link from/)).toBeVisible();
      await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(0);
    }
    expect(await read()).toEqual(["browse", null]);
  });

  test("paste stays local until Enter finds a Discord call outside the loaded page", async ({
    page,
  }) => {
    await openOutsideList(page);
    const root = await origin(page);
    await button(page, "Record").click();
    await expect(stop(page)).toBeVisible();
    await page.keyboard.press("Control+k");
    await picker(page).fill(root + "/live/sample-studio/active-room");
    await expect(button(page, "Find in Desktop")).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("lastServerLookup")),
    ).toBeNull();
    await picker(page).press("Enter");
    await expect(heading(page, "Community call")).toBeVisible();
    await expect(page.getByText(/covered courtyard/)).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("lastServerLookup")),
    ).toBe("sample-studio");
    await expect(stop(page)).toBeVisible();
    await expect(
      nav(page).getByRole("button", { name: /Weekly planning/ }),
    ).toBeVisible();
  });

  test("an offline Discord lookup can retry in place after the meeting ends", async ({
    page,
  }) => {
    await openOutsideList(page);
    const root = await origin(page);
    await emit(page, "offline", true);
    await jump(page, root + "/live/sample-studio/active-room");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("status")).toContainText("Could not reach");
    await expect(
      dialog.getByRole("link", { name: /Open live meeting/ }),
    ).toHaveAttribute("href", root + "/live/sample-studio/active-room");
    await emit(page, "offline", false);
    await emit(page, "discord-status", "complete");
    await button(page, "Find in Desktop").click();
    await expect(heading(page, "Summer showcase")).toBeVisible();
    await expect(
      page.getByText(/We reserved the covered courtyard/),
    ).toBeVisible();
  });

  test("a delayed call lookup cannot replace a new selection or reopen a closed picker", async ({
    page,
  }) => {
    await openOutsideList(page, true);
    const root = await origin(page);
    const url = root + "/live/sample-studio/active-room";
    await jump(page, url);
    await expect(button(page, "Finding call…")).toBeDisabled();
    await picker(page).fill("Weekly");
    await emit(page, "release-server-lookup", true);
    await expect(
      page.getByRole("option", { name: /Weekly planning/ }),
    ).toBeVisible();
    await picker(page).fill(url);
    await picker(page).press("Enter");
    await expect(button(page, "Finding call…")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await emit(page, "release-server-lookup", true);
    await button(page, "Record").click();
    await expect(stop(page)).toBeVisible();
    await expect(heading(page, "Community call")).toHaveCount(0);
  });

  test("a Discord live URL resolves by server and call, never by call alone", async ({
    page,
  }) => {
    await open(page);
    const root = await origin(page);
    await jump(page, root + "/live/another/active-room");
    const link = page
      .getByRole("dialog")
      .getByRole("link", { name: "Open live meeting" });
    await expect(link).toHaveAttribute(
      "href",
      root + "/live/another/active-room",
    );
    await expect(page.getByRole("dialog").getByRole("status")).toContainText(
      "couldn’t find this call",
    );
    await picker(page).fill(root + "/live/sample-studio/active-room");
    await picker(page).press("Enter");
    await expect(heading(page, "Community call")).toBeVisible();
    await expect(page.getByText(/covered courtyard/)).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("lastPortal")),
    ).toBeNull();
  });

  test("a personal owner sees sharing separately from attendance and copies an ordinary link", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: (text: string) => {
            sessionStorage.setItem("meeting-access-copy", text);
            return Promise.resolve();
          },
        },
      }),
    );
    await open(page, { personalShares: { people: 2, servers: 1 } });
    await nav(page).getByText("Weekly planning").click();
    await button(page, "People").click();
    const access = page.getByRole("region", { name: "Link access" });
    await expect(
      access.getByText("Shared with 2 people and 1 server."),
    ).toBeVisible();
    await expect(page.locator(".attendees .person")).toHaveCount(3);
    const url = await page
      .locator(".meeting-header")
      .getByRole("link")
      .getAttribute("href");
    await expect(
      access.getByRole("link", { name: "Manage sharing in Chronote" }),
    ).toHaveAttribute("href", String(url));
    await button(page, "Copy meeting link").click();
    await expect
      .poll(() =>
        page.evaluate(() => sessionStorage.getItem("meeting-access-copy")),
      )
      .toBe(url);
    await expect(
      access.getByText("Link copied. Access unchanged."),
    ).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("lastPortal")),
    ).toBeNull();
  });

  test("viewers get no recipient counts or management action even on a narrow screen", async ({
    page,
  }) => {
    await open(page, {
      viewer: true,
      personalShares: { people: 2, servers: 1 },
    });
    await nav(page).getByText("Weekly planning").click();
    await button(page, "People").click();
    await page.setViewportSize({ width: 390, height: 420 });
    const access = page.getByRole("region", { name: "Link access" });
    await expect(access.getByText(/Copying this link/)).toBeVisible();
    await expect(access.getByRole("link")).toHaveCount(0);
    await expect(access).not.toContainText("2 people");
    const copy = button(page, "Copy meeting link");
    await copy.scrollIntoViewIfNeeded();
    await expect(copy).toBeInViewport({ ratio: 1 });
    expect(await access.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
  });

  test("Ask passes only the saved Discord meeting key and leaves personal notes private", async ({
    page,
  }) => {
    await open(page);
    const portal = await origin(page);
    const ask = page.getByRole("link", { name: "Ask about this meeting" });
    await nav(page).getByText("Showcase rehearsal").click();
    await expect(ask).toBeVisible();
    await expect(ask).toHaveAttribute(
      "href",
      portal +
        "/portal/server/" +
        serverId +
        "/ask?" +
        new URLSearchParams({ contextMeetingId: id }),
    );
    await nav(page).getByText("Weekly planning").click();
    await expect(heading(page, "Weekly planning")).toBeVisible();
    await expect(ask).toHaveCount(0);
  });

  test("Discord meeting links retain existing access without exposing a list of recipients", async ({
    page,
  }) => {
    await open(page);
    await nav(page).getByText("Showcase rehearsal").click();
    await button(page, "People").click();
    const access = page.getByRole("region", { name: "Link access" });
    await expect(access.getByText(/Discord .* permissions/)).toBeVisible();
    await expect(access.getByRole("link")).toHaveCount(0);
    await expect(access).not.toContainText("Shared with");
  });

  test("an account without meeting permission has no picker", async ({
    page,
  }) => {
    await open(page, { readOnlyProfile: true });
    await page.keyboard.press("Control+k");
    await expect(button(page, "Open meeting, Ctrl+K")).toHaveCount(0);
    await expect(picker(page)).toHaveCount(0);
    await expect(button(page, "Record")).toBeEnabled();
  });
});
