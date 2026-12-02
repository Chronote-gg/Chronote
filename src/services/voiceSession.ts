import {
  entersState,
  joinVoiceChannel,
  NetworkingStatusCode,
  VoiceConnectionStatus,
  type VoiceConnection,
} from "@discordjs/voice";
import type { Guild, VoiceBasedChannel } from "discord.js";
import { setTimeout as sleep } from "node:timers/promises";

export async function waitForVoiceReceiveReady(
  connection: VoiceConnection,
  signal: AbortSignal,
): Promise<boolean> {
  while (!signal.aborted) {
    const state = connection.state;
    if (state.status === VoiceConnectionStatus.Destroyed) return false;
    if (
      state.status === VoiceConnectionStatus.Ready ||
      state.status === VoiceConnectionStatus.Connecting
    ) {
      const network = state.networking.state;
      if (
        (network.code === NetworkingStatusCode.Ready ||
          network.code === NetworkingStatusCode.Resuming) &&
        (!network.dave?.protocolVersion || network.dave.session?.ready)
      ) {
        return true;
      }
    }
    // Native receive can become ready before the public transitioned event.
    try {
      await sleep(20, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  return false;
}

/**
 * Joins and waits for Ready within the caller's signal. A join that is not
 * Ready is torn down, with a leave only while `stillOwned` says this worker
 * still owns the server: Discord keeps one voice state per bot per server, so
 * a leave from a worker that lost it would disconnect the new owner.
 */
export async function joinVoice(options: {
  voiceChannel: Pick<VoiceBasedChannel, "id">;
  guild: Pick<Guild, "id" | "voiceAdapterCreator">;
  captureAudio: boolean;
  signal: AbortSignal;
  stillOwned(): boolean;
}): Promise<VoiceConnection> {
  const connection = joinVoiceChannel({
    channelId: options.voiceChannel.id,
    guildId: options.guild.id,
    adapterCreator: options.guild.voiceAdapterCreator,
    selfDeaf: !options.captureAudio,
    selfMute: false,
  });
  connection.on("daveResetSummary", (summary) => {
    console.info("DAVE reset readiness summary:", JSON.stringify(summary));
  });
  try {
    return await entersState(
      connection,
      VoiceConnectionStatus.Ready,
      options.signal,
    );
  } catch (error) {
    (options.stillOwned() ? leaveVoice : dropVoiceLocally)(connection);
    throw error;
  }
}

function isDestroyed(connection: VoiceConnection): boolean {
  return connection.state.status === VoiceConnectionStatus.Destroyed;
}

/** Tells Discord the bot left the channel. */
export function leaveVoice(connection: VoiceConnection): void {
  if (!isDestroyed(connection)) connection.destroy();
}

/**
 * Tears the connection down without a voice state update, so a worker that
 * lost its lease cannot pull the new owner out of the channel.
 */
export function dropVoiceLocally(connection: VoiceConnection): void {
  if (!isDestroyed(connection)) connection.destroy(false);
}
