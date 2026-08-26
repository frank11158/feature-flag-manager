import type { AppDatabase } from "./database.js";

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS environments (id TEXT PRIMARY KEY NOT NULL, environment_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('development','staging','production','custom')), sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY NOT NULL, environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE, service_key TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', owner_team TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(environment_id, service_key))`,
  `CREATE TABLE IF NOT EXISTS config_groups (id TEXT PRIMARY KEY NOT NULL, service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE, group_key TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE(service_id, group_key))`,
  `CREATE TABLE IF NOT EXISTS configs (id TEXT PRIMARY KEY NOT NULL, group_id TEXT NOT NULL REFERENCES config_groups(id) ON DELETE CASCADE, config_key TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', value_type TEXT NOT NULL CHECK(value_type IN ('boolean','string','integer','number','json')), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), value_json TEXT NOT NULL, off_value_json TEXT NOT NULL, owner_team TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')), version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(group_id, config_key))`,
  `CREATE TABLE IF NOT EXISTS config_overrides (id TEXT PRIMARY KEY NOT NULL, config_id TEXT NOT NULL REFERENCES configs(id) ON DELETE CASCADE, scope_type TEXT NOT NULL CHECK(scope_type IN ('team','tenant')), scope_key TEXT NOT NULL CHECK(length(trim(scope_key)) > 0), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), value_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(config_id, scope_type, scope_key))`,
  `CREATE INDEX IF NOT EXISTS config_overrides_lookup_idx ON config_overrides(config_id, scope_type, scope_key)`,
  `CREATE TABLE IF NOT EXISTS config_revisions (id TEXT PRIMARY KEY NOT NULL, config_id TEXT NOT NULL REFERENCES configs(id) ON DELETE CASCADE, revision INTEGER NOT NULL CHECK(revision >= 1), action TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL, scope_json TEXT NOT NULL, before_json TEXT, after_json TEXT, created_at TEXT NOT NULL, UNIQUE(config_id, revision))`,
  `CREATE INDEX IF NOT EXISTS config_revisions_config_idx ON config_revisions(config_id, created_at)`,
] as const;

export function migrate(database: AppDatabase): void {
  database.$client.transaction(() => {
    database.$client.exec("PRAGMA foreign_keys = ON");
    for (const statement of MIGRATIONS) database.$client.exec(statement);
  })();
}
