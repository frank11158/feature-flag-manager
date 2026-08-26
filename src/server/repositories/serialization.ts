import type { ConfigValue, ConfigValueType } from "../../domain/config.js";
import { validateConfigValue } from "../../domain/value-validation.js";

export class StoredValueError extends Error {
  constructor(
    message: string,
    readonly code: "VALIDATION" | "CORRUPT_DATA" = "VALIDATION",
  ) {
    super(message);
    this.name = "StoredValueError";
  }
}

export function serializeValue(type: ConfigValueType, value: unknown): string {
  const result = validateConfigValue(type, value);
  if (!result.valid) throw new StoredValueError(result.message);
  return JSON.stringify(result.value);
}

export function deserializeValue(type: ConfigValueType, source: string): ConfigValue {
  let decoded: unknown;
  try {
    decoded = JSON.parse(source);
  } catch {
    throw new StoredValueError("Stored value is not valid JSON.", "CORRUPT_DATA");
  }
  const result = validateConfigValue(type, decoded);
  if (!result.valid) {
    throw new StoredValueError(`Stored value failed validation: ${result.message}`, "CORRUPT_DATA");
  }
  return result.value;
}

export function serializeTags(tags: readonly string[]): string {
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) {
    throw new StoredValueError("Tags must be an array of strings.");
  }
  return JSON.stringify([...new Set(tags.map((tag) => tag.trim()).filter(Boolean))]);
}

export function deserializeTags(source: string): string[] {
  try {
    const value: unknown = JSON.parse(source);
    if (Array.isArray(value) && value.every((tag) => typeof tag === "string")) return value;
  } catch {
    // Normalized below.
  }
  throw new StoredValueError("Stored tags are invalid.", "CORRUPT_DATA");
}
