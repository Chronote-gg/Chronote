import { test, expect } from "@playwright/test";
import { mockAsk } from "./askPreview";
import { assertPageCanScroll } from "./scrollAssertions";
import { visualContext } from "./visualUtils";

test.describe(() => {
  test.use(visualContext({ width: 390, height: 800 }));

  test("combined chat history drawer @visual", async ({ page }) => {
    (await mockAsk(page)).showMixedHistory();
    await page.goto("/portal/ask");
    await page.getByRole("button", { name: "Chats", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Chats" });
    const chats = drawer.getByTestId("ask-conversation-item");
    await expect(chats).toHaveCount(4);
    await expect(chats.first()).toContainText("Nov 17");
    await expect(chats.nth(1)).toContainText("All meetings");
    await expect(chats.nth(2)).toContainText("Lantern Club");
    await expect(chats.last()).toBeInViewport({ ratio: 1 });
    if (process.env.PW_VISUAL === "true")
      await expect(page).toHaveScreenshot("ask-chat-history-390-800.png", {
        animations: "disabled",
      });
  });
});

test("a long server and chat name leave room to read and reply on a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const serverName = "Engineering".repeat(8);
  const title = "ProductPlanning".repeat(4);
  (await mockAsk(page)).showMixedHistory(serverName, title);
  await page.goto("/portal/ask");
  await page.getByRole("button", { name: "Chats", exact: true }).click();
  await page.getByTestId("ask-conversation-item").first().click();
  await expect(page.getByTestId("ask-title")).toHaveText(title);
  await expect(page.getByTestId("ask-pane")).toContainText(serverName);
  await expect(
    page.getByTestId("ask-messages").getByText("Preview answer"),
  ).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("ask-send")).toBeInViewport({ ratio: 1 });
  const messages = page
    .getByTestId("ask-messages")
    .locator("[data-scrollarea-viewport]");
  expect(await messages.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
});

test("refreshing Ask clears revoked titles and context without losing the draft", async ({
  page,
}) => {
  const fixture = await mockAsk(page);
  await page.goto("/portal/server/example/ask");
  const draft = page.getByTestId("ask-input");
  await draft.fill("Keep this draft");
  await page.getByRole("button", { name: "Add to context" }).first().click();
  const selection = page.getByRole("group", { name: "Meeting context" });
  await expect(selection).toBeVisible();
  fixture.revokeContext();
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  await expect(page.getByText(/We removed a meeting/)).toBeVisible();
  await expect(page.getByText("Product planning")).toHaveCount(0);
  await expect(selection).toHaveCount(0);
  await expect(draft).toHaveValue("Keep this draft");
});

test("selected Ask context does not cross browser conversation navigation", async ({
  page,
}) => {
  await mockAsk(page, false, true);
  await page.goto("/portal/server/example/ask");
  await expect(page.getByTestId("ask-title")).toHaveText("Preview question");
  await page.getByTestId("ask-new").click();
  await page.getByRole("button", { name: "Add to context" }).first().click();
  const chipCopy = page.getByRole("group", { name: "Meeting context" });
  await expect(chipCopy).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("ask-title")).toHaveText("Preview question");
  await expect(chipCopy).not.toBeVisible();
  await page.goForward();
  await expect(page.getByTestId("ask-title")).toHaveText("Preview question");
  await expect(chipCopy).not.toBeVisible();
});

for (const viewport of [
  { width: 1366, height: 600 },
  { width: 390, height: 844 },
]) {
  test(`Ask starting layout ${viewport.width}x${viewport.height} @visual`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mockAsk(page);
    await page.goto("/portal/server/example/ask");
    await expect(
      page.getByRole("button", { name: "Add to context" }).first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ask-input")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("ask-send")).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("button", { name: "Add to context" }).first(),
    ).toBeInViewport({ ratio: 1 });
    const messages = page
      .getByTestId("ask-messages")
      .locator("[data-scrollarea-viewport]");
    expect(
      await messages.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBe(0);
    if (viewport.width < 1000) {
      await page.getByRole("button", { name: "Chats", exact: true }).click();
      await expect(
        page.getByRole("dialog").getByTestId("ask-search"),
      ).toBeVisible();
      await page.getByRole("dialog").getByTestId("ask-new").click();
      await expect(page.getByRole("dialog")).not.toBeVisible();
      await expect(page.getByTestId("ask-input")).toBeInViewport({ ratio: 1 });
    }
    await page.screenshot({
      path: `test-results/ask-starting-${viewport.width}-${viewport.height}.png`,
    });
    if (process.env.PW_VISUAL === "true")
      await expect(page).toHaveScreenshot(
        `ask-starting-${viewport.width}-${viewport.height}.png`,
        { animations: "disabled" },
      );
  });
}

test("long threads scroll independently and let readers return to the latest reply", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 });
  const chat = await mockAsk(page, false, true);
  chat.setAnswer(
    Array.from({ length: 60 }, (_, i) => "- Item " + (i + 1)).join("\n"),
  );
  await page.goto("/portal/ask?conversationId=preview-chat");
  const messages = page
    .getByTestId("ask-messages")
    .locator("[data-scrollarea-viewport]");
  const last = page.getByText("Item 60", { exact: true });
  await expect(last).toBeInViewport();
  await assertPageCanScroll(page, messages);
  await expect(last).not.toBeInViewport();
  await expect(page.getByTestId("ask-input")).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Jump to latest message" }).click();
  await expect(last).toBeInViewport();
});

for (const fails of [false, true]) {
  test(`selected Ask context ${fails ? "survives failure" : "clears after success"}`, async ({
    page,
  }) => {
    await mockAsk(page, fails);
    await page.goto("/portal/server/example/ask");
    await page.getByRole("button", { name: "Add to context" }).first().click();
    const chipCopy = page.getByRole("group", { name: "Meeting context" });
    await expect(chipCopy).toBeVisible();
    await expect(page.getByTestId("ask-input")).toHaveValue("");
    await page.getByRole("button", { name: "Decisions", exact: true }).click();
    await expect(page.getByTestId("ask-input")).toHaveValue(
      "What decisions were made in our meetings?",
    );
    await expect(page.getByText("Preview answer", { exact: true })).toHaveCount(
      0,
    );
    await page.getByTestId("ask-input").fill("Preview question");
    await page.getByTestId("ask-send").click();
    if (fails) {
      await expect(
        page.getByText("Preview: question could not be sent", { exact: true }),
      ).toBeVisible();
      await expect(chipCopy).toBeVisible();
      await expect(page.getByTestId("ask-input")).toHaveValue(
        "Preview question",
      );
    } else {
      await expect(
        page.getByText("Preview answer", { exact: true }).first(),
      ).toBeVisible();
      await expect(chipCopy).not.toBeVisible();
      await expect(page.getByTestId("ask-input")).toHaveValue("");
    }
  });
}

test("full meeting search adds older context while keeping the question and page", async ({
  page,
}) => {
  await mockAsk(page);
  await page.goto("/portal/server/example/ask");
  await page.getByTestId("ask-input").fill("Keep this draft");
  await page
    .getByRole("button", { name: "Add meeting context", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Find meeting context" })
    .fill("earlier");
  await expect(
    page.getByRole("dialog").getByText("Earlier planning", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("note")).toContainText(
    "Some accessible meetings may be missing",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", {
      name: "Earlier planning, Add to context",
      exact: true,
    })
    .click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("group", { name: "Meeting context" }),
  ).toBeVisible();
  await expect(page.getByTestId("ask-input")).toHaveValue("Keep this draft");
  await expect(page).toHaveURL(/\/portal\/server\/example\/ask$/);
});

test("recent history fallback sends without agent routes or indexed search", async ({
  page,
}) => {
  const agentRequests: string[] = [];
  page.on("request", (request) => {
    if (/ask\.(startRun|getRun|watchRun|searchMeetings)/.test(request.url()))
      agentRequests.push(request.url());
  });
  await mockAsk(page, false, false, true);
  await page.goto("/portal/server/example/ask");
  await expect(page.getByRole("note")).toHaveText(
    "Answers use up to 25 recent meetings you can access.",
  );
  await expect(
    page.getByRole("button", { name: "Add meeting context", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Add to context" }).first().click();
  await page.getByTestId("ask-input").fill("Preview question");
  await page.getByTestId("ask-send").click();
  await expect(
    page.getByText("Preview answer", { exact: true }).first(),
  ).toBeVisible();
  expect(agentRequests).toEqual([]);
});

test("short Ask viewport keeps context and composer actions in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 600 });
  await mockAsk(page);
  await page.goto("/portal/server/example/ask");
  await expect(
    page.getByRole("button", { name: "Add meeting context" }),
  ).toBeInViewport({ ratio: 1 });
  const firstContext = page
    .getByRole("button", { name: "Add to context" })
    .first();
  await expect(firstContext).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("ask-input")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("ask-send")).toBeInViewport({ ratio: 1 });
});

test("home starts a private thread only after send and supports follow-up references", async ({
  page,
}) => {
  await mockAsk(page);
  const sent: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("ask.startRun")) sent.push(req.postData() ?? "");
  });
  await page.goto("/");
  const input = page.getByTestId("ask-input");
  await expect(input).toBeVisible();
  await expect(page).toHaveURL(/\/portal\/?$/);
  await input.fill("Discuss #gen");
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(2);
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(input).toHaveValue("Discuss #general-notes ");
  expect(sent).toEqual([]);
  await page.getByTestId("ask-send").click();
  const messages = page.getByTestId("quick-messages");
  await expect(messages).toContainText("Preview answer");
  await expect(page).toHaveURL(/\/portal\/?$/);
  expect(page.url()).not.toContain("Discuss");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("Discuss #general-notes");
  expect(sent[0]).toContain('"serverId":"all"');
  await expect(
    page.getByText("Preview answer", { exact: true }).first(),
  ).toBeVisible();
  await input.fill("What did @ex");
  const person = page.getByRole("option", { name: /Example Person/ });
  await expect(person).toBeInViewport({ ratio: 1 });
  const popup = page.getByRole("listbox", { name: "People" });
  const rowHeight = await person.evaluate((row) => row.clientHeight);
  expect(await popup.evaluate((list) => list.clientHeight)).toBeLessThan(
    rowHeight * 2,
  );
  await person.click();
  await expect(input).toHaveValue("What did @Example Person ");
  expect(sent).toHaveLength(1);
  await input.press("Enter");
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toContain('"conversationId":"preview-chat"');
  await expect(input).toHaveValue("");
  await expect(page).toHaveURL(/\/portal\/?$/);
  await input.fill("Another follow-up");
  await page.getByRole("link", { name: "Open full conversation" }).click();
  await expect(page).toHaveURL(/\/portal\/ask\?.*conversationId=preview-chat/);
  await expect(page.getByTestId("ask-messages")).toContainText(
    "Preview answer",
  );
  await expect(input).toHaveValue("Another follow-up");
  expect(sent).toHaveLength(2);
});

test("the narrow Ask footer keeps both policy links accessible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await mockAsk(page);
  await page.goto("/portal/server/example/ask");
  await expect(page.getByTestId("ask-input")).toBeVisible();
  await expect(page.getByText("Press Ctrl+Enter to send.")).toBeHidden();
  for (const name of ["Privacy", "Terms"])
    await expect(page.getByRole("link", { name, exact: true })).toBeInViewport({
      ratio: 1,
    });
});

test("changing the Ask filter starts fresh, retains the draft and leaves selected meetings behind", async ({
  page,
}) => {
  await mockAsk(page, false, true);
  await page.goto("/portal/ask?newChat=true");
  const scope = page.getByRole("combobox", { name: "Ask scope" });
  const question = page.getByTestId("ask-input");
  await expect(scope).toHaveValue("all");
  await question.fill("What was decided?");
  await page.getByRole("button", { name: "Add to context" }).first().click();
  const included = page.getByRole("group", { name: "Meeting context" });
  await expect(included).toBeVisible();
  await scope.selectOption("example");
  await expect(scope).toHaveValue("example");
  await expect(page).toHaveURL(/\/portal\/server\/example\/ask\?newChat=true$/);
  await expect(question).toHaveValue("What was decided?");
  await expect(included).toBeHidden();
  await expect(page.getByTestId("ask-messages")).not.toContainText(
    "Preview answer",
  );
  await expect(page.getByTestId("ask-list-mode")).toContainText("Shared");
  await scope.selectOption("all");
  await expect(page).toHaveURL(/\/portal\/ask\?newChat=true$/);
  await expect(question).toHaveValue("What was decided?");
  await expect(page.getByTestId("ask-list-mode")).not.toContainText("Shared");
  await expect(page.getByTestId("ask-messages")).not.toContainText(
    "Preview answer",
  );
});

test("an explicit Home server filter stays in force for the submitted chat", async ({
  page,
}) => {
  await mockAsk(page);
  await page.goto("/portal");
  await page
    .getByRole("combobox", { name: "Ask scope" })
    .selectOption("example");
  await page.getByTestId("ask-input").fill("When did we decide?");
  const request = page.waitForRequest((request) =>
    request.url().includes("ask.startRun"),
  );
  await page.getByTestId("ask-send").click();
  expect(Object.values((await request).postDataJSON())[0]).toMatchObject({
    serverId: "example",
  });
  await expect(page.getByTestId("quick-messages")).toContainText(
    "Preview answer",
  );
  await expect(page).toHaveURL(/\/portal\/?$/);
  await page.getByRole("link", { name: "Open full conversation" }).click();
  await expect(page).toHaveURL(
    /\/portal\/server\/example\/ask\?.*conversationId=preview-chat/,
  );
  await expect(page.getByRole("combobox", { name: "Ask scope" })).toHaveValue(
    "example",
  );
  await page.getByTestId("nav-ask").click();
  await expect(page.getByRole("combobox", { name: "Ask scope" })).toHaveValue(
    "all",
  );
});

test("All meetings sends selected context with its source and reopens a private account chat", async ({
  page,
}) => {
  await page.goto("/portal/ask?newChat=true");
  await expect(page.getByRole("combobox", { name: "Ask scope" })).toHaveValue(
    "all",
  );
  const add = page.getByRole("button", { name: "Add to context" });
  await add.first().click();
  await expect(page.getByRole("button", { name: "Added" })).toHaveCount(1);
  const remove = page.getByRole("button", {
    name: /^Remove .+ · .+ from context$/,
  });
  await expect(remove).toHaveAttribute("tabindex", "0");
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(page.getByTestId("ask-input")).toBeFocused();
  await add.first().click();
  await expect(remove).toBeVisible();
  const question = "What happened in this meeting?";
  await page.getByTestId("ask-input").fill(question);
  const sent = page.waitForRequest((request) =>
    request.url().includes("ask.startRun"),
  );
  await page.getByTestId("ask-send").click();
  expect(Object.values((await sent).postDataJSON())[0]).toMatchObject({
    serverId: "all",
    question,
    contextMeetingIds: [
      { serverId: expect.any(String), id: expect.any(String) },
    ],
  });
  await expect(page).toHaveURL(/\/portal\/ask\?.*conversationId=/);
  const answer = page.getByTestId("ask-messages");
  await expect(answer).toContainText("Mock answer");
  await page.reload();
  await expect(answer).toContainText(question);
  await expect(page.getByTestId("ask-share")).toHaveCount(0);
  await expect(page.getByTestId("ask-list-mode")).not.toContainText("Shared");
});

test("account citations open the correct source even for the same meeting ID", async ({
  page,
}) => {
  const fixture = await mockAsk(page, false, true);
  fixture.setAnswer(
    "[First](/portal/meetings/first/voice%23time) [Second](/portal/meetings/second/voice%23time?eventId=event)",
  );
  await page.goto("/portal/ask?conversationId=preview-chat");
  const messages = page.getByTestId("ask-messages");
  const first = messages.getByRole("link", { name: "First" });
  const second = messages.getByRole("link", { name: "Second" });
  const base =
    "/portal/meetings?scope=all&meetingId=voice%23time&meetingServerId=";
  await expect(first).toHaveAttribute("href", base + "first");
  await expect(second).toHaveAttribute("href", base + "second&eventId=event");
  await expect(second).not.toHaveAttribute("target", "_blank");
});
