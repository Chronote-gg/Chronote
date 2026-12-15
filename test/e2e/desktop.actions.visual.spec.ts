import { expect, test, type Page } from "@playwright/test";
import {
  button,
  configureStudio,
  emit,
  heading,
  list,
  nav,
  open,
  stop,
  time,
} from "../desktop/studioPage";
import { studioData, type Scenario } from "../desktop/studioData";
const rehearsal = "Showcase rehearsal";
const weekly = "Weekly planning";
const askButton = "Ask about this meeting";
const shareButton = "Share meeting";
const correctionButton = "Suggest a correction";
const question = (page: Page) =>
  page.getByRole("textbox", { name: "Question", exact: true });
const review = (page: Page) => button(page, "Review change");
const instructions = (page: Page) =>
  page.getByLabel("What should change?", { exact: true });
const click = (page: Page, name: string) => button(page, name).click();
const count = (page: Page, name: string) =>
  page.evaluate((key) => localStorage.getItem(key), name);
const approved = { approved: true };
type Settings = NonNullable<Scenario["actions"]>;
async function visit(
  page: Page,
  name: string,
  actions: Settings = approved,
  options: Partial<Scenario> = {},
) {
  await open(page, { actions, ...options });
  await nav(page).getByText(name, { exact: true }).click();
  await expect(heading(page, name)).toBeVisible();
}
async function mockClipboard(page: Page) {
  await page.addInitScript(() => {
    let copy = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        readText: async () => copy,
        writeText: async (value: string) => {
          copy = value;
        },
      },
    });
  });
}
async function inAsk(page: Page, actions: Settings = approved) {
  await visit(page, rehearsal, actions);
  await click(page, askButton);
}
async function audience(page: Page, option: string) {
  await page.getByRole("radio", { name: option }).check();
  await review(page).click();
}
async function usingLink(page: Page, actions: Settings = approved) {
  await visit(page, rehearsal, actions);
  await click(page, shareButton);
  await audience(page, "Server members");
  await click(page, "Create server link");
}
async function propose(
  page: Page,
  actions: Settings = approved,
  meeting = weekly,
) {
  await visit(page, meeting, actions);
  await click(page, correctionButton);
  await instructions(page).fill("Use the new start time.");
  await click(page, "Generate proposal");
}

test.describe("In-app meeting actions @visual", () => {
  configureStudio({ width: 1080, height: 740 }, "UTC");
  test("each workflow asks for separate consent and keeps existing playback and write access", async ({
    page,
  }) => {
    await visit(
      page,
      rehearsal,
      {},
      { editAllowed: true, allowAudio: true, holdFirstApproval: true },
    );
    await click(page, askButton);
    await click(page, "Allow Ask");
    await expect(button(page, "Cancel request")).toBeVisible();
    await click(page, "Back to meeting");
    await expect.poll(() => count(page, "canceledApproval")).toBe("true");
    await click(page, askButton);
    await click(page, "Allow Ask");
    await expect(question(page)).toBeEnabled();
    expect(await count(page, "approval")).toBe("ask");
    await click(page, "Back to meeting");
    await click(page, shareButton);
    await click(page, "Allow sharing");
    await expect(
      page.getByRole("radio", { name: "No share link" }),
    ).toBeChecked();
    await click(page, "Back to meeting");
    await click(page, correctionButton);
    await click(page, "Allow corrections");
    await expect(instructions(page)).toBeEnabled();
    await click(page, "Back to meeting");
    await click(page, askButton);
    await expect(question(page)).toBeEnabled();
    expect(await count(page, "questions")).toBeNull();
    expect(await count(page, "sharingWrites")).toBeNull();
    expect(await count(page, "applied")).toBeNull();
    await nav(page).getByText(weekly, { exact: true }).click();
    await click(page, "Manage meeting");
    await expect(button(page, "Edit notes")).toBeVisible();
    await page.keyboard.press("Escape");
    await click(page, "Listen");
    await expect(button(page, "Pause playback")).toBeVisible();
  });
  test("can remove context, send, open the cited line and return to the private conversation", async ({
    page,
  }) => {
    await inAsk(page);
    await click(page, "Remove " + rehearsal);
    await expect(heading(page, "Ask Chronote")).toBeVisible();
    await click(page, "Attach meeting");
    await page
      .locator(".ask-picker")
      .getByRole("button", { name: /^Showcase rehearsal/ })
      .click();
    await click(page, "Done");
    await click(page, "Who owns the next steps?");
    expect(await count(page, "questions")).toBeNull();
    await question(page).press("Shift+Enter");
    expect(await count(page, "questions")).toBeNull();
    await question(page).press("Enter");
    await click(page, "Open citation 1");
    await expect(button(page, "Transcript")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByText("I’ll send the schedule over this afternoon."),
    ).toBeVisible();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(button(page, "Copy answer")).toHaveCount(1);
    expect(await count(page, "attachments")).toBe(
      JSON.stringify([
        "team#" + new Date(Date.parse(time) - 3 * 86400000).toISOString(),
      ]),
    );
    await question(page).fill("What happens next?");
    await click(page, "Send question");
    await expect(button(page, "Copy answer")).toHaveCount(2);
    await click(page, "New chat");
    expect(await count(page, "histories")).toBeNull();
    await click(page, "History");
    await page.getByRole("button", { name: /Who owns the next steps/ }).click();
    expect(await count(page, "histories")).toBe("1");
    await expect(button(page, "Copy answer")).toHaveCount(2);
    expect(await count(page, "questions")).toBe("2");
    expect(await count(page, "lastPortal")).toBeNull();
  });
  test("multiple attachments show the count, exclude live calls and open the second source", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, legacyAsk: true });
    await click(page, "Attach meeting");
    const picker = page.locator(".ask-picker");
    await expect(picker).not.toContainText("Community call");
    await picker.getByRole("button", { name: /^Monthly review/ }).click();
    await expect(picker.getByText("2 of 3 attached.")).toBeVisible();
    await click(page, "Done");
    await expect(heading(page, "Ask about these meetings")).toBeVisible();
    await click(page, "What changed between these meetings?");
    await click(page, "Send question");
    await expect(page.locator(".ask-question .ask-author")).toHaveText("You");
    await expect(page.locator(".ask-source")).toHaveCount(2);
    await click(page, "Open citation 2");
    await expect(heading(page, "Monthly review")).toBeVisible();
    await click(page, "Back to Ask");
    await expect(button(page, "Remove Monthly review")).toBeVisible();
    await expect(page.locator(".ask-source")).toHaveCount(2);
    expect(await count(page, "questions")).toBe("1");
  });
  test("the server library starts without a meeting, and personal notes stay out of Ask", async ({
    page,
  }) => {
    await visit(page, weekly, { ...approved, legacyAsk: true });
    await expect(button(page, askButton)).toHaveCount(0);
    await nav(page)
      .getByRole("button", { name: "Example studio", exact: true })
      .click();
    await list(page).getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByLabel("Ask in server")).toHaveValue("100001");
    await expect(
      page.getByRole("group", { name: "Attached meetings" }),
    ).toHaveCount(0);
    await click(page, "Attach meeting");
    await expect(page.locator(".ask-picker")).not.toContainText(weekly);
    await click(page, "Done");
    await question(page).fill("Summarize the decisions");
    await click(page, "Send question");
    await expect(button(page, "Copy answer")).toHaveCount(1);
    expect(await count(page, "attachments")).toBe("[]");
  });
  async function sendSample(page: Page) {
    await question(page).fill("What's on the schedule?");
    await click(page, "Send question");
    await expect(button(page, "Copy answer")).toBeVisible();
  }
  test("message links target a single question or answer without changing chat access", async ({
    page,
  }) => {
    await mockClipboard(page);
    await inAsk(page);
    await sendSample(page);
    const links = page.getByRole("button", { name: /^Copy message link at / });
    const label = await links.first().textContent();
    expect(label).toBeTruthy();
    await expect(links.first()).toHaveAccessibleName(
      "Copy message link at " + label,
    );
    await expect(links).toHaveCount(2);
    const readLink = async () =>
      new URL(await page.evaluate(() => navigator.clipboard.readText()));
    await links.first().click();
    const first = await readLink();
    expect(first.pathname).toBe("/portal/server/100001/ask");
    expect(first.searchParams.get("list")).toBe("mine");
    expect(first.searchParams.get("conversationId")).toBeTruthy();
    expect(first.searchParams.get("messageId")).toBeTruthy();
    await links.last().click();
    const second = await readLink();
    expect(second.searchParams.get("conversationId")).toBe(
      first.searchParams.get("conversationId"),
    );
    expect(second.searchParams.get("messageId")).not.toBe(
      first.searchParams.get("messageId"),
    );
    expect(await count(page, "chatShares")).toBeNull();
  });

  test("chat export reads the saved messages again, includes citations in JSON and leaves out the draft", async ({
    page,
  }) => {
    await inAsk(page);
    await sendSample(page);
    await question(page).fill("Private draft content");
    await page.setViewportSize({ width: 390, height: 465 });
    await click(page, "Export chat");
    expect(await count(page, "pickerOpened")).toBeNull();
    await click(page, "Save a copy");
    await expect(page.getByText("Copy saved.")).toBeVisible();
    expect(await count(page, "pickerOpened")).toBe("ask-text");
    const text = await count(page, "copyContents");
    expect(text).toContain("What's on the schedule?");
    expect(text).toContain("Chronote:");
    expect(text).not.toContain("Private draft content");
    await click(page, "Done");
    await click(page, "Export chat");
    await page.getByRole("radio", { name: "Chat data" }).check();
    await click(page, "Save a copy");
    await expect(page.getByText("Copy saved.")).toBeVisible();
    expect(await count(page, "pickerOpened")).toBe("ask-json");
    expect(await count(page, "threadReads")).toBe("2");
    const json = await count(page, "copyContents");
    expect(json).not.toContain("Private draft content");
    expect(JSON.parse(json ?? "null")).toMatchObject({
      serverId: "100001",
      conversation: { visibility: "private" },
      messages: [
        { role: "user" },
        {
          role: "chronote",
          createdAt: expect.any(String),
          citations: [{ index: 1 }],
        },
      ],
    });
    await click(page, "Done");
    await expect(question(page)).toHaveValue("Private draft content");
    expect(await count(page, "questions")).toBe("1");
  });

  test("a revoked chat cannot reach the file picker and clears the old messages", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, denyThread: true });
    await sendSample(page);
    await click(page, "Export chat");
    await click(page, "Save a copy");
    await expect(
      page.getByText(/requested conversation is unavailable/),
    ).toBeVisible();
    await expect(button(page, "Copy answer")).toHaveCount(0);
    expect(await count(page, "pickerOpened")).toBeNull();
    expect(await count(page, "copyContents")).toBeNull();
  });

  test("feedback needs a separate send, cancellation drops the comment and recording controls stay available", async ({
    page,
  }) => {
    await open(page, { actions: approved });
    await click(page, "Record");
    await stop(page).waitFor();
    await nav(page).getByText(rehearsal, { exact: true }).click();
    await click(page, askButton);
    await sendSample(page);
    await expect(button(page, "Export chat")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 480 });
    await click(page, "Mark answer needs work");
    const detail = page.getByLabel(/What could be better/);
    await expect(detail).toBeFocused();
    await detail.fill("Check the source.");
    await expect(detail).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Send feedback")).toBeInViewport({ ratio: 1 });
    await detail.press("Escape");
    await expect(question(page)).toBeVisible();
    await expect(button(page, "Mark answer needs work")).toBeFocused();
    expect(await count(page, "answerRatings")).toBeNull();
    await click(page, "Mark answer helpful");
    await expect(page.getByLabel(/What helped/)).toHaveValue("");
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await click(page, "Send feedback");
    await expect(page.getByText("Feedback saved.")).toBeVisible();
    expect(await count(page, "rating")).toBe("up");
    expect(await count(page, "answerRatings")).toBe("1");
    await expect(stop(page)).toBeEnabled();
  });
  test("a missed feedback receipt keeps the comment and never resends on its own", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, drop: ["feedback"] });
    await sendSample(page);
    await click(page, "Mark answer needs work");
    const note = page.getByLabel(/What could be better/);
    await note.fill("Check the source.");
    await click(page, "Send feedback");
    await expect(page.getByText(/confirm the rating/)).toBeVisible();
    await expect(note).toHaveValue("Check the source.");
    expect(await count(page, "answerRatings")).toBe("1");
    await click(page, "Cancel");
    await expect(page.getByText("Feedback saved.")).toHaveCount(0);
    expect(await count(page, "answerRatings")).toBe("1");
  });
  test("server selection keeps conversation history, attachments and unsent drafts separate", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time), "100001");
    data.servers.push({ id: "100002", name: "Other studio" });
    await open(page, { actions: { ...approved, legacyAsk: true }, data });
    await nav(page).getByRole("button", { name: "Ask Chronote" }).click();
    const server = page.getByLabel("Ask in server");
    await expect(server).toHaveValue("100001");
    await sendSample(page);
    await click(page, "Attach meeting");
    await page
      .locator(".ask-picker")
      .getByRole("button", { name: /^Showcase rehearsal/ })
      .click();
    await click(page, "Done");
    await question(page).fill("First draft");
    await server.selectOption("100002");
    await expect(question(page)).toHaveValue("");
    await expect(button(page, "Remove " + rehearsal)).toHaveCount(0);
    await expect(button(page, "Copy answer")).toHaveCount(0);
    await click(page, "History");
    await expect(page.getByText("No chats here yet.")).toBeVisible();
    await click(page, "Done");
    await question(page).fill("Other draft");
    await server.selectOption("100001");
    await expect(question(page)).toHaveValue("First draft");
    await expect(button(page, "Remove " + rehearsal)).toBeVisible();
    await expect(button(page, "Copy answer")).toHaveCount(1);
    await server.selectOption("100002");
    await expect(question(page)).toHaveValue("Other draft");
    expect(await count(page, "questions")).toBe("1");
  });
  const chooseChatAudience = async (page: Page, option: string) => {
    await page.getByRole("radio", { name: option }).check();
    await click(page, "Review chat sharing");
  };
  test("publishing a chat asks for its own permission and keeps new questions out of a public link", async ({
    page,
  }) => {
    await mockClipboard(page);
    await inAsk(page, {});
    await click(page, "Allow Ask");
    await sendSample(page);
    await click(page, "Share chat");
    await click(page, "Allow chat sharing");
    expect(await count(page, "approval")).toBe("chats");
    expect(await count(page, "chatShares")).toBeNull();
    await chooseChatAudience(page, "Anyone with the link");
    await expect(button(page, "Share publicly")).toBeDisabled();
    await page.getByRole("checkbox").check();
    await click(page, "Share publicly");
    await click(page, "Copy chat link");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("/share/ask/100001/");
    await click(page, "Done");
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByText(/Anyone with the public link/)).toBeVisible();
    await click(page, "Share chat");
    await chooseChatAudience(page, "Private");
    await click(page, "Stop sharing");
    await expect(page.getByText("Chat is private.")).toBeVisible();
    await expect(button(page, "Copy chat link")).toHaveCount(0);
    await click(page, "Done");
    await expect(question(page)).toBeEditable();
    expect(await count(page, "chatShares")).toBe("2");
    expect(await count(page, "questions")).toBe("1");
  });
  test("a server-only chat link opens the portal Shared list and never changes meeting access", async ({
    page,
  }) => {
    await mockClipboard(page);
    await inAsk(page, { ...approved, chatPolicy: "server", policy: "public" });
    await sendSample(page);
    await click(page, "Share chat");
    await expect(
      page.getByRole("radio", { name: "Anyone with the link" }),
    ).toBeDisabled();
    await chooseChatAudience(page, "Server members");
    await click(page, "Share with server");
    await click(page, "Copy chat link");
    const link = new URL(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    expect(link.pathname).toBe("/portal/server/100001/ask");
    expect(link.searchParams.get("list")).toBe("shared");
    expect(link.searchParams.get("conversationId")).toBeTruthy();
    expect(await count(page, "sharingWrites")).toBeNull();
    expect(await count(page, "lastPortal")).toBeNull();
  });
  test("a lost chat link receipt requires a fresh read and never repeats the change", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, drop: ["shareChat"] });
    await sendSample(page);
    await click(page, "Share chat");
    await chooseChatAudience(page, "Server members");
    await click(page, "Share with server");
    await expect(page.getByRole("alert")).toContainText("confirm");
    await expect(button(page, "Share with server")).toHaveCount(0);
    await click(page, "Reload conversation");
    await expect(question(page)).toHaveCount(0);
    await click(page, "Share chat");
    await expect(button(page, "Copy chat link")).toBeVisible();
    expect(await count(page, "chatShares")).toBe("1");
  });
  test("renames a conversation, finds it after archive and restores it in a small window", async ({
    page,
  }) => {
    await inAsk(page);
    await sendSample(page);
    await page.setViewportSize({ width: 390, height: 465 });
    await click(page, "Manage chat");
    const title = page.getByRole("textbox", { name: "Chat title" });
    await title.fill(" ");
    await expect(button(page, "Save title")).toBeDisabled();
    await title.fill("Room schedule");
    await click(page, "Save title");
    await expect(heading(page, "Room schedule")).toBeVisible();
    await click(page, "Manage chat");
    await click(page, "Archive chat");
    await expect(page.getByText(/^Archived\. Restore/)).toBeVisible();
    await click(page, "New chat");
    await expect(button(page, "Remove " + rehearsal)).toBeVisible();
    await click(page, "History");
    await expect(page.getByText("No chats here yet.")).toBeVisible();
    await click(page, "Archived");
    const search = page.getByRole("searchbox", { name: "Find conversation" });
    await search.fill("zzz");
    await expect(page.getByText("No matching conversations.")).toBeVisible();
    await search.fill("schedule");
    await page.getByRole("button", { name: /Room schedule/ }).click();
    await click(page, "Manage chat");
    await click(page, "Restore chat");
    await expect(question(page)).toBeEditable();
    await expect(button(page, "Copy answer")).toBeVisible();
  });
  test("chats shared with me have no question or ownership controls", async ({
    page,
  }) => {
    await inAsk(page);
    await click(page, "History");
    await click(page, "Shared");
    await page
      .getByRole("button", { name: /Who will check the schedule/ })
      .click();
    await expect(
      page.getByText("The host will send the schedule this afternoon."),
    ).toBeVisible();
    await expect(page.locator(".ask-question .ask-author")).toHaveText(
      "Chat owner",
    );
    await expect(question(page)).toHaveCount(0);
    await expect(button(page, "Manage chat")).toHaveCount(0);
    await expect(button(page, "Share chat")).toHaveCount(0);
    await expect(button(page, "Export chat")).toHaveCount(0);
    await expect(button(page, "Mark answer helpful")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^Copy message link at / }),
    ).toHaveCount(2);
    await click(page, "New chat");
    await expect(question(page)).toBeEditable();
  });
  test("a failed follow-up hides earlier messages until access is refreshed and preserves the draft", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, failFollowup: true, legacyAsk: true });
    await sendSample(page);
    const draft = "What changed after that?";
    await question(page).fill(draft);
    await click(page, "Send question");
    await expect(page.getByRole("alert")).toContainText("check access");
    await expect(button(page, "Copy answer")).toHaveCount(0);
    await expect(button(page, "Share chat")).toHaveCount(0);
    await click(page, "Reload chat");
    await expect(button(page, "Copy answer")).toHaveCount(1);
    await expect(question(page)).toHaveValue(draft);
    expect(await count(page, "questions")).toBe("2");
  });
  test("a server denying the reply clears partial text and prevents another send until a fresh read", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, denyStatus: true });
    await question(page).fill("Can I still ask?");
    await click(page, "Send question");
    await expect(page.getByRole("alert")).toContainText("unavailable");
    await expect(question(page)).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Conversation" }),
    ).toHaveCount(0);
    await click(page, "Retry");
    await expect(question(page)).toHaveValue("Can I still ask?");
    expect(await count(page, "questions")).toBe("1");
  });
  test("a restricted meeting in a chat blocks the share before a link or copy button appears", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, shareDenied: true });
    await sendSample(page);
    await click(page, "Share chat");
    await chooseChatAudience(page, "Server members");
    await click(page, "Share with server");
    await expect(page.getByRole("alert")).toContainText("restricted meeting");
    await expect(button(page, "Copy chat link")).toHaveCount(0);
    expect(await count(page, "chatShares")).toBeNull();
  });
  test("a lost non-streamed answer is available through History without repeating the question", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, legacyAsk: true, drop: ["start"] });
    const prompt = "Who is doing the room check?";
    await question(page).fill(prompt);
    await click(page, "Send question");
    await expect(
      page.getByText(/check your conversation history/i),
    ).toBeVisible();
    await expect(page.getByText(prompt, { exact: true })).toBeVisible();
    await expect(button(page, "Send question")).toBeDisabled();
    await click(page, "History");
    await page.getByRole("button", { name: /Who is doing/ }).click();
    await expect(button(page, "Copy answer")).toBeVisible();
    expect(await count(page, "questions")).toBe("1");
  });
  test("a missed start response checks status without a second question", async ({
    page,
  }) => {
    await inAsk(page, { ...approved, drop: ["start", "status"] });
    await question(page).fill("Where are we meeting?");
    await click(page, "Send question");
    await click(page, "Check reply");
    await expect(button(page, "Copy answer")).toBeVisible();
    expect(await count(page, "questions")).toBe("1");
  });
  test("three attachments fit above a running recorder, with source editing and both stop controls reachable", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time), "100001");
    const example = data.meetings.find((m) => m.title === rehearsal);
    if (!example) throw Error("Expected a completed example");
    const third = "Production follow-up and venue review";
    data.meetings.push(
      { ...example, title: third, id: "other#" + time },
      { ...example, title: "Standup", id: "standup#" + time },
    );
    await open(page, { data, actions: { ...approved, holdAsk: true } });
    await click(page, "Record");
    await stop(page).waitFor();
    await nav(page).getByText(rehearsal, { exact: true }).click();
    await click(page, askButton);
    await click(page, "Attach meeting");
    const picker = page.locator(".ask-picker");
    await picker.getByRole("button", { name: /^Monthly review/ }).click();
    await picker.getByRole("button", { name: /^Production follow-up/ }).click();
    await expect(
      picker.getByRole("button", { name: /^Standup/ }),
    ).toBeDisabled();
    await click(page, "Done");
    await page.setViewportSize({ width: 390, height: 465 });
    const inside = async (name: string) =>
      expect(button(page, name)).toBeInViewport({ ratio: 1 });
    await inside("Edit attachments");
    await inside("Send question");
    await inside("Remove " + third);
    await click(page, "Edit attachments");
    await expect(picker.getByText("3 of 3 attached.")).toBeVisible();
    await click(page, "Done");
    await question(page).fill("Did the plan change?");
    await click(page, "Send question");
    await inside("Stop reply");
    await inside("Stop and upload");
    await click(page, "Stop reply");
    await expect(question(page)).toHaveValue("Did the plan change?");
    await expect(stop(page)).toBeEnabled();
  });
  test("stop reply is separate from stopping a recording in a short window", async ({
    page,
  }) => {
    await open(page, { actions: { ...approved, holdAsk: true } });
    await click(page, "Record");
    await stop(page).waitFor();
    await nav(page).getByText(rehearsal, { exact: true }).click();
    await click(page, askButton);
    await question(page).fill("Still listening?");
    await click(page, "Send question");
    await page.setViewportSize({ width: 390, height: 465 });
    await expect(button(page, "Stop reply")).toBeInViewport({ ratio: 1 });
    await expect(stop(page)).toBeInViewport({ ratio: 1 });
    await click(page, "Stop reply");
    await expect(question(page)).toHaveValue("Still listening?");
    await expect(stop(page)).toBeEnabled();
    await stop(page).click();
    await expect(button(page, "View notes")).toBeVisible({ timeout: 26000 });
  });
  test("a viewer never sees owner-only personal actions and restricted Ask fails closed", async ({
    page,
  }) => {
    await visit(page, weekly, { ...approved, denied: "ask" }, { viewer: true });
    await expect(button(page, shareButton)).toHaveCount(0);
    await expect(button(page, correctionButton)).toHaveCount(0);
    await click(page, "Ask Chronote");
    await expect(page.getByRole("alert")).toContainText("unavailable");
    await expect(question(page)).toHaveCount(0);
  });
  test("validates and reviews new people and servers before saving, then refreshes People", async ({
    page,
  }) => {
    await visit(page, weekly);
    await click(page, "People");
    await click(page, "Manage sharing");
    const id = page.getByLabel("Discord user ID");
    await id.fill("three");
    await click(page, "Add");
    await expect(page.getByRole("alert")).toContainText("5 to 25 digits");
    await id.fill("2345678");
    await click(page, "Add");
    await id.fill("2345678");
    await click(page, "Add");
    await expect(page.getByRole("alert")).toContainText("Already");
    await click(page, "Server");
    await page
      .getByLabel("Choose a Discord server")
      .selectOption({ label: "Example studio" });
    await click(page, "Add");
    await click(page, "Review changes");
    await expect(
      page.getByRole("region", { name: "Give access" }),
    ).toContainText("Example studio");
    expect(await count(page, "sharingWrites")).toBeNull();
    await click(page, "Save sharing");
    await expect(page.getByText("Sharing saved.")).toBeVisible();
    await click(page, "Back to meeting");
    await expect(
      page.getByText("Shared with 1 person and 1 server."),
    ).toBeVisible();
    await click(page, "Manage sharing");
    await click(page, "Remove person 2345678");
    await click(page, "Review changes");
    await expect(
      page.getByRole("region", { name: "Remove access" }),
    ).toContainText("2345678");
    await click(page, "Save sharing");
    await click(page, "Back to meeting");
    await expect(page.getByText("Shared with 1 server.")).toBeVisible();
  });
  test("only an acknowledged public link can be copied, then replaced and revoked", async ({
    page,
  }) => {
    await mockClipboard(page);
    await visit(page, rehearsal);
    await click(page, shareButton);
    await audience(page, "Anyone with the link");
    await expect(button(page, "Create public link")).toBeDisabled();
    await expect(button(page, "Copy share link")).toHaveCount(0);
    await page.getByRole("checkbox").check();
    await click(page, "Create public link");
    await click(page, "Copy share link");
    await expect(button(page, "Link copied")).toBeVisible();
    const old = await page.evaluate(() => navigator.clipboard.readText());
    expect(old).toContain("/share/meeting/100001/");
    await click(page, "Replace link");
    await expect(page.getByText(/current link will stop/)).toBeVisible();
    await click(page, "Create replacement link");
    await click(page, "Copy share link");
    await expect(button(page, "Link copied")).toBeVisible();
    const updated = await page.evaluate(() => navigator.clipboard.readText());
    expect(updated).not.toEqual(old);
    await audience(page, "No share link");
    await click(page, "Revoke link");
    await expect(button(page, "Copy share link")).toHaveCount(0);
    expect(await count(page, "sharingWrites")).toBe("3");
  });
  test("Back cannot close sharing until the reviewed change is confirmed", async ({
    page,
  }) => {
    await usingLink(page, { ...approved, holdWrite: true });
    await expect(button(page, "Back to meeting")).toBeDisabled();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(heading(page, "Share meeting")).toBeVisible();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("studio-write-response")),
    );
    await expect(button(page, "Copy share link")).toBeVisible();
    await click(page, "Back to meeting");
    await expect(heading(page, rehearsal)).toBeVisible();
    expect(await count(page, "sharingWrites")).toBe("1");
  });
  test("server-only policies disable public sharing and a lost save requires a fresh read", async ({
    page,
  }) => {
    await usingLink(page, {
      ...approved,
      policy: "server",
      drop: ["visibility"],
    });
    await expect(page.getByRole("alert")).toContainText("confirm");
    await click(page, "Reload sharing");
    await expect(
      page.getByRole("radio", { name: "Anyone with the link" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("radio", { name: "Server members" }),
    ).toBeChecked();
    await expect(button(page, "Copy share link")).toBeVisible();
    expect(await count(page, "sharingWrites")).toBe("1");
  });
  test("an offline save cannot be replayed against changed sharing", async ({
    page,
  }) => {
    await visit(page, rehearsal, { ...approved, conflict: true });
    await click(page, shareButton);
    await audience(page, "Server members");
    await emit(page, "offline", true);
    await click(page, "Create server link");
    await emit(page, "offline", false);
    await click(page, "Reload sharing");
    await audience(page, "Server members");
    await click(page, "Create server link");
    await expect(page.getByRole("alert")).toContainText("changed elsewhere");
    await expect(button(page, "Create server link")).toHaveCount(0);
    expect(await count(page, "sharingWrites")).toBeNull();
  });
  test("review, revise, apply once and reopen the current notes", async ({
    page,
  }) => {
    await propose(page);
    await expect(page.locator("ins").last()).toContainText("new start time");
    await click(page, "Proposed notes");
    await expect(
      page.getByRole("region", { name: "Proposed notes" }),
    ).toContainText("new start time");
    await click(page, "Revise request");
    await expect(instructions(page)).toHaveValue("Use the new start time.");
    expect(await count(page, "applied")).toBeNull();
    await instructions(page).fill("Use Monday instead.");
    await click(page, "Generate proposal");
    await click(page, "Apply correction");
    await expect(page.getByText("Notes saved.", { exact: true })).toBeVisible();
    await expect(page.locator(".notes-pane")).toContainText(
      "Use Monday instead.",
    );
    expect(await count(page, "applied")).toBe("1");
  });
  test("a short review keeps both actions reachable while reading and comparing long notes", async ({
    page,
  }) => {
    await visit(page, rehearsal);
    await click(page, correctionButton);
    const correction = "Check the new rehearsal schedule. ".repeat(28).trim();
    await instructions(page).fill(correction);
    await click(page, "Generate proposal");
    await page.setViewportSize({ width: 1024, height: 680 });
    await click(page, "Proposed notes");
    const review = page.getByRole("region", {
      name: "Review proposed changes",
    });
    const current = page.getByRole("complementary", { name: "Current notes" });
    const actions = [
      button(page, "Revise request"),
      button(page, "Apply correction"),
      page.getByText(/May update Discord posts/),
    ];
    const visible = async () => {
      for (const item of actions)
        await expect(item).toBeInViewport({ ratio: 1 });
    };
    await visible();
    await expect(current).toBeVisible();
    await review.press("Shift+Tab");
    await expect(current).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(review).toBeFocused();
    await page.setViewportSize({ width: 720, height: 560 });
    await expect(current).toBeHidden();
    const source = button(page, "Current notes");
    await expect(button(page, "Apply correction")).toHaveAccessibleDescription(
      /May update Discord posts/,
    );
    await source.focus();
    await source.press("Enter");
    await expect(
      page.getByRole("region", { name: "Current notes" }),
    ).toContainText("Run of show");
    await visible();
    await source.press("Enter");
    await expect(source).toHaveAttribute("aria-expanded", "false");
    await review.press("End");
    await expect(
      page
        .getByRole("region", { name: "Proposed notes" })
        .getByText(correction),
    ).toBeInViewport();
    await visible();
    await click(page, "Revise request");
    await expect(instructions(page)).toHaveValue(correction);
    await expect(instructions(page)).toBeFocused();
    expect(await count(page, "applied")).toBeNull();
  });
  test("Back waits for the approved write and rechecking Discord only refreshes this revision", async ({
    page,
  }) => {
    await propose(
      page,
      {
        ...approved,
        holdWrite: true,
        delivery: [
          { desiredRevision: 0, status: "synced" },
          { desiredRevision: 1, status: "pending" },
          { desiredRevision: 1, status: "blocked" },
          { desiredRevision: 1, status: "synced" },
        ],
      },
      rehearsal,
    );
    await click(page, "Apply correction");
    await expect(button(page, "Back to meeting")).toBeDisabled();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(heading(page, "Review correction")).toBeVisible();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("studio-write-response")),
    );
    const status = page.locator(".saved-notice");
    await expect(status).toContainText("older version");
    await click(page, "Reload notes");
    await expect(status).toContainText("Discord update is pending");
    await click(page, "Check again");
    await expect(status).toContainText("Discord update is blocked");
    await click(page, "Check again");
    await expect(status).toContainText("Discord updated.");
    await expect(button(page, "Check again")).toHaveCount(0);
    await click(page, "Dismiss confirmation");
    await expect(status).toHaveCount(0);
    expect(await count(page, "applied")).toBe("1");
  });
  test("a no-change suggestion offers revision without applying", async ({
    page,
  }) => {
    await propose(page, { ...approved, noChange: true });
    await expect(page.getByText(/No changes proposed/)).toBeVisible();
    await expect(button(page, "Apply correction")).toHaveCount(0);
    expect(await count(page, "applied")).toBeNull();
  });
  test("a proposal cannot be accepted after its deadline", async ({ page }) => {
    await propose(page, { ...approved, expiry: 0 });
    await expect(button(page, "Apply correction")).toBeDisabled();
    await expect(page.getByText(/proposal expired/)).toBeVisible();
  });
  test("an intervening edit requires reloading current notes", async ({
    page,
  }) => {
    await propose(page, { ...approved, conflict: true });
    await click(page, "Apply correction");
    await expect(page.getByRole("alert")).toContainText("changed");
    await click(page, "Reload notes");
    await expect(page.locator(".notes-pane")).not.toContainText(
      "Use the new start time.",
    );
    expect(await count(page, "applied")).toBeNull();
  });
  test("a dropped correction receipt reloads the saved result without a duplicate write", async ({
    page,
  }) => {
    await propose(page, { ...approved, drop: ["apply"] });
    await click(page, "Apply correction");
    await expect(page.getByRole("alert")).toContainText("confirm");
    await expect(button(page, "Apply correction")).toHaveCount(0);
    await click(page, "Reload notes");
    await expect(page.locator(".notes-pane")).toContainText(
      "Use the new start time.",
    );
    expect(await count(page, "applied")).toBe("1");
  });
});
