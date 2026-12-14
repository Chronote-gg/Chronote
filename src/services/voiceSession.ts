import {
  entersState,
  joinVoiceChannel,
  NetworkingStatusCode,
  VoiceConnectionStatus,
  type VoiceConnection,
} from "@discordjs/voice";
import type { Guild, VoiceBasedChannel } from "discord.js";
import { setTimeout as sleep } from "node:timers/promises";

export class RecordingVoiceNotReadyError extends Error {
  constructor() {
    super(
      "Recording did not start because Discord voice did not become ready.",
    );
  }
}

export class RecordingStartStoppedError extends Error {
  constructor(readonly channelEmpty = false) {
    super(
      channelEmpty
        ? "Recording did not start because the voice channel became empty."
        : "Recording start stopped before capture",
    );
  }
}

export async function waitForVoiceReceiveReady(
  connection: VoiceConnection,
  signal: AbortSignal,
  stableMs = 0,
  assertOccupied?: () => void,
): Promise<boolean> {
  let readiness: ReceiveReadiness | undefined;
  while (!signal.aborted) {
    assertOccupied?.();
    const state = connection.state;
    if (state.status === VoiceConnectionStatus.Destroyed) return false;
    const now = performance.now();
    readiness = continueReadiness(
      readiness,
      readyNetwork(state, stableMs === 0),
      now,
    );
    if (readiness && now - readiness.since >= stableMs) return true;
    // Native receive can become ready before the public transitioned event.
    try {
      await sleep(20, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  return false;
}

function readyNetwork(state: VoiceConnection["state"], allowResuming: boolean) {
  if (
    state.status !== VoiceConnectionStatus.Ready &&
    state.status !== VoiceConnectionStatus.Connecting
  )
    return undefined;
  const network = state.networking.state;
  if (
    (network.code === NetworkingStatusCode.Ready ||
      (allowResuming && network.code === NetworkingStatusCode.Resuming)) &&
    (!network.dave?.protocolVersion || network.dave.session?.ready)
  ) {
    return {
      udp: network.udp,
      // The pinned voice patch assigns a new diagnostics object for each reset.
      reset: network.dave?.resetDiagnostics,
      session: network.dave?.session,
    };
  }
}

type ReadyNetwork = NonNullable<ReturnType<typeof readyNetwork>>;
type ReceiveReadiness = ReadyNetwork & { since: number };

function continueReadiness(
  previous: ReceiveReadiness | undefined,
  current: ReadyNetwork | undefined,
  now: number,
): ReceiveReadiness | undefined {
  if (!current) return undefined;
  if (
    previous &&
    previous.udp === current.udp &&
    previous.session === current.session &&
    previous.reset === current.reset
  )
    return previous;
  return { ...current, since: now };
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
