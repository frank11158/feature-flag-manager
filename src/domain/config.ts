export const CONFIG_VALUE_TYPES = [
  "boolean",
  "string",
  "integer",
  "number",
  "json",
] as const;

export type ConfigValueType = (typeof CONFIG_VALUE_TYPES)[number];

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type ConfigValue = boolean | string | number | JsonValue;

export interface ConfigPath {
  environment: string;
  service: string;
  configGroup: string;
  configKey: string;
}

export interface ConfigDefinition {
  path: ConfigPath;
  valueType: ConfigValueType;
  enabled: boolean;
  value: unknown;
  offValue: unknown;
  revision: number;
}

export interface ConfigOverride {
  scopeKey: string;
  enabled: boolean;
  value: unknown;
  revision: number;
}

export function formatConfigPath(path: ConfigPath): string {
  return `${path.environment}/${path.service}/${path.configGroup}/${path.configKey}`;
}
