import { describe, expect, it } from "vitest";

import type { ConfigDefinition, ConfigOverride } from "../domain/config.js";
import { evaluateConfig } from "../domain/evaluation.js";

function definition(
  overrides: Partial<ConfigDefinition> = {},
): ConfigDefinition {
  return {
    path: {
      environment: "production",
      service: "checkout-service",
      configGroup: "release-flags",
      configKey: "checkout-layout",
    },
    valueType: "string",
    enabled: true,
    value: "environment",
    offValue: "off",
    revision: 3,
    ...overrides,
  };
}

function override(
  scopeKey: string,
  value: unknown,
  overrides: Partial<ConfigOverride> = {},
): ConfigOverride {
  return { scopeKey, enabled: true, value, revision: 4, ...overrides };
}

describe("evaluateConfig precedence and details", () => {
  it("selects a cluster override before a region override", () => {
    const result = evaluateConfig({
      definition: definition(),
      regionOverride: override("south-central", "region", { revision: 5 }),
      clusterOverride: override("south-central-a", "cluster", { revision: 7 }),
    });

    expect(result).toEqual({
      configKey: "checkout-layout",
      path: "production/checkout-service/release-flags/checkout-layout",
      enabled: true,
      value: "cluster",
      type: "string",
      reason: "CLUSTER_OVERRIDE",
      matchedScope: {
        environment: "production",
        service: "checkout-service",
        configGroup: "release-flags",
        cluster: "south-central-a",
      },
      revision: 7,
    });
  });

  it("selects a region override before the environment definition", () => {
    const result = evaluateConfig({
      definition: definition(),
      regionOverride: override("south-central", "region", { revision: 5 }),
    });

    expect(result).toMatchObject({
      value: "region",
      reason: "REGION_OVERRIDE",
      matchedScope: { region: "south-central" },
      revision: 5,
    });
  });

  it("falls through absent and null overrides to the environment definition", () => {
    const expected = {
      enabled: true,
      value: "environment",
      reason: "ENVIRONMENT_CONFIG",
      matchedScope: {
        environment: "production",
        service: "checkout-service",
        configGroup: "release-flags",
      },
      revision: 3,
    };

    expect(evaluateConfig({ definition: definition() })).toMatchObject(expected);
    expect(
      evaluateConfig({
        definition: definition(),
        clusterOverride: null,
        regionOverride: null,
      }),
    ).toMatchObject(expected);
  });

  it("returns a not-found result without throwing", () => {
    expect(evaluateConfig({ definition: null })).toEqual({
      configKey: null,
      path: null,
      enabled: false,
      value: null,
      type: null,
      reason: "CONFIG_NOT_FOUND",
      matchedScope: null,
      revision: null,
    });
  });
});

describe("evaluateConfig enablement", () => {
  it("allows an enabled override to supersede a disabled environment definition", () => {
    expect(
      evaluateConfig({
        definition: definition({ enabled: false }),
        regionOverride: override("south-central", "region-enabled"),
      }),
    ).toMatchObject({
      enabled: true,
      value: "region-enabled",
      reason: "REGION_OVERRIDE",
    });
  });

  it("returns the off value for a disabled environment definition", () => {
    expect(
      evaluateConfig({ definition: definition({ enabled: false }) }),
    ).toMatchObject({
      enabled: false,
      value: "off",
      reason: "DISABLED",
      revision: 3,
    });
  });

  it("stops on a disabled cluster override and retains its scope and revision", () => {
    const result = evaluateConfig({
      definition: definition(),
      regionOverride: override("south-central", "region"),
      clusterOverride: override("south-central-a", "ignored", {
        enabled: false,
        revision: 9,
      }),
    });

    expect(result).toMatchObject({
      enabled: false,
      value: "off",
      reason: "DISABLED",
      matchedScope: { cluster: "south-central-a" },
      revision: 9,
    });
  });

  it("does not validate an unused value on a disabled selected record", () => {
    expect(
      evaluateConfig({
        definition: definition(),
        clusterOverride: override("south-central-a", 123, { enabled: false }),
      }),
    ).toMatchObject({ reason: "DISABLED", value: "off" });
  });
});

describe("evaluateConfig preserves falsy values", () => {
  it.each([
    ["boolean", false, true],
    ["integer", 0, -1],
    ["number", 0, -1],
    ["string", "", "off"],
  ] as const)("preserves an explicit %s override", (valueType, value, offValue) => {
    const result = evaluateConfig({
      definition: definition({ valueType, value: offValue, offValue }),
      clusterOverride: override("south-central-a", value),
    });

    expect(result).toMatchObject({
      enabled: true,
      value,
      reason: "CLUSTER_OVERRIDE",
    });
  });
});

describe("evaluateConfig stored-value safety", () => {
  it("returns a safe evaluation error when an override cannot be read", () => {
    const unreadableOverride = Object.defineProperty(
      { scopeKey: "acme", enabled: true, revision: 4 },
      "value",
      {
        enumerable: true,
        get() {
          throw new Error("corrupt record");
        },
      },
    ) as ConfigOverride;

    expect(
      evaluateConfig({
        definition: definition(),
        clusterOverride: unreadableOverride,
      }),
    ).toMatchObject({
      enabled: false,
      value: null,
      reason: "EVALUATION_ERROR",
      error: { code: "EVALUATION_ERROR" },
    });
  });

  it("returns a validated off value and TYPE_MISMATCH for an invalid selected value", () => {
    const result = evaluateConfig({
      definition: definition({ valueType: "integer", value: 10, offValue: 0 }),
      clusterOverride: override("south-central-a", 2.5, { revision: 8 }),
    });

    expect(result).toMatchObject({
      enabled: false,
      value: 0,
      type: "integer",
      reason: "TYPE_MISMATCH",
      matchedScope: { cluster: "south-central-a" },
      revision: 8,
      error: { code: "FRACTIONAL_INTEGER" },
    });
  });

  it("returns null when neither the selected value nor off value is safe", () => {
    const result = evaluateConfig({
      definition: definition({
        valueType: "boolean",
        value: "true",
        offValue: "false",
      }),
    });

    expect(result).toMatchObject({
      enabled: false,
      value: null,
      reason: "TYPE_MISMATCH",
      error: { code: "TYPE_MISMATCH" },
    });
  });

  it("safely reports an invalid off value when disabled", () => {
    const result = evaluateConfig({
      definition: definition({ enabled: false, offValue: 0 }),
    });

    expect(result).toMatchObject({
      enabled: false,
      value: null,
      reason: "TYPE_MISMATCH",
      error: { code: "TYPE_MISMATCH" },
    });
  });
});
