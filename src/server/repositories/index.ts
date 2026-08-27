import { randomUUID } from "node:crypto";
import type { ConfigValue, ConfigValueType } from "../../domain/config.js";
import type { AppDatabase } from "../db/database.js";
import {
  deserializeTags,
  deserializeValue,
  serializeTags,
  serializeValue,
  StoredValueError,
} from "./serialization.js";

export type RepositoryErrorCode = "NOT_FOUND" | "DUPLICATE" | "STALE_VERSION" | "VALIDATION" | "CORRUPT_DATA";

export class RepositoryError extends Error {
  constructor(readonly code: RepositoryErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RepositoryError";
  }
}

export interface EnvironmentRecord { id: string; key: string; slug: string; name: string; kind: string; sortOrder: number; createdAt: string }
export interface ServiceRecord { id: string; environmentId: string; key: string; slug: string; name: string; description: string; ownerTeam: string; createdAt: string }
export interface ConfigGroupRecord { id: string; serviceId: string; key: string; name: string; description: string; createdAt: string }
export interface ConfigRecord {
  id: string; groupId: string; key: string; name: string; description: string;
  valueType: ConfigValueType; enabled: boolean; value: ConfigValue; offValue: ConfigValue;
  ownerTeam: string; tags: string[]; status: "active" | "archived"; version: number; createdAt: string; updatedAt: string;
}
export type OverrideScope = "region" | "cluster";
export interface OverrideRecord {
  id: string; configId: string; scopeType: OverrideScope; scopeKey: string; enabled: boolean;
  value: ConfigValue; version: number; createdAt: string; updatedAt: string;
}
export interface RevisionRecord {
  id: string; configId: string; revision: number; configVersion: number; action: string; actor: string;
  requestId: string; path: string; scope: unknown; before: unknown; after: unknown; snapshot: unknown; createdAt: string;
}
export interface MutationContext { actor: string; requestId: string }

type SqlRow = Record<string, unknown>;
const now = (): string => new Date().toISOString();

function requiredText(value: string, field: string): string {
  const normalized = value.trim();
  if (!normalized) throw new RepositoryError("VALIDATION", `${field} must not be empty.`);
  return normalized;
}

function wrapError(error: unknown): never {
  if (error instanceof RepositoryError) throw error;
  if (error instanceof StoredValueError) throw new RepositoryError(error.code, error.message, { cause: error });
  if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
    throw new RepositoryError("DUPLICATE", "A record with the same key already exists.", { cause: error });
  }
  throw error;
}

function environment(row: SqlRow): EnvironmentRecord {
  const key = String(row.environment_key);
  return { id: String(row.id), key, slug: key, name: String(row.name), kind: String(row.kind), sortOrder: Number(row.sort_order), createdAt: String(row.created_at) };
}
function service(row: SqlRow): ServiceRecord {
  const key = String(row.service_key);
  return { id: String(row.id), environmentId: String(row.environment_id), key, slug: key, name: String(row.name), description: String(row.description), ownerTeam: String(row.owner_team), createdAt: String(row.created_at) };
}
function group(row: SqlRow): ConfigGroupRecord {
  return { id: String(row.id), serviceId: String(row.service_id), key: String(row.group_key), name: String(row.name), description: String(row.description), createdAt: String(row.created_at) };
}
function config(row: SqlRow): ConfigRecord {
  const valueType = String(row.value_type) as ConfigValueType;
  return {
    id: String(row.id), groupId: String(row.group_id), key: String(row.config_key), name: String(row.name),
    description: String(row.description), valueType, enabled: Boolean(row.enabled),
    value: deserializeValue(valueType, String(row.value_json)), offValue: deserializeValue(valueType, String(row.off_value_json)),
    ownerTeam: String(row.owner_team), tags: deserializeTags(String(row.tags_json)), status: String(row.status) as "active" | "archived", version: Number(row.version),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

// Evaluation must be able to turn invalid stored values into the configured
// safe fallback instead of failing before the pure evaluator can inspect them.
function configForEvaluation(row: SqlRow): ConfigRecord {
  const decoded = (source: unknown): ConfigValue => {
    try { return JSON.parse(String(source)) as ConfigValue; }
    catch { return undefined as unknown as ConfigValue; }
  };
  let tags: string[] = [];
  try { tags = deserializeTags(String(row.tags_json)); } catch { /* Tags do not affect evaluation. */ }
  return {
    id: String(row.id), groupId: String(row.group_id), key: String(row.config_key), name: String(row.name),
    description: String(row.description), valueType: String(row.value_type) as ConfigValueType,
    enabled: Boolean(row.enabled), value: decoded(row.value_json), offValue: decoded(row.off_value_json),
    ownerTeam: String(row.owner_team), tags, status: String(row.status) as "active" | "archived",
    version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}
function override(row: SqlRow, type: ConfigValueType): OverrideRecord {
  return {
    id: String(row.id), configId: String(row.config_id), scopeType: String(row.scope_type) as OverrideScope,
    scopeKey: String(row.scope_key), enabled: Boolean(row.enabled), value: deserializeValue(type, String(row.value_json)),
    version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function overrideForEvaluation(row: SqlRow): OverrideRecord {
  let value: ConfigValue;
  try { value = JSON.parse(String(row.value_json)) as ConfigValue; }
  catch { value = undefined as unknown as ConfigValue; }
  return {
    id: String(row.id), configId: String(row.config_id), scopeType: String(row.scope_type) as OverrideScope,
    scopeKey: String(row.scope_key), enabled: Boolean(row.enabled), value, version: Number(row.version),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}
function revision(row: SqlRow): RevisionRecord {
  try {
    const scope: unknown = JSON.parse(String(row.scope_json));
    const before: unknown = row.before_json == null ? null : JSON.parse(String(row.before_json));
    const after: unknown = row.after_json == null ? null : JSON.parse(String(row.after_json));
    const number = Number(row.revision);
    return { id: String(row.id), configId: String(row.config_id), revision: number, configVersion: number, action: String(row.action), actor: String(row.actor), requestId: String(row.request_id), path: String(row.path), scope, before, after, snapshot: after, createdAt: String(row.created_at) };
  } catch { throw new RepositoryError("CORRUPT_DATA", "Stored revision snapshot is invalid."); }
}

export interface CreateConfigInput {
  groupId: string; key: string; name: string; description?: string; valueType: ConfigValueType;
  enabled: boolean; value: unknown; offValue: unknown; ownerTeam: string; tags?: string[];
}
export interface UpdateConfigInput {
  name?: string; description?: string; enabled?: boolean; value?: unknown; offValue?: unknown;
  ownerTeam?: string; tags?: string[]; status?: "active" | "archived"; expectedVersion?: number;
}
export interface PutOverrideInput {
  scopeType: OverrideScope; scopeKey: string; enabled: boolean; value: unknown; expectedVersion?: number; expectedConfigVersion?: number;
}

function configFromSnapshot(snapshot: unknown, valueType: ConfigValueType): Omit<UpdateConfigInput, "expectedVersion"> {
  if (!snapshot || typeof snapshot !== "object" || !("config" in snapshot) || !snapshot.config || typeof snapshot.config !== "object") {
    throw new RepositoryError("CORRUPT_DATA", "Stored revision snapshot is invalid.");
  }
  const source = snapshot.config as Record<string, unknown>;
  const readValue = (camel: string, snake: string): ConfigValue => camel in source
    ? source[camel] as ConfigValue
    : deserializeValue(valueType, String(source[snake]));
  const readText = (camel: string, snake: string): string => String(source[camel] ?? source[snake] ?? "");
  const rawTags = source.tags ?? source.tags_json;
  const tags = Array.isArray(rawTags) ? rawTags.map(String) : deserializeTags(String(rawTags ?? "[]"));
  const rawEnabled = source.enabled;
  return {
    name: requiredText(readText("name", "name"), "name"),
    description: readText("description", "description"),
    enabled: rawEnabled === true || rawEnabled === 1,
    value: readValue("value", "value_json"),
    offValue: readValue("offValue", "off_value_json"),
    ownerTeam: requiredText(readText("ownerTeam", "owner_team"), "ownerTeam"),
    tags,
    status: readText("status", "status") as "active" | "archived",
  };
}

export function createRepositories(database: AppDatabase) {
  const client = database.$client;
  const one = (sql: string, ...params: unknown[]): SqlRow | undefined => client.prepare(sql).get(...params) as SqlRow | undefined;
  const all = (sql: string, ...params: unknown[]): SqlRow[] => client.prepare(sql).all(...params) as SqlRow[];
  const getConfig = (id: string): ConfigRecord | undefined => {
    const row = one("SELECT * FROM configs WHERE id = ?", id);
    return row ? config(row) : undefined;
  };
  const mustConfig = (id: string): ConfigRecord => {
    const result = getConfig(id);
    if (!result) throw new RepositoryError("NOT_FOUND", `Config ${id} was not found.`);
    return result;
  };
  const state = (record: ConfigRecord) => ({ config: record, overrides: all("SELECT * FROM config_overrides WHERE config_id = ? ORDER BY scope_type, scope_key", record.id).map((row) => override(row, record.valueType)) });
  const configPath = (record: ConfigRecord): string => {
    const row = one(`SELECT environments.environment_key, services.service_key, config_groups.group_key
      FROM config_groups
      JOIN services ON services.id = config_groups.service_id
      JOIN environments ON environments.id = services.environment_id
      WHERE config_groups.id = ?`, record.groupId);
    if (!row) throw new RepositoryError("NOT_FOUND", "Configuration hierarchy was not found.");
    return `${String(row.environment_key)}/${String(row.service_key)}/${String(row.group_key)}/${record.key}`;
  };
  const appendRevision = (record: ConfigRecord, action: string, context: MutationContext, before: unknown, scope: unknown = { type: "config", key: record.key }): void => {
    const overrides = state(record).overrides;
    client.prepare("INSERT INTO config_revisions (id, config_id, revision, action, actor, request_id, path, scope_json, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), record.id, record.version, action, requiredText(context.actor, "actor"), requiredText(context.requestId, "requestId"), configPath(record), JSON.stringify(scope), before == null ? null : JSON.stringify(before), JSON.stringify({ config: record, overrides }), now());
  };
  const bumpConfig = (id: string, expectedVersion?: number): ConfigRecord => {
    const before = mustConfig(id);
    if (expectedVersion !== undefined && before.version !== expectedVersion) throw new RepositoryError("STALE_VERSION", `Expected version ${expectedVersion}, found ${before.version}.`);
    const changed = client.prepare("UPDATE configs SET version = version + 1, updated_at = ? WHERE id = ? AND version = ?").run(now(), id, before.version);
    if (changed.changes !== 1) throw new RepositoryError("STALE_VERSION", "The config was changed concurrently.");
    return mustConfig(id);
  };

  return {
    environments: {
      list: (): EnvironmentRecord[] => all("SELECT * FROM environments ORDER BY sort_order, name").map(environment),
      get: (id: string): EnvironmentRecord | undefined => { const row = one("SELECT * FROM environments WHERE id = ?", id); return row ? environment(row) : undefined; },
      create: (input: { id?: string; key?: string; slug?: string; name: string; kind?: string; sortOrder?: number }): EnvironmentRecord => {
        try {
          const id = input.id ?? randomUUID();
          const key = requiredText(input.key ?? input.slug ?? "", "key");
          const inferredKind = ["development", "staging", "production"].includes(key) ? key : "custom";
          client.prepare("INSERT INTO environments (id, environment_key, name, kind, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(id, key, requiredText(input.name, "name"), requiredText(input.kind ?? inferredKind, "kind"), input.sortOrder ?? 0, now());
          return environment(one("SELECT * FROM environments WHERE id = ?", id)!);
        } catch (error) { return wrapError(error); }
      },
    },
    services: {
      list: (environmentId: string): ServiceRecord[] => all("SELECT * FROM services WHERE environment_id = ? ORDER BY name", environmentId).map(service),
      get: (id: string): ServiceRecord | undefined => { const row = one("SELECT * FROM services WHERE id = ?", id); return row ? service(row) : undefined; },
      create: (input: { id?: string; environmentId: string; key?: string; slug?: string; name: string; description?: string; ownerTeam?: string }): ServiceRecord => {
        try { const id = input.id ?? randomUUID(); client.prepare("INSERT INTO services (id, environment_id, service_key, name, description, owner_team, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, input.environmentId, requiredText(input.key ?? input.slug ?? "", "key"), requiredText(input.name, "name"), input.description ?? "", requiredText(input.ownerTeam ?? "unowned", "ownerTeam"), now()); return service(one("SELECT * FROM services WHERE id = ?", id)!); } catch (error) { return wrapError(error); }
      },
    },
    groups: {
      list: (serviceId: string): ConfigGroupRecord[] => all("SELECT * FROM config_groups WHERE service_id = ? ORDER BY name", serviceId).map(group),
      get: (id: string): ConfigGroupRecord | undefined => { const row = one("SELECT * FROM config_groups WHERE id = ?", id); return row ? group(row) : undefined; },
      create: (input: { id?: string; serviceId: string; key: string; name: string; description?: string }): ConfigGroupRecord => {
        try { const id = input.id ?? randomUUID(); client.prepare("INSERT INTO config_groups VALUES (?, ?, ?, ?, ?, ?)").run(id, input.serviceId, requiredText(input.key, "key"), requiredText(input.name, "name"), input.description ?? "", now()); return group(one("SELECT * FROM config_groups WHERE id = ?", id)!); } catch (error) { return wrapError(error); }
      },
    },
    configs: {
      get: getConfig,
      list: (groupId: string): ConfigRecord[] => all("SELECT * FROM configs WHERE group_id = ? ORDER BY config_key", groupId).map(config),
      create: (input: CreateConfigInput, context: MutationContext): ConfigRecord => {
        try {
          return client.transaction(() => {
            const id = randomUUID(); const timestamp = now();
            client.prepare("INSERT INTO configs (id, group_id, config_key, name, description, value_type, enabled, value_json, off_value_json, owner_team, tags_json, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)")
              .run(id, input.groupId, requiredText(input.key, "key"), requiredText(input.name, "name"), input.description ?? "", input.valueType, input.enabled ? 1 : 0, serializeValue(input.valueType, input.value), serializeValue(input.valueType, input.offValue), requiredText(input.ownerTeam, "ownerTeam"), serializeTags(input.tags ?? []), timestamp, timestamp);
            const created = mustConfig(id); appendRevision(created, "CONFIG_CREATED", context, null); return created;
          })();
        } catch (error) { return wrapError(error); }
      },
      update: (id: string, input: UpdateConfigInput, context: MutationContext): ConfigRecord => {
        try {
          return client.transaction(() => {
            const before = mustConfig(id);
            if (input.expectedVersion !== undefined && input.expectedVersion !== before.version) throw new RepositoryError("STALE_VERSION", `Expected version ${input.expectedVersion}, found ${before.version}.`);
            const next = {
              name: input.name === undefined ? before.name : requiredText(input.name, "name"), description: input.description ?? before.description,
              enabled: input.enabled ?? before.enabled, value: input.value === undefined ? before.value : input.value,
              offValue: input.offValue === undefined ? before.offValue : input.offValue,
              ownerTeam: input.ownerTeam === undefined ? before.ownerTeam : requiredText(input.ownerTeam, "ownerTeam"), tags: input.tags ?? before.tags, status: input.status ?? before.status,
            };
            if (next.status !== "active" && next.status !== "archived") throw new RepositoryError("VALIDATION", "status must be active or archived.");
            const beforeState = state(before);
            const changed = client.prepare("UPDATE configs SET name=?, description=?, enabled=?, value_json=?, off_value_json=?, owner_team=?, tags_json=?, status=?, version=version+1, updated_at=? WHERE id=? AND version=?")
              .run(next.name, next.description, next.enabled ? 1 : 0, serializeValue(before.valueType, next.value), serializeValue(before.valueType, next.offValue), next.ownerTeam, serializeTags(next.tags), next.status, now(), id, before.version);
            if (changed.changes !== 1) throw new RepositoryError("STALE_VERSION", "The config was changed concurrently.");
            const updated = mustConfig(id);
            const action =
              before.status !== updated.status && updated.status === "archived"
                ? "CONFIG_ARCHIVED"
                : before.enabled !== updated.enabled
                  ? updated.enabled ? "CONFIG_ENABLED" : "CONFIG_DISABLED"
                  : "CONFIG_UPDATED";
            appendRevision(updated, action, context, beforeState); return updated;
          })();
        } catch (error) { return wrapError(error); }
      },
    },
    overrides: {
      list: (configId: string): OverrideRecord[] => { const parent = mustConfig(configId); return all("SELECT * FROM config_overrides WHERE config_id = ? ORDER BY scope_type, scope_key", configId).map((row) => override(row, parent.valueType)); },
      get: (configId: string, scopeType: OverrideScope, scopeKey: string): OverrideRecord | undefined => { const parent = mustConfig(configId); const row = one("SELECT * FROM config_overrides WHERE config_id=? AND scope_type=? AND scope_key=?", configId, scopeType, scopeKey); return row ? override(row, parent.valueType) : undefined; },
      put: (configId: string, input: PutOverrideInput, context: MutationContext): OverrideRecord => {
        try {
          return client.transaction(() => {
            const parent = mustConfig(configId); const beforeState = state(parent); const key = requiredText(input.scopeKey, "scopeKey");
            if (input.expectedConfigVersion !== undefined && input.expectedConfigVersion !== parent.version) throw new RepositoryError("STALE_VERSION", `Expected config version ${input.expectedConfigVersion}, found ${parent.version}.`);
            if (input.scopeType !== "region" && input.scopeType !== "cluster") throw new RepositoryError("VALIDATION", "scopeType must be region or cluster.");
            const existingRow = one("SELECT * FROM config_overrides WHERE config_id=? AND scope_type=? AND scope_key=?", configId, input.scopeType, key);
            if (existingRow) {
              const existing = override(existingRow, parent.valueType);
              if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) throw new RepositoryError("STALE_VERSION", `Expected override version ${input.expectedVersion}, found ${existing.version}.`);
              client.prepare("UPDATE config_overrides SET enabled=?, value_json=?, version=version+1, updated_at=? WHERE id=? AND version=?")
                .run(input.enabled ? 1 : 0, serializeValue(parent.valueType, input.value), now(), existing.id, existing.version);
            } else {
              if (input.expectedVersion !== undefined) throw new RepositoryError("STALE_VERSION", "The override does not exist.");
              const timestamp = now(); client.prepare("INSERT INTO config_overrides VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(randomUUID(), configId, input.scopeType, key, input.enabled ? 1 : 0, serializeValue(parent.valueType, input.value), timestamp, timestamp);
            }
            const bumped = bumpConfig(configId, parent.version); appendRevision(bumped, existingRow ? "OVERRIDE_UPDATED" : "OVERRIDE_CREATED", context, beforeState, { type: input.scopeType, key });
            const row = one("SELECT * FROM config_overrides WHERE config_id=? AND scope_type=? AND scope_key=?", configId, input.scopeType, key)!;
            return override(row, parent.valueType);
          })();
        } catch (error) { return wrapError(error); }
      },
      remove: (configId: string, scopeType: OverrideScope, scopeKey: string, context: MutationContext, expectedVersion?: number, expectedConfigVersion?: number): void => {
        try {
          client.transaction(() => {
            const parent = mustConfig(configId); const beforeState = state(parent); const row = one("SELECT * FROM config_overrides WHERE config_id=? AND scope_type=? AND scope_key=?", configId, scopeType, scopeKey);
            if (!row) throw new RepositoryError("NOT_FOUND", "Override was not found.");
            if (expectedConfigVersion !== undefined && expectedConfigVersion !== parent.version) throw new RepositoryError("STALE_VERSION", `Expected config version ${expectedConfigVersion}, found ${parent.version}.`);
            if (expectedVersion !== undefined && Number(row.version) !== expectedVersion) throw new RepositoryError("STALE_VERSION", `Expected override version ${expectedVersion}, found ${String(row.version)}.`);
            client.prepare("DELETE FROM config_overrides WHERE id=?").run(row.id); const bumped = bumpConfig(configId, parent.version); appendRevision(bumped, "OVERRIDE_DELETED", context, beforeState, { type: scopeType, key: scopeKey });
          })();
        } catch (error) { wrapError(error); }
      },
    },
    revisions: {
      list: (configId: string): RevisionRecord[] => all("SELECT * FROM config_revisions WHERE config_id=? ORDER BY revision DESC", configId).map(revision),
    },
    revertConfig: (configId: string, targetRevision: number, expectedVersion: number, context: MutationContext): ConfigRecord => {
      try {
        return client.transaction(() => {
          const before = mustConfig(configId);
          if (before.version !== expectedVersion) throw new RepositoryError("STALE_VERSION", `Expected version ${expectedVersion}, found ${before.version}.`);
          const targetRow = one("SELECT * FROM config_revisions WHERE config_id=? AND revision=?", configId, targetRevision);
          if (!targetRow) throw new RepositoryError("NOT_FOUND", `Revision ${targetRevision} was not found.`);
          const target = revision(targetRow);
          const restored = configFromSnapshot(target.after, before.valueType);
          if (restored.status !== "active" && restored.status !== "archived") throw new RepositoryError("CORRUPT_DATA", "Stored revision snapshot is invalid.");
          const beforeState = state(before);
          const changed = client.prepare("UPDATE configs SET name=?, description=?, enabled=?, value_json=?, off_value_json=?, owner_team=?, tags_json=?, status=?, version=version+1, updated_at=? WHERE id=? AND version=?")
            .run(restored.name, restored.description, restored.enabled ? 1 : 0, serializeValue(before.valueType, restored.value), serializeValue(before.valueType, restored.offValue), restored.ownerTeam, serializeTags(restored.tags ?? []), restored.status, now(), configId, before.version);
          if (changed.changes !== 1) throw new RepositoryError("STALE_VERSION", "The config was changed concurrently.");
          const updated = mustConfig(configId);
          appendRevision(updated, "CONFIG_REVERTED", context, beforeState, { type: "revert", targetRevision });
          return updated;
        })();
      } catch (error) { return wrapError(error); }
    },
    getConfigForEvaluation: (configId: string, regionKey?: string, clusterKey?: string) => {
      const parentRow = one("SELECT * FROM configs WHERE id = ?", configId);
      if (!parentRow) return null;
      const parent = configForEvaluation(parentRow);
      const findOverride = (scopeType: OverrideScope, scopeKey?: string) => scopeKey ? one("SELECT * FROM config_overrides WHERE config_id=? AND scope_type=? AND scope_key=?", configId, scopeType, scopeKey) : undefined;
      const region = findOverride("region", regionKey); const cluster = findOverride("cluster", clusterKey);
      return { config: parent, regionOverride: region ? overrideForEvaluation(region) : null, clusterOverride: cluster ? overrideForEvaluation(cluster) : null };
    },
  };
}

export { deserializeTags, deserializeValue, serializeTags, serializeValue } from "./serialization.js";
