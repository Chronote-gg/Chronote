import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { expect, test } from "./fixtures";
import { mockAsk } from "./askPreview";
import { mockMeetingOutcome } from "./recordingOutcomeFixtures";
import { unifiedRows } from "../../src/frontend/storybook/unifiedMeetingsFixtures";

const timing = z.looseObject({
  event: z.literal("response_time_measured"),
  properties: z.looseObject({
    operation: z.string(),
    layer: z.string(),
    view: z.string(),
    duration_ms: z.number().int().nonnegative(),
    outcome: z.string(),
  }),
});

function readTimings(payload: Buffer) {
  const bytes = payload[0] === 0x1f ? gunzipSync(payload) : payload;
  const raw = bytes.toString("utf8");
  const encoded = new URLSearchParams(raw).get("data");
  const text = encoded ? Buffer.from(encoded, "base64").toString("utf8") : raw;
  if (!text.includes("response_time_measured")) return [];
  const { batch } = z
    .object({ batch: z.array(z.unknown()) })
    .parse(JSON.parse(text));
  return batch.flatMap((item) => {
    const parsed = timing.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

test("the drawer polls meeting detail and checks live status only on End meeting", async ({
  page,
  libraryPage,
}) => {
  let detailReads = 0;
  let statusChecks = 0;
  await page.clock.install();
  await mockMeetingOutcome(page, {
    procedures: ["meetings.detail"],
    fields: { status: "in_progress", transcriptAccessEnabled: false },
    onDetail: () => {
      detailReads++;
    },
  });
  await page.route("**/api/live/*/*/status", (route) => {
    statusChecks++;
    return route.fulfill({ json: { status: "in_progress" } });
  });
  await page.goto("/portal/meetings");
  await libraryPage.openFirstMeeting();
  const end = libraryPage.drawer().getByRole("button", { name: "End meeting" });
  await expect(end).toBeVisible();
  const initial = detailReads;
  await page.clock.fastForward(31_000);
  await expect.poll(() => detailReads).toBeGreaterThan(initial);
  expect(statusChecks).toBe(0);
  await end.click();
  await expect(
    page.getByRole("dialog", { name: "End live meeting" }),
  ).toBeVisible();
  expect(statusChecks).toBe(1);
});

test("the browser emits private, separate request and first-list timings", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  const description = "Meeting description for the privacy check.";
  fixture.setData("meetings.myList", {
    meetings: [
      {
        ...unifiedRows()[0],
        serverId: "example",
        summarySentence: description,
      },
    ],
    hasMore: false,
    discoveryComplete: true,
  });
  const events: z.infer<typeof timing>[] = [];
  // PostHog ignores automated browsers. Enable its test option only on the
  // copy of the Vite module served to this synthetic page.
  await page.route(
    (url) => url.pathname === "/services/analytics.ts",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "respect_dnt: true",
        "opt_out_useragent_filter: true, respect_dnt: true",
      );
      await route.fulfill({ response, body });
    },
  );
  // Exercise the bundled SDK with an isolated receiver. Never use a project key.
  await page.route(
    (url) => url.pathname === "/portal",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "</head>",
        `<script>
        window.__POSTHOG_KEY__ = "phc_local_fixture";
        window.__POSTHOG_HOST__ = window.location.origin + "/test-analytics";
      </script></head>`,
      );
      await route.fulfill({ response, body });
    },
  );
  await page.route(
    (url) => url.pathname.startsWith("/test-analytics/"),
    async (route) => {
      const payload = route.request().postDataBuffer();
      if (payload) events.push(...readTimings(payload));
      await route.fulfill({ json: {} });
    },
  );
  await page.route(/^https:\/\//, (route) => route.abort());
  await page.goto("/portal?probe=private-value");
  await expect(page.getByText(description, { exact: true })).toBeVisible();
  // Queries are sampled. Exercise the unsampled mutation through the same link.
  const question = page.getByTestId("ask-input");
  await question.fill("Private question for this test");
  await question.press("Enter");
  const received = () => events.map(({ properties }) => properties.operation);
  await expect
    .poll(received, { timeout: 14000 })
    .toEqual(
      expect.arrayContaining([
        "ask.startRun",
        "ask.firstText",
        "ask.answer",
        "meetings.ready",
        "FCP",
      ]),
    );
  const ready = events.filter(
    ({ properties }) => properties.operation === "meetings.ready",
  );
  expect(ready).toHaveLength(1);
  expect(ready[0].properties).toMatchObject({
    view: "home",
    layer: "journey",
    outcome: "success",
    surface: "web",
    event_version: 1,
    environment: "local",
  });
  const wireData = JSON.stringify(events);
  expect(wireData).not.toContain(description);
  expect(wireData).not.toContain("Private question for this test");
  expect(wireData).not.toMatch(
    /private-value|\$current_url|\$pathname|\$referrer|\$set/,
  );
});
