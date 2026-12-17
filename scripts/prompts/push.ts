import { createTwoFilesPatch } from "diff";
import { createPrompt, tryGetPrompt } from "./langfuseApi";
import {
  compareChatMessages,
  compareLabelArrays,
  compareStringArrays,
  listPromptFiles,
  normalizePromptText,
  readPromptFileResolved,
  PromptFile,
  ChatMessage,
  normalizeLabels,
} from "./shared";
import { hasFlag, parseFlagValue } from "../langfuse/flags";

function resolveLabels(prompt: PromptFile, override?: string): string[] {
  if (override) return [override];
  if (prompt.labels.length > 0) return prompt.labels;
  const envLabel = process.env.LANGFUSE_PROMPT_LABEL;
  if (envLabel && envLabel.trim().length > 0) {
    return [envLabel.trim()];
  }
  return ["production"];
}

function resolveCommitMessage(prompt: PromptFile, override?: string): string {
  if (override) return override;
  if (prompt.commitMessage) return prompt.commitMessage;
  return "Sync prompts from repo";
}

type PromptComparable = Pick<
  PromptFile,
  "type" | "labels" | "tags" | "config" | "prompt"
>;

function isPromptEqual(
  local: PromptComparable,
  remote: PromptComparable,
): boolean {
  if (local.type !== remote.type) return false;
  if (!compareLabelArrays(local.labels, remote.labels)) return false;
  if (!compareStringArrays(local.tags, remote.tags)) return false;
  if (
    JSON.stringify(local.config ?? {}) !== JSON.stringify(remote.config ?? {})
  ) {
    return false;
  }

  if (local.type === "chat") {
    return compareChatMessages(
      local.prompt as ChatMessage[],
      remote.prompt as ChatMessage[],
    );
  }
  return (
    normalizePromptText(local.prompt as string) ===
    normalizePromptText(remote.prompt as string)
  );
}

function formatList(values: string[]): string {
  if (values.length === 0) return "(none)";
  return values.join(", ");
}

function formatJson(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2);
}

function logTextDiff(localText: string, remoteText: string): void {
  const patch = createTwoFilesPatch(
    "local",
    "remote",
    localText,
    remoteText,
    "",
    "",
    { context: 3 },
  );
  console.log(patch.trimEnd());
}

function logMessageDiff(
  localMessages: ChatMessage[],
  remoteMessages: ChatMessage[],
) {
  if (localMessages.length !== remoteMessages.length) {
    console.log(
      `Message count local=${localMessages.length} remote=${remoteMessages.length}`,
    );
  }
  const max = Math.max(localMessages.length, remoteMessages.length);
  for (let i = 0; i < max; i += 1) {
    const left = localMessages[i];
    const right = remoteMessages[i];
    if (!left) {
      console.log(`Missing local message ${i} (${right?.role ?? "unknown"}).`);
      continue;
    }
    if (!right) {
      console.log(`Missing remote message ${i} (${left.role}).`);
      continue;
    }
    if (left.role !== right.role) {
      console.log(`Message ${i} role local=${left.role} remote=${right.role}`);
    }
    const localContent = normalizePromptText(left.content);
    const remoteContent = normalizePromptText(right.content);
    if (localContent !== remoteContent) {
      console.log(`Message ${i} content diff:`);
      logTextDiff(localContent, remoteContent);
    }
  }
}

function logPromptDiff(
  name: string,
  local: PromptComparable,
  remote: PromptComparable,
): void {
  console.log(`Diff for ${name}:`);
  if (local.type !== remote.type) {
    console.log(`Type local=${local.type} remote=${remote.type}`);
  }
  if (!compareLabelArrays(local.labels, remote.labels)) {
    console.log(
      `Labels local=[${formatList(normalizeLabels(local.labels))}] remote=[${formatList(
        normalizeLabels(remote.labels),
      )}]`,
    );
  }
  if (!compareStringArrays(local.tags, remote.tags)) {
    console.log(
      `Tags local=[${formatList(local.tags)}] remote=[${formatList(remote.tags)}]`,
    );
  }
  if (
    JSON.stringify(local.config ?? {}) !== JSON.stringify(remote.config ?? {})
  ) {
    console.log("Config local:");
    console.log(formatJson(local.config));
    console.log("Config remote:");
    console.log(formatJson(remote.config));
  }

  if (local.type !== remote.type) {
    return;
  }

  if (local.type === "chat") {
    const localMessages = local.prompt as ChatMessage[];
    const remoteMessages = remote.prompt as ChatMessage[];
    logMessageDiff(localMessages, remoteMessages);
    return;
  }

  const localText = normalizePromptText(local.prompt as string);
  const remoteText = normalizePromptText(remote.prompt as string);
  if (localText !== remoteText) {
    logTextDiff(localText, remoteText);
  }
}

type PushOptions = {
  labelOverride?: string;
  commitOverride?: string;
  debugDiff: boolean;
  dryRun: boolean;
};

async function promptIsCurrent(
  prompt: PromptComparable & { name: string },
  debugDiff: boolean,
) {
  const { name, labels } = prompt;
  try {
    const remote = await tryGetPrompt({ name, label: labels[0] });
    if (!remote) {
      console.log(
        `Prompt ${name} not found in Langfuse (${labels[0]}), creating.`,
      );
      return false;
    }
    const matches = isPromptEqual(prompt, remote);
    if (!matches && debugDiff) logPromptDiff(name, prompt, remote);
    return matches;
  } catch (error) {
    console.warn(`Could not compare ${name}, pushing anyway.`);
    console.warn(error);
    return false;
  }
}

async function syncPrompt(prompt: PromptFile, options: PushOptions) {
  const payload = {
    name: prompt.name,
    type: prompt.type,
    prompt: prompt.prompt,
    config: prompt.config ?? {},
    labels: resolveLabels(prompt, options.labelOverride),
    tags: prompt.tags,
    commitMessage: resolveCommitMessage(prompt, options.commitOverride),
  };
  if (await promptIsCurrent(payload, options.debugDiff)) {
    console.log(`Skip ${prompt.name}, no changes.`);
    return;
  }
  if (options.dryRun) {
    console.log(`Would push ${prompt.name} (${prompt.type}).`);
    return;
  }

  const created = await createPrompt(payload);
  console.log(
    `Pushed ${created.name} v${created.version ?? "?"} (${created.type}).`,
  );
}

async function main() {
  const dir = parseFlagValue("--dir") ?? "prompts";
  const nameFilter = parseFlagValue("--name");
  const options = {
    labelOverride: parseFlagValue("--label"),
    commitOverride: parseFlagValue("--commit"),
    dryRun: hasFlag("--dry-run"),
    debugDiff: hasFlag("--debug-diff"),
  };

  const files = await listPromptFiles(dir);
  if (files.length === 0) {
    console.log(`No prompt files found in ${dir}.`);
    return;
  }

  let matchedPromptCount = 0;
  for (const filePath of files) {
    const prompt = await readPromptFileResolved(filePath, dir);
    if (prompt.fragment) {
      console.log(`Skip ${prompt.name}, marked as fragment.`);
      continue;
    }
    if (nameFilter && prompt.name !== nameFilter) continue;
    matchedPromptCount += 1;
    await syncPrompt(prompt, options);
  }

  if (nameFilter && matchedPromptCount === 0) {
    throw new Error(`Prompt ${nameFilter} was not found in ${dir}.`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
