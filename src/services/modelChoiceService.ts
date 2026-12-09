import type { ModelRole, ResolvedConfigSnapshot } from "../config/types";
import {
  MODEL_SELECTION_DEFAULTS,
  MODEL_SELECTION_OPTIONS,
  MODEL_SELECTION_ROLES,
  buildModelSelectionKey,
} from "../config/modelChoices";
import {
  getSnapshotEnum,
  resolveConfigSnapshot,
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

export async function resolveGlobalModel(
  role: ModelRole,
  signal?: AbortSignal,
): Promise<string> {
  return resolveModelByRole(await resolveConfigSnapshot({}, { signal }), role);
}

export const resolveModelChoicesForContext = async (
  context: ConfigResolveContext,
): Promise<Partial<Record<ModelRole, string>>> => {
  const snapshot = await resolveConfigSnapshot(context);
  return resolveModelChoicesByRole(snapshot);
};
