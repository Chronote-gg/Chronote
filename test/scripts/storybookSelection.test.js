/** @jest-environment node */
import { readFileSync } from "node:fs";
import { expect, test } from "@jest/globals";
import { parse } from "yaml";

const workflow = (name) =>
  parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
const { jobs } = workflow("ci");
const core = workflow("ci-core");
const filters = parse(jobs["pr-changes"].steps[0].with.filters);
const consumer = jobs["core-ci"].with;
const visual = jobs["visual-regression"];

test("asks the shared selector about all optional checks in one call", () => {
  const selector = jobs["ci-selection"];
  expect(selector.uses).toMatch(
    /^BITRATE-Labs\/ci-select\/\.github\/workflows\/select-ci\.yml@[0-9a-f]{40}$/,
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
  expect(filters.storybook).toContain(".storybook/**");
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
  expect(filters.visual_direct).toContain("scripts/visual/**");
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
