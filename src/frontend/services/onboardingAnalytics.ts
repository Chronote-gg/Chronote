import { useEffect, useRef } from "react";
import { track } from "./analytics";

export type OnboardingEntry = "join" | "library" | "welcome";
export type SetupField = "language" | "context";
export type OnboardingSource = {
  entry: OnboardingEntry;
  serverId?: string;
};

type Step =
  | { action: "open_discord" | "open_portal" | "open_settings" }
  | {
      action: "edit" | "saved" | "save_failed" | "load_failed";
      setting: SetupField | "memory";
    };

function sourceProperties({ entry, serverId }: OnboardingSource) {
  return { entry, ...(serverId ? { guild_id: serverId } : {}) };
}

export function trackOnboarding(source: OnboardingSource, step: Step) {
  track("onboarding_setup_action", {
    ...sourceProperties(source),
    action: step.action,
    ...("setting" in step ? { setting: step.setting } : {}),
  });
}

// Wait for identity resolution. A change of server counts as a new view,
// a render, history pin or Strict Mode effect replay does not.
export function useOnboardingView(
  { entry, serverId }: OnboardingSource,
  ready: boolean,
) {
  const last = useRef<OnboardingSource | null>(null);
  useEffect(() => {
    if (!ready) return;
    if (last.current?.entry === entry && last.current.serverId === serverId)
      return;
    last.current = { entry, serverId };
    track("onboarding_opened", sourceProperties(last.current));
  }, [ready, entry, serverId]);
}

// A marked URL can be shared or reopened. This is an authenticated arrival
// at a known source, never evidence that the installer read their DM.
export function useWelcomeArrival(serverId?: string) {
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!serverId || seen.current === serverId) return;
    seen.current = serverId;
    track("welcome_portal_opened", { guild_id: serverId });
  }, [serverId]);
}
