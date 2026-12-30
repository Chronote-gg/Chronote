import {
  useMeetingDetailMock,
  mockResetDetail,
  mockResetShare,
  mockInvalidateMeetingLists,
  buildMeeting,
  buildDetail,
  buildUseMeetingDetailResult,
  renderDrawer,
  drawerForSelection,
  mockShareStateQuery,
  mockSetPersonalShareGrants,
  mockApplyNotesCorrection,
  mockPreviewTeaching,
  mockNotionStatusQuery,
  mockNotionExportStatusQuery,
  mockNotionExportStatusUseQuery,
  mockPendingDelivery,
  mockDeleteMeeting,
  applyCorrection,
  resetDrawerFixtures,
} from "./MeetingDetailDrawer.fixture";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { notifications } from "@mantine/notifications";

describe("MeetingDetailDrawer summary copy", () => {
  const writeTextMock = jest.fn().mockResolvedValue(undefined);
  const matchMedia = window.matchMedia.bind(window);

  beforeEach(() => {
    resetDrawerFixtures(writeTextMock);
    jest.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...matchMedia(query),
      matches: query.includes("min-width"),
    }));
  });
  afterEach(() => jest.mocked(window.matchMedia).mockRestore());

  it("hides management on a link when the meeting read was denied", () => {
    useMeetingDetailMock.mockReturnValue({
      ...buildUseMeetingDetailResult(),
      detail: null,
      meeting: null,
      detailError: Object.assign(new Error("Meeting content is restricted."), {
        data: { code: "FORBIDDEN" },
      }),
    });
    renderDrawer();
    expect(screen.getByText("Meeting content is restricted.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage access" })).toBeNull();
    expect(screen.queryByTestId("meeting-download")).not.toBeInTheDocument();
  });

  it("clears the matching meeting and share queries on access save", () => {
    renderDrawer();
    fireEvent.click(screen.getByRole("button", { name: "Manage access" }));
    expect(mockResetDetail).toHaveBeenCalledWith({
      serverId: "g1",
      meetingId: "m1",
    });
    expect(mockResetShare).toHaveBeenCalledWith({
      serverId: "g1",
      meetingId: "m1",
    });
    expect(mockInvalidateMeetingLists).toHaveBeenCalled();
  });

  it("does not turn Manage Server into authority to change one meeting", () => {
    const result = buildUseMeetingDetailResult();
    useMeetingDetailMock.mockReturnValue({
      ...result,
      detail: { ...result.detail!, canManageMeetingAccess: false },
    });
    renderDrawer({ canManageSelectedGuild: true });
    expect(screen.queryByRole("button", { name: "Manage access" })).toBeNull();
  });

  it("does not offer access management without server management permission", () => {
    renderDrawer({ canManageSelectedGuild: false });
    expect(
      screen.queryByRole("button", { name: "Manage access" }),
    ).not.toBeInTheDocument();
  });

  it("does not offer access management for a personal meeting", () => {
    renderDrawer({ selectedGuildId: "personal:u" });
    expect(
      screen.queryByRole("button", { name: "Manage access" }),
    ).not.toBeInTheDocument();
  });

  it("shows unavailable status with a recheck in both drawer layouts while canonical history stays live", async () => {
    const retry = jest.fn();
    const detail = buildDetail({
      status: "in_progress",
      notes: "",
      summarySentence: null,
    });
    const meeting = buildMeeting({
      status: "in_progress",
      notes: "",
      summary: "Notes will appear after the meeting is processed.",
    });
    const result = {
      ...buildUseMeetingDetailResult({ detail, meeting }),
      liveStreamEnabled: true,
      displayStatus: "unavailable" as const,
      liveStream: {
        meeting: null,
        status: "unavailable" as const,
        events: [],
        attendees: [],
        retry,
      },
      timelineEmptyLabel:
        "Recording status cannot be confirmed. Recheck to resume live updates.",
    };
    useMeetingDetailMock.mockReturnValue(result);
    const view = renderDrawer();
    expect(screen.getByText("Status unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Live transcript")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Notes will appear after the meeting is processed."),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Recheck recording status" }),
    );
    expect(retry).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Open fullscreen" })[0],
    );
    expect(
      await screen.findByText(result.timelineEmptyLabel),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Recheck recording status" }),
    ).toBeInTheDocument();
    expect(detail.status).toBe("in_progress");
    expect(meeting.status).toBe("in_progress");
    useMeetingDetailMock.mockReturnValue({
      ...result,
      displayStatus: "in_progress",
      liveStream: { ...result.liveStream, status: "live" },
      timelineEmptyLabel: "Waiting for the first transcript line...",
    });
    view.rerender(drawerForSelection("m1"));
    expect(screen.getByText("Live transcript")).toBeInTheDocument();
    expect(screen.queryByText("Status unavailable")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Recheck recording status" }),
    ).not.toBeInTheDocument();
  });
  it("copies summary notes as Markdown", async () => {
    const notesMarkdown = "- Decision: Ship it\n- Action: Follow up";
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ notes: notesMarkdown }),
        meeting: buildMeeting({ notes: notesMarkdown }),
      }),
    );

    renderDrawer();
    fireEvent.click(screen.getByLabelText("Copy summary as Markdown"));

    await waitFor(() =>
      expect(writeTextMock).toHaveBeenCalledWith(notesMarkdown),
    );
    expect(notifications.show).toHaveBeenCalledWith({
      color: "green",
      message: "Summary copied to clipboard.",
    });
  });
  it("copied interrupted notes retain the coverage warning", async () => {
    const capture = {
      kind: "interrupted" as const,
      startedAt: "2026-01-01T00:00:00Z",
      detectedAt: "2026-01-01T01:00:00Z",
      endedAt: null,
    };
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ notes: "Generated saved decision.", capture }),
        meeting: buildMeeting({ notes: "Generated saved decision.", capture }),
      }),
    );
    renderDrawer();
    fireEvent.click(screen.getByLabelText("Copy summary as Markdown"));
    await waitFor(() =>
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining("These notes cover only the saved recording."),
      ),
    );
  });

  it("reinitializes the same meeting after the drawer closes", async () => {
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ meetingName: "Original name" }),
        meeting: buildMeeting({ meetingName: "Original name" }),
      }),
    );
    const view = renderDrawer({ canManageSelectedGuild: true });

    fireEvent.click(screen.getByLabelText("Rename meeting"));
    expect(await screen.findByTestId("meeting-rename-input")).toHaveValue(
      "Original name",
    );
    fireEvent.change(screen.getByTestId("meeting-rename-input"), {
      target: { value: "Stale local draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    useMeetingDetailMock.mockReturnValue({
      ...buildUseMeetingDetailResult(),
      detail: null,
      meeting: null,
    });
    view.rerender(drawerForSelection(null));

    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ meetingName: "Updated elsewhere" }),
        meeting: buildMeeting({ meetingName: "Updated elsewhere" }),
      }),
    );
    view.rerender(drawerForSelection("m1"));

    fireEvent.click(screen.getByLabelText("Rename meeting"));
    expect(await screen.findByTestId("meeting-rename-input")).toHaveValue(
      "Updated elsewhere",
    );
  });

  it("disables copy when no notes are available", () => {
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ notes: "   " }),
      }),
    );

    renderDrawer();
    const copyButton = screen.getByLabelText("Copy summary as Markdown");
    expect(copyButton).toBeDisabled();
  });

  it("passes the processing outcome to the summary panel", () => {
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({
          notes: "",
          processing: { transcription: "empty", notes: "skipped" },
        }),
        meeting: buildMeeting({
          notes: "",
          processing: { transcription: "empty", notes: "skipped" },
        }),
      }),
    );

    renderDrawer();
    expect(
      screen.getByText(
        "No usable speech was found, so no notes were generated.",
      ),
    ).toBeVisible();
  });

  it.each([
    { audioAccessEnabled: false, audioUrl: "/mock-audio.wav" },
    { audioAccessEnabled: true, audioUrl: null },
  ])("hides chapter controls without playable audio (%j)", (audio) => {
    jest.mocked(window.matchMedia).mockImplementation(matchMedia);
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        meeting: buildMeeting({
          ...audio,
          chapters: [{ title: "Agenda", seconds: 0 }],
        }),
      }),
    );
    renderDrawer();
    expect(
      screen.getByRole("region", { name: "Meeting transcript" }),
    ).toBeVisible();
    expect(screen.queryByText("Agenda")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Play chapter/ }),
    ).not.toBeInTheDocument();
  });

  function personalRecording(
    id: string,
    audioUrl: string,
    audioAccessEnabled = true,
  ) {
    const source = {
      id,
      meetingId: `meeting-${id}`,
      audioUrl,
      audioAccessEnabled,
    };
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ ...source, ownershipScope: "personal" }),
        meeting: buildMeeting({
          ...source,
          chapters: [{ title: "Agenda", seconds: 0 }],
        }),
      }),
    );
    return drawerForSelection(id, { selectedGuildId: "personal:u" });
  }

  it("keeps chapters open across signed URL refreshes until the meeting changes", () => {
    const chapters = () => screen.getByText("Chapters (1)").closest("details");
    const view = render(
      personalRecording("m1", "/recording.wav?signature=first"),
    );
    fireEvent.click(screen.getByText("Chapters (1)"));
    expect(chapters()).toHaveAttribute("open");

    view.rerender(personalRecording("m1", "/recording.wav?signature=next"));
    expect(chapters()).toHaveAttribute("open");
    expect(screen.getByLabelText("Meeting recording")).toHaveAttribute(
      "src",
      "/recording.wav?signature=next",
    );

    view.rerender(personalRecording("m2", "/other.wav?signature=first"));
    expect(chapters()).not.toHaveAttribute("open");
  });

  it.each([
    ["ended", 0],
    ["error", 45],
  ] as const)(
    "keeps a playing or paused recording on its current link until %s",
    (event, expectedPosition) => {
      const view = render(
        personalRecording("m1", "/recording.wav?signature=first"),
      );
      const player =
        screen.getByLabelText<HTMLAudioElement>("Meeting recording");
      player.currentTime = 45;
      fireEvent.play(player);
      fireEvent.playing(player);
      view.rerender(personalRecording("m1", "/recording.wav?signature=next"));
      expect(player).toHaveAttribute("src", "/recording.wav?signature=first");
      expect(
        screen.getByLabelText("Pause chapter, Agenda"),
      ).toBeInTheDocument();
      fireEvent.pause(player);
      view.rerender(personalRecording("m1", "/recording.wav?signature=latest"));
      expect(player).toHaveAttribute("src", "/recording.wav?signature=first");
      fireEvent[event](player);
      expect(player).toHaveAttribute("src", "/recording.wav?signature=latest");
      player.currentTime = 0;
      fireEvent.loadedMetadata(player);
      expect(player.currentTime).toBe(expectedPosition);
    },
  );

  it("drops a selected recording when the file changes or access is lost", () => {
    const view = render(
      personalRecording("m1", "/recording.wav?signature=first"),
    );
    const player = () => screen.getByLabelText("Meeting recording");
    fireEvent.seeking(player());
    view.rerender(personalRecording("m1", "/recording.wav?signature=next"));
    expect(player()).toHaveAttribute("src", "/recording.wav?signature=first");
    view.rerender(personalRecording("m1", "/replacement.wav?signature=next"));
    expect(player()).toHaveAttribute("src", "/replacement.wav?signature=next");
    fireEvent.play(player());
    view.rerender(
      personalRecording("m1", "/replacement.wav?signature=next", false),
    );
    expect(
      screen.queryByLabelText("Meeting recording"),
    ).not.toBeInTheDocument();
    view.rerender(personalRecording("m1", "/replacement.wav?signature=latest"));
    expect(player()).toHaveAttribute(
      "src",
      "/replacement.wav?signature=latest",
    );
  });

  it("uses the same recording duration for audio and transcript chapters", () => {
    jest.mocked(window.matchMedia).mockImplementation(matchMedia);
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        meeting: buildMeeting({
          audioUrl: "/mock-audio.wav",
          chapters: [
            { title: "Agenda", seconds: 0 },
            { title: "After recording", seconds: 20 },
          ],
        }),
      }),
    );
    renderDrawer();
    const audio = document.querySelector("audio")!;
    jest.spyOn(audio, "duration", "get").mockReturnValue(20);
    fireEvent.durationChange(audio);
    fireEvent.click(screen.getByText("Chapters (1)"));
    expect(
      screen.getAllByRole("button", { name: "Play chapter, Agenda" }),
    ).toHaveLength(2);
    expect(screen.queryByText("After recording")).not.toBeInTheDocument();
  });

  it.each(["verified", "legacy", "mixed", "mobile"])(
    "plays from the transcript with %s playback metadata",
    async (timing) => {
      const audioUrl = "/mock-audio.wav";
      useMeetingDetailMock.mockReturnValue({
        ...buildUseMeetingDetailResult({
          meeting: buildMeeting({ audioUrl, audioStartOffsetSeconds: 2 }),
        }),
        displayEvents: [
          {
            id: "first",
            type: "voice",
            time: "0:00",
            speaker: "Jamie",
            text: "First line",
            offsetSeconds: 0,
            speechRanges:
              timing !== "legacy" ? [{ start: 0, end: 3 }] : undefined,
          },
          {
            id: "second",
            type: "voice",
            time: "0:05",
            speaker: "Alex",
            text: "Second line",
            offsetSeconds: 5,
            speechRanges:
              timing === "verified" ? [{ start: 5, end: 6 }] : undefined,
          },
        ],
      });
      const play = jest
        .spyOn(HTMLMediaElement.prototype, "play")
        .mockResolvedValue();
      const pause = jest
        .spyOn(HTMLMediaElement.prototype, "pause")
        .mockImplementation(function (this: HTMLMediaElement) {
          fireEvent.pause(this);
        });
      try {
        const mobile = timing === "mobile";
        if (mobile) {
          jest.mocked(window.matchMedia).mockImplementation(matchMedia);
        }
        renderDrawer();
        if (!mobile) {
          fireEvent.click(
            screen.getAllByRole("button", { name: "Open fullscreen" })[0],
          );
        }
        const audio = document.querySelector("audio")!;
        audio.currentTime = 0.25;
        fireEvent.playing(audio);
        fireEvent.click(
          screen.getByRole("button", { name: "Pause, Jamie at 0:00" }),
        );
        expect(pause).toHaveBeenCalledTimes(1);
        expect(audio.currentTime).toBe(0.25);
        fireEvent.click(screen.getByText("First line"));
        expect(play).not.toHaveBeenCalled();

        fireEvent.click(
          screen.getByRole("button", { name: "Play from here, Jamie at 0:00" }),
        );
        expect(play).toHaveBeenCalledTimes(1);
        expect(audio.currentTime).toBe(0);
        fireEvent.playing(audio);
        const first = screen.getByText("First line").closest("[data-event-id]");
        const second = screen
          .getByText("Second line")
          .closest("[data-event-id]");
        expect(first).toHaveAttribute("aria-current", "true");

        jest.spyOn(audio, "paused", "get").mockReturnValue(false);
        audio.currentTime = 1.5;
        fireEvent.timeUpdate(audio);
        expect(first?.getAttribute("aria-current")).toBe(
          timing === "legacy" ? "true" : null,
        );
        expect(second).not.toHaveAttribute("aria-current");

        fireEvent.click(
          screen.getByRole("button", { name: "Play from here, Alex at 0:05" }),
        );
        expect(play).toHaveBeenCalledTimes(2);
        expect(audio.currentTime).toBe(3);
        fireEvent.timeUpdate(audio);
        expect(first).not.toHaveAttribute("aria-current");
        expect(second).toHaveAttribute("aria-current", "true");
        fireEvent.pause(audio);
        expect(second).not.toHaveAttribute("aria-current");
      } finally {
        play.mockRestore();
        pause.mockRestore();
      }
    },
  );

  it("shows server access notices instead of transcript and audio", () => {
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({
          transcript: "Hidden transcript",
          transcriptAccessEnabled: false,
          audioUrl: "https://example.com/recording.mp3",
          audioAccessEnabled: false,
        }),
        meeting: buildMeeting({
          transcriptAccessEnabled: false,
          audioAccessEnabled: false,
          audioUrl: "https://example.com/recording.mp3",
        }),
      }),
    );

    renderDrawer();

    expect(
      screen.getByText("Transcript access is disabled for this server."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Audio recording access is disabled for this server."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Hidden transcript")).not.toBeInTheDocument();
    expect(document.querySelector("audio")).toBeNull();
  });

  it("disables share button when sharing permission is denied", () => {
    mockShareStateQuery.error = { data: { code: "FORBIDDEN" } };

    renderDrawer();

    expect(screen.getByTestId("meeting-share")).toBeDisabled();
  });

  it("updates explicit personal meeting share grants", async () => {
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({
          ownershipScope: "personal",
          ownerUserId: "user-1",
          personalShareManageable: true,
        }),
      }),
    );

    renderDrawer();
    fireEvent.click(screen.getByTestId("meeting-share"));
    fireEvent.change(await screen.findByTestId("personal-share-user-ids"), {
      target: { value: "222222222222222222" },
    });
    fireEvent.change(screen.getByTestId("personal-share-guild-ids"), {
      target: { value: "333333333333333333" },
    });
    fireEvent.click(screen.getByTestId("personal-share-save"));

    await waitFor(() =>
      expect(mockSetPersonalShareGrants).toHaveBeenCalledWith({
        serverId: "g1",
        meetingId: "m1",
        userIds: ["222222222222222222"],
        guildIds: ["333333333333333333"],
      }),
    );
  });

  it("shows archive actions for personal meeting owners", () => {
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({
          ownershipScope: "personal",
          ownerUserId: "user-1",
          personalShareManageable: true,
        }),
      }),
    );

    renderDrawer({
      canManageSelectedGuild: false,
      selectedGuildId: "personal:user-1",
    });

    expect(screen.getByTestId("meeting-archive")).toBeEnabled();
  });

  it("deletes a meeting only after DELETE is typed, then closes and refreshes", async () => {
    const showSpy = jest.spyOn(notifications, "show");
    renderDrawer();

    fireEvent.click(screen.getByTestId("meeting-more-actions"));
    fireEvent.click(await screen.findByTestId("meeting-delete"));
    const confirm = await screen.findByTestId("meeting-delete-confirm");
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId("meeting-delete-confirm-input"), {
      target: { value: "DELETE" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(mockDeleteMeeting).toHaveBeenCalledWith({
        serverId: "g1",
        meetingId: "m1",
      }),
    );
    await waitFor(() => expect(mockInvalidateMeetingLists).toHaveBeenCalled());
    expect(showSpy).toHaveBeenCalledWith(
      expect.objectContaining({ color: "green", message: "Meeting deleted." }),
    );
    showSpy.mockRestore();
  });

  it("keeps the meeting open and shows the error when delete is refused", async () => {
    const showSpy = jest.spyOn(notifications, "show");
    mockDeleteMeeting.mockRejectedValueOnce(
      new Error("This meeting is still being recorded or processed."),
    );
    renderDrawer();

    fireEvent.click(screen.getByTestId("meeting-more-actions"));
    fireEvent.click(await screen.findByTestId("meeting-delete"));
    fireEvent.change(
      await screen.findByTestId("meeting-delete-confirm-input"),
      { target: { value: "DELETE" } },
    );
    fireEvent.click(screen.getByTestId("meeting-delete-confirm"));

    await waitFor(() =>
      expect(showSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          color: "red",
          message: "This meeting is still being recorded or processed.",
        }),
      ),
    );
    expect(mockInvalidateMeetingLists).not.toHaveBeenCalled();
    expect(screen.getByTestId("meeting-delete-confirm")).toBeInTheDocument();
    showSpy.mockRestore();
  });

  it("disables delete with the server's reason while the meeting is busy", async () => {
    const reason =
      "Chronote is updating this meeting's Discord posts. Try again in a minute.";
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        meeting: buildMeeting({ deleteRefusal: reason }),
      }),
    );
    renderDrawer();
    fireEvent.click(screen.getByTestId("meeting-more-actions"));
    const item = await screen.findByTestId("meeting-delete");
    expect(item).toBeDisabled();
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it("does not query Notion export status when Notion is not configured", () => {
    mockNotionStatusQuery.data = { configured: false, connected: false };

    renderDrawer();

    expect(mockNotionExportStatusUseQuery).toHaveBeenCalledWith(
      { serverId: "g1", meetingId: "m1" },
      { enabled: false },
    );
  });

  it("disables Notion export actions while export status is loading", async () => {
    mockNotionStatusQuery.data = { configured: true, connected: true };
    mockNotionExportStatusQuery.data = undefined;
    mockNotionExportStatusQuery.isLoading = true;

    renderDrawer();
    fireEvent.click(screen.getByLabelText("Notes actions"));

    expect(
      (await screen.findByText("Loading Notion status...")).closest("button"),
    ).toBeDisabled();
  });

  it("disables Notion export actions when export status fails", async () => {
    mockNotionStatusQuery.data = { configured: true, connected: true };
    mockNotionExportStatusQuery.data = undefined;
    mockNotionExportStatusQuery.error = new Error("boom");

    renderDrawer();
    fireEvent.click(screen.getByLabelText("Notes actions"));

    expect(
      (await screen.findByText("Notion status unavailable")).closest("button"),
    ).toBeDisabled();
  });

  it("shows a retry action for failed automated Notion exports", async () => {
    mockNotionStatusQuery.data = { configured: true, connected: true };
    mockNotionExportStatusQuery.data = {
      exported: false,
      source: "automation",
      currentNotesVersion: 1,
      outdated: false,
      lastError: "Reconnect Notion.",
    };

    renderDrawer();
    fireEvent.click(screen.getByLabelText("Notes actions"));

    expect(await screen.findByText("Retry Notion automation")).toBeEnabled();
  });

  it("shows personal Notion retry for the personal meeting owner", async () => {
    mockNotionStatusQuery.data = { configured: true, connected: true };
    mockNotionExportStatusQuery.data = {
      exported: false,
      source: "automation",
      currentNotesVersion: 1,
      outdated: false,
      lastError: "Reconnect Notion.",
    };
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({
          ownershipScope: "personal",
          ownerUserId: "user-1",
          personalShareManageable: true,
        }),
      }),
    );

    renderDrawer({
      canManageSelectedGuild: false,
      selectedGuildId: "personal:user-1",
    });
    fireEvent.click(screen.getByLabelText("Notes actions"));

    expect(await screen.findByText("Retry Notion automation")).toBeEnabled();
  });

  it("offers an explicit dictionary-teaching step after a manager applies a correction", async () => {
    jest.mocked(notifications.show).mockClear();
    renderDrawer({ canManageSelectedGuild: true });

    await applyCorrection();

    expect(notifications.show).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "notes-correction-teaching-offer",
        title: "Saved. Updating Discord.",
        autoClose: expect.any(Number),
      }),
    );
  });

  it("preserves correction teaching context across a detail refresh", async () => {
    jest.mocked(notifications.show).mockClear();
    const view = renderDrawer({ canManageSelectedGuild: true });

    await applyCorrection();
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({
          notes: "- Decision: Ship it\n- Contact: Jon Smythe",
          notesVersion: 2,
        }),
        meeting: buildMeeting({
          notes: "- Decision: Ship it\n- Contact: Jon Smythe",
        }),
      }),
    );
    view.rerender(drawerForSelection("m1"));

    const offer = jest
      .mocked(notifications.show)
      .mock.calls.map(([options]) => options)
      .find((options) => options.id === "notes-correction-teaching-offer");
    render(<MantineProvider>{offer?.message}</MantineProvider>);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Teach Chronote from this correction",
      }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Teach Chronote" }),
    ).toBeInTheDocument();
    expect(
      screen.getByDisplayValue(
        "It wrote John Smith, but his name is Jon Smythe.",
      ),
    ).toBeInTheDocument();
  });

  it("dismisses a correction teaching offer when the selected meeting changes", async () => {
    jest.mocked(notifications.show).mockClear();
    const view = renderDrawer({ canManageSelectedGuild: true });

    await applyCorrection();
    jest.mocked(notifications.hide).mockClear();
    useMeetingDetailMock.mockReturnValue(
      buildUseMeetingDetailResult({
        detail: buildDetail({ id: "m2", meetingId: "meeting-2" }),
        meeting: buildMeeting({ id: "m2", meetingId: "meeting-2" }),
      }),
    );
    view.rerender(drawerForSelection("m2"));

    await waitFor(() =>
      expect(notifications.hide).toHaveBeenCalledWith(
        "notes-correction-teaching-offer",
      ),
    );
  });

  it("falls back to instruction-only teaching after correction context expires", async () => {
    const expiresAtMs = Date.now() + 1_000;
    mockApplyNotesCorrection.mockResolvedValueOnce({
      ok: true,
      kind: "saved",
      delivery: mockPendingDelivery,
      dictionaryTeachingContextToken: "11111111-1111-4111-8111-111111111111",
      dictionaryTeachingContextExpiresAtMs: expiresAtMs,
      dictionaryTeachingInstruction:
        "It wrote John Smith, but his name is Jon Smythe.",
    });
    jest.mocked(notifications.show).mockClear();
    renderDrawer({ canManageSelectedGuild: true });

    await applyCorrection();
    const offer = jest
      .mocked(notifications.show)
      .mock.calls.map(([options]) => options)
      .find((options) => options.id === "notes-correction-teaching-offer");
    render(<MantineProvider>{offer?.message}</MantineProvider>);
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(expiresAtMs);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Teach Chronote from this correction",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Review terms" }),
    );

    await waitFor(() =>
      expect(mockPreviewTeaching).toHaveBeenCalledWith({
        serverId: "g1",
        instruction: "It wrote John Smith, but his name is Jon Smythe.",
        correctionContextToken: undefined,
        doNotTrack: false,
      }),
    );
    nowSpy.mockRestore();
  });

  it("does not offer dictionary teaching to a member without Manage Server", async () => {
    jest.mocked(notifications.show).mockClear();
    renderDrawer({ canManageSelectedGuild: false });

    await applyCorrection();

    expect(notifications.show).toHaveBeenCalledWith({
      message: "Saved. Updating Discord.",
    });
    expect(notifications.show).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "notes-correction-teaching-offer" }),
    );
  });
});
