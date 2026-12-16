import { lazy, Suspense, useState, type ReactNode } from "react";
import { Alert, Text, Title } from "@mantine/core";
import {
  IconArrowUpRight,
  IconChevronRight,
  IconLanguage,
  IconHistory,
  IconMessageCircle,
  IconMicrophone,
} from "@tabler/icons-react";
import {
  trackOnboarding,
  type OnboardingSource,
  type SetupField,
} from "../../../services/onboardingAnalytics";
import { MeetingMemoryControl } from "../../../features/settings/MeetingMemoryControl";
import classes from "./FirstMeetingEmptyState.module.css";

const Editor = lazy(() =>
  import("./OnboardingEditor").catch(() => ({
    default: () => (
      <Alert color="orange" role="alert">
        Couldn’t open setup. Refresh the page to try again.
      </Alert>
    ),
  })),
);

type Props = OnboardingSource & {
  serverName?: string;
  canManage?: boolean;
  chooseServer?: ReactNode;
  signedIn?: boolean;
};

function Choice({
  icon,
  title,
  children,
  onClick,
  href,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  onClick?: () => void;
  href?: string;
}) {
  const content = (
    <>
      {icon}
      <span className={classes.choiceCopy}>
        <strong>{title}</strong>
        <span>{children}</span>
      </span>
    </>
  );
  if (href)
    return (
      <a href={href} onClick={onClick} className={classes.choice}>
        {content}
        <IconArrowUpRight size={17} aria-hidden />
      </a>
    );
  if (onClick)
    return (
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={onClick}
        className={classes.choice}
      >
        {content}
        <IconChevronRight size={17} aria-hidden />
      </button>
    );
  return <div className={classes.choice}>{content}</div>;
}

export function FirstMeetingSetup({
  serverId,
  serverName,
  entry,
  canManage,
  chooseServer,
  signedIn,
}: Props) {
  const [field, setField] = useState<SetupField>();
  const [message, setMessage] = useState("");
  const manager = Boolean(serverId && canManage);
  const edit = (setting: SetupField) => {
    if (!manager) return undefined;
    return () => {
      trackOnboarding({ entry, serverId }, { action: "edit", setting });
      setMessage("");
      setField(setting);
    };
  };
  return (
    <aside
      className={classes.setup}
      id="optional-setup"
      aria-labelledby="setup-title"
    >
      <Title order={3} fz="lg" id="setup-title">
        Optional setup
      </Title>
      {manager ? null : (
        <Text size="sm" c="dimmed" mt={4}>
          {serverId
            ? "A server admin can change these settings."
            : signedIn
              ? "Choose a server you manage to make changes."
              : "Sign in and choose a server you manage to make changes."}
        </Text>
      )}
      <div className="ph-no-capture ph-mask">
        <Choice
          title="Spoken language"
          icon={<IconLanguage size={20} aria-hidden />}
          onClick={edit("language")}
        >
          Record in different languages? Keep Auto. Otherwise, choose the one
          you speak.
        </Choice>
        <Choice
          title="Server context"
          icon={<IconMessageCircle size={20} aria-hidden />}
          onClick={edit("context")}
        >
          Tell Chronote what your group does so your summaries make sense of
          names and shorthand.
        </Choice>
        {manager && serverId ? (
          <MeetingMemoryControl
            serverId={serverId}
            serverName={serverName}
            entry={entry}
          >
            {(open) => (
              <Choice
                title="Meeting memory"
                icon={<IconHistory size={20} aria-hidden />}
                onClick={() => {
                  setMessage("");
                  open();
                }}
              >
                Help Chronote recognize projects you discuss across meetings.
              </Choice>
            )}
          </MeetingMemoryControl>
        ) : null}
        <Choice
          title="Recording settings"
          icon={<IconMicrophone size={20} aria-hidden />}
          href={
            manager && serverId
              ? "/portal/server/" + encodeURIComponent(serverId) + "/settings"
              : undefined
          }
          onClick={
            manager
              ? () =>
                  trackOnboarding(
                    { entry, serverId },
                    { action: "open_settings" },
                  )
              : undefined
          }
        >
          Choose where notes go or which voice channels Chronote joins
          automatically.
        </Choice>
      </div>
      {chooseServer}
      <div role="status" aria-live="polite">
        {message && (
          <Text size="sm" c="teal">
            {message}
          </Text>
        )}
      </div>
      {manager && serverId && field ? (
        <Suspense
          fallback={
            <Text role="status" size="sm">
              Opening setup…
            </Text>
          }
        >
          <Editor
            serverId={serverId}
            serverName={serverName ?? ""}
            field={field}
            entry={entry}
            onClose={() => setField(undefined)}
            onSaved={(text) => {
              setField(undefined);
              setMessage(text);
            }}
          />
        </Suspense>
      ) : null}
    </aside>
  );
}
