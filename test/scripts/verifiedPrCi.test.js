/** @jest-environment node */
import { expect, test } from "@jest/globals";
import {
  deploymentCiReport,
  verifiedPrCi,
} from "../../scripts/deployment/verified-pr-ci.cjs";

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
  const listing = { jobs, total_count: jobs.length };
  const testedCommit = { sha: tested, tree: { sha: tree } };
  const responses = new Map([
    [root + "/commits/" + deploy + "/pulls", [pr]],
    [
      root +
        "/actions/workflows/ci.yml/runs?event=pull_request&per_page=1&head_sha=" +
        head,
      { workflow_runs: [run] },
    ],
    [root + "/actions/runs/123/jobs?per_page=100", listing],
    [root + "/git/commits/" + tested, testedCommit],
    [root + "/git/commits/" + deploy, { sha: deploy, tree: { sha: tree } }],
  ]);
  return {
    pr,
    run,
    integration,
    e2e,
    jobs,
    listing,
    testedCommit,
    get(path) {
      if (!responses.has(path)) throw new Error("No response for " + path);
      return responses.get(path);
    },
  };
}

test.each([
  ["success", "all", "Reusing successful PR CI run 123"],
  [
    "skipped",
    "integration",
    "Reusing Deployment Integration from matching PR run 123",
  ],
  ["failure", "none", "Running full CI"],
])(
  "reports the Actions output and summary when E2E concluded %s",
  (outcome, reuse, message) => {
    const fixture = provider();
    fixture.e2e.conclusion = outcome;
    expect(deploymentCiReport(fixture.get, repo, deploy)).toEqual({
      output: `reuse=${reuse}\n`,
      summary: expect.stringContaining(message),
    });
  },
);

test("reports the missing job count while keeping every deployment check", () => {
  const fixture = provider();
  fixture.listing.total_count = 101;
  expect(deploymentCiReport(fixture.get, repo, deploy)).toEqual({
    output: "reuse=none\n",
    summary: expect.stringContaining("GitHub returned only 2 of 101 PR jobs"),
  });
});

test("reuses successful CI for the same tree under a different squash commit", () => {
  expect(verifiedPrCi(provider().get, repo, deploy)).toEqual({
    id: 123,
    reuse: "all",
  });
});

test("reuses only integration when E2E explicitly skipped on the deployed tree", () => {
  const fixture = provider();
  fixture.e2e.conclusion = "skipped";
  expect(verifiedPrCi(fixture.get, repo, deploy)).toEqual({
    id: 123,
    reuse: "integration",
  });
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
    "failed E2E",
    ({ e2e }) => {
      e2e.conclusion = "failure";
    },
  ],
  [
    "unfinished E2E",
    ({ e2e }) => {
      e2e.status = "in_progress";
      e2e.conclusion = "skipped";
    },
  ],
  [
    "ambiguous integration results",
    ({ jobs, listing, integration }) => {
      jobs.push({ ...integration, conclusion: "failure" });
      listing.total_count = jobs.length;
    },
  ],
  [
    "ambiguous E2E results",
    ({ jobs, listing, e2e }) => {
      jobs.push({ ...e2e });
      listing.total_count = jobs.length;
    },
  ],
  [
    "an incomplete job list",
    ({ listing }) => {
      listing.total_count = 101;
    },
  ],
  [
    "an unknown job count",
    ({ listing }) => {
      delete listing.total_count;
    },
  ],
  [
    "missing integration evidence",
    ({ jobs, listing }) => {
      jobs.shift();
      listing.total_count = jobs.length;
    },
  ],
  [
    "missing E2E evidence",
    ({ jobs, listing }) => {
      jobs.pop();
      listing.total_count = jobs.length;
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
  for (const outcome of ["success", "skipped"]) {
    const fixture = provider();
    fixture.e2e.conclusion = outcome;
    change(fixture);
    expect(verifiedPrCi(fixture.get, repo, deploy)).toBeUndefined();
  }
});

test("runs full CI when GitHub cannot return evidence", () => {
  const get = () => {
    throw new Error("API unavailable");
  };
  expect(verifiedPrCi(get, repo, deploy)).toBeUndefined();
});
