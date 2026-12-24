// A JSON Schema instance validator, as a subset that names what it skips.
//
// Extracted from `mcp-result.ts` on 2026-08-20, where it was written for the MCP
// `outputSchema` contract. It is not MCP-specific and three planned batches need
// it (provider wire formats, policy as code, and the OpenAPI and AsyncAPI work),
// so it lives in its own file rather than being imported out of a module about
// something else.
//
// **This file has no imports on purpose**, and that is the `fnv.ts` lesson
// applied before it costs anything. A shared helper reached through a module
// whose first line is `import { load } from "js-yaml"` is a dependency edge that
// exists only at runtime, and only on the dev server, where the graph is not
// bundled. That shipped once: every button on a page went dead while production
// stayed a clean 11 kB. Small dependency-free things belong in small
// dependency-free files. `mcp-result.ts` re-exports everything here, so the
// names still read where a reader of that module looks for them.
//
// The subset is deliberate. What it implements is listed at
// `SUPPORTED_KEYWORDS`, and anything it does not understand is reported through
// `uncheckedKeywords` rather than silently passed, because "no violations" from
// a validator that ignored half the schema is the wrong kind of reassurance.

export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The keywords this validator understands.
 *
 * Deliberately not a complete implementation. These are the ones that catch
 * real drift between a published schema and a returned result: a field that
 * disappeared, a number that became a string, an enum that gained a member.
 * The combinators are the notable omission, and a schema using them is reported
 * as partially checked rather than quietly passed.
 */
export const SUPPORTED_KEYWORDS = [
  "type", "required", "properties", "additionalProperties", "items",
  "enum", "const", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "pattern", "minItems", "maxItems", "uniqueItems",
];

const UNCHECKED_KEYWORDS = [
  "anyOf", "oneOf", "allOf", "not", "if", "then", "else",
  "$ref", "patternProperties", "dependentSchemas", "dependentRequired",
  "propertyNames", "contains", "unevaluatedProperties",
];

export interface Violation {
  /** JSON pointer style path into the instance, e.g. `items[0].id`. */
  path: string;
  message: string;
}

/** JSON Schema's name for a value's type, where an integer is also a number. */
export const typeOf = (v: unknown): string => {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (Number.isInteger(v)) return "integer";
  return typeof v;
};

/** Does an instance value satisfy a declared JSON Schema `type`? */
const typeMatches = (declared: string, actual: string): boolean => {
  if (declared === actual) return true;
  // Every integer is a number, and this is the asymmetry people trip on.
  if (declared === "number" && actual === "integer") return true;
  return false;
};

/** Structural equality, used for `const` and `enum` and by callers comparing payloads. */
export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
};

/**
 * Validate an instance against a schema, collecting every violation rather than
 * stopping at the first.
 *
 * Reporting one failure at a time turns a schema mismatch into an afternoon of
 * re-running, and the failures are usually related: a renamed field shows up as
 * one missing and one unexpected, and seeing both at once is what identifies it.
 */
export const validateAgainstSchema = (
  instance: unknown, schema: unknown, path = "",
): Violation[] => {
  if (!isObject(schema)) return [];
  const out: Violation[] = [];
  const at = path === "" ? "(root)" : path;

  if (typeof schema.const !== "undefined" && !deepEqual(instance, schema.const))
    out.push({ path: at, message: `must equal the const value ${JSON.stringify(schema.const)}` });

  if (Array.isArray(schema.enum) && !schema.enum.some((v) => deepEqual(v, instance)))
    out.push({
      path: at,
      message: `${JSON.stringify(instance)} is not one of ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`,
    });

  const actual = typeOf(instance);
  const declared = schema.type;
  if (typeof declared === "string" && !typeMatches(declared, actual)) {
    out.push({ path: at, message: `expected ${declared}, got ${actual}` });
    // A wrong type makes every nested check meaningless, so stop descending.
    return out;
  }
  if (Array.isArray(declared) && !declared.some((d) => typeof d === "string" && typeMatches(d, actual))) {
    out.push({ path: at, message: `expected one of ${declared.join(", ")}, got ${actual}` });
    return out;
  }

  if (typeof instance === "number") {
    if (typeof schema.minimum === "number" && instance < schema.minimum)
      out.push({ path: at, message: `${instance} is below the minimum of ${schema.minimum}` });
    if (typeof schema.maximum === "number" && instance > schema.maximum)
      out.push({ path: at, message: `${instance} is above the maximum of ${schema.maximum}` });
    if (typeof schema.exclusiveMinimum === "number" && instance <= schema.exclusiveMinimum)
      out.push({ path: at, message: `${instance} is not above ${schema.exclusiveMinimum}` });
    if (typeof schema.exclusiveMaximum === "number" && instance >= schema.exclusiveMaximum)
      out.push({ path: at, message: `${instance} is not below ${schema.exclusiveMaximum}` });
  }

  if (typeof instance === "string") {
    if (typeof schema.minLength === "number" && instance.length < schema.minLength)
      out.push({ path: at, message: `is ${instance.length} characters, minimum ${schema.minLength}` });
    if (typeof schema.maxLength === "number" && instance.length > schema.maxLength)
      out.push({ path: at, message: `is ${instance.length} characters, maximum ${schema.maxLength}` });
    if (typeof schema.pattern === "string") {
      let re: RegExp | null = null;
      try { re = new RegExp(schema.pattern); } catch { re = null; }
      if (re && !re.test(instance))
        out.push({ path: at, message: `does not match ${schema.pattern}` });
    }
  }

  if (Array.isArray(instance)) {
    if (typeof schema.minItems === "number" && instance.length < schema.minItems)
      out.push({ path: at, message: `has ${instance.length} items, minimum ${schema.minItems}` });
    if (typeof schema.maxItems === "number" && instance.length > schema.maxItems)
      out.push({ path: at, message: `has ${instance.length} items, maximum ${schema.maxItems}` });
    if (schema.uniqueItems === true) {
      const seen = instance.map((v) => JSON.stringify(v));
      if (new Set(seen).size !== seen.length)
        out.push({ path: at, message: "contains duplicate items but declares uniqueItems" });
    }
    if (isObject(schema.items))
      instance.forEach((item, i) => out.push(...validateAgainstSchema(item, schema.items, `${path}[${i}]`)));
  }

  if (isObject(instance)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const key of required)
      if (typeof key === "string" && !(key in instance))
        out.push({ path: path === "" ? key : `${path}.${key}`, message: "is required and is missing" });

    const props = isObject(schema.properties) ? schema.properties : {};
    for (const [key, value] of Object.entries(instance)) {
      const sub = props[key];
      const next = path === "" ? key : `${path}.${key}`;
      if (isObject(sub)) out.push(...validateAgainstSchema(value, sub, next));
      else if (schema.additionalProperties === false)
        out.push({ path: next, message: "is not declared and additionalProperties is false" });
    }
  }

  return out;
};

/** Keywords present anywhere in the schema that this validator does not check. */
export const uncheckedKeywords = (schema: unknown, found = new Set<string>()): Set<string> => {
  if (Array.isArray(schema)) {
    for (const item of schema) uncheckedKeywords(item, found);
    return found;
  }
  if (!isObject(schema)) return found;
  for (const [key, value] of Object.entries(schema)) {
    if (UNCHECKED_KEYWORDS.includes(key)) found.add(key);
    uncheckedKeywords(value, found);
  }
  return found;
};
