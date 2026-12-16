import { RESTJSONErrorCodes } from "discord-api-types/v10";
import type { Client, Guild } from "discord.js";
import { buildFirstMeetingInstallerMessage } from "../utils/firstMeetingGuide";
import { captureEvent } from "./analyticsService";
import { config } from "./configService";
import { waitForGuildInstaller } from "./guildInstallerOnboardingService";

type Recipient = "installer" | "owner" | "none";
type WelcomeResult = {
  recipient: Recipient;
  outcome:
    | "disabled"
    | "recipient_unavailable"
    | "accepted"
    | "cannot_dm"
    | "send_failed";
};

async function deliverWelcome(
  client: Client,
  guild: Guild,
): Promise<WelcomeResult> {
  if (!config.server.onboardingEnabled) {
    return { recipient: "none", outcome: "disabled" };
  }
  let recipient: Recipient = "none";
  try {
    const installer = await waitForGuildInstaller(
      guild.id,
      guild.joinedTimestamp,
    );
    const installerUser = installer?.installerId
      ? await client.users.fetch(installer.installerId).catch(() => null)
      : null;
    const user = installerUser ?? (await guild.fetchOwner())?.user;
    if (!user) return { recipient, outcome: "recipient_unavailable" };

    // Resolve the fallback before sending. A rejected DM must never trigger a second send.
    recipient = installerUser ? "installer" : "owner";
    await user.send(
      buildFirstMeetingInstallerMessage({
        guildId: guild.id,
        serverName: guild.name,
        siteUrl: config.frontend.siteUrl,
      }),
    );
    return { recipient, outcome: "accepted" };
  } catch (error) {
    if (recipient === "none")
      return { recipient, outcome: "recipient_unavailable" };
    const cannotDM =
      error instanceof Error &&
      "code" in error &&
      error.code === RESTJSONErrorCodes.CannotSendMessagesToThisUser;
    return { recipient, outcome: cannotDM ? "cannot_dm" : "send_failed" };
  }
}

/** Called only after the worker has claimed the guild-install receipt. */
export async function sendInstallerWelcome(
  client: Client,
  guild: Guild,
  freshJoin: boolean,
) {
  const result = await deliverWelcome(client, guild);
  if (result.outcome !== "accepted" && result.outcome !== "disabled") {
    console.warn("Could not DM installer/owner on join", result);
  }
  captureEvent("server_welcome_dm_result", {
    guildId: guild.id,
    properties: { ...result, fresh_join: freshJoin },
  });
}
