import { z } from "zod";
import { validateConfigValue } from "../../domain/value-validation.js";
import type { ConfigValueType } from "../../domain/config.js";

export const idSchema = z.string().trim().min(1).max(128);
export const machineKeySchema = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers, and single hyphens.");
export const valueTypeSchema = z.enum(["boolean", "string", "integer", "number", "json"]);
export const versionSchema = z.number().int().positive();
const nameSchema = z.string().trim().min(1).max(100);
const descriptionSchema = z.string().trim().max(1000);
const tagsSchema = z.array(z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)).max(20)
  .refine((tags) => new Set(tags).size === tags.length, "Tags must be unique.");

function typedValue(type: ConfigValueType) {
  return z.unknown().superRefine((value, context) => {
    const result = validateConfigValue(type, value);
    if (!result.valid) context.addIssue({ code: z.ZodIssueCode.custom, message: result.message });
  });
}

const createBase = {
  key: machineKeySchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
  enabled: z.boolean(),
  ownerTeam: machineKeySchema,
  tags: tagsSchema.optional(),
};

export const createConfigSchema = z.discriminatedUnion("valueType", [
  z.object({ ...createBase, valueType: z.literal("boolean"), value: typedValue("boolean"), offValue: typedValue("boolean") }).strict(),
  z.object({ ...createBase, valueType: z.literal("string"), value: typedValue("string"), offValue: typedValue("string") }).strict(),
  z.object({ ...createBase, valueType: z.literal("integer"), value: typedValue("integer"), offValue: typedValue("integer") }).strict(),
  z.object({ ...createBase, valueType: z.literal("number"), value: typedValue("number"), offValue: typedValue("number") }).strict(),
  z.object({ ...createBase, valueType: z.literal("json"), value: typedValue("json"), offValue: typedValue("json") }).strict(),
]);

export const createConfigGroupSchema = z.object({
  key: machineKeySchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
}).strict();

export const updateConfigSchema = z.object({
  expectedVersion: versionSchema,
  name: nameSchema.optional(), description: descriptionSchema.optional(), enabled: z.boolean().optional(),
  value: z.unknown().optional(), offValue: z.unknown().optional(), ownerTeam: machineKeySchema.optional(),
  tags: tagsSchema.optional(), status: z.enum(["active", "archived"]).optional(),
}).strict().refine((body) => Object.keys(body).some((key) => key !== "expectedVersion"), { message: "At least one change is required." });

export const putOverrideSchema = z.object({
  scopeType: z.enum(["region", "cluster"]), scopeKey: machineKeySchema, enabled: z.boolean(), value: z.unknown(),
  expectedConfigVersion: versionSchema, expectedOverrideVersion: versionSchema.nullable(),
}).strict();

export const evaluateSchema = z.object({ configId: idSchema, region: machineKeySchema.optional(), cluster: machineKeySchema.optional() }).strict();
export const revertConfigSchema = z.object({ targetRevision: versionSchema, expectedVersion: versionSchema }).strict();
export const listConfigsQuerySchema = z.object({ q: z.string().trim().max(100).optional(), type: valueTypeSchema.optional(), enabled: z.enum(["true", "false"]).optional(), status: z.enum(["active", "archived"]).default("active") }).strict();
export const revisionQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), beforeRevision: z.coerce.number().int().positive().optional() }).strict();
export const deleteOverrideQuerySchema = z.object({ expectedConfigVersion: z.coerce.number().int().positive(), expectedOverrideVersion: z.coerce.number().int().positive() }).strict();
