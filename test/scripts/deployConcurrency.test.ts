/** @jest-environment node */
import { readFileSync } from "node:fs";
import { test, expect } from "@jest/globals";
import { parse } from "yaml";

// Production deploy concurrency is per job, not per workflow, so that a rapid
// second merge cancels stale CI without ever cancelling a deploy that has
// started. These assertions pin the properties that safety rests on, because
// every one of them fails silently rather than loudly if it regresses.

type Job = {
  if?: string;
  uses?: string;
  steps?: {
    if?: string;
    name?: string;
    run?: string;
    env?: Record<string, string>;
  }[];
  needs?: string | string[];
  environment?: string;
  concurrency?: {
    group: string;
    "cancel-in-progress": boolean | string;
    queue?: string;
  };
};
type Workflow = { concurrency?: unknown; jobs: Record<string, Job> };

const readWorkflow = (name: string) =>
  parse(readFileSync(`.github/workflows/${name}`, "utf8")) as Workflow;
const deployment = readWorkflow("deploy.yml");

const CI_JOB = "ci";
const WORKER_ROLLBACK_JOB = "rollback-finish-workers";
const WORKER_ROLLBACK_APPROVAL_JOB = "approve-finish-worker-rollback";
const deployJobs = Object.entries(deployment.jobs).filter(
  ([id]) =>
    id !== CI_JOB &&
    id !== "release-scope" &&
    id !== "reject-conflicting-finish-worker-inputs" &&
    id !== WORKER_ROLLBACK_JOB &&
    id !== WORKER_ROLLBACK_APPROVAL_JOB,
);

// A workflow-level group holds a newer run entirely pending, so its CI never
// starts and cannot supersede the stale CI from the previous push. Restoring
// one would silently undo the whole change.
test("deploy.yml has no workflow-level concurrency group", () => {
  expect(deployment.concurrency).toBeUndefined();
});

// One group across both events, so at most one master CI is alive and the
// newest run wins. Scoping the group by event instead would let a dispatch of
// an older commit finish CI late and publish over a newer push, rolling the
// backend, frontend and promoted prompts back, so the group must not vary.
test("CI is cancellable and shares one group across every event", () => {
  const ci = deployment.jobs[CI_JOB].concurrency;
  expect(ci?.group).toBe("chronote-master-ci");
  expect(ci?.group).not.toContain("github.event_name");
  expect(ci?.["cancel-in-progress"]).toBe(true);
});

test("reuse and full fallback share the cancellable CI job", () => {
  expect(deployment.jobs.ci.uses).toBe("./.github/workflows/deploy-ci.yml");
  const { jobs } = readWorkflow("deploy-ci.yml");
  expect(jobs["full-ci"].uses).toBe("./.github/workflows/ci-core.yml");
  expect(jobs["full-ci"].if).toContain("needs.proof.outputs.reuse != 'true'");
  expect(jobs.gate.needs).toEqual(["proof", "full-ci"]);
});

test("offline smoke tests the local image before pushing a new build", () => {
  const { runs } = parse(
    readFileSync(".github/actions/build-ecs/action.yml", "utf8"),
  ) as { runs: Job };
  const step = runs.steps?.find((step) => step.run?.includes("smoke-ecs.sh"));
  expect(step?.if).toBe("steps.target.outputs.needs_build == 'true'");
  expect(step?.run).toMatch(
    /smoke-ecs\.sh "\$IMAGE" "\$PLATFORM"\n.*docker push "\$IMAGE"/,
  );
  const smoke = readFileSync("scripts/deployment/smoke-ecs.sh", "utf8");
  expect(smoke).toContain("--pull=never --network none");
  expect(smoke).toContain("runtime-smoke.mjs --compiled");
  expect(smoke).toContain("daveAuthenticatedActivation.test.js");
});

test("no deploy job can be cancelled once it starts", () => {
  expect(deployJobs.length).toBeGreaterThan(0);
  for (const [id, job] of deployJobs) {
    expect(`${id}: ${JSON.stringify(job.concurrency)}`).toContain(
      '"cancel-in-progress":false',
    );
  }
});

// GitHub keeps at most one pending entry per concurrency group and a newer
// pending entry cancels the older one rather than queueing behind it. Two
// deploy jobs sharing a group would therefore drop one of them silently, and
// deploy-frontend, promote-prompts and sync-openai-connection all become ready
// the moment deploybackend succeeds.
test("every application deploy job has a group of its own", () => {
  const groups = deployJobs.map(([, job]) => job.concurrency?.group);
  expect(new Set(groups).size).toBe(groups.length);
  for (const group of groups) expect(group).toBeTruthy();
});

// The backend holds the drain wait and the rollout under one lock, so no run
// can roll out while another run's older task is still draining.
test("the backend deploy holds the production rollout lock", () => {
  expect(deployment.jobs.deploybackend.concurrency?.group).toBe(
    "backend-rollout-production",
  );
});

test("worker-only rollback serializes with backend rollout and requires production approval", () => {
  const rollback = deployment.jobs[WORKER_ROLLBACK_JOB];
  expect(rollback.concurrency).toEqual(
    deployment.jobs.deploybackend.concurrency,
  );
  expect(rollback.concurrency?.queue).toBe("max");
  expect(rollback.environment).toBe("production-deploy");
  expect(rollback.needs).toBe(WORKER_ROLLBACK_APPROVAL_JOB);
  const approval = deployment.jobs[WORKER_ROLLBACK_APPROVAL_JOB];
  expect(approval.environment).toBe("production");
  expect(approval.concurrency).toBeUndefined();
  expect(approval.if).toContain("inputs.finish_worker_rollback_digest");
  expect(approval.if).toContain("inputs.finish_worker_preflight_digest");
  const rejection = deployment.jobs["reject-conflicting-finish-worker-inputs"];
  expect(rejection.environment).toBeUndefined();
  const conflict =
    "inputs.finish_worker_preflight_digest && (inputs.finish_worker_rollback_digest || inputs.retire_older_tasks)";
  expect(approval.if).toContain("!(" + conflict + ")");
  expect(rejection.if?.replaceAll(/\s+/g, " ")).toContain(conflict);
  expect(
    rollback.steps?.find(
      (step) => step.name === "Restore and verify both Lambda images",
    )?.if,
  ).toContain("inputs.finish_worker_preflight_digest == ''");
  expect(
    rollback.steps?.find(
      (step) => step.name === "Dry-run both Lambda image updates",
    )?.env,
  ).toMatchObject({
    FINISH_WORKER_MODE: "preflight",
    FINISH_WORKER_PREFLIGHT_DIGEST:
      "${{ inputs.finish_worker_preflight_digest }}",
  });
  expect(approval.if).toContain("github.ref == 'refs/heads/master'");
  expect(deployment.jobs.ci.if).toContain(
    "!inputs.finish_worker_rollback_digest",
  );
});

// This is what makes cancelling CI safe: a cancelled job skips everything
// downstream of it, so no deploy job can begin on a run whose CI was killed.
test("every application deploy job depends on CI, directly or transitively", () => {
  const needsOf = (id: string): string[] => {
    const needs = deployment.jobs[id]?.needs;
    if (!needs) return [];
    return Array.isArray(needs) ? needs : [needs];
  };
  const reachesCi = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const needs = needsOf(id);
    return needs.includes(CI_JOB) || needs.some((n) => reachesCi(n, seen));
  };
  for (const [id] of deployJobs) {
    expect(`${id} reaches ci: ${reachesCi(id)}`).toBe(`${id} reaches ci: true`);
  }
});

// Deploy jobs run under the repository variable DEPLOY_ENVIRONMENT (set to the
// unreviewed production-deploy environment once it is provisioned) and fall
// back to the reviewed production environment while the variable is unset.
// retire_older_tasks is a boolean input (absent on push), so the gate is true
// only for a dispatch that asked to retire. Every deploy job shares it, so such
// a dispatch publishes nothing, docs included, without a human approval.
const DEPLOY_ENVIRONMENT_EXPRESSION =
  "${{ (github.event_name == 'workflow_dispatch' && inputs.retire_older_tasks) && 'production' || vars.DEPLOY_ENVIRONMENT || 'production' }}";
test("a dispatch that retires older tasks runs every deploy job in production", () => {
  expect(deployJobs.length).toBe(5);
  for (const [id, job] of deployJobs)
    expect(`${id}: ${job.environment}`).toBe(
      `${id}: ${DEPLOY_ENVIRONMENT_EXPRESSION}`,
    );
  const input = (
    deployment as unknown as {
      on: {
        workflow_dispatch: {
          inputs: { retire_older_tasks: { type: string; default: boolean } };
        };
      };
    }
  ).on.workflow_dispatch.inputs.retire_older_tasks;
  expect(input).toMatchObject({ type: "boolean", default: false });
});

// A pending Apply and a pending deploy in one group would displace each other,
// so Apply keeps only its own group and the deploy waits for it instead.
test("Terraform Apply does not take the backend rollout lock", () => {
  expect(
    readWorkflow("terraform-apply.yml").jobs.apply.concurrency,
  ).toBeUndefined();
});
