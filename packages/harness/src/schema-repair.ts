import type { ArgumentRepairOptions } from "./types.js";

export type RepairKind =
  | "number_from_string"
  | "integer_from_string"
  | "boolean_from_string"
  | "json_parse_container"
  | "key_case_map"
  | "enum_normalize"
  | "strip_unknown_property"
  | "union_branch_repair";

export interface SchemaRepairOutcome {
  repaired: unknown;
  changed: boolean;
  kinds: RepairKind[];
}

interface JsonSchemaNode {
  type?: string | string[];
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  enum?: unknown[];
  const?: unknown;
  additionalProperties?: boolean | JsonSchemaNode;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
}

const DEFAULT_MAX_DEPTH = 10;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FINITE_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const INTEGER_PATTERN = /^[+-]?\d+$/;

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeIdentifier(key: string): string {
  return key.replace(/[_-\s]+/g, "").toLowerCase();
}

function toSnakeCase(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase();
}

function toCamelCase(key: string): string {
  return key.replace(/[_-\s]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function declaredTypes(schema: JsonSchemaNode): Set<string> {
  if (!schema.type) return new Set();
  return new Set(Array.isArray(schema.type) ? schema.type : [schema.type]);
}

function valueMatchesSimpleType(value: unknown, schema: JsonSchemaNode): boolean {
  const types = declaredTypes(schema);
  if (schema.const !== undefined) return value === schema.const;
  if (Array.isArray(schema.enum)) return schema.enum.includes(value);
  if (types.size === 0) {
    if (schema.properties && isPlainRecord(value)) return true;
    if (schema.items && Array.isArray(value)) return true;
    return true;
  }
  if (value === null) return types.has("null");
  if (Array.isArray(value)) return types.has("array");
  if (typeof value === "object") return types.has("object");
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return false;
    return types.has("number") || (types.has("integer") && Number.isInteger(value));
  }
  if (typeof value === "boolean") return types.has("boolean");
  if (typeof value === "string") return types.has("string");
  return false;
}

function repairPrimitive(
  value: unknown,
  schema: JsonSchemaNode,
  kinds: RepairKind[],
): { value: unknown; changed: boolean } {
  if (Array.isArray(schema.enum) && typeof value === "string") {
    if (schema.enum.includes(value)) return { value, changed: false };
    const trimmed = value.trim();
    const exactTrimmed = schema.enum.filter((entry) => entry === trimmed);
    if (exactTrimmed.length === 1) {
      kinds.push("enum_normalize");
      return { value: exactTrimmed[0], changed: true };
    }
    const lower = trimmed.toLowerCase();
    const caseMatches = schema.enum.filter(
      (entry) => typeof entry === "string" && entry.trim().toLowerCase() === lower,
    );
    if (caseMatches.length === 1) {
      kinds.push("enum_normalize");
      return { value: caseMatches[0], changed: true };
    }
  }

  const types = declaredTypes(schema);
  if (typeof value === "string" && !types.has("string")) {
    const trimmed = value.trim();
    if (types.has("integer") && INTEGER_PATTERN.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isSafeInteger(parsed)) {
        kinds.push("integer_from_string");
        return { value: parsed, changed: true };
      }
    }
    if (types.has("number") && FINITE_NUMBER_PATTERN.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        kinds.push("number_from_string");
        return { value: parsed, changed: true };
      }
    }
    if (types.has("boolean")) {
      const lower = trimmed.toLowerCase();
      if (lower === "true") {
        kinds.push("boolean_from_string");
        return { value: true, changed: true };
      }
      if (lower === "false") {
        kinds.push("boolean_from_string");
        return { value: false, changed: true };
      }
    }
    if ((types.has("array") || schema.items) && trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          kinds.push("json_parse_container");
          return { value: parsed, changed: true };
        }
      } catch {
        // Keep original string if JSON parsing fails.
      }
    }
    if (
      (types.has("object") || schema.properties) &&
      trimmed.startsWith("{") &&
      trimmed.endsWith("}")
    ) {
      try {
        const parsed = JSON.parse(trimmed);
        if (isPlainRecord(parsed)) {
          kinds.push("json_parse_container");
          return { value: parsed, changed: true };
        }
      } catch {
        // Keep original string if JSON parsing fails.
      }
    }
  }

  return { value, changed: false };
}

function findUnambiguousKeyMatch(
  key: string,
  schemaKeys: readonly string[],
  existingKeys: ReadonlySet<string>,
): string | undefined {
  const candidates = new Set<string>();
  const snake = toSnakeCase(key);
  const camel = toCamelCase(key);
  const flat = normalizeIdentifier(key);

  for (const target of schemaKeys) {
    if (existingKeys.has(target)) continue;
    if (target === snake || target === camel || normalizeIdentifier(target) === flat) {
      candidates.add(target);
    }
  }
  if (candidates.size !== 1) return undefined;
  return [...candidates][0];
}

function repairNode(
  value: unknown,
  schema: JsonSchemaNode | undefined,
  options: Required<Pick<ArgumentRepairOptions, "stripUnknownProperties" | "maxDepth">>,
  depth: number,
  kinds: RepairKind[],
): { value: unknown; changed: boolean } {
  if (!schema || depth > options.maxDepth) {
    return { value, changed: false };
  }

  // Handle union schemas only when exactly one branch yields a valid match after repair.
  const unionBranches = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(unionBranches) && unionBranches.length > 0) {
    if (unionBranches.some((branch) => valueMatchesSimpleType(value, branch))) {
      // Fall through only if an object/array still needs inner structural repair.
      if (!isPlainRecord(value) && !Array.isArray(value)) {
        return { value, changed: false };
      }
    }
    const candidates: Array<{ value: unknown; kinds: RepairKind[] }> = [];
    for (const branch of unionBranches) {
      const branchKinds: RepairKind[] = [];
      const repaired = repairNode(value, branch, options, depth + 1, branchKinds);
      if (repaired.changed && valueMatchesSimpleType(repaired.value, branch)) {
        candidates.push({ value: repaired.value, kinds: branchKinds });
      }
    }
    if (candidates.length === 1) {
      const chosen = candidates[0]!;
      kinds.push("union_branch_repair", ...chosen.kinds);
      return { value: chosen.value, changed: true };
    }
  }

  const prim = repairPrimitive(value, schema, kinds);
  let current = prim.value;
  let changed = prim.changed;

  if (Array.isArray(current) && schema.items) {
    let anyItemChanged = false;
    const nextItems = current.map((item) => {
      const res = repairNode(item, schema.items, options, depth + 1, kinds);
      if (res.changed) anyItemChanged = true;
      return res.value;
    });
    if (anyItemChanged) {
      current = nextItems;
      changed = true;
    }
    return { value: current, changed };
  }

  if (isPlainRecord(current) && schema.properties) {
    const schemaKeys = Object.keys(schema.properties).filter((k) => !FORBIDDEN_KEYS.has(k));
    const schemaKeySet = new Set(schemaKeys);
    const existingKeys = new Set(Object.keys(current).filter((k) => !FORBIDDEN_KEYS.has(k)));
    const nextObj: Record<string, unknown> = {};
    let objChanged = false;

    for (const [rawKey, rawVal] of Object.entries(current)) {
      if (FORBIDDEN_KEYS.has(rawKey)) {
        objChanged = true;
        continue;
      }
      let targetKey = rawKey;
      if (!schemaKeySet.has(rawKey)) {
        const mapped = findUnambiguousKeyMatch(rawKey, schemaKeys, existingKeys);
        if (mapped && !FORBIDDEN_KEYS.has(mapped)) {
          targetKey = mapped;
          existingKeys.add(mapped);
          kinds.push("key_case_map");
          objChanged = true;
        } else if (options.stripUnknownProperties && schema.additionalProperties === false) {
          kinds.push("strip_unknown_property");
          objChanged = true;
          continue;
        }
      }

      const propSchema = schema.properties[targetKey];
      const repairedChild = repairNode(rawVal, propSchema, options, depth + 1, kinds);
      if (repairedChild.changed) objChanged = true;
      defineSafeProperty(nextObj, targetKey, repairedChild.value);
    }

    if (objChanged) {
      current = nextObj;
      changed = true;
    }
  }

  return { value: current, changed };
}

/**
 * Deterministic, lossless JSON-Schema argument repair pass.
 *
 * Designed to run lazily ONLY after `prepareArguments` and ONLY when strict schema
 * validation fails. Returns a new repaired copy without mutating the input object.
 */
export function repairArgumentsAgainstSchema(
  schema: unknown,
  preparedArgs: unknown,
  options: ArgumentRepairOptions = {},
): SchemaRepairOutcome {
  if (!isPlainRecord(schema)) {
    return { repaired: preparedArgs, changed: false, kinds: [] };
  }
  const kinds: RepairKind[] = [];
  const res = repairNode(
    preparedArgs,
    schema as JsonSchemaNode,
    {
      stripUnknownProperties: options.stripUnknownProperties === true,
      maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    },
    0,
    kinds,
  );
  return {
    repaired: res.value,
    changed: res.changed,
    kinds,
  };
}
