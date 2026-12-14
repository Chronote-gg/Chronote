"use strict";

const { setTimeout: delay } = require("node:timers/promises");

const START = "http://127.0.0.1:3001/internal/connector-start";
const APP = "http://127.0.0.1:3001/health";
const CONNECTOR = "http://127.0.0.1:20241/ready";

async function probe(url, timeoutMs = 2000) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    return false;
  }
}

async function check(mode, request = probe, pause = delay) {
  if (mode === "connector") return request(CONNECTOR);
  // The worker latches the first local connection before accepting recordings.
  // A later connector failure must page without triggering task replacement.
  if (mode === "service") return request(APP, 5000);
  if (mode !== "wait") return false;
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    if (await request(START)) return true;
    await pause(2000);
  }
  return false;
}

if (require.main === module) {
  check(process.argv[2]).then(
    (ready) => process.exit(ready ? 0 : 1),
    () => process.exit(1),
  );
}

module.exports = { check };
