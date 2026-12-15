/** @jest-environment node */
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { expect, jest, test } from "@jest/globals";
import { parse } from "yaml";
import { preflight } from "../../scripts/deployment/preflight-credentials.cjs";

const fixture = (environment = "prod") => {
  const prefix = `meeting-notes-${environment}`;
  const env = {
    SECRETS_PREFIX: prefix,
    ECS_TASK_FAMILY: `${prefix}-bot-task`,
    AWS_REGION: "us-east-1",
    EXPECTED_ACCOUNT_ID: "123456789012",
    BASE_REVISION: "8",
  };
  const scope = `${env.AWS_REGION}:${env.EXPECTED_ACCOUNT_ID}`;
  const parameters = (slug) =>
    `arn:aws:ssm:${scope}:parameter/${prefix}/${slug}`;
  const secrets = [
    "DISCORD_BOT_TOKEN",
    "DISCORD_CLIENT_SECRET",
    "OAUTH_SECRET",
    "OPENAI_API_KEY",
    "LANGFUSE_PUBLIC_KEY",
    "LANGFUSE_SECRET_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
  ].map((name) => ({
    name,
    valueFrom: `arn:aws:secretsmanager:${scope}:secret:${prefix}/${name.toLowerCase().replaceAll("_", "-")}-abc123`,
  }));
  const taskDefinition = {
    family: env.ECS_TASK_FAMILY,
    taskDefinitionArn: `arn:aws:ecs:${scope}:task-definition/${env.ECS_TASK_FAMILY}:8`,
    revision: 8,
    containerDefinitions: [
      {
        environment: [{ name: "DDB_TABLE_PREFIX", value: `${prefix}-` }],
        secrets,
      },
      { secrets: [{ name: "TUNNEL_CRED_CONTENTS", valueFrom: "sidecar" }] },
    ],
  };
  const tags = [
    { Key: "Environment", Value: environment },
    { Key: "Project", Value: "meeting-notes-discord-bot" },
  ];
  const versions = [{ VersionStages: ["AWSCURRENT"] }];
  const aws = jest.fn(async (service, operation) => {
    switch (`${service}:${operation}`) {
      case "ecs:describe-task-definition":
        return { taskDefinition };
      case "ssm:list-tags-for-resource":
        return { TagList: tags };
      case "secretsmanager:list-secret-version-ids":
        return { Versions: versions };
      default:
        throw new Error("Unexpected permission");
    }
  });
  return { aws, env, tags, versions, parameters, taskDefinition, secrets };
};

test("default deployment keeps all eight AWSCURRENT checks with no parameter calls", async () => {
  const { aws, env, secrets } = fixture();
  await preflight(aws, env);
  expect(aws.mock.calls).toEqual([
    [
      "ecs",
      "describe-task-definition",
      { taskDefinition: env.ECS_TASK_FAMILY },
    ],
    ...secrets.map(({ valueFrom }) => [
      "secretsmanager",
      "list-secret-version-ids",
      { SecretId: valueFrom },
    ]),
  ]);
});

test.each(["prod", "sandbox"])(
  "mixed %s deployment reads only the selected parameter's tags",
  async (environment) => {
    const { aws, env, parameters, secrets } = fixture(environment);
    secrets[1].valueFrom = parameters("discord-client-secret");
    await preflight(aws, env);
    expect(aws.mock.calls.filter(([service]) => service === "ssm")).toEqual([
      [
        "ssm",
        "list-tags-for-resource",
        {
          ResourceType: "Parameter",
          ResourceId: `/${env.SECRETS_PREFIX}/discord-client-secret`,
        },
      ],
    ]);
    expect(
      aws.mock.calls.filter(([service]) => service === "secretsmanager"),
    ).toHaveLength(7);
  },
);

test("both parameter readers work after their old entries are retired", async () => {
  const { aws, env, parameters, secrets } = fixture();
  secrets[1].valueFrom = parameters("discord-client-secret");
  secrets[7].valueFrom = parameters("stripe-webhook-secret");
  await preflight(aws, env);
  expect(
    aws.mock.calls.filter(([service]) => service === "secretsmanager"),
  ).toHaveLength(6);
});

test.each([
  [
    "wrong parameter owner",
    ({ parameters, secrets, tags }) => {
      secrets[1].valueFrom = parameters("discord-client-secret");
      tags[0].Value = "sandbox";
    },
  ],
  [
    "wrong parameter account",
    ({ parameters, secrets }) => {
      secrets[1].valueFrom = parameters("discord-client-secret").replace(
        "123456789012",
        "012345678901",
      );
    },
  ],
  [
    "different secret's path",
    ({ parameters, secrets }) => {
      secrets[1].valueFrom = parameters("stripe-webhook-secret");
    },
  ],
  [
    "shared reader",
    ({ parameters, secrets }) => {
      secrets[0].valueFrom = parameters("discord-bot-token");
    },
  ],
  [
    "JSON selector",
    ({ secrets }) => {
      secrets[1].valueFrom += ":field::";
    },
  ],
  [
    "non-current version",
    ({ versions }) => {
      versions[0].VersionStages = ["AWSPREVIOUS"];
    },
  ],
  ["duplicate reference", ({ secrets }) => secrets.push(secrets[1])],
  ["missing reference", ({ secrets }) => secrets.pop()],
  [
    "optional unreviewed reader",
    ({ secrets, parameters }) => {
      secrets.push({
        name: "NOTION_CLIENT_SECRET",
        valueFrom: parameters("discord-client-secret"),
      });
    },
  ],
  [
    "missing parameter tags",
    ({ secrets, parameters, tags }) => {
      secrets[7].valueFrom = parameters("stripe-webhook-secret");
      tags.length = 0;
    },
  ],
  [
    "ambiguous app",
    ({ taskDefinition }) =>
      taskDefinition.containerDefinitions.push(
        taskDefinition.containerDefinitions[0],
      ),
  ],
  [
    "wrong task",
    ({ taskDefinition }) => {
      taskDefinition.revision++;
    },
  ],
  [
    "task revision changed during the build",
    ({ env }) => {
      env.BASE_REVISION = "7";
    },
  ],
  [
    "wrong family",
    ({ env }) => {
      env.ECS_TASK_FAMILY = "other";
    },
  ],
])("rejects %s", async (_case, change) => {
  const state = fixture();
  change(state);
  await expect(preflight(state.aws, state.env)).rejects.toThrow();
});

async function runCommand({ aws, env }) {
  const script = readFileSync(
    "scripts/deployment/preflight-credentials.cjs",
    "utf8",
  );
  const module = {};
  const require = Object.assign(() => ({ awsCli: aws }), { main: module });
  const error = jest.fn();
  const process = { env };
  runInNewContext(script, { module, require, process, console: { error } });
  // The stubbed CLI only schedules promise jobs.
  await setImmediate();
  return { error, process };
}

test("successful credential checks leave the command silent", async () => {
  const { error, process } = await runCommand(fixture());
  expect(process.exitCode).toBeUndefined();
  expect(error).not.toHaveBeenCalled();
});

test.each([
  ["scope", ({ env }) => (env.ECS_TASK_FAMILY = "private")],
  ["task read", ({ aws }) => aws.mockRejectedValueOnce(new Error("private"))],
  ["revision", ({ env }) => (env.BASE_REVISION = "private")],
  [
    "container",
    ({ taskDefinition }) => (taskDefinition.containerDefinitions = []),
  ],
  [
    "reader",
    ({ secrets, parameters }) =>
      secrets.push({ name: "private", valueFrom: parameters("private") }),
  ],
  ["STRIPE_WEBHOOK_SECRET reference", ({ secrets }) => secrets.pop()],
  [
    "DISCORD_BOT_TOKEN current version",
    ({ versions }) => (versions.length = 0),
  ],
  [
    "DISCORD_CLIENT_SECRET parameter tags",
    ({ secrets, parameters, tags }) => {
      secrets[1].valueFrom = parameters("discord-client-secret");
      tags[0].Value = "private";
    },
  ],
])("reports only the fixed %s label", async (label, change) => {
  const state = fixture();
  change(state);
  const { error, process } = await runCommand(state);
  expect(process.exitCode).toBe(1);
  expect(error.mock.calls).toEqual([
    [
      `Credential preflight failed (${label}). Check the saved revision, references and deploy-role permissions.`,
    ],
  ]);
});

test.each(["deploy", "deploy-staging"])(
  "%s runs the same bounded preflight after authenticating",
  (name) => {
    const source = readFileSync(`.github/workflows/${name}.yml`, "utf8");
    const { steps } = parse(source).jobs.deploybackend;
    const checks = steps.filter(
      (step) =>
        step.run === "node scripts/deployment/preflight-credentials.cjs",
    );
    expect(checks).toHaveLength(1);
    expect(checks[0].env.EXPECTED_ACCOUNT_ID).toBe(
      "${{ vars.AWS_ACCOUNT_ID }}",
    );
    expect(checks[0]["timeout-minutes"]).toBe(3);
    const verification = steps.findLastIndex((step) =>
      step.name?.startsWith("Verify refreshed"),
    );
    expect(verification).toBeGreaterThanOrEqual(0);
    expect(checks[0].env.BASE_REVISION).toBe(
      "${{ steps.build-image.outputs.revision }}",
    );
    const build = steps.findIndex((step) => step.id === "build-image");
    const workers = steps.findIndex(
      (step) => step.uses === "./.github/actions/build-finish-worker",
    );
    expect(build).toBeGreaterThan(verification);
    expect(steps.indexOf(checks[0])).toBeGreaterThan(build);
    expect(steps.indexOf(checks[0])).toBeLessThan(workers);
  },
);
