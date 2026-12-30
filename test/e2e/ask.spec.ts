import { expect, test } from "./fixtures";
import { mockAsk, mockGuilds } from "./mockData";

test("ask page lists conversations and sends a question (mock)", async ({
  serverSelectPage,
  nav,
  askPage,
}) => {
  await serverSelectPage.goto();
  await serverSelectPage.openServerByName(mockGuilds.ddm.name);

  await nav.goToAsk();
  await expect(askPage.root()).toBeVisible();
  await expect(askPage.scope()).toHaveValue("all");
  await expect(askPage.title()).toHaveText("New chat");
  await expect(
    askPage.conversationItemByTitle(mockAsk.conversationTitle),
  ).toContainText(mockGuilds.ddm.name);
  await askPage.scope().selectOption(mockGuilds.ddm.id);
  await expect(askPage.scope()).toHaveValue(mockGuilds.ddm.id);
  await askPage.waitForReady(mockAsk.conversationTitle);

  if (mockAsk.conversationTitle) {
    const conversation = askPage.conversationItemByTitle(
      mockAsk.conversationTitle,
    );
    await expect(conversation).toBeVisible();
    if (mockAsk.conversationSummarySnippet) {
      await expect(conversation).toContainText(
        mockAsk.conversationSummarySnippet,
      );
    }
  }

  await askPage.startNewChat();
  await expect(askPage.title()).toContainText(/new chat/i);

  const question = "Summarize the last session.";
  await askPage.askWithKeyboard(question);
  await expect(askPage.userMessage(question)).toBeVisible();
  await expect(askPage.latestChronoteMessage()).toContainText(
    /mock answer for/i,
    {
      timeout: 15000,
    },
  );
  await expect(askPage.input()).toBeEnabled({ timeout: 15000 });
  await expect(askPage.input()).toBeFocused();

  if (mockAsk.conversationTitle) {
    await askPage.switchListMode("mine");
    await askPage.conversationItemByTitle(mockAsk.conversationTitle).click();
    await expect(askPage.archiveButton()).toBeVisible();
    await askPage.archiveButton().click();
    await expect(askPage.archiveConfirmButton()).toBeVisible();
    await askPage.archiveConfirmButton().click();
    await askPage.switchListMode("archived");
    await expect(
      askPage.conversationItemByTitle(mockAsk.conversationTitle),
    ).toBeVisible();
    await askPage.conversationItemByTitle(mockAsk.conversationTitle).click();
    await expect(askPage.unarchiveButton()).toBeVisible();
  }
});

test("all history keeps the list, search and origin when reopening a server chat", async ({
  page,
  askPage,
}) => {
  const server = mockGuilds.chronote;
  const question = "Which playtest needs a volunteer?";
  await page.goto("/portal/ask");
  await askPage.scope().selectOption(server.id);
  await expect(askPage.scope()).toHaveValue(server.id);
  await expect(askPage.title()).toHaveText("New chat");
  await askPage.ask(question);
  await expect(askPage.latestChronoteMessage()).toContainText("Mock answer");
  await expect(page).toHaveURL(/conversationId=/);
  const original = new URL(page.url()).searchParams.get("conversationId");
  await page.goto("/portal/ask");
  const row = askPage.conversationItemByTitle(question);
  await expect(askPage.title()).toHaveText("New chat");
  await expect(row).toContainText(server.name);
  const search = page.getByRole("textbox", { name: "Search chats" });
  const filter = ` ${server.name} `;
  await search.fill(filter);
  const otherServer = askPage.conversationItemByTitle("Loot split notes");
  await expect(otherServer).toHaveCount(0);
  await row.press("Enter");
  await expect(askPage.title()).toHaveText(question);
  await expect(search).toHaveValue(filter);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(otherServer).toContainText(mockGuilds.ddm.name);
  await page.reload();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(askPage.scope()).toHaveValue("all");
  await expect(page.getByTestId("ask-pane")).toContainText(
    "Searches " + server.name + " only.",
  );
  const sent = page.waitForRequest((request) =>
    request.url().includes("ask.startRun"),
  );
  await askPage.ask("Who is available?");
  expect(Object.values((await sent).postDataJSON())[0]).toMatchObject({
    serverId: server.id,
    conversationId: original,
  });
  await expect(row).toContainText("Who is available?");
  await expect(otherServer).toBeVisible();
  await askPage.startNewChat();
  await expect(askPage.title()).toHaveText("New chat");
  await expect(page.getByTestId("ask-share")).toHaveCount(0);
  await expect(askPage.scope()).toHaveValue("all");
  await expect(page.getByTestId("ask-pane")).not.toContainText(
    "Searches " + server.name + " only.",
  );
  await expect(page).not.toHaveURL(/conversationServerId/);
});

test("the mobile history drawer stays open across archived and active server chats", async ({
  page,
  askPage,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/portal/ask");
  const open = page.getByRole("button", { name: "Chats", exact: true });
  await open.click();
  const drawer = page.getByRole("dialog", { name: "Chats" });
  await expect(drawer).toBeVisible();
  await askPage.switchListMode("archived");
  const archive = askPage.conversationItemByTitle("Old combat recap");
  await expect(archive).toContainText(mockGuilds.ddm.name);
  await expect(drawer).toBeVisible();
  await archive.click();
  await expect(drawer).toBeHidden();
  await expect(askPage.unarchiveButton()).toBeVisible();
  await open.click();
  await askPage.switchListMode("mine");
  const active = askPage.conversationItemByTitle("Loot split notes");
  await expect(active).toBeVisible();
  await expect(drawer).toBeVisible();
  await active.click();
  await expect(askPage.title()).toHaveText("Loot split notes");
  await expect(askPage.scope()).toHaveValue("all");
  await expect(askPage.input()).toBeInViewport({ ratio: 1 });
  await expect(askPage.renameButton()).toBeInViewport({ ratio: 1 });
});
