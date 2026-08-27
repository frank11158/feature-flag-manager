import type { AppDatabase } from "../server/db/database.js";
import { closeDatabase, createDatabase } from "../server/db/database.js";
import { migrate } from "../server/db/migrate.js";
import { createRepositories, RepositoryError } from "../server/repositories/index.js";
import { seedDatabase } from "../../scripts/seed.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("persistence", () => {
  let database: AppDatabase;

  beforeEach(() => {
    database = createDatabase(":memory:");
    migrate(database);
  });
  afterEach(() => closeDatabase(database));

  it("enforces hierarchy uniqueness and foreign keys", () => {
    const repositories = createRepositories(database);
    const environment = repositories.environments.create({ slug: "prod", name: "Production" });
    expect(() => repositories.environments.create({ slug: "prod", name: "Duplicate" })).toThrowError(RepositoryError);
    expect(() => repositories.services.create({ environmentId: "missing", slug: "api", name: "API" })).toThrow(/FOREIGN KEY/);
    repositories.services.create({ environmentId: environment.id, slug: "api", name: "API" });
    expect(() => repositories.services.create({ environmentId: environment.id, slug: "api", name: "Again" })).toThrowError(RepositoryError);
  });

  it("seeds a complete, idempotent scenario", () => {
    seedDatabase(database);
    seedDatabase(database);
    const repositories = createRepositories(database);
    expect(repositories.environments.list()).toHaveLength(3);
    expect(repositories.environments.list().map((item) => item.key)).toEqual(["development", "staging", "production"]);
    expect(repositories.services.list("env-production")).toHaveLength(2);
    expect(repositories.configs.list("env-production-checkout-release").map((item) => item.valueType)).toEqual(expect.arrayContaining(["boolean", "string", "json"]));
    const evaluation = repositories.getConfigForEvaluation("env-production-new-checkout-enabled", "south-central", "south-central-a");
    expect(evaluation?.regionOverride?.value).toBe(false);
    expect(evaluation?.clusterOverride?.value).toBe(true);
    expect(repositories.revisions.list("env-production-new-checkout-enabled")).toHaveLength(2);
    expect(repositories.revisions.list("env-production-new-checkout-enabled").every((item) => item.path === "production/checkout-service/release-flags/new-checkout-enabled")).toBe(true);
  });

  it("stores falsy typed values without treating them as absent", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const created = repositories.configs.create({ groupId: "env-development-checkout-limits", key: "zero", name: "Zero", valueType: "integer", enabled: true, value: 0, offValue: 0, ownerTeam: "test" }, { actor: "tester", requestId: "create-zero" });
    const empty = repositories.configs.create({ groupId: "env-development-checkout-release", key: "empty", name: "Empty", valueType: "string", enabled: true, value: "", offValue: "", ownerTeam: "test" }, { actor: "tester", requestId: "create-empty" });
    expect(repositories.configs.get(created.id)?.value).toBe(0);
    expect(repositories.configs.get(empty.id)?.value).toBe("");
    const override = repositories.overrides.put(created.id, { scopeType: "region", scopeKey: "south-central", enabled: true, value: 0 }, { actor: "tester", requestId: "override-zero" });
    expect(override.value).toBe(0);
  });

  it("couples mutations, version increments, and append-only revisions", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const id = "env-staging-max-cart-items";
    const updated = repositories.configs.update(id, { value: 125, expectedVersion: 1 }, { actor: "operator", requestId: "request-1" });
    expect(updated.version).toBe(2);
    expect(repositories.revisions.list(id)[0]).toMatchObject({ configVersion: 2, actor: "operator", requestId: "request-1", path: "staging/checkout-service/limits/max-cart-items" });
    expect(() => repositories.configs.update(id, { value: 130, expectedVersion: 1 }, { actor: "operator", requestId: "stale" })).toThrowError(expect.objectContaining({ code: "STALE_VERSION" }));
    expect(repositories.configs.get(id)?.value).toBe(125);

    expect(() => repositories.configs.update(id, { value: 140 }, { actor: "", requestId: "bad-context" })).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    expect(repositories.configs.get(id)?.value).toBe(125);
    expect(repositories.revisions.list(id)).toHaveLength(2);

    const disabled = repositories.configs.update(id, { enabled: false, expectedVersion: 2 }, { actor: "operator", requestId: "disable" });
    expect(repositories.revisions.list(id)[0]).toMatchObject({ revision: disabled.version, action: "CONFIG_DISABLED", path: "staging/checkout-service/limits/max-cart-items" });
    const archived = repositories.configs.update(id, { status: "archived", expectedVersion: 3 }, { actor: "operator", requestId: "archive" });
    expect(repositories.revisions.list(id)[0]).toMatchObject({ revision: archived.version, action: "CONFIG_ARCHIVED", path: "staging/checkout-service/limits/max-cart-items" });
  });

  it("validates override type, scope, and uniqueness", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const id = "env-development-new-checkout-enabled";
    expect(() => repositories.overrides.put(id, { scopeType: "region", scopeKey: "", enabled: true, value: true }, { actor: "tester", requestId: "empty" })).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    expect(() => repositories.overrides.put(id, { scopeType: "region", scopeKey: "south-central", enabled: true, value: "true" }, { actor: "tester", requestId: "wrong-type" })).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    repositories.overrides.put(id, { scopeType: "region", scopeKey: "south-central", enabled: false, value: false }, { actor: "tester", requestId: "valid" });
    expect(() => database.$client.prepare("INSERT INTO config_overrides VALUES ('duplicate', ?, 'region', 'south-central', 1, 'true', 1, ?, ?)").run(id, new Date().toISOString(), new Date().toISOString())).toThrow(/UNIQUE/);
  });

  it("persists the stable config path for override create, update, and delete revisions", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const id = "env-development-new-checkout-enabled";
    const created = repositories.overrides.put(id, { scopeType: "region", scopeKey: "south-central", enabled: true, value: false, expectedConfigVersion: 1 }, { actor: "tester", requestId: "override-create" });
    repositories.overrides.put(id, { scopeType: "region", scopeKey: "south-central", enabled: false, value: false, expectedConfigVersion: 2, expectedVersion: created.version }, { actor: "tester", requestId: "override-update" });
    repositories.overrides.remove(id, "region", "south-central", { actor: "tester", requestId: "override-delete" }, 2, 3);
    expect(repositories.revisions.list(id).slice(0, 3)).toEqual([
      expect.objectContaining({ action: "OVERRIDE_DELETED", path: "development/checkout-service/release-flags/new-checkout-enabled" }),
      expect.objectContaining({ action: "OVERRIDE_UPDATED", path: "development/checkout-service/release-flags/new-checkout-enabled" }),
      expect.objectContaining({ action: "OVERRIDE_CREATED", path: "development/checkout-service/release-flags/new-checkout-enabled" }),
    ]);
  });

  it("reverts a base config snapshot as a new revision without changing deployment overrides", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const id = "env-staging-max-cart-items";
    repositories.overrides.put(id, { scopeType: "region", scopeKey: "south-central", enabled: true, value: 75, expectedConfigVersion: 1 }, { actor: "operator", requestId: "override" });
    const changed = repositories.configs.update(id, { value: 150, enabled: false, expectedVersion: 2 }, { actor: "operator", requestId: "change" });
    const reverted = repositories.revertConfig(id, 1, changed.version, { actor: "operator", requestId: "revert" });
    expect(reverted).toMatchObject({ value: 100, enabled: true, version: 4 });
    expect(repositories.overrides.list(id)).toEqual([expect.objectContaining({ scopeType: "region", scopeKey: "south-central", value: 75 })]);
    expect(repositories.revisions.list(id)[0]).toMatchObject({ action: "CONFIG_REVERTED", revision: 4, scope: { type: "revert", targetRevision: 1 }, requestId: "revert" });
    expect(() => repositories.revertConfig(id, 99, 4, { actor: "operator", requestId: "missing" })).toThrowError(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(() => repositories.revertConfig(id, 1, 3, { actor: "operator", requestId: "stale" })).toThrowError(expect.objectContaining({ code: "STALE_VERSION" }));
  });

  it("adds and backfills the audit path when migrating a legacy revision table", () => {
    seedDatabase(database);
    database.$client.exec("DROP TABLE config_revisions");
    database.$client.exec(`CREATE TABLE config_revisions (
      id TEXT PRIMARY KEY NOT NULL, config_id TEXT NOT NULL REFERENCES configs(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL, request_id TEXT NOT NULL,
      scope_json TEXT NOT NULL, before_json TEXT, after_json TEXT, created_at TEXT NOT NULL,
      UNIQUE(config_id, revision)
    )`);
    database.$client.prepare("INSERT INTO config_revisions (id, config_id, revision, action, actor, request_id, scope_json, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("legacy-revision", "env-production-checkout-layout", 1, "CONFIG_CREATED", "legacy", "legacy-request", "{}", null, "{}", "2025-01-01T00:00:00.000Z");
    migrate(database);
    const row = database.$client.prepare("SELECT path FROM config_revisions WHERE id = ?").get("legacy-revision") as { path: string };
    expect(row.path).toBe("production/checkout-service/release-flags/checkout-layout");
  });

  it("migrates legacy team and tenant overrides to deployment scopes", () => {
    seedDatabase(database);
    database.$client.exec(`DROP TABLE config_overrides;
      CREATE TABLE config_overrides (
        id TEXT PRIMARY KEY NOT NULL, config_id TEXT NOT NULL REFERENCES configs(id) ON DELETE CASCADE,
        scope_type TEXT NOT NULL CHECK(scope_type IN ('team','tenant')), scope_key TEXT NOT NULL,
        enabled INTEGER NOT NULL, value_json TEXT NOT NULL, version INTEGER NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(config_id, scope_type, scope_key)
      );
      INSERT INTO config_overrides VALUES
        ('legacy-region', 'env-production-new-checkout-enabled', 'team', 'south-central', 1, 'true', 1, '2025-01-01', '2025-01-01'),
        ('legacy-cluster', 'env-production-new-checkout-enabled', 'tenant', 'south-central-a', 1, 'false', 1, '2025-01-01', '2025-01-01');`);
    migrate(database);
    const scopes = database.$client.prepare("SELECT scope_type, scope_key FROM config_overrides ORDER BY scope_type").all();
    expect(scopes).toEqual([
      { scope_type: "cluster", scope_key: "south-central-a" },
      { scope_type: "region", scope_key: "south-central" },
    ]);
    expect(() => database.$client.prepare("INSERT INTO config_overrides VALUES ('legacy', ?, 'tenant', 'x', 1, 'true', 1, ?, ?)").run("env-production-new-checkout-enabled", "2025-01-01", "2025-01-01")).toThrow(/CHECK/);
  });
});
