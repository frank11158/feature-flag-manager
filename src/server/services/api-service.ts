import type { ConfigDefinition, ConfigPath } from "../../domain/config.js";
import { evaluateConfig } from "../../domain/evaluation.js";
import { validateConfigValue } from "../../domain/value-validation.js";
import { createRepositories, RepositoryError, type ConfigRecord, type OverrideRecord } from "../repositories/index.js";
import type { AppDatabase } from "../db/database.js";

export class ApiService {
  readonly repositories;
  constructor(database: AppDatabase) { this.repositories = createRepositories(database); }

  hierarchy(config: ConfigRecord) {
    const group = this.repositories.groups.get(config.groupId);
    const service = group && this.repositories.services.get(group.serviceId);
    const environment = service && this.repositories.environments.get(service.environmentId);
    if (!group || !service || !environment) throw new RepositoryError("NOT_FOUND", "Configuration hierarchy was not found.");
    return { group, service, environment };
  }

  path(config: ConfigRecord): ConfigPath {
    const { group, service, environment } = this.hierarchy(config);
    return { environment: environment.key, service: service.key, configGroup: group.key, configKey: config.key };
  }

  definition(config: ConfigRecord): ConfigDefinition {
    return { path: this.path(config), valueType: config.valueType, enabled: config.enabled, value: config.value, offValue: config.offValue, revision: config.version };
  }

  evaluation(config: ConfigRecord, region?: OverrideRecord | null, cluster?: OverrideRecord | null) {
    const toOverride = (item?: OverrideRecord | null) => item ? ({ scopeKey: item.scopeKey, enabled: item.enabled, value: item.value, revision: item.version }) : null;
    return evaluateConfig({ definition: this.definition(config), regionOverride: toOverride(region), clusterOverride: toOverride(cluster) });
  }

  configDto(config: ConfigRecord, includeOverrides = false) {
    const { group, service, environment } = this.hierarchy(config);
    const base = {
      id: config.id, configGroupId: config.groupId, key: config.key, name: config.name,
      description: config.description, valueType: config.valueType, enabled: config.enabled,
      value: config.value, offValue: config.offValue, ownerTeam: config.ownerTeam, tags: config.tags,
      status: config.status, version: config.version, createdAt: config.createdAt, updatedAt: config.updatedAt,
      path: `${environment.key}/${service.key}/${group.key}/${config.key}`,
      hierarchy: {
        environment: { id: environment.id, key: environment.key, name: environment.name, kind: environment.kind },
        service: { id: service.id, key: service.key, name: service.name },
        configGroup: { id: group.id, key: group.key, name: group.name },
      },
    };
    if (!includeOverrides) return { ...base, effective: this.evaluation(config) };
    return { ...base, overrides: this.repositories.overrides.list(config.id), effective: this.evaluation(config) };
  }

  ensureProductionConfirmed(config: ConfigRecord, confirmed: boolean) {
    if (this.hierarchy(config).environment.kind === "production" && !confirmed) throw new ProductionConfirmationError();
  }

  ensureGroupProductionConfirmed(groupId: string, confirmed: boolean) {
    const group = this.repositories.groups.get(groupId);
    if (!group) throw new RepositoryError("NOT_FOUND", "Config group was not found.");
    const service = this.repositories.services.get(group.serviceId);
    const environment = service && this.repositories.environments.get(service.environmentId);
    if (!service || !environment) throw new RepositoryError("NOT_FOUND", "Configuration hierarchy was not found.");
    if (environment.kind === "production" && !confirmed) throw new ProductionConfirmationError();
  }

  ensureServiceProductionConfirmed(serviceId: string, confirmed: boolean) {
    const service = this.repositories.services.get(serviceId);
    if (!service) throw new RepositoryError("NOT_FOUND", "Service was not found.");
    const environment = this.repositories.environments.get(service.environmentId);
    if (!environment) throw new RepositoryError("NOT_FOUND", "Configuration hierarchy was not found.");
    if (environment.kind === "production" && !confirmed) throw new ProductionConfirmationError();
    return { service, environment };
  }

  validateMutationValues(config: ConfigRecord, value: unknown, offValue?: unknown) {
    const first = validateConfigValue(config.valueType, value);
    if (!first.valid) throw new ValueInputError("value", first.message);
    if (offValue !== undefined) {
      const second = validateConfigValue(config.valueType, offValue);
      if (!second.valid) throw new ValueInputError("offValue", second.message);
    }
  }
}

export class ProductionConfirmationError extends Error {}
export class ValueInputError extends Error { constructor(readonly field: string, message: string) { super(message); } }
