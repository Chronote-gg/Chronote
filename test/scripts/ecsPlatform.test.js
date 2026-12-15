/** @jest-environment node */
import { readFileSync } from "node:fs";
import { expect, test } from "@jest/globals";
import { parse } from "yaml";
import {
  imagePlatform,
  imageTarget,
} from "../../scripts/deployment/ecs-platform.cjs";
import { parseArguments } from "../../scripts/deployment/deploy.cjs";
import {
  CURRENT_ARN,
  FAMILY,
  NEW_IMAGE,
  PREVIOUS_IMAGE,
  harness,
  taskDefinition,
} from "./deployHarness.fixture.js";

const arm = { operatingSystemFamily: "LINUX", cpuArchitecture: "ARM64" };
const x86 = { operatingSystemFamily: "LINUX", cpuArchitecture: "X86_64" };
const options = { image: NEW_IMAGE, baseRevision: 8, platform: "linux/arm64" };

function transition(next = arm, current) {
  const previous = taskDefinition(7, PREVIOUS_IMAGE);
  previous.runtimePlatform = current;
  const base = taskDefinition(8, "repo");
  base.runtimePlatform = next;
  return harness({
    latestRevision: 8,
    definitions: { [CURRENT_ARN]: previous, [FAMILY]: base },
  });
}

test("the latest revision, explicit platform and CLI flags agree", async () => {
  const h = harness();
  await expect(h.deploy.buildTarget()).resolves.toEqual({
    platform: "linux/amd64",
    revision: 7,
  });
  expect(imagePlatform({ runtimePlatform: x86 })).toBe("linux/amd64");
  expect(
    parseArguments([
      "rollout",
      "--image",
      NEW_IMAGE,
      "--platform",
      "linux/arm64",
      "--base-revision",
      "8",
    ]),
  ).toEqual({ command: "rollout", options });
  for (const invalid of [
    { ...arm, operatingSystemFamily: "WINDOWS_SERVER_2022_CORE" },
    { cpuArchitecture: "AMD64" },
  ])
    expect(() => imagePlatform({ runtimePlatform: invalid })).toThrow(
      /Unsupported/,
    );
});

test("ARM checks both connector architectures and accepts the production app image", () => {
  const definition = transition().state.definitions[FAMILY];
  const [app, sidecar] = definition.containerDefinitions;
  const target = (arches) =>
    imageTarget(definition, app, () => ({
      manifests: arches.map((architecture) => ({
        platform: { os: "linux", architecture },
      })),
    }));
  expect(() => target([])).toThrow(/Unverified sidecar/);
  sidecar.image = "docker.io/cloudflare/cloudflared@sha256:" + "f".repeat(64);
  for (const arch of ["amd64", "arm64"])
    expect(() => target([arch])).toThrow(/ARM and x86/);
  expect(target(["arm64", "amd64"])).toEqual({
    platform: "linux/arm64",
    revision: 8,
  });
  sidecar.name = "production-cloudflared";
  sidecar.image = app.image;
  expect(target([]).platform).toBe("linux/arm64");
});

test.each([
  ["legacy x86 to ARM", undefined, arm, "linux/arm64"],
  ["explicit x86 to ARM", x86, arm, "linux/arm64"],
  ["ARM to x86", arm, x86, "linux/amd64"],
])(
  "%s rolls back the CPU and pinned image as a higher release",
  async (_, current, next, platform) => {
    const h = transition(next, current);
    await h.deploy.rollout({ ...options, platform });
    const [registered] = h.named("ecs.register-task-definition");
    expect(registered.params.runtimePlatform).toEqual(next);
    const failed = h.state.service.taskDefinition;
    h.state.definitions[failed] = {
      ...registered.params,
      revision: 9,
      taskDefinitionArn: failed,
    };
    h.state.latestRevision = 9;
    const rollback = {
      previousTaskDefinition: CURRENT_ARN,
      rolloutCutover: "present",
    };
    await expect(
      h.deploy.rollback({ ...rollback, image: NEW_IMAGE }),
    ).rejects.toThrow(/does not match/);
    await expect(
      h.deploy.rollback({ ...rollback, image: PREVIOUS_IMAGE }),
    ).rejects.toThrow(/rolled back.*revision 10/);
    const restored = h.named("ecs.register-task-definition")[1].params;
    expect(restored.runtimePlatform).toEqual(current);
    expect(restored.containerDefinitions[0].image).toBe(PREVIOUS_IMAGE);
    expect(restored.cpu).toBe("512");
    expect(h.state.service.taskDefinition).toMatch(/:10$/);
  },
);

test.each([
  ["stale task revision", { baseRevision: 7 }],
  ["wrong image platform", { platform: "linux/amd64" }],
  ["unknown template", { baseRevision: undefined }],
  ["unchanged digest", { image: PREVIOUS_IMAGE }],
])("an architecture switch fails closed on %s", async (_, change) => {
  const h = transition();
  await expect(h.deploy.rollout({ ...options, ...change })).rejects.toThrow(
    /ECS/,
  );
  expect(h.named("ecs.register-task-definition")).toHaveLength(0);
});

test("architecture changes cannot mask configuration drift or a missing cutover", async () => {
  for (const mutation of [
    (state) => {
      state.definitions[FAMILY].cpu = "1024";
    },
    (state) => {
      state.definitions[CURRENT_ARN].containerDefinitions[0].image =
        "repo:latest";
    },
    (state) => {
      state.registry = () => [];
    },
  ]) {
    const h = transition();
    mutation(h.state);
    await expect(h.deploy.buildTarget()).rejects.toThrow(/architecture alone/);
    await expect(h.deploy.rollout(options)).rejects.toThrow(
      /architecture alone/,
    );
    expect(h.named("ecs.register-task-definition")).toHaveLength(0);
  }
});

test.each(["deploy", "deploy-staging"])(
  "%s shares the pinned application build and keeps Lambda on x86",
  (name) => {
    const { steps } = parse(
      readFileSync(`.github/workflows/${name}.yml`, "utf8"),
    ).jobs.deploybackend;
    expect(steps.find((step) => step.id === "build-image").uses).toBe(
      "./.github/actions/build-ecs",
    );
    const rollout = steps.find((step) => step.id === "rollout");
    expect(rollout.env).toMatchObject({
      CANDIDATE_IMAGE: "${{ steps.build-image.outputs.image }}",
      IMAGE_PLATFORM: "${{ steps.build-image.outputs.platform }}",
      BASE_REVISION: "${{ steps.build-image.outputs.revision }}",
    });
    expect(rollout.run).toContain(
      '--platform "$IMAGE_PLATFORM" --base-revision "$BASE_REVISION"',
    );
    const action = parse(
      readFileSync(".github/actions/build-finish-worker/action.yml", "utf8"),
    );
    expect(
      action.runs.steps.find((step) => step.with?.target === "finish-worker")
        .with.platforms,
    ).toBe("linux/amd64");
  },
);

test("both connectors use one release index and the native ARM runner exercises the image", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");
  const tunnel = readFileSync("_infra/sandbox-tunnel.tf", "utf8");
  const pin = tunnel.match(
    /docker\.io\/cloudflare\/cloudflared@sha256:[a-f0-9]{64}/,
  )[0];
  expect(dockerfile).toContain(
    "COPY --from=" + pin + " /usr/local/bin/cloudflared",
  );
  const native = parse(readFileSync(".github/workflows/ci-core.yml", "utf8"))
    .jobs["arm-application"];
  expect(native["runs-on"]).toBe("ubuntu-24.04-arm");
  expect(
    native.steps.some((step) =>
      step.run?.includes("smoke-ecs.sh chronote-application:arm64 linux/arm64"),
    ),
  ).toBe(true);
});

test("ARM uses a separate immutable tag and rechecks the digest even on a cache hit", () => {
  const { steps } = parse(
    readFileSync(".github/actions/build-ecs/action.yml", "utf8"),
  ).runs;
  const select = steps.find((step) => step.id === "target");
  expect(select.run).toContain('linux/amd64) tag="$GITHUB_SHA"');
  expect(select.run).toContain('linux/arm64) tag="arm64-$GITHUB_SHA"');
  expect(
    steps.find((step) => step.with?.target === "application").with.platforms,
  ).toBe("${{ steps.target.outputs.platform }}");
  const pin = steps.find((step) => step.id === "pin");
  expect(pin.if).toBeUndefined();
  expect(pin.run).toContain('imagetools inspect "$pinned"');
  expect(pin.run).toContain('.os == "linux" and .architecture == "arm64"');
});
