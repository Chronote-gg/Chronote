import { Buffer } from "node:buffer";
import crypto from "node:crypto";

export function sealRtp(key, header, payload, sequence) {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt32BE(sequence);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(header);
  return Buffer.concat([
    header,
    cipher.update(payload),
    cipher.final(),
    cipher.getAuthTag(),
    nonce.subarray(0, 4),
  ]);
}

export function connectVoiceSender(receiver, userId) {
  const secretKey = crypto.randomBytes(32);
  receiver.connectionData = {
    encryptionMode: "aead_aes256_gcm_rtpsize",
    nonceBuffer: Buffer.alloc(12),
    secretKey,
  };
  receiver.ssrcMap.update({ userId, audioSSRC: 123 });
  const header = Buffer.alloc(12);
  header[0] = 0x80;
  header[1] = 0x78;
  header.writeUInt32BE(123, 8);
  let sequence = 0;
  return (payload) => {
    header.writeUInt16BE(sequence, 2);
    header.writeUInt32BE(sequence * 960, 4);
    receiver.onUdpMessage(sealRtp(secretKey, header, payload, sequence++));
  };
}
