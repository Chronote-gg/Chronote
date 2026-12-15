import { expect, test } from "./fixtures";
import { assertPageCanScroll } from "./scrollAssertions";
import { mockUnifiedMeetings } from "./unifiedMeetingsMocks";

for (const width of [390, 1280]) {
  test(`chapters jump to the transcript and share playback at ${width}px`, async ({
    page,
    libraryPage,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    await mockUnifiedMeetings(page, { scenario: "chapters" });
    await page.goto("/portal/meetings");
    await libraryPage.openFirstMeeting();
    if (width === 1280) await libraryPage.drawerFullscreenToggle().click();

    const drawer = libraryPage.drawer();
    const heading = drawer.getByRole("heading", { name: "Review handoff" });
    const jump = heading.getByRole("button");
    const scroll =
      width === 1280
        ? libraryPage.drawerTimelineViewport()
        : libraryPage.drawerContent();
    const player = drawer.locator("audio");
    await expect(player).toHaveJSProperty("paused", true);
    const longMessage = drawer.locator('[data-event-id="chapter-chat-0"]');
    await expect(longMessage).toContainText("https://example.com/plan/");
    for (const container of [longMessage, libraryPage.drawerContent()]) {
      expect(
        await container.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
    }
    await expect(libraryPage.drawerContent()).toHaveCSS("overflow-x", "hidden");
    const audioJump = drawer
      .getByRole("button", { name: /^Review handoff/ })
      .first();
    await expect(audioJump).toContainText("0:00");
    await expect(audioJump).toHaveAccessibleDescription(
      "Jump to chapter in transcript",
    );
    await expect(heading.locator("..")).toContainText("Audio 0:00");
    await audioJump.scrollIntoViewIfNeeded();
    const before = await scroll.evaluate((node) => node.scrollTop);
    await audioJump.click();
    await expect(jump).toBeFocused();
    await expect(jump).toBeInViewport();
    await expect
      .poll(() => scroll.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(before);
    await expect(player).toHaveJSProperty("currentTime", 0);

    const line = drawer.locator('[data-event-id="handoff-line"]');
    await expect(
      heading.locator("xpath=../following-sibling::*[1]"),
    ).toHaveAttribute("data-event-id", "handoff-line");
    await player.evaluate((element: HTMLAudioElement) => {
      element.playbackRate = 0.25;
    });
    await drawer
      .getByRole("button", { name: "Play chapter, Review handoff" })
      .last()
      .click();
    const chapterPauses = drawer.getByRole("button", {
      name: "Pause chapter, Review handoff",
    });
    await expect(chapterPauses).toHaveCount(2);
    await expect(line.getByRole("button", { name: /^Pause,/ })).toBeVisible();
    await chapterPauses.last().click();
    await expect(player).toHaveJSProperty("paused", true);
    await expect(chapterPauses).toHaveCount(0);

    await player.evaluate((element: HTMLAudioElement) => element.play());
    await expect(chapterPauses).toHaveCount(2);
    await line.getByRole("button", { name: /^Pause,/ }).click();
    await expect(player).toHaveJSProperty("paused", true);
    await expect(chapterPauses).toHaveCount(0);

    await drawer.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("checkbox", { name: "Chat", exact: true }).check();
    await expect(line).toHaveCount(0);
    await expect(heading).toHaveCount(0);
    await expect(
      drawer.getByRole("heading", { name: "Project brief" }),
    ).toHaveCount(0);
    await expect(audioJump).toHaveAccessibleDescription(
      "Seek to chapter in audio",
    );
    const showAll = page.getByRole("button", { name: "Show all", exact: true });
    await showAll.click();
    await expect(showAll).toBeVisible();
    await expect(heading).toBeVisible();
    await expect(audioJump).toHaveAccessibleDescription(
      "Jump to chapter in transcript",
    );
  });
}

test("switching from fullscreen to mobile clears playback for the replaced player", async ({
  page,
  libraryPage,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockUnifiedMeetings(page, { scenario: "chapters" });
  await page.goto("/portal/meetings");
  await libraryPage.openFirstMeeting();
  const drawer = libraryPage.drawer();
  const audio = drawer.locator("audio");
  const seek = drawer.getByRole("button", { name: /^Review handoff/ });
  await expect(seek).toHaveAccessibleDescription("Seek to chapter in audio");
  await seek.click();
  await expect(audio).toHaveJSProperty("currentTime", 0.5);
  await expect(audio).toHaveJSProperty("paused", true);
  await audio.evaluate((element: HTMLAudioElement) => {
    element.playbackRate = 0.25;
  });
  await drawer
    .getByRole("button", { name: "Play chapter, Project brief" })
    .click();
  await drawer
    .getByRole("button", { name: "Pause chapter, Project brief" })
    .click();
  await expect(audio).toHaveJSProperty("paused", true);
  await libraryPage.drawerFullscreenToggle().click();
  await audio.evaluate((element: HTMLAudioElement) => {
    element.playbackRate = 0.25;
  });
  await drawer
    .getByRole("button", { name: "Play chapter, Project brief" })
    .first()
    .click();
  const pauses = drawer.getByRole("button", { name: /^Pause chapter,/ });
  await expect(pauses).toHaveCount(2);

  await page.setViewportSize({ width: 390, height: 720 });
  await expect(
    drawer.getByRole("region", { name: "Meeting audio" }),
  ).toBeVisible();
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(pauses).toHaveCount(0);
  await expect(
    drawer.locator('[data-event-id][aria-current="true"]'),
  ).toHaveCount(0);
});

test("mobile keeps results visible and secondary filters available on demand", async ({
  page,
  libraryPage,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const animatedIcon =
    "https://cdn.discordapp.com/icons/engineering/a_sandbox_qa.gif?size=128";
  await page.route(animatedIcon, (route) =>
    route.fulfill({
      contentType: "image/gif",
      body: Buffer.from(
        "R0lGODlhCAAIAIEAAGtn7wAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAEgAAACwAAAAACAAIAAAIDwABCBxIsKDBgwgTKkwYEAAh+QQBEgABACwAAAAACAAIAIHpbcsAAAAAAAAAAAAIDwABCBxIsKDBgwgTKkwYEAA7",
        "base64",
      ),
    }),
  );
  await mockUnifiedMeetings(page, { manySources: true, animatedSource: true });
  await page.goto("/portal/meetings");
  await expect(libraryPage.firstMeeting()).toBeInViewport();
  const source = page.getByRole("combobox", { name: "Meeting source" });
  await expect(source).toHaveValue("All meetings");
  await expect(
    page
      .getByTestId("meeting-browse-scroll")
      .getByRole("link", { name: "Docs" }),
  ).not.toBeInViewport();
  await source.click();
  const engineering = page.getByRole("option", {
    name: "Engineering HQ",
    exact: true,
  });
  const optionIcon = engineering.locator("img");
  await expect(optionIcon).toHaveAttribute("src", animatedIcon);
  await expect
    .poll(() =>
      optionIcon.evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBe(8);
  await page.screenshot({
    path: testInfo.outputPath("mobile-source-options.png"),
  });
  await engineering.click();
  await expect(source).toHaveValue("Engineering HQ");
  const selectedIcon = source.locator("..").locator("img");
  await expect(selectedIcon).toHaveAttribute("src", animatedIcon);
  await expect
    .poll(() =>
      selectedIcon.evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBe(8);
  await expect(libraryPage.meetingRows()).toHaveCount(1);
  await expect(page.getByTestId("library-range")).toBeHidden();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByTestId("library-range")).toBeVisible();
  await page.getByTestId("library-range").click();
  await page.getByRole("option", { name: "Last 90 days", exact: true }).click();
  await expect(page).toHaveURL(/range=%2290%22/);
  await page.getByRole("button", { name: "Filters (1)", exact: true }).click();
  await expect(page.getByTestId("library-range")).toBeHidden();
});

test("default browsing, source isolation, attendance and paging survive browser history", async ({
  page,
  libraryPage,
}) => {
  await mockUnifiedMeetings(page, { member: true });
  await page.goto("/portal/meetings");
  await expect(libraryPage.meetingRows()).toHaveCount(3);
  await expect(page.getByLabel("Only meetings I attended")).not.toBeChecked();
  await expect(page.getByTestId("library-range")).toHaveValue("All time");
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(libraryPage.meetingRows()).toHaveCount(5);
  await expect(
    page
      .getByText("Previous server", { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  const sources = page
    .getByRole("region", { name: "Meeting sources" })
    .filter({ visible: true });
  await sources.getByRole("button", { name: "Personal recordings" }).click();
  await expect(libraryPage.meetingRows()).toHaveCount(2);
  await expect(libraryPage.meetingRowByText("Shared interview")).toBeVisible();
  await expect(
    libraryPage.meetingRowByText("Engineering planning"),
  ).toHaveCount(0);
  await page.getByLabel("Only meetings I attended").check();
  await expect(libraryPage.meetingRows()).toHaveCount(1);
  await expect(libraryPage.meetingRowByText("Shared interview")).toBeVisible();
  await page.goBack();
  await expect(libraryPage.meetingRows()).toHaveCount(2);
  await page.goForward();
  await expect(libraryPage.meetingRows()).toHaveCount(1);
  await sources.getByRole("button", { name: "Engineering HQ" }).click();
  await page.getByLabel("Only meetings I attended").check();
  await expect(
    page.getByText("No meetings match these filters."),
  ).toBeVisible();
  await expect(page.getByTestId("first-meeting-empty-state")).toHaveCount(0);
  await page.getByLabel("Only meetings I attended").uncheck();
  await expect(libraryPage.meetingRows()).toHaveCount(1);
  await expect(
    libraryPage.meetingRowByText("Engineering planning"),
  ).toBeVisible();
  await expect(page.getByTestId("nav-settings")).toHaveAttribute(
    "data-disabled",
    "true",
  );
});

test("legacy and direct detail links preserve selection and close to the list", async ({
  page,
  libraryPage,
}) => {
  await mockUnifiedMeetings(page);
  await page.goto("/portal/server/engineering/library");
  await expect(page).toHaveURL(/\/portal\/meetings\?/);
  await expect(page.getByTestId("library-range")).toHaveValue("All time");
  await expect(libraryPage.meetingRows()).toHaveCount(1);
  await page.goto("/portal/meetings/engineering/record-0");
  await expect(libraryPage.drawer()).toBeVisible();
  await expect(libraryPage.drawer()).toContainText("Decision 1");
  await libraryPage.closeDrawer();
  await expect(libraryPage.drawer()).toBeHidden();
  await page.goBack();
  await expect(libraryPage.drawer()).toBeVisible();
  await page.goForward();
  await expect(libraryPage.drawer()).toBeHidden();
});

test("sign in returns to the requested meeting filters", async ({ page }) => {
  await mockUnifiedMeetings(page, { signedOut: true });
  let redirect: URL | undefined;
  let navigations = 0;
  await page.route("**/auth/discord?**", async (route) => {
    navigations++;
    const target = new URL(route.request().url()).searchParams.get("redirect");
    if (!target) throw new Error("Missing return destination");
    redirect = new URL(target);
    await mockUnifiedMeetings(page);
    await route.fulfill({
      status: 302,
      headers: { location: target },
      body: "",
    });
  });
  await page.goto("/portal/meetings?scope=personal&attended=true");
  await expect(page.getByLabel("Only meetings I attended")).toBeChecked();
  await expect(page.getByTestId("library-meeting-row")).toHaveCount(1);
  expect(navigations).toBe(1);
  expect(redirect?.searchParams.get("scope")).toBe("personal");
  expect(redirect?.searchParams.get("attended")).toBe("true");
});

for (const member of [true, false])
  test(`empty server setup respects ${member ? "member" : "manager"} permission`, async ({
    page,
  }) => {
    await mockUnifiedMeetings(page, { scenario: "empty", member });
    await page.goto("/portal/meetings?scope=guild&serverId=engineering");
    await expect(page.getByTestId("first-meeting-empty-state")).toBeVisible();
    await expect(page.locator('a[href*="optional-setup"]')).toHaveCount(
      member ? 0 : 1,
    );
    await page
      .getByRole("region", { name: "Meeting sources" })
      .filter({ visible: true })
      .getByRole("button", { name: "Community Studio" })
      .click();
    await expect(page.locator('a[href*="optional-setup"]')).toHaveCount(0);
  });

test("denied source settles without loading or first-meeting guidance", async ({
  page,
}) => {
  await mockUnifiedMeetings(page, { scenario: "error", member: true });
  await page.goto("/portal/meetings?scope=guild&serverId=denied");
  await expect(
    page.getByText("This source is unavailable.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByTestId("first-meeting-empty-state")).toHaveCount(0);
  await expect(page.getByTestId("library-meeting-row")).toHaveCount(0);
  await expect(page.getByTestId("library-loading")).toHaveCount(0, {
    timeout: 15000,
  });
});

for (const width of [390, 1280]) {
  test(`short Meetings list keeps the footer at the bottom at ${width}px`, async ({
    page,
  }) => {
    const height = 1024;
    await page.setViewportSize({ width, height });
    await mockUnifiedMeetings(page, { scenario: "empty" });
    await page.goto("/portal/meetings");
    await expect(
      page.getByRole("button", { name: "Upload recording", exact: true }),
    ).toBeVisible();
    const link = page
      .getByTestId("meeting-browse-scroll")
      .getByRole("link", { name: "Docs" });
    await expect(link).toBeInViewport();
    await expect
      .poll(() => link.evaluate((node) => node.getBoundingClientRect().bottom))
      .toBeGreaterThan(height - 100);
  });
}

for (const width of [390, 767, 768, 1280])
  test(`ordinary portal scroll boundaries at ${width}px`, async ({
    page,
    libraryPage,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    await mockUnifiedMeetings(page, { scenario: "long", manySources: true });
    await page.goto("/portal/meetings");
    await expect(libraryPage.meetingRows()).toHaveCount(40);
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-visual-mode",
      "true",
    );
    const content = page.getByTestId("meeting-browse-scroll");
    const sources = page
      .getByRole("region", { name: "Meeting sources" })
      .filter({ visible: true });
    await assertPageCanScroll(page, content);
    if (width >= 768) await assertPageCanScroll(page, sources);
    else
      await expect(
        page.getByRole("combobox", { name: "Meeting source" }),
      ).toBeVisible();
    expect(await content.evaluate((node) => node.scrollTop)).toBe(0);
    const contentBox = await page
      .getByTestId("unified-meetings-page")
      .boundingBox();
    expect(contentBox).not.toBeNull();
    if (width >= 768) {
      const sourceBox = await sources.boundingBox();
      expect(sourceBox).not.toBeNull();
      expect(sourceBox!.x).toBeLessThan(contentBox!.x);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await libraryPage.openFirstMeeting();
    await expect(libraryPage.drawer()).toContainText("Decision 1");
    if (width < 768) {
      await expect(libraryPage.drawerSummaryViewport()).toHaveCount(0);
      await assertPageCanScroll(page, libraryPage.drawerContent());
      return;
    }
    await assertPageCanScroll(page, libraryPage.drawerSummaryViewport());
    await assertPageCanScroll(
      page,
      page.getByTestId("meeting-detail-compact-scroll"),
    );
    const outer = await libraryPage.drawerContent().evaluate((node) => ({
      height: node.clientHeight,
      content: node.scrollHeight,
    }));
    expect(outer.content).toBeLessThanOrEqual(outer.height + 1);
  });
