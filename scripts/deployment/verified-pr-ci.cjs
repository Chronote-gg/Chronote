const { execFileSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");

const sha = /^[0-9a-f]{40}$/;

function completedResult(jobs, name) {
  const matches = jobs.filter((job) => job.name === name);
  if (matches.length === 1 && matches[0].status === "completed")
    return matches[0].conclusion;
}

function verifiedChecks({ jobs, total_count: count }) {
  if (!Array.isArray(jobs) || jobs.length !== count) return;
  if (
    completedResult(jobs, "Core CI / Deployment Integration") !== "success" ||
    completedResult(jobs, "Core CI / Deployment Images") !== "success"
  )
    return;
  const e2e = completedResult(jobs, "Core CI / E2E Tests");
  if (e2e === "success") return "all";
  if (e2e === "skipped") return "integration";
}

function latestMatchingRun(get, repo, root, pr) {
  const { workflow_runs: runs } = get(
    root +
      "/actions/workflows/ci.yml/runs?event=pull_request&per_page=1&head_sha=" +
      pr.head.sha,
  );
  const run = runs[0];
  if (
    run?.path !== ".github/workflows/ci.yml" ||
    run.event !== "pull_request" ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.head_sha !== pr.head.sha ||
    run.head_repository?.full_name !== repo ||
    !Number.isSafeInteger(run.id)
  )
    return;

  // The run's head_sha identifies the PR branch, which is not the revision
  // checked out by Core CI. GitHub records that revision on the reusable call.
  const workflow = run.referenced_workflows?.find(
    ({ ref, path, sha: tested }) =>
      ref === "refs/pull/" + pr.number + "/merge" &&
      sha.test(tested) &&
      path === repo + "/.github/workflows/ci-core.yml@" + tested,
  );
  if (!workflow) return;
  const reuse = verifiedChecks(
    get(root + "/actions/runs/" + run.id + "/jobs?per_page=100"),
  );
  if (reuse) return { id: run.id, tested: workflow.sha, reuse };
}

function verifiedPrCi(get, repo, commit) {
  if (!sha.test(commit)) return;
  const root = "repos/" + repo;
  try {
    const prs = get(root + "/commits/" + commit + "/pulls");
    const pr = prs.find(
      (p) =>
        p.merged_at &&
        p.merge_commit_sha === commit &&
        p.base?.ref === "master" &&
        p.base.repo?.full_name === repo &&
        p.head?.repo?.full_name === repo &&
        sha.test(p.head.sha) &&
        Number.isSafeInteger(p.number),
    );
    if (!pr) return;
    const run = latestMatchingRun(get, repo, root, pr);
    if (!run) return;
    const tested = get(root + "/git/commits/" + run.tested);
    const deployed = get(root + "/git/commits/" + commit);
    const tree = tested.tree?.sha;
    if (
      tested.sha === run.tested &&
      deployed.sha === commit &&
      sha.test(tree) &&
      tree === deployed.tree?.sha
    )
      return { id: run.id, reuse: run.reuse };
  } catch {
    // Missing provider evidence takes the full CI path.
  }
}

function deploymentCiReport(get, repo, commit) {
  let summary = "Matching PR CI could not be verified. Running full CI.";
  const read = (path) => {
    const result = get(path);
    if (
      Array.isArray(result?.jobs) &&
      Number.isSafeInteger(result.total_count) &&
      result.jobs.length < result.total_count
    ) {
      summary = `GitHub returned only ${result.jobs.length} of ${result.total_count} PR jobs. Running full CI because the job list is incomplete.`;
    }
    return result;
  };
  const proof = verifiedPrCi(read, repo, commit);
  if (proof?.reuse === "all")
    summary = `Reusing successful PR CI run ${proof.id} because the Git trees match.`;
  if (proof?.reuse === "integration")
    summary = `Reusing Deployment Integration and Deployment Images from matching PR run ${proof.id}. PR E2E skipped, so E2E and the remaining checks run here.`;
  return {
    output: `reuse=${proof?.reuse ?? "none"}\n`,
    summary: summary + "\n",
  };
}

if (require.main === module) {
  const get = (path) =>
    JSON.parse(
      execFileSync("gh", ["api", path], {
        encoding: "utf8",
        timeout: 10000,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
  const report = deploymentCiReport(
    get,
    process.env.GITHUB_REPOSITORY,
    process.env.GITHUB_SHA,
  );
  appendFileSync(process.env.GITHUB_OUTPUT, report.output);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.summary);
}

module.exports = { deploymentCiReport, verifiedPrCi };
