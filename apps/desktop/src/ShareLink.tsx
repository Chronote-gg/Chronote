import { useState } from "react";
import { IconArrowLeft, IconLink } from "@tabler/icons-react";
import {
  AudienceChoices,
  PublicCheck,
  meetingAudiences,
  allowed,
} from "./Audience";
import { buildMeetingShareUrl } from "../../../src/frontend/utils/meetingShareLinks";
import type {
  ServerLink,
  ShareVisibility,
} from "../../../src/types/desktopActions";
import type { EditorControls } from "./Sharing";
import { CopyButton } from "./StudioParts";

type Props = EditorControls & {
  state: ServerLink;
  origin: string;
  transcript: boolean;
};
function currentLink(state: ServerLink) {
  if (state.policy === "off") return "This server has turned link sharing off.";
  if (!allowed(state.policy, state.visibility))
    return "Public sharing is disabled. Revoke the old link or switch to a server link.";
  return (
    "Server policy allows " +
    (state.policy === "public"
      ? "server and public links."
      : "server links only.")
  );
}
function submitLabel(
  next: ShareVisibility,
  rotate: boolean,
  wasShared: boolean,
) {
  if (rotate) return "Create replacement link";
  if (next === "private") return "Revoke link";
  if (next === "public") return "Create public link";
  return wasShared ? "Switch to server link" : "Create server link";
}
function ConfirmLink({
  state: { shareId, accessVersion },
  item,
  transcript,
  busy,
  save,
  next,
  rotate,
  back,
}: Omit<Props, "origin" | "begin"> & {
  next: ShareVisibility;
  rotate: boolean;
  back: () => void;
}) {
  const [acknowledged, acknowledge] = useState(false);
  const needsAck = next === "public" && !rotate;
  const address = {
    id: item.id,
    serverId: item.serverId,
    accessVersion,
    expectedShareId: shareId,
  };
  function confirm() {
    if (rotate) save({ ...address, kind: "rotate" });
    else
      save({
        ...address,
        kind: "visibility",
        visibility: next,
        acknowledgePublic: acknowledged,
      });
  }
  return (
    <>
      <div className="share-review">
        <h2>{rotate ? "Replace this link?" : meetingAudiences[next].name}</h2>
        {shareId ? (
          <p>
            The current link will stop working. This won’t remove copies people
            already saved.
          </p>
        ) : null}
        <p>{meetingAudiences[next].body}</p>
        {next !== "private" ? (
          <p>
            The link includes notes, attendee names and meeting details.
            {transcript
              ? " It also includes the available transcript."
              : " Transcript access is off."}{" "}
            It doesn’t include the audio recording.
          </p>
        ) : null}
      </div>
      {needsAck ? (
        <PublicCheck
          subject="meeting"
          acknowledged={acknowledged}
          acknowledge={acknowledge}
        />
      ) : null}
      <div className="row wrap confirm-row">
        <button className="quiet" disabled={busy} onClick={back}>
          <IconArrowLeft />
          Back
        </button>
        <button
          className="primary push"
          onClick={confirm}
          disabled={busy || (needsAck && !acknowledged)}
        >
          {busy ? "Saving…" : submitLabel(next, rotate, !!shareId)}
        </button>
      </div>
    </>
  );
}

export function ShareLink(props: Props) {
  const { state, item, origin, begin } = props;
  const { visibility, shareId } = state;
  const [next, setNext] = useState(visibility);
  const [step, setStep] = useState<"choose" | "rotate" | "review">("choose");
  const active = allowed(state.policy, visibility);
  function select(option: ShareVisibility) {
    begin("edit");
    setNext(option);
  }
  function review(nextStep: "rotate" | "review") {
    begin("review");
    setStep(nextStep);
  }
  if (step !== "choose")
    return (
      <ConfirmLink
        {...props}
        next={next}
        rotate={step === "rotate"}
        back={() => {
          begin("edit");
          setStep("choose");
        }}
      />
    );
  return (
    <>
      <p className="action-hint">{currentLink(state)}</p>
      <AudienceChoices
        subject="meeting"
        visibility={visibility}
        policy={state.policy}
        next={next}
        select={select}
      />
      {next !== visibility ? (
        <div className="row wrap confirm-row">
          <button className="quiet" onClick={() => select(visibility)}>
            Cancel
          </button>
          <button className="primary push" onClick={() => review("review")}>
            Review change
          </button>
        </div>
      ) : null}
      {next === visibility && shareId && active ? (
        <div className="row wrap confirm-row">
          <button className="quiet" onClick={() => review("rotate")}>
            <IconLink />
            Replace link
          </button>
          <span className="push">
            <CopyButton
              label="Copy share link"
              copiedLabel="Link copied"
              value={buildMeetingShareUrl({
                origin,
                serverId: item.serverId,
                shareId,
              })}
            />
          </span>
        </div>
      ) : null}
    </>
  );
}
