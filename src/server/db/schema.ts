import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const environments = sqliteTable(
  "environments",
  {
    id: text("id").primaryKey(),
    key: text("environment_key").notNull().unique(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    check("environments_kind_ck", sql`${table.kind} in ('development','staging','production','custom')`),
  ],
);

export const services = sqliteTable(
  "services",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    key: text("service_key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    ownerTeam: text("owner_team").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [uniqueIndex("services_environment_key_uq").on(table.environmentId, table.key)],
);

export const configGroups = sqliteTable(
  "config_groups",
  {
    id: text("id").primaryKey(),
    serviceId: text("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    key: text("group_key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    createdAt: text("created_at").notNull(),
  },
  (table) => [uniqueIndex("config_groups_service_key_uq").on(table.serviceId, table.key)],
);

export const configs = sqliteTable(
  "configs",
  {
    id: text("id").primaryKey(),
    groupId: text("group_id")
      .notNull()
      .references(() => configGroups.id, { onDelete: "cascade" }),
    key: text("config_key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    valueType: text("value_type").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    value: text("value_json").notNull(),
    offValue: text("off_value_json").notNull(),
    ownerTeam: text("owner_team").notNull(),
    tags: text("tags_json").notNull().default("[]"),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("configs_group_key_uq").on(table.groupId, table.key),
    check("configs_value_type_ck", sql`${table.valueType} in ('boolean','string','integer','number','json')`),
    check("configs_version_ck", sql`${table.version} >= 1`),
    check("configs_status_ck", sql`${table.status} in ('active','archived')`),
  ],
);

export const configOverrides = sqliteTable(
  "config_overrides",
  {
    id: text("id").primaryKey(),
    configId: text("config_id")
      .notNull()
      .references(() => configs.id, { onDelete: "cascade" }),
    scopeType: text("scope_type").notNull(),
    scopeKey: text("scope_key").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    value: text("value_json").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("config_overrides_scope_uq").on(table.configId, table.scopeType, table.scopeKey),
    index("config_overrides_lookup_idx").on(table.configId, table.scopeType, table.scopeKey),
    check("config_overrides_scope_type_ck", sql`${table.scopeType} in ('region','cluster')`),
    check("config_overrides_scope_key_ck", sql`length(trim(${table.scopeKey})) > 0`),
    check("config_overrides_version_ck", sql`${table.version} >= 1`),
  ],
);

export const configRevisions = sqliteTable(
  "config_revisions",
  {
    id: text("id").primaryKey(),
    configId: text("config_id")
      .notNull()
      .references(() => configs.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    action: text("action").notNull(),
    actor: text("actor").notNull(),
    requestId: text("request_id").notNull(),
    path: text("path").notNull().default(""),
    scopeJson: text("scope_json").notNull(),
    beforeJson: text("before_json"),
    afterJson: text("after_json"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("config_revisions_version_uq").on(table.configId, table.revision),
    index("config_revisions_config_idx").on(table.configId, table.createdAt),
    check("config_revisions_version_ck", sql`${table.revision} >= 1`),
  ],
);

export type EnvironmentRow = typeof environments.$inferSelect;
export type ServiceRow = typeof services.$inferSelect;
export type ConfigGroupRow = typeof configGroups.$inferSelect;
export type ConfigRow = typeof configs.$inferSelect;
export type ConfigOverrideRow = typeof configOverrides.$inferSelect;
export type ConfigRevisionRow = typeof configRevisions.$inferSelect;
