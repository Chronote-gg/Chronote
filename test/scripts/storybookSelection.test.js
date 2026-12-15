/** @jest-environment node */
import { globSync, readFileSync } from "node:fs";
import { expect, test } from "@jest/globals";
import { buildSync } from "esbuild";
import picomatch from "picomatch";
import { parse } from "yaml";

const workflow = (name) =>
  parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
const { concurrency, jobs } = workflow("ci");
const core = workflow("ci-core");
const filters = parse(jobs["pr-changes"].steps[0].with.filters);
const consumer = jobs["core-ci"].with;
const visual = jobs["visual-regression"];

test("Core CI tolerates skipped or failed selection but respects PR cancellation", () => {
  expect(concurrency.group).toContain("github.event.pull_request.number");
  expect(concurrency["cancel-in-progress"]).toBe(true);
  expect(jobs["core-ci"].needs).toEqual(["pr-changes", "ci-selection"]);
  expect(jobs["core-ci"].if).toBe("${{ !cancelled() }}");
});

test("asks the shared selector about all optional checks in one call", () => {
  const selector = jobs["ci-selection"];
  expect(selector.uses).toBe(
    "BITRATE-Labs/ci-select/.github/workflows/select-ci.yml@v1",
  );
  expect(selector.if).toContain("github.run_attempt == 1");
  expect(selector.if).toContain(
    "github.event.pull_request.head.repo.full_name == github.repository",
  );
  expect(selector.if).toContain(
    "github.event.pull_request.user.login != 'dependabot[bot]'",
  );
  expect(selector.if).toContain(
    "!contains(github.event.pull_request.labels.*.name, 'ci:full')",
  );
  expect(Object.keys(JSON.parse(selector.with.checks))).toEqual([
    "storybook",
    "visual",
    "e2e",
  ]);
  expect(selector.with["context-path"]).toBe(
    "docs/engineering/architecture.md",
  );
});

test("always runs the affected checks when their direct inputs change", () => {
  for (const filter of [filters.storybook, filters.browser]) {
    expect(filter).toEqual(
      expect.arrayContaining([
        ".github/workflows/ci.yml",
        ".github/workflows/ci-core.yml",
        "src/frontend/**",
      ]),
    );
  }
  expect(filters.storybook).toEqual(
    expect.arrayContaining([".storybook/**", "apps/desktop/src/**"]),
  );
  expect(filters.browser).toEqual(
    expect.arrayContaining([
      "test/e2e/**",
      "src/api/**",
      "src/apps/**",
      "src/observability/**",
      "src/services/workerShutdown.ts",
      "src/index.ts",
      "src/webserver.ts",
    ]),
  );
  expect(filters.visual_direct).toEqual(
    expect.arrayContaining([
      "apps/desktop/**",
      "test/desktop/**",
      "scripts/visual/**",
    ]),
  );
  expect(consumer.run_storybook).toContain(
    "needs.pr-changes.outputs.storybook != 'false'",
  );
  expect(consumer.run_e2e).toContain(
    "needs.pr-changes.outputs.browser != 'false'",
  );
  expect(visual.if).toContain(
    "needs.pr-changes.outputs.visual_direct != 'false'",
  );
});

test("protects the shared utilities reached by browser code and fixtures", () => {
  // Ask the existing bundler for runtime dependencies, including re-exports.
  // Type-only references to the server router do not pull in the whole bot.
  const roots = [
    "src/frontend",
    ".storybook",
    "test/e2e",
    "apps/desktop/src",
    "scripts/visual",
  ];
  const { metafile } = buildSync({
    entryPoints: globSync(
      roots.map((root) => `${root}/**/*.{js,jsx,mjs,mts,ts,tsx}`),
    ),
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    loader: { ".png": "file", ".svg": "file", ".woff2": "file" },
    metafile: true,
    write: false,
    outdir: "out",
  });
  const utilities = Object.keys(metafile.inputs).filter((path) =>
    path.startsWith("src/utils/"),
  );
  expect(utilities).toContain("src/utils/meetingProcessing.ts");
  expect(utilities).toContain("src/utils/audioTranscript.ts");
  for (const paths of [filters.storybook, filters.browser]) {
    const protectedPath = picomatch(paths.flat(), { dot: true });
    expect(utilities.filter((path) => !protectedPath(path))).toEqual([]);
    expect(protectedPath("src/utils/daveLossTiming.ts")).toBe(false);
    expect(protectedPath("src/utils/opusDiagnosticDecoder.ts")).toBe(false);
  }
});

test("uses an explicit skip and keeps Core CI defaults for other callers", () => {
  for (const [id, condition] of [
    ["storybook", consumer.run_storybook],
    ["e2e", consumer.run_e2e],
    ["visual", visual.if],
  ]) {
    expect(condition).toContain("needs.ci-selection.result != 'success'");
    expect(condition).toContain(
      `!contains(needs.ci-selection.outputs.skip-list, ',${id},')`,
    );
  }
  expect(visual.if).toContain("github.event.pull_request.draft == false");
  expect(core.on.workflow_call.inputs.run_storybook.default).toBe(true);
  expect(core.on.workflow_call.inputs.run_e2e.default).toBe(true);
  expect(core.jobs.build.steps).toContainEqual(
    expect.objectContaining({
      if: "${{ !inputs.run_e2e }}",
      run: "yarn test:e2e test/e2e/mock-startup.spec.ts --workers=1",
    }),
  );
});
