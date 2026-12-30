import type { Locator, Page } from "@playwright/test";
import {
  unifiedBrowse,
  unifiedGuilds,
  unifiedInput,
  unifiedRows,
} from "../../src/frontend/storybook/unifiedMeetingsFixtures";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";
import {
  mockRecentMeetings,
  mockUnifiedMeetings,
} from "./unifiedMeetingsMocks";
import { expect, test } from "./fixtures";

test("home page renders", async ({ homePage, page }) => {
  await homePage.goto();
  await expect(homePage.hero()).toBeVisible();
  await expect(homePage.ctaDiscord()).toBeVisible();
  const title = "Chronote - Meeting notes for Discord";
  await expect(page).toHaveTitle(title);
  for (const tag of ['meta[property="og:title"]', 'meta[name="twitter:title"]'])
    await expect(page.locator(tag)).toHaveAttribute("content", title);
});

test("recent meetings show the entire description at desktop and phone widths", async ({
  page,
}) => {
  const description = await mockRecentMeetings(page);
  await page.goto("/portal");
  const home = page.getByTestId("portal-home");
  const summary = home.getByText(description, { exact: true });
  for (const width of [1280, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(summary).toBeVisible();
    const bounds = await summary.evaluate((element) => ({
      wraps:
        element.clientHeight > parseFloat(getComputedStyle(element).lineHeight),
      clipped:
        element.scrollWidth > element.clientWidth ||
        element.scrollHeight > element.clientHeight,
    }));
    expect(bounds).toEqual({ wraps: true, clipped: false });
    expect(await home.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
});

test("a guest can move through suggestions, open a quote and inspect the transcript locally", async ({
  homePage,
  page,
}) => {
  const privateRequests: string[] = [];
  page.on("request", (r) => {
    if (/trpc\/.*(?:ask\.|meetings\.)/.test(r.url()))
      privateRequests.push(r.url());
  });
  await homePage.goto();
  const field = page.getByTestId("ask-input");
  await expect(field).toHaveValue("What did @morgan say in #ca");
  const menu = page.getByRole("listbox", { name: "Channels" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(field).toBeFocused();
  await expect(menu.getByRole("option", { selected: true })).toHaveText(
    "campaign-prep",
  );
  await field.press("ArrowUp");
  await expect(menu.getByRole("option", { selected: true })).toHaveText(
    "campaign",
  );
  const box = page.locator("[data-question-surface]");
  const height = () => box.evaluate((el) => el.getBoundingClientRect().height);
  const start = await height();
  await field.press("Enter");
  await expect(page.getByText("Checking notes")).toBeVisible();
  await expect.poll(height).toBeGreaterThan(start + 30);
  const quote = page.getByRole("region", { name: "Meeting excerpt" });
  await expect(quote).toContainText("third step");
  await expect.poll(height).toBeGreaterThan(start + 95);
  await quote.getByRole("button", { name: /Transcript/ }).click();
  await expect(quote.getByRole("list", { name: "Transcript" })).toBeVisible();
  await expect(quote.getByText("42:08")).toBeVisible();
  expect(privateRequests).toEqual([]);
});

test("the person picker edits the right token and supports multiline input", async ({
  homePage,
  page,
}) => {
  await homePage.goto();
  const field = page.getByTestId("ask-input");
  await page.getByRole("button", { name: "Pick a person" }).click();
  await field.pressSequentially("may");
  await expect(page.getByRole("option").first()).toContainText("Maya");
  await field.press("Tab");
  await expect(field).toHaveValue("What did @maya say in #ca");
  await expect(page.getByRole("listbox", { name: "Channels" })).toBeVisible();
  await field.press("Escape");
  await field.press("Shift+Enter");
  await field.pressSequentially("next line");
  await expect(field).toHaveValue("What did @maya say in #ca\nnext line");
  await expect(
    page.getByRole("link", { name: "Pricing", exact: true }),
  ).toHaveAttribute("href", "/upgrade?source=homepage_pricing");
  for (const path of ["privacy", "terms"]) {
    await expect(
      page.getByRole("link", { name: new RegExp("^" + path + "$", "i") }),
    ).toHaveAttribute("href", "https://docs.chronote.gg/legal/" + path + "/");
  }
});

test("the prefilled dropdown sits below the question even on a short phone", async ({
  page,
  homePage,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await homePage.goto();
  const menu = page.getByRole("listbox", { name: "Channels" });
  const input = page.getByTestId("ask-input");
  await expect(menu).toBeVisible();
  const position = await input.evaluate((el) => el.getBoundingClientRect().top);
  await expect
    .poll(() => menu.evaluate((el) => el.getBoundingClientRect().top))
    .toBeGreaterThan(position);
});

test("phone notes shortcut keeps the menu open and both notes entry points work", async ({
  page,
  homePage,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await homePage.goto();
  const menu = page.getByRole("listbox", { name: "Channels" });
  await expect(menu).toBeVisible();
  await page.getByRole("button", { name: "See notes" }).click();
  await expect(menu).toBeVisible();
  const notes = page.getByRole("region", { name: "Meeting notes in Discord" });
  await expect(notes).toBeInViewport({ ratio: 1 });
  await notes.getByRole("button", { name: "Open meeting" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("The brass key");
  await dialog.getByRole("tab", { name: "Transcript" }).click();
  await expect(dialog.getByText("42:08")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "View all meetings" }).click();
  await dialog.getByRole("button", { name: /Session 13/ }).click();
  await expect(dialog).toContainText("The bridge is guarded.");
});

test("returning users can change the date window, read notes and reach the complete archive", async ({
  page,
}) => {
  const limits: number[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/trpc/meetings.myList")) {
      const { limit } = unifiedInput(url, "meetings.myList");
      if (limit !== undefined) limits.push(limit);
    }
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  const dashboard = page.getByTestId("portal-home");
  await expect(dashboard).toBeVisible();
  await expect(page).toHaveURL(/\/portal\/?$/);
  const recent = dashboard.getByRole("link", { name: /Meeting in Tabletop/ });
  await expect(recent).toBeVisible();
  await dashboard.getByRole("link", { name: "Today" }).click();
  await expect(
    dashboard.getByText("No meetings in this period."),
  ).toBeVisible();
  await dashboard.getByRole("link", { name: "30 days" }).click();
  await expect(recent).toBeVisible();
  expect(limits).toEqual([5, 5, 5]);
  const question = dashboard.getByTestId("ask-input");
  const draft = "Which decision was postponed?";
  await question.fill(draft);
  await recent.click();
  await expect(page.getByTestId("unified-meetings-page")).toBeVisible();
  await expect(page.getByRole("dialog").first()).toBeVisible();
  await page.goBack();
  await expect(
    dashboard.getByRole("link", { name: "30 days" }),
  ).toHaveAttribute("aria-current", /true|page/);
  await dashboard.getByRole("link", { name: "View all meetings" }).click();
  await expect(page.getByTestId("unified-meetings-page")).toBeVisible();
  await expect(page).toHaveURL(/range=all/);
  await expect.poll(() => limits.at(-1)).toBe(25);
  await page.getByTestId("nav-home").click();
  await expect(dashboard).toBeVisible();
  await expect(question).toHaveValue(draft);
  expect(errors).toEqual([]);
});

test("Home refills rows hidden by membership and keeps the five-meeting limit", async ({
  page,
}) => {
  const pages: string[] = [];
  const next = [1, 2, 3].map((n) => ({
    ...unifiedRows()[0],
    id: `next-${n}`,
    meetingId: `meeting-${n}`,
    meetingName: `Earlier planning ${n}`,
  }));
  await mockFirstMeetingRequests(page, {
    "servers.listEligible": () => ({ guilds: [unifiedGuilds[0]] }),
    "meetings.myList": (url) => {
      const { cursor } = unifiedInput(url, "meetings.myList");
      pages.push(cursor ?? "first");
      return {
        meetings: cursor ? next : unifiedRows(),
        hasMore: true,
        nextCursor: cursor ? "third" : "second",
        discoveryComplete: false,
      };
    },
  });
  await page.goto("/portal");
  const home = page.getByTestId("portal-home");
  await expect(home.getByText("Earlier planning 2")).toBeVisible();
  await expect(home.getByText("Earlier planning 3")).toHaveCount(0);
  await expect(home.getByText("Community workshop")).toHaveCount(0);
  await expect(home.getByText("Personal interview")).toBeVisible();
  expect(pages).toEqual(["first", "second"]);
});

test("Home keeps a manually discovered meeting in reach after tab focus", async ({
  page,
}) => {
  const requests: string[] = [];
  let generation = 0;
  let revision = 0;
  const refill = Promise.withResolvers<void>();
  await mockFirstMeetingRequests(page, {
    "servers.listEligible": () => ({ guilds: unifiedGuilds }),
    "meetings.myList": async (url) => {
      const { cursor } = unifiedInput(url, "meetings.myList");
      if (!cursor) generation++;
      requests.push(cursor ?? "first");
      if (cursor === "second-2") await refill.promise;
      const found = cursor === "fourth-1" || cursor === "second-2";
      const next = !cursor
        ? "second"
        : cursor.startsWith("second")
          ? "third"
          : "fourth";
      return {
        meetings: found
          ? [
              {
                ...unifiedRows()[0],
                meetingName:
                  cursor === "second-2"
                    ? "New meeting"
                    : `Planning revision ${++revision}`,
              },
            ]
          : [],
        hasMore: !found,
        nextCursor: found ? null : `${next}-${generation}`,
        discoveryComplete: found,
      };
    },
  });
  await page.goto("/portal");
  const list = page.getByRole("region", { name: "Recent meetings" });
  const more = list.getByRole("button", { name: "Check more meetings" });
  await more.click();
  await expect.poll(() => requests.at(-1)).toBe("third-1");
  await more.click();
  await expect(list.getByText("Planning revision 1")).toBeVisible();
  try {
    await page.evaluate(() =>
      window.dispatchEvent(new Event("visibilitychange")),
    );
    await expect.poll(() => requests.includes("second-2")).toBe(true);
    await expect(list.getByText("Planning revision 2")).toBeVisible();
  } finally {
    refill.resolve();
  }
  await expect(list.getByText("New meeting", { exact: true })).toBeVisible();
  await expect(list.getByText("Planning revision 2")).toHaveCount(0);
  await expect(list.getByText("Planning revision 1")).toHaveCount(0);
  await expect(more).toHaveCount(0);
  expect(requests.slice(0, 4)).toEqual([
    "first",
    "second-1",
    "third-1",
    "fourth-1",
  ]);
  expect(requests.slice(4).sort()).toEqual(["first", "fourth-1", "second-2"]);
});

test("Home keeps the refreshed first page after rate limiting and retries only the missing meetings", async ({
  page,
}) => {
  let refreshed = false;
  await mockFirstMeetingRequests(page, {
    "servers.listEligible": () => ({ guilds: unifiedGuilds }),
    "meetings.myList": (url) => {
      const data = unifiedBrowse(url);
      if (!refreshed || !data.hasMore) return data;
      return {
        ...data,
        meetings: [{ ...unifiedRows()[0], meetingName: "Updated planning" }],
        nextCursor: "fresh-page",
      };
    },
  });
  let limited = true;
  const requests: string[] = [];
  await page.route("**/trpc/meetings.myList*", (route) => {
    const { cursor } = unifiedInput(
      new URL(route.request().url()),
      "meetings.myList",
    );
    requests.push(cursor ?? "first");
    if (cursor !== "fresh-page" || !limited) return route.fallback();
    return route.fulfill({
      status: 429,
      json: [
        {
          error: {
            message: "Rate limited",
            code: -32029,
            data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 },
          },
        },
      ],
    });
  });
  await page.goto("/portal");
  const list = page.getByRole("region", { name: "Recent meetings" });
  await expect(list.getByText("Shared interview")).toBeVisible();
  refreshed = true;
  await page.evaluate(() =>
    window.dispatchEvent(new Event("visibilitychange")),
  );
  const retry = list.getByRole("button", {
    name: "Retry loading more meetings",
  });
  await expect(retry).toBeEnabled({ timeout: 16000 });
  await expect(list.getByText("Updated planning")).toBeVisible();
  await expect(list.getByText("Engineering planning")).toHaveCount(0);
  await expect(list.getByText("Shared interview")).toHaveCount(0);
  const attempts = requests.length;
  limited = false;
  await retry.click();
  await expect(list.getByText("Shared interview")).toBeVisible();
  await expect(list.getByText("Updated planning")).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(requests.slice(attempts)).toEqual(["fresh-page"]);
});

test("Ask starts across meetings even with a remembered server and keeps the draft when narrowed", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("mn-selected-guild", "111111111111111111"),
  );
  await page.goto("/portal");
  const dashboard = page.getByTestId("portal-home");
  const selector = dashboard.getByRole("combobox", {
    name: "Ask scope",
  });
  const question = dashboard.getByTestId("ask-input");
  await expect(question).toBeEnabled();
  await expect(selector).toHaveValue("all");
  await expect(
    dashboard.getByRole("link", { name: "Chat history" }),
  ).toHaveAttribute("href", "/portal/ask");
  await question.fill("What about #");
  await expect(
    dashboard.getByRole("option", { name: "Tabletop Voice" }),
  ).toBeVisible();
  await expect(
    dashboard.getByRole("option", { name: "General" }),
  ).toBeVisible();
  await selector.selectOption({ index: 1 });
  const server = await selector.inputValue();
  await expect(question).toHaveValue("What about #");
  await expect(
    dashboard.getByRole("link", { name: "Server settings" }),
  ).toHaveAttribute("href", "/portal/server/" + server + "/settings");
  await expect(
    dashboard.getByRole("link", { name: "Billing" }),
  ).toHaveAttribute("href", "/portal/server/" + server + "/billing");
  await question.focus();
  await expect(
    dashboard.getByRole("option", { name: "Tabletop Voice" }),
  ).toBeVisible();
  await question.press("Enter");
  await expect(dashboard.locator("mark")).toHaveText("#Tabletop Voice");
  await selector.selectOption({ index: 2 });
  const selected = await selector.inputValue();
  expect(selected).not.toBe(server);
  await expect(question).toHaveValue("What about #Tabletop Voice ");
  await question.fill("And #");
  await expect(
    dashboard.getByRole("option", { name: "General" }),
  ).toBeVisible();
  await expect(
    dashboard.getByRole("option", { name: "Tabletop Voice" }),
  ).toHaveCount(0);
  await expect(
    dashboard.getByRole("link", { name: "Chat history" }),
  ).toHaveAttribute("href", "/portal/server/" + selected + "/ask");
  await expect(page.getByTestId("nav-ask")).toHaveAttribute(
    "href",
    "/portal/ask",
  );
  await selector.selectOption("all");
  await expect(question).toHaveValue("And #");
  await expect(
    dashboard.getByRole("link", { name: "Chat history" }),
  ).toHaveAttribute("href", "/portal/ask");
});

function trackAskRequests(page: Page) {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("ask.")) requests.push(request.url());
  });
  return requests;
}

async function expectPersonalAsk(home: Locator, askRequests: string[]) {
  await expect(home.getByTestId("ask-input")).toBeEnabled();
  await expect(home.getByRole("combobox", { name: "Ask scope" })).toHaveCount(
    0,
  );
  const settings = askRequests.find((url) => url.includes("ask.settings"));
  expect(settings && new URL(settings).searchParams.get("input")).toContain(
    '"serverId":"all"',
  );
}

test("a personal account with no servers can ask, browse and upload recordings", async ({
  page,
}) => {
  const askRequests = trackAskRequests(page);
  await mockFirstMeetingRequests(page, {
    "servers.listEligible": () => ({ guilds: [] }),
    "meetings.myList": (url) => unifiedBrowse(url, "empty"),
  });
  await page.goto("/portal");
  const home = page.getByTestId("portal-home");
  await expect(home.getByText("No meetings in this period.")).toBeVisible();
  await expect(
    home.getByRole("link", { name: "Upload media" }),
  ).toHaveAttribute("href", "/portal/upload");
  await expect(
    home.getByRole("link", { name: "Connect a server" }),
  ).toHaveAttribute("href", "/portal/select-server");
  await expect(
    home.getByRole("link", { name: "View all meetings" }),
  ).toBeVisible();
  await expectPersonalAsk(home, askRequests);
});

test("settings-only servers do not appear in the personal Ask filter", async ({
  page,
}) => {
  const askRequests = trackAskRequests(page);
  await mockFirstMeetingRequests(page, {
    "servers.listEligible": () => ({
      guilds: [
        { id: "limited", name: "Example", canManage: true, canBrowse: false },
      ],
    }),
    "meetings.myList": (url) => unifiedBrowse(url, "empty"),
  });
  await page.goto("/portal");
  const home = page.getByTestId("portal-home");
  await expect(home.getByText("All meetings", { exact: true })).toBeVisible();
  await expect(
    home.getByRole("link", { name: "Server settings" }),
  ).toHaveAttribute("href", "/portal/server/limited/settings");
  await expect(home.getByRole("link", { name: "Billing" })).toHaveCount(0);
  await expectPersonalAsk(home, askRequests);
  expect(askRequests.every((url) => !url.includes("limited"))).toBe(true);
});

test("a member sees no management links on home", async ({ page }) => {
  await mockUnifiedMeetings(page, { member: true });
  await page.goto("/portal");
  const dashboard = page.getByTestId("portal-home");
  await expect(
    dashboard.getByRole("link", { name: /Engineering planning/ }),
  ).toBeVisible();
  await expect(
    dashboard.getByRole("link", { name: /Server settings|Billing/ }),
  ).toHaveCount(0);
  await expect(page.getByTestId("nav-billing")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});
