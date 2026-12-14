"use strict";
const { execFileSync } = require("node:child_process");

function imagePlatform({ runtimePlatform }) {
  const os = runtimePlatform?.operatingSystemFamily ?? "LINUX";
  const cpu = runtimePlatform?.cpuArchitecture ?? "X86_64";
  if (os === "LINUX" && cpu === "X86_64") return "linux/amd64";
  if (os === "LINUX" && cpu === "ARM64") return "linux/arm64";
  throw new Error("Unsupported ECS runtime platform");
}

function inspectIndex(image) {
  return JSON.parse(
    execFileSync(
      "docker",
      ["buildx", "imagetools", "inspect", "--raw", image],
      {
        encoding: "utf8",
        timeout: 60_000,
      },
    ),
  );
}

function checkSidecar(image, inspect) {
  if (!/^docker\.io\/cloudflare\/cloudflared@sha256:[a-f0-9]{64}$/.test(image))
    throw new Error("Unverified sidecar image on the ARM task definition");
  const { manifests } = inspect(image);
  for (const arch of ["amd64", "arm64"]) {
    if (
      !manifests?.some(
        ({ platform }) =>
          platform?.os === "linux" && platform.architecture === arch,
      )
    )
      throw new Error("The tunnel image must support ARM and x86 rollback");
  }
}

// The production connector shares the app image. Sandbox has a separate
// immutable Docker Hub image which must support both release directions.
function imageTarget(definition, application, inspect = inspectIndex) {
  const platform = imagePlatform(definition);
  if (platform === "linux/arm64") {
    for (const container of definition.containerDefinitions) {
      if (container === application) continue;
      if (
        container.name === "production-cloudflared" &&
        container.image === application.image
      )
        continue;
      checkSidecar(container.image, inspect);
    }
  }
  return { platform, revision: definition.revision };
}

module.exports = { imagePlatform, imageTarget };
