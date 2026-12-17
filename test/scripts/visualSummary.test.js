/** @jest-environment node */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { expect, test } from "@jest/globals";

function summarize(outcome, withDiff = false) {
  const dir = mkdtempSync(join(tmpdir(), "visual-summary-"));
  try {
    if (withDiff) writeFileSync(join(dir, "settings-diff.png"), "");
    return execFileSync(
      process.execPath,
      ["scripts/visual/summarize.js", "--results", dir],
      {
        encoding: "utf8",
        env: { ...process.env, VISUAL_TEST_OUTCOME: outcome },
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.each(["failure", "skipped", "cancelled", "", undefined])(
  "a %s run without screenshots cannot report a clean comparison",
  (outcome) => {
    const summary = summarize(outcome);
    expect(summary).toContain("Visual tests failed or did not finish");
    expect(summary).not.toContain("No visual diffs detected");
  },
);

test("a failed test still reports its screenshot differences", () => {
  const summary = summarize("failure", true);
  expect(summary).toContain("Visual tests failed or did not finish");
  expect(summary).toContain("- settings");
});

test("a successful run without diffs reports a clean comparison", () => {
  expect(summarize("success")).toContain("No visual diffs detected");
});
