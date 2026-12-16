import type { ReactNode } from "react";
import { Button, Code, Group, Stack, Text, Title } from "@mantine/core";
import { IconBrandDiscord } from "@tabler/icons-react";
import {
  trackOnboarding,
  useOnboardingView,
  type OnboardingSource,
} from "../../../services/onboardingAnalytics";
import { actionFeedback } from "../../../uiTokens";
import { FirstMeetingSetup } from "./FirstMeetingSetup";
import classes from "./FirstMeetingEmptyState.module.css";

type GuideProps = OnboardingSource & {
  discordUrl: string;
  serverName?: string;
  canManage?: boolean;
  portalUrl?: string;
  chooseServer?: ReactNode;
  actorKey?: number;
  signedIn?: boolean;
  ready?: boolean;
};

export function FirstMeetingEmptyState({
  entry,
  serverId,
  discordUrl,
  serverName,
  canManage,
  portalUrl,
  chooseServer,
  actorKey,
  signedIn,
  ready = true,
}: GuideProps): React.JSX.Element {
  const source = { entry, serverId };
  useOnboardingView(source, ready);
  const join = entry === "join";
  return (
    <section
      className={classes.root}
      style={actionFeedback}
      data-testid={join ? "join-hero" : "first-meeting-empty-state"}
    >
      <div className={classes.content}>
        <Stack gap="lg" align="flex-start" className={classes.guide}>
          <div>
            {serverName ? (
              <Text
                className={[
                  join ? "" : classes.serverName,
                  "ph-no-capture ph-mask",
                ].join(" ")}
                fw={600}
                size="sm"
                c="dimmed"
                mb={6}
              >
                {serverName}
              </Text>
            ) : null}
            <Title order={join ? 1 : 2} className={classes.title}>
              {join ? "Record your first meeting." : "Get your first notes"}
            </Title>
            <Text mt="xs" className={classes.intro}>
              Start in Discord. Come back here to find a decision in your notes
              or replay the moment it happened.
            </Text>
          </div>
          <ol className={classes.steps}>
            <li>
              <span>Join a voice channel.</span>
            </li>
            <li>
              <span>
                Run <Code>/startmeeting</Code> in a text channel.
              </span>
            </li>
            <li>
              <span>
                When you’re done, click <strong>End Meeting</strong> on the{" "}
                <strong>Meeting Started</strong> message. Your notes will appear
                in that channel.
              </span>
            </li>
          </ol>
          <Group gap="sm" className="ph-no-capture">
            <Button
              component="a"
              href={discordUrl}
              className={classes.discordAction}
              color="brand.6"
              size="md"
              data-testid={join ? "join-open-discord" : undefined}
              leftSection={<IconBrandDiscord size={20} aria-hidden />}
              onClick={() =>
                trackOnboarding(source, { action: "open_discord" })
              }
            >
              Open Discord
            </Button>
            {portalUrl ? (
              <Button
                component="a"
                href={portalUrl}
                variant="subtle"
                size="md"
                onClick={() =>
                  trackOnboarding(source, { action: "open_portal" })
                }
              >
                Open portal
              </Button>
            ) : null}
          </Group>
          <Text size="sm" c="dimmed" maw="48ch">
            Want to follow along live? Look for <strong>Open meeting</strong> in
            Discord to see the transcript as you talk.
          </Text>
        </Stack>
        <FirstMeetingSetup
          key={String(actorKey) + ":" + serverId}
          {...source}
          serverName={serverName}
          canManage={canManage}
          chooseServer={chooseServer}
          signedIn={signedIn}
        />
      </div>
    </section>
  );
}
