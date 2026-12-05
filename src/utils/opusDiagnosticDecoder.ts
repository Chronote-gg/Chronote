import type { VoiceReceiver } from "@discordjs/voice";
import type { TransformCallback } from "node:stream";
import prism from "prism-media";

type ReceiverDiagnostics = NonNullable<
  ReturnType<VoiceReceiver["packetDiagnostics"]["get"]>
>;

export class OpusDiagnosticDecoder extends prism.opus.Decoder {
  private readonly channels: number;
  private decodedBytes?: number;

  failedInput?: {
    opusPacketBytes: number;
    daveFooterCandidate: boolean;
    receiver?: ReceiverDiagnostics;
  };

  constructor(
    private readonly receiver: VoiceReceiver,
    options: NonNullable<ConstructorParameters<typeof prism.opus.Decoder>[0]>,
    private onDecoded?: (
      rtp: ReceiverDiagnostics["rtp"],
      samples: number,
    ) => void,
  ) {
    super(options);
    this.channels = options.channels;
  }

  // Prism emits PCM through push inside _transform.
  override push(chunk: unknown, encoding?: BufferEncoding): boolean {
    if (this.onDecoded && Buffer.isBuffer(chunk))
      this.decodedBytes = chunk.length;
    return super.push(chunk, encoding);
  }

  override _transform(
    packet: Buffer,
    encoding: BufferEncoding,
    done: TransformCallback,
  ) {
    this.decodedBytes = undefined;
    const receiver = this.receiver.packetDiagnostics.get(packet);
    super._transform(packet, encoding, (error, data) => {
      if (error) {
        this.failedInput = {
          opusPacketBytes: packet.length,
          // A candidate footer does not establish encrypted DAVE media.
          daveFooterCandidate:
            packet.length >= 13 &&
            packet[packet.length - 2] === 0xfa &&
            packet[packet.length - 1] === 0xfa &&
            packet[packet.length - 3] >= 12 &&
            packet[packet.length - 3] < packet.length,
          receiver,
        };
      } else {
        this.reportDecodedPacket(receiver, data);
      }
      done(error, data);
    });
  }

  private reportDecodedPacket(receiver?: ReceiverDiagnostics, data?: unknown) {
    const decodedBytes = Buffer.isBuffer(data)
      ? data.length
      : this.decodedBytes;
    if (!this.onDecoded || decodedBytes === undefined) return;
    try {
      this.onDecoded(receiver?.rtp, decodedBytes / (2 * this.channels));
    } catch {
      this.onDecoded = undefined;
      console.warn("DAVE decoded timing disabled for a voice subscription");
    }
  }

  formatFailureDiagnostics(): string {
    const input = this.failedInput;
    const receiver = input?.receiver;
    return `opusPacketBytes=${input?.opusPacketBytes ?? "none"} daveFooterCandidate=${input?.daveFooterCandidate ?? "none"} connectionStatus=${receiver?.connectionStatus ?? "UNKNOWN"} networkingCode=${receiver?.networkingCode ?? "UNKNOWN"} daveSessionPresent=${receiver?.daveSessionPresent ?? "UNKNOWN"} daveNativeSessionPresent=${receiver?.daveNativeSessionPresent ?? "UNKNOWN"} daveReady=${receiver?.daveReady ?? "UNKNOWN"} daveProtocolVersion=${receiver?.daveProtocolVersion ?? "UNKNOWN"} daveDecryptDecision=${receiver?.daveDecryptDecision ?? "UNKNOWN"} daveTransitionAgoMs=${receiver ? (receiver.daveTransitionAgoMs ?? "none") : "UNKNOWN"} daveResetReason=${receiver?.daveResetReason ?? "UNKNOWN"} daveResetAgoMs=${receiver?.daveResetReason === "none" ? "none" : (receiver?.daveResetAgoMs ?? "UNKNOWN")} daveKeyPackageDisposition=${receiver?.daveKeyPackageDisposition ?? "UNKNOWN"} daveInvalidationDisposition=${receiver?.daveInvalidationDisposition ?? "UNKNOWN"}`;
  }
}
