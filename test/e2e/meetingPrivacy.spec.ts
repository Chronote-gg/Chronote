import {
  applyVisualDefaults,
  visualContext,
  waitForVisualReady,
} from "./visualUtils";
import {
  unifiedBrowse,
  unifiedDetail,
  unifiedGuilds,
} from "../../src/frontend/storybook/unifiedMeetingsFixtures";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";
import { unifiedUser, unconfiguredNotion } from "./unifiedMeetingsMocks";

import { mockGuilds } from "./mockData";
const server = mockGuilds.ddm.id;
const role = "100000000000000102";

const channel = "100000000000000104";
const id = channel + "#2026-01-01T00:00:00Z";
const path =
  "/portal/meetings/" +
  server +
  "/" +
  encodeURIComponent(id) +
  "?eventId=focus";
const detail = {
  title: "Planning review",
  timestamp: "2026-01-01T00:00:00Z",
  duration: 1800,
  tags: [],
  notes: "Schedule the next review",
  transcript: "Decide on the date",
  attendees: ["Member"],
  events: [
    {
      id: "focus",
      type: "voice",
      time: "02:00",
      text: "Decide on the date",
    },
  ],
};

function requestPaths(page: Page) {
  const paths: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.includes("/trpc/"))
      paths.push(
        ...decodeURIComponent(url.pathname.split("/trpc/")[1]).split(","),
      );
  });
  return paths;
}

test("an explicit reader can only see the linked meeting, including after refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const paths = requestPaths(page);
  let allowed = true;
  await mockFirstMeetingRequests(page, {
    "auth.me": () => unifiedUser,
    "meetings.openLink": () =>
      allowed ? { accessScope: "meeting", meeting: detail } : null,
  });
  await page.goto(path);
  await expect(
    page.getByText(/You can open this meeting by link/),
  ).toBeVisible();
  await expect(page.getByText(detail.notes)).toBeVisible();
  await expect(page.locator('[data-event-id="focus"]')).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Switch Discord account" }),
  ).toBeVisible();
  await expect(page.getByTestId("nav-settings")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Manage access" })).toHaveCount(
    0,
  );
  await expect(page.getByTestId("meeting-download")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(detail.notes)).toBeVisible();
  await expect
    .poll(() => paths.filter((path) => path === "meetings.openLink").length)
    .toBeGreaterThanOrEqual(2);
  allowed = false;
  await page.reload();
  await expect(page.getByText("Meeting unavailable")).toBeVisible();
  await expect(page.getByText(detail.title)).toHaveCount(0);
  await expect(page.getByText(detail.notes)).toHaveCount(0);
  expect(
    paths.filter((path) =>
      /^(servers\.|ask\.|notion\.|meetingAccess\.|meetings\.(myList|list|detail))/.test(
        path,
      ),
    ),
  ).toEqual([]);
});

test("a signed-out visit returns to the same meeting and event after authentication", async ({
  page,
}) => {
  let signedIn = false;
  let redirect: string | null = null;
  await mockFirstMeetingRequests(page, {
    "auth.me": () => (signedIn ? unifiedUser : null),
    "meetings.openLink": () => ({ accessScope: "meeting", meeting: detail }),
  });
  await page.route("**/auth/discord?**", async (route) => {
    redirect = new URL(route.request().url()).searchParams.get("redirect");
    if (!redirect) throw new Error("No return path");
    signedIn = true;
    await route.fulfill({
      status: 302,
      headers: { location: redirect },
      body: "",
    });
  });
  await page.goto(path);
  await expect(
    page.getByText(/You can open this meeting by link/),
  ).toBeVisible();
  expect(redirect).toContain(path);
});

const policy = {
  revision: 1,
  portal: { mode: "admins" },
  attendees: true,
  channelAccess: { mode: "off" },
};
const roles = [{ id: role, name: "Reviewers" }];
const address = (who: string) => ({
  id: who,
  name: "Team workspace",
  canManage: true,
  canBrowse: false,
});
test("Manage Server reaches settings only and can remove a channel reader while recording is off", async ({
  page,
}) => {
  const paths = requestPaths(page);
  let saved = false;
  await mockFirstMeetingRequests(page, {
    "auth.me": () => unifiedUser,
    "servers.listEligible": () => ({ guilds: [address(server)] }),
    "servers.channels": () => ({
      voiceChannels: [
        {
          id: channel,
          name: "Planning room",
          botAccess: false,
          missingPermissions: ["CONNECT"],
        },
      ],
      textChannels: [],
    }),
    "serverAccess.get": () => policy,
    "serverAccess.roles": () => roles,
    "serverAccess.channels": () =>
      saved ? [] : [{ channelId: channel, roleIds: [role], revision: 2 }],
    "serverAccess.channel": () => ({
      roleIds: saved ? [] : [role],
      revision: saved ? 3 : 2,
    }),
    "serverAccess.saveChannel": () => {
      saved = true;
      return { roleIds: [], revision: 3 };
    },
  });
  await page.goto("/portal/server/" + server + "/ask");
  await expect(page).toHaveURL(new RegExp("/server/" + server + "/settings"));
  await expect(page.getByTestId("server-access")).toBeVisible();
  await expect(page.getByTestId("nav-ask")).toHaveAttribute(
    "href",
    "/portal/ask",
  );
  await page.getByRole("button", { name: "Edit Planning room" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit channel settings" });
  await expect(
    dialog.getByText("Reviewers", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Clear reader roles" }).click();
  await expect(
    dialog.getByText("Past and future meetings", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Save reader roles" }).click();
  await expect(dialog.getByText("Reader roles saved.")).toBeVisible();
  expect(saved).toBe(true);
  expect(
    paths.filter((p) =>
      /^(ask\.|meetings\.|autorecord\.(add|remove)|channelContexts\.(set|clear))/.test(
        p,
      ),
    ),
  ).toEqual([]);
});

const extraRole = { id: "100000000000000103", name: "Coordinators" };
const defaults = { ...policy, portal: { mode: "all" } };

test("onboarding separates portal entry from channel-qualified readers and warns before widening history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockFirstMeetingRequests(page, {
    "auth.me": () => unifiedUser,
    "servers.listEligible": () => ({
      guilds: [{ ...address(server), canBrowse: true }],
    }),
    "meetings.firstMeeting": () => ({ kind: "guide" }),
    "serverAccess.get": () => defaults,
    "serverAccess.roles": () => [...roles, extraRole],
    "serverAccess.channels": () => [],
    "serverAccess.save": () => ({
      ...defaults,
      revision: 2,
      channelAccess: { mode: "roles", roleIds: [role] },
    }),
  });
  await page.goto("/join?serverId=" + server);
  const panel = page.getByTestId("server-access");
  await expect(
    panel.getByRole("checkbox", { name: /Recorded attendees/ }),
  ).toBeChecked();
  await expect(panel.getByLabel("Who can browse the portal?")).toHaveValue(
    "all",
  );
  await panel
    .getByLabel("Who can qualify through channel permissions?")
    .selectOption("roles");
  const save = panel.getByRole("button", { name: "Save server access" });
  await expect(save).toBeDisabled();
  await panel
    .getByRole("combobox", { name: "Channel permission roles" })
    .fill("Rev");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(panel.getByText(/View Channel and Connect/)).toBeVisible();
  await expect(panel.getByText(/past and future meetings/)).toBeVisible();
  await expect(
    panel.getByText(/don't hide posts|don’t hide posts/),
  ).toBeVisible();
  await expect(
    panel.getByText(/repeat details to people who can’t open/),
  ).toBeVisible();
  await expect(save).toBeEnabled();
  const saving = page.waitForRequest((r) =>
    r.url().includes("serverAccess.save"),
  );
  await save.click();
  const request = await saving;
  expect(request.postDataJSON()[0]).toEqual({
    serverId: server,
    policy: { ...defaults, channelAccess: { mode: "roles", roleIds: [role] } },
  });
  await expect(panel.getByText("Server access saved.")).toBeVisible();
  await expect(save).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

async function mockEditor(page: Page) {
  const decision = {
    verified: true,
    reasons: [],
    scope: "server",
    missing: [],
  };
  await mockFirstMeetingRequests(page, {
    "auth.me": () => unifiedUser,
    "servers.listEligible": () => ({ guilds: unifiedGuilds }),
    "servers.channels": () => ({ voiceChannels: [], textChannels: [] }),
    "meetings.myList": (url) => unifiedBrowse(url),
    "meetings.detail": (url) => ({
      meeting: {
        ...unifiedDetail(url).meeting,
        ownershipScope: "guild",
        canManageMeetingAccess: true,
      },
    }),
    "meetingShares.getShareState": () => ({
      meetingSharingPolicy: "server",
      state: { visibility: "private" },
    }),
    "serverAccess.roles": () => [...roles, extraRole],
    "meetingAccess.state": () => ({
      restricted: false,
      manageable: true,
      version: 5,
      members: [],
      recorded: [{ id: "100000000000000111", label: "Staff member" }],
      readers: { mode: "inherit", userIds: [], roleIds: [] },
      serverRules: {
        policy: defaults,
        channel: { revision: 0, roleIds: [] },
        attendeeAccessEnabled: true,
        requiresNotesChannelAccess: true,
      },
    }),
    "meetingAccess.searchMembers": () => ({ members: [] }),
    "meetingAccess.preview": () => ({
      saved: decision,
      draft: { ...decision, scope: "meeting", reasons: ["meeting_role"] },
    }),
    "meetingAccess.update": () => ({ version: 6, restricted: true }),
    ...unconfiguredNotion,
  });
  await page.goto(
    "/portal/meetings?meetingServerId=engineering&meetingId=record-0",
  );
  await page.getByRole("button", { name: "Manage access" }).click();
  return page.getByRole("dialog", { name: "Manage meeting access" });
}
test("an administrator can preview and save two selected roles without adding everyone on the roster", async ({
  page,
}) => {
  const dialog = await mockEditor(page);
  await expect(
    dialog.getByRole("link", { name: "Change server defaults" }),
  ).toHaveAttribute(
    "href",
    "/portal/server/engineering/settings#server-access",
  );
  await expect(
    dialog.getByText(/owner and Discord Administrators/),
  ).toBeVisible();
  await dialog
    .getByText("Limit to selected people and roles", { exact: true })
    .click();
  await expect(
    dialog.getByText("Only the owner and Administrators will have access."),
  ).toBeVisible();
  const picker = dialog.getByRole("combobox", { name: "Selected roles" });
  for (const { name } of [...roles, extraRole]) {
    await picker.fill(name);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
  }
  await dialog.getByRole("button", { name: /Preview a member/ }).click();
  await dialog.getByRole("combobox", { name: "Check one member" }).click();
  await dialog.getByRole("option", { name: "Staff member" }).click();
  await expect(dialog.getByText("No access", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("Has a role selected on this meeting"),
  ).toBeVisible();
  const saved = page.waitForRequest((r) =>
    r.url().includes("meetingAccess.update"),
  );
  await dialog.getByRole("button", { name: "Save access" }).click();
  expect((await saved).postDataJSON()[0]).toEqual({
    serverId: "engineering",
    meetingId: "record-0",
    version: 5,
    readers: { mode: "selected", userIds: [], roleIds: [role, extraRole.id] },
  });
  await expect(dialog).not.toBeVisible();
});

test.describe("meeting access layouts", () => {
  test.skip(process.env.PW_VISUAL !== "true", "Visual regression disabled");
  test.use(visualContext({ width: 390, height: 844 }));
  test("direct reader on mobile @visual", async ({ page }) => {
    await applyVisualDefaults(page);
    await mockFirstMeetingRequests(page, {
      "auth.me": () => unifiedUser,
      "meetings.openLink": () => ({ accessScope: "meeting", meeting: detail }),
    });
    await page.goto(path.split("?")[0]);
    await expect(page.getByText(detail.notes)).toBeVisible();
    await waitForVisualReady(page);
    await expect(page).toHaveScreenshot("direct-reader.png", {
      fullPage: true,
      maxDiffPixels: 100,
    });
  });
  test("meeting reader settings @visual", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await applyVisualDefaults(page);
    const dialog = await mockEditor(page);
    await expect(
      dialog.getByText(/owner and Discord Administrators/),
    ).toBeVisible();
    await waitForVisualReady(page);
    await expect(dialog).toHaveScreenshot("meeting-access.png", {
      maxDiffPixels: 100,
    });
  });
});
