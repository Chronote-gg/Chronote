import { TRPCError } from "@trpc/server";
import { PERMISSION_REASONS } from "../trpc/permissions";
import { config } from "./configService";
import { CONFIG_KEYS } from "../config/keys";
import {
  getSnapshotBoolean,
  getSnapshotEnum,
  resolveConfigSnapshot,
} from "./unifiedConfigService";

export const resolveAskSettings = async (guildId: string) => {
  const snapshot = await resolveConfigSnapshot({ guildId });
  const askMembersEnabled = getSnapshotBoolean(
    snapshot,
    CONFIG_KEYS.ask.membersEnabled,
  );
  const askSharingPolicy =
    getSnapshotEnum(snapshot, CONFIG_KEYS.ask.sharingPolicy, [
      "off",
      "server",
      "public",
    ]) ?? "server";
  return {
    askMembersEnabled,
    askSharingPolicy,
    agentEnabled: config.mock.enabled || config.ask.agentEnabled,
    searchEnabled: config.mock.enabled || config.search.enabled,
  };
};

export const ensureAskSharingAllowed = (
  policy: string,
  visibility?: "private" | "server" | "public",
) => {
  if (visibility === "private") return;
  if (policy === "off") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Sharing is disabled for this server",
      cause: { reason: PERMISSION_REASONS.askSharingDisabled },
    });
  }
  if (visibility === "public" && policy !== "public") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Public sharing is disabled for this server",
      cause: { reason: PERMISSION_REASONS.askSharingDisabled },
    });
  }
};
