/** @jest-environment node */

import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import process from "node:process";
import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { expect, jest, test } from "@jest/globals";
import {
  DAVESession,
  EndBehaviorType,
  NetworkingStatusCode,
  VoiceConnectionStatus,
  VoiceReceiver,
} from "@discordjs/voice";
import { OpusDiagnosticDecoder } from "../../src/utils/opusDiagnosticDecoder";
import Davey from "@snazzah/davey";
import { generatedOpus } from "./fixtures/generatedOpus.mjs";
import { connectVoiceSender } from "./fixtures/voiceTransport.mjs";
import { createExternalSender } from "./fixtures/daveExternalSender.mjs";

const ALICE = "100";
const BOB = "200";
const CHANNEL = "300";

function createMembers(bobOptions = {}) {
  const external = createExternalSender(CHANNEL);
  const alice = new DAVESession(1, ALICE, CHANNEL, {});
  const bob = new DAVESession(1, BOB, CHANNEL, bobOptions);
  for (const member of [alice, bob]) {
    member.reinit("initial");
    member.setExternalSender(external.package);
  }
  return { alice, bob, external };
}

function prepareWelcome(alice, bob, external, transitionId, guests = []) {
  const members = [bob, ...guests];
  const { commit, welcome } = alice.session.processProposals(
    Davey.ProposalsOperationType.APPEND,
    external.add(
      ...members.map((member) => member.session.getSerializedKeyPackage()),
    ),
    members.map((member) => member.userId),
  );
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16BE(transitionId);
  expect(alice.processCommit(Buffer.concat([prefix, commit]))).toEqual({
    transitionId,
    success: true,
  });
  if (transitionId !== 0) {
    expect(alice.executeTransition(transitionId)).toBe(true);
  }
  return Buffer.concat([prefix, welcome]);
}

test("authenticates remote media after delayed initial welcome and again after native reset", () => {
  const { alice, bob, external } = createMembers();
  const opus = generatedOpus();
  try {
    for (const transitionId of [1, 2]) {
      if (transitionId === 2) {
        alice.prepareEpoch({ epoch: 1, protocol_version: 1 });
        bob.prepareEpoch({ epoch: 1, protocol_version: 1 });
      }
      const welcome = prepareWelcome(alice, bob, external, transitionId);
      const ciphertext = alice.session.encryptOpus(opus);
      expect(ciphertext.equals(opus)).toBe(false);
      // The joining member has not received its real welcome yet.
      expect(bob.session.ready).toBe(false);
      expect(bob.processWelcome(welcome)).toEqual({
        transitionId,
        success: true,
      });
      expect(bob.executeTransition(transitionId)).toBe(true);
      expect(bob.session.ready).toBe(true);
      expect(bob.session.getEpochAuthenticator()).toEqual(
        alice.session.getEpochAuthenticator(),
      );
      expect(bob.session.getUserIds().sort()).toEqual([ALICE, BOB]);
      bob.session.setPassthroughMode(false, 0);
      expect(bob.decrypt(ciphertext, ALICE)).toEqual(opus);
      expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
        attempts: 1,
        successes: 1,
        failures: 0,
        passthroughs: 0,
      });
      const reverse = bob.session.encryptOpus(opus);
      expect(alice.decrypt(reverse, BOB)).toEqual(opus);
      expect(alice.session.getDecryptionStats(BOB)).toMatchObject({
        attempts: 1,
        successes: 1,
        failures: 0,
        passthroughs: 0,
      });
    }
  } finally {
    alice.destroy();
    bob.destroy();
  }
});

test("rejects an external Add whose signature was changed", () => {
  const { alice, bob, external } = createMembers();
  try {
    const proposal = external.add(bob.session.getSerializedKeyPackage());
    proposal[proposal.length - 1] ^= 1;
    expect(() =>
      alice.session.processProposals(
        Davey.ProposalsOperationType.APPEND,
        proposal,
        [BOB],
      ),
    ).toThrow();
    expect(alice.session.ready).toBe(false);
    expect(bob.session.ready).toBe(false);
  } finally {
    alice.destroy();
    bob.destroy();
  }
});

test("rejects altered authenticated media rather than returning it as plaintext", () => {
  const { alice, bob, external } = createMembers();
  try {
    expect(
      bob.processWelcome(prepareWelcome(alice, bob, external, 1)).success,
    ).toBe(true);
    const ciphertext = damagedAudio(alice, generatedOpus());
    expect(bob.decrypt(ciphertext, ALICE)).toBeNull();
    expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
      attempts: 1,
      successes: 0,
      failures: 1,
      passthroughs: 0,
    });
  } finally {
    alice.destroy();
    bob.destroy();
  }
});

function createReceiver(dave) {
  const connection = new EventEmitter();
  connection.state = {
    status: VoiceConnectionStatus.Ready,
    networking: { state: { code: NetworkingStatusCode.Ready, dave } },
  };
  const receiver = new VoiceReceiver(connection);
  const feed = connectVoiceSender(receiver, ALICE);
  return { receiver, connection, feed };
}

test("a burst rejected before key authentication preserves the following encrypted audio", () => {
  const { alice, bob, external } = createMembers();
  const { receiver, feed } = createReceiver(bob);
  const stream = receiver.subscribe(ALICE);
  const dropped = jest.fn();
  const pending = jest.fn();
  stream.on("daveDecryptDrop", dropped);
  stream.on("davePendingInput", pending);
  try {
    expect(
      bob.processWelcome(prepareWelcome(alice, bob, external, 0)).success,
    ).toBe(true);
    bob.session.setPassthroughMode(false, 0);
    const opus = generatedOpus();
    const reset = bob.resetDiagnostics;
    feed(alice.session.encryptOpus(opus));
    expect(stream.read()?.equals(opus)).toBe(true);

    for (let n = 0; n < 52; n++) feed(opus);
    expect(bob.resetDiagnostics).toBe(reset);
    expect(stream.read()).toBeNull();
    expect(dropped).toHaveBeenCalledTimes(52);
    expect(
      dropped.mock.calls.every(
        ([, reason, state]) =>
          reason === "passthroughDisabled" && !state.daveDecryptReset,
      ),
    ).toBe(true);
    expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 52,
      passthroughs: 0,
    });
    for (let n = 0; n < 50; n++) {
      feed(alice.session.encryptOpus(opus));
      const received = stream.read();
      expect(received?.equals(opus)).toBe(true);
      expect(
        !!receiver.packetDiagnostics.get(received)
          .daveAuthenticatedReadyStreakBreak,
      ).toBe(n === 0);
    }
    expect(pending).not.toHaveBeenCalled();
  } finally {
    stream.destroy();
    alice.destroy();
    bob.destroy();
  }
});

test("sustained frame rejections preserve another speaker until a signaled transition", () => {
  const { alice, bob, external } = createMembers();
  const guest = new DAVESession(1, "400", CHANNEL, {});
  jest.useFakeTimers();
  try {
    guest.reinit("initial");
    guest.setExternalSender(external.package);
    const welcome = prepareWelcome(alice, bob, external, 1, [guest]);
    for (const member of [bob, guest]) {
      expect(member.processWelcome(welcome).success).toBe(true);
      expect(member.executeTransition(1)).toBe(true);
      member.session.setPassthroughMode(false, 0);
    }

    const opus = generatedOpus();
    const reset = bob.resetDiagnostics;
    for (let frame = 0; frame < 400; frame++) {
      expect(bob.decrypt(opus, ALICE)).toBeNull();
      jest.advanceTimersByTime(20);
    }
    expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
      failures: 400,
      attempts: 0,
      passthroughs: 0,
    });
    expect(bob.resetDiagnostics).toBe(reset);
    expect(bob.protocolVersion).toBe(1);
    for (let frame = 0; frame < 50; frame++) {
      const encrypted = guest.session.encryptOpus(opus);
      expect(bob.decrypt(encrypted, guest.userId)).toEqual(opus);
    }
    expect(bob.session.getDecryptionStats(guest.userId)).toMatchObject({
      successes: 50,
      passthroughs: 0,
    });

    expect(
      bob.prepareTransition({ transition_id: 2, protocol_version: 0 }),
    ).toBe(true);
    expect(bob.executeTransition(2)).toBe(true);
    expect(bob.protocolVersion).toBe(0);
    expect(bob.decrypt(opus, ALICE)).toEqual(opus);
  } finally {
    jest.useRealTimers();
    guest.destroy();
    alice.destroy();
    bob.destroy();
  }
});

function damagedAudio(sender, opus) {
  const encrypted = sender.session.encryptOpus(opus);
  encrypted[0] ^= 1;
  return encrypted;
}

test("only failed authentication advances recovery after an initial welcome", () => {
  const { alice, bob, external } = createMembers({
    decryptionFailureTolerance: 1,
  });
  const invalidation = jest.fn();
  const { receiver, feed } = createReceiver(bob);
  const stream = receiver.subscribe(ALICE);
  const onDrop = jest.fn();
  const onPending = jest.fn();
  stream.on("daveDecryptDrop", onDrop);
  stream.on("davePendingInput", onPending);
  bob.on("invalidateTransition", invalidation);
  try {
    expect(bob.processWelcome(prepareWelcome(alice, bob, external, 0))).toEqual(
      { transitionId: 0, success: true },
    );
    expect(bob.session.ready).toBe(true);
    bob.session.setPassthroughMode(false, 0);

    const opus = generatedOpus();
    feed(damagedAudio(alice, opus));
    feed(opus);
    expect(invalidation).not.toHaveBeenCalled();
    feed(damagedAudio(alice, opus));
    expect(
      onDrop.mock.calls.map(([, reason, state]) => [reason, state]),
    ).toEqual([
      ["cryptorRejected", { networkingCode: 4, daveDecryptReset: false }],
      ["passthroughDisabled", { networkingCode: 4, daveDecryptReset: false }],
      ["cryptorRejected", { networkingCode: 4, daveDecryptReset: true }],
    ]);
    feed(alice.session.encryptOpus(opus));
    expect(onPending).toHaveBeenCalledWith(
      expect.objectContaining({ daveResetReason: "decrypt-failures" }),
      bob.resetDiagnostics,
      expect.any(Object),
    );

    expect(invalidation).toHaveBeenCalledTimes(1);
    expect(invalidation).toHaveBeenCalledWith(0, bob.resetDiagnostics);
    expect(bob.resetDiagnostics.reason).toBe("decrypt-failures");
    expect(bob.session.ready).toBe(false);

    alice.prepareEpoch({ epoch: 1, protocol_version: 1 });
    expect(
      bob.processWelcome(prepareWelcome(alice, bob, external, 1)).success,
    ).toBe(true);
    expect(bob.executeTransition(1)).toBe(true);
    expect(bob.decrypt(alice.session.encryptOpus(opus), ALICE)).toEqual(opus);
  } finally {
    stream.destroy();
    alice.destroy();
    bob.destroy();
  }
});

test("authenticated audio during voice resume clears the deferred failure streak", () => {
  const { alice, bob, external } = createMembers({
    decryptionFailureTolerance: 1,
  });
  const { connection, receiver, feed } = createReceiver(bob);
  const stream = receiver.subscribe(ALICE);
  const onDrop = jest.fn();
  stream.on("daveDecryptDrop", onDrop);
  const opus = generatedOpus();
  try {
    const welcome = prepareWelcome(alice, bob, external, 0);
    expect(bob.processWelcome(welcome).success).toBe(true);
    bob.session.setPassthroughMode(false, 0);
    const reset = bob.resetDiagnostics;
    connection.state.status = VoiceConnectionStatus.Connecting;
    connection.state.networking.state.code = NetworkingStatusCode.Resuming;

    feed(damagedAudio(alice, opus));
    feed(damagedAudio(alice, opus));
    expect(stream.read()).toBeNull();
    expect(onDrop.mock.calls.map(([, , state]) => state)).toEqual(
      Array(2).fill({ networkingCode: 5, daveDecryptReset: false }),
    );
    feed(alice.session.encryptOpus(opus));
    const duringResume = stream.read();
    expect(duringResume?.equals(opus)).toBe(true);
    expect(
      receiver.packetDiagnostics.get(duringResume)
        .daveAuthenticatedReadyStreakBreak,
    ).toBeUndefined();

    connection.state.status = VoiceConnectionStatus.Ready;
    connection.state.networking.state.code = NetworkingStatusCode.Ready;
    feed(damagedAudio(alice, opus));
    expect(bob.session.ready).toBe(true);
    expect(bob.resetDiagnostics).toBe(reset);
    feed(alice.session.encryptOpus(opus));
    const afterReadyDrop = stream.read();
    expect(afterReadyDrop?.equals(opus)).toBe(true);
    expect(
      receiver.packetDiagnostics.get(afterReadyDrop)
        .daveAuthenticatedReadyStreakBreak,
    ).toBe(true);
    feed(alice.session.encryptOpus(opus));
    expect(
      receiver.packetDiagnostics.get(stream.read())
        .daveAuthenticatedReadyStreakBreak,
    ).toBeUndefined();
  } finally {
    stream.destroy();
    alice.destroy();
    bob.destroy();
  }
});

test("classifies genuine native failures after voice becomes ready", () => {
  const { alice, bob, external } = createMembers();
  const opus = generatedOpus();
  const { receiver } = createReceiver(bob);
  const known = receiver.subscribe(ALICE);
  const outsideGroup = "400";
  const unknown = receiver.subscribe(outsideGroup);
  const onKnownDrop = jest.fn();
  const onUnknownDrop = jest.fn();
  known.on("daveDecryptDrop", onKnownDrop);
  unknown.on("daveDecryptDrop", onUnknownDrop);
  try {
    expect(
      bob.processWelcome(prepareWelcome(alice, bob, external, 0)).success,
    ).toBe(true);
    expect(bob.session.ready).toBe(true);
    bob.session.setPassthroughMode(false, 0);
    receiver.decrypt = () => opus;

    expect(
      receiver.parsePacket(Buffer.alloc(16), "unused", null, null, ALICE),
    ).toBeNull();
    expect(onKnownDrop).toHaveBeenCalledWith(undefined, "passthroughDisabled", {
      networkingCode: 4,
      daveDecryptReset: false,
    });
    expect(
      receiver.parsePacket(
        Buffer.alloc(16),
        "unused",
        null,
        null,
        outsideGroup,
      ),
    ).toBeNull();
    expect(onUnknownDrop).toHaveBeenCalledWith(undefined, "noDecryptor", {
      networkingCode: 4,
      daveDecryptReset: false,
    });
  } finally {
    known.destroy();
    unknown.destroy();
    alice.destroy();
    bob.destroy();
  }
});

test("the same decoder handles plaintext before welcome and authenticated Opus after welcome", async () => {
  const { alice, bob, external } = createMembers();
  const opus = generatedOpus();
  const { receiver, feed } = createReceiver(bob);
  const stream = receiver.subscribe(ALICE, {
    end: { behavior: EndBehaviorType.Manual },
  });
  const decoder = new OpusDiagnosticDecoder(receiver, {
    rate: 48000,
    channels: 2,
    frameSize: 960,
  });
  const received = [];
  const pendingLosses = [];
  stream.on("davePendingInput", (diagnostics, reset) =>
    pendingLosses.push({ diagnostics, reset }),
  );
  let decoded = 0;
  const errors = [];
  stream.on("data", (packet) =>
    received.push(receiver.packetDiagnostics.get(packet).daveDecryptDecision),
  );
  decoder.on("data", () => decoded++);
  decoder.on("error", (error) => errors.push(error));
  stream.pipe(decoder);
  try {
    feed(opus);
    await setImmediate();
    expect(decoded).toBe(1);
    const welcome = prepareWelcome(alice, bob, external, 1);
    expect(bob.session.ready).toBe(false);
    feed(alice.session.encryptOpus(opus));
    await setImmediate();
    expect(decoded).toBe(1);
    expect(pendingLosses).toEqual([
      {
        diagnostics: expect.objectContaining({
          daveReady: false,
          daveDecryptDecision: "not-ready",
          daveResetReason: "initial",
          networkingCode: 4,
        }),
        reset: bob.resetDiagnostics,
      },
    ]);
    expect(errors).toEqual([]);
    expect(stream.destroyed).toBe(false);
    expect(decoder.destroyed).toBe(false);
    expect(bob.processWelcome(welcome).success).toBe(true);
    feed(alice.session.encryptOpus(opus));
    await setImmediate();
    expect(received).toEqual(["not-ready", "native-decrypt-returned"]);
    expect(decoded).toBe(2);
    expect(errors).toEqual([]);
    expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
      successes: 1,
      passthroughs: 0,
    });

    alice.prepareEpoch({ epoch: 1, protocol_version: 1 });
    bob.prepareEpoch({ epoch: 1, protocol_version: 1 });
    const newWelcome = prepareWelcome(alice, bob, external, 2);
    const encrypted = alice.session.encryptOpus(opus);
    feed(encrypted);
    await setImmediate();
    expect(decoded).toBe(2);
    expect(pendingLosses).toHaveLength(2);
    expect(pendingLosses[1].diagnostics).toMatchObject({
      daveReady: false,
      daveResetReason: "epoch-1",
    });
    expect(pendingLosses[1].reset).toBe(bob.resetDiagnostics);
    expect(pendingLosses[1].reset).not.toBe(pendingLosses[0].reset);

    expect(bob.processWelcome(newWelcome).success).toBe(true);
    expect(bob.executeTransition(2)).toBe(true);
    feed(encrypted);
    await setImmediate();
    expect(decoded).toBe(3);
    expect(errors).toEqual([]);
  } finally {
    stream.destroy();
    decoder.destroy();
    alice.destroy();
    bob.destroy();
  }
});

async function measureStartup({ subscribeAfterWelcome, welcomeArrives }) {
  const { alice, bob, external } = createMembers();
  const opus = generatedOpus();
  const { receiver, feed } = createReceiver(bob);
  let stream;
  let decoder;
  const decodedAt = [];
  const pendingLossesAt = [];
  const errors = [];
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  let subscribedAt;
  function subscribe() {
    subscribedAt = elapsed();
    stream = receiver.subscribe(ALICE, {
      end: { behavior: EndBehaviorType.Manual },
    });
    decoder = new OpusDiagnosticDecoder(receiver, {
      rate: 48000,
      channels: 2,
      frameSize: 960,
    });
    stream.on("davePendingInput", () => pendingLossesAt.push(elapsed()));
    decoder.on("data", () => decodedAt.push(elapsed()));
    decoder.on("error", (error) => errors.push(error));
    stream.pipe(decoder);
  }
  try {
    if (!subscribeAfterWelcome) subscribe();
    await setImmediate();
    const welcome = prepareWelcome(alice, bob, external, 0);
    setTimeout(() => feed(opus), 20);
    for (const at of [40, 60]) {
      setTimeout(() => {
        expect(bob.session.ready).toBe(false);
        feed(alice.session.encryptOpus(opus));
      }, at);
    }
    let readyAt;
    if (welcomeArrives) {
      setTimeout(() => {
        expect(bob.processWelcome(welcome).success).toBe(true);
        expect(bob.session.ready).toBe(true);
        readyAt = elapsed();
        if (subscribeAfterWelcome) subscribe();
      }, 70);
      setTimeout(() => feed(alice.session.encryptOpus(opus)), 80);
    }
    const end = new Promise((resolve) => setTimeout(resolve, 100));
    await jest.advanceTimersByTimeAsync(100);
    await end;
    expect(errors).toEqual([]);
    if (stream) expect(stream.destroyed).toBe(false);
    if (decoder) expect(decoder.destroyed).toBe(false);
    if (welcomeArrives) {
      expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
        successes: 1,
        passthroughs: 0,
      });
    }
    return { subscribedAt, readyAt, decodedAt, pendingLossesAt };
  } finally {
    stream?.destroy();
    decoder?.destroy();
    alice.destroy();
    bob.destroy();
  }
}

test("waiting before subscribing loses early Opus without making encrypted audio capturable sooner", async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
  try {
    for (let start = 0; start < 3; start++) {
      expect(
        await measureStartup({
          subscribeAfterWelcome: false,
          welcomeArrives: true,
        }),
      ).toEqual({
        subscribedAt: 0,
        readyAt: 70,
        decodedAt: [20, 80],
        pendingLossesAt: [40, 60],
      });
      expect(
        await measureStartup({
          subscribeAfterWelcome: true,
          welcomeArrives: true,
        }),
      ).toEqual({
        subscribedAt: 70,
        readyAt: 70,
        decodedAt: [80],
        pendingLossesAt: [],
      });
    }
    expect(
      await measureStartup({
        subscribeAfterWelcome: false,
        welcomeArrives: false,
      }),
    ).toEqual({
      subscribedAt: 0,
      readyAt: undefined,
      decodedAt: [20],
      pendingLossesAt: [40, 60],
    });
    expect(
      await measureStartup({
        subscribeAfterWelcome: true,
        welcomeArrives: false,
      }),
    ).toEqual({
      subscribedAt: undefined,
      readyAt: undefined,
      decodedAt: [],
      pendingLossesAt: [],
    });
  } finally {
    jest.useRealTimers();
  }
});

// These protocol-invalid vectors expose the pinned native parser disagreement.
// They are investigative gate tests, not permission to adopt native's wider rules.
function malformedFrame(nonceAndRanges) {
  return Buffer.concat([
    Buffer.alloc(12),
    Buffer.from(nonceAndRanges),
    Buffer.from([11 + nonceAndRanges.length, 0xfa, 0xfa]),
  ]);
}

test.each([
  ["nonce exceeds u32", malformedFrame([0x80, 0x80, 0x80, 0x80, 0x10])],
  [
    "nonce encoding exceeds u64",
    malformedFrame([
      0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0,
    ]),
  ],
  ["duplicate empty ranges", malformedFrame([0, 0, 0, 0, 0])],
  ["overlapping ranges", malformedFrame([0, 0, 2, 1, 1])],
  ["range exceeds entire frame", malformedFrame([0, 99, 1])],
  ["incomplete range pair", malformedFrame([0, 1])],
  ["incomplete nonce", malformedFrame([0x80])],
  [
    "supplemental data fills the entire frame",
    Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 0xfa, 0xfa]),
  ],
  [
    "range extends into supplemental data",
    Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 1, 14, 0xfa, 0xfa]),
  ],
])(
  "protocol-invalid %s must pass through as non-protocol data",
  (name, frame) => {
    const { alice, bob, external } = createMembers();
    try {
      expect(
        bob.processWelcome(prepareWelcome(alice, bob, external, 1)).success,
      ).toBe(true);
      bob.session.setPassthroughMode(true);
      let unchanged = false;
      try {
        unchanged = bob.session
          .decrypt(ALICE, Davey.MediaType.AUDIO, frame)
          .equals(frame);
      } catch {
        // Keep native messages and input bytes out of the assertion output.
      }
      const stats = bob.session.getDecryptionStats(ALICE);
      expect({
        unchanged,
        attempts: stats.attempts,
        passthroughs: stats.passthroughs,
      }).toEqual({
        unchanged: true,
        attempts: 0,
        passthroughs: 1,
      });
    } finally {
      alice.destroy();
      bob.destroy();
    }
  },
);

test("CJS and ESM wrappers authenticate real two-member activation with passthrough disabled", () => {
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const esm = await import(process.env.CHRONOTE_TEST_VOICE ? pathToFileURL(process.env.CHRONOTE_TEST_VOICE.replace('index.js', 'index.mjs')).href : '@discordjs/voice');
    import Davey from '@snazzah/davey';
    import prism from 'prism-media';
    import { createExternalSender } from './test/audio/fixtures/daveExternalSender.mjs';
    const cjs = createRequire(import.meta.url)('@discordjs/voice');
    const results = [];
    const options = { rate: 48000, channels: 2, frameSize: 960 };
    const encoder = new prism.opus.Encoder(options);
    const opus = encoder._encode(Buffer.alloc(3840));
    encoder.destroy();
    for (const voice of [cjs, esm]) {
      const external = createExternalSender('300');
      const alice = new voice.DAVESession(1, '100', '300', {});
      const bob = new voice.DAVESession(1, '200', '300', {});
      try {
        for (const member of [alice, bob]) {
          member.reinit('initial');
          member.setExternalSender(external.package);
        }
        const { commit, welcome } = alice.session.processProposals(
          Davey.ProposalsOperationType.APPEND, external.add(bob.session.getSerializedKeyPackage()), ['200']);
        const committed = alice.processCommit(Buffer.concat([Buffer.from([0,1]), commit])).success;
        const ciphertext = alice.session.encryptOpus(opus);
        const delayed = !bob.session.ready;
        const pendingRejected = bob.decrypt(ciphertext, '100') === null;
        const pendingPlaintext = bob.decrypt(opus, '100').equals(opus);
        const joined = bob.processWelcome(Buffer.concat([Buffer.from([0,1]), welcome])).success;
        const activated = bob.executeTransition(1);
        bob.session.setPassthroughMode(false, 0);
        const drop = { networkingCode: 4 };
        for (let i = 0; i < 51; i++) bob.decrypt(opus, '100');
        bob.decrypt(opus, '100', drop);
        const recovered = { networkingCode: 4 };
        const plaintext = bob.decrypt(ciphertext, '100', recovered);
        const decoder = new prism.opus.Decoder(options);
        const decoded = decoder._decode(plaintext).length > 0;
        decoder.destroy();
        const stats = bob.session.getDecryptionStats('100');
        results.push({ committed, delayed, joined, decoded, pendingRejected, pendingPlaintext,
          matched: plaintext.equals(opus), authenticated: stats.successes === 1 && stats.passthroughs === 0,
          authStreakBreak: activated && recovered.daveAuthenticatedReadyStreakBreak === true,
          sameEpoch: alice.session.getEpochAuthenticator().equals(bob.session.getEpochAuthenticator()) });
      } finally { alice.destroy(); bob.destroy(); }
    }
    console.log(JSON.stringify(results));
  `,
    ],
    { encoding: "utf8" },
  );
  expect(JSON.parse(output)).toEqual(
    Array(2).fill({
      committed: true,
      pendingRejected: true,
      pendingPlaintext: true,
      delayed: true,
      joined: true,
      decoded: true,
      matched: true,
      authenticated: true,
      authStreakBreak: true,
      sameEpoch: true,
    }),
  );
});

test("unready native receive preserves plaintext, rejects ciphertext, then authenticates it after welcome", () => {
  const { alice, bob, external } = createMembers();
  try {
    const opus = generatedOpus();
    const welcome = prepareWelcome(alice, bob, external, 1);
    const encrypted = alice.session.encryptOpus(opus);
    expect(bob.session.ready).toBe(false);
    expect(bob.session.decrypt(ALICE, Davey.MediaType.AUDIO, opus)).toEqual(
      opus,
    );
    expect(() =>
      bob.session.decrypt(ALICE, Davey.MediaType.AUDIO, encrypted),
    ).toThrow();
    expect(bob.processWelcome(welcome).success).toBe(true);
    expect(bob.decrypt(encrypted, ALICE)).toEqual(opus);
    expect(bob.session.getDecryptionStats(ALICE)).toMatchObject({
      successes: 1,
      passthroughs: 0,
    });
  } finally {
    alice.destroy();
    bob.destroy();
  }
});
