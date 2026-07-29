// The three Avro tools that produce something rather than judge something: a
// schema inferred from sample data, a schema converted from JSON Schema, and
// sample data generated from a schema.
//
// ## All three check themselves
//
// Every one of them runs its own output back through `parseAvroSchema` and
// `lintAvroSchema`, or through the codec, and reports the result. That is the
// house rule for generators and it earned its place here immediately: the
// inferrer's first version produced `"items": []` for an empty array, which is
// not a schema, and the self check said so on the page rather than in review.
//
// ## The thing all three exist to say
//
// **JSON does not carry the information an Avro schema needs.** It cannot tell
// an int from a long, a fixed-point amount from a float, an absent key from a
// null one, or an empty array's element type from nothing at all. A converter
// that quietly picks one is producing a schema that is wrong in a way nobody
// will notice until the values are out of range. So every guess here is
// reported as a finding naming the path, and the ones that cannot be guessed at
// all are refused rather than filled in.

import type { AnalysisResult, Finding } from "./findings";
import { parseJson } from "./json-lint";
import {
  deref,
  isValidName,
  lintAvroSchema,
  parseAvroSchema,
  type AvroParse,
  type AvroSchema,
  type SchemaRegistry,
} from "./avro-schema";
import { encodeDatum, toAvroJson, toPlainJson, type AvroValue } from "./avro-binary";

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** A guess the caller has to be told about, with the path it was made at. */
export interface Guess {
  id: string;
  severity: Finding["severity"];
  path: string;
  title: string;
  detail: string;
  fix: string;
}

const toFinding = (guess: Guess): Finding => ({
  id: guess.id,
  severity: guess.severity,
  lens: "validity",
  title: guess.title,
  resource: guess.path || "(the document)",
  detail: guess.detail,
  fix: guess.fix,
});

/**
 * A JSON key turned into an Avro name.
 *
 * Avro names are `[A-Za-z_][A-Za-z0-9_]*` and nothing else, so `user-id`,
 * `2fa`, `order.total` and anything with a space simply cannot be a field name.
 * There is no escape hatch: a field alias has to be a valid name too, so the
 * data has to be renamed on the way in. Every rename is reported, because a
 * schema whose field names quietly differ from the JSON is worse than a
 * refusal.
 */
export const toAvroName = (key: string): string => {
  const cleaned = key.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `_${cleaned}`;
};

const capitalise = (value: string): string =>
  value.length === 0 ? "Record" : value[0].toUpperCase() + value.slice(1);

/** Emit a JSON value with two-space indentation and stable key order. */
const emitJson = (value: unknown, indent = ""): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const inner = indent + "  ";
    return `[\n${value.map((item) => `${inner}${emitJson(item, inner)}`).join(",\n")}\n${indent}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const inner = indent + "  ";
    return `{\n${entries
      .map(([key, item]) => `${inner}${JSON.stringify(key)}: ${emitJson(item, inner)}`)
      .join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
};

/** Parse the emitted schema back and report what our own validator says. */
const selfCheck = (schemaJson: unknown): { findings: Finding[]; ok: boolean } => {
  const parse = parseAvroSchema(emitJson(schemaJson));
  if (!parse.ok) {
    return {
      ok: false,
      findings: [
        {
          id: "AVRO_GENERATED_INVALID",
          severity: "critical",
          lens: "validity",
          title: "The generated schema does not parse, which is a bug on our side",
          resource: parse.error.path || "(the schema)",
          detail: parse.error.message,
          fix: "Please tell us what you pasted. The generated output is checked by our own Avro parser on every run, which is why this is visible rather than silent.",
        },
      ],
    };
  }
  // Only the findings that say something about the generated schema itself.
  // A missing-defaults note on inferred output is noise: nothing inferred from
  // data has defaults, and saying so once per run adds nothing.
  const findings = lintAvroSchema(parse).filter((finding) => finding.id !== "AVRO_NO_DEFAULT");
  return { ok: true, findings };
};

// ---------------------------------------------------------------------------
// 1. JSON to Avro schema
// ---------------------------------------------------------------------------

type JsonShape = "null" | "boolean" | "int" | "long" | "double" | "string" | "array" | "object";

interface Observation {
  shapes: Set<JsonShape>;
  /** Absent from at least one sample, which is how an optional field is seen. */
  missing: boolean;
  /** Child observations, for an object. */
  fields: Map<string, Observation>;
  /** Observations of every element, for an array. */
  items: Observation | null;
  /** Whether an array was ever seen with nothing in it. */
  emptyArray: boolean;
  samples: number;
}

const newObservation = (): Observation => ({
  shapes: new Set(),
  missing: false,
  fields: new Map(),
  items: null,
  emptyArray: false,
  samples: 0,
});

const shapeOf = (value: unknown): JsonShape => {
  if (value === null) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return "double";
    return value >= -2147483648 && value <= 2147483647 ? "int" : "long";
  }
  if (typeof value === "string") return "string";
  return Array.isArray(value) ? "array" : "object";
};

const observe = (value: unknown, into: Observation): void => {
  into.samples += 1;
  into.shapes.add(shapeOf(value));

  if (Array.isArray(value)) {
    if (value.length === 0) into.emptyArray = true;
    if (into.items === null) into.items = newObservation();
    for (const item of value) observe(item, into.items);
    return;
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = new Set(Object.keys(record));
    // A key seen before and absent now is an optional field. Both directions
    // matter, so existing observations are marked as well as new ones.
    for (const [key, child] of into.fields) {
      if (!keys.has(key)) child.missing = true;
    }
    for (const [key, item] of Object.entries(record)) {
      let child = into.fields.get(key);
      if (child === undefined) {
        child = newObservation();
        // A key appearing for the first time after other samples were seen was
        // absent from those, which is the same as being optional.
        if (into.samples > 1) child.missing = true;
        into.fields.set(key, child);
      }
      observe(item, child);
    }
  }
};

export interface InferOptions {
  recordName: string;
  namespace: string;
  /** Make every field optional, whatever the samples showed. */
  allOptional: boolean;
  /** Prefer long and double over int, so a wider value cannot arrive later. */
  widen: boolean;
}

export interface InferResult {
  schema: unknown;
  guesses: Guess[];
}

/** The Avro type for one observation, and the guesses made getting there. */
const typeFor = (
  observation: Observation,
  name: string,
  path: string,
  options: InferOptions,
  guesses: Guess[],
  usedNames: Set<string>,
): unknown => {
  const shapes = new Set(observation.shapes);
  const nullable = shapes.delete("null") || observation.missing || options.allOptional;

  const branches: unknown[] = [];

  if (shapes.has("object")) {
    branches.push(recordFor(observation, name, path, options, guesses, usedNames));
    shapes.delete("object");
  }
  if (shapes.has("array")) {
    shapes.delete("array");
    if (observation.items === null || observation.items.shapes.size === 0) {
      guesses.push({
        id: "AVRO_EMPTY_ARRAY",
        severity: "high",
        path,
        title: `Every sample of ${path} was an empty array, so the element type is unknown`,
        detail:
          "An empty array carries no information about what goes in it, and Avro needs an item type. String was emitted as a placeholder rather than left out, because a schema with no item type is not a schema.",
        fix: "Add a sample containing at least one element, or set the item type by hand. This is the one thing here that cannot be guessed from more data of the same kind.",
      });
      branches.push({ type: "array", items: "string" });
    } else {
      branches.push({
        type: "array",
        items: typeFor(observation.items, `${capitalise(name)}Item`, `${path}[]`, options, guesses, usedNames),
      });
    }
  }

  // Numeric widening, and the reason it is reported. JSON has one number type,
  // so every sample of 1 could be an int, a long, a price or a version.
  const numeric = ["int", "long", "double"].filter((shape) => shapes.has(shape as JsonShape));
  if (numeric.length > 0) {
    for (const shape of numeric) shapes.delete(shape as JsonShape);
    const widest = numeric.includes("double") ? "double" : numeric.includes("long") ? "long" : "int";
    const chosen = options.widen ? (widest === "int" ? "long" : widest) : widest;
    branches.push(chosen);
    if (numeric.length > 1) {
      guesses.push({
        id: "AVRO_MIXED_NUMBERS",
        severity: "medium",
        path,
        title: `${path} held ${numeric.join(" and ")} across the samples, and was widened to ${chosen}`,
        detail:
          "JSON has one number type, so a value that is sometimes 3 and sometimes 3.5 looks like two Avro types. Widening keeps every sample representable and changes what the field means: a double cannot hold a currency amount exactly.",
        fix: "For money use bytes with a decimal logical type and a fixed scale, never a double.",
      });
    } else if (chosen === "int" && !options.widen) {
      guesses.push({
        id: "AVRO_INT_FROM_JSON",
        severity: "low",
        path,
        title: `${path} became an int because every sample fitted in 32 bits`,
        detail:
          "Nothing in JSON says whether the next value will. An id, a timestamp in milliseconds or a byte count will eventually be larger, and an int that overflows fails at serialization rather than truncating.",
        fix: "Turn on widening, or change this one field to long. Widening a field from int to long later is backward compatible, so it is a cheap change to make early and a real one to make late.",
      });
    }
  }

  for (const shape of shapes) {
    branches.push(shape === "double" ? "double" : shape);
  }

  if (branches.length === 0) {
    // Every sample was null, or there were none at all.
    guesses.push({
      id: "AVRO_ALWAYS_NULL",
      severity: "high",
      path,
      title: `Every sample of ${path} was null, so nothing is known about its type`,
      detail:
        "A field that is always null in the samples could be anything. It was emitted as a nullable string, which will be wrong the first time a real value arrives.",
      fix: "Find a sample with a value in this field, or set the type by hand.",
    });
    return ["null", "string"];
  }

  // Reported whenever there is more than one real branch, including alongside
  // null. An earlier version only reported it for a non-nullable union, so the
  // commonest instance of the problem, a field that is sometimes a string,
  // sometimes an object and sometimes absent, was the one case that said
  // nothing.
  if (branches.length > 1) {
    guesses.push({
      id: "AVRO_MIXED_TYPES",
      severity: "medium",
      path,
      title: `${path} held more than one kind of value, so it became a union`,
      detail:
        "A union is the faithful reading and it is rarely what was intended: it usually means one producer writes a string where another writes an object, or that an error shape shares a field with a success shape.",
      fix: "Decide which type this field has and fix the producer, or keep the union and know that every consumer has to switch on the branch.",
    });
  }

  if (branches.length === 1 && !nullable) return branches[0];
  if (nullable) return ["null", ...branches];
  return branches;
};

const recordFor = (
  observation: Observation,
  name: string,
  path: string,
  options: InferOptions,
  guesses: Guess[],
  usedNames: Set<string>,
): unknown => {
  let typeName = toAvroName(capitalise(name));
  // Two different nested objects called `item` would otherwise redefine one
  // name, which Avro refuses outright.
  let suffix = 2;
  while (usedNames.has(typeName)) {
    typeName = `${toAvroName(capitalise(name))}${suffix++}`;
  }
  usedNames.add(typeName);

  const fields: unknown[] = [];
  const taken = new Set<string>();

  for (const [key, child] of observation.fields) {
    let fieldName = toAvroName(key);
    if (fieldName !== key) {
      guesses.push({
        id: "AVRO_RENAMED_FIELD",
        severity: "critical",
        path: path === "" ? key : `${path}.${key}`,
        title: `"${key}" is not a legal Avro field name and was renamed to "${fieldName}"`,
        detail:
          "Avro names allow letters, digits and underscores, and must not start with a digit. There is no escaping and no alias that helps, because an alias has to be a legal name too. The schema below therefore does not describe the JSON you pasted: the key has to change on the way in.",
        fix: `Rename the key to ${fieldName} in the producer, or map it explicitly in whatever writes these records. A Connect ReplaceField transformation does it in a pipeline.`,
      });
    }
    while (taken.has(fieldName)) fieldName = `${fieldName}_`;
    taken.add(fieldName);

    fields.push({
      name: fieldName,
      type: typeFor(child, key, path === "" ? key : `${path}.${key}`, options, guesses, usedNames),
      ...(child.missing || options.allOptional ? { default: null } : {}),
    });
  }

  if (fields.length === 0) {
    guesses.push({
      id: "AVRO_EMPTY_RECORD",
      severity: "medium",
      path,
      title: `${path || "The top-level object"} had no keys in any sample`,
      detail: "A record with no fields is legal Avro and encodes to nothing at all, so it is almost certainly not what was wanted.",
      fix: "Check the samples. An object that is always empty is usually a placeholder for something not yet implemented.",
    });
  }

  return { type: "record", name: typeName, fields };
};

/** Infer a schema from one or more parsed JSON samples. */
export const inferSchema = (samples: unknown[], options: InferOptions): InferResult => {
  const root = newObservation();
  for (const sample of samples) observe(sample, root);

  const guesses: Guess[] = [];
  const usedNames = new Set<string>();
  const name = toAvroName(capitalise(options.recordName || "Record"));

  // The root name is not reserved before the call: `recordFor` reserves it
  // itself, and reserving it twice made the root come back as `Record2`.
  const built = root.shapes.has("object")
    ? recordFor(root, name, "", options, guesses, usedNames)
    : typeFor(root, name, "", options, guesses, usedNames);

  const schema =
    options.namespace.trim() !== "" && typeof built === "object" && built !== null && !Array.isArray(built)
      ? { ...(built as Record<string, unknown>), namespace: options.namespace.trim() }
      : built;

  // Reorder so the emitted document reads the way a schema is written.
  if (schema !== null && typeof schema === "object" && !Array.isArray(schema) && "type" in schema) {
    const source = schema as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of ["type", "name", "namespace", "fields", "symbols", "items", "values", "size"]) {
      if (key in source) ordered[key] = source[key];
    }
    return { schema: ordered, guesses };
  }

  return { schema, guesses };
};

export interface JsonToAvroInput extends InferOptions {
  samples: string;
}

/**
 * Read one or more samples out of a pasted document.
 *
 * Three shapes arrive: a single object, an array of objects, and one JSON
 * document per line, which is what a `kcat -C` dump looks like. All three are
 * accepted, because asking somebody to reformat their sample before pasting it
 * is the friction this site exists to remove.
 */
export const readSamples = (src: string): { samples: unknown[] } | { error: string; line?: number; column?: number; excerpt?: string } => {
  const trimmed = src.trim();
  if (trimmed === "") return { error: "empty" };

  const whole = parseJson(trimmed);
  if (whole.verdict.ok) {
    return { samples: Array.isArray(whole.value) ? whole.value : [whole.value] };
  }

  // Not one document. Try one per line before reporting the first parse error,
  // since a newline-delimited dump fails on line 2 in a way that says nothing.
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length > 1) {
    const samples: unknown[] = [];
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseJson(lines[i]);
      if (!parsed.verdict.ok) {
        return {
          error: `Read as one JSON document per line, and line ${i + 1} is not valid JSON: ${parsed.verdict.detail}`,
          line: i + 1,
          column: parsed.verdict.column,
        };
      }
      samples.push(parsed.value);
    }
    return { samples };
  }

  return {
    error: whole.verdict.detail,
    line: whole.verdict.line,
    column: whole.verdict.column,
    excerpt: whole.verdict.excerpt,
  };
};

export const analyzeJsonToAvro = (input: JsonToAvroInput): AnalysisResult => {
  const read = readSamples(input.samples);
  if ("error" in read) {
    return {
      verdict: {
        ok: false,
        title: read.error === "empty" ? "Nothing to read" : "That is not valid JSON",
        detail:
          read.error === "empty"
            ? "Paste a sample record, an array of them, or one JSON document per line. More samples give a better schema, because an optional field is only visible when it is missing from one of them."
            : read.error,
        line: read.line,
        column: read.column,
        excerpt: read.excerpt,
      },
      findings: [],
    };
  }

  const { schema, guesses } = inferSchema(read.samples, input);
  const check = selfCheck(schema);
  const findings = [...guesses.map(toFinding), ...check.findings];

  if (read.samples.length === 1) {
    findings.push({
      id: "AVRO_ONE_SAMPLE",
      severity: "medium",
      lens: "reliability",
      title: "One sample cannot show which fields are optional",
      resource: "(the document)",
      detail:
        "A field is optional when it is absent from some records and present in others, and a single sample shows every field as present and required. That is the difference between a schema that survives the second week and one that does not.",
      fix: "Paste several records, one per line. A dump of a few hundred from the topic is better than a hand-written example, because it contains the cases nobody thought of.",
    });
  }

  const serious = findings.filter((f) => f.severity === "critical" || f.severity === "high");

  return {
    verdict: {
      ok: serious.length === 0,
      title:
        serious.length === 0
          ? `A schema from ${read.samples.length} sample${read.samples.length === 1 ? "" : "s"}`
          : `${serious.length} thing${serious.length === 1 ? "" : "s"} in this data cannot be inferred`,
      detail:
        "JSON does not carry what a schema needs: it cannot tell an int from a long, an absent key from a null one, or an empty array's element type from nothing. Every guess made below is listed with its path, and the ones that cannot be guessed are marked rather than filled in.",
    },
    findings,
    formatted: emitJson(schema),
    formattedLabel: "Inferred schema",
    formattedNote:
      "Checked by our own Avro parser and validator on every run, so a schema that cannot be registered is reported here rather than by the registry. Nothing inferred carries a default, so adding one before registering is worth doing: a field without a default can never be added to an existing schema.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. JSON Schema to Avro
// ---------------------------------------------------------------------------

export interface JsonSchemaInput {
  document: string;
  recordName: string;
  namespace: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Keywords that describe a shape even with no `type`, so the node is not "any". */
const hasStructure = (node: Record<string, unknown>): boolean =>
  "$ref" in node ||
  "enum" in node ||
  "const" in node ||
  "oneOf" in node ||
  "anyOf" in node ||
  "allOf" in node ||
  "properties" in node ||
  "items" in node;

/**
 * The JSON Schema keywords that have an Avro equivalent, and the ones that do
 * not.
 *
 * The conversion is a draft-07 subset on purpose. Everything a constraint
 * keyword expresses (`minimum`, `pattern`, `maxItems`) has no Avro equivalent
 * at all, because Avro describes a wire format and not a validation language.
 * Dropping them silently would produce a schema that looks equivalent and
 * enforces nothing, so they are listed instead.
 */
const CONSTRAINT_KEYWORDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "dependencies",
  "if",
  "then",
  "else",
  "not",
];

const FORMAT_LOGICAL: Record<string, { type: string; logicalType: string }> = {
  "date-time": { type: "long", logicalType: "timestamp-millis" },
  date: { type: "int", logicalType: "date" },
  time: { type: "int", logicalType: "time-millis" },
  uuid: { type: "string", logicalType: "uuid" },
};

interface ConvertContext {
  root: Record<string, unknown>;
  guesses: Guess[];
  usedNames: Set<string>;
  /** Guard against a `$ref` cycle, which JSON Schema allows and Avro handles differently. */
  refs: Set<string>;
}

const resolveRef = (ref: string, context: ConvertContext): unknown => {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = context.root;
  for (const part of ref.slice(2).split("/")) {
    if (!isObject(node)) return undefined;
    node = node[part.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return node;
};

/**
 * Combine a converted type with an optional null branch, without nesting.
 *
 * A union may not immediately contain another union, so a JSON Schema property
 * that is already `["string", "null"]` and is also not in `required` has to
 * flatten rather than wrap. The first version wrapped, and produced a schema
 * that Avro refuses outright. Null is put first because a union default belongs
 * to the first branch, and `"default": null` is the whole reason for the union.
 */
const nullableUnion = (converted: unknown, optional: boolean): unknown => {
  const branches = Array.isArray(converted) ? converted : [converted];
  const withoutNull: unknown[] = [];
  const seen = new Set<string>();
  let hadNull = false;
  for (const branch of branches) {
    if (branch === "null") {
      hadNull = true;
      continue;
    }
    // A union may hold only one of each unnamed type, and `["string","string"]`
    // is a legal thing to write in JSON Schema.
    const key = typeof branch === "string" ? branch : JSON.stringify(branch);
    if (seen.has(key)) continue;
    seen.add(key);
    withoutNull.push(branch);
  }

  if (!optional && !hadNull) return Array.isArray(converted) && withoutNull.length === 1 ? withoutNull[0] : converted;
  if (withoutNull.length === 0) return "null";
  return ["null", ...withoutNull];
};

const convertNode = (node: unknown, name: string, path: string, context: ConvertContext): unknown => {
  // `{}` and `true` both mean "any value", and so does an object with keywords
  // but no `type`. All three land here: the first version only caught the
  // literal `true`, so `{"x": {}}` fell through to the unknown-type branch and
  // reported `"undefined" is not a JSON Schema type`.
  if (node === true || node === undefined || (isObject(node) && node.type === undefined && !hasStructure(node))) {
    context.guesses.push({
      id: "JS_ANY",
      severity: "high",
      path,
      title: `${path || "The schema"} accepts anything, and Avro has no any type`,
      detail:
        "A schema with no type, or the literal `true`, permits any JSON value. Avro is a wire format: every value has exactly one type, and there is nothing that means all of them.",
      fix: "Give this a type in the JSON Schema, or accept a string here and parse it in the consumer.",
    });
    return "string";
  }
  if (!isObject(node)) return "string";

  if (typeof node.$ref === "string") {
    if (context.refs.has(node.$ref)) {
      context.guesses.push({
        id: "JS_REF_CYCLE",
        severity: "high",
        path,
        title: `${node.$ref} refers to itself, and the cycle was cut here`,
        detail:
          "Avro handles a recursive type by naming it and referring to the name, which is possible, but only once the definition is in the same document as the use. A cycle through $ref cannot be followed blindly.",
        fix: "Convert the recursive part by hand: define the record once and refer to it by name inside itself.",
      });
      return "string";
    }
    context.refs.add(node.$ref);
    const target = resolveRef(node.$ref, context);
    if (target === undefined) {
      context.guesses.push({
        id: "JS_REF_MISSING",
        severity: "critical",
        path,
        title: `${node.$ref} could not be resolved`,
        detail:
          "Only references inside this document are followed. A reference to another file or a URL would need that document, which this page never fetches.",
        fix: "Inline the referenced definition, or paste the bundled schema.",
      });
      context.refs.delete(node.$ref);
      return "string";
    }
    const converted = convertNode(target, name || node.$ref.split("/").pop() || "Ref", path, context);
    context.refs.delete(node.$ref);
    return converted;
  }

  const dropped = CONSTRAINT_KEYWORDS.filter((keyword) => keyword in node);
  if (dropped.length > 0) {
    context.guesses.push({
      id: "JS_CONSTRAINTS_DROPPED",
      severity: "medium",
      path,
      title: `${dropped.join(", ")} ${dropped.length === 1 ? "has" : "have"} no Avro equivalent and ${dropped.length === 1 ? "was" : "were"} dropped`,
      detail:
        "Avro describes what is on the wire, not what is allowed. A range, a pattern or a length limit is validation, and nothing in the Avro schema or the serializer will enforce it after this conversion.",
      fix: "Keep the validation where it is today, or move it into the producer. A schema that silently stops enforcing a constraint is worse than one that never claimed to.",
    });
  }

  if (Array.isArray(node.enum)) {
    const symbols = node.enum;
    if (symbols.every((symbol) => typeof symbol === "string") && symbols.every((symbol) => isValidName(symbol as string))) {
      const typeName = uniqueName(capitalise(name || "Enum"), context);
      return { type: "enum", name: typeName, symbols };
    }
    context.guesses.push({
      id: "JS_ENUM_NOT_NAMES",
      severity: "medium",
      path,
      title: `The enum at ${path || "the top level"} became a string`,
      detail:
        "Avro enum symbols follow the name rule: letters, digits and underscores, not starting with a digit. Values like \"in-progress\" or 200 cannot be symbols, so the field is a plain string and the permitted set is no longer expressed anywhere.",
      fix: "Rename the values to legal symbols if the set is closed and worth enforcing. Otherwise a string is the honest conversion.",
    });
    return "string";
  }

  const composite = (Array.isArray(node.oneOf) && node.oneOf) || (Array.isArray(node.anyOf) && node.anyOf);
  if (composite) {
    const branches = composite.map((branch, index) => convertNode(branch, `${capitalise(name)}${index + 1}`, `${path}/${index}`, context));
    const seen = new Set<string>();
    const unique: unknown[] = [];
    for (const branch of branches) {
      const key = typeof branch === "string" ? branch : JSON.stringify(branch);
      if (seen.has(key)) {
        context.guesses.push({
          id: "JS_UNION_COLLAPSED",
          severity: "high",
          path,
          title: `Two branches of this oneOf convert to the same Avro type and were collapsed`,
          detail:
            "A union may hold only one of each unnamed type, so two branches that both become string cannot both be in it. The distinction the JSON Schema was drawing is gone.",
          fix: "Give the branches different Avro types, or model them as records with different names, which a union does allow.",
        });
        continue;
      }
      seen.add(key);
      unique.push(branch);
    }
    return unique.length === 1 ? unique[0] : unique;
  }

  if (Array.isArray(node.allOf)) {
    context.guesses.push({
      id: "JS_ALLOF",
      severity: "high",
      path,
      title: "allOf has no Avro equivalent and only the first branch was converted",
      detail:
        "allOf means every branch has to hold at once, which is intersection. Avro has records and unions and nothing that intersects two shapes, so the merged type has to be written by hand.",
      fix: "Merge the properties of the allOf branches into one object in the JSON Schema first, then convert that.",
    });
    return convertNode(node.allOf[0], name, `${path}/allOf/0`, context);
  }

  const type = node.type;

  if (Array.isArray(type)) {
    const branches = type.map((item) => convertNode({ ...node, type: item }, name, path, context));
    return branches.length === 1 ? branches[0] : branches;
  }

  switch (type) {
    case "null":
      return "null";
    case "boolean":
      return "boolean";
    case "integer": {
      const maximum = typeof node.maximum === "number" ? node.maximum : null;
      // JSON Schema's integer is unbounded, so long is the only safe reading
      // unless the document says the value fits in 32 bits.
      const fits = maximum !== null && maximum <= 2147483647;
      if (!fits) {
        context.guesses.push({
          id: "JS_INTEGER_LONG",
          severity: "low",
          path,
          title: `${path || "an integer"} became a long`,
          detail:
            "JSON Schema's integer has no width. Avro's int is 32 bits and its long is 64, and choosing int for an unbounded integer produces a schema that fails to serialize the first large value.",
          fix: 'Set "maximum" in the JSON Schema if the value genuinely fits in 32 bits, and this converter will use int.',
        });
      }
      return fits ? "int" : "long";
    }
    case "number":
      return "double";
    case "string": {
      const format = typeof node.format === "string" ? FORMAT_LOGICAL[node.format] : undefined;
      if (format) return { type: format.type, logicalType: format.logicalType };
      if (typeof node.format === "string") {
        context.guesses.push({
          id: "JS_FORMAT_IGNORED",
          severity: "low",
          path,
          title: `format "${node.format}" has no Avro logical type and was ignored`,
          detail:
            "Avro's logical types are decimal, uuid, date, the time and timestamp families and duration. Anything else is a string as far as the wire is concerned.",
          fix: "Nothing to do unless the format was load bearing, in which case it has to be validated in the producer.",
        });
      }
      return "string";
    }
    case "array": {
      if (Array.isArray(node.items)) {
        context.guesses.push({
          id: "JS_TUPLE",
          severity: "high",
          path,
          title: "A tuple-typed array has no Avro equivalent",
          detail:
            "JSON Schema lets an array have a different schema per position. An Avro array has one item type for every element, so a tuple has to become a record with one field per position.",
          fix: "Model it as a record with named fields, which is almost always what the tuple meant.",
        });
        return { type: "array", items: "string" };
      }
      return {
        type: "array",
        items: convertNode(node.items, `${capitalise(name)}Item`, `${path}/items`, context),
      };
    }
    case "object": {
      const properties = isObject(node.properties) ? node.properties : null;
      const additional = node.additionalProperties;

      if (properties === null || Object.keys(properties).length === 0) {
        if (isObject(additional)) {
          return { type: "map", values: convertNode(additional, `${capitalise(name)}Value`, `${path}/additionalProperties`, context) };
        }
        context.guesses.push({
          id: "JS_OPEN_OBJECT",
          severity: "high",
          path,
          title: `${path || "The schema"} is an object with no declared properties`,
          detail:
            "Avro has a record, whose fields are fixed, and a map, whose values all share one type. An object that could hold anything is neither. It was emitted as a map of strings.",
          fix: "Declare the properties, or set additionalProperties to a single type so this becomes a map of that type.",
        });
        return { type: "map", values: "string" };
      }

      if (isObject(additional)) {
        context.guesses.push({
          id: "JS_PROPERTIES_AND_ADDITIONAL",
          severity: "medium",
          path,
          title: "Named properties plus additionalProperties has no Avro equivalent",
          detail:
            "A record has exactly the fields it declares and a map has none of them. The named properties were kept and the open part was dropped, so anything outside the declared set is no longer representable.",
          fix: "Add a map-typed field to hold the extras, which is the usual shape when this pattern is deliberate.",
        });
      }
      if (isObject(node.patternProperties)) {
        context.guesses.push({
          id: "JS_PATTERN_PROPERTIES",
          severity: "high",
          path,
          title: "patternProperties has no Avro equivalent and was dropped",
          detail: "Avro cannot express a key pattern. A map accepts every string key or the record names them all, and there is nothing in between.",
          fix: "Use a map if the values share a type, and validate the key pattern in the producer.",
        });
      }

      const required = new Set(Array.isArray(node.required) ? node.required.filter((item): item is string => typeof item === "string") : []);
      const typeName = uniqueName(capitalise(name || "Record"), context);
      const fields: unknown[] = [];
      const taken = new Set<string>();

      for (const [key, child] of Object.entries(properties)) {
        let fieldName = toAvroName(key);
        if (fieldName !== key) {
          context.guesses.push({
            id: "JS_RENAMED_FIELD",
            severity: "critical",
            path: `${path}/properties/${key}`,
            title: `"${key}" is not a legal Avro field name and was renamed to "${fieldName}"`,
            detail:
              "Avro names allow letters, digits and underscores and must not start with a digit, and there is no escaping. The generated schema therefore does not describe documents that use the original key.",
            fix: `Rename the property to ${fieldName}, or map it in whatever produces these records.`,
          });
        }
        while (taken.has(fieldName)) fieldName = `${fieldName}_`;
        taken.add(fieldName);

        const converted = convertNode(child, key, `${path}/properties/${key}`, context);
        const optional = !required.has(key);
        // Optional in JSON Schema means the key may be absent. In Avro that is
        // a nullable union with a default of null, and null has to be first for
        // the default to be legal.
        fields.push({
          name: fieldName,
          type: nullableUnion(converted, optional),
          ...(optional ? { default: null } : {}),
        });
      }

      return { type: "record", name: typeName, fields };
    }
    default:
      context.guesses.push({
        id: "JS_UNKNOWN_TYPE",
        severity: "high",
        path,
        title: `"${String(type)}" is not a JSON Schema type`,
        detail: "The seven types are null, boolean, object, array, number, string and integer.",
        fix: "Fix the type in the source document.",
      });
      return "string";
  }
};

const uniqueName = (base: string, context: ConvertContext): string => {
  let name = toAvroName(base);
  let suffix = 2;
  while (context.usedNames.has(name)) name = `${toAvroName(base)}${suffix++}`;
  context.usedNames.add(name);
  return name;
};

export const convertJsonSchema = (
  document: Record<string, unknown>,
  options: { recordName: string; namespace: string },
): InferResult => {
  const context: ConvertContext = { root: document, guesses: [], usedNames: new Set(), refs: new Set() };
  const built = convertNode(document, options.recordName || "Record", "", context);

  const schema =
    options.namespace.trim() !== "" && isObject(built)
      ? { ...built, namespace: options.namespace.trim() }
      : built;

  if (isObject(schema)) {
    const ordered: Record<string, unknown> = {};
    for (const key of ["type", "name", "namespace", "fields", "symbols", "items", "values", "size"]) {
      if (key in schema) ordered[key] = schema[key];
    }
    for (const [key, value] of Object.entries(schema)) {
      if (!(key in ordered)) ordered[key] = value;
    }
    return { schema: ordered, guesses: context.guesses };
  }

  return { schema, guesses: context.guesses };
};

export const analyzeJsonSchemaToAvro = (input: JsonSchemaInput): AnalysisResult => {
  if (input.document.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste a JSON Schema. Draft-07 keywords are handled, and every keyword with no Avro equivalent is listed rather than dropped quietly.",
      },
      findings: [],
    };
  }

  const json = parseJson(input.document);
  if (!json.verdict.ok) return { verdict: json.verdict, findings: [] };
  if (!isObject(json.value)) {
    return {
      verdict: { ok: false, title: "A JSON Schema is an object", detail: "The document parsed and is not an object, so there is nothing to convert." },
      findings: [],
    };
  }

  const { schema, guesses } = convertJsonSchema(json.value, input);
  const check = selfCheck(schema);
  const findings = [...guesses.map(toFinding), ...check.findings];
  const serious = findings.filter((f) => f.severity === "critical" || f.severity === "high");

  return {
    verdict: {
      ok: serious.length === 0,
      title:
        serious.length === 0
          ? "Converted to Avro"
          : `Converted, and ${serious.length} thing${serious.length === 1 ? "" : "s"} did not survive the conversion`,
      detail:
        "JSON Schema is a validation language and Avro is a wire format, so the two describe different things. Every range, pattern and length limit is dropped, because nothing in Avro enforces them, and each one is listed below rather than disappearing.",
    },
    findings,
    formatted: emitJson(schema),
    formattedLabel: "Avro schema",
    formattedNote:
      "Optional properties become [\"null\", T] with a default of null, which is the only shape that makes a field genuinely optional in Avro: the default belongs to the first branch of the union, so null has to be first. Checked by our own Avro validator on every run.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Sample data from a schema
// ---------------------------------------------------------------------------

export interface SampleInput {
  schema: string;
  /** How many records to emit, one JSON document per line. */
  count: number;
  format: "plain" | "avro";
  /** Fill optional fields with a value instead of null. */
  fillOptional: boolean;
}

/**
 * A small deterministic generator.
 *
 * Deliberately not `Math.random`: the same schema has to produce the same
 * sample every time, or the harness cannot assert anything about it and a
 * visitor cannot tell a change in their schema from a change in the dice.
 */
const hashOf = (text: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
};

const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];

/** 2020-01-01T00:00:00Z, so a generated timestamp is a real one and is stable. */
const EPOCH = 1577836800000;

const sampleFor = (
  schema: AvroSchema,
  registry: SchemaRegistry,
  path: string,
  index: number,
  depth: number,
  options: { fillOptional: boolean },
): AvroValue => {
  const node = deref(schema, registry);
  const seed = hashOf(`${path}#${index}`);

  switch (node.kind) {
    case "primitive":
      switch (node.type) {
        case "null":
          return null;
        case "boolean":
          return seed % 2 === 0;
        case "int":
          if (node.logicalType?.name === "date") return Math.floor(EPOCH / 86400000) + index;
          if (node.logicalType?.name === "time-millis") return (seed % 86400000);
          return seed % 1000;
        case "long":
          if (node.logicalType?.name === "timestamp-millis") return EPOCH + index * 1000;
          if (node.logicalType?.name === "timestamp-micros") return (EPOCH + index * 1000) * 1000;
          return seed % 1000000;
        case "float":
        case "double":
          return Math.round((seed % 10000) / 100 * 100) / 100;
        case "bytes":
          return Uint8Array.from([seed & 0xff, (seed >> 8) & 0xff]);
        case "string":
          if (node.logicalType?.name === "uuid") {
            const hex = (value: number, length: number) => value.toString(16).padStart(length, "0").slice(0, length);
            return `${hex(seed, 8)}-${hex(seed >> 4, 4)}-4${hex(seed >> 8, 3)}-8${hex(seed >> 12, 3)}-${hex(seed, 12)}`;
          }
          return `${WORDS[seed % WORDS.length]}-${index + 1}`;
      }
      return null;

    case "enum":
      return node.default ?? node.symbols[seed % Math.max(1, node.symbols.length)] ?? "";

    case "fixed":
      return Uint8Array.from(Array.from({ length: node.size }, (_, i) => (seed + i) & 0xff));

    case "array":
      // Depth is bounded because a recursive schema has no natural end, and a
      // sample generator that follows one produces an infinite record.
      if (depth > 3) return [];
      return [0, 1].map((i) => sampleFor(node.items, registry, `${path}[${i}]`, index + i, depth + 1, options));

    case "map":
      if (depth > 3) return {};
      return {
        [WORDS[seed % WORDS.length]]: sampleFor(node.values, registry, `${path}.k1`, index, depth + 1, options),
      };

    case "record": {
      if (depth > 6) return {};
      const out: { [key: string]: AvroValue } = {};
      for (const field of node.fields) {
        out[field.name] = sampleFor(field.type, registry, `${path}.${field.name}`, index, depth + 1, options);
      }
      return out;
    }

    case "union": {
      if (node.branches.length === 0) return null;
      const nullAt = node.branches.findIndex((branch) => {
        const inner = deref(branch, registry);
        return inner.kind === "primitive" && inner.type === "null";
      });
      // A recursive schema is almost always recursive through a nullable union,
      // so taking null at depth is what makes the sample terminate.
      if (nullAt !== -1 && (!options.fillOptional || depth > 3)) return null;
      const chosen = node.branches.find((_, i) => i !== nullAt) ?? node.branches[0];
      return sampleFor(chosen, registry, path, index, depth + 1, options);
    }

    case "ref":
      return null;
  }
};

export const generateSamples = (parse: AvroParse, input: SampleInput): string[] => {
  const count = Math.max(1, Math.min(50, Math.floor(input.count) || 1));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const value = sampleFor(parse.schema, parse.registry, "", i, 0, { fillOptional: input.fillOptional });
    out.push(
      input.format === "avro"
        ? toAvroJson(value, parse.schema, parse.registry, "")
        : toPlainJson(value, parse.schema, parse.registry, ""),
    );
  }
  return out;
};

export const analyzeSampleData = (input: SampleInput): AnalysisResult => {
  if (input.schema.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to generate from",
        detail:
          "Paste an Avro schema. The output is one JSON document per line, in either the plain form or the Avro JSON encoding that kafka-avro-console-producer takes.",
      },
      findings: [],
    };
  }

  const parse = parseAvroSchema(input.schema);
  if (!parse.ok) {
    return {
      verdict: {
        ok: false,
        title: "That is not a valid Avro schema",
        detail: parse.error.path === "" ? parse.error.message : `At ${parse.error.path}: ${parse.error.message}`,
        line: parse.line,
        column: parse.column,
        excerpt: parse.excerpt,
      },
      findings: [],
    };
  }

  const lines = generateSamples(parse, input);
  const findings: Finding[] = [];

  // Every generated record is encoded against the schema it came from. That is
  // the self check, and it is worth more here than a parse: a sample that
  // cannot be serialized is a sample that will be rejected by the producer.
  let encoded = 0;
  let firstError = "";
  for (let i = 0; i < lines.length; i++) {
    const value = sampleFor(parse.schema, parse.registry, "", i, 0, { fillOptional: input.fillOptional });
    const result = encodeDatum(value, parse.schema, parse.registry);
    if (result.ok) {
      encoded += 1;
    } else if (firstError === "") {
      firstError = `${result.path}: ${result.error}`;
    }
  }
  if (encoded !== lines.length) {
    findings.push({
      id: "AVRO_SAMPLE_NOT_ENCODABLE",
      severity: "critical",
      lens: "validity",
      title: "A generated record could not be serialized against its own schema, which is a bug on our side",
      resource: "(the sample)",
      detail: firstError,
      fix: "Please tell us what schema you pasted. Every generated record is encoded here before it is shown, which is why this is visible.",
    });
  }

  if (input.format === "plain") {
    findings.push({
      id: "AVRO_SAMPLE_PLAIN",
      severity: "medium",
      lens: "validity",
      title: "The plain form is not what kafka-avro-console-producer accepts",
      resource: "(the output)",
      detail:
        "The console producer, the REST proxy and every Avro JSON parser take the Avro JSON encoding, which wraps each non-null union value in a one-key object named for the branch's type. Feeding them the plain form gives an unhelpful parse error.",
      fix: "Switch the format selector to the Avro JSON encoding before piping this anywhere.",
    });
  }

  findings.push({
    id: "AVRO_SAMPLE_IS_SHAPE",
    severity: "info",
    lens: "validity",
    title: "These values are the right shape and are not real data",
    resource: "(the output)",
    detail:
      "Everything here is derived from the schema and from a hash of each field's path, so the same schema always produces the same sample and a change in the output means a change in the schema. Nothing is random and nothing is realistic.",
    fix: "Use it to exercise a consumer, a topic or a serializer configuration. Do not use it to judge anything about sizes or distributions.",
  });

  return {
    verdict: {
      ok: encoded === lines.length,
      title: `${lines.length} sample record${lines.length === 1 ? "" : "s"}, ${input.format === "avro" ? "in the Avro JSON encoding" : "as plain JSON"}`,
      detail:
        "One document per line, which is what a producer reads from standard input. Every record below was serialized against this schema before being shown, so anything the schema cannot represent is reported rather than printed.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Sample records",
    formattedNote:
      "Pipe it in with: kafka-avro-console-producer --bootstrap-server <broker> --topic <topic> --property value.schema=\"$(cat schema.avsc)\" < samples.jsonl. The schema goes on the command line because the producer registers it, and the records have to be in the Avro JSON encoding.",
    formattedApply: false,
  };
};
