/** @jest-environment node */

import { execFileSync } from "node:child_process";
import process from "node:process";
import { expect, test } from "@jest/globals";

test.each([
  ["ready", "authenticated"],
  ["stall", "unavailable"],
])(
  "CJS and ESM negotiate XChaCha20 only after sodium is available (%s)",
  (scenario, expected) => {
    const output = execFileSync(
      process.execPath,
      ["test/audio/fixtures/voiceTransportReady.mjs", scenario],
      { encoding: "utf8", timeout: 15_000 },
    );
    expect(JSON.parse(output)).toEqual([expected, expected]);
  },
  20_000,
);
