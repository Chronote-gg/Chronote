import type { ConfigOverrideRecord } from "../types/db";
import {
  createChannelAutoRecordOverrides,
  type CreateChannelAutoRecordOverrides,
  deleteConfigOverride,
  getConfigOverride,
  listConfigOverrides,
  scanConfigOverridesByScopePrefix,
  writeConfigOverride,
} from "../db";
import { config } from "../services/configService";
import { getMockStore } from "./mockStore";

export type ConfigOverridesRepository = {
  get: (
    scopeId: string,
    configKey: string,
    consistentRead?: boolean,
  ) => Promise<ConfigOverrideRecord | undefined>;
  listByScope: (
    scopeId: string,
    signal?: AbortSignal,
  ) => Promise<ConfigOverrideRecord[]>;
  listByScopePrefix: (scopePrefix: string) => Promise<ConfigOverrideRecord[]>;
  write: (record: ConfigOverrideRecord) => Promise<void>;
  createChannelAutoRecord: (
    input: CreateChannelAutoRecordOverrides,
  ) => Promise<boolean>;
  remove: (scopeId: string, configKey: string) => Promise<void>;
};

const realRepository: ConfigOverridesRepository = {
  get: getConfigOverride,
  listByScope: listConfigOverrides,
  listByScopePrefix: scanConfigOverridesByScopePrefix,
  write: writeConfigOverride,
  createChannelAutoRecord: createChannelAutoRecordOverrides,
  remove: deleteConfigOverride,
};

const mockRepository: ConfigOverridesRepository = {
  async get(scopeId, configKey) {
    const record = getMockStore().configOverrides.get(
      `${scopeId}#${configKey}`,
    );
    return record;
  },
  async listByScope(scopeId, signal) {
    signal?.throwIfAborted();
    const items = Array.from(getMockStore().configOverrides.values()).filter(
      (record) => record.scopeId === scopeId,
    );
    return items;
  },
  async listByScopePrefix(scopePrefix) {
    const items = Array.from(getMockStore().configOverrides.values()).filter(
      (record) => record.scopeId.startsWith(scopePrefix),
    );
    return items;
  },
  async write(record) {
    getMockStore().configOverrides.set(
      `${record.scopeId}#${record.configKey}`,
      record,
    );
  },
  async createChannelAutoRecord({ serverScopeId, enabled, destination }) {
    const records = getMockStore().configOverrides;
    const serverRule = records.get(`${serverScopeId}#${enabled.configKey}`);
    const enabledKey = `${enabled.scopeId}#${enabled.configKey}`;
    const destinationKey = `${destination.scopeId}#${destination.configKey}`;
    const configuredDestination = records.get(destinationKey);
    if (
      (serverRule && serverRule.value !== false) ||
      records.has(enabledKey) ||
      (configuredDestination &&
        configuredDestination.value !== destination.value)
    )
      return false;
    records.set(enabledKey, enabled);
    if (!configuredDestination) records.set(destinationKey, destination);
    return true;
  },
  async remove(scopeId, configKey) {
    getMockStore().configOverrides.delete(`${scopeId}#${configKey}`);
  },
};

export function getConfigOverridesRepository(): ConfigOverridesRepository {
  return config.mock.enabled ? mockRepository : realRepository;
}
