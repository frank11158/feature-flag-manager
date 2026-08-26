import { describe, expect, it } from "vitest";

import { MAX_JSON_BYTES, parseJsonValue, validateConfigValue } from "../domain/value-validation.js";

describe("validateConfigValue", () => {
  it.each([
    ["boolean", true],
    ["boolean", false],
    ["string", ""],
    ["integer", 0],
    ["integer", -42],
    ["number", 0],
    ["number", 0.25],
  ] as const)("accepts a valid %s value", (type, value) => {
    expect(validateConfigValue(type, value)).toEqual({ valid: true, value });
  });

  it.each([
    ["boolean", "false"],
    ["string", 123],
    ["integer", "1"],
    ["number", "0.25"],
  ] as const)("does not coerce %s values", (type, value) => {
    expect(validateConfigValue(type, value)).toMatchObject({
      valid: false,
      code: "TYPE_MISMATCH",
    });
  });

  it.each([1.1, -2.5, Number.MIN_VALUE])(
    "rejects fractional integer %s",
    (value) => {
      expect(validateConfigValue("integer", value)).toMatchObject({
        valid: false,
        code: "FRACTIONAL_INTEGER",
      });
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects non-finite integer and number %s",
    (value) => {
      expect(validateConfigValue("integer", value)).toMatchObject({
        valid: false,
        code: "NON_FINITE_NUMBER",
      });
      expect(validateConfigValue("number", value)).toMatchObject({
        valid: false,
        code: "NON_FINITE_NUMBER",
      });
    },
  );

  it.each([
    null,
    true,
    "text",
    12.5,
    [],
    [false, 0, "", null, { nested: [1, 2] }],
    {},
    { theme: "dark", nested: { enabled: false } },
  ])("accepts JSON-compatible value %#", (value) => {
    expect(validateConfigValue("json", value)).toEqual({ valid: true, value });
  });

  it.each([undefined, 1n, () => undefined, Symbol("x"), new Date()])(
    "rejects non-JSON value %#",
    (value) => {
      expect(validateConfigValue("json", value)).toMatchObject({
        valid: false,
        code: "INVALID_JSON",
      });
    },
  );

  it("rejects non-finite nested numbers and cycles", () => {
    expect(validateConfigValue("json", { nested: Number.NaN })).toMatchObject({
      valid: false,
      code: "INVALID_JSON",
    });

    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(validateConfigValue("json", cyclic)).toMatchObject({
      valid: false,
      code: "INVALID_JSON",
    });
  });

  it("rejects sparse arrays and objects that throw while being inspected", () => {
    const sparse = Array.from({ length: 2 }) as unknown[];
    sparse[1] = "present";
    expect(validateConfigValue("json", sparse)).toMatchObject({
      valid: false,
      code: "INVALID_JSON",
    });

    const throwing = Object.defineProperty({}, "value", {
      enumerable: true,
      get() {
        throw new Error("unsafe accessor");
      },
    });
    expect(() => validateConfigValue("json", throwing)).not.toThrow();
    expect(validateConfigValue("json", throwing)).toMatchObject({
      valid: false,
      code: "INVALID_JSON",
    });
  });

  it("enforces the serialized 64 KiB limit in UTF-8 bytes", () => {
    const atLimit = "x".repeat(MAX_JSON_BYTES - 2);
    const overLimit = `${atLimit}x`;

    expect(validateConfigValue("json", atLimit)).toEqual({
      valid: true,
      value: atLimit,
    });
    expect(validateConfigValue("json", overLimit)).toMatchObject({
      valid: false,
      code: "JSON_TOO_LARGE",
    });
    expect(
      validateConfigValue("json", "😀".repeat(MAX_JSON_BYTES / 4)),
    ).toMatchObject({ valid: false, code: "JSON_TOO_LARGE" });
  });
});

describe("parseJsonValue", () => {
  it("parses valid JSON structures", () => {
    expect(parseJsonValue('{"enabled":false,"count":0,"label":""}')).toEqual({
      valid: true,
      value: { enabled: false, count: 0, label: "" },
    });
  });

  it.each(["", "{", "{'singleQuotes':true}", "undefined", "NaN"])(
    "rejects malformed JSON %j",
    (source) => {
      expect(parseJsonValue(source)).toMatchObject({
        valid: false,
        code: "INVALID_JSON",
      });
    },
  );
});
