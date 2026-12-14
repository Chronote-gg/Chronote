/** @jest-environment node */

import { Buffer } from "node:buffer";
import { EventEmitter, once } from "node:events";
import { setImmediate } from "node:timers/promises";
import { expect, jest, test } from "@jest/globals";
import sodium from "libsodium-wrappers";

const XCHACHA = "aead_xchacha20_poly1305_rtpsize";
const AES = "aead_aes256_gcm_rtpsize";

function startHandshake(voice, mode) {
  const network = new voice.Networking({ endpoint: "unused.invalid" }, {});
  network.state = {
    ...network.state,
    code: voice.NetworkingStatusCode.Identifying,
  };
  network.onWsPacket({
    op: 2, // VoiceOpcodes.Ready
    d: { modes: [mode], ip: "127.0.0.1", port: 1, ssrc: 123 },
  });
  return network;
}

function checkFirstPacket(VoiceReceiver) {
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
    receiver.decrypt(packet, XCHACHA, Buffer.alloc(24), key);
  expect(decrypt()).toEqual(media);
  packet[1] ^= 1;
  expect(decrypt).toThrow();
}

test("only XChaCha20 waits for sodium before selecting the voice protocol", async () => {
  await sodium.ready;
  const gate = Promise.withResolvers();
  jest.replaceProperty(sodium, "ready", gate.promise);
  const networks = [];
  try {
    // Load the receiver with its actual provider deliberately held at startup.
    const voice = await import("@discordjs/voice");
    jest
      .spyOn(voice.Networking.prototype, "createWebSocket")
      .mockImplementation(() =>
        Object.assign(new EventEmitter(), {
          destroy() {},
          sendPacket: jest.fn(),
        }),
      );
    const udp = voice.VoiceUDPSocket.prototype;
    jest.spyOn(udp, "send").mockImplementation(() => {});
    jest
      .spyOn(udp, "performIPDiscovery")
      .mockResolvedValue({ ip: "127.0.0.1", port: 1 });

    const encrypted = startHandshake(voice, XCHACHA);
    networks.push(encrypted);
    const aes = startHandshake(voice, AES);
    networks.push(aes);
    const abandoned = startHandshake(voice, XCHACHA);
    networks.push(abandoned);
    const abandonedSend = abandoned.state.ws.sendPacket;
    await setImmediate();
    expect(aes.state.ws.sendPacket.mock.calls[0][0].d.data.mode).toBe(AES);
    expect(encrypted.state.ws.sendPacket).not.toHaveBeenCalled();
    abandoned.destroy();
    const selection = once(encrypted, "stateChange", {
      signal: AbortSignal.timeout(5000),
    });
    gate.resolve();
    await selection;
    expect(encrypted.state.ws.sendPacket).toHaveBeenCalledTimes(1);
    expect(encrypted.state.ws.sendPacket.mock.calls[0][0].d.data.mode).toBe(
      XCHACHA,
    );
    expect(abandonedSend).not.toHaveBeenCalled();
    checkFirstPacket(voice.VoiceReceiver);
  } finally {
    gate.resolve();
    for (const network of networks) network.destroy();
    await setImmediate();
    jest.restoreAllMocks();
  }
});
