/** @jest-environment node */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { expect, test } from "@jest/globals";
import { parse } from "yaml";

const action = "./.github/actions/install-dependencies";
const workflow = (name) =>
  parse(readFileSync(`.github/workflows/${name}.yml`, "utf8")).jobs;
const install = (job) =>
  job.steps.find((step) => step.name === "Install dependencies");
const steps = () =>
  parse(readFileSync(action + "/action.yml", "utf8")).runs.steps;

test("the host install cache leaves the native test build and Docker independent", () => {
  const core = workflow("ci-core");
  expect(install(core.test).run).toBe(
    "bash scripts/ci-install-dependencies.sh",
  );
  expect(
    core.test.steps.some((s) => s.run?.includes("cargo +1.88.0 test")),
  ).toBe(true);
  for (const [name, job] of Object.entries(core)) {
    if (name !== "test" && install(job)) expect(install(job).uses).toBe(action);
  }
  const visual = install(workflow("ci")["visual-regression"]);
  expect(visual.uses).toBe(action);
  expect(visual.with["ignore-scripts"]).toBe("true");
  const deploy = workflow("deploy");
  for (const job of [
    "deploy-docs",
    "deploybackend",
    "deploy-frontend",
    "promote-prompts",
    "sync-openai-connection",
  ]) {
    expect(install(deploy[job]).uses).toBe(action);
  }
  expect(install(deploy["deploy-docs"]).if).toContain(
    "steps.docs-config.outputs.enabled",
  );
});

test("Windows visual tests cache browsers without archiving the Yarn download cache", () => {
  const visual = workflow("ci")["visual-regression"];
  const setup = visual.steps.find((step) => step.name === "Set up Node");
  expect(setup.with.cache).toBeUndefined();
  expect(setup.with["package-manager-cache"]).toBe(false);
  expect(
    visual.steps.find((step) => step.id === "pw-cache-visual").uses,
  ).toMatch(/^actions\/cache@/);
});

test("native cache identity covers the exact source, runner and loader", () => {
  const [source, cache] = steps();
  expect(source.if).toContain("github.run_attempt == 1");
  expect(source.if).toContain("ci:full");
  expect(source.if).toContain("github.event_name == 'push'");
  expect(source.run).toContain("HEAD:native/davey");
  expect(source.run).toContain("ImageOS");
  expect(source.run).toContain(
    "::warning::Cannot identify the Davey source or runner image",
  );
  expect(cache.uses).toBe("actions/cache@v6");
  expect(cache.with["restore-keys"]).toBeUndefined();
  for (const input of [
    "runner.os",
    "runner.arch",
    "steps.source.outputs.target",
    ".nvmrc",
    "scripts/build-native-davey.mjs",
    "patches/@snazzah+davey+*.patch",
    "yarn.lock",
  ]) {
    expect(cache.with.key).toContain(input);
  }
});

test("only an exact, loadable binding is used and ignored lifecycle scripts stay optional", () => {
  const root = mkdtempSync(join(tmpdir(), "chronote native "));
  const binary = "node_modules/@snazzah/davey/chronote-native.node";
  const cached = join(root, "chronote-davey.node");
  const bash =
    process.platform === "win32"
      ? join(process.env.ProgramFiles, "Git/bin/bash.exe")
      : "bash";
  try {
    mkdirSync(join(root, "scripts"));
    writeFileSync(
      join(root, "scripts/ci-install-dependencies.sh"),
      [
        'printf "%s\\n%s" "${DAVEY_NATIVE_ARTIFACT:-source}" "$*" > observed',
        "mkdir -p node_modules/@snazzah/davey",
        'cp "$TEST_BINDING" ' + binary,
      ].join("\n"),
    );
    const run = (hit, ignoreScripts, message) => {
      const output = execFileSync(
        bash,
        ["-eo", "pipefail", "-c", steps().at(-1).run],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            RUNNER_TEMP: root,
            TEST_BINDING: resolve(binary),
            CACHE_HIT: hit,
            IGNORE_SCRIPTS: ignoreScripts,
            DAVEY_NATIVE_ARTIFACT: "",
          },
          stdio: "pipe",
        },
      );
      if (message) expect(output).toContain(message);
      else expect(output).not.toContain("::warning::");
      return readFileSync(join(root, "observed"), "utf8").split("\n");
    };
    copyFileSync(binary, cached);
    expect(run("false", "false")).toEqual(["source", ""]);
    expect(
      run("true", "true", "::notice::Reusing verified Davey binding"),
    ).toEqual([
      expect.stringContaining("chronote-davey.node"),
      "--ignore-scripts",
    ]);
    writeFileSync(cached, "invalid binding");
    const rejected = "::warning::Restored Davey binding is missing or unusable";
    expect(run("true", "false", rejected)).toEqual(["source", ""]);
    rmSync(cached, { force: true });
    expect(run("true", "false", rejected)).toEqual(["source", ""]);
    expect(run("", "false")).toEqual(["source", ""]);
    expect(readFileSync(cached)).toEqual(readFileSync(binary));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
