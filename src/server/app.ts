import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError, type ZodType } from "zod";
import { formatConfigPath } from "../domain/config.js";
import type { AppDatabase } from "./db/database.js";
import { type Logger, consoleLogger } from "./logging/logger.js";
import { RepositoryError } from "./repositories/index.js";
import { StoredValueError } from "./repositories/serialization.js";
import { ApiService, ProductionConfirmationError, ValueInputError } from "./services/api-service.js";
import {
  createConfigGroupSchema, createConfigSchema, deleteOverrideQuerySchema, evaluateSchema, idSchema, listConfigsQuerySchema,
  putOverrideSchema, revertConfigSchema, revisionQuerySchema, updateConfigSchema,
} from "./api/schemas.js";

type RequestWithId = Request & { requestId: string };
function identified(request: Request): RequestWithId { return request as unknown as RequestWithId; }

function requestId(request: Request): string {
  const supplied = request.header("x-request-id");
  return supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied) ? supplied : randomUUID();
}

function parse<T>(schema: ZodType<T>, value: unknown): T { return schema.parse(value); }
function confirmed(request: Request): boolean { return request.header("x-confirm-production") === "true"; }
function context(request: Request) { return { actor: "demo-user", requestId: identified(request).requestId }; }
function ok(response: Response, data: unknown, status = 200) { response.status(status).json({ data, requestId: identified(response.req).requestId }); }
function params(request: Request, key: string): string { return parse(idSchema, request.params[key]); }

function environmentDto(item: ReturnType<ApiService["repositories"]["environments"]["get"]> extends infer T ? NonNullable<T> : never) {
  return { id: item.id, key: item.key, name: item.name, kind: item.kind, sortOrder: item.sortOrder, createdAt: item.createdAt };
}

export interface CreateAppOptions { database: AppDatabase; logger?: Logger }

export function createApp({ database, logger = consoleLogger }: CreateAppOptions) {
  const app = express();
  const service = new ApiService(database);
  app.disable("x-powered-by");

  app.use((request, response, next) => {
    const started = performance.now();
    const current = identified(request);
    current.requestId = requestId(request);
    response.setHeader("X-Request-Id", current.requestId);
    response.on("finish", () => logger.info({ event: "request.completed", requestId: current.requestId, method: request.method, path: request.path, status: response.statusCode, durationMs: Math.round((performance.now() - started) * 100) / 100 }));
    next();
  });
  // Leave room for the JSON request envelope around a domain value capped at 64 KiB.
  app.use(express.json({ limit: "144kb" }));

  app.get("/api/health", (_request, response) => ok(response, { status: "ok" }));

  app.get("/api/environments", (_request, response) => {
    ok(response, { environments: service.repositories.environments.list().map(environmentDto) });
  });

  app.get("/api/environments/:environmentId/services", (request, response) => {
    const environmentId = params(request, "environmentId");
    if (!service.repositories.environments.get(environmentId)) throw new RepositoryError("NOT_FOUND", "Environment was not found.");
    ok(response, { services: service.repositories.services.list(environmentId).map((item) => ({ id: item.id, environmentId: item.environmentId, key: item.key, name: item.name, description: item.description, ownerTeam: item.ownerTeam, createdAt: item.createdAt })) });
  });

  app.get("/api/services/:serviceId/config-groups", (request, response) => {
    const serviceId = params(request, "serviceId");
    if (!service.repositories.services.get(serviceId)) throw new RepositoryError("NOT_FOUND", "Service was not found.");
    ok(response, { configGroups: service.repositories.groups.list(serviceId) });
  });

  app.post("/api/services/:serviceId/config-groups", (request, response) => {
    const serviceId = params(request, "serviceId");
    const hierarchy = service.ensureServiceProductionConfirmed(serviceId, confirmed(request));
    const body = parse(createConfigGroupSchema, request.body);
    const created = service.repositories.groups.create({ serviceId, key: body.key, name: body.name, description: body.description });
    const path = `${hierarchy.environment.key}/${hierarchy.service.key}/${created.key}`;
    logger.info({ event: "config-group.created", requestId: identified(request).requestId, configGroupId: created.id, serviceId, path });
    response.location(`/api/services/${serviceId}/config-groups`);
    ok(response, created, 201);
  });

  app.get("/api/config-groups/:groupId/configs", (request, response) => {
    const groupId = params(request, "groupId");
    if (!service.repositories.groups.get(groupId)) throw new RepositoryError("NOT_FOUND", "Config group was not found.");
    const query = parse(listConfigsQuerySchema, request.query);
    const needle = query.q?.toLocaleLowerCase();
    const configs = service.repositories.configs.list(groupId).filter((config) => {
      if (config.status !== query.status || (query.type && config.valueType !== query.type)) return false;
      if (query.enabled && config.enabled !== (query.enabled === "true")) return false;
      return !needle || [config.key, config.name, config.description].some((value) => value.toLocaleLowerCase().includes(needle));
    }).map((config) => service.configDto(config));
    ok(response, { configs });
  });

  app.post("/api/config-groups/:groupId/configs", (request, response) => {
    const groupId = params(request, "groupId");
    service.ensureGroupProductionConfirmed(groupId, confirmed(request));
    const body = parse(createConfigSchema, request.body);
    const created = service.repositories.configs.create({ groupId, key: body.key, name: body.name, description: body.description, valueType: body.valueType, enabled: body.enabled, value: body.value, offValue: body.offValue, ownerTeam: body.ownerTeam, tags: body.tags }, context(request));
    logger.info({ event: "config.created", requestId: identified(request).requestId, configId: created.id, path: formatConfigPath(service.path(created)), version: created.version });
    response.location(`/api/configs/${created.id}`);
    ok(response, service.configDto(created, true), 201);
  });

  app.get("/api/configs/:configId", (request, response) => {
    const config = service.repositories.configs.get(params(request, "configId"));
    if (!config) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    ok(response, service.configDto(config, true));
  });

  app.patch("/api/configs/:configId", (request, response) => {
    const configId = params(request, "configId");
    const current = service.repositories.configs.get(configId);
    if (!current) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    service.ensureProductionConfirmed(current, confirmed(request));
    const body = parse(updateConfigSchema, request.body);
    if (body.value !== undefined) service.validateMutationValues(current, body.value, body.offValue);
    else if (body.offValue !== undefined) {
      const result = service.validateMutationValues(current, current.value, body.offValue);
      void result;
    }
    const updated = service.repositories.configs.update(configId, body, context(request));
    logger.info({ event: "config.updated", requestId: identified(request).requestId, configId, path: formatConfigPath(service.path(updated)), version: updated.version });
    ok(response, service.configDto(updated, true));
  });

  app.get("/api/configs/:configId/revisions", (request, response) => {
    const configId = params(request, "configId");
    if (!service.repositories.configs.get(configId)) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    const query = parse(revisionQuerySchema, request.query);
    const eligible = service.repositories.revisions.list(configId).filter((item) => query.beforeRevision === undefined || item.revision < query.beforeRevision);
    const limit = query.limit ?? 50;
    const revisions = eligible.slice(0, limit);
    const nextBeforeRevision = eligible.length > limit ? revisions.at(-1)?.revision ?? null : null;
    ok(response, { revisions, nextBeforeRevision });
  });

  app.post("/api/configs/:configId/revert", (request, response) => {
    const configId = params(request, "configId");
    const current = service.repositories.configs.get(configId);
    if (!current) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    service.ensureProductionConfirmed(current, confirmed(request));
    const body = parse(revertConfigSchema, request.body);
    const reverted = service.repositories.revertConfig(configId, body.targetRevision, body.expectedVersion, context(request));
    logger.info({ event: "config.reverted", requestId: identified(request).requestId, configId, path: formatConfigPath(service.path(reverted)), targetRevision: body.targetRevision, version: reverted.version });
    ok(response, service.configDto(reverted, true));
  });

  app.put("/api/configs/:configId/overrides", (request, response) => {
    const configId = params(request, "configId");
    const config = service.repositories.configs.get(configId);
    if (!config) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    service.ensureProductionConfirmed(config, confirmed(request));
    const body = parse(putOverrideSchema, request.body);
    service.validateMutationValues(config, body.value);
    const existing = service.repositories.overrides.get(configId, body.scopeType, body.scopeKey);
    if (body.expectedOverrideVersion === null && existing) throw new RepositoryError("DUPLICATE", "The override already exists.");
    if (body.expectedOverrideVersion !== null && !existing) throw new RepositoryError("NOT_FOUND", "Override was not found.");
    const override = service.repositories.overrides.put(configId, {
      scopeType: body.scopeType, scopeKey: body.scopeKey, enabled: body.enabled, value: body.value,
      expectedConfigVersion: body.expectedConfigVersion, expectedVersion: body.expectedOverrideVersion ?? undefined,
    }, context(request));
    const updated = service.repositories.configs.get(configId)!;
    logger.info({ event: "override.updated", requestId: identified(request).requestId, configId, path: formatConfigPath(service.path(updated)), scopeType: body.scopeType, version: updated.version });
    ok(response, { config: service.configDto(updated, true), override }, existing ? 200 : 201);
  });

  app.delete("/api/configs/:configId/overrides/:overrideId", (request, response) => {
    const configId = params(request, "configId");
    const overrideId = params(request, "overrideId");
    const config = service.repositories.configs.get(configId);
    if (!config) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    service.ensureProductionConfirmed(config, confirmed(request));
    const query = parse(deleteOverrideQuerySchema, request.query);
    const override = service.repositories.overrides.list(configId).find((item) => item.id === overrideId);
    if (!override) throw new RepositoryError("NOT_FOUND", "Override was not found.");
    service.repositories.overrides.remove(configId, override.scopeType, override.scopeKey, context(request), query.expectedOverrideVersion, query.expectedConfigVersion);
    const updated = service.repositories.configs.get(configId)!;
    logger.info({ event: "override.deleted", requestId: identified(request).requestId, configId, path: formatConfigPath(service.path(updated)), scopeType: override.scopeType, version: updated.version });
    ok(response, { config: service.configDto(updated, true), deletedOverrideId: overrideId });
  });

  app.post("/api/evaluations", (request, response) => {
    const body = parse(evaluateSchema, request.body);
    const loaded = service.repositories.getConfigForEvaluation(body.configId, body.region, body.cluster);
    if (!loaded) throw new RepositoryError("NOT_FOUND", "Config was not found.");
    const evaluation = service.evaluation(loaded.config, loaded.regionOverride, loaded.clusterOverride);
    if (evaluation.error) logger.error({ event: "evaluation.failed", requestId: identified(request).requestId, configId: body.configId, reason: evaluation.reason, errorCode: evaluation.error.code });
    ok(response, evaluation);
  });

  app.use("/api", (_request, _response, next) => next(new RepositoryError("NOT_FOUND", "API route was not found.")));

  app.use((error: unknown, request: Request, response: Response, next: NextFunction) => {
    void next;
    const current = identified(request);
    let status = 500; let code = "INTERNAL_ERROR"; let message = "An unexpected error occurred."; let fieldErrors: Record<string, string[]> | undefined;
    if (error instanceof ZodError) {
      status = 400; code = "VALIDATION_ERROR"; message = "Request validation failed."; fieldErrors = {};
      for (const issue of error.issues) { const key = issue.path.join(".") || "request"; (fieldErrors[key] ??= []).push(issue.message); }
      logger.info({ event: "validation.rejected", requestId: current.requestId, path: request.path, fieldErrors });
    } else if (error instanceof ProductionConfirmationError) {
      status = 400; code = "VALIDATION_ERROR"; message = "Production changes require confirmation."; fieldErrors = { "headers.x-confirm-production": ["Set X-Confirm-Production to true."] };
    } else if (error instanceof ValueInputError) {
      status = 400; code = "VALIDATION_ERROR"; message = "Request validation failed."; fieldErrors = { [error.field]: [error.message] };
    } else if (error instanceof RepositoryError) {
      if (error.code === "NOT_FOUND") { status = 404; code = "NOT_FOUND"; }
      else if (error.code === "DUPLICATE") { status = 409; code = "CONFLICT"; }
      else if (error.code === "STALE_VERSION") { status = 409; code = "STALE_VERSION"; }
      else if (error.code === "VALIDATION") { status = 400; code = "VALIDATION_ERROR"; }
      else if (error.code === "CORRUPT_DATA") { status = 500; code = "STORED_VALUE_INVALID"; }
      message = error.message;
    } else if (error instanceof StoredValueError && error.code === "CORRUPT_DATA") {
      status = 500; code = "STORED_VALUE_INVALID"; message = "Stored configuration data is invalid.";
    } else if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large") {
      status = 413; code = "PAYLOAD_TOO_LARGE"; message = "JSON payload must not exceed 64 KiB.";
    } else if (error instanceof SyntaxError && "body" in error) {
      status = 400; code = "VALIDATION_ERROR"; message = "Request body must be valid JSON.";
    }
    if (status === 400 && !(error instanceof ZodError)) logger.info({ event: "validation.rejected", requestId: current.requestId, path: request.path, fieldErrors });
    if (status === 500) logger.error({ event: "database.operation_failed", requestId: current.requestId, path: request.path, error: error instanceof Error ? error.name : "UnknownError" });
    response.status(status).json({ error: { code, message, ...(fieldErrors ? { fieldErrors } : {}) }, requestId: current.requestId });
  });
  return app;
}
