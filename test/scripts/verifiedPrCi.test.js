/** @jest-environment node */
import { expect, test } from "@jest/globals";
import { verifiedPrCi } from "../../scripts/deployment/verified-pr-ci.cjs";

const repo = "Chronote-gg/Chronote";
const root = "repos/" + repo;
const deploy = "1".repeat(40);
const head = "2".repeat(40);
const tested = "3".repeat(40);
const tree = "4".repeat(40);
const sameRepo = { full_name: repo };

function provider() {
  const pr = {
    number: 661,
    merged_at: "2026-12-01T16:05:32Z",
    merge_commit_sha: deploy,
    base: { ref: "master", repo: sameRepo },
    head: { sha: head, repo: sameRepo },
  };
  const run = {
    id: 123,
    path: ".github/workflows/ci.yml",
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    head_sha: head,
    head_repository: sameRepo,
    referenced_workflows: [
      {
        path: repo + "/.github/workflows/ci-core.yml@" + tested,
        ref: "refs/pull/661/merge",
        sha: tested,
      },
    ],
  };
  const integration = {
    name: "Core CI / Deployment Integration",
    status: "completed",
    conclusion: "success",
  };
  const e2e = { ...integration, name: "Core CI / E2E Tests" };
  const jobs = [integration, e2e];
  const testedCommit = { sha: tested, tree: { sha: tree } };
  const responses = new Map([
    [root + "/commits/" + deploy + "/pulls", [pr]],
    [
      root +
        "/actions/workflows/ci.yml/runs?event=pull_request&per_page=1&head_sha=" +
        head,
      { workflow_runs: [run] },
    ],
    [root + "/actions/runs/123/jobs?per_page=100", { jobs }],
    [root + "/git/commits/" + tested, testedCommit],
    [root + "/git/commits/" + deploy, { sha: deploy, tree: { sha: tree } }],
  ]);
  return {
    pr,
    run,
    integration,
    e2e,
    jobs,
    testedCommit,
    get(path) {
      if (!responses.has(path)) throw new Error("No response for " + path);
      return responses.get(path);
    },
  };
}

test("reuses successful CI for the same tree under a different squash commit", () => {
  expect(verifiedPrCi(provider().get, repo, deploy)).toBe(123);
});

test.each([
  [
    "a different tested tree",
    ({ testedCommit }) => {
      testedCommit.tree.sha = "5".repeat(40);
    },
  ],
  [
    "missing tested revision",
    ({ run }) => {
      run.referenced_workflows = [];
    },
  ],
  [
    "a different PR merge ref",
    ({ run }) => {
      run.referenced_workflows[0].ref = "refs/pull/654/merge";
    },
  ],
  [
    "a newer PR run still pending",
    ({ run }) => {
      run.status = "in_progress";
    },
  ],
  [
    "failed PR CI",
    ({ run }) => {
      run.conclusion = "failure";
    },
  ],
  [
    "skipped integration",
    ({ integration }) => {
      integration.conclusion = "skipped";
    },
  ],
  [
    "skipped E2E",
    ({ e2e }) => {
      e2e.conclusion = "skipped";
    },
  ],
  [
    "missing E2E evidence",
    ({ jobs }) => {
      jobs.pop();
    },
  ],
  [
    "a fork PR",
    ({ pr }) => {
      pr.head.repo = { full_name: "external/Chronote" };
    },
  ],
  [
    "a PR merged at a different commit",
    ({ pr }) => {
      pr.merge_commit_sha = head;
    },
  ],
])("runs full CI for %s", (_label, change) => {
  const fixture = provider();
  change(fixture);
  expect(verifiedPrCi(fixture.get, repo, deploy)).toBeUndefined();
});

test("runs full CI when GitHub cannot return evidence", () => {
  const get = () => {
    throw new Error("API unavailable");
  };
  expect(verifiedPrCi(get, repo, deploy)).toBeUndefined();
});
