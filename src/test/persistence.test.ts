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
    const evaluation = repositories.getConfigForEvaluation("env-production-new-checkout-enabled", "checkout", "acme");
    expect(evaluation?.teamOverride?.value).toBe(false);
    expect(evaluation?.tenantOverride?.value).toBe(true);
    expect(repositories.revisions.list("env-production-new-checkout-enabled")).toHaveLength(2);
  });

  it("stores falsy typed values without treating them as absent", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const created = repositories.configs.create({ groupId: "env-development-checkout-limits", key: "zero", name: "Zero", valueType: "integer", enabled: true, value: 0, offValue: 0, ownerTeam: "test" }, { actor: "tester", requestId: "create-zero" });
    const empty = repositories.configs.create({ groupId: "env-development-checkout-release", key: "empty", name: "Empty", valueType: "string", enabled: true, value: "", offValue: "", ownerTeam: "test" }, { actor: "tester", requestId: "create-empty" });
    expect(repositories.configs.get(created.id)?.value).toBe(0);
    expect(repositories.configs.get(empty.id)?.value).toBe("");
    const override = repositories.overrides.put(created.id, { scopeType: "team", scopeKey: "ops", enabled: true, value: 0 }, { actor: "tester", requestId: "override-zero" });
    expect(override.value).toBe(0);
  });

  it("couples mutations, version increments, and append-only revisions", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const id = "env-staging-max-cart-items";
    const updated = repositories.configs.update(id, { value: 125, expectedVersion: 1 }, { actor: "operator", requestId: "request-1" });
    expect(updated.version).toBe(2);
    expect(repositories.revisions.list(id)[0]).toMatchObject({ configVersion: 2, actor: "operator", requestId: "request-1" });
    expect(() => repositories.configs.update(id, { value: 130, expectedVersion: 1 }, { actor: "operator", requestId: "stale" })).toThrowError(expect.objectContaining({ code: "STALE_VERSION" }));
    expect(repositories.configs.get(id)?.value).toBe(125);

    expect(() => repositories.configs.update(id, { value: 140 }, { actor: "", requestId: "bad-context" })).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    expect(repositories.configs.get(id)?.value).toBe(125);
    expect(repositories.revisions.list(id)).toHaveLength(2);

    const disabled = repositories.configs.update(id, { enabled: false, expectedVersion: 2 }, { actor: "operator", requestId: "disable" });
    expect(repositories.revisions.list(id)[0]).toMatchObject({ revision: disabled.version, action: "CONFIG_DISABLED" });
  });

  it("validates override type, scope, and uniqueness", () => {
    seedDatabase(database);
    const repositories = createRepositories(database);
    const id = "env-development-new-checkout-enabled";
    expect(() => repositories.overrides.put(id, { scopeType: "team", scopeKey: "", enabled: true, value: true }, { actor: "tester", requestId: "empty" })).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    expect(() => repositories.overrides.put(id, { scopeType: "team", scopeKey: "ops", enabled: true, value: "true" }, { actor: "tester", requestId: "wrong-type" })).toThrowError(expect.objectContaining({ code: "VALIDATION" }));
    repositories.overrides.put(id, { scopeType: "team", scopeKey: "ops", enabled: false, value: false }, { actor: "tester", requestId: "valid" });
    expect(() => database.$client.prepare("INSERT INTO config_overrides VALUES ('duplicate', ?, 'team', 'ops', 1, 'true', 1, ?, ?)").run(id, new Date().toISOString(), new Date().toISOString())).toThrow(/UNIQUE/);
  });
});
