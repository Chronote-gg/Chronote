const { execFileSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { devNull } = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const ecrManifestTypes = new Set([
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
]);

function formatAwsFailure(args, { stderr, status }) {
  // AWS output can contain function configuration. Retain only an error code or exit status.
  const code = String(stderr ?? "")
    .trimStart()
    .match(
      /^(?:aws: \[ERROR\]:[ \t]*)?An error occurred \(([A-Za-z][A-Za-z0-9]{0,63})\) when calling the /,
    )?.[1];
  const operation = "AWS " + args.slice(0, 2).join(" ") + " failed";
  if (code) return operation + " (" + code + ")";
  if (Number.isInteger(status) && status > 0 && status <= 255)
    return operation + " (CLI exit " + status + ")";
  return operation;
}

function aws(args, timeout) {
  try {
    return execFileSync(
      "aws",
      [...args, "--output", "json", "--no-cli-pager"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout,
      },
    );
  } catch (error) {
    // An invocation of an idle worker is rejected while AWS reactivates it.
    if (
      args[1] === "invoke" &&
      String(error.stderr).includes("(ResourceNotReadyException)")
    )
      return;
    throw new Error(formatAwsFailure(args, error), { cause: error });
  }
}

function finishImageSelector(sha, rollback, preflight, mode) {
  const preflightOnly = mode === "preflight";
  const digest = preflight || rollback;
  if (
    (mode && !preflightOnly) ||
    Boolean(preflight) !== preflightOnly ||
    (preflight && rollback) ||
    (digest && !digestPattern.test(digest))
  )
    throw new Error("Invalid finish worker release inputs");
  return digest ? "imageDigest=" + digest : "imageTag=finish-" + sha;
}

function releaseInputs(env) {
  const {
    FINISH_WORKER_DEPLOY_PREFIX: prefix,
    FINISH_WORKER_ECR_REGISTRY: registry,
    ECR_REPOSITORY: repository,
    GITHUB_SHA: sha,
    FINISH_WORKER_ROLLBACK_DIGEST: rollback,
    FINISH_WORKER_PREFLIGHT_DIGEST: preflight,
    FINISH_WORKER_MODE: mode,
    ENABLE_FINISH_WORKER_VERSIONS: versioning,
  } = env;
  if (
    !/^[a-z][a-z0-9-]{0,44}$/.test(prefix ?? "") ||
    !/^\d{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com$/.test(registry ?? "") ||
    repository !== prefix + "-bot-repo" ||
    !/^[a-f0-9]{40}$/.test(sha ?? "")
  )
    throw new Error("Invalid finish worker release inputs");
  const selector = finishImageSelector(sha, rollback, preflight, mode);
  if (rollback && versioning === "true")
    throw new Error(
      "Roll back the ECS release to restore its pinned worker pair",
    );
  return {
    prefix,
    publishVersions: versioning === "true",
    repository,
    repoUri: registry + "/" + repository,
    preflightOnly: mode === "preflight",
    selector,
  };
}

function resolveImage(run, { repository, repoUri, selector }) {
  const artifact = JSON.parse(
    run([
      "ecr",
      "describe-images",
      "--repository-name",
      repository,
      "--image-ids",
      selector,
      "--query",
      "imageDetails[0]",
    ]),
  );
  if (
    !digestPattern.test(artifact?.imageDigest) ||
    !ecrManifestTypes.has(artifact?.imageManifestMediaType)
  )
    throw new Error(
      "Finish worker image must be a pinned single-platform container",
    );
  if (
    selector.startsWith("imageDigest=") &&
    selector !== "imageDigest=" + artifact.imageDigest
  )
    throw new Error("ECR did not return the requested finish-worker digest");
  if (
    selector.startsWith("imageDigest=") &&
    !artifact.imageTags?.some((tag) => /^finish-[a-f0-9]{40}$/.test(tag))
  )
    throw new Error(
      "Requested digest must have an immutable finish-worker tag",
    );
  return repoUri + "@" + artifact.imageDigest;
}

function needsImageRepair(worker) {
  return (
    worker.state === "Inactive" &&
    ["ImageDeleted", "ImageAccessDenied", "InvalidImage"].includes(
      worker.reason,
    )
  );
}

function hasExpectedImage(worker, repoUri) {
  if (!worker.image)
    return worker.state === "Pending" || needsImageRepair(worker);
  return (
    worker.image.startsWith(repoUri + "@") &&
    digestPattern.test(worker.image.slice(repoUri.length + 1))
  );
}

function readWorker(run, name, repoUri, version) {
  const snapshot = JSON.parse(
    run([
      "lambda",
      "get-function",
      "--function-name",
      name,
      ...(version ? ["--qualifier", version] : []),
      "--query",
      "{name:Configuration.FunctionName,state:Configuration.State,reason:Configuration.StateReasonCode,update:Configuration.LastUpdateStatus,package:Configuration.PackageType,architecture:Configuration.Architectures[0],revision:Configuration.RevisionId,image:Code.ResolvedImageUri}",
    ]),
  );
  if (
    snapshot?.name !== name ||
    snapshot.package !== "Image" ||
    snapshot.architecture !== "x86_64" ||
    !snapshot.revision ||
    !hasExpectedImage(snapshot, repoUri)
  )
    throw new Error("Unexpected Lambda configuration for " + name);
  return snapshot;
}

function ready(worker) {
  return (
    worker.state === "Active" &&
    ["Successful", "Failed"].includes(worker.update)
  );
}

async function waitForWorker(read, name, pause, previousRevision) {
  for (let attempt = 0; attempt < 96; attempt++) {
    const worker = read(name);
    if (!previousRevision || worker.revision !== previousRevision) {
      if (ready(worker) || (!previousRevision && needsImageRepair(worker)))
        return worker;
      if (
        worker.state === "Failed" ||
        (worker.state === "Inactive" && worker.reason !== "Idle")
      )
        throw new Error(
          "Lambda cannot become ready: " + name + " (" + worker.state + ")",
        );
    }
    await pause(5000);
  }
  throw new Error(
    "Timed out waiting for " + name + " to activate or finish updating",
  );
}

async function prepareWorker(read, run, name, pause, version) {
  const readTarget = () => read(name, version);
  const current = readTarget();
  if (ready(current) || needsImageRepair(current)) return current;
  if (current.state === "Inactive" && current.reason === "Idle") {
    // A non-Discord guild key never claims a customer meeting.
    const payload = name.endsWith("-recording-mix")
      ? { Records: [] }
      : {
          guildId: "chronote-release",
          channelId_timestamp: "chronote-release#idle",
          meetingId: "chronote-release",
        };
    run([
      "lambda",
      "invoke",
      "--function-name",
      name,
      ...(version ? ["--qualifier", version] : []),
      "--cli-binary-format",
      "raw-in-base64-out",
      "--payload",
      JSON.stringify(payload),
      "--query",
      "StatusCode",
      devNull,
    ]);
  }
  return waitForWorker(readTarget, name, pause);
}

function updateArgs(worker, image) {
  return [
    "lambda",
    "update-function-code",
    "--function-name",
    worker.name,
    "--revision-id",
    worker.revision,
    "--image-uri",
    image,
    "--query",
    "{revision:RevisionId}",
  ];
}

function assertImage(worker, image) {
  if (
    worker.image !== image ||
    worker.state !== "Active" ||
    worker.update !== "Successful"
  )
    throw new Error(
      "Lambda " + worker.name + " did not activate the requested image",
    );
}

function recordPreviousImages(current, image, summaryFile) {
  for (const worker of current)
    console.log(
      worker.name + ": " + (worker.image ?? "unavailable") + " -> " + image,
    );
  if (!summaryFile) return;
  appendFileSync(
    summaryFile,
    [
      "### Finish worker images before this release",
      "",
      "| Function | Previous image digest |",
      "| --- | --- |",
      ...current.map(
        (worker) =>
          "| " +
          worker.name +
          " | " +
          (worker.image?.split("@")[1] ?? "Unavailable") +
          " |",
      ),
      "",
      "Requested digest: " + image.split("@")[1],
      "",
      "",
    ].join("\n"),
  );
}

function limitRelease(commands) {
  const now = commands.now ?? Date.now;
  const deadline = now() + 23 * 60 * 1000;
  const remainingMs = () => {
    const remaining = deadline - now();
    if (remaining <= 0)
      throw new Error("Finish worker release exceeded 23 minutes");
    return remaining;
  };
  return {
    run: (args) => commands.aws(args, Math.min(35000, remainingMs())),
    pause: (delay) => commands.sleep(Math.min(delay, remainingMs())),
  };
}

async function promoteWorker(worker, image, { read, run, pause }) {
  const { revision } = JSON.parse(run(updateArgs(worker, image)));
  if (typeof revision !== "string" || !revision || revision === worker.revision)
    throw new Error("Lambda " + worker.name + " did not return a new revision");
  // Lambda can rotate the revision between acceptance and activation.
  assertImage(
    await waitForWorker(read, worker.name, pause, worker.revision),
    image,
  );
}

function previouslyPublishedVersion(run, worker) {
  const versions = JSON.parse(
    run([
      "lambda",
      "list-versions-by-function",
      "--function-name",
      worker.name,
      "--query",
      "Versions[?Version!='$LATEST'].{version:Version,description:Description}",
    ]),
  );
  const description = "Chronote release " + worker.revision;
  return versions.findLast((version) => version.description === description)
    ?.version;
}

async function publishWorkerVersion(worker, image, { read, run, pause }) {
  const version =
    previouslyPublishedVersion(run, worker) ??
    JSON.parse(
      run([
        "lambda",
        "publish-version",
        "--function-name",
        worker.name,
        "--revision-id",
        worker.revision,
        "--description",
        "Chronote release " + worker.revision,
        "--query",
        "{version:Version}",
      ]),
    ).version;
  if (!/^[1-9]\d*$/.test(version ?? ""))
    throw new Error(
      "Lambda did not return a published version for " + worker.name,
    );
  const qualified = await prepareWorker(read, run, worker.name, pause, version);
  assertImage(qualified, image);
  return version;
}

async function deployFinishWorkers(env, commands = { aws, sleep }) {
  const release = releaseInputs(env);
  const { run, pause } = limitRelease(commands);
  const image = resolveImage(run, release);
  const names = [
    release.prefix + "-recording-mix",
    release.prefix + "-notes-finish",
  ];
  const read = (name, version) =>
    readWorker(run, name, release.repoUri, version);
  if (release.preflightOnly) {
    const failures = [];
    for (const name of names) {
      try {
        const worker = read(name);
        run([...updateArgs(worker, image), "--dry-run"]);
        console.log(name + ": dry run accepted");
      } catch (error) {
        failures.push(name + ": " + error.message);
      }
    }
    if (failures.length) throw new Error(failures.join("\n"));
    return;
  }
  const current = await Promise.all(
    names.map((name) => prepareWorker(read, run, name, pause)),
  );
  recordPreviousImages(current, image, env.GITHUB_STEP_SUMMARY);
  const updates = current.filter(
    (worker) =>
      worker.image !== image ||
      worker.state !== "Active" ||
      worker.update !== "Successful",
  );
  for (const worker of updates)
    run([...updateArgs(worker, image), "--dry-run"]);
  for (const worker of updates)
    await promoteWorker(worker, image, { read, run, pause });
  const verified = names.map((name) => read(name));
  for (const worker of verified) assertImage(worker, image);
  if (release.publishVersions) {
    if (!env.GITHUB_ENV) throw new Error("Missing release environment output");
    const [renderer, notes] = await Promise.all(
      verified.map((worker) =>
        publishWorkerVersion(worker, image, { read, run, pause }),
      ),
    );
    appendFileSync(
      env.GITHUB_ENV,
      "FINISH_WORKER_VERSIONS=" + notes + "," + renderer + "\n",
    );
    console.log(
      "Verified worker versions notes=" + notes + " renderer=" + renderer,
    );
  }
  console.log("Verified both finish workers on " + image);
}

if (require.main === module) {
  deployFinishWorkers(process.env).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { deployFinishWorkers, formatAwsFailure };
