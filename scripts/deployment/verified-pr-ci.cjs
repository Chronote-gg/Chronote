const { execFileSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");

const sha = /^[0-9a-f]{40}$/;
const deployProofJobs = [
  "Core CI / Deployment Integration",
  "Core CI / E2E Tests",
];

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
  const { jobs } = get(root + "/actions/runs/" + run.id + "/jobs?per_page=100");
  if (
    deployProofJobs.every((requiredJob) =>
      jobs.some(
        ({ name, status, conclusion }) =>
          name === requiredJob &&
          status === "completed" &&
          conclusion === "success",
      ),
    )
  )
    return { id: run.id, tested: workflow.sha };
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
      return run.id;
  } catch {
    // Missing provider evidence takes the full CI path.
  }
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
  const id = verifiedPrCi(
    get,
    process.env.GITHUB_REPOSITORY,
    process.env.GITHUB_SHA,
  );
  appendFileSync(process.env.GITHUB_OUTPUT, "reuse=" + Boolean(id) + "\n");
  const summary = id
    ? "Reusing successful PR CI run " + id + " because the Git trees match."
    : "Matching PR CI could not be verified. Running full CI.";
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
}

module.exports = { verifiedPrCi };
