import type { Page } from "@playwright/test";

function detailBatchIndex(url: URL) {
  const paths = decodeURIComponent(url.pathname).split("/trpc/")[1];
  return paths?.split(",").indexOf("meetings.detail") ?? -1;
}

export async function mockActiveMeetingDetail(page: Page) {
  await page.route(
    (url) => detailBatchIndex(url) >= 0,
    async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      const entries = Array.isArray(payload) ? payload : [payload];
      const index = detailBatchIndex(new URL(route.request().url()));
      const meeting = entries[index]?.result?.data?.meeting;
      if (meeting)
        Object.assign(meeting, {
          status: "in_progress",
          transcriptAccessEnabled: true,
        });
      await route.fulfill({ response, json: payload });
    },
  );
}
