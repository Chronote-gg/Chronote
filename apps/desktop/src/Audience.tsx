import { IconBrandDiscord, IconLock, IconWorld } from "@tabler/icons-react";
import type {
  ServerLink,
  ShareVisibility,
} from "../../../src/types/desktopActions";
import "./sharing.css";

export const meetingAudiences = {
  private: {
    name: "No share link",
    body: "Existing meeting and Discord permissions still apply.",
    Icon: IconLock,
  },
  server: {
    name: "Server members",
    body: "Members need to sign in and have access to the meeting channel.",
    Icon: IconBrandDiscord,
  },
  public: {
    name: "Anyone with the link",
    body: "Anyone can open or forward this link without signing in.",
    Icon: IconWorld,
  },
};

export const chatAudiences = {
  ...meetingAudiences,
  private: {
    ...meetingAudiences.private,
    name: "Private",
    body: "Only you can open the conversation.",
  },
  server: {
    ...meetingAudiences.server,
    body: "People with Ask access in this server can find and read the entire chat.",
  },
};
type Policy = ServerLink["policy"];
const options: ShareVisibility[] = ["private", "server", "public"];
export function allowed(policy: Policy, option: ShareVisibility) {
  return option === "private" || policy === "public" || policy === option;
}
type Subject = "meeting" | "chat";
export function AudienceChoices({
  subject,
  visibility,
  policy,
  next,
  select,
}: {
  subject: Subject;
  visibility: ShareVisibility;
  policy: Policy;
  next: ShareVisibility;
  select: (option: ShareVisibility) => void;
}) {
  const audiences = subject === "meeting" ? meetingAudiences : chatAudiences;
  return (
    <fieldset className="share-options">
      <legend>
        {subject === "meeting"
          ? "Who can open a share link?"
          : "Who can read this chat?"}
      </legend>
      {options.map((option) => {
        const { name, body, Icon } = audiences[option];
        const enabled = allowed(policy, option);
        return (
          <label
            key={option}
            data-selected={next === option}
            data-disabled={!enabled}
          >
            <Icon aria-hidden />
            <span>
              <strong>
                {name}
                {option === visibility ? (
                  <small>{enabled ? "Current" : "Disabled"}</small>
                ) : null}
              </strong>
              <span>
                {enabled ? body : "Unavailable under server settings."}
              </span>
            </span>
            <input
              type="radio"
              name="audience"
              aria-label={name}
              checked={next === option}
              disabled={!enabled}
              onChange={() => select(option)}
            />
          </label>
        );
      })}
    </fieldset>
  );
}

export function PublicCheck({
  subject,
  acknowledged,
  acknowledge,
}: {
  subject: Subject;
  acknowledged: boolean;
  acknowledge: (value: boolean) => void;
}) {
  return (
    <label className="line-check">
      <input
        type="checkbox"
        checked={acknowledged}
        onChange={(e) => acknowledge(e.currentTarget.checked)}
      />
      I understand that anyone with this link can view this {subject} without
      signing in.
    </label>
  );
}
