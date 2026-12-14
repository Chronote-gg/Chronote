/** @jest-environment node */

import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { expect, jest, test } from "@jest/globals";
import {
  Networking,
  NetworkingStatusCode,
  VoiceConnection,
  VoiceConnectionStatus,
  VoiceReceiver,
  EndBehaviorType,
} from "@discordjs/voice";
import sodium from "libsodium-wrappers";
import prism from "prism-media";
import { sealRtp } from "./fixtures/voiceTransport.mjs";

// Exercise the installed library's state machine without opening network sockets.
class OfflineNetworking extends Networking {
  createWebSocket() {
    const ws = new EventEmitter();
    ws.destroy = () => {};
    ws.sendPacket = () => {};
    ws.sequence = 0;
    ws.on("packet", this.onWsPacket);
    ws.on("close", this.onWsClose);
    return ws;
  }
}

test.each([
  [4015, true],
  [1006, true],
  [4015, false],
  [1006, false],
])(
  "decodes audio during voice WebSocket resume after close %s with DAVE=%s",
  async (closeCode, hasDave) => {
    const connection = new VoiceConnection(
      {
        guildId: "synthetic-guild",
        channelId: "synthetic-channel",
        selfDeaf: false,
        selfMute: false,
      },
      {
        adapterCreator: () => ({ sendPayload: () => true, destroy: () => {} }),
      },
    );
    const networking = new OfflineNetworking(
      { endpoint: "unused.invalid" },
      {},
    );
    const udp = new EventEmitter();
    udp.destroy = () => {};
    const key = Buffer.alloc(32, 1);
    const plaintext = Buffer.from([0xf8, 0xff, 0xfe]); // Synthetic Opus silence.
    const ciphertext = Buffer.alloc(32, 0xff);
    ciphertext[29] = 12;
    ciphertext[30] = ciphertext[31] = 0xfa;
    const dave = new EventEmitter();
    dave.destroy = () => {};
    dave.decrypt = jest.fn(() => plaintext);
    networking.state = {
      ...networking.state,
      code: NetworkingStatusCode.Ready,
      udp,
      dave: hasDave ? dave : undefined,
      connectionData: {
        encryptionMode: "aead_aes256_gcm_rtpsize",
        nonceBuffer: Buffer.alloc(12),
        secretKey: key,
      },
    };
    networking.on("stateChange", connection.onNetworkingStateChange);
    connection.state = {
      ...connection.state,
      status: VoiceConnectionStatus.Ready,
      networking,
    };
    connection.receiver.ssrcMap.update({
      userId: "synthetic-speaker",
      audioSSRC: 123,
    });
    const header = Buffer.alloc(12);
    header[0] = 0x80;
    header[1] = 0x78;
    header.writeUInt32BE(123, 8);
    const rtp = sealRtp(key, header, hasDave ? ciphertext : plaintext, 1);

    async function receive() {
      dave.decrypt.mockClear();
      const stream = connection.receiver.subscribe("synthetic-speaker", {
        end: { behavior: EndBehaviorType.Manual },
      });
      const decoder = new prism.opus.Decoder({
        rate: 48000,
        channels: 2,
        frameSize: 960,
      });
      let pcmChunks = 0;
      let errors = 0;
      let ciphertextDelivered = false;
      stream.on("data", (packet) => {
        ciphertextDelivered ||= packet.equals(ciphertext);
      });
      decoder.on("data", () => {
        pcmChunks++;
      });
      decoder.on("error", () => {
        errors++;
      });
      stream.pipe(decoder);
      udp.emit("message", rtp);
      await setImmediate();
      const result = {
        decryptCalls: dave.decrypt.mock.calls.length,
        ciphertextDelivered,
        pcmChunks,
        errors,
      };
      stream.destroy();
      decoder.destroy();
      await setImmediate();
      return result;
    }

    const expected = {
      decryptCalls: hasDave ? 1 : 0,
      ciphertextDelivered: false,
      pcmChunks: 1,
      errors: 0,
    };
    try {
      expect(await receive()).toEqual(expected);
      networking.state.ws.emit("close", { code: closeCode });
      expect(connection.state.status).toBe(VoiceConnectionStatus.Connecting);
      expect(networking.state.code).toBe(NetworkingStatusCode.Resuming);
      expect(networking.state.udp).toBe(udp);
      expect(networking.state.dave).toBe(hasDave ? dave : undefined);
      expect(await receive()).toEqual(expected);
      networking.state.ws.emit("packet", { op: 9, d: {} }); // VoiceOpcodes.Resumed
      expect(connection.state.status).toBe(VoiceConnectionStatus.Ready);
      expect(await receive()).toEqual(expected);
    } finally {
      connection.destroy();
    }
  },
);

function packetWithPadding(
  headerFlags,
  extensionType,
  media,
  paddingSize,
  sequence,
) {
  const key = Buffer.alloc(32, 1);
  const count = headerFlags & 15;
  const base = Buffer.alloc(12 + count * 4);
  base[0] = headerFlags;
  base[1] = 0x78;
  base.writeUInt16BE(sequence, 2);
  base.writeUInt32BE(123, 8);
  const extension = Buffer.alloc(extensionType ? 4 : 0);
  const prefix = Buffer.alloc(extensionType ? 8 : 0);
  if (extensionType) {
    extension.writeUInt16BE(extensionType);
    extension.writeUInt16BE(prefix.length / 4, 2);
  }
  const padding = Buffer.alloc(paddingSize, paddingSize);
  const header = Buffer.concat([base, extension]);
  const body = Buffer.concat([prefix, media, padding]);
  return sealRtp(key, header, body, sequence);
}

test.each([
  [0xa0, 0, 32],
  [0xa0, 0, 0],
  [0xb0, 0xbede, 0],
  [0xb0, 0xbede, 24],
  // The last byte claims eight padding bytes but just six follow the extension.
  [0xb0, 0x1000, 0, Buffer.from([0, 0, 0, 0, 0, 8])],
  [0xb1, 0x1000, 8],
  [0x90, 0xbede, 0],
  [0x80, 0, 0],
])(
  "RTP flags %i and extension %i skip empty media but preserve the next padded packet",
  (flags, extension, padding, emptyBody = Buffer.alloc(0)) => {
    const dave = { decrypt: jest.fn((data) => data) };
    const connection = new EventEmitter();
    connection.state = {
      status: VoiceConnectionStatus.Ready,
      networking: { state: { code: NetworkingStatusCode.Ready, dave } },
    };
    const receiver = new VoiceReceiver(connection);
    const stream = receiver.subscribe("speaker");
    const empty = jest.fn();
    stream.on("rtpNonMedia", empty);
    const receive = (bytes, sequence, size = padding) =>
      receiver.parsePacket(
        packetWithPadding(flags, extension, bytes, size, sequence),
        "aead_aes256_gcm_rtpsize",
        Buffer.alloc(12),
        Buffer.alloc(32, 1),
        "speaker",
      );
    try {
      expect(receive(emptyBody, 1)).toBeNull();
      expect(empty.mock.calls).toEqual([[]]);
      expect(dave.decrypt).not.toHaveBeenCalled();
      const media = Buffer.from([0xf8, 0xff, 0xfe]);
      const validPadding = flags & 32 ? padding || 1 : 0;
      expect(receive(media, 2, validPadding)).toEqual(media);
      expect(dave.decrypt).toHaveBeenCalledTimes(1);
      expect(empty).toHaveBeenCalledTimes(1);
    } finally {
      stream.destroy();
    }
  },
);

test("XChaCha20 authenticates voice packets with the installed sodium module", async () => {
  await sodium.ready;
  const receiver = new VoiceReceiver(new EventEmitter());
  const key = Buffer.alloc(32, 1);
  const nonce = Buffer.alloc(24);
  nonce.writeUInt32BE(7);
  const header = Buffer.alloc(12);
  header[0] = 0x80;
  header[1] = 0x78;
  const media = Buffer.from([0xf8, 0xff, 0xfe]);
  const encrypted = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    media,
    header,
    null,
    nonce,
    key,
  );
  const packet = Buffer.concat([header, encrypted, nonce.subarray(0, 4)]);
  const decrypt = () =>
    receiver.decrypt(
      packet,
      "aead_xchacha20_poly1305_rtpsize",
      Buffer.alloc(24),
      key,
    );
  expect(decrypt()).toEqual(media);
  packet[1] ^= 1;
  expect(decrypt).toThrow();
});

test.each([false, true])(
  "an empty UDP packet keeps the speaker subscribed for the next decode (truncated first: %s)",
  async (truncated) => {
    const connection = new EventEmitter();
    connection.state = {
      status: VoiceConnectionStatus.Ready,
      networking: { state: { code: NetworkingStatusCode.Ready } },
    };
    const receiver = new VoiceReceiver(connection);
    receiver.connectionData = {
      encryptionMode: "aead_aes256_gcm_rtpsize",
      nonceBuffer: Buffer.alloc(12),
      secretKey: Buffer.alloc(32, 1),
    };
    receiver.ssrcMap.update({ userId: "speaker", audioSSRC: 123 });
    const stream = receiver.subscribe("speaker");
    const decoder = new prism.opus.Decoder({
      rate: 48000,
      channels: 2,
      frameSize: 960,
    });
    const empty = jest.fn();
    const error = jest.fn();
    const decoded = jest.fn();
    stream.on("rtpNonMedia", empty);
    stream.on("error", error);
    decoder.on("data", decoded);
    decoder.on("error", error);
    stream.pipe(decoder);
    try {
      const packet = packetWithPadding(0xb1, 0x1000, Buffer.alloc(0), 8, 1);
      if (truncated) receiver.onUdpMessage(packet.subarray(0, 39));
      receiver.onUdpMessage(packet);
      const media = Buffer.from([0xf8, 0xff, 0xfe]);
      receiver.onUdpMessage(packetWithPadding(0xa0, 0, media, 8, 2));
      await setImmediate();
      expect(error).not.toHaveBeenCalled();
      expect(stream.destroyed).toBe(false);
      expect(empty.mock.calls).toEqual([[]]);
      expect(decoded).toHaveBeenCalledTimes(1);
    } finally {
      stream.destroy();
      decoder.destroy();
    }
  },
);
