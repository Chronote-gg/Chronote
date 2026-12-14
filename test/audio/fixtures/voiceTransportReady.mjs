import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
import process from "node:process";
import { setImmediate } from "node:timers/promises";
import sodium from "libsodium-wrappers";

const XCHACHA = "aead_xchacha20_poly1305_rtpsize";
const AES = "aead_aes256_gcm_rtpsize";

function startHandshake(voice, mode) {
  class Offline extends voice.Networking {
    createWebSocket() {
      return Object.assign(new EventEmitter(), {
        destroy() {},
        sent: [],
        sendPacket(packet) {
          this.sent.push(packet.d.data.mode);
        },
      });
    }
  }
  const network = new Offline({ endpoint: "unused.invalid" }, {});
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
  assert.deepEqual(decrypt(), media);
  packet[1] ^= 1;
  assert.throws(decrypt);
}

async function exercise(voice, stall) {
  const udp = voice.VoiceUDPSocket.prototype;
  udp.send = () => {};
  udp.performIPDiscovery = async () => ({ ip: "127.0.0.1", port: 1 });
  const encrypted = startHandshake(voice, XCHACHA);
  const aes = startHandshake(voice, AES);
  const abandoned = startHandshake(voice, XCHACHA);
  const abandonedSocket = abandoned.state.ws;
  try {
    await setImmediate();
    assert.deepEqual(aes.state.ws.sent, [AES]);
    assert.deepEqual(encrypted.state.ws.sent, []);
    abandoned.destroy();
    const result = once(encrypted, stall ? "error" : "stateChange", {
      signal: AbortSignal.timeout(8000),
    });
    const [event] = await result;
    await setImmediate();
    assert.deepEqual(abandonedSocket.sent, []);
    if (stall) {
      assert.match(event.message, /no valid encryption package/i);
      assert.deepEqual(encrypted.state.ws.sent, []);
      return "unavailable";
    }
    assert.deepEqual(encrypted.state.ws.sent, [XCHACHA]);
    checkFirstPacket(voice.VoiceReceiver);
    return "authenticated";
  } finally {
    encrypted.destroy();
    aes.destroy();
    abandoned.destroy();
  }
}

// Use each published entry point under Node's real dynamic import loader.
await sodium.ready;
const gate = Promise.withResolvers();
sodium.ready = gate.promise;
const cjs = createRequire(import.meta.url)("@discordjs/voice");
const esm = await import("@discordjs/voice");
const stall = process.argv[2] === "stall";
const result = Promise.all([cjs, esm].map((voice) => exercise(voice, stall)));
await setImmediate();
if (!stall) gate.resolve();
console.log(JSON.stringify(await result));
