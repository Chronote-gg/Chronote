import { afterEach, beforeEach, jest, test } from "@jest/globals";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deployFinishWorkers,
  formatAwsFailure,
} from "../../scripts/deployment/deploy-finish-workers.cjs";

beforeEach(() => jest.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

test.each(["", "aws: [ERROR]: "])(
  "retains only the AWS error code from stderr with prefix %j",
  (prefix) => {
    const stderr =
      prefix +
      "An error occurred (AccessDeniedException) when calling the UpdateFunctionCode operation: private error message";
    assert.equal(
      formatAwsFailure(
        ["lambda", "update-function-code", "--image-uri", "private argument"],
        { stderr, status: 254 },
      ),
      "AWS lambda update-function-code failed (AccessDeniedException)",
    );
  },
);

test("unknown AWS output exposes only a valid numeric exit status", () => {
  const args = ["lambda", "update-function-code"];
  const stderr =
    "private runtime detail\nAn error occurred (InjectedCode) when calling the UpdateFunctionCode operation: private error message";
  assert.equal(
    formatAwsFailure(args, { stderr, status: 255 }),
    "AWS lambda update-function-code failed (CLI exit 255)",
  );
  assert.equal(
    formatAwsFailure(args, { stderr, status: "private status" }),
    "AWS lambda update-function-code failed",
  );
});

const prefix = "meeting-notes-prod";
const env = {
  FINISH_WORKER_DEPLOY_PREFIX: prefix,
  FINISH_WORKER_ECR_REGISTRY: "123456789012.dkr.ecr.us-east-1.amazonaws.com",
  ECR_REPOSITORY: prefix + "-bot-repo",
  GITHUB_SHA: "b".repeat(40),
};
const uri = env.FINISH_WORKER_ECR_REGISTRY + "/" + env.ECR_REPOSITORY;
const digest = "sha256:" + "a".repeat(64);
const desired = uri + "@" + digest;
const notes = prefix + "-notes-finish";
const renderer = prefix + "-recording-mix";
const preflightEnv = {
  ...env,
  FINISH_WORKER_MODE: "preflight",
  FINISH_WORKER_PREFLIGHT_DIGEST: digest,
};

function fixture({
  failDryRun,
  failUpdate,
  staleRead,
  rotatedRevision,
  wrongDigest,
  imageTags = ["finish-" + env.GITHUB_SHA],
} = {}) {
  const calls = [];
  const images = new Map(
    [renderer, notes].map((name) => [name, uri + "@sha256:" + "c".repeat(64)]),
  );
  const states = new Map();
  const revisions = new Map();
  const stale = new Map();
  const updateReceiptRevision = (name, revision) =>
    rotatedRevision === name ? name + "-accepted" : revision;
  const commands = {
    sleep: jest.fn(async () => {
      await Promise.resolve();
      states.clear();
    }),
    aws(args) {
      calls.push(args);
      if (args[0] === "ecr") {
        return JSON.stringify({
          imageDigest: digest,
          imageTags,
          imageManifestMediaType:
            "application/vnd.docker.distribution.manifest.v2+json",
        });
      }
      const name = args[args.indexOf("--function-name") + 1];
      if (args[1] === "get-function") {
        const previous = stale.get(name);
        stale.delete(name);
        return JSON.stringify({
          name,
          package: "Image",
          architecture: "x86_64",
          revision: revisions.get(name) ?? name + "-revision",
          state: "Active",
          update: "Successful",
          image: images.get(name),
          ...states.get(name),
          ...previous,
        });
      }
      if (args[1] === "invoke") states.set(name, { state: "Pending" });
      if (args[1] === "update-function-code") {
        assert.ok(args.includes(name + "-revision"));
        if (args.includes("--dry-run")) {
          if (failDryRun === name) throw new Error("preflight denied");
          return;
        }
        if (failUpdate === name) throw new Error("update failed");
        if (staleRead === name)
          stale.set(name, {
            revision: name + "-revision",
            image: images.get(name),
            ...states.get(name),
          });
        states.delete(name);
        const revision = name + "-updated";
        revisions.set(name, revision);
        if (wrongDigest !== name)
          images.set(name, args[args.indexOf("--image-uri") + 1]);
        return JSON.stringify({
          revision: updateReceiptRevision(name, revision),
        });
      }
    },
  };
  return { calls, images, states, commands };
}

function writes(calls) {
  return calls.filter(
    (call) => call[1] === "update-function-code" && !call.includes("--dry-run"),
  );
}

test("preflights both healthy workers before updating the pinned image", async () => {
  const { calls, images, commands } = fixture();
  await deployFinishWorkers(env, commands);
  assert.ok(calls[0].includes("imageTag=finish-" + env.GITHUB_SHA));
  assert.deepEqual([...images.values()], [desired, desired]);
  assert.deepEqual(
    writes(calls).map((call) => call[3]),
    [renderer, notes],
  );
  const dryRuns = calls.filter((call) => call.includes("--dry-run"));
  assert.deepEqual(
    dryRuns.map((call) => call[3]),
    [renderer, notes],
  );
  assert.ok(calls.indexOf(dryRuns[1]) < calls.indexOf(writes(calls)[0]));
});

test("diagnostic preflight checks both workers without activation or mutation", async () => {
  const { calls, commands, images, states } = fixture({ failDryRun: renderer });
  images.set(notes, desired);
  states.set(renderer, { state: "Inactive", reason: "Idle" });
  await assert.rejects(
    deployFinishWorkers(preflightEnv, commands),
    /recording-mix: preflight denied/,
  );
  assert.ok(calls[0].includes("imageDigest=" + digest));
  assert.deepEqual(
    calls.slice(1).map((call) => call[1]),
    [
      "get-function",
      "update-function-code",
      "get-function",
      "update-function-code",
    ],
  );
  assert.equal(calls.filter((call) => call.includes("--dry-run")).length, 2);
});

test("accepted diagnostic preflight exits before promotion or recording release state", async () => {
  const { calls, commands, states } = fixture();
  states.set(renderer, { state: "Inactive", reason: "Idle" });
  const dir = mkdtempSync(join(tmpdir(), "chronote-preflight-"));
  const summary = join(dir, "summary.md");
  try {
    await deployFinishWorkers(
      { ...preflightEnv, GITHUB_STEP_SUMMARY: summary },
      commands,
    );
    assert.deepEqual(
      calls.filter((call) => call.includes("--dry-run")).map((call) => call[3]),
      [renderer, notes],
    );
    assert.equal(writes(calls).length, 0);
    assert.ok(calls.every((call) => call[1] !== "invoke"));
    assert.throws(() => readFileSync(summary), { code: "ENOENT" });
  } finally {
    rmdirSync(dir);
  }
});

test.each([
  [
    "invalid preflight digest",
    { ...preflightEnv, FINISH_WORKER_PREFLIGHT_DIGEST: "invalid" },
  ],
  ["preflight without a digest", { FINISH_WORKER_MODE: "preflight" }],
  [
    "preflight digest without preflight mode",
    { FINISH_WORKER_PREFLIGHT_DIGEST: digest },
  ],
  ["invalid rollback digest", { FINISH_WORKER_ROLLBACK_DIGEST: "invalid" }],
  [
    "combined preflight and rollback",
    {
      ...preflightEnv,
      FINISH_WORKER_ROLLBACK_DIGEST: digest,
    },
  ],
])("rejects %s before making AWS calls", async (_case, inputs) => {
  const { calls, commands } = fixture();
  await assert.rejects(
    deployFinishWorkers({ ...env, ...inputs }, commands),
    /Invalid finish worker release inputs/,
  );
  assert.deepEqual(calls, []);
});

test("an idle worker is woken and a pending update is allowed to finish", async () => {
  const { calls, commands, states } = fixture();
  states.set(notes, { state: "Inactive", reason: "Idle" });
  states.set(renderer, {
    state: "Pending",
    update: "InProgress",
    image: undefined,
  });
  await deployFinishWorkers(env, commands);
  const invocations = calls.filter((call) => call[1] === "invoke");
  assert.deepEqual(
    invocations.map((call) => call[3]),
    [notes],
  );
  const event = invocations[0][invocations[0].indexOf("--payload") + 1];
  assert.equal(JSON.parse(event).guildId, "chronote-release");
  assert.ok(commands.sleep.mock.calls.length > 0);
});

test("a stuck update times out without writing function code", async () => {
  const { calls, commands, states } = fixture();
  states.set(notes, { update: "InProgress" });
  commands.sleep.mockImplementation(async () => {});
  await assert.rejects(deployFinishWorkers(env, commands), /Timed out waiting/);
  assert.equal(commands.sleep.mock.calls.length, 96);
  assert.equal(writes(calls).length, 0);
});

test("a denied preflight leaves both functions untouched", async () => {
  const { commands, calls } = fixture({ failDryRun: notes });
  await assert.rejects(deployFinishWorkers(env, commands), /preflight denied/);
  assert.equal(writes(calls).length, 0);
});

test("a retry updates only the worker that still needs the digest", async () => {
  const { commands, calls, images } = fixture();
  images.set(renderer, desired);
  await deployFinishWorkers(env, commands);
  assert.deepEqual(
    writes(calls).map((call) => call[3]),
    [notes],
  );
});

test("a partial promotion or wrong digest remains a failed release", async () => {
  const partial = fixture({ failUpdate: notes });
  await assert.rejects(
    deployFinishWorkers(env, partial.commands),
    /update failed/,
  );
  assert.equal(partial.images.get(renderer), desired);
  assert.notEqual(partial.images.get(notes), desired);
  const wrongImage = fixture({ wrongDigest: notes });
  await assert.rejects(
    deployFinishWorkers(env, wrongImage.commands),
    /did not activate/,
  );
});

test("rollback checks the explicit existing digest and updates both workers", async () => {
  const { calls, commands, images } = fixture();
  await deployFinishWorkers(
    { ...env, FINISH_WORKER_ROLLBACK_DIGEST: digest },
    commands,
  );
  assert.ok(calls[0].includes("imageDigest=" + digest));
  assert.deepEqual([...images.values()], [desired, desired]);
});

test("rollback refuses an application image before touching either worker", async () => {
  const { calls, commands } = fixture({ imageTags: [env.GITHUB_SHA] });
  await assert.rejects(
    deployFinishWorkers(
      { ...env, FINISH_WORKER_ROLLBACK_DIGEST: digest },
      commands,
    ),
    /must have an immutable finish-worker tag/,
  );
  assert.equal(calls.length, 1);
});

test("worker rollback digests are recorded even when promotion fails partway", async () => {
  const { commands } = fixture({ failUpdate: notes });
  const dir = mkdtempSync(join(tmpdir(), "chronote-finish-release-"));
  try {
    const file = join(dir, "summary.md");
    await assert.rejects(
      deployFinishWorkers({ ...env, GITHUB_STEP_SUMMARY: file }, commands),
      /update failed/,
    );
    const summary = readFileSync(file, "utf8");
    const previous = "sha256:" + "c".repeat(64);
    assert.ok(summary.includes("| " + renderer + " | " + previous + " |"));
    assert.ok(summary.includes("| " + notes + " | " + previous + " |"));
    assert.ok(summary.includes("Requested digest: " + digest));
  } finally {
    rmSync(join(dir, "summary.md"), { force: true });
    rmdirSync(dir);
  }
});

test.each([false, true])(
  "a stale ready response cannot verify an update (AWS rotates the receipt revision: %s)",
  async (rotates) => {
    const { commands, images } = fixture({
      staleRead: notes,
      rotatedRevision: rotates ? notes : undefined,
    });
    await deployFinishWorkers(env, commands);
    assert.deepEqual([...images.values()], [desired, desired]);
    assert.equal(commands.sleep.mock.calls.length, 1);
    assert.equal(commands.sleep.mock.calls[0][0], 5000);
  },
);

test("the release deadline caps CLI timeouts and prevents new writes", async () => {
  const { calls, commands } = fixture();
  const aws = commands.aws;
  let elapsed = 0;
  commands.now = () => elapsed;
  commands.aws = (args, timeout) => {
    assert.equal(timeout, 35000);
    elapsed += 23 * 60 * 1000;
    return aws(args);
  };
  await assert.rejects(
    deployFinishWorkers(env, commands),
    /exceeded 23 minutes/,
  );
  assert.equal(calls.length, 1);
  assert.equal(writes(calls).length, 0);
});

test.each(["ImageDeleted", "ImageAccessDenied", "InvalidImage"])(
  "repairs an inactive worker with %s through a verified image update",
  async (reason) => {
    const { calls, commands, images, states } = fixture({ staleRead: notes });
    states.set(notes, { state: "Inactive", reason, update: "Failed" });
    images.delete(notes);
    await deployFinishWorkers(env, commands);
    assert.equal(images.get(notes), desired);
    assert.ok(
      calls.some((call) => call.includes("--dry-run") && call.includes(notes)),
    );
    assert.ok(!calls.some((call) => call[1] === "invoke"));
  },
);

test("an inactive worker with a configuration fault stops the release before any writes", async () => {
  const { calls, commands, states } = fixture();
  states.set(notes, { state: "Inactive", reason: "InvalidConfiguration" });
  await assert.rejects(
    deployFinishWorkers(env, commands),
    /cannot become ready/,
  );
  assert.equal(writes(calls).length, 0);
});

test("publishes and verifies the renderer and notes versions before handing their pair to ECS", async () => {
  const { commands, calls, images } = fixture();
  const run = commands.aws;
  const dir = mkdtempSync(join(tmpdir(), "chronote-finish-versions-"));
  const file = join(dir, "env");
  const versions = new Map([
    [renderer, "17"],
    [notes, "31"],
  ]);
  const published = new Set();
  let idleNotesVersion = false;
  commands.aws = (args) => {
    const name = args[3];
    if (args[1] === "list-versions-by-function") {
      calls.push(args);
      return JSON.stringify(
        published.has(name)
          ? [
              {
                version: versions.get(name),
                description: "Chronote release " + name + "-updated",
              },
            ]
          : [],
      );
    }
    if (args[1] === "publish-version") {
      calls.push(args);
      assert.equal(images.get(name), desired);
      assert.ok(args.includes(name + "-updated"));
      published.add(name);
      return JSON.stringify({ version: versions.get(name) });
    }
    const qualifierIndex = args.indexOf("--qualifier");
    if (qualifierIndex !== -1) {
      assert.equal(args[qualifierIndex + 1], versions.get(name));
      if (args[1] === "get-function" && name === notes && idleNotesVersion) {
        return JSON.stringify({
          ...JSON.parse(run(args)),
          state: "Inactive",
          reason: "Idle",
        });
      }
      if (args[1] === "invoke") idleNotesVersion = false;
    }
    return run(args);
  };
  try {
    const publishEnv = {
      ...env,
      GITHUB_ENV: file,
      ENABLE_FINISH_WORKER_VERSIONS: "true",
    };
    await deployFinishWorkers(publishEnv, commands);
    assert.equal(readFileSync(file, "utf8"), "FINISH_WORKER_VERSIONS=31,17\n");
    idleNotesVersion = true;
    await deployFinishWorkers(publishEnv, commands);
    assert.equal(
      calls.filter((args) => args[1] === "publish-version").length,
      2,
    );
    const invocations = calls.filter((args) => args[1] === "invoke");
    assert.deepEqual(
      invocations.map((args) => args.slice(2, 6)),
      [["--function-name", notes, "--qualifier", "31"]],
    );
    assert.equal(
      readFileSync(file, "utf8"),
      "FINISH_WORKER_VERSIONS=31,17\n".repeat(2),
    );
  } finally {
    rmSync(file, { force: true });
    rmdirSync(dir);
  }
});
