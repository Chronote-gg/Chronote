import { z } from "zod";
import { SERVER_CONTEXT_KEYS } from "../../config/keys";
import {
  getSnapshotBoolean,
  getSnapshotEnum,
  getSnapshotString,
  resolveConfigSnapshot,
} from "../../services/unifiedConfigService";
import {
  clearConfigOverrideForScope,
  setConfigOverrideForScope,
} from "../../services/configOverridesService";
import { normalizeTags, parseTags } from "../../utils/tags";
import { ensureBotPresence } from "./ensureBotPresence";
import { manageGuildProcedure, router } from "../trpc";

const get = manageGuildProcedure
  .input(z.object({ serverId: z.string() }))
  .query(async ({ ctx, input }) => {
    await ensureBotPresence(ctx, input.serverId);
    const snapshot = await resolveConfigSnapshot({ guildId: input.serverId });
    const contextValue =
      getSnapshotString(snapshot, SERVER_CONTEXT_KEYS.context, {
        trim: true,
      }) ?? "";
    const defaultNotesChannelId = getSnapshotString(
      snapshot,
      SERVER_CONTEXT_KEYS.defaultNotesChannelId,
      { trim: true },
    );
    const defaultTagsValue = getSnapshotString(
      snapshot,
      SERVER_CONTEXT_KEYS.defaultTags,
      { trim: true },
    );
    const defaultTags = defaultTagsValue
      ? (parseTags(defaultTagsValue) ?? [])
      : [];
    const liveVoiceEnabled = getSnapshotBoolean(
      snapshot,
      SERVER_CONTEXT_KEYS.liveVoiceEnabled,
    );
    const liveVoiceCommandsEnabled = getSnapshotBoolean(
      snapshot,
      SERVER_CONTEXT_KEYS.liveVoiceCommandsEnabled,
    );
    const liveVoiceTtsVoice = getSnapshotString(
      snapshot,
      SERVER_CONTEXT_KEYS.liveVoiceTtsVoice,
      { trim: true },
    );
    const chatTtsEnabled = getSnapshotBoolean(
      snapshot,
      SERVER_CONTEXT_KEYS.chatTtsEnabled,
    );
    const chatTtsVoice = getSnapshotString(
      snapshot,
      SERVER_CONTEXT_KEYS.chatTtsVoice,
      { trim: true },
    );
    const askMembersEnabled = getSnapshotBoolean(
      snapshot,
      SERVER_CONTEXT_KEYS.askMembersEnabled,
    );
    const askSharingPolicy =
      getSnapshotEnum(snapshot, SERVER_CONTEXT_KEYS.askSharingPolicy, [
        "off",
        "server",
        "public",
      ]) ?? "server";
    return {
      context: contextValue,
      defaultNotesChannelId,
      defaultTags,
      liveVoiceEnabled,
      liveVoiceCommandsEnabled,
      liveVoiceTtsVoice,
      chatTtsEnabled,
      chatTtsVoice,
      askMembersEnabled,
      askSharingPolicy,
    };
  });

const set = manageGuildProcedure
  .input(
    z.object({
      serverId: z.string(),
      context: z.string().optional(),
      defaultNotesChannelId: z.string().nullable().optional(),
      defaultTags: z.array(z.string()).optional(),
      liveVoiceEnabled: z.boolean().optional(),
      liveVoiceCommandsEnabled: z.boolean().optional(),
      liveVoiceTtsVoice: z.string().nullable().optional(),
      chatTtsEnabled: z.boolean().optional(),
      chatTtsVoice: z.string().nullable().optional(),
      askMembersEnabled: z.boolean().optional(),
      askSharingPolicy: z.enum(["off", "server", "public"]).optional(),
    }),
  )
  .mutation(async ({ ctx, input }) => {
    await ensureBotPresence(ctx, input.serverId);
    const scope = { scope: "server", guildId: input.serverId } as const;
    const tasks: Promise<void>[] = [];
    const queueOverride = (
      key: (typeof SERVER_CONTEXT_KEYS)[keyof typeof SERVER_CONTEXT_KEYS],
      value: string | boolean | null | undefined,
    ) => {
      if (value === undefined) return;
      tasks.push(
        value === null || value === ""
          ? clearConfigOverrideForScope(scope, key)
          : setConfigOverrideForScope(scope, key, value, ctx.user.id),
      );
    };

    queueOverride(SERVER_CONTEXT_KEYS.context, input.context?.trim());
    queueOverride(
      SERVER_CONTEXT_KEYS.defaultNotesChannelId,
      input.defaultNotesChannelId,
    );
    if (input.defaultTags !== undefined) {
      queueOverride(
        SERVER_CONTEXT_KEYS.defaultTags,
        normalizeTags(input.defaultTags)?.join(", ") ?? null,
      );
    }
    queueOverride(SERVER_CONTEXT_KEYS.liveVoiceEnabled, input.liveVoiceEnabled);
    queueOverride(
      SERVER_CONTEXT_KEYS.liveVoiceCommandsEnabled,
      input.liveVoiceCommandsEnabled,
    );
    queueOverride(
      SERVER_CONTEXT_KEYS.liveVoiceTtsVoice,
      input.liveVoiceTtsVoice,
    );
    queueOverride(SERVER_CONTEXT_KEYS.chatTtsEnabled, input.chatTtsEnabled);
    queueOverride(SERVER_CONTEXT_KEYS.chatTtsVoice, input.chatTtsVoice);
    queueOverride(
      SERVER_CONTEXT_KEYS.askMembersEnabled,
      input.askMembersEnabled,
    );
    queueOverride(SERVER_CONTEXT_KEYS.askSharingPolicy, input.askSharingPolicy);

    if (tasks.length === 0) {
      return { ok: true };
    }
    await Promise.all(tasks);
    return { ok: true };
  });

const clear = manageGuildProcedure
  .input(z.object({ serverId: z.string() }))
  .mutation(async ({ ctx, input }) => {
    await ensureBotPresence(ctx, input.serverId);
    const scope = { scope: "server", guildId: input.serverId } as const;
    await Promise.all(
      Object.values(SERVER_CONTEXT_KEYS).map((key) =>
        clearConfigOverrideForScope(scope, key),
      ),
    );
    return { ok: true };
  });

export const contextRouter = router({
  get,
  set,
  clear,
});
