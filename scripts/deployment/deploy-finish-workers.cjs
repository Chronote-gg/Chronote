const { execFileSync, spawnSync } = require("node:child_process");

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const ecrManifestTypes = new Set([
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
]);

function aws(args) {
  try {
    return execFileSync(
      "aws",
      [...args, "--output", "json", "--no-cli-pager"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  } catch (error) {
    // GetFunction can carry environment values. Never forward raw CLI output.
    if (String(error.stderr).includes("(ImageNotFoundException)")) return;
    throw new Error(`AWS ${args.slice(0, 2).join(" ")} failed`, {
      cause: error,
    });
  }
}

function docker(args) {
  const result = spawnSync("docker", args, { stdio: "inherit" });
  if (result.error || result.status !== 0)
    throw new Error(`docker ${args.slice(0, 2).join(" ")} failed`);
}

function deployFinishWorkers(env, commands = { aws, docker }) {
  const {
    FINISH_WORKER_DEPLOY_PREFIX: prefix,
    FINISH_WORKER_ECR_REGISTRY: registry,
    ECR_REPOSITORY: repository,
    GITHUB_SHA: sha,
  } = env;
  if (
    !/^[a-z][a-z0-9-]{0,44}$/.test(prefix ?? "") ||
    !/^\d{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com$/.test(registry ?? "") ||
    repository !== `${prefix}-bot-repo` ||
    !/^[a-f0-9]{40}$/.test(sha ?? "")
  )
    throw new Error("Invalid finish worker release inputs");

  const tag = `finish-${sha}`;
  const repoUri = `${registry}/${repository}`;
  const taggedImage = `${repoUri}:${tag}`;
  function findImage() {
    const response = commands.aws([
      "ecr",
      "describe-images",
      "--repository-name",
      repository,
      "--image-ids",
      `imageTag=${tag}`,
      "--query",
      "imageDetails[0]",
    ]);
    return response === undefined ? undefined : JSON.parse(response);
  }

  let artifact = findImage();
  if (!artifact) {
    commands.docker([
      "buildx",
      "build",
      "--platform",
      "linux/amd64",
      "--target",
      "finish-worker",
      "--provenance=false",
      "--sbom=false",
      "--load",
      "--label",
      `org.opencontainers.image.revision=${sha}`,
      "--tag",
      taggedImage,
      ".",
    ]);
    commands.docker([
      "run",
      "--rm",
      "--pull=never",
      "--network",
      "none",
      "--env-file",
      "scripts/mock.env.example",
      "--entrypoint",
      "node",
      taggedImage,
      "scripts/deployment/smoke-finish-workers.cjs",
    ]);
    commands.docker(["push", taggedImage]);
    artifact = findImage();
  }
  if (
    !digestPattern.test(artifact?.imageDigest) ||
    !ecrManifestTypes.has(artifact?.imageManifestMediaType)
  )
    throw new Error(
      "Finish worker image must be a pinned single-platform container",
    );

  const image = `${repoUri}@${artifact.imageDigest}`;
  const names = [`${prefix}-recording-mix`, `${prefix}-notes-finish`];
  function readFunction(name) {
    const snapshot = JSON.parse(
      commands.aws([
        "lambda",
        "get-function",
        "--function-name",
        name,
        "--query",
        "{name:Configuration.FunctionName,state:Configuration.State,update:Configuration.LastUpdateStatus,package:Configuration.PackageType,architecture:Configuration.Architectures[0],revision:Configuration.RevisionId,image:Code.ResolvedImageUri}",
      ]),
    );
    if (
      snapshot?.name !== name ||
      snapshot.state !== "Active" ||
      snapshot.package !== "Image" ||
      snapshot.architecture !== "x86_64" ||
      !snapshot.revision ||
      !snapshot.image?.startsWith(`${repoUri}@`) ||
      !digestPattern.test(snapshot.image.slice(repoUri.length + 1)) ||
      !["Successful", "Failed"].includes(snapshot.update)
    )
      throw new Error(`Unexpected or busy Lambda function ${name}`);
    return snapshot;
  }

  const current = names.map(readFunction);
  for (const worker of current) {
    console.log(`${worker.name}: ${worker.image} -> ${image}`);
  }
  const updates = current.filter(
    (worker) => worker.image !== image || worker.update !== "Successful",
  );
  function updateArgs(worker) {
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
  // Check access and the image for both functions before starting either update.
  for (const worker of updates)
    commands.aws([...updateArgs(worker), "--dry-run"]);
  for (const worker of updates) {
    commands.aws(updateArgs(worker));
    commands.aws([
      "lambda",
      "wait",
      "function-updated-v2",
      "--function-name",
      worker.name,
    ]);
  }
  for (const name of names) {
    const worker = readFunction(name);
    if (worker.image !== image || worker.update !== "Successful")
      throw new Error(`Lambda ${name} did not activate the requested image`);
  }
  console.log(`Verified both finish workers on ${image}`);
}

if (require.main === module) {
  try {
    deployFinishWorkers(process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { deployFinishWorkers };
