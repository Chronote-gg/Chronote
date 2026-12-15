import { deepStrictEqual } from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const repoRoot = process.cwd();
const isWindows = process.platform === "win32";
const appBinaryPath = path.join(
  repoRoot,
  "apps",
  "desktop",
  "src-tauri",
  "target",
  "debug",
  isWindows ? "chronote-desktop.exe" : "chronote-desktop",
);
const accessToken = "chronote-desktop-smoke-access-token";
const uploadId = "00000000-0000-4000-8000-000000000249";
const meetingGuildId = "personal:desktop-smoke-user";
const channelIdTimestamp = "personal#2026-06-08T12:00:00.000Z";
const expectedUploadSourceIds = ["owner_mic", "system_output"];
const editedDetails = {
  title: "Windows smoke meeting",
  tags: ["audio", "review"],
};
const submittedDetails = [];

function run(command, args, options = {}) {
  const result = spawnSync(
    isWindows ? [command, ...args].join(" ") : command,
    isWindows ? [] : args,
    {
      cwd: repoRoot,
      env: options.env ?? process.env,
      shell: isWindows,
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with ${result.status}`,
    );
  }
}

function killProcessTree(child) {
  if (!child.pid) return;
  if (isWindows) {
    // Stop the owned driver tree even on Windows hosts where taskkill times out.
    const options = { timeout: 15_000, windowsHide: true, encoding: "utf8" };
    const script = [
      "$ErrorActionPreference='Stop'",
      "$driver=Get-Process -Id " + child.pid,
      "if ($driver.Parent.Id -ne " +
        process.pid +
        " -or $driver.Name -ne 'tauri-driver') {throw 'Unexpected process'}",
      "$driver.Kill($true)",
      "if (!$driver.WaitForExit(5000)) { throw 'Driver did not exit' }",
    ].join("; ");
    const stop = spawnSync(
      "pwsh.exe",
      ["-NoProfile", "-NoLogo", "-NonInteractive", "-Command", script],
      options,
    );
    if (stop.status !== 0 && child.exitCode === null) {
      const fallback = spawnSync(
        path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"],
        options,
      );
      if (fallback.status !== 0) {
        child.kill();
        throw new Error(
          "Could not close test WebDriver. " +
            (fallback.error?.message ?? fallback.stderr),
        );
      }
    }
    return;
  }
  child.kill();
}

function buildSmokePath(env) {
  const cargoBin = env.USERPROFILE
    ? path.join(env.USERPROFILE, ".cargo", "bin")
    : env.HOME
      ? path.join(env.HOME, ".cargo", "bin")
      : undefined;
  return [env.CHRONOTE_DESKTOP_WEBDRIVER_DIR, repoRoot, cargoBin, env.PATH]
    .filter(Boolean)
    .join(path.delimiter);
}

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

function serveStudioFixture(body, response, ready) {
  const meeting = {
    id: channelIdTimestamp,
    serverId: meetingGuildId,
    ...editedDetails,
    personal: true,
    status: "complete",
    timestamp: "2026-06-08T12:00:00.000Z",
    duration: 1,
    serverName: "Personal",
    channelId: "personal",
    channelName: "Personal",
    archived: false,
  };
  if (body.kind === "browse") {
    sendJson(response, 200, {
      meetings: ready ? [meeting] : [],
      servers: [],
      nextCursor: null,
    });
    return;
  }
  if (!ready || body.id !== meeting.id || body.serverId !== meeting.serverId) {
    sendJson(response, 404, { error: "meeting_unavailable" });
    return;
  }
  if (body.kind === "detail") {
    sendJson(response, 200, {
      ...meeting,
      notes: "## Synthetic notes\n\nBoth test inputs arrived.",
      attendees: [],
      transcriptEnabled: true,
      audioAvailable: false,
    });
    return;
  }
  if (body.kind === "transcript") {
    sendJson(response, 200, {
      events: [
        {
          id: "sample",
          speaker: "Me",
          time: "00:00",
          type: "voice",
          text: "Synthetic transcript line.",
        },
      ],
    });
    return;
  }
  sendJson(response, 400, { error: "invalid_request" });
}

const allowSubmission = Promise.withResolvers();
function createMockApi() {
  const uploads = new Map();
  const completedSegments = new Map();
  let statusChecks = 0;
  let submits = 0;
  async function recordingRequest(path, request, response) {
    if (path === "session") {
      const body = JSON.parse(
        (await readRequestBody(request)).toString("utf8"),
      );
      sendJson(response, 200, {
        uploadId,
        mediaKind: "audio",
        sources: body.sources.map((source) => ({
          sourceId: source.sourceId,
          kind: source.kind,
          label: source.label,
        })),
      });
      return;
    }

    if (path === "segment-intent") {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const body = JSON.parse(
        (await readRequestBody(request)).toString("utf8"),
      );
      const sourceS3Key = `desktop-smoke/${body.sourceId}-${String(body.sequence).padStart(6, "0")}.wav`;
      sendJson(response, 200, {
        segment: {
          sourceS3Key,
        },
        uploadRequired: true,
        uploadToken: `token-${body.sourceId}-${body.sequence}`,
        expiresAt: Date.now() + 60_000,
        upload: {
          url: `${baseUrl}/mock-upload/${encodeURIComponent(body.sourceId)}/${body.sequence}`,
          fields: {},
        },
      });
      return;
    }

    if (path === "segment-complete") {
      const body = JSON.parse(
        (await readRequestBody(request)).toString("utf8"),
      );
      const segmentId = `${body.sourceId}#${body.sequence}`;
      if (!uploads.has(segmentId)) {
        sendJson(response, 400, {
          error: "missing_upload",
          message: `Segment ${segmentId} was completed before upload.`,
        });
        return;
      }
      completedSegments.set(segmentId, body);
      sendJson(response, 200, {
        segment: {
          sourceS3Key: body.key,
        },
      });
      return;
    }

    if (path === "submit") {
      const { title, tags } = JSON.parse(
        (await readRequestBody(request)).toString("utf8"),
      );
      submittedDetails.push({ title, tags });
      const completedSourceIds = new Set(
        [...completedSegments.values()].map((segment) => segment.sourceId),
      );
      const missingSourceIds = expectedUploadSourceIds.filter(
        (sourceId) => !completedSourceIds.has(sourceId),
      );
      if (missingSourceIds.length > 0) {
        const receivedSegments = [...uploads.keys()];
        const completedSegmentIds = [...completedSegments.keys()];
        const detail = [
          `missing expected upload source(s): ${missingSourceIds.join(", ")}`,
          `received upload segment(s): ${receivedSegments.join(", ") || "none"}`,
          `completed segment(s): ${completedSegmentIds.join(", ") || "none"}`,
        ].join("; ");
        console.error(`Desktop smoke mock rejected submission: ${detail}`);
        sendJson(response, 400, {
          error: "missing_uploads",
          message: `Desktop smoke mock rejected submission: ${detail}`,
        });
        return;
      }
      // Drop the next submission before acknowledging it. The saved manifest
      // must be usable for a retry without capturing either source again.
      if (++submits === 2) {
        response.destroy();
        return;
      }
      if (submits === 1)
        await Promise.race([
          allowSubmission.promise,
          delay(22000, undefined, { ref: false }),
        ]);
      statusChecks = 0;
      sendJson(response, 200, {
        job: {
          uploadId,
          status: "queued",
          errorMessage: null,
          meetingGuildId: null,
          channelIdTimestamp: null,
        },
      });
      return;
    }

    sendJson(response, 404, { error: "not_found" });
  }

  async function receiveAudio(url, request, response) {
    const [, , sourceIdText, sequenceText] = url.pathname.split("/");
    const sourceId = decodeURIComponent(sourceIdText ?? "");
    const sequence = Number.parseInt(sequenceText ?? "", 10);
    uploads.set(`${sourceId}#${sequence}`, await readRequestBody(request));
    response.writeHead(204);
    response.end();
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "POST" && url.pathname.startsWith("/mock-upload/")) {
      await receiveAudio(url, request, response);
      return;
    }

    const expectedAuth = `Bearer ${accessToken}`;
    if (
      url.pathname.startsWith("/api/desktop/") &&
      request.headers.authorization !== expectedAuth
    ) {
      sendJson(response, 401, { error: "unauthorized" });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/desktop/meetings") {
      const body = JSON.parse(
        (await readRequestBody(request)).toString("utf8"),
      );
      serveStudioFixture(body, response, statusChecks >= 2);
      return;
    }

    const prefix = "/api/desktop/recordings/";
    if (request.method === "POST" && url.pathname.startsWith(prefix)) {
      await recordingRequest(
        url.pathname.slice(prefix.length),
        request,
        response,
      );
      return;
    }

    if (
      request.method === "GET" &&
      url.pathname === `/api/desktop/recordings/${uploadId}`
    ) {
      statusChecks += 1;
      sendJson(response, 200, {
        job: {
          uploadId,
          status: statusChecks >= 2 ? "complete" : "processing",
          errorMessage: null,
          meetingGuildId,
          channelIdTimestamp,
        },
      });
      return;
    }

    if (
      request.method === "POST" &&
      url.pathname === "/api/desktop/auth/revoke"
    ) {
      await readRequestBody(request);
      sendJson(response, 200, { ok: true });
      return;
    }

    sendJson(response, 404, { error: "not_found" });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function webdriverRequest(sessionId, method, route, body) {
  const response = await fetch(
    `http://127.0.0.1:4444${route.replace(":sessionId", sessionId ?? "")}`,
    {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    },
  );
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : {};
  if (!response.ok) {
    throw new Error(
      parsed.value?.message ?? text ?? `WebDriver HTTP ${response.status}`,
    );
  }
  return parsed.value;
}

async function startSession(application) {
  const value = await webdriverRequest(null, "POST", "/session", {
    capabilities: {
      alwaysMatch: {
        browserName: "wry",
        "tauri:options": { application },
      },
    },
  });
  return value.sessionId;
}

async function waitForWebDriver(tauriDriver, timeoutMs = 10_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (tauriDriver.exitCode !== null) {
      throw new Error(`tauri-driver exited with code ${tauriDriver.exitCode}`);
    }
    try {
      const response = await fetch("http://127.0.0.1:4444/status");
      if (response.ok) return;
    } catch {
      // Keep polling until tauri-driver binds the WebDriver port.
    }
    await delay(250);
  }
  throw new Error("Timed out waiting for tauri-driver on 127.0.0.1:4444.");
}

async function execute(sessionId, script, args = []) {
  return webdriverRequest(
    sessionId,
    "POST",
    `/session/:sessionId/execute/sync`,
    {
      script,
      args,
    },
  );
}

async function waitFor(sessionId, description, predicate, timeoutMs = 20_000) {
  const startedAt = Date.now();
  let lastValue;
  while (Date.now() - startedAt < timeoutMs) {
    lastValue = await execute(sessionId, "return document.body.innerText;");
    if (predicate(String(lastValue))) return lastValue;
    await delay(250);
  }
  throw new Error(
    `Timed out waiting for ${description}. Last body text: ${lastValue}`,
  );
}

async function clickByText(sessionId, text) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const clicked = await execute(
      sessionId,
      `const target = [...document.querySelectorAll("button:enabled, a[href]")].find(
  element => element.textContent.trim() === arguments[0] &&
    element.getClientRects().length && !element.closest("[inert]")
);
if (!target) return false;
target.click();
return true;`,
      [text],
    );
    if (clicked) return;
    await delay(100);
  }
  throw new Error("Timed out waiting for an enabled control: " + text);
}

async function setLayout(sessionId, layout) {
  await execute(
    sessionId,
    `const select=document.querySelector('select[aria-label="Layout"]');
select.value=arguments[0];select.dispatchEvent(new Event('change',{bubbles:true}));`,
    [layout],
  );
}

async function waitForWindow(sessionId, expression) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (await execute(sessionId, "return " + expression)) return;
    await delay(100);
  }
  throw new Error("Desktop window did not reach its expected state.");
}

async function editDuringRecording(sessionId) {
  await clickByText(sessionId, "Details");
  await waitFor(sessionId, "title and tags", (text) =>
    text.includes("Save details"),
  );
  await execute(
    sessionId,
    `const inputs = document.querySelectorAll(".capture-details input");
const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
for (const [index, value] of Array.from(arguments).entries()) {
  setValue.call(inputs[index], value);
  inputs[index].dispatchEvent(new Event("input", { bubbles: true }));
}`,
    [editedDetails.title, editedDetails.tags.join(", ")],
  );
  await clickByText(sessionId, "Save details");
  await waitFor(sessionId, "local save", (text) =>
    text.includes("Saved on this computer."),
  );
}

async function verifyCompact(sessionId) {
  const width = await execute(sessionId, "return window.innerWidth");
  await setLayout(sessionId, "Compact");
  await waitForWindow(sessionId, "window.innerWidth < 600");
  await execute(
    sessionId,
    `document.querySelector('[aria-label="Keep on top"]').click();`,
  );
  await waitForWindow(
    sessionId,
    `document.querySelector('[aria-label="Unpin window"]')!==null`,
  );
  await editDuringRecording(sessionId);
  await verifyWindowReload(sessionId);
  await clickByText(sessionId, "Details");
  await waitFor(sessionId, "restored recording details", (text) =>
    text.includes("Save details"),
  );
  const restored = await execute(
    sessionId,
    'return Array.from(document.querySelectorAll(".capture-details input"), input => input.value);',
  );
  deepStrictEqual(restored, [
    editedDetails.title,
    editedDetails.tags.join(", "),
  ]);
  await clickByText(sessionId, "Recording");
  await waitForWindow(
    sessionId,
    `document.querySelector('select[aria-label="Layout"]')?.value==="Compact" && document.querySelector('[aria-label="Unpin window"]')!==null && window.innerWidth<600`,
  );
  await setLayout(sessionId, "Studio");
  await waitForWindow(sessionId, `Math.abs(window.innerWidth - ${width}) <= 3`);
}

async function verifyWindowReload(sessionId) {
  await execute(sessionId, "window.location.reload();");
  await delay(500);
  const body = await waitFor(sessionId, "restored active recording", (text) =>
    text.includes("Stop and upload"),
  );
  if (body.includes("Saved recordings") || body.includes("Retry upload")) {
    throw new Error("An active recording was offered for recovery");
  }
}

async function verifyUploadCloseGuard(sessionId) {
  try {
    await waitFor(
      sessionId,
      "submitting audio after both sources stopped",
      (text) =>
        text.includes("Uploading recording") &&
        text.includes("Recording stopped."),
    );
    await waitForWindow(
      sessionId,
      "!document.querySelector('.recording-dock, [role=meter], .stage .on-air')",
    );
    await execute(sessionId, "window.__TAURI__.core.invoke('close_window');");
    await waitFor(
      sessionId,
      "close during upload",
      (text) => text.includes("Finishing your upload"),
      6000,
    );
    await clickByText(sessionId, "Got it");
    await execute(sessionId, "window.location.reload();");
    await delay(500);
    const page = await waitFor(
      sessionId,
      "reload while submitting",
      (text) =>
        text.includes("Signed in as Desktop Smoke Tester") &&
        /Finishing your upload|Personal recording|Retry upload/.test(text),
      8000,
    );
    if (page.includes("Retry upload") || page.includes("Saved recordings")) {
      throw new Error("A pending submission was exposed for recovery.");
    }
    if (!page.includes("Finishing your upload")) {
      throw new Error("The window lost the upload in progress after reload.");
    }
    await waitForWindow(
      sessionId,
      "!document.querySelector('button.record-button, .recording-dock, [role=meter]')",
    );
  } finally {
    allowSubmission.resolve();
  }
}

async function verifyNativeCloseGuard(sessionId) {
  await execute(sessionId, "window.__TAURI__.core.invoke('close_window');");
  await waitFor(sessionId, "native close guard", (text) =>
    text.includes("Keep recording"),
  );
  await clickByText(sessionId, "Keep recording");
  await waitFor(
    sessionId,
    "recording after native close",
    (text) =>
      text.includes("Stop and upload") && !text.includes("Keep recording"),
  );
}

async function verifyNotes(sessionId) {
  await waitFor(sessionId, "completed meeting", (text) =>
    text.includes("View notes"),
  );
  await clickByText(sessionId, "View notes");
  await waitFor(sessionId, "in-app notes", (text) =>
    text.includes("Both test inputs arrived."),
  );
  await clickByText(sessionId, "Transcript");
  await waitFor(sessionId, "in-app transcript", (text) =>
    text.includes("Synthetic transcript line."),
  );
}

async function verifyExport(sessionId, folder) {
  await clickByText(sessionId, "Export");
  await waitFor(sessionId, "export choices", (text) =>
    text.includes("Save a copy"),
  );
  await clickByText(sessionId, "Save a copy");
  await waitFor(sessionId, "export complete", (text) =>
    text.includes("Copy saved."),
  );
  const copy = readFileSync(
    path.join(folder, "Chronote - Windows smoke meeting.md"),
    "utf8",
  );
  if (
    !copy.includes("Both test inputs arrived.") ||
    copy.includes("Synthetic transcript line.")
  ) {
    throw new Error(
      "The Markdown file did not contain only the expected notes.",
    );
  }
  await clickByText(sessionId, "Done");
}

async function verifyOfflineRetry(sessionId) {
  await clickByText(sessionId, "Recorder");
  await clickByText(sessionId, "Record");
  await waitFor(sessionId, "second synthetic recording", (text) =>
    text.includes("Stop and upload"),
  );
  await delay(800);
  await clickByText(sessionId, "Stop and upload");
  const retryScreen = await waitFor(
    sessionId,
    "retained recording",
    (text) =>
      text.includes("Retry upload") &&
      text.includes("Audio uploaded. Retry to confirm the meeting."),
  );
  if (
    retryScreen.includes("127.0.0.1") ||
    retryScreen.includes("/api/desktop/")
  ) {
    throw new Error("A transport error exposed the upload address.");
  }
  await clickByText(sessionId, "Retry upload");
  await waitFor(
    sessionId,
    "successful retry",
    (text) =>
      text.includes("Upload received.") && !text.includes("Retry upload"),
  );
  await verifyNotes(sessionId);
}

async function runSmoke(application, env) {
  const tauriDriver = spawn("tauri-driver", [], {
    cwd: repoRoot,
    env: {
      ...env,
      PATH: buildSmokePath(env),
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  let spawnError;
  const spawnErrorReady = new Promise((resolve) => {
    tauriDriver.once("error", (error) => {
      spawnError = error;
      resolve();
    });
  });
  let sessionId;
  try {
    await Promise.race([
      waitForWebDriver(tauriDriver),
      spawnErrorReady.then(() => {
        throw spawnError;
      }),
    ]);
    sessionId = await startSession(application);
    await waitFor(sessionId, "preseeded desktop session", (text) =>
      text.includes("Signed in as Desktop Smoke Tester"),
    );
    await clickByText(sessionId, "Record");
    await waitFor(sessionId, "recording state", (text) =>
      text.includes("Stop and upload"),
    );
    await verifyCompact(sessionId);
    await verifyNativeCloseGuard(sessionId);
    await delay(650);
    await clickByText(sessionId, "Stop and upload");
    await verifyUploadCloseGuard(sessionId);
    await waitFor(sessionId, "upload completion", (text) =>
      text.includes("Upload received."),
    );
    await waitFor(
      sessionId,
      "created meeting link",
      (text) => text.includes("Open created meeting"),
      30_000,
    );
    const meetingHref = await execute(
      sessionId,
      "return document.querySelector('a.meeting-link')?.href ?? '';",
    );
    if (!String(meetingHref).includes(encodeURIComponent(channelIdTimestamp))) {
      throw new Error(
        `Created meeting link was not populated correctly: ${meetingHref}`,
      );
    }
    await verifyNotes(sessionId);
    await verifyExport(sessionId, env.CHRONOTE_DESKTOP_TEST_RECORDINGS_DIR);
    await verifyOfflineRetry(sessionId);
    const empty = { title: undefined, tags: [] };
    deepStrictEqual(submittedDetails, [editedDetails, empty, empty]);
  } finally {
    if (sessionId) {
      await webdriverRequest(sessionId, "DELETE", `/session/:sessionId`).catch(
        () => undefined,
      );
    }
    killProcessTree(tauriDriver);
  }
}

const api = await createMockApi();
const apiBaseUrl = `http://127.0.0.1:${api.address().port}`;
const smokeEnv = {
  ...process.env,
  VITE_DESKTOP_API_BASE_URL: apiBaseUrl,
  VITE_DESKTOP_PORTAL_BASE_URL: "https://chronote.localhost",
  CHRONOTE_DESKTOP_TEST_SESSION: "1",
  CHRONOTE_DESKTOP_TEST_RECORDINGS_DIR: mkdtempSync(
    path.join(tmpdir(), "chronote-smoke-"),
  ),
  CHRONOTE_DESKTOP_TEST_API_BASE_URL: apiBaseUrl,
  CHRONOTE_DESKTOP_TEST_ACCESS_TOKEN: accessToken,
  CHRONOTE_DESKTOP_TEST_USER_ID: "desktop-smoke-user",
  CHRONOTE_DESKTOP_TEST_USERNAME: "Desktop Smoke Tester",
};

try {
  if (process.env.DESKTOP_SMOKE_SKIP_BUILD !== "1") {
    run("yarn", ["--cwd", "apps/desktop", "build:smoke"], { env: smokeEnv });
  }
  await runSmoke(appBinaryPath, smokeEnv);
  console.log("Native desktop smoke test passed.");
} finally {
  await new Promise((resolve) => {
    api.close(resolve);
    api.closeAllConnections();
  });
}
