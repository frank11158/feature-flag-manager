import type { ConfigValue, ConfigValueType, JsonValue } from "./config.js";

export const MAX_JSON_BYTES = 64 * 1024;

export type ValueValidationErrorCode =
  | "TYPE_MISMATCH"
  | "NON_FINITE_NUMBER"
  | "FRACTIONAL_INTEGER"
  | "INVALID_JSON"
  | "JSON_TOO_LARGE";

export type ValueValidationResult =
  | { valid: true; value: ConfigValue }
  | { valid: false; code: ValueValidationErrorCode; message: string };

function invalid(
  code: ValueValidationErrorCode,
  message: string,
): ValueValidationResult {
  return { valid: false, code, message };
}

function isJsonValue(value: unknown, ancestors: Set<object>): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (typeof value === "number") {
    return Number.isFinite(value);
  }

  if (typeof value !== "object") {
    return false;
  }

  if (ancestors.has(value)) {
    return false;
  }

  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      return false;
    }
  }

  ancestors.add(value);
  let valid: boolean;
  if (Array.isArray(value)) {
    valid = true;
    for (let index = 0; index < value.length; index += 1) {
      // Sparse slots are silently serialized as null, so do not accept them as
      // though the caller explicitly supplied a valid JSON null.
      if (!Object.hasOwn(value, index) || !isJsonValue(value[index], ancestors)) {
        valid = false;
        break;
      }
    }
  } else {
    valid = Object.values(value).every((item) => isJsonValue(item, ancestors));
  }
  ancestors.delete(value);
  return valid;
}

function validateJson(value: unknown): ValueValidationResult {
  let isValidStructure = false;
  try {
    isValidStructure = isJsonValue(value, new Set<object>());
  } catch {
    // Accessor properties can throw while being inspected. They are not safe
    // stored JSON even if a custom serializer could theoretically handle them.
  }
  if (!isValidStructure) {
    return invalid(
      "INVALID_JSON",
      "Value must contain only valid JSON values and must not be cyclic.",
    );
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return invalid("INVALID_JSON", "Value could not be serialized as JSON.");
  }

  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > MAX_JSON_BYTES) {
    return invalid(
      "JSON_TOO_LARGE",
      `Serialized JSON must not exceed ${MAX_JSON_BYTES} bytes.`,
    );
  }

  return { valid: true, value: value as JsonValue };
}

/** Validate an already-decoded value without coercing it. */
export function validateConfigValue(
  type: ConfigValueType,
  value: unknown,
): ValueValidationResult {
  switch (type) {
    case "boolean":
      return typeof value === "boolean"
        ? { valid: true, value }
        : invalid("TYPE_MISMATCH", "Value must be a boolean.");
    case "string":
      return typeof value === "string"
        ? { valid: true, value }
        : invalid("TYPE_MISMATCH", "Value must be a string.");
    case "integer":
      if (typeof value !== "number") {
        return invalid("TYPE_MISMATCH", "Value must be a number.");
      }
      if (!Number.isFinite(value)) {
        return invalid("NON_FINITE_NUMBER", "Value must be finite.");
      }
      return Number.isInteger(value)
        ? { valid: true, value }
        : invalid("FRACTIONAL_INTEGER", "Value must be a whole number.");
    case "number":
      if (typeof value !== "number") {
        return invalid("TYPE_MISMATCH", "Value must be a number.");
      }
      return Number.isFinite(value)
        ? { valid: true, value }
        : invalid("NON_FINITE_NUMBER", "Value must be finite.");
    case "json":
      return validateJson(value);
  }
}

/** Parse text from a JSON editor, then apply the same structural and size checks. */
export function parseJsonValue(source: string): ValueValidationResult {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return invalid("INVALID_JSON", "Value must be valid JSON.");
  }
  return validateJson(value);
}
