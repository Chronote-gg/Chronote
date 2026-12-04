import { afterEach, beforeEach, jest, test } from "@jest/globals";
import assert from "node:assert/strict";
import { deployFinishWorkers } from "../../scripts/deployment/deploy-finish-workers.cjs";

beforeEach(() => jest.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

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

function fixture({ published = true, failDryRun, failUpdate, staleRead } = {}) {
  const calls = [];
  const images = new Map([
    [renderer, uri + "@sha256:" + "c".repeat(64)],
    [notes, uri + "@sha256:" + "c".repeat(64)],
  ]);
  const commands = {
    docker(args) {
      calls.push(["docker", ...args]);
      if (args[0] === "push") published = true;
    },
    aws(args) {
      calls.push(args);
      if (args[0] === "ecr") {
        assert.ok(args.includes("imageTag=finish-" + env.GITHUB_SHA));
        return published
          ? JSON.stringify({
              imageDigest: digest,
              imageManifestMediaType:
                "application/vnd.docker.distribution.manifest.v2+json",
            })
          : undefined;
      }
      const name = args[args.indexOf("--function-name") + 1];
      if (args[1] === "get-function")
        return JSON.stringify({
          name,
          package: "Image",
          architecture: "x86_64",
          revision: name + "-revision",
          state: "Active",
          update: "Successful",
          image: images.get(name),
        });
      if (args[1] === "update-function-code") {
        assert.ok(args.includes(name + "-revision"));
        if (args.includes("--dry-run")) {
          if (failDryRun === name) throw new Error("preflight denied");
          return;
        }
        if (failUpdate === name) throw new Error("update failed");
        if (staleRead !== name)
          images.set(name, args[args.indexOf("--image-uri") + 1]);
      }
    },
  };
  return { calls, images, commands };
}

function writes(calls) {
  return calls.filter(
    (call) => call[1] === "update-function-code" && !call.includes("--dry-run"),
  );
}

test("builds, qualifies and publishes a single image, then dry-runs, updates and verifies both functions", () => {
  const { calls, images, commands } = fixture({ published: false });
  deployFinishWorkers(env, commands);
  assert.deepEqual([...images.values()], [desired, desired]);
  assert.deepEqual(
    calls.filter((call) => call[0] === "docker").map((call) => call[1]),
    ["buildx", "run", "push"],
  );
  assert.ok(
    calls.some(
      (call) => call.includes("finish-worker") && call.includes("linux/amd64"),
    ),
  );
  assert.ok(
    calls.some(
      (call) =>
        call.includes("none") &&
        call.includes("scripts/deployment/smoke-finish-workers.cjs"),
    ),
  );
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
  assert.equal(
    calls.filter((call) => call.includes("function-updated-v2")).length,
    2,
  );
});

test("a denied preflight leaves both functions untouched", () => {
  const { commands, calls } = fixture({ failDryRun: notes });
  assert.throws(() => deployFinishWorkers(env, commands), /preflight denied/);
  assert.equal(writes(calls).length, 0);
});

test("a retry reuses the image and only promotes the worker that still needs it", () => {
  const { commands, calls, images } = fixture();
  images.set(renderer, desired);
  deployFinishWorkers(env, commands);
  assert.deepEqual(
    writes(calls).map((call) => call[3]),
    [notes],
  );
  assert.ok(calls.every((call) => call[0] !== "docker"));
});

test("a partial promotion or wrong digest remains a failed release", () => {
  const partial = fixture({ failUpdate: notes });
  assert.throws(
    () => deployFinishWorkers(env, partial.commands),
    /update failed/,
  );
  assert.equal(partial.images.get(renderer), desired);
  assert.notEqual(partial.images.get(notes), desired);
  const stale = fixture({ staleRead: notes });
  assert.throws(
    () => deployFinishWorkers(env, stale.commands),
    /did not activate/,
  );
});
