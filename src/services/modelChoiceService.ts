import type {
  ModelParamRole,
  ModelRole,
  ResolvedConfigSnapshot,
} from "../config/types";
import { MODEL_PARAM_FIELDS, buildModelParamKey } from "../config/modelParams";
import { resolveModelParamsByRole } from "./openaiModelParams";
import {
  MODEL_SELECTION_DEFAULTS,
  MODEL_SELECTION_OPTIONS,
  MODEL_SELECTION_ROLES,
  buildModelSelectionKey,
} from "../config/modelChoices";
import {
  getSnapshotEnum,
  resolveConfigSnapshot,
  resolveGlobalConfigValues,
  type ConfigResolveContext,
} from "./unifiedConfigService";

function resolveModelByRole(snapshot: ResolvedConfigSnapshot, role: ModelRole) {
  const fallback = MODEL_SELECTION_DEFAULTS[role];
  return (
    getSnapshotEnum(
      snapshot,
      buildModelSelectionKey(role),
      MODEL_SELECTION_OPTIONS[role],
      fallback,
    ) ?? fallback
  );
}

export const resolveModelChoicesByRole = (
  snapshot: ResolvedConfigSnapshot,
): Partial<Record<ModelRole, string>> => {
  const resolved: Partial<Record<ModelRole, string>> = {};
  MODEL_SELECTION_ROLES.forEach((role) => {
    resolved[role] = resolveModelByRole(snapshot, role);
  });
  return resolved;
};

async function resolveGlobalModelSnapshot(
  keys: readonly string[],
  signal?: AbortSignal,
): Promise<ResolvedConfigSnapshot> {
  const entries = await resolveGlobalConfigValues({
    keys,
    signal,
    useDefaultForInvalid: true,
  });
  return {
    values: Object.fromEntries(entries.map((entry) => [entry.key, entry])),
    experimentalEnabled: false,
    missingRequired: [],
  };
}

export async function resolveGlobalModel(
  role: ModelRole,
  signal?: AbortSignal,
): Promise<string> {
  const snapshot = await resolveGlobalModelSnapshot(
    [buildModelSelectionKey(role)],
    signal,
  );
  return resolveModelByRole(snapshot, role);
}

export async function resolveGlobalTextModel(
  role: ModelParamRole,
  signal?: AbortSignal,
) {
  const keys = [
    buildModelSelectionKey(role),
    ...MODEL_PARAM_FIELDS.map((field) => buildModelParamKey(role, field)),
  ];
  const snapshot = await resolveGlobalModelSnapshot(keys, signal);
  return {
    model: resolveModelByRole(snapshot, role),
    params: resolveModelParamsByRole(snapshot)[role],
  };
}

export const resolveModelChoicesForContext = async (
  context: ConfigResolveContext,
): Promise<Partial<Record<ModelRole, string>>> => {
  const snapshot = await resolveConfigSnapshot(context);
  return resolveModelChoicesByRole(snapshot);
};
