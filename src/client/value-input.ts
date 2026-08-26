import type { ConfigValueType } from "../domain/config";

const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const INTEGER_PATTERN = /^-?(?:0|[1-9]\d*)$/;

export function editorValue(value: unknown, type: ConfigValueType): string {
  if (type === "json") return JSON.stringify(value, null, 2);
  return String(value);
}

export function parseTypedValue(type: ConfigValueType, source: string): { value?: unknown; error?: string } {
  if (type === "string") return { value: source };
  if (type === "boolean") return source === "true" || source === "false" ? { value: source === "true" } : { error: "Choose true or false." };
  if (type === "integer") {
    if (!INTEGER_PATTERN.test(source)) return { error: "Enter a whole number without extra characters." };
    const value = Number(source);
    return Number.isSafeInteger(value) ? { value } : { error: "Enter a whole number within JavaScript’s safe integer range." };
  }
  if (type === "number") {
    if (!NUMBER_PATTERN.test(source)) return { error: "Enter a decimal number without extra characters." };
    const value = Number(source);
    return Number.isFinite(value) ? { value } : { error: "Enter a finite number." };
  }
  try { return { value: JSON.parse(source) as unknown }; }
  catch { return { error: "Enter valid JSON." }; }
}
