/** @jest-environment node */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "@jest/globals";
import { parse } from "yaml";

const workflow = (name) =>
  parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
const script = workflow("select-ci").jobs.select.steps[0].with.script;

async function decide({ key = "test-key", response, stale = "" }) {
  const pr = { number: 1, base: { sha: "base" }, head: { sha: "head" } };
  const content = Buffer.from("Codemap").toString("base64");
  const outputs = new Map();
  const warnings = [];
  const requests = [];
  const core = {
    setOutput: (name, value) => outputs.set(name, value),
    notice() {},
    warning: (message) => warnings.push(message),
  };
  const github = {
    rest: {
      pulls: {
        get: async () => ({
          data: {
            ...pr,
            base: { sha: stale === "base" ? "new" : "base" },
            head: { sha: stale === "head" ? "new" : "head" },
            changed_files: 1,
          },
        }),
        listFiles() {},
      },
      repos: {
        getContent: async () => ({
          data: { type: "file", encoding: "base64", content },
        }),
      },
    },
    paginate: async () => [{ filename: "docs/example.md" }],
  };

  await runInNewContext(`(async () => {\n${script}\n})()`, {
    AbortSignal,
    Buffer,
    core,
    context: {
      repo: { owner: "test", repo: "repo" },
      payload: { pull_request: pr },
    },
    fetch: async (_url, request) => {
      requests.push(JSON.parse(request.body));
      return response;
    },
    github,
    process: {
      env: { DECISIONS_API_KEY: key, CHECK_DESCRIPTION: "Storybook" },
    },
  });
  return { decision: outputs.get("decision"), requests, warnings };
}

const choice = (value) => ({
  ok: true,
  json: async () => ({
    answers: [{ type: "choice", name: "ci_check", choice: value }],
  }),
});

test.each(["run", "skip", "unsure"])(
  "accepts a valid %s response",
  async (value) => {
    const result = await decide({ response: choice(value) });
    expect(result.decision).toBe(value);
    expect(result.warnings).toEqual([]);
    expect(JSON.parse(result.requests[0].input)).toEqual({
      codemap: "Codemap",
      changedPaths: ["docs/example.md"],
    });
  },
);

test.each([
  ["HTTP error", { ok: false, status: 429 }, "HTTP 429"],
  ["invalid choice", choice("unknown"), "validate the Decisions API response"],
])("runs the check on %s", async (_name, response, reason) => {
  const result = await decide({ response });
  expect(result.decision).toBe("unsure");
  expect(result.warnings[0]).toContain(reason);
});

test.each([
  ["missing key", { key: "" }],
  ["changed PR head", { stale: "head" }],
  ["changed PR base", { stale: "base" }],
])("runs the check without calling Luna on %s", async (_name, options) => {
  const result = await decide(options);
  expect(result.decision).toBe("unsure");
  expect(result.requests).toEqual([]);
});

test("direct changes override a skip decision", () => {
  const { jobs } = workflow("ci");
  const filters = parse(jobs["pr-changes"].steps[0].with.filters);
  expect(filters.storybook).toEqual(
    expect.arrayContaining([
      ".github/workflows/ci.yml",
      ".github/workflows/ci-core.yml",
      ".github/workflows/select-ci.yml",
      ".storybook/**",
      "src/frontend/**",
      "src/utils/**",
      "src/services/meetingUpdateStatus.ts",
    ]),
  );
  expect(jobs["core-ci"].with.run_storybook).toContain(
    "needs.pr-changes.outputs.storybook != 'false'",
  );
});
