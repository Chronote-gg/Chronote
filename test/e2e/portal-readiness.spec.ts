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

test("Home waits for sign-in, then shows authorized meetings and accepts a draft while servers load", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  const recent = {
    ...unifiedRows()[0],
    serverId: "example",
    meetingName: "Review agenda",
  };
  fixture.setData("meetings.myList", {
    meetings: [recent],
    hasMore: false,
    discoveryComplete: true,
  });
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
    const row = page.getByRole("link", { name: /Review agenda/ });
    await expect(row).toBeVisible();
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
    await expect(
      page.getByRole("link", { name: "Server settings", exact: true }).first(),
    ).toBeVisible();
    await expect(row).toBeVisible();
    await expect(question).toHaveValue("Keep this draft.");
    expect(reads.filter((path) => path === "meetings.myList")).toHaveLength(1);
  } finally {
    session.release();
    servers.release();
  }
});

for (const [view, path, control] of [
  ["Home", "/portal", "Stop"],
  ["Ask", "/portal/ask", "Escape"],
  ["Home", "/portal", "Escape"],
  ["Ask", "/portal/ask", "Stop"],
]) {
  test(`${view} cancels with ${control} before the server accepts a question`, async ({
    page,
  }) => {
    await mockAsk(page);
    const response = gate();
    const stops: unknown[] = [];
    let sends = 0;
    page.on("request", (request) => {
      if (request.url().includes("ask.startRun")) sends++;
      if (request.url().includes("ask.stopRun"))
        stops.push(request.postDataJSON()[0]);
    });
    await page.route("**/trpc/ask.startRun**", async (route) => {
      const { conversationId, requestId, question } = route
        .request()
        .postDataJSON()[0];
      const data = {
        conversationId,
        requestId,
        question,
        runId: "delayed-run",
        status: "queued",
        text: "",
      };
      await response.ready;
      await route.fulfill({ json: [{ result: { data } }] });
    });
    await page.goto(path);
    const input = page.getByTestId("ask-input");
    const question = "When is the next review?";
    await input.fill(question);
    const sending = page.waitForRequest("**/trpc/ask.startRun**");
    await input.press("Enter");
    const { conversationId } = (await sending).postDataJSON()[0];
    try {
      const stop = page.getByTestId("ask-stop");
      await expect(stop).toBeEnabled();
      if (control === "Stop") await stop.click();
      else await page.keyboard.press("Escape");
      await expect(input).toBeEditable();
      await expect(input).toHaveValue(question);
      await expect(page.getByTestId("ask-send")).toBeEnabled();
      await expect(page.getByText("Answer stopped.")).toBeVisible();
      await input.fill("Revised question");
      expect(stops).toEqual([]);
    } finally {
      response.release();
    }
    await expect
      .poll(() => stops)
      .toEqual([{ serverId: "all", conversationId, runId: "delayed-run" }]);
    expect(sends).toBe(1);
    await expect(input).toHaveValue("Revised question");
    await expect(page.getByTestId("ask-stop")).toHaveCount(0);
  });
}

test("a rejected Discord grant on send offers sign-in without discarding the question", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  fixture.failOnce("ask.startRun", 401);
  await page.goto("/portal");
  const input = page.getByTestId("ask-input");
  await input.fill("Which day did we choose?");
  await input.press("Enter");
  const prompt = page.getByRole("dialog", { name: "Sign-in paused" });
  await expect(
    prompt.getByRole("button", { name: "Continue to sign in" }),
  ).toBeVisible();
  await prompt.getByRole("button", { name: "Stay here" }).click();
  await expect(input).toHaveValue("Which day did we choose?");
  await expect(page).toHaveURL(/\/portal\/?$/);
});

test("a failed settings lookup is not a denial, and history can retry separately", async ({
  page,
}) => {
  const fixture = await mockAsk(page, false, true);
  fixture.failOnce("ask.settings");
  fixture.failOnce("ask.listConversations");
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

async function startHomeChat(page: Page) {
  const fixture = await mockAsk(page);
  await page.goto("/portal");
  const input = page.getByTestId("ask-input");
  const messages = page.getByTestId("quick-messages");
  await input.fill("Preview question");
  await input.press("Enter");
  await expect(messages).toContainText("Preview answer");
  return { fixture, input, messages };
}

async function failHomeAccessRefresh(page: Page) {
  const { fixture, input, messages } = await startHomeChat(page);
  const draft = "Who owns that decision?";
  await input.fill(draft);
  fixture.failOnce("ask.settings");
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  await expect(page.getByText(/Couldn’t check Ask access/)).toBeVisible();
  await expect(messages).toHaveCount(0);
  await expect(input).toHaveCount(0);
  return { fixture, input, messages, draft };
}

test("starting over on Home preserves a separate Ask draft", async ({
  page,
}) => {
  await mockAsk(page);
  await page.goto("/portal/ask?newChat=true");
  const input = page.getByTestId("ask-input");
  const draft = "Which items need another vote?";
  await input.fill(draft);
  await page.getByTestId("nav-home").click();
  await expect(page.getByTestId("portal-home")).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill("Preview question");
  await input.press("Enter");
  await expect(page.getByTestId("quick-messages")).toContainText(
    "Preview answer",
  );
  await input.fill("A follow-up");
  await page.getByRole("link", { name: "Open full conversation" }).click();
  await expect(page.getByTestId("ask-messages")).toContainText(
    "Preview answer",
  );
  await expect(input).toHaveValue("A follow-up");
  await page.getByTestId("nav-home").click();
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(input).toHaveValue("");
  await page.getByTestId("nav-ask").click();
  await expect(page.getByTestId("ask-pane")).toBeVisible();
  await expect(input).toHaveValue(draft);
});

test("Home rechecks history and sends the draft to the original chat after an access failure", async ({
  page,
}) => {
  const { fixture, input, messages, draft } = await failHomeAccessRefresh(page);
  fixture.setAnswer("Updated answer");
  const history = gate();
  await page.route("**/trpc/ask.getConversation**", async (route) => {
    await history.ready;
    await route.fallback();
  });
  try {
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByRole("status", { name: "Loading conversation" }),
    ).toBeVisible();
    await expect(page.getByText("Preview answer")).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Open full conversation" }),
    ).toHaveCount(0);
    await expect(page.getByTestId("ask-send")).toBeDisabled();
  } finally {
    history.release();
  }
  await expect(messages).toContainText("Updated answer");
  await expect(input).toHaveValue(draft);
  const send = page.waitForRequest("**/trpc/ask.startRun**");
  await input.press("Enter");
  expect((await send).postDataJSON()[0]).toMatchObject({
    serverId: "all",
    conversationId: "preview-chat",
    question: draft,
  });
});

function archivePreviewChat(fixture: Awaited<ReturnType<typeof mockAsk>>) {
  fixture.setData("ask.getConversation", {
    conversation: { id: "preview-chat", archivedAt: "2026-11-18" },
    messages: [],
  });
}

test("Home keeps a draft read-only if the chat was archived during an access failure", async ({
  page,
}) => {
  const { fixture, input, messages, draft } = await failHomeAccessRefresh(page);
  fixture.failOnce("ask.getConversation");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(messages).toContainText("Couldn’t load this chat.");
  await expect(input).toBeDisabled();
  await expect(messages).not.toContainText("Preview answer");
  archivePreviewChat(fixture);
  await messages.getByRole("button", { name: "Try again" }).click();
  await expect(input).toHaveAttribute(
    "placeholder",
    "Archived chats are read only.",
  );
  await expect(input).toHaveValue(draft);
  await expect(input).toBeDisabled();
  await expect(page.getByTestId("ask-send")).toBeDisabled();
});

test("changing the Home scope during an access failure leaves the old chat behind", async ({
  page,
}) => {
  const { input, messages, draft } = await failHomeAccessRefresh(page);
  const picker = page.getByRole("combobox", { name: "Ask scope" });
  await picker.selectOption("example");
  await expect(input).toHaveValue(draft);
  await expect(messages).toHaveCount(0);
  await picker.selectOption("all");
  await expect(input).toHaveValue(draft);
  await expect(messages).toHaveCount(0);
  const send = page.waitForRequest("**/trpc/ask.startRun**");
  await input.press("Enter");
  expect((await send).postDataJSON()[0].conversationId).not.toBe(
    "preview-chat",
  );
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

async function restoreRun(
  page: Page,
  pointer: "home" | "new",
  followUp = false,
) {
  await page.addInitScript(
    ({ pointer, followUp }) => {
      const prefix = "chronote-ask-run:ask-preview-user:all:";
      sessionStorage.setItem(prefix + pointer, "preview-chat");
      sessionStorage.setItem(
        prefix + "preview-chat",
        JSON.stringify({
          requestId: "preview-request",
          runId: "preview-run",
          followUp,
        }),
      );
    },
    { pointer, followUp },
  );
}

test("Home leaves an unfinished Ask question for the original composer", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  await restoreRun(page, "new");
  fixture.setData("ask.getRun", {
    conversationId: "preview-chat",
    runId: "preview-run",
    requestId: "preview-request",
    status: "stopped",
    question: "Which report is due?",
    text: "",
  });
  await page.goto("/portal");
  const input = page.getByTestId("ask-input");
  await input.fill("A separate Home draft");
  await page.getByTestId("nav-ask").click();
  await expect(page.getByTestId("ask-pane")).toContainText("Answer stopped.");
  await expect(input).toHaveValue("Which report is due?");
  await page.getByTestId("nav-home").click();
  await expect(input).toHaveValue("A separate Home draft");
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
  await restoreRun(page, "home");
  fixture.setData("ask.getRun", {
    conversationId: "preview-chat",
    runId: "preview-run",
    requestId: "preview-request",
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
  expect(sent[0]).toContain('"conversationId":"preview-chat"');
  expect(sent[0]).not.toContain("preview-request");
  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByTestId("quick-messages")).toHaveCount(0);
  await expect(page.getByTestId("ask-input")).toHaveValue("");
  await page.getByTestId("ask-input").fill("A separate question");
  await page.getByTestId("ask-send").click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).not.toContain("preview-chat");
});

test("a recovered follow-up respects an archive on the first history read", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  await restoreRun(page, "home", true);
  fixture.setData("ask.getRun", fixture.completedRun);
  archivePreviewChat(fixture);
  await page.goto("/portal");
  await expect(
    page.getByRole("link", { name: "Open full conversation" }),
  ).toBeVisible();
  await expect(page.getByTestId("ask-input")).toBeDisabled();
  await expect(page.getByTestId("quick-messages")).not.toContainText(
    "Preview answer",
  );
});

test("a restored answer cannot overwrite a newer history read after a retry", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  await restoreRun(page, "home", true);
  fixture.setData("ask.getRun", fixture.completedRun);
  await page.goto("/portal");
  const messages = page.getByTestId("quick-messages");
  const input = page.getByTestId("ask-input");
  await expect(messages).toContainText("Preview answer");
  await expect(input).toBeEditable();
  fixture.failOnce("ask.getConversation");
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  const retry = messages.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  archivePreviewChat(fixture);
  await retry.click();
  await expect(input).toHaveAttribute(
    "placeholder",
    "Archived chats are read only.",
  );
  await expect(input).toBeDisabled();
  await expect(messages).not.toContainText("Preview answer");
});

test("reloading during a follow-up keeps earlier messages and retries in the same chat", async ({
  page,
}) => {
  const { fixture, input, messages } = await startHomeChat(page);

  const question = "Who owns that?";
  const pending = gate();
  const start = () => page.waitForRequest("**/trpc/ask.startRun**");
  await page.route(
    "**/trpc/ask.startRun**",
    async (route) => {
      await pending.ready;
      await route.abort();
    },
    { times: 1 },
  );
  const sending = start();
  await input.fill(question);
  await input.press("Enter");
  const { requestId, conversationId } = (await sending).postDataJSON()[0];
  expect(conversationId).toBe("preview-chat");
  fixture.setData("ask.getRunByRequest", {
    conversationId,
    requestId,
    question,
    runId: "follow-up",
    status: "stopped",
    text: "",
  });
  try {
    await page.reload();
  } finally {
    pending.release();
  }
  await expect(page.getByText("Answer stopped.")).toBeVisible();
  await expect(input).toHaveValue(question);
  await expect(messages).toContainText("Preview answer");
  const retry = start();
  await page.getByTestId("ask-send").click();
  const retried = (await retry).postDataJSON()[0];
  expect(retried).toMatchObject({
    serverId: "all",
    conversationId,
    question,
    requestId: expect.any(String),
  });
  expect(retried.requestId).not.toBe(requestId);
  await expect(page.getByText("Answer stopped.")).toHaveCount(0);
  await expect(input).toHaveValue("");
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
