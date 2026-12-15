"use strict";

const { awsCli } = require("./deploy.cjs");

// Only these eight credentials have deployment metadata grants. Notion and
// optional Deepgram remain on their existing provisioning paths.
const requiredSecrets = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_CLIENT_SECRET",
  "OAUTH_SECRET",
  "OPENAI_API_KEY",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
];
const parameterReaders = new Set([
  "DISCORD_CLIENT_SECRET",
  "STRIPE_WEBHOOK_SECRET",
]);

function applicationSecrets(
  definition,
  prefix,
  accountRegion,
  revision,
  checking,
) {
  const family = `${prefix}-bot-task`;
  const base = `arn:aws:ecs:${accountRegion}:task-definition/${family}:`;
  if (
    definition.family !== family ||
    !Number.isSafeInteger(definition.revision) ||
    definition.revision < 1 ||
    String(definition.revision) !== revision ||
    definition.taskDefinitionArn !== `${base}${definition.revision}`
  )
    throw new Error("Unexpected task definition identity");
  checking("container");
  const apps = definition.containerDefinitions.filter((container) =>
    container.environment?.some((entry) => entry.name === "DDB_TABLE_PREFIX"),
  );
  if (
    apps.length !== 1 ||
    !apps[0].environment.some(
      (entry) =>
        entry.name === "DDB_TABLE_PREFIX" && entry.value === `${prefix}-`,
    )
  )
    throw new Error("Unexpected application container");
  return apps[0].secrets;
}

async function checkSource(aws, name, arn, scope, prefix, checking) {
  const path = `${prefix}/${name.toLowerCase().replaceAll("_", "-")}`;
  if (
    parameterReaders.has(name) &&
    arn === `arn:aws:ssm:${scope}:parameter/${path}`
  ) {
    checking(`${name} parameter tags`);
    const { TagList } = await aws("ssm", "list-tags-for-resource", {
      ResourceType: "Parameter",
      ResourceId: `/${path}`,
    });
    const tags = new Map(TagList.map(({ Key, Value }) => [Key, Value]));
    return (
      tags.get("Project") === "meeting-notes-discord-bot" &&
      ["prod", "sandbox"].includes(tags.get("Environment")) &&
      prefix === `meeting-notes-${tags.get("Environment")}`
    );
  }
  const base = `arn:aws:secretsmanager:${scope}:secret:${path}-`;
  if (!arn.startsWith(base) || !/^[A-Za-z0-9]{6}$/.test(arn.slice(base.length)))
    return false;
  checking(`${name} current version`);
  const { Versions } = await aws("secretsmanager", "list-secret-version-ids", {
    SecretId: arn,
  });
  return Versions.some((version) =>
    version.VersionStages?.includes("AWSCURRENT"),
  );
}

async function preflight(aws, env, checking = () => {}) {
  checking("scope");
  const {
    ECS_TASK_FAMILY: family,
    SECRETS_PREFIX: prefix,
    AWS_REGION: region,
    EXPECTED_ACCOUNT_ID: account,
  } = env;
  if (
    !prefix ||
    family !== `${prefix}-bot-task` ||
    !region ||
    !/^\d{12}$/.test(account)
  )
    throw new Error("Missing or inconsistent deployment scope");
  // Rollout starts from the family's latest ACTIVE revision. Reject a new
  // template that appeared during the build, before Lambda promotion.
  checking("task read");
  const { taskDefinition } = await aws("ecs", "describe-task-definition", {
    taskDefinition: family,
  });
  const scope = `${region}:${account}`;
  checking("revision");
  const secrets = applicationSecrets(
    taskDefinition,
    prefix,
    scope,
    env.BASE_REVISION,
    checking,
  );
  checking("reader");
  if (
    secrets.some(
      (ref) =>
        ref.valueFrom.startsWith("arn:aws:ssm:") &&
        !parameterReaders.has(ref.name),
    )
  )
    throw new Error("Unsupported Parameter Store reader");
  for (const name of requiredSecrets) {
    // Only names from the fixed list are safe to log.
    checking(`${name} reference`);
    const refs = secrets.filter((secret) => secret.name === name);
    if (
      refs.length !== 1 ||
      !(await checkSource(
        aws,
        name,
        refs[0].valueFrom,
        scope,
        prefix,
        checking,
      ))
    )
      throw new Error(`Credential metadata check failed for ${name}`);
  }
}

if (require.main === module) {
  let phase = "scope";
  preflight(awsCli, process.env, (label) => {
    phase = label;
  }).catch(() => {
    // Never print task definitions, tag payloads, or AWS errors.
    console.error(
      `Credential preflight failed (${phase}). Check the saved revision, references and deploy-role permissions.`,
    );
    process.exitCode = 1;
  });
}

module.exports = { preflight };
