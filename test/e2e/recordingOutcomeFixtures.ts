import type { Page, Route } from "@playwright/test";

export function interruptedCapture(detectedAt: string) {
  return {
    kind: "interrupted",
    startedAt: "2026-01-01T00:00:00Z",
    detectedAt,
    endedAt: null,
  };
}

export function trpcPaths(route: Route) {
  return (
    new URL(route.request().url()).pathname.split("/").at(-1)?.split(",") ?? []
  );
}

type MeetingProcedure = "meetings.list" | "meetings.myList" | "meetings.detail";

export async function mockMeetingOutcome(
  page: Page,
  options: {
    procedures: MeetingProcedure[];
    fields: Record<string, unknown>;
    onDetail?: () => void;
  },
) {
  await page.route("**/trpc/*", async (route) => {
    const paths = trpcPaths(route);
    if (!options.procedures.some((procedure) => paths.includes(procedure))) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const payload = await response.json();
    for (const entry of payload) {
      const data = entry.result?.data;
      if (data?.meeting) options.onDetail?.();
      const meetings = data?.meetings ?? (data?.meeting ? [data.meeting] : []);
      for (const meeting of meetings) Object.assign(meeting, options.fields);
    }
    await route.fulfill({ response, json: payload });
  });
}
