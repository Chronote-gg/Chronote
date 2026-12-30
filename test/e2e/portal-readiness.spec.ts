import { test, expect, type Page } from "@playwright/test";
import { visualContext } from "./visualUtils";
import { mockAsk } from "./askPreview";
import { unifiedRows } from "../../src/frontend/storybook/unifiedMeetingsFixtures";

function gate() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

test("Home waits for sign-in, then accepts a draft while Discord servers are still loading", async ({
  page,
}) => {
  await mockAsk(page);
  const session = gate();
  const servers = gate();
  const reads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname.split("/trpc/")[1];
    if (path && path !== "auth.me")
      reads.push(...decodeURIComponent(path).split(","));
  });
  await page.route("**/trpc/auth.me**", async (route) => {
    await session.ready;
    await route.fallback();
  });
  await page.route("**/trpc/servers.listEligible**", async (route) => {
    await servers.ready;
    await route.fallback();
  });
  try {
    await page.goto("/portal");
    await expect(
      page.getByRole("status", { name: "Loading workspace" }),
    ).toBeVisible();
    await expect(page.getByTestId("ask-input")).toHaveCount(0);
    expect(reads).toEqual([]);
    session.release();
    const question = page.getByTestId("ask-input");
    await expect(question).toBeEditable();
    await question.fill("Keep this draft.");
    await expect(
      page.getByRole("status", { name: "Loading meetings" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Server settings", exact: true }),
    ).toHaveCount(0);
    expect(reads).toEqual(
      expect.arrayContaining([
        "ask.settings",
        "servers.listEligible",
        "meetings.myList",
      ]),
    );
    servers.release();
    await expect(page.getByText("No meetings in this period.")).toBeVisible();
    await expect(question).toHaveValue("Keep this draft.");
    expect(reads.filter((path) => path === "meetings.myList")).toHaveLength(1);
  } finally {
    session.release();
    servers.release();
  }
});

async function failOneRead(page: Page, path: string) {
  await page.route(
    "**/trpc/" + path + "**",
    (route) =>
      route.fulfill({
        status: 502,
        json: [
          {
            error: {
              message: "Temporarily unavailable",
              code: -32603,
              data: { code: "BAD_GATEWAY", httpStatus: 502 },
            },
          },
        ],
      }),
    { times: 1 },
  );
}

test("a failed settings lookup is not a denial, and history can retry separately", async ({
  page,
}) => {
  await mockAsk(page, false, true);
  await failOneRead(page, "ask.settings");
  await failOneRead(page, "ask.listConversations");
  await page.goto("/portal/ask?list=mine&conversationId=preview-chat");
  const pane = page.getByTestId("ask-pane");
  const question = page.getByTestId("ask-input");
  await expect(pane).toContainText("Couldn’t check Ask access.");
  await expect(pane).not.toContainText("server managers");
  await expect(question).toBeDisabled();
  await pane.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("ask-messages")).toContainText(
    "Preview answer",
  );
  await question.fill("Keep the current draft");
  await page.getByRole("button", { name: "Retry history" }).click();
  await expect(page.getByTestId("ask-conversation-item")).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(question).toHaveValue("Keep the current draft");
  await expect(page.getByTestId("ask-send")).toBeEnabled();
  await expect(page).toHaveURL(/conversationId=preview-chat/);
});

test("Home can switch back to all meetings while server access is pending", async ({
  page,
}) => {
  await mockAsk(page);
  const settings = gate();
  await page.route("**/trpc/ask.settings**", async (route) => {
    if (route.request().url().includes("example")) await settings.ready;
    await route.fallback();
  });
  try {
    await page.goto("/portal");
    const picker = page.getByRole("combobox", { name: "Ask scope" });
    const draft = page.getByTestId("ask-input");
    await draft.fill("Keep this question.");
    await picker.selectOption("example");
    await expect(
      page.getByRole("status", { name: "Loading Ask" }),
    ).toBeVisible();
    await expect(draft).toHaveCount(0);
    await expect(picker).toHaveValue("example");
    await picker.selectOption({ label: "All meetings" });
    await expect(draft).toHaveValue("Keep this question.");
    await expect(draft).toBeEditable();
  } finally {
    settings.release();
  }
});

test("a new server chat stays empty when access and older conversations arrive", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  fixture.showMixedHistory();
  await page.goto("/portal/server/example/ask?newChat=true");
  await expect(page.getByTestId("ask-input")).toBeEditable();
  await expect(page.getByTestId("ask-conversation-item").first()).toBeVisible();
  await expect(page.getByTestId("ask-title")).toHaveText("New chat");
  await expect(page).toHaveURL(/\/portal\/server\/example\/ask\?newChat=true$/);
});

test("a server that disables Ask for members still blocks sends", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  fixture.setData("servers.listEligible", {
    guilds: [
      { id: "example", name: "Example", canManage: false, canBrowse: true },
    ],
  });
  fixture.setData("ask.settings", {
    agentEnabled: true,
    searchEnabled: true,
    askMembersEnabled: false,
    askSharingPolicy: "off",
  });
  await page.goto("/portal/server/example/ask");
  await expect(page.getByTestId("ask-pane")).toContainText(
    "Ask is limited to server managers.",
  );
  await expect(page.getByTestId("ask-input")).toBeDisabled();
  await expect(page.getByTestId("ask-send")).toBeDisabled();
});

test("after an interrupted answer, Home restores the question and waits for an explicit retry", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("ask.startRun"))
      sent.push(request.postData() ?? "");
  });
  await page.addInitScript(() => {
    const prefix = "chronote-ask-run:ask-preview-user:all:";
    sessionStorage.setItem(prefix + "new", "preview-chat");
    sessionStorage.setItem(
      prefix + "preview-chat",
      JSON.stringify({ requestId: "old-request", runId: "old-run" }),
    );
  });
  fixture.setData("ask.getRun", {
    conversationId: "preview-chat",
    runId: "old-run",
    requestId: "old-request",
    status: "interrupted",
    question: "How many times did we meet?",
    text: "Partial draft",
  });
  await page.goto("/portal");
  await expect(
    page.getByText("Answer interrupted. Send again to retry."),
  ).toBeVisible();
  await expect(page.getByTestId("ask-input")).toHaveValue(
    "How many times did we meet?",
  );
  await expect(page.getByText("Partial draft")).toHaveCount(0);
  expect(sent).toHaveLength(0);
  await page.getByTestId("ask-send").click();
  await expect(page.getByTestId("quick-messages")).toContainText(
    "Preview answer",
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain("old-request");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByTestId("quick-messages")).toHaveCount(0);
  await expect(page.getByTestId("ask-input")).toHaveValue("");
});

async function sendFromHome(
  page: Page,
  fixture: Awaited<ReturnType<typeof mockAsk>>,
  question: string,
) {
  const stream = fixture.queueAnswer(question);
  const response = gate();
  await page.route("**/trpc/ask.watchRun**", async (route) => {
    await response.ready;
    await route.fulfill({ contentType: "text/event-stream", body: stream });
  });
  await page.goto("/portal");
  const input = page.getByTestId("ask-input");
  await input.fill(question);
  await input.press("Enter");
  return { input, response };
}

test.describe(() => {
  test.use(visualContext({ width: 390, height: 800 }));
  test("a long reply keeps the phone composer in reach below recent meetings", async ({
    page,
  }) => {
    const fixture = await mockAsk(page);
    fixture.setData("meetings.myList", {
      meetings: unifiedRows(),
      hasMore: false,
      discoveryComplete: true,
    });
    fixture.setAnswer(
      "Discussion notes.\n\n".repeat(28) + "End of the answer.",
    );
    const { input, response } = await sendFromHome(
      page,
      fixture,
      "What did we cover?",
    );
    try {
      await expect(page.getByTestId("ask-stop")).toBeInViewport();
    } finally {
      response.release();
    }
    await expect(page.getByText("End of the answer.")).toBeInViewport();
    await expect(page.getByTestId("ask-send")).toBeInViewport({ ratio: 1 });
    await expect(input).toBeEditable();
  });

  test("a phone follow-up stays on Home until the full thread is opened @visual", async ({
    page,
  }) => {
    const fixture = await mockAsk(page);
    const question = "What did we decide about the playtest?";
    fixture.showMixedHistory();
    fixture.setQuestion(question, "Next playtest");
    fixture.setAnswer(
      "We picked **Friday at noon**. The team will post the new build in [Launch review](/portal/meetings/example/launch) before the session.",
    );
    const { input, response } = await sendFromHome(page, fixture, question);
    const log = page.getByRole("log", { name: "Quick chat" });
    try {
      await expect(log.getByRole("status")).toBeVisible();
      await expect(page.getByTestId("ask-stop")).toBeInViewport();
    } finally {
      response.release();
    }
    await expect(
      log.getByText("Friday at noon", { exact: true }),
    ).toBeVisible();
    await expect(
      log.getByRole("link", { name: "Launch review" }),
    ).toHaveAttribute("href", /scope=all/);
    await input.fill("Who will share the build?");
    await input.press("Shift+Enter");
    await input.pressSequentially("And where?");
    await expect(input).toHaveValue("Who will share the build?\nAnd where?");
    await expect(page.getByTestId("ask-send")).toBeInViewport({ ratio: 1 });
    if (process.env.PW_VISUAL === "true")
      await expect(page).toHaveScreenshot("home-quick-chat.png", {
        animations: "disabled",
      });
    await page.getByRole("link", { name: "Open full conversation" }).click();
    await expect(page.getByTestId("ask-messages")).toContainText(
      "Friday at noon",
    );
    await expect(input).toHaveValue("Who will share the build?\nAnd where?");
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.getByTestId("ask-conversation-item")).toHaveCount(4);
    await expect(
      page.getByRole("button", { name: "Copy response" }),
    ).toBeVisible();
    await expect(page.getByTestId("ask-send")).toBeInViewport({ ratio: 1 });
    if (process.env.PW_VISUAL === "true")
      await expect(page).toHaveScreenshot("ask-open-conversation.png", {
        animations: "disabled",
      });
  });
});
