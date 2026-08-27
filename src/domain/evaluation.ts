import {
  formatConfigPath,
  type ConfigDefinition,
  type ConfigOverride,
  type ConfigPath,
  type ConfigValue,
  type ConfigValueType,
} from "./config.js";
import {
  validateConfigValue,
  type ValueValidationErrorCode,
} from "./value-validation.js";

export type EvaluationReason =
  | "CLUSTER_OVERRIDE"
  | "REGION_OVERRIDE"
  | "ENVIRONMENT_CONFIG"
  | "DISABLED"
  | "CONFIG_NOT_FOUND"
  | "TYPE_MISMATCH"
  | "EVALUATION_ERROR";

export type MatchedScope = Omit<ConfigPath, "configKey"> & {
  region?: string;
  cluster?: string;
};

export interface EvaluationDetails {
  configKey: string | null;
  path: string | null;
  enabled: boolean;
  value: ConfigValue | null;
  type: ConfigValueType | null;
  reason: EvaluationReason;
  matchedScope: MatchedScope | null;
  revision: number | null;
  error?: {
    code: ValueValidationErrorCode | "EVALUATION_ERROR";
    message: string;
  };
}

export interface EvaluateConfigInput {
  definition: ConfigDefinition | null | undefined;
  regionOverride?: ConfigOverride | null;
  clusterOverride?: ConfigOverride | null;
}

type SelectedRecord = {
  enabled: boolean;
  value: unknown;
  revision: number;
  sourceReason: Exclude<
    EvaluationReason,
    "DISABLED" | "CONFIG_NOT_FOUND" | "TYPE_MISMATCH" | "EVALUATION_ERROR"
  >;
  scopeKey?: string;
};

function baseScope(definition: ConfigDefinition): MatchedScope {
  return {
    environment: definition.path.environment,
    service: definition.path.service,
    configGroup: definition.path.configGroup,
  };
}

function selectedScope(
  definition: ConfigDefinition,
  selected: SelectedRecord,
): MatchedScope {
  const scope = baseScope(definition);
  if (selected.sourceReason === "CLUSTER_OVERRIDE") {
    scope.cluster = selected.scopeKey;
  } else if (selected.sourceReason === "REGION_OVERRIDE") {
    scope.region = selected.scopeKey;
  }
  return scope;
}

function selectRecord({
  definition,
  clusterOverride,
  regionOverride,
}: EvaluateConfigInput & { definition: ConfigDefinition }): SelectedRecord {
  if (clusterOverride != null) {
    return {
      ...clusterOverride,
      sourceReason: "CLUSTER_OVERRIDE",
    };
  }
  if (regionOverride != null) {
    return {
      ...regionOverride,
      sourceReason: "REGION_OVERRIDE",
    };
  }
  return {
    enabled: definition.enabled,
    value: definition.value,
    revision: definition.revision,
    sourceReason: "ENVIRONMENT_CONFIG",
  };
}

function safeInvalidResult(
  definition: ConfigDefinition,
  selected: SelectedRecord,
  code: ValueValidationErrorCode,
  message: string,
): EvaluationDetails {
  const offValue = validateConfigValue(definition.valueType, definition.offValue);
  return {
    configKey: definition.path.configKey,
    path: formatConfigPath(definition.path),
    enabled: false,
    value: offValue.valid ? offValue.value : null,
    type: definition.valueType,
    reason: "TYPE_MISMATCH",
    matchedScope: selectedScope(definition, selected),
    revision: selected.revision,
    error: { code, message },
  };
}

/** Resolve a definition and its already-loaded overrides without side effects. */
export function evaluateConfig(input: EvaluateConfigInput): EvaluationDetails {
  const { definition } = input;
  if (definition == null) {
    return {
      configKey: null,
      path: null,
      enabled: false,
      value: null,
      type: null,
      reason: "CONFIG_NOT_FOUND",
      matchedScope: null,
      revision: null,
    };
  }

  try {
    const selected = selectRecord({ ...input, definition });
    const scope = selectedScope(definition, selected);

    if (!selected.enabled) {
      const offValue = validateConfigValue(definition.valueType, definition.offValue);
      if (!offValue.valid) {
        return safeInvalidResult(
          definition,
          selected,
          offValue.code,
          `Stored off value is invalid: ${offValue.message}`,
        );
      }
      return {
        configKey: definition.path.configKey,
        path: formatConfigPath(definition.path),
        enabled: false,
        value: offValue.value,
        type: definition.valueType,
        reason: "DISABLED",
        matchedScope: scope,
        revision: selected.revision,
      };
    }

    const value = validateConfigValue(definition.valueType, selected.value);
    if (!value.valid) {
      return safeInvalidResult(
        definition,
        selected,
        value.code,
        `Stored configured value is invalid: ${value.message}`,
      );
    }

    return {
      configKey: definition.path.configKey,
      path: formatConfigPath(definition.path),
      enabled: true,
      value: value.value,
      type: definition.valueType,
      reason: selected.sourceReason,
      matchedScope: scope,
      revision: selected.revision,
    };
  } catch {
    return {
      configKey: definition.path.configKey,
      path: formatConfigPath(definition.path),
      enabled: false,
      value: null,
      type: definition.valueType,
      reason: "EVALUATION_ERROR",
      matchedScope: baseScope(definition),
      revision: definition.revision,
      error: {
        code: "EVALUATION_ERROR",
        message: "Configuration evaluation failed.",
      },
    };
  }
}
