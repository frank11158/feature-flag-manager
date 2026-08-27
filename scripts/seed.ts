import { pathToFileURL } from "node:url";
import type { ConfigValueType } from "../src/domain/config.js";
import { closeDatabase, createDatabase, type AppDatabase } from "../src/server/db/database.js";
import { migrate } from "../src/server/db/migrate.js";
import { serializeTags, serializeValue } from "../src/server/repositories/serialization.js";

const CREATED_AT = "2025-01-01T00:00:00.000Z";
const environments = [["env-development", "development", "Development"], ["env-staging", "staging", "Staging"], ["env-production", "production", "Production"]] as const;
const services = [["checkout", "checkout-service", "Checkout Service"], ["notification", "notification-service", "Notification Service"]] as const;
type ConfigSeed = readonly [string, string, string, string, ConfigValueType, boolean, unknown, unknown, string, readonly string[]];
const configs: readonly ConfigSeed[] = [
  ["new-checkout-enabled", "release-flags", "new-checkout-enabled", "New checkout enabled", "boolean", true, true, false, "checkout", ["release", "frontend"]],
  ["checkout-layout", "release-flags", "checkout-layout", "Checkout layout", "string", true, "compact", "classic", "checkout", ["frontend"]],
  ["max-cart-items", "limits", "max-cart-items", "Maximum cart items", "integer", true, 100, 20, "checkout", ["limits"]],
  ["recommendation-threshold", "limits", "recommendation-threshold", "Recommendation threshold", "number", true, 0.75, 0.5, "recommendations", ["recommendations"]],
  ["checkout-theme", "release-flags", "checkout-theme", "Checkout theme settings", "json", true, { theme: "dark", density: "compact" }, { theme: "classic" }, "checkout", ["frontend", "json"]],
  ["sms-enabled", "delivery-flags", "sms-enabled", "SMS delivery", "boolean", false, true, false, "notifications", ["delivery"]],
  ["email-provider", "delivery-flags", "email-provider", "Email provider", "string", true, "sendgrid", "console", "notifications", ["delivery"]],
];

export function seedDatabase(database: AppDatabase): void {
  migrate(database);
  const client = database.$client;
  client.transaction(() => {
    for (const [environmentId, environmentKey, name] of environments) {
      const sortOrder = environmentKey === "development" ? 1 : environmentKey === "staging" ? 2 : 3;
      client.prepare("INSERT OR IGNORE INTO environments (id, environment_key, name, kind, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(environmentId, environmentKey, name, environmentKey, sortOrder, CREATED_AT);
      for (const [suffix, serviceKey, serviceName] of services) client.prepare("INSERT OR IGNORE INTO services (id, environment_id, service_key, name, description, owner_team, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(`${environmentId}-${suffix}`, environmentId, serviceKey, serviceName, `${serviceName} configuration consumer.`, suffix, CREATED_AT);
      const groups = [
        [`${environmentId}-checkout-release`, `${environmentId}-checkout`, "release-flags", "Release Flags", "Checkout experiences and releases"],
        [`${environmentId}-checkout-limits`, `${environmentId}-checkout`, "limits", "Limits", "Checkout operational limits"],
        [`${environmentId}-notification-delivery`, `${environmentId}-notification`, "delivery-flags", "Delivery Flags", "Notification delivery settings"],
      ] as const;
      for (const item of groups) client.prepare("INSERT OR IGNORE INTO config_groups (id, service_id, group_key, name, description, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(...item, CREATED_AT);
      for (const [suffix, groupKey, configKey, configName, type, enabled, value, offValue, owner, tags] of configs) {
        const service = groupKey === "delivery-flags" ? "notification" : "checkout";
        const group = groupKey === "release-flags" ? "release" : groupKey === "delivery-flags" ? "delivery" : "limits";
        const id = `${environmentId}-${suffix}`;
        client.prepare("INSERT OR IGNORE INTO configs (id, group_id, config_key, name, description, value_type, enabled, value_json, off_value_json, owner_team, tags_json, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)").run(id, `${environmentId}-${service}-${group}`, configKey, configName, `${configName} configuration.`, type, enabled ? 1 : 0, serializeValue(type, value), serializeValue(type, offValue), owner, serializeTags(tags), CREATED_AT, CREATED_AT);
        const row = client.prepare("SELECT * FROM configs WHERE id=?").get(id);
        const configPath = `${environmentKey}/${service === "notification" ? "notification-service" : "checkout-service"}/${groupKey}/${configKey}`;
        client.prepare("INSERT OR IGNORE INTO config_revisions (id, config_id, revision, action, actor, request_id, path, scope_json, before_json, after_json, created_at) VALUES (?, ?, 1, 'CONFIG_CREATED', 'seed', 'seed-initial', ?, ?, NULL, ?, ?)").run(`revision-${id}-1`, id, configPath, JSON.stringify({ type: "config", key: configKey }), JSON.stringify({ config: row, overrides: [] }), CREATED_AT);
      }
    }
    const seededOverrides = [
      ["override-checkout-team", "env-production-new-checkout-enabled", "region", "south-central", 0, false],
      ["override-acme-tenant", "env-production-new-checkout-enabled", "cluster", "south-central-a", 1, true],
      ["override-beta-tenant", "env-production-checkout-layout", "cluster", "canary-a", 1, "spacious"],
    ] as const;
    for (const [id, configId, scope, key, enabled, value] of seededOverrides) {
      const type = (client.prepare("SELECT value_type FROM configs WHERE id=?").get(configId) as { value_type: ConfigValueType }).value_type;
      client.prepare("INSERT OR IGNORE INTO config_overrides (id, config_id, scope_type, scope_key, enabled, value_json, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(id, configId, scope, key, enabled, serializeValue(type, value), CREATED_AT, CREATED_AT);
    }
    const id = "env-production-new-checkout-enabled";
    const record = client.prepare("SELECT * FROM configs WHERE id=?").get(id);
    const overrides = client.prepare("SELECT * FROM config_overrides WHERE config_id=? ORDER BY scope_type, scope_key").all(id);
    client.prepare("INSERT OR IGNORE INTO config_revisions (id, config_id, revision, action, actor, request_id, path, scope_json, before_json, after_json, created_at) VALUES (?, ?, 2, 'OVERRIDES_SEEDED', 'seed', 'seed-overrides', ?, ?, ?, ?, ?)").run(`revision-${id}-2`, id, "production/checkout-service/release-flags/new-checkout-enabled", JSON.stringify({ type: "seed", key: "overrides" }), JSON.stringify({ config: record, overrides: [] }), JSON.stringify({ config: { ...(record as object), version: 2 }, overrides }), CREATED_AT);
    client.prepare("UPDATE configs SET version=2 WHERE id=? AND version=1").run(id);
  })();
}

async function main(): Promise<void> {
  const database = createDatabase();
  try { seedDatabase(database); console.log("Demo data seeded."); } finally { closeDatabase(database); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
