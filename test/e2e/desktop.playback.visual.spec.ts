import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { unifiedDetail } from "../../src/frontend/storybook/unifiedMeetingsFixtures";
import { studioData } from "../desktop/studioData";
import {
  button,
  configureStudio,
  emit,
  heading,
  nav,
  open,
  stop,
  time,
} from "../desktop/studioPage";

test.describe("Desktop playback @visual", () => {
  configureStudio({ width: 1080, height: 760 }, "UTC");
  test("canceling a pending playback request leaves audio closed and allows another try", async ({
    page,
  }) => {
    await open(page, { holdFirstApproval: true });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await button(page, "Listen").click();
    await button(page, "Allow playback").click();
    await expect(page.getByRole("dialog")).toContainText(
      "Waiting for your browser",
    );
    const fallback = page.getByRole("link", { name: "Listen in browser" });
    await expect(fallback).toHaveCount(0);
    await button(page, "Cancel request").click();
    await expect(fallback).toBeVisible();
    await expect(button(page, "Allow playback")).toBeEnabled();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(
      await page.evaluate(() => localStorage.getItem("playerOpen")),
    ).toBeNull();
    await button(page, "Allow playback").click();
    await expect(button(page, "Play recording")).toBeVisible();
  });

  test("playback approval errors remain visible inside the consent window", async ({
    page,
  }) => {
    await open(page, { cancelPlayback: true });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await button(page, "Listen").click();
    await button(page, "Allow playback").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
      "Audio approval canceled.",
    );
    await expect(button(page, "Allow playback")).toBeEnabled();
    await expect(page.locator(".player iframe")).toHaveCount(0);
  });

  test("play a transcript line after consent, preserve playback across tabs and release audio on navigation", async ({
    page,
  }) => {
    await open(page, { playbackOffset: 5 });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await button(page, "Side by side").click();
    await button(page, "Play Robin at 00:20").click();
    const dialog = page.getByRole("dialog", { name: "Listen in Desktop" });
    await expect(
      dialog.getByRole("link", { name: "Listen in browser" }),
    ).toHaveAttribute("href", /meetings/);
    await expect(page.locator("iframe[title='Recording audio']")).toHaveCount(
      0,
    );
    await button(page, "Allow playback").click();
    const audio = page
      .frameLocator("iframe[title='Recording audio']")
      .locator("audio");
    await expect(audio).toHaveAttribute("src", /^blob:/);
    const seek = page.getByRole("slider", { name: "Recording position" });
    await expect(seek).toBeEnabled();
    await expect(seek).toHaveAttribute("aria-valuetext", "00:15");
    await expect(button(page, "Play recording")).toBeVisible();
    await expect(page.locator(".speech[data-playing=true]")).toContainText(
      "Robin",
    );
    await button(page, "Play recording").click();
    await expect(button(page, "Pause playback")).toBeVisible();
    await page.getByLabel("Playback speed").selectOption("1.5");
    await expect
      .poll(() => audio.evaluate((a: HTMLAudioElement) => a.playbackRate))
      .toBe(1.5);
    await button(page, "Mute playback").click();
    await expect
      .poll(() => audio.evaluate((a: HTMLAudioElement) => a.muted))
      .toBe(true);
    await button(page, "People").click();
    await button(page, "Pause playback").click();
    await button(page, "Transcript").click();
    await button(page, "Play Jules at 00:45").click();
    await expect(button(page, "Pause playback")).toBeVisible();
    await button(page, "Pause playback").click();
    await expect(page.locator(".speech[data-playing=true]")).toContainText(
      "Jules",
    );
    await expect
      .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
      .toBeGreaterThanOrEqual(40);
    await expect
      .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
      .toBeLessThan(45);
    await button(page, "Back 10 seconds").click();
    await expect(page.locator(".speech[data-playing=true]")).toContainText(
      "Robin",
    );
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("playerOpen")))
      .toBe("player-1");
    await nav(page)
      .getByRole("button", { name: /Showcase rehearsal/ })
      .click();
    await expect(page.locator("iframe[title='Recording audio']")).toHaveCount(
      0,
    );
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("playerClose")))
      .toBe("player-1");
  });
  test("chapters follow the first spoken word and share play and pause with transcript rows", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time));
    const meeting = data.meetings.find(
      (entry) => entry.title === "Weekly planning",
    );
    if (!meeting) throw Error("Missing planning meeting");
    meeting.turns[0].speechRanges = [
      { start: 12.1, end: 13 },
      { start: 21.2, end: 22 },
    ];
    meeting.turns[1].speechRanges = [{ start: 21.2, end: 42 }];
    meeting.turns.splice(1, 0, {
      id: "earlier-message",
      type: "chat",
      time: "00:18",
      speaker: "Alex",
      text: "Here is the schedule.",
      offsetSeconds: 18,
    });
    meeting.chapters = [
      { title: "Opening", seconds: 7.1 },
      { title: "Review checklist", seconds: 16.2 },
      { title: "Follow-up", seconds: 40 },
    ];
    await open(page, { data, playbackOffset: 5, allowAudio: true });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await button(page, "Side by side").click();
    const chooser = page.getByLabel("Jump to chapter");
    await chooser.selectOption("16.2");
    const line = page.locator('[data-turn="line-1"]');
    await expect(line).toBeFocused();
    await expect(heading(page, "Review checklist")).toBeVisible();
    const play = button(page, "Play chapter, Review checklist");
    const pause = button(page, "Pause chapter, Review checklist");
    await play.click();
    await expect(pause).toBeVisible();
    const seek = page.getByRole("slider", { name: "Recording position" });
    const position = Number(await seek.inputValue());
    expect(position).toBeGreaterThanOrEqual(16);
    expect(position).toBeLessThan(21);
    await expect(line).toHaveAttribute("data-playing", "true");
    await button(page, "Pause Robin at 00:20").click();
    await expect(button(page, "Play recording")).toBeVisible();
    await expect(play).toBeVisible();
    await button(page, "Play recording").click();
    await pause.click();
    await expect(button(page, "Play recording")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(button(page, "Close player")).toBeInViewport();
    await expect(button(page, "Transcript")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(chooser).toBeVisible();
    await chooser.selectOption("40");
    await expect(page.locator('[data-turn="line-2"]')).toBeFocused();
    await expect(button(page, "Play chapter, Follow-up")).toBeInViewport({
      ratio: 1,
    });
    await button(page, "Play chapter, Follow-up").click();
    await expect(button(page, "Pause chapter, Follow-up")).toBeVisible();
    await expect
      .poll(async () => Number(await seek.inputValue()))
      .toBeGreaterThanOrEqual(40);
    await button(page, "Close player").click();
    await expect(button(page, "Play chapter, Follow-up")).toBeVisible();
  });

  test("a failed recording request can recover and the player fits the compact window", async ({
    page,
  }) => {
    await open(page, { allowAudio: true });
    await nav(page)
      .getByRole("button", { name: /Showcase rehearsal/ })
      .click();
    await button(page, "Transcript").click();
    await expect(button(page, "Play Alex at 02:08")).toBeVisible();
    await emit(page, "offline", true);
    await button(page, "Listen").click();
    await expect(page.getByText("Couldn’t load the recording.")).toBeVisible();
    await emit(page, "offline", false);
    await button(page, "Try again").click();
    await expect(button(page, "Pause playback")).toBeVisible();
    await button(page, "Pause playback").click();
    await page.setViewportSize({ width: 390, height: 420 });
    await expect(button(page, "Close player")).toBeInViewport();
    const controls = page.getByRole("region", { name: "Recording player" });
    await expect
      .poll(() =>
        controls.evaluate((node) => node.scrollWidth <= node.clientWidth),
      )
      .toBe(true);
    await page
      .getByRole("slider", { name: "Recording position" })
      .press("ArrowRight");
    await button(page, "Close player").click();
    await expect(controls).toHaveCount(0);
  });
  test("revoked recording access has a browser fallback and never interferes with capture", async ({
    page,
  }) => {
    await open(page, { allowAudio: true, denyAudio: true });
    const meeting = nav(page).getByRole("button", { name: /Weekly planning/ });
    await meeting.click();
    await button(page, "Listen").click();
    await expect(
      page.getByText("Recording access is unavailable."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Listen in browser" }),
    ).toBeVisible();
    await expect(
      page.frameLocator("iframe[title='Recording audio']").locator("audio"),
    ).not.toHaveAttribute("src", /.+/);
    await button(page, "Close player").click();
    await nav(page).getByRole("button", { name: "Recorder" }).click();
    await button(page, "Record").click();
    await expect(stop(page)).toBeEnabled();
    await meeting.click();
    await button(page, "Transcript").click();
    await expect(
      page.getByText("Let’s run the trial on Friday."),
    ).toBeVisible();
    await expect(button(page, "Listen")).toHaveCount(0);
    await expect(page.locator(".play-here")).toHaveCount(0);
    await expect(stop(page)).toBeEnabled();
  });
  test("six-second clips show seconds and a disabled transcript does not disable authorized playback", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time));
    const example = data.meetings.find(
      (item) => item.title === "Weekly planning",
    );
    if (!example) throw Error("missing fixture");
    example.duration = 6;
    example.transcriptEnabled = false;
    await open(page, { allowAudio: true, data });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await expect(page.locator(".metadata").getByText("6 sec")).toBeVisible();
    await button(page, "Transcript").click();
    await expect(heading(page, "Transcript access is off")).toBeVisible();
    await button(page, "Listen").click();
    await expect(button(page, "Pause playback")).toBeVisible();
    await expect(page.locator(".play-time.total")).toHaveText("00:06");
  });
  test("the portal chapter fixture opens the same words and recording position after desktop consent", async ({
    page,
  }) => {
    const data = studioData(Date.parse(time));
    const saved = data.meetings.find((m) => m.title === "Weekly planning");
    const { meeting } = unifiedDetail(undefined, "chapters");
    if (!saved || !meeting.chapters)
      throw Error("Missing portal chapter fixture");
    saved.turns = meeting.events;
    saved.chapters = meeting.chapters;
    await open(page, {
      data,
      playbackOffset: meeting.audioStartOffsetSeconds,
      playbackSample: Array.from(readFileSync("public/mock-audio.wav")),
    });
    await nav(page)
      .getByRole("button", { name: /Weekly planning/ })
      .click();
    await button(page, "Transcript").click();
    const jump = page.getByLabel("Jump to chapter");
    await jump.selectOption("0.5");
    const target = page.locator('[data-turn="handoff-line"]');
    await expect(target).toBeFocused();
    await expect(
      page.getByRole("region", { name: "Recording player" }),
    ).toHaveCount(0);
    await button(page, "Play chapter, Review handoff").click();
    await button(page, "Allow playback").click();
    const audio = page
      .frameLocator('iframe[title="Recording audio"]')
      .locator("audio");
    await expect(audio).toHaveJSProperty("currentTime", 0.5);
    await expect(audio).toHaveJSProperty("paused", true);
    await expect(target).toHaveAttribute("data-playing", "true");
    await audio.evaluate((element: HTMLAudioElement) => {
      element.playbackRate = 0.25;
    });
    await button(page, "Play recording").click();
    await expect(button(page, "Pause chapter, Review handoff")).toBeVisible();
    await target.getByRole("button", { name: /^Pause Alex/ }).click();
    await expect(audio).toHaveJSProperty("paused", true);
    await button(page, "Filter transcript").click();
    await button(page, "Chat").click();
    await button(page, "Show 12 lines").click();
    await expect(jump).toHaveCount(0);
    await expect(heading(page, "Review handoff")).toHaveCount(0);
    await expect(
      page.getByRole("slider", { name: "Recording position" }),
    ).toBeEnabled();
    await button(page, "Clear filters").click();
    await expect(heading(page, "Review handoff")).toBeVisible();
  });
});
