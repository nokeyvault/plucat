// The Avro schema model that every Avro tool on this site reads through.
//
// ## Why this is hand-written and `avsc` is not installed
//
// `avsc` was spiked and measured on 2026-07-28: it does run in a browser, at
// 167 kB raw and 50 kB gzipped once `buffer` and `util` are shimmed, against
// under 1 kB for a typical tool chunk here. Weight alone would be arguable.
// Two things settled it:
//
//   1. The most valuable tool in this group is the compatibility checker, and
//      `avsc` does not implement Confluent's reader and writer resolution,
//      default handling or union widening at all. That had to be written by
//      hand whatever else was imported, and it needs a schema model to work
//      over, so importing one as well would mean two models.
//   2. A validator's product is its error message. `avsc` throws
//      `Error: invalid type: ...`; this file says which path in the document,
//      what the specification requires there, and what was found instead.
//
// So the model, the binary codec (`avro-binary.ts`) and the resolution rules
// (`avro-compat.ts`) are all ours, each checked against the Avro specification
// rather than against each other, and nothing new is installed.
//
// ## The two-stage split, which is the house pattern
//
// `parseAvroSchema` answers "is this a schema", once, with a path. Everything
// that Avro's own parser accepts and that still bites people is a **finding**
// from `lintAvroSchema` rather than a parse failure: a union default that
// matches the wrong branch, a field with no default that can never be added
// backward compatibly, an enum with no default that breaks the moment a symbol
// is added. Those are the reason this page exists, and reporting them as syntax
// errors would be wrong about what Avro does.
//
// ## References, and why the tree stays acyclic
//
// A named type is defined once and referred to afterwards by name, and a schema
// may refer to itself, so the obvious object graph has cycles in it. Every
// definition after the first is therefore a `ref` node carrying a fullname, and
// the definitions live in a registry beside the tree. Two things fall out of
// that and both matter: the tree can be walked without a visited set, and a
// recursive schema is representable at all.

import type { Finding } from "./findings";
import { parseJson } from "./json-lint";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type AvroPrimitive =
  | "null"
  | "boolean"
  | "int"
  | "long"
  | "float"
  | "double"
  | "bytes"
  | "string";

export const PRIMITIVES: readonly AvroPrimitive[] = [
  "null",
  "boolean",
  "int",
  "long",
  "float",
  "double",
  "bytes",
  "string",
];

const PRIMITIVE_SET = new Set<string>(PRIMITIVES);

export const isPrimitiveName = (name: string): name is AvroPrimitive =>
  PRIMITIVE_SET.has(name);

/**
 * A logical type annotation. Avro's rule is that an unrecognised or invalid
 * logical type is **ignored** and the underlying type is used, which is why
 * this is carried alongside the base type rather than replacing it.
 */
export interface LogicalType {
  name: string;
  precision?: number;
  scale?: number;
}

export interface AvroField {
  name: string;
  aliases: string[];
  doc: string | null;
  type: AvroSchema;
  /** Whether the attribute was written at all, which is not the same as a null default. */
  hasDefault: boolean;
  default: unknown;
  order: "ascending" | "descending" | "ignore";
  /** Where this came from in the source document, for findings. */
  path: string;
}

export interface RecordSchema {
  kind: "record";
  fullname: string;
  aliases: string[];
  doc: string | null;
  fields: AvroField[];
  /** `"type": "error"`, which is the same shape with a different name. */
  isError: boolean;
  path: string;
}

export interface EnumSchema {
  kind: "enum";
  fullname: string;
  aliases: string[];
  doc: string | null;
  symbols: string[];
  /** The 1.9 enum default, used when a reader meets a symbol it does not know. */
  default: string | null;
  path: string;
}

export interface FixedSchema {
  kind: "fixed";
  fullname: string;
  aliases: string[];
  size: number;
  logicalType: LogicalType | null;
  path: string;
}

export interface PrimitiveSchema {
  kind: "primitive";
  type: AvroPrimitive;
  logicalType: LogicalType | null;
  path: string;
}

export interface ArraySchema {
  kind: "array";
  items: AvroSchema;
  path: string;
}

export interface MapSchema {
  kind: "map";
  values: AvroSchema;
  path: string;
}

export interface UnionSchema {
  kind: "union";
  branches: AvroSchema[];
  path: string;
}

/** A use of a named type defined elsewhere. Resolve it through the registry. */
export interface RefSchema {
  kind: "ref";
  fullname: string;
  path: string;
}

export type NamedSchema = RecordSchema | EnumSchema | FixedSchema;

export type AvroSchema =
  | PrimitiveSchema
  | RecordSchema
  | EnumSchema
  | FixedSchema
  | ArraySchema
  | MapSchema
  | UnionSchema
  | RefSchema;

/** Fullname to definition, for resolving `ref` nodes. */
export type SchemaRegistry = Map<string, NamedSchema>;

export interface AvroSchemaError {
  /** JSON-pointer style location in the document, e.g. `/fields/2/type`. */
  path: string;
  message: string;
}

export interface AvroParse {
  schema: AvroSchema;
  registry: SchemaRegistry;
  /** Every named type in definition order, which is the order they appear. */
  named: NamedSchema[];
}

export type AvroParseResult =
  | ({ ok: true } & AvroParse)
  | { ok: false; error: AvroSchemaError; line?: number; column?: number; excerpt?: string };

/** Follow a `ref` to its definition. Anything else is returned unchanged. */
export const deref = (schema: AvroSchema, registry: SchemaRegistry): AvroSchema =>
  schema.kind === "ref" ? (registry.get(schema.fullname) ?? schema) : schema;

/**
 * The name used to compare two branches of a union.
 *
 * The specification allows more than one record, enum or fixed in a union and
 * exactly one of everything else, so named types key on their fullname and the
 * rest key on the type name.
 */
export const branchKey = (schema: AvroSchema): string => {
  switch (schema.kind) {
    case "primitive":
      return schema.type;
    case "record":
    case "enum":
    case "fixed":
      return schema.fullname;
    case "ref":
      return schema.fullname;
    default:
      return schema.kind;
  }
};

/** A short human label, for findings and for the diff. */
export const typeLabel = (schema: AvroSchema, registry?: SchemaRegistry): string => {
  const node = registry ? deref(schema, registry) : schema;
  switch (node.kind) {
    case "primitive":
      return node.logicalType ? `${node.type} (${node.logicalType.name})` : node.type;
    case "record":
      return `record ${node.fullname}`;
    case "enum":
      return `enum ${node.fullname}`;
    case "fixed":
      return `fixed ${node.fullname}[${node.size}]`;
    case "array":
      return `array<${typeLabel(node.items, registry)}>`;
    case "map":
      return `map<${typeLabel(node.values, registry)}>`;
    case "union":
      return `[${node.branches.map((b) => typeLabel(b, registry)).join(", ")}]`;
    case "ref":
      return node.fullname;
  }
};

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** A single name part. The specification is explicit and narrow about this. */
const NAME_PART = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const isValidName = (name: string): boolean => NAME_PART.test(name);

export const isValidNamespace = (namespace: string): boolean =>
  namespace === "" || namespace.split(".").every((part) => NAME_PART.test(part));

/**
 * The fullname of a named type.
 *
 * Two rules people get wrong, both in the specification and both silent:
 *
 *   - **A `name` containing a dot is a fullname and the `namespace` attribute
 *     is ignored entirely.** Writing both is not an error and not a merge; the
 *     namespace attribute simply does nothing, so a type meant to land in
 *     `com.acme` can end up somewhere else with no complaint.
 *   - **An absent namespace inherits the enclosing one**, and `"namespace": ""`
 *     is not absent: it explicitly means the null namespace, which is how a
 *     nested type gets out of its parent's namespace.
 */
export const fullnameOf = (
  name: string,
  namespace: string | undefined,
  enclosing: string,
): string => {
  if (name.includes(".")) return name;
  const space = namespace === undefined ? enclosing : namespace;
  return space === "" ? name : `${space}.${name}`;
};

export const namespaceOf = (fullname: string): string => {
  const dot = fullname.lastIndexOf(".");
  return dot === -1 ? "" : fullname.slice(0, dot);
};

export const shortNameOf = (fullname: string): string => {
  const dot = fullname.lastIndexOf(".");
  return dot === -1 ? fullname : fullname.slice(dot + 1);
};

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

class SchemaError extends Error {
  constructor(readonly path: string, message: string) {
    super(message);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const readStringList = (value: unknown, path: string, attribute: string): string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new SchemaError(path, `"${attribute}" must be an array of strings.`);
  }
  return value.map((item, index) => {
    if (typeof item !== "string") {
      throw new SchemaError(`${path}/${index}`, `"${attribute}" must contain strings only.`);
    }
    return item;
  });
};

class Parser {
  readonly registry: SchemaRegistry = new Map();
  readonly named: NamedSchema[] = [];

  /**
   * Resolve a bare type name.
   *
   * Order matters and is Avro's: try the enclosing namespace first, then the
   * null namespace. Trying the null namespace first would make an unqualified
   * `Address` inside `com.acme` refer to a top-level `Address` whenever one
   * happened to exist, which is a resolution that silently changes meaning as
   * unrelated types are added.
   */
  private lookup(name: string, enclosing: string): NamedSchema | undefined {
    if (name.includes(".")) return this.registry.get(name);
    if (enclosing !== "") {
      const qualified = this.registry.get(`${enclosing}.${name}`);
      if (qualified) return qualified;
    }
    return this.registry.get(name);
  }

  private define(schema: NamedSchema, path: string): void {
    if (this.registry.has(schema.fullname)) {
      throw new SchemaError(path, `The name "${schema.fullname}" is defined more than once.`);
    }
    this.registry.set(schema.fullname, schema);
    this.named.push(schema);
  }

  private checkName(fullname: string, path: string): void {
    const short = shortNameOf(fullname);
    const space = namespaceOf(fullname);
    if (!isValidName(short)) {
      throw new SchemaError(
        path,
        `"${short}" is not a valid Avro name. A name starts with a letter or underscore and continues with letters, digits and underscores.`,
      );
    }
    if (!isValidNamespace(space)) {
      throw new SchemaError(
        path,
        `"${space}" is not a valid Avro namespace. Every dot-separated part follows the same rule as a name.`,
      );
    }
  }

  private readLogicalType(node: Record<string, unknown>): LogicalType | null {
    const name = node.logicalType;
    if (typeof name !== "string") return null;
    const logical: LogicalType = { name };
    if (typeof node.precision === "number") logical.precision = node.precision;
    if (typeof node.scale === "number") logical.scale = node.scale;
    return logical;
  }

  parse(json: unknown, enclosing: string, path: string): AvroSchema {
    if (typeof json === "string") {
      if (isPrimitiveName(json)) {
        return { kind: "primitive", type: json, logicalType: null, path };
      }
      const found = this.lookup(json, enclosing);
      if (!found) {
        throw new SchemaError(
          path,
          `"${json}" is not a primitive type and no type with that name has been defined yet. A named type has to be defined before it is used, and the resolution is against the enclosing namespace${enclosing === "" ? "" : ` (${enclosing})`}.`,
        );
      }
      return { kind: "ref", fullname: found.fullname, path };
    }

    if (Array.isArray(json)) return this.parseUnion(json, enclosing, path);

    if (!isRecord(json)) {
      throw new SchemaError(
        path,
        "A schema is a string naming a type, an object describing one, or an array of schemas for a union.",
      );
    }

    const type = json.type;
    if (typeof type !== "string") {
      if (Array.isArray(type)) {
        // `{"type": ["null", "string"]}` is a real shape people write and it is
        // legal: the object is a wrapper and everything else on it is ignored.
        return this.parseUnion(type, enclosing, `${path}/type`);
      }
      throw new SchemaError(`${path}/type`, 'An object schema needs a "type" attribute naming its type.');
    }

    switch (type) {
      case "record":
      case "error":
        return this.parseRecord(json, enclosing, path, type === "error");
      case "enum":
        return this.parseEnum(json, enclosing, path);
      case "fixed":
        return this.parseFixed(json, enclosing, path);
      case "array": {
        if (json.items === undefined) {
          throw new SchemaError(path, 'An array schema needs an "items" attribute.');
        }
        return { kind: "array", items: this.parse(json.items, enclosing, `${path}/items`), path };
      }
      case "map": {
        if (json.values === undefined) {
          throw new SchemaError(path, 'A map schema needs a "values" attribute.');
        }
        return { kind: "map", values: this.parse(json.values, enclosing, `${path}/values`), path };
      }
      default: {
        if (isPrimitiveName(type)) {
          return {
            kind: "primitive",
            type,
            logicalType: this.readLogicalType(json),
            path,
          };
        }
        // An object whose type names a previously defined type. Avro accepts
        // this and it is how `{"type": "com.acme.Address"}` reads.
        const found = this.lookup(type, enclosing);
        if (found) return { kind: "ref", fullname: found.fullname, path };
        throw new SchemaError(
          `${path}/type`,
          `"${type}" is not a known type. Expected one of ${PRIMITIVES.join(", ")}, record, enum, array, map, union, fixed, or the name of a type already defined.`,
        );
      }
    }
  }

  private parseUnion(items: unknown[], enclosing: string, path: string): UnionSchema {
    const branches: AvroSchema[] = [];
    const seen = new Map<string, number>();

    for (let i = 0; i < items.length; i++) {
      const branchPath = `${path}/${i}`;
      const branch = this.parse(items[i], enclosing, branchPath);
      if (branch.kind === "union") {
        throw new SchemaError(
          branchPath,
          "A union cannot immediately contain another union. Flatten the branches into one list.",
        );
      }
      const key = branchKey(branch);
      const previous = seen.get(key);
      if (previous !== undefined) {
        throw new SchemaError(
          branchPath,
          `This union already has a "${key}" branch at position ${previous}. A union may hold more than one record, enum or fixed, as long as their names differ, and only one of every other type.`,
        );
      }
      seen.set(key, i);
      branches.push(branch);
    }

    return { kind: "union", branches, path };
  }

  private readNamed(
    json: Record<string, unknown>,
    enclosing: string,
    path: string,
  ): { fullname: string; aliases: string[]; space: string } {
    const name = json.name;
    if (typeof name !== "string" || name === "") {
      throw new SchemaError(`${path}/name`, `A ${String(json.type)} needs a "name".`);
    }
    const namespace = json.namespace;
    if (namespace !== undefined && typeof namespace !== "string") {
      throw new SchemaError(`${path}/namespace`, '"namespace" must be a string.');
    }
    const fullname = fullnameOf(name, namespace as string | undefined, enclosing);
    this.checkName(fullname, path);

    // Aliases resolve against the namespace of the type carrying them, which is
    // the type's own namespace and not the enclosing one.
    const space = namespaceOf(fullname);
    const aliases = readStringList(json.aliases, `${path}/aliases`, "aliases").map((alias) =>
      alias.includes(".") ? alias : space === "" ? alias : `${space}.${alias}`,
    );

    return { fullname, aliases, space };
  }

  private parseRecord(
    json: Record<string, unknown>,
    enclosing: string,
    path: string,
    isError: boolean,
  ): RecordSchema {
    const { fullname, aliases, space } = this.readNamed(json, enclosing, path);

    const record: RecordSchema = {
      kind: "record",
      fullname,
      aliases,
      doc: typeof json.doc === "string" ? json.doc : null,
      fields: [],
      isError,
      path,
    };
    // Defined before the fields are read, so a record can refer to itself.
    this.define(record, path);

    const fields = json.fields;
    if (!Array.isArray(fields)) {
      throw new SchemaError(`${path}/fields`, 'A record needs a "fields" array. An empty array is legal; a missing one is not.');
    }

    const seen = new Set<string>();
    fields.forEach((raw, index) => {
      const fieldPath = `${path}/fields/${index}`;
      if (!isRecord(raw)) {
        throw new SchemaError(fieldPath, "A field is an object with a name and a type.");
      }
      const name = raw.name;
      if (typeof name !== "string" || name === "") {
        throw new SchemaError(`${fieldPath}/name`, 'A field needs a "name".');
      }
      if (!isValidName(name)) {
        throw new SchemaError(
          `${fieldPath}/name`,
          `"${name}" is not a valid Avro field name. It starts with a letter or underscore and continues with letters, digits and underscores, so a hyphen, a dot or a leading digit is rejected.`,
        );
      }
      if (seen.has(name)) {
        throw new SchemaError(`${fieldPath}/name`, `The field "${name}" appears more than once in ${fullname}.`);
      }
      seen.add(name);

      if (raw.type === undefined) {
        throw new SchemaError(`${fieldPath}/type`, `The field "${name}" needs a "type".`);
      }

      const order = raw.order;
      if (order !== undefined && order !== "ascending" && order !== "descending" && order !== "ignore") {
        throw new SchemaError(
          `${fieldPath}/order`,
          '"order" must be one of ascending, descending or ignore.',
        );
      }

      record.fields.push({
        name,
        aliases: readStringList(raw.aliases, `${fieldPath}/aliases`, "aliases"),
        doc: typeof raw.doc === "string" ? raw.doc : null,
        // Nested types are resolved against this record's namespace, not the
        // one the record was written in.
        type: this.parse(raw.type, space, `${fieldPath}/type`),
        hasDefault: Object.prototype.hasOwnProperty.call(raw, "default"),
        default: raw.default,
        order: (order as AvroField["order"]) ?? "ascending",
        path: fieldPath,
      });
    });

    return record;
  }

  private parseEnum(json: Record<string, unknown>, enclosing: string, path: string): EnumSchema {
    const { fullname, aliases } = this.readNamed(json, enclosing, path);
    const symbols = readStringList(json.symbols, `${path}/symbols`, "symbols");

    if (json.symbols === undefined) {
      throw new SchemaError(`${path}/symbols`, 'An enum needs a "symbols" array.');
    }

    const seen = new Set<string>();
    symbols.forEach((symbol, index) => {
      if (!isValidName(symbol)) {
        throw new SchemaError(
          `${path}/symbols/${index}`,
          `"${symbol}" is not a valid enum symbol. Symbols follow the same rule as names, so a space, a hyphen or a leading digit is rejected.`,
        );
      }
      if (seen.has(symbol)) {
        throw new SchemaError(`${path}/symbols/${index}`, `The symbol "${symbol}" appears more than once.`);
      }
      seen.add(symbol);
    });

    const fallback = json.default;
    if (fallback !== undefined) {
      if (typeof fallback !== "string" || !seen.has(fallback)) {
        throw new SchemaError(
          `${path}/default`,
          `An enum default must be one of its own symbols. ${JSON.stringify(fallback)} is not in [${symbols.join(", ")}].`,
        );
      }
    }

    const schema: EnumSchema = {
      kind: "enum",
      fullname,
      aliases,
      doc: typeof json.doc === "string" ? json.doc : null,
      symbols,
      default: typeof fallback === "string" ? fallback : null,
      path,
    };
    this.define(schema, path);
    return schema;
  }

  private parseFixed(json: Record<string, unknown>, enclosing: string, path: string): FixedSchema {
    const { fullname, aliases } = this.readNamed(json, enclosing, path);
    const size = json.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0) {
      throw new SchemaError(
        `${path}/size`,
        `A fixed needs a "size" that is a non-negative integer number of bytes. Found ${JSON.stringify(size)}.`,
      );
    }

    const schema: FixedSchema = {
      kind: "fixed",
      fullname,
      aliases,
      size,
      logicalType: this.readLogicalType(json),
      path,
    };
    this.define(schema, path);
    return schema;
  }
}

/** Build the model from an already-parsed JSON value. */
export const readAvroSchema = (json: unknown): AvroParseResult => {
  const parser = new Parser();
  try {
    const schema = parser.parse(json, "", "");
    return { ok: true, schema, registry: parser.registry, named: parser.named };
  } catch (error) {
    if (error instanceof SchemaError) {
      return { ok: false, error: { path: error.path, message: error.message } };
    }
    return {
      ok: false,
      error: { path: "", message: error instanceof Error ? error.message : String(error) },
    };
  }
};

/**
 * Parse schema JSON text.
 *
 * The JSON half goes through `json-lint.ts` rather than `JSON.parse`, for the
 * reason that file exists: it reports the line and column and names the mistake,
 * and a schema is usually pasted rather than generated, so a trailing comma is
 * the single most likely thing wrong with it.
 */
export const parseAvroSchema = (src: string): AvroParseResult => {
  const json = parseJson(src);
  if (!json.verdict.ok) {
    return {
      ok: false,
      error: { path: "", message: json.verdict.detail },
      line: json.verdict.line,
      column: json.verdict.column,
      excerpt: json.verdict.excerpt,
    };
  }
  return readAvroSchema(json.value);
};

// ---------------------------------------------------------------------------
// Default values
// ---------------------------------------------------------------------------

const isSafeInt32 = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;

const isSafeInt64 = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && Number.isSafeInteger(value);

/**
 * Whether `value` is a legal default for `schema`, and why not when it is not.
 *
 * The union rule is the one that matters and the one everybody gets wrong:
 * **a default for a union corresponds to the first branch**, so
 * `["null", "string"]` takes `null` and nothing else, and `["string", "null"]`
 * takes a string. Java's parser validates this only when default validation is
 * on, which it has been since 1.9, so the same schema is accepted by an old
 * toolchain and rejected by a current one.
 *
 * Bytes and fixed defaults are JSON strings whose code points are the byte
 * values, which is why a default containing a character above U+00FF is not a
 * representable byte string rather than merely unusual.
 */
export const checkDefault = (
  schema: AvroSchema,
  value: unknown,
  registry: SchemaRegistry,
): string | null => {
  const node = deref(schema, registry);

  switch (node.kind) {
    case "primitive":
      switch (node.type) {
        case "null":
          return value === null ? null : "expected null";
        case "boolean":
          return typeof value === "boolean" ? null : "expected true or false";
        case "int":
          return isSafeInt32(value) ? null : "expected a 32-bit integer";
        case "long":
          return isSafeInt64(value)
            ? null
            : "expected an integer, and one JavaScript and JSON can carry exactly";
        case "float":
        case "double":
          return typeof value === "number" && Number.isFinite(value) ? null : "expected a number";
        case "bytes":
          if (typeof value !== "string") return "expected a string, whose code points are the byte values";
          return [...value].every((ch) => (ch.codePointAt(0) ?? 0) <= 0xff)
            ? null
            : "a bytes default is a string of code points 0 to 255, and this one has a character above U+00FF";
        case "string":
          return typeof value === "string" ? null : "expected a string";
      }
      return null;
    case "enum":
      return typeof value === "string" && node.symbols.includes(value)
        ? null
        : `expected one of the symbols [${node.symbols.join(", ")}]`;
    case "fixed":
      if (typeof value !== "string") return "expected a string, whose code points are the byte values";
      if ([...value].some((ch) => (ch.codePointAt(0) ?? 0) > 0xff)) {
        return "a fixed default is a string of code points 0 to 255, and this one has a character above U+00FF";
      }
      return [...value].length === node.size
        ? null
        : `expected exactly ${node.size} byte${node.size === 1 ? "" : "s"}, found ${[...value].length}`;
    case "array": {
      if (!Array.isArray(value)) return "expected an array";
      for (let i = 0; i < value.length; i++) {
        const reason = checkDefault(node.items, value[i], registry);
        if (reason) return `item ${i}: ${reason}`;
      }
      return null;
    }
    case "map": {
      if (!isRecord(value)) return "expected an object";
      for (const [key, item] of Object.entries(value)) {
        const reason = checkDefault(node.values, item, registry);
        if (reason) return `key "${key}": ${reason}`;
      }
      return null;
    }
    case "record": {
      if (!isRecord(value)) return "expected an object";
      for (const field of node.fields) {
        if (!Object.prototype.hasOwnProperty.call(value, field.name)) {
          // A record default has to be complete: a missing key is not filled in
          // from the nested field's own default.
          return `missing "${field.name}"`;
        }
        const reason = checkDefault(field.type, (value as Record<string, unknown>)[field.name], registry);
        if (reason) return `"${field.name}": ${reason}`;
      }
      return null;
    }
    case "union": {
      if (node.branches.length === 0) return "an empty union has no default";
      const reason = checkDefault(node.branches[0], value, registry);
      if (reason === null) return null;
      const other = node.branches
        .slice(1)
        .findIndex((branch) => checkDefault(branch, value, registry) === null);
      if (other !== -1) {
        return `a union default must match its **first** branch, ${typeLabel(node.branches[0], registry)}, and this value matches branch ${other + 1} (${typeLabel(node.branches[other + 1], registry)}) instead`;
      }
      return `${reason}, because a union default corresponds to its first branch`;
    }
    case "ref":
      return null;
  }
};

// ---------------------------------------------------------------------------
// Parsing Canonical Form and the CRC-64-AVRO fingerprint
// ---------------------------------------------------------------------------

/**
 * The Parsing Canonical Form from the specification.
 *
 * Six transformations, all of them here: primitives become their bare string
 * form, names become fullnames and namespace attributes disappear, everything
 * except type, name, fields, symbols, items, values and size is stripped,
 * attributes are ordered, and all whitespace outside strings goes.
 *
 * What it is for: two schemas with the same canonical form are the same schema
 * to a reader, however differently they are written. Doc strings, aliases,
 * defaults and logical types are **not** part of it, which is the useful and
 * surprising half: a schema that only adds documentation has an identical
 * fingerprint, and one that only changes a default does too.
 */
export const canonicalForm = (schema: AvroSchema, registry: SchemaRegistry): string => {
  const emitted = new Set<string>();

  const str = (value: string): string => JSON.stringify(value);

  const walk = (node: AvroSchema): string => {
    switch (node.kind) {
      case "primitive":
        return str(node.type);
      case "ref":
        return str(node.fullname);
      case "array":
        return `{"type":"array","items":${walk(node.items)}}`;
      case "map":
        return `{"type":"map","values":${walk(node.values)}}`;
      case "union":
        return `[${node.branches.map(walk).join(",")}]`;
      case "fixed":
        if (emitted.has(node.fullname)) return str(node.fullname);
        emitted.add(node.fullname);
        return `{"name":${str(node.fullname)},"type":"fixed","size":${node.size}}`;
      case "enum":
        if (emitted.has(node.fullname)) return str(node.fullname);
        emitted.add(node.fullname);
        return `{"name":${str(node.fullname)},"type":"enum","symbols":[${node.symbols.map(str).join(",")}]}`;
      case "record": {
        if (emitted.has(node.fullname)) return str(node.fullname);
        emitted.add(node.fullname);
        const fields = node.fields
          .map((field) => `{"name":${str(field.name)},"type":${walk(field.type)}}`)
          .join(",");
        return `{"name":${str(node.fullname)},"type":"record","fields":[${fields}]}`;
      }
    }
  };

  // A `ref` at the very top can only be to something defined inside itself,
  // which cannot happen, but resolving first keeps the entry point total.
  return walk(deref(schema, registry));
};

const FINGERPRINT_EMPTY = 0xc15d213aa4d7a795n;
const MASK64 = 0xffffffffffffffffn;

let fingerprintTable: bigint[] | null = null;

const buildTable = (): bigint[] => {
  const table: bigint[] = [];
  for (let i = 0; i < 256; i++) {
    let fp = BigInt(i);
    for (let j = 0; j < 8; j++) {
      // The branch-free form in the specification is `(fp >>> 1) ^ (EMPTY & -(fp & 1))`.
      // Written as a conditional here because BigInt has no fixed width, so the
      // two's-complement mask trick would need masking anyway and reads worse.
      fp = (fp >> 1n) ^ (fp & 1n ? FINGERPRINT_EMPTY : 0n);
    }
    table[i] = fp & MASK64;
  }
  return table;
};

/**
 * CRC-64-AVRO of a UTF-8 string, as 16 lowercase hex digits.
 *
 * This is the Rabin fingerprint the specification defines for single-object
 * encoding and for schema identity. It is not the Confluent Schema Registry's
 * id: that is a sequence number the registry assigns and nothing can be
 * computed from the schema.
 */
export const fingerprint64 = (text: string): string => {
  if (fingerprintTable === null) fingerprintTable = buildTable();
  const bytes = new TextEncoder().encode(text);
  let fp = FINGERPRINT_EMPTY;
  for (const byte of bytes) {
    const index = Number((fp ^ BigInt(byte)) & 0xffn);
    fp = ((fp >> 8n) ^ fingerprintTable[index]) & MASK64;
  }
  return fp.toString(16).padStart(16, "0");
};

/** The fingerprint of a schema, which is the fingerprint of its canonical form. */
export const schemaFingerprint = (schema: AvroSchema, registry: SchemaRegistry): string =>
  fingerprint64(canonicalForm(schema, registry));

// ---------------------------------------------------------------------------
// Lint: everything Avro accepts that still bites
// ---------------------------------------------------------------------------

/** A union of exactly null and one other branch, which is Avro's optional. */
export const optionalBranch = (schema: AvroSchema): AvroSchema | null => {
  if (schema.kind !== "union" || schema.branches.length !== 2) return null;
  const nullAt = schema.branches.findIndex((b) => b.kind === "primitive" && b.type === "null");
  if (nullAt === -1) return null;
  return schema.branches[1 - nullAt];
};

const LOGICAL_BASE: Record<string, string[]> = {
  decimal: ["bytes", "fixed"],
  uuid: ["string", "fixed"],
  date: ["int"],
  "time-millis": ["int"],
  "time-micros": ["long"],
  "timestamp-millis": ["long"],
  "timestamp-micros": ["long"],
  "local-timestamp-millis": ["long"],
  "local-timestamp-micros": ["long"],
  duration: ["fixed"],
};

export interface LintOptions {
  /** Where the schema came from, used as the resource on a finding. */
  resource?: string;
}

/**
 * The findings a valid schema can still earn.
 *
 * Everything here parses. The list is deliberately about what happens next: what
 * the Schema Registry will refuse, what stops the schema from ever evolving, and
 * what decodes into the wrong thing without an error.
 */
export const lintAvroSchema = (
  parse: AvroParse,
  options: LintOptions = {},
): Finding[] => {
  const { schema, registry, named } = parse;
  const findings: Finding[] = [];
  const root = options.resource ?? (schema.kind === "record" ? schema.fullname : typeLabel(schema, registry));

  // --- defaults ------------------------------------------------------------

  const noDefault: string[] = [];

  for (const type of named) {
    if (type.kind !== "record") continue;
    for (const field of type.fields) {
      const resource = `${type.fullname}.${field.name}`;

      if (field.hasDefault) {
        const reason = checkDefault(field.type, field.default, registry);
        if (reason !== null) {
          findings.push({
            id: "AVRO_BAD_DEFAULT",
            severity: "critical",
            lens: "validity",
            title: `The default on ${resource} does not match its type`,
            resource,
            detail: `The field is ${typeLabel(field.type, registry)} and the default ${reason}. Avro's Java parser validates defaults by default since 1.9, so this schema is accepted by an older toolchain and rejected by a current one, which is how it reaches production before failing.`,
            fix:
              field.type.kind === "union"
                ? `Either move ${typeLabel(field.type.branches[0], registry)} out of first place, or change the default to match it. For an optional field the shape is ["null", ...] with a default of null.`
                : "Change the default to a value of that type, or remove it.",
          });
        }
      } else {
        noDefault.push(resource);
      }

      // Null in second place parses and is legal. What it costs is the ability
      // to be optional, because a union default corresponds to the first branch
      // only. Reported at all only when the field does not already carry a
      // usable default, since one that does can be added to a schema later and
      // the ordering is then a code-generation preference rather than a problem.
      const branch = optionalBranch(field.type);
      if (branch !== null && field.type.kind === "union") {
        const nullFirst = field.type.branches[0].kind === "primitive" && field.type.branches[0].type === "null";
        const hasNullDefault = field.hasDefault && field.default === null;
        if (!nullFirst && !hasNullDefault) {
          findings.push({
            id: "AVRO_NULL_NOT_FIRST",
            severity: field.hasDefault ? "low" : "medium",
            lens: "validity",
            title: `${resource} is a nullable union with null in second place`,
            resource,
            detail:
              "A union default corresponds to the first branch, so with null second this field cannot take a default of null and therefore cannot be optional. Several code generators also key their nullable handling on null being first.",
            fix: `Write the union as ["null", ${typeLabel(branch, registry)}] and give the field a default of null.`,
          });
        }
      }
    }
  }

  // One finding for the whole schema rather than one per field, and `info`
  // rather than a warning. Fields without defaults are entirely normal in a
  // first version: the cost only lands when somebody adds the field to a schema
  // that is already registered, and the compatibility checker is where that
  // becomes an error with a severity. A per-field warning here would put a wall
  // of orange on every correct schema anyone pastes, which is the false-positive
  // problem this site exists to be an alternative to.
  if (noDefault.length > 0) {
    findings.push({
      id: "AVRO_NO_DEFAULT",
      severity: "info",
      lens: "reliability",
      title: `${noDefault.length} field${noDefault.length === 1 ? " has" : "s have"} no default`,
      resource: noDefault[0],
      detail: `A reader fills a field the writer did not have from that field's default, so a field without one cannot be added to a schema that is already in use: under the registry's default BACKWARD policy the new version is rejected. That is fine for a first version and worth knowing before the second. ${noDefault.slice(0, 6).join(", ")}${noDefault.length > 6 ? `, and ${noDefault.length - 6} more` : ""}.`,
      fix: 'Nothing to change today. When adding a field to a registered schema, give it a default, and for an optional field use ["null", ...] with a default of null.',
    });
  }

  // --- enums ---------------------------------------------------------------

  for (const type of named) {
    if (type.kind !== "enum") continue;
    if (type.default === null) {
      findings.push({
        id: "AVRO_ENUM_NO_DEFAULT",
        severity: "medium",
        lens: "reliability",
        title: `The enum ${type.fullname} has no default symbol`,
        resource: type.fullname,
        detail:
          "Adding a symbol is then a forward-incompatible change: a consumer still on the old schema meets a value it has no symbol for and the deserializer throws, rather than falling back. The enum default was added in Avro 1.9 for exactly this, and it is only useful if it is there before the new symbol is.",
        fix: `Add "default": "${type.symbols[0] ?? "UNKNOWN"}" to the enum, or use a string field if the set of values is genuinely open.`,
      });
    }
  }

  // --- logical types -------------------------------------------------------

  const checkLogical = (logical: LogicalType | null, base: string, resource: string, path: string) => {
    if (logical === null) return;
    const allowed = LOGICAL_BASE[logical.name];
    if (allowed === undefined) {
      findings.push({
        id: "AVRO_UNKNOWN_LOGICAL",
        severity: "low",
        lens: "validity",
        title: `"${logical.name}" is not a logical type Avro defines`,
        resource,
        detail:
          "Avro ignores a logical type it does not recognise and uses the underlying type, silently. That is the specified behaviour rather than a bug, so a typo here produces data that reads back as a plain number or string with nothing reported at any stage.",
        fix: `Use one of ${Object.keys(LOGICAL_BASE).join(", ")}, or accept that this annotation is documentation only. Path ${path}.`,
      });
      return;
    }
    if (!allowed.includes(base)) {
      findings.push({
        id: "AVRO_LOGICAL_MISMATCH",
        severity: "high",
        lens: "validity",
        title: `logicalType "${logical.name}" is on a ${base}, and it annotates ${allowed.join(" or ")}`,
        resource,
        detail:
          "An invalid logical type is ignored rather than rejected, so the value round-trips as the underlying type and every consumer that expected a date or a timestamp gets a plain number. The most common instance is timestamp-millis on an int, which also overflows in 1970 plus 24 days.",
        fix: `Change the underlying type to ${allowed.join(" or ")}. Path ${path}.`,
      });
      return;
    }
    if (logical.name === "decimal") {
      const precision = logical.precision;
      const scale = logical.scale ?? 0;
      if (typeof precision !== "number" || !Number.isInteger(precision) || precision <= 0) {
        findings.push({
          id: "AVRO_DECIMAL_PRECISION",
          severity: "high",
          lens: "validity",
          title: `The decimal at ${resource} has no valid precision`,
          resource,
          detail:
            "precision is required and must be a positive integer. Without it the logical type is invalid, and an invalid logical type is ignored, so the field silently becomes raw bytes.",
          fix: `Add "precision" as the total number of digits, and "scale" as the digits after the point. Path ${path}.`,
        });
      } else if (scale > precision) {
        findings.push({
          id: "AVRO_DECIMAL_SCALE",
          severity: "high",
          lens: "validity",
          title: `The decimal at ${resource} has scale ${scale} above precision ${precision}`,
          resource,
          detail: "The specification requires 0 <= scale <= precision, so this annotation is invalid and is therefore ignored.",
          fix: `Set scale to at most ${precision}. Path ${path}.`,
        });
      }
    }
  };

  const seenNodes = new Set<AvroSchema>();
  const walk = (node: AvroSchema, resource: string) => {
    if (seenNodes.has(node)) return;
    seenNodes.add(node);
    switch (node.kind) {
      case "primitive":
        checkLogical(node.logicalType, node.type, resource, node.path || "/");
        return;
      case "fixed":
        checkLogical(node.logicalType, "fixed", node.fullname, node.path || "/");
        if (node.logicalType?.name === "duration" && node.size !== 12) {
          findings.push({
            id: "AVRO_DURATION_SIZE",
            severity: "high",
            lens: "validity",
            title: `The duration logical type needs a fixed of exactly 12 bytes, and ${node.fullname} is ${node.size}`,
            resource: node.fullname,
            detail: "A duration is three little-endian unsigned 32-bit counts: months, days and milliseconds. At any other size the annotation is invalid and is ignored.",
            fix: 'Set "size": 12.',
          });
        }
        return;
      case "array":
        walk(node.items, resource);
        return;
      case "map":
        walk(node.values, resource);
        return;
      case "union":
        for (const branch of node.branches) walk(branch, resource);
        return;
      case "record":
        for (const field of node.fields) walk(field.type, `${node.fullname}.${field.name}`);
        return;
      case "enum":
      case "ref":
        return;
    }
  };
  walk(schema, root);
  for (const type of named) walk(type, type.fullname);

  // --- namespaces and naming ----------------------------------------------

  const topLevel = deref(schema, registry);
  if (
    (topLevel.kind === "record" || topLevel.kind === "enum" || topLevel.kind === "fixed") &&
    namespaceOf(topLevel.fullname) === ""
  ) {
    findings.push({
      id: "AVRO_NO_NAMESPACE",
      severity: "low",
      lens: "reliability",
      title: `${topLevel.fullname} has no namespace`,
      resource: topLevel.fullname,
      detail:
        "A name in the null namespace collides with every other schema that picked the same word, and generated Java classes land in the default package, which cannot be imported from a named one. It is also unfixable later: adding a namespace changes the fullname, and a fullname change is a rename that breaks compatibility unless an alias carries it.",
      fix: 'Add "namespace": "com.example.orders" now rather than later, and add the old name to "aliases" if the schema is already registered.',
    });
  }

  // --- shape ---------------------------------------------------------------

  if (topLevel.kind !== "record") {
    findings.push({
      id: "AVRO_NOT_A_RECORD",
      severity: "info",
      lens: "validity",
      title: `The top level of this schema is ${typeLabel(topLevel, registry)} rather than a record`,
      resource: root,
      detail:
        "That is legal Avro and it works with the Schema Registry, but a non-record top level cannot gain a field later: every evolution has to replace the whole type, and there is nowhere to put a default. Almost every schema that has to change is a record for this reason.",
      fix: "Wrap the value in a record with one field if this is going on a topic that will outlive the current version.",
    });
  }

  const unions = named
    .filter((type): type is RecordSchema => type.kind === "record")
    .flatMap((type) =>
      type.fields
        .filter((field) => field.type.kind === "union" && field.type.branches.length > 2)
        .map((field) => `${type.fullname}.${field.name}`),
    );
  if (unions.length > 0) {
    findings.push({
      id: "AVRO_WIDE_UNION",
      severity: "info",
      lens: "reliability",
      title: `${unions.length} field${unions.length === 1 ? " is" : "s are"} a union of more than two branches`,
      resource: unions[0],
      detail: `A wide union is encoded as a branch index followed by the value, so it works, but it is a tagged type in a format that has no other tagging: every consumer has to switch on the branch, and adding a branch renumbers nothing but does change compatibility in both directions. ${unions.slice(0, 4).join(", ")}${unions.length > 4 ? `, and ${unions.length - 4} more` : ""}.`,
      fix: "Nothing to change if the union is deliberate. Consider a record with optional fields, or an enum plus a payload, when the branches are variants of one thing.",
    });
  }

  return findings;
};
