import { getLangfuseClient } from "../langfuse/client";
import {
  compareStringArrays,
  listConnectionFiles,
  type LlmConnectionResolved,
  normalizeRemoteConnection,
  readConnectionFile,
  resolveConnectionForCheck,
} from "./shared";
import { parseFlagValue } from "../langfuse/flags";

async function listRemoteConnections() {
  const client = getLangfuseClient();
  const limit = 100;
  const remoteConnections = await client.api.llmConnections.list({
    limit,
  });
  let page = 1;
  let totalPages = remoteConnections.meta.totalPages;
  const remoteMap = new Map(
    remoteConnections.data.map((item) => [item.provider, item]),
  );

  while (page < totalPages) {
    page += 1;
    const response = await client.api.llmConnections.list({ page, limit });
    response.data.forEach((item) => remoteMap.set(item.provider, item));
    totalPages = response.meta.totalPages;
  }

  return remoteMap;
}

function formatList(values: string[]) {
  return values.join(", ") || "(none)";
}

function compareConnection(
  local: LlmConnectionResolved,
  remote: LlmConnectionResolved,
) {
  const issues: string[] = [];

  if (local.adapter !== remote.adapter) {
    issues.push(
      `adapter mismatch (local ${local.adapter}, remote ${remote.adapter})`,
    );
  }

  if ((local.baseURL ?? "") !== (remote.baseURL ?? "")) {
    issues.push(
      `baseURL mismatch (local ${local.baseURL ?? "(empty)"}, remote ${remote.baseURL ?? "(empty)"})`,
    );
  }

  if (local.withDefaultModels !== remote.withDefaultModels) {
    issues.push(
      `withDefaultModels mismatch (local ${local.withDefaultModels}, remote ${remote.withDefaultModels})`,
    );
  }

  if (!compareStringArrays(local.customModels, remote.customModels)) {
    issues.push(
      `customModels mismatch (local ${formatList(local.customModels)}, remote ${formatList(remote.customModels)})`,
    );
  }

  if (!compareStringArrays(local.extraHeaderKeys, remote.extraHeaderKeys)) {
    issues.push(
      `extra headers mismatch (local ${formatList(local.extraHeaderKeys)}, remote ${formatList(remote.extraHeaderKeys)})`,
    );
  }

  if (
    JSON.stringify(local.config ?? {}) !== JSON.stringify(remote.config ?? {})
  ) {
    issues.push("config mismatch");
  }

  return issues;
}

async function main() {
  const dir = parseFlagValue("--dir") ?? "langfuse/llm-connections";
  const envFilter =
    parseFlagValue("--env") ?? process.env.LLM_CONNECTIONS_ENV ?? undefined;

  const files = await listConnectionFiles(dir);
  if (files.length === 0) {
    console.log(`No LLM connection files found in ${dir}.`);
    return;
  }

  const remoteMap = await listRemoteConnections();
  let hasDiff = false;

  for (const filePath of files) {
    const localFile = await readConnectionFile(filePath);
    const local = resolveConnectionForCheck(localFile, envFilter);
    if (!local) {
      continue;
    }

    const remote = remoteMap.get(local.provider);
    if (!remote) {
      hasDiff = true;
      console.log(`${local.provider}: missing in Langfuse`);
      continue;
    }

    const normalizedRemote = normalizeRemoteConnection(remote);
    const issues = compareConnection(local, normalizedRemote);

    if (issues.length > 0) {
      hasDiff = true;
      console.log(`${local.provider}: ${issues.join("; ")}`);
    }
  }

  if (hasDiff) {
    process.exit(1);
  }

  console.log("All LLM connections match Langfuse.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
