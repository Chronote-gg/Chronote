import type { Page, Route } from "@playwright/test";
import { mockFirstMeetingRequests } from "./firstMeetingMocks";
import {
  unifiedBrowse,
  unifiedDetail,
  unifiedGuilds,
  unifiedRows,
  unifiedUser,
  type UnifiedScenario,
} from "../../src/frontend/storybook/unifiedMeetingsFixtures";
export { unifiedGuilds, unifiedUser };

export async function mockRecentMeetings(page: Page) {
  const [planning, workshop, interview] = unifiedRows();
  const meetings = [
    {
      ...planning,
      meetingName: "Release planning",
      summarySentence:
        "The team moved the release to Friday so the mobile fixes can ship with it. The support team will test the new build on Thursday and publish the setup guide that afternoon.",
    },
    {
      ...interview,
      meetingName: "Interview follow-up",
      summarySentence: "The next interview is on Tuesday.",
    },
    { ...workshop, summarySentence: "", tags: ["Events", "Workshop"] },
  ];
  await mockFirstMeetingRequests(page, {
    "auth.me": () => unifiedUser,
    "servers.listEligible": () => ({ guilds: unifiedGuilds }),
    "meetings.myList": () => ({
      meetings,
      hasMore: false,
      discoveryComplete: true,
    }),
  });
  return meetings[0].summarySentence;
}

export const unconfiguredNotion = {
  "notion.automationStatus": () => ({ configured: false }),
  "notion.status": () => ({ configured: false, connected: false }),
  "notion.exportStatus": () => ({
    exported: false,
    currentNotesVersion: 1,
    outdated: false,
  }),
};

export async function mockUnifiedMeetings(
  page: Page,
  options: {
    scenario?: UnifiedScenario;
    member?: boolean;
    signedOut?: boolean;
    manySources?: boolean;
    animatedSource?: boolean;
  } = {},
) {
  const guilds = options.manySources
    ? [
        ...unifiedGuilds,
        ...Array.from({ length: 35 }, (_, i) => ({
          id: `source-${i}`,
          name: `Long collaboration source ${i + 1} with a missing icon`,
          canManage: false,
        })),
      ]
    : unifiedGuilds;
  await mockFirstMeetingRequests(page, {
    "auth.me": () => (options.signedOut ? null : unifiedUser),
    "servers.listEligible": () => ({
      guilds: guilds.map((guild) => ({
        ...guild,
        ...(options.animatedSource && guild.id === "engineering"
          ? { icon: "a_sandbox_qa" }
          : {}),
        canManage: options.member ? false : guild.canManage,
      })),
    }),
    "meetings.myList": (url) => unifiedBrowse(url, options.scenario),
    "meetings.openLink": () => ({ accessScope: "server" }),
    "meetings.detail": (url) => unifiedDetail(url, options.scenario),
    ...unconfiguredNotion,
  });
  if (options.scenario === "error")
    await page.route("**/trpc/meetings.myList*", (route) =>
      route.fulfill({
        status: 403,
        json: [
          {
            error: {
              message: "Access denied",
              code: -32003,
              data: { code: "FORBIDDEN", httpStatus: 403 },
            },
          },
        ],
      }),
    );
  const pending: Route[] = [];
  if (options.scenario === "loading")
    await page.route("**/trpc/meetings.myList*", (route) => {
      pending.push(route);
    });
  return async () => {
    await Promise.all(pending.map((route) => route.abort().catch(() => {})));
  };
}
