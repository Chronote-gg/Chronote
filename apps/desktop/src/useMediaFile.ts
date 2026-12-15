import { useState } from "react";
import { formatError, invoke } from "./desktopBridge";
import { useNativeEvent } from "./useNativeEvent";
import { fieldError, tagsFrom } from "./MeetingFields";
import type { UploadResult, UploadState } from "./useUpload";

export type FileSummary = {
  id: string;
  name: string;
  size: number;
  confirming: boolean;
  title?: string | null;
  tags: string[];
};

type Progress = { selectionId: string; percent: number };
type Commands = {
  apiBaseUrl: string;
  userId: string;
  active: boolean;
  reserve: (action: "choosing" | "importing") => boolean;
  release: () => void;
  receive: UploadState["receive"];
};

export function useMediaFile({
  apiBaseUrl,
  userId,
  active,
  reserve,
  release,
  receive,
}: Commands) {
  const [file, setFile] = useState<FileSummary>();
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [issue, setIssue] = useState("");
  const [percent, setPercent] = useState(0);
  const [jobId, setJobId] = useState("");
  useNativeEvent<Progress>("media-upload-progress", Boolean(file), (data) => {
    if (file?.id === data.selectionId) setPercent(data.percent);
  });

  function restore(selected: FileSummary) {
    setFile(selected);
    if (selected.confirming) {
      setTitle(selected.title ?? "");
      setTags(selected.tags.join(", "));
    }
  }

  function reset() {
    setFile(undefined);
    setTitle("");
    setTags("");
    setIssue("");
    setPercent(0);
  }

  async function choose() {
    if (active || !userId || !reserve("choosing")) return;
    try {
      const selection = await invoke<FileSummary | null>("choose_media_file", {
        apiBaseUrl,
        userId,
      });
      if (selection) {
        setIssue("");
        setPercent(0);
        setFile(selection);
        setJobId("");
      }
    } catch (reason) {
      setIssue(
        formatError(reason, "Could not open that file. Try choosing another."),
      );
    } finally {
      release();
    }
  }

  async function clear() {
    if (!file) return;
    if (
      file.confirming &&
      !window.confirm(
        "Stop checking this upload? It may already be processing. Check My meetings before uploading the same file again.",
      )
    )
      return;
    if (!reserve("choosing")) return;
    try {
      await invoke("clear_media_file", { selectionId: file.id });
      reset();
    } catch {
      setIssue("Could not clear this selection. Please try again.");
    } finally {
      release();
    }
  }

  async function upload() {
    if (
      active ||
      !file ||
      !userId ||
      fieldError(title, tags) ||
      !reserve("importing")
    )
      return;
    setIssue("");
    setPercent(0);
    try {
      const result = await invoke<UploadResult>("import_media_file", {
        apiBaseUrl,
        userId,
        selectionId: file.id,
        title: title.trim() || null,
        tags: tagsFrom(tags),
      });
      receive(result.job);
      setJobId(result.job.uploadId);
      reset();
    } catch (reason) {
      setIssue(
        formatError(
          reason,
          "Could not upload your file. The original is still on your computer.",
        ),
      );
      const state = await invoke<{ mediaFile?: FileSummary }>(
        "get_recording_status",
      ).catch(() => null);
      if (state?.mediaFile?.id === file.id) restore(state.mediaFile);
    } finally {
      release();
    }
  }
  return {
    file,
    title,
    tags,
    issue,
    percent,
    jobId,
    restore,
    setTitle,
    setTags,
    choose,
    clear,
    upload,
  };
}
export type MediaFile = ReturnType<typeof useMediaFile>;
