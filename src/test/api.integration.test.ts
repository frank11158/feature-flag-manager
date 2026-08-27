import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app.js";
import { createDatabase, type AppDatabase } from "../server/db/database.js";
import { migrate } from "../server/db/migrate.js";
import { createRepositories } from "../server/repositories/index.js";
import type { Logger, LogFields } from "../server/logging/logger.js";

class MemoryLogger implements Logger {
  entries: LogFields[] = [];
  info(fields: LogFields) { this.entries.push(fields); }
  error(fields: LogFields) { this.entries.push(fields); }
}

describe("feature flag API", () => {
  let database: AppDatabase;
  let app: ReturnType<typeof createApp>;
  let logger: MemoryLogger;
  let developmentGroupId: string;
  let productionGroupId: string;

  beforeEach(() => {
    database = createDatabase(":memory:");
    migrate(database);
    logger = new MemoryLogger();
    app = createApp({ database, logger });
    const repositories = createRepositories(database);
    const development = repositories.environments.create({ id: "env-dev", key: "development", name: "Development", kind: "development" });
    const production = repositories.environments.create({ id: "env-prod", key: "production", name: "Production", kind: "production", sortOrder: 2 });
    const devService = repositories.services.create({ id: "svc-dev", environmentId: development.id, key: "checkout-service", name: "Checkout", ownerTeam: "platform" });
    const prodService = repositories.services.create({ id: "svc-prod", environmentId: production.id, key: "checkout-service", name: "Checkout", ownerTeam: "platform" });
    developmentGroupId = repositories.groups.create({ id: "group-dev", serviceId: devService.id, key: "release-flags", name: "Release Flags" }).id;
    productionGroupId = repositories.groups.create({ id: "group-prod", serviceId: prodService.id, key: "release-flags", name: "Release Flags" }).id;
  });

  afterEach(() => database.$client.close());

  const createBody = (key: string, valueType = "boolean", value: unknown = true, offValue: unknown = false) => ({
    key, name: key, valueType, enabled: true, value, offValue, ownerTeam: "platform", tags: ["release"],
  });

  async function createConfig(key = "new-checkout-enabled") {
    const response = await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).set("X-Request-Id", "create-request").send(createBody(key));
    expect(response.status).toBe(201);
    return response.body.data as { id: string; version: number; overrides: Array<{ id: string; version: number }> };
  }

  it("lists hierarchy resources and returns a stable request ID envelope", async () => {
    const environments = await request(app).get("/api/environments").set("X-Request-Id", "client.123");
    expect(environments.status).toBe(200);
    expect(environments.headers["x-request-id"]).toBe("client.123");
    expect(environments.body.requestId).toBe("client.123");
    expect(environments.body.data.environments.map((item: { key: string }) => item.key)).toEqual(["development", "production"]);

    const services = await request(app).get("/api/environments/env-dev/services");
    expect(services.body.data.services).toHaveLength(1);
    const groups = await request(app).get("/api/services/svc-dev/config-groups");
    expect(groups.body.data.configGroups[0].id).toBe(developmentGroupId);
    expect((await request(app).get("/api/environments/missing/services")).status).toBe(404);
  });

  it("creates validated config groups with duplicate and production safeguards", async () => {
    const created = await request(app).post("/api/services/svc-dev/config-groups")
      .set("X-Request-Id", "group-create")
      .send({ key: "payment-rules", name: "Payment Rules", description: "Payment routing controls" });
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe("/api/services/svc-dev/config-groups");
    expect(created.body.data).toMatchObject({ serviceId: "svc-dev", key: "payment-rules", name: "Payment Rules", description: "Payment routing controls" });
    expect(logger.entries).toContainEqual(expect.objectContaining({ event: "config-group.created", requestId: "group-create", configGroupId: created.body.data.id, path: "development/checkout-service/payment-rules" }));

    const listed = await request(app).get("/api/services/svc-dev/config-groups");
    expect(listed.body.data.configGroups.map((item: { key: string }) => item.key)).toContain("payment-rules");
    expect((await request(app).post("/api/services/svc-dev/config-groups").send({ key: "payment-rules", name: "Duplicate" })).status).toBe(409);
    expect((await request(app).post("/api/services/svc-dev/config-groups").send({ key: "Bad Key", name: "Bad" })).status).toBe(400);
    expect((await request(app).post("/api/services/missing/config-groups").send({ key: "missing", name: "Missing" })).status).toBe(404);

    const blocked = await request(app).post("/api/services/svc-prod/config-groups").send({ key: "payment-rules", name: "Payment Rules" });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.fieldErrors["headers.x-confirm-production"]).toBeDefined();
    expect((await request(app).post("/api/services/svc-prod/config-groups").set("X-Confirm-Production", "true").send({ key: "payment-rules", name: "Payment Rules" })).status).toBe(201);
  });

  it("creates every supported value type, paths/effective values, filters, and audit request IDs", async () => {
    const cases: Array<[string, string, unknown, unknown]> = [
      ["flag", "boolean", false, true], ["layout", "string", "", "off"], ["limit", "integer", 10, 0],
      ["threshold", "number", 0.25, 0], ["theme", "json", { theme: "dark" }, null],
    ];
    for (const [key, type, value, off] of cases) {
      const response = await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).set("X-Request-Id", `create-${key}`).send(createBody(key, type, value, off));
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.data.path).toBe(`development/checkout-service/release-flags/${key}`);
      expect(response.body.data.effective.value).toEqual(value);
      const revisions = await request(app).get(`/api/configs/${response.body.data.id}/revisions`);
      expect(revisions.body.data.revisions[0]).toMatchObject({ revision: 1, action: "CONFIG_CREATED", requestId: `create-${key}`, path: `development/checkout-service/release-flags/${key}` });
    }
    const filtered = await request(app).get(`/api/config-groups/${developmentGroupId}/configs?type=string&q=lay&enabled=true`);
    expect(filtered.body.data.configs.map((item: { key: string }) => item.key)).toEqual(["layout"]);
  });

  it("rejects duplicate keys, coercion, fractional integers, unknown fields, and malformed scopes", async () => {
    expect((await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).send(createBody("same"))).status).toBe(201);
    const duplicate = await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).send(createBody("same"));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("CONFLICT");
    expect((await request(app).post(`/api/config-groups/${productionGroupId}/configs`).set("X-Confirm-Production", "true").send(createBody("same"))).status).toBe(201);

    const wrongBoolean = await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).send(createBody("bad-bool", "boolean", "true", false));
    expect(wrongBoolean.status).toBe(400);
    expect(wrongBoolean.body.error.fieldErrors.value).toBeDefined();
    expect((await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).send(createBody("bad-int", "integer", 1.5, 0))).status).toBe(400);
    expect((await request(app).post(`/api/config-groups/${developmentGroupId}/configs`).send({ ...createBody("extra"), surprise: true })).status).toBe(400);

    const config = await createConfig("scope-test");
    const invalidScope = await request(app).put(`/api/configs/${config.id}/overrides`).send({ scopeType: "region", scopeKey: "Bad Scope", enabled: true, value: true, expectedConfigVersion: 1, expectedOverrideVersion: null });
    expect(invalidScope.status).toBe(400);
  });

  it("requires explicit production confirmation for every mutation", async () => {
    const blocked = await request(app).post(`/api/config-groups/${productionGroupId}/configs`).send(createBody("production-flag"));
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.fieldErrors["headers.x-confirm-production"]).toBeDefined();
    const created = await request(app).post(`/api/config-groups/${productionGroupId}/configs`).set("X-Confirm-Production", "true").send(createBody("production-flag"));
    expect(created.status).toBe(201);
    expect((await request(app).patch(`/api/configs/${created.body.data.id}`).send({ expectedVersion: 1, enabled: false })).status).toBe(400);
    expect((await request(app).patch(`/api/configs/${created.body.data.id}`).set("X-Confirm-Production", "true").send({ expectedVersion: 1, enabled: false })).status).toBe(200);
  });

  it("enforces optimistic concurrency and writes one atomic revision per update", async () => {
    const config = await createConfig("versioned");
    const updated = await request(app).patch(`/api/configs/${config.id}`).set("X-Request-Id", "update-2").send({ expectedVersion: 1, enabled: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.version).toBe(2);
    const stale = await request(app).patch(`/api/configs/${config.id}`).send({ expectedVersion: 1, name: "Lost update" });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("STALE_VERSION");
    const revisions = await request(app).get(`/api/configs/${config.id}/revisions`);
    expect(revisions.body.data.revisions).toHaveLength(2);
    expect(revisions.body.data.revisions[0]).toMatchObject({ revision: 2, action: "CONFIG_DISABLED", requestId: "update-2" });
  });

  it("reads revision history and reverts a config as a new audited version", async () => {
    const config = await createConfig("revertible");
    const changed = await request(app).patch(`/api/configs/${config.id}`).send({ expectedVersion: 1, enabled: false, value: false });
    expect(changed.status).toBe(200);
    const reverted = await request(app).post(`/api/configs/${config.id}/revert`).set("X-Request-Id", "revert-request").send({ targetRevision: 1, expectedVersion: 2 });
    expect(reverted.status).toBe(200);
    expect(reverted.body.data).toMatchObject({ enabled: true, value: true, version: 3 });
    const history = await request(app).get(`/api/configs/${config.id}/revisions`);
    expect(history.body.data.revisions[0]).toMatchObject({ action: "CONFIG_REVERTED", revision: 3, requestId: "revert-request", scope: { type: "revert", targetRevision: 1 } });
    expect((await request(app).post(`/api/configs/${config.id}/revert`).send({ targetRevision: 1, expectedVersion: 2 })).status).toBe(409);
    expect((await request(app).post(`/api/configs/${config.id}/revert`).send({ targetRevision: 99, expectedVersion: 3 })).status).toBe(404);

    const production = await request(app).post(`/api/config-groups/${productionGroupId}/configs`).set("X-Confirm-Production", "true").send(createBody("prod-revert"));
    expect((await request(app).post(`/api/configs/${production.body.data.id}/revert`).send({ targetRevision: 1, expectedVersion: 1 })).status).toBe(400);
    expect((await request(app).post(`/api/configs/${production.body.data.id}/revert`).set("X-Confirm-Production", "true").send({ targetRevision: 1, expectedVersion: 1 })).status).toBe(200);
    expect(logger.entries).toContainEqual(expect.objectContaining({ event: "config.reverted", configId: config.id, targetRevision: 1, version: 3 }));
  });

  it("creates deployment overrides, evaluates cluster precedence, and deletes only owned overrides", async () => {
    const config = await createConfig("precedence");
    const region = await request(app).put(`/api/configs/${config.id}/overrides`).send({ scopeType: "region", scopeKey: "south-central", enabled: true, value: false, expectedConfigVersion: 1, expectedOverrideVersion: null });
    expect(region.status).toBe(201);
    expect(region.body.data.config.version).toBe(2);
    const cluster = await request(app).put(`/api/configs/${config.id}/overrides`).send({ scopeType: "cluster", scopeKey: "south-central-a", enabled: true, value: true, expectedConfigVersion: 2, expectedOverrideVersion: null });
    expect(cluster.status).toBe(201);
    const evaluation = await request(app).post("/api/evaluations").send({ configId: config.id, region: "south-central", cluster: "south-central-a" });
    expect(evaluation.body.data).toMatchObject({ reason: "CLUSTER_OVERRIDE", value: true, matchedScope: { cluster: "south-central-a" } });
    const regionOnly = await request(app).post("/api/evaluations").send({ configId: config.id, region: "south-central", cluster: "other" });
    expect(regionOnly.body.data).toMatchObject({ reason: "REGION_OVERRIDE", value: false });

    const other = await createConfig("other-config");
    const wrongOwner = await request(app).delete(`/api/configs/${other.id}/overrides/${cluster.body.data.override.id}?expectedConfigVersion=1&expectedOverrideVersion=1`);
    expect(wrongOwner.status).toBe(404);
    const removed = await request(app).delete(`/api/configs/${config.id}/overrides/${cluster.body.data.override.id}?expectedConfigVersion=3&expectedOverrideVersion=1`);
    expect(removed.status).toBe(200);
    expect(removed.body.data.config.version).toBe(4);
    const path = "development/checkout-service/release-flags/precedence";
    expect(logger.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "override.updated", configId: config.id, path, scopeType: "region" }),
      expect.objectContaining({ event: "override.updated", configId: config.id, path, scopeType: "cluster" }),
      expect.objectContaining({ event: "override.deleted", configId: config.id, path, scopeType: "cluster" }),
    ]));
    const revisions = await request(app).get(`/api/configs/${config.id}/revisions`);
    expect(revisions.body.data.revisions.slice(0, 3)).toEqual([
      expect.objectContaining({ action: "OVERRIDE_DELETED", path }),
      expect.objectContaining({ action: "OVERRIDE_CREATED", path }),
      expect.objectContaining({ action: "OVERRIDE_CREATED", path }),
    ]);
  });

  it("returns safe envelopes for malformed, oversized, missing, and corrupt data", async () => {
    const malformed = await request(app).post("/api/evaluations").set("Content-Type", "application/json").send('{"configId":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe("VALIDATION_ERROR");
    const oversized = await request(app).post("/api/evaluations").send({ configId: "x".repeat(160_000) });
    expect(oversized.status).toBe(413);
    expect(oversized.body.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect((await request(app).post("/api/evaluations").send({ configId: "missing" })).status).toBe(404);

    const config = await createConfig("corrupt");
    database.$client.prepare("UPDATE configs SET value_json = ? WHERE id = ?").run("not-json", config.id);
    const corrupt = await request(app).get(`/api/configs/${config.id}`);
    expect(corrupt.status).toBe(500);
    expect(corrupt.body.error.code).toBe("STORED_VALUE_INVALID");
    expect(JSON.stringify(corrupt.body)).not.toContain("SQLITE");
    expect(logger.entries.some((entry) => entry.event === "database.operation_failed")).toBe(true);

    const fallback = await createConfig("safe-fallback");
    database.$client.prepare("UPDATE configs SET value_json = ? WHERE id = ?").run("not-json", fallback.id);
    const evaluation = await request(app).post("/api/evaluations").send({ configId: fallback.id });
    expect(evaluation.status).toBe(200);
    expect(evaluation.body.data).toMatchObject({ enabled: false, value: false, reason: "TYPE_MISMATCH" });

    const overrideFallback = await createConfig("safe-override-fallback");
    const override = await request(app).put(`/api/configs/${overrideFallback.id}/overrides`).send({
      scopeType: "cluster", scopeKey: "corrupt-cluster", enabled: true, value: true,
      expectedConfigVersion: 1, expectedOverrideVersion: null,
    });
    database.$client.prepare("UPDATE config_overrides SET value_json = ? WHERE id = ?")
      .run("not-json", override.body.data.override.id);
    const overrideEvaluation = await request(app).post("/api/evaluations")
      .send({ configId: overrideFallback.id, cluster: "corrupt-cluster" });
    expect(overrideEvaluation.status).toBe(200);
    expect(overrideEvaluation.body.data).toMatchObject({ enabled: false, value: false, reason: "TYPE_MISMATCH" });
  });
});
