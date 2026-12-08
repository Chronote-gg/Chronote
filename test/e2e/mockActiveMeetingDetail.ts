import type { Page } from "@playwright/test";

export async function mockActiveMeetingDetail(page: Page) {
  await page.route("**/trpc/meetings.detail*", async (route) => {
    const response = await route.fetch();
    const payload = await response.json();
    for (const entry of Array.isArray(payload) ? payload : [payload]) {
      if (entry.result?.data?.meeting)
        Object.assign(entry.result.data.meeting, {
          status: "in_progress",
          transcriptAccessEnabled: true,
        });
    }
    await route.fulfill({ response, json: payload });
  });
}
