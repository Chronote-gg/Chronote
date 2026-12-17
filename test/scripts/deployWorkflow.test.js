/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "@jest/globals";
import { parse } from "yaml";
import { bash } from "./bash.js";

const DEPLOY_SCRIPT = "node scripts/deployment/deploy.cjs";
const SELECTED_DEPLOY_SCRIPT = 'node "scripts/deployment/$script.cjs"';
const MINIMUM_BACKEND_TIMEOUT_MINUTES = 360;
const FILES = ["deploy.yml", "deploy-staging.yml"];
const ASSUME_ROLE = "aws-actions/configure-aws-credentials@";

const read = (name) => readFileSync(`.github/workflows/${name}`, "utf8");
const runs = (job) => job.steps.map((step) => step.run ?? "");
const indexOfCommand = (job, command) =>
  runs(job).findIndex((run) =>
    [DEPLOY_SCRIPT, SELECTED_DEPLOY_SCRIPT].some((script) =>
      run.includes(`${script} ${command}`),
    ),
  );
const roleAssumptions = (job) =>
  job.steps.flatMap((step, index) =>
    step.uses?.startsWith(ASSUME_ROLE) ? [index] : [],
  );

describe.each(FILES)("%s", (name) => {
  const workflow = parse(read(name));
  const backend = workflow.jobs.deploybackend;

  test("the backend holds a lock that is never cancelled and outlasts the drain", () => {
    expect(backend.concurrency.group).toBeTruthy();
    expect(backend.concurrency["cancel-in-progress"]).toBe(false);
    expect(backend["timeout-minutes"]).toBeGreaterThanOrEqual(
      MINIMUM_BACKEND_TIMEOUT_MINUTES,
    );
    expect(workflow.jobs["drain-wait"]).toBeUndefined();
  });

  test("the backend waits for the drain and assumes the role again before the rollout", () => {
    const drain = indexOfCommand(backend, "wait-drain");
    const rollout = indexOfCommand(backend, "rollout");
    expect(drain).toBeGreaterThanOrEqual(0);
    expect(drain).toBeLessThan(rollout);
    const assumptions = roleAssumptions(backend);
    const beforeDrain = assumptions.find((index) => index < drain);
    expect(beforeDrain).toBeDefined();
    expect(
      backend.steps[beforeDrain].with["role-duration-seconds"],
    ).toBeGreaterThan((280 + 5) * 60);
    expect(assumptions.some((index) => index > drain && index < rollout)).toBe(
      true,
    );
  });

  test("ECS promotion follows the gated deployment of both finish workers", () => {
    const workers = backend.steps.findIndex(
      (step) =>
        step.run === "node scripts/deployment/deploy-finish-workers.cjs",
    );
    const build = backend.steps.findIndex(
      (step) => step.uses === "./.github/actions/build-finish-worker",
    );
    expect(build).toBeGreaterThan(indexOfCommand(backend, "wait-drain"));
    expect(build).toBeLessThan(workers);
    expect(workers).toBeGreaterThan(indexOfCommand(backend, "preflight"));
    expect(workers).toBeLessThan(indexOfCommand(backend, "rollout"));
    expect(backend.steps[workers].if).toContain(
      "vars.FINISH_WORKER_DEPLOY_PREFIX",
    );
  });

  test("the backend waits for a running Apply of its environment before anything else", () => {
    const environment = name === "deploy.yml" ? "production" : "sandbox";
    const wait = runs(backend).findIndex((run) =>
      run.includes(
        "node scripts/deployment/terraform-runs.cjs wait-apply-idle",
      ),
    );
    expect(backend.steps[wait].run).toBe(
      `node scripts/deployment/terraform-runs.cjs wait-apply-idle ${environment}`,
    );
    expect(backend.steps[wait].env).toEqual({
      GH_TOKEN: "${{ github.token }}",
    });
    expect(backend.permissions.actions).toBe("read");
    expect(wait).toBeLessThan(Math.min(...roleAssumptions(backend)));
    expect(wait).toBeLessThan(indexOfCommand(backend, "wait-drain"));
  });

  test("the backend runs preflight, rollout and wait-ready in order", () => {
    const order = ["preflight", "rollout", "wait-ready"].map((command) =>
      indexOfCommand(backend, command),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("the backend reserves time before mutating the service", () => {
    const guard = backend.steps.findIndex((step) =>
      step.run?.includes("Insufficient time for a safe backend rollout"),
    );
    const rollout = indexOfCommand(backend, "rollout");
    const ready = backend.steps[indexOfCommand(backend, "wait-ready")];
    const rollback = backend.steps[indexOfCommand(backend, "rollback")];
    expect(backend.steps[0].run).toContain("BACKEND_STARTED_AT");
    expect(guard).toBeGreaterThan(indexOfCommand(backend, "preflight"));
    expect(guard).toBeLessThan(rollout);
    const promote = backend.steps.findIndex(
      (step) => step.name === "Deploy and verify finish Lambda images",
    );
    expect(promote).toBeGreaterThan(guard);
    expect(promote).toBeLessThan(rollout);
    expect(backend.steps[guard].run).toContain("deadline_minutes=325");
    expect(backend.steps[guard].run).toContain(
      "deadline_minutes - " + backend.steps[promote]["timeout-minutes"],
    );
    expect(backend.steps[rollout].run).toContain("timeout 5m node");
    expect(ready.run).toContain(
      'timeout 16m node scripts/deployment/deploy.cjs wait-ready --release "$RELEASE"',
    );
    expect(5 + 16 + rollback["timeout-minutes"]).toBeLessThan(
      backend["timeout-minutes"] - 325,
    );
  });

  test("rollback runs only when the rollout or the ready wait failed and a previous image is known", () => {
    const rollback = backend.steps[indexOfCommand(backend, "rollback")];
    expect(rollback).toBeDefined();
    expect(rollback.if).toMatch(/^failure\(\) && /);
    expect(rollback.if).toContain(
      "(steps.rollout.outcome == 'failure' || steps.wait-ready.outcome == 'failure')",
    );
    expect(rollback.if).toContain("steps.rollout.outputs.previous_image != ''");
  });

  test("wait-ready and rollback consume the rollout step's outputs", () => {
    const rollout = backend.steps[indexOfCommand(backend, "rollout")];
    const ready = backend.steps[indexOfCommand(backend, "wait-ready")];
    const rollback = backend.steps[indexOfCommand(backend, "rollback")];
    expect(rollout.id).toBe("rollout");
    expect(ready.id).toBe("wait-ready");
    expect(ready.env.RELEASE).toBe("${{ steps.rollout.outputs.revision }}");
    expect(ready.run).toContain('--release "$RELEASE"');
    expect(rollback.env.PREVIOUS_IMAGE).toBe(
      "${{ steps.rollout.outputs.previous_image }}",
    );
    expect(rollback.env.PREVIOUS_TASK_DEFINITION).toBe(
      "${{ steps.rollout.outputs.previous_task_definition }}",
    );
    expect(rollback.env.ROLLOUT_CUTOVER).toBe(
      "${{ steps.rollout.outputs.cutover }}",
    );
    for (const [name, key] of [
      ["previous_task_definition", "previousTaskDefinition"],
      ["cutover", "cutover"],
    ])
      expect(rollout.run).toContain(
        `echo "${name}=$(jq -rs 'map(.${key} // empty) | last // ""' "$output")" >> "$GITHUB_OUTPUT"`,
      );
  });

  test("rollback is given only the previous image and revision and the marker state at rollout", () => {
    const rollback = backend.steps[indexOfCommand(backend, "rollback")];
    expect(Object.keys(rollback.env)).toEqual([
      "PREVIOUS_IMAGE",
      "PREVIOUS_TASK_DEFINITION",
      "ROLLOUT_CUTOVER",
    ]);
    const production = name === "deploy.yml";
    const script = production ? DEPLOY_SCRIPT : SELECTED_DEPLOY_SCRIPT;
    const run = rollback.run.trim();
    expect(production ? run : run.split("\n").at(-1)).toBe(
      `${script} rollback --image "$PREVIOUS_IMAGE" --previous-task-definition "$PREVIOUS_TASK_DEFINITION" --rollout-cutover "$ROLLOUT_CUTOVER"`,
    );
  });

  test("nothing references the removed coordinator, guard or break-glass", () => {
    expect(read(name)).not.toMatch(
      /coordinator\.cjs|production-writer-guard|break-glass/,
    );
  });
});

test("both workflows invoke the same deploy script", () => {
  for (const name of FILES) expect(read(name)).toContain(DEPLOY_SCRIPT);
  const scripts = FILES.map((name) =>
    [
      ...read(name).matchAll(/node (scripts\/deployment\/deploy[^\s]*\.cjs)/g),
    ].map((match) => match[1]),
  );
  expect(new Set(scripts.flat())).toEqual(
    new Set([
      "scripts/deployment/deploy.cjs",
      "scripts/deployment/deploy-finish-workers.cjs",
    ]),
  );
});

test("superseded pushes stop before setup or image builds and promotion still checks master", () => {
  const backend = parse(read("deploy.yml")).jobs.deploybackend;
  const { steps } = backend;
  const guards = steps.flatMap((step, index) =>
    step.run?.includes("/git/ref/heads/master") ? [index] : [],
  );
  expect(guards).toHaveLength(3);
  const [setup, afterDrain, promotion] = guards;
  expect(setup).toBeLessThan(
    steps.findIndex((step) => step.uses?.startsWith("actions/checkout@")),
  );
  expect(afterDrain).toBeGreaterThan(indexOfCommand(backend, "wait-drain"));
  expect(afterDrain).toBeLessThan(
    steps.findIndex((step) => step.id === "build-image"),
  );
  expect(steps[setup].run).toBe(steps[afterDrain].run);
  for (const index of [setup, afterDrain]) {
    expect(steps[index].if).toBe("github.event_name == 'push'");
    expect(steps[index].run).toContain("|| exit 0");
  }
  expect(promotion).toBeGreaterThan(indexOfCommand(backend, "preflight"));
  expect(promotion).toBeLessThan(
    steps.findIndex(
      (step) => step.name === "Deploy and verify finish Lambda images",
    ),
  );
  expect(steps[promotion].if).toBeUndefined();
  expect(steps[promotion].run).not.toContain("|| exit 0");
  expect(steps[promotion].run).toContain("exit 1");
});

test("partial deployment proof changes only integration and keeps the final gate", () => {
  const { jobs } = parse(read("deploy-ci.yml"));
  expect(jobs.proof.outputs.reuse).toBe("${{ steps.verify.outputs.reuse }}");
  expect(jobs.proof.steps).toContainEqual(
    expect.objectContaining({
      id: "verify",
      run: "node scripts/deployment/verified-pr-ci.cjs",
    }),
  );
  expect(jobs["full-ci"].with).toEqual({
    reuse_integration:
      "${{ needs.proof.result == 'success' && needs.proof.outputs.reuse == 'integration' }}",
  });
  const core = parse(read("ci-core.yml"));
  expect(core.on.workflow_call.inputs.reuse_integration.default).toBe(false);
  expect(core.jobs.integration.if).toBe(
    "github.event_name != 'push' || github.ref != 'refs/heads/master' || !inputs.reuse_integration",
  );
  expect(core.jobs["integration-images"].if).toBe(core.jobs.integration.if);
  expect(core.on.workflow_call.inputs.run_e2e.default).toBe(true);
  expect(core.jobs.e2e.if).toBe("inputs.run_e2e");
  expect(jobs.gate.steps[0].run).toContain(
    'test "$PROOF_RESULT" = success && test "$REUSE" = all && test "$FULL_CI_RESULT" = skipped',
  );
});

test("only the checkpoint storage fixture moves to the parallel image job", () => {
  const { jobs } = parse(read("ci-core.yml"));
  const host = jobs.integration;
  const images = jobs["integration-images"];
  expect(host.needs).toBeUndefined();
  expect(images.needs).toBeUndefined();
  expect(host.env.DEPLOYMENT_TEST_IMAGE).toBeUndefined();
  expect(host.steps.some((step) => step.uses?.startsWith("docker/"))).toBe(
    false,
  );
  expect(
    images.steps.some(
      (step) => step.uses === "./.github/actions/install-dependencies",
    ),
  ).toBe(false);
  const command = runs(host).find((run) =>
    run.includes("yarn test:integration"),
  );
  const [, pattern] = command.match(/--testPathIgnorePatterns='([^']+)'/);
  expect(pattern).toBe(
    String.raw`/node_modules/|/test/deployment/checkpointFinishStorage\.integration\.test\.ts$`,
  );
  const imageCommands = runs(images);
  const firstBuild = images.steps.findIndex((step) => step.with?.load);
  const loadModules = imageCommands.findIndex((run) =>
    run.includes("containerFixture.ts"),
  );
  const pull = imageCommands.indexOf(
    `docker pull ${host.services.dynamodb.image}`,
  );
  expect(loadModules).toBeGreaterThan(-1);
  expect(loadModules).toBeLessThan(firstBuild);
  expect(pull).toBeGreaterThan(-1);
  expect(
    imageCommands.indexOf("node test/deployment/checkpointFinishStorage.mjs"),
  ).toBeGreaterThan(pull);
});

test("unit and scenario jobs bound the FFmpeg install before running tests", () => {
  const { jobs } = parse(read("ci-core.yml"));
  for (const job of [jobs.test, jobs.integration]) {
    const install = job.steps.findIndex(
      (step) => step.run === "bash scripts/deployment/install-test-ffmpeg.sh",
    );
    expect(install).toBeGreaterThan(-1);
    expect(job.steps[install]["timeout-minutes"]).toBe(7);
    expect(install).toBeLessThan(
      runs(job).findIndex((run) => run.startsWith("yarn test")),
    );
  }
});

test.each([
  {
    scenario: "a stalled index refresh still allows a second FFmpeg download",
    elapsed: 180,
    refresh: 124,
    successOn: 2,
    limits: [90, 90],
    status: 0,
  },
  {
    scenario: "slow FFmpeg retries share the unused download budget",
    elapsed: 15,
    refresh: 0,
    successOn: 3,
    limits: [90, 255, 235],
    status: 0,
  },
  {
    scenario: "a persistent FFmpeg download failure reports its exit code",
    elapsed: 15,
    refresh: 0,
    successOn: 4,
    limits: [90, 255, 235],
    status: 1,
    error: "FFmpeg package download failed (exit 1).",
  },
  {
    scenario: "an exhausted budget never starts an unbounded FFmpeg download",
    elapsed: 270,
    refresh: 0,
    successOn: 2,
    limits: [90],
    status: 124,
    error: "FFmpeg package downloads exceeded the time limit.",
  },
])("$scenario", ({ elapsed, refresh, successOn, limits, status, error }) => {
  const installer = readFileSync(
    "scripts/deployment/install-test-ffmpeg.sh",
    "utf8",
  ).replace(/\r\n/g, "\n");
  const result = spawnSync(bash, ["-s"], {
    encoding: "utf8",
    input: `PATH=/empty
attempt=0
ready=false
ffmpeg() { "$ready"; }
ffprobe() { "$ready"; }
sudo() {
  case " $* " in
    *" --download-only "*)
      echo "download $2"
      (( ++attempt ))
      if (( attempt == 2 )); then SECONDS=$((SECONDS + 20)); fi
      (( attempt == ${successOn} )) ;;
    *" update "*) echo refresh; SECONDS=$((SECONDS + ${elapsed})); return ${refresh} ;;
    *" --no-download "*) echo install; ready=true ;;
    *) return 127 ;;
  esac
}
${installer}`,
  });
  expect(result.status).toBe(status);
  const downloads = [...result.stdout.matchAll(/^download (\d+)s$/gm)];
  expect(downloads).toHaveLength(limits.length);
  downloads.forEach(([, seconds], index) => {
    expect(Math.abs(Number(seconds) - limits[index])).toBeLessThanOrEqual(1);
  });
  expect(result.stdout.match(/^refresh$/gm)).toEqual(["refresh"]);
  expect(result.stdout.includes("install")).toBe(status === 0);
  expect(result.stderr.trim()).toBe(error ? `::error::${error}` : "");
});

test("both amd64 builds read shared layers without importing them for ARM", () => {
  const { jobs } = parse(read("ci-core.yml"));
  const builds = jobs["integration-images"].steps.filter(
    (step) => step.with?.load && !step.with.file,
  );
  expect(builds).toHaveLength(2);
  for (const { with: settings } of builds) {
    expect(settings["cache-from"]).toContain("scope=chronote-application,");
    expect(settings["cache-from"]).toContain("scope=chronote-finish-worker,");
  }
  expect(builds[0].with["cache-to"]).toContain(
    "github.event_name != 'pull_request'",
  );
  const ecs = parse(
    readFileSync(".github/actions/build-ecs/action.yml", "utf8"),
  );
  const application = ecs.runs.steps.find(
    (step) => step.with?.target === "application",
  );
  expect(application.with["cache-from"]).toContain(
    "steps.target.outputs.platform == 'linux/amd64' && 'type=gha,scope=chronote-finish-worker,",
  );
});

test("the integration suite builds and smoke-tests the Lambda image offline", () => {
  const ci = parse(read("ci-core.yml"));
  const steps = ci.jobs["integration-images"].steps;
  const build = steps.findIndex(
    (step) => step.with?.target === "finish-worker",
  );
  const smoke = steps.findIndex((step) =>
    step.run?.includes("scripts/deployment/smoke-finish-workers.cjs"),
  );
  expect(build).toBeGreaterThan(0);
  expect(smoke).toBeGreaterThan(build);
  expect(steps[build].with["cache-to"]).toContain(
    "scope=chronote-finish-worker,mode=max",
  );
  expect(steps[smoke].run).toContain("--pull=never --network none");
});

test("Sandbox selects the tunnel runtime for rollout and rollback only in tunnel mode", () => {
  const backend = parse(read("deploy-staging.yml")).jobs.deploybackend;
  for (const command of ["rollout", "rollback"]) {
    const step = backend.steps[indexOfCommand(backend, command)];
    expect(step.run).toContain("script=deploy");
    expect(step.run).toContain(
      'if [[ "$SANDBOX_TUNNEL_MODE" == true ]]; then script=sandbox-runtime; fi',
    );
  }
  const ready = backend.steps[indexOfCommand(backend, "wait-ready")];
  expect(ready.run).toContain(
    "timeout 16m node scripts/deployment/sandbox-runtime.cjs start",
  );
});

test("Sandbox rollout retains the shared output capture and exit status", () => {
  const [production, sandbox] = FILES.map((name) => {
    const backend = parse(read(name)).jobs.deploybackend;
    return backend.steps[indexOfCommand(backend, "rollout")].run;
  });
  expect(
    sandbox
      .replace(/^script=deploy\n/m, "")
      .replace(
        /^if \[\[ "\$SANDBOX_TUNNEL_MODE" == true \]\]; then script=sandbox-runtime; fi\n/m,
        "",
      )
      .replace(SELECTED_DEPLOY_SCRIPT, DEPLOY_SCRIPT),
  ).toBe(production);
});
