// Avro schema resolution, Confluent's compatibility levels, and the structural
// diff. Two jobs in one module because both are "these two schemas, compared",
// and the tools that use them cross-link to each other.
//
// ## Why this is written by hand
//
// `avsc` does not implement any of it. Reader and writer resolution, default
// substitution, enum defaults, union widening and type promotion are Avro's
// own rules, and the Confluent Schema Registry checks a proposed schema by
// running Avro Java's `SchemaCompatibility.checkReaderWriterCompatibility`.
// This file is that algorithm, written from the specification's Schema
// Resolution section and from the incompatibility kinds Avro reports, so the
// answer here is the answer the registry gives rather than an approximation of
// it.
//
// ## The direction, which is where everybody goes wrong
//
// BACKWARD means **the new schema can read data written with the old one**, so
// the new schema is the reader and the old one is the writer. FORWARD is the
// other way round. The words describe what the consumer can do, not what the
// producer did, and reading them the other way inverts every conclusion. It is
// also the default: a registry with no compatibility set is BACKWARD, so the
// case people meet first is "can my new consumer read the old records".
//
// ## Two rules that surprise people, both faithfully reproduced
//
// **Names are matched on the short name.** Avro's own checker compares
// `getName()`, which is the name without the namespace, and then falls back to
// the reader's aliases. So moving a record from `com.acme.v1` to `com.acme.v2`
// is *compatible* as far as the registry is concerned, while every generated
// class, every fingerprint and every consumer that pins a fullname disagrees.
// That is reported here as a finding beside a passing verdict rather than being
// quietly folded into either answer.
//
// **A reader field with no default is the whole of backward compatibility.**
// Adding a field to a schema is safe if and only if the field has a default,
// because that default is what the reader substitutes for data written before
// the field existed. Nothing else about the change matters.

import {
  deref,
  namespaceOf,
  shortNameOf,
  typeLabel,
  type AvroField,
  type AvroParse,
  type AvroSchema,
  type SchemaRegistry,
} from "./avro-schema";

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export type IncompatibilityType =
  | "NAME_MISMATCH"
  | "FIXED_SIZE_MISMATCH"
  | "MISSING_ENUM_SYMBOLS"
  | "READER_FIELD_MISSING_DEFAULT_VALUE"
  | "TYPE_MISMATCH"
  | "MISSING_UNION_BRANCH";

export interface Incompatibility {
  type: IncompatibilityType;
  /** Location in the reader schema, in Avro's own `/fields/2/type` form. */
  path: string;
  reader: string;
  writer: string;
  detail: string;
}

interface Side {
  schema: AvroSchema;
  registry: SchemaRegistry;
}

/**
 * The promotions Avro performs when the reader's type differs from the
 * writer's. Read as "a reader of X can read data written as any of these".
 *
 * Widening only, and in one direction: a long reader reads int data, and an int
 * reader does **not** read long data. The string and bytes pair is the odd one,
 * and it goes both ways because they have the same encoding.
 */
const PROMOTIONS: Record<string, string[]> = {
  int: ["int"],
  long: ["int", "long"],
  float: ["int", "long", "float"],
  double: ["int", "long", "float", "double"],
  bytes: ["bytes", "string"],
  string: ["string", "bytes"],
};

/**
 * Avro's name comparison, which is the short name plus the reader's aliases.
 *
 * Reproduced rather than corrected. Comparing fullnames would be defensible and
 * would disagree with the registry, and a tool that disagrees with the thing it
 * predicts is worse than one that reports the surprise.
 */
const namesMatch = (reader: AvroSchema, writer: AvroSchema): boolean => {
  const readerName = reader.kind === "record" || reader.kind === "enum" || reader.kind === "fixed" ? reader.fullname : "";
  const writerName = writer.kind === "record" || writer.kind === "enum" || writer.kind === "fixed" ? writer.fullname : "";
  if (readerName === "" || writerName === "") return false;
  if (shortNameOf(readerName) === shortNameOf(writerName)) return true;
  const aliases = reader.kind === "record" || reader.kind === "enum" || reader.kind === "fixed" ? reader.aliases : [];
  return aliases.includes(writerName);
};

/** Find the writer field a reader field reads, by name and then by the reader's aliases. */
const writerFieldFor = (
  readerField: AvroField,
  writerFields: AvroField[],
): AvroField | undefined =>
  writerFields.find((field) => field.name === readerField.name) ??
  writerFields.find((field) => readerField.aliases.includes(field.name));

/**
 * Can a reader on `reader` read data written with `writer`?
 *
 * Returns every incompatibility rather than the first, because a schema change
 * usually breaks in more than one place and fixing them one round trip at a
 * time is the experience this page exists to replace.
 */
export const checkReaderWriter = (reader: Side, writer: Side): Incompatibility[] => {
  const found = resolve(reader, writer, new Set());
  // A type pair reachable by two routes is walked twice and would otherwise be
  // reported twice. The path is part of the identity here because two different
  // fields with the same problem are two findings.
  const seen = new Set<string>();
  return found.filter((item) => {
    const key = `${item.type}|${item.path}|${item.reader}|${item.writer}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * The resolution walk.
 *
 * `assuming` is the set of reader and writer pairs currently being proved, and
 * it is the cycle guard: a recursive schema reaches the same pair again, and
 * the answer is to assume it resolves, which is the standard reading of a
 * recursive type and what Avro's own checker does. Two details make it correct
 * rather than merely terminating.
 *
 * **The path is not part of the key.** It was, in the first version, and a
 * recursive schema then produced a new key at every level, so the guard never
 * fired and the walk ran until the stack gave out.
 *
 * **The entry is removed on the way out.** The set describes what is on the
 * stack, not what has been seen, so a pair reached twice by different routes is
 * genuinely checked twice rather than assumed from a previous visit. It is also
 * why a union branch trial can share the same set: the ancestors are still on
 * the stack while the trial runs, and the trial's own failures never reach it.
 */
const resolve = (reader: Side, writer: Side, assuming: Set<string>): Incompatibility[] => {
  const found: Incompatibility[] = [];

  const walk = (readerNode: AvroSchema, writerNode: AvroSchema, path: string): void => {
    const r = deref(readerNode, reader.registry);
    const w = deref(writerNode, writer.registry);

    const key = `${typeLabel(r)}|${typeLabel(w)}`;
    if (assuming.has(key)) return;
    assuming.add(key);
    try {
      walkPair(r, w, path);
    } finally {
      assuming.delete(key);
    }
  };

  const walkPair = (r: AvroSchema, w: AvroSchema, path: string): void => {
    const mismatch = (type: IncompatibilityType, detail: string) => {
      found.push({ type, path: path === "" ? "/" : path, reader: typeLabel(r, reader.registry), writer: typeLabel(w, writer.registry), detail });
    };

    // Both unions: every writer branch has to be readable by the reader union.
    if (r.kind === "union" && w.kind === "union") {
      w.branches.forEach((branch, index) => walkAgainstReaderUnion(r, branch, `${path}/${index}`));
      return;
    }

    // Writer is a union and the reader is not. Every branch the writer might
    // have written has to be readable, because the reader cannot know which.
    if (w.kind === "union") {
      w.branches.forEach((branch, index) => walk(r, branch, `${path}/${index}`));
      return;
    }

    // Reader is a union and the writer is not: one branch has to accept it.
    if (r.kind === "union") {
      walkAgainstReaderUnion(r, w, path);
      return;
    }

    if (r.kind !== w.kind) {
      // Promotion is the only way two different kinds are compatible, and it
      // only exists between primitives.
      if (r.kind === "primitive" && w.kind === "primitive" && (PROMOTIONS[r.type] ?? []).includes(w.type)) return;
      mismatch(
        "TYPE_MISMATCH",
        `The reader expects ${typeLabel(r, reader.registry)} and the writer wrote ${typeLabel(w, writer.registry)}. Avro promotes int to long, float or double, long to float or double, float to double, and string to bytes and back, and nothing else.`,
      );
      return;
    }

    switch (r.kind) {
      case "primitive": {
        if (w.kind !== "primitive") return;
        if (r.type === w.type) return;
        if ((PROMOTIONS[r.type] ?? []).includes(w.type)) return;
        mismatch(
          "TYPE_MISMATCH",
          `A reader of ${r.type} cannot read ${w.type}. Promotion is widening only: int to long works and long to int does not.`,
        );
        return;
      }

      case "array":
        if (w.kind === "array") walk(r.items, w.items, `${path}/items`);
        return;

      case "map":
        if (w.kind === "map") walk(r.values, w.values, `${path}/values`);
        return;

      case "fixed": {
        if (w.kind !== "fixed") return;
        if (!namesMatch(r, w)) {
          mismatch("NAME_MISMATCH", `The reader's fixed is ${r.fullname} and the writer's is ${w.fullname}.`);
          return;
        }
        if (r.size !== w.size) {
          mismatch(
            "FIXED_SIZE_MISMATCH",
            `The reader's ${r.fullname} is ${r.size} bytes and the writer's is ${w.size}. A fixed has no length on the wire, so the size is not negotiable.`,
          );
        }
        return;
      }

      case "enum": {
        if (w.kind !== "enum") return;
        if (!namesMatch(r, w)) {
          mismatch("NAME_MISMATCH", `The reader's enum is ${r.fullname} and the writer's is ${w.fullname}.`);
          return;
        }
        const missing = w.symbols.filter((symbol) => !r.symbols.includes(symbol));
        if (missing.length > 0 && r.default === null) {
          mismatch(
            "MISSING_ENUM_SYMBOLS",
            `The writer can produce ${missing.join(", ")}, which the reader's ${r.fullname} has no symbol for and no default to fall back on. An enum default has to be added before the symbol is, not after: it is the reader's escape hatch and the reader is the older schema here.`,
          );
        }
        return;
      }

      case "record": {
        if (w.kind !== "record") return;
        if (!namesMatch(r, w)) {
          mismatch(
            "NAME_MISMATCH",
            `The reader's record is ${r.fullname} and the writer's is ${w.fullname}. Avro matches on the short name, so these differ in more than the namespace.`,
          );
          return;
        }
        r.fields.forEach((readerField, index) => {
          const writerField = writerFieldFor(readerField, w.fields);
          const fieldPath = `${path}/fields/${index}`;
          if (writerField === undefined) {
            if (!readerField.hasDefault) {
              found.push({
                type: "READER_FIELD_MISSING_DEFAULT_VALUE",
                path: fieldPath,
                reader: `${r.fullname}.${readerField.name}`,
                writer: w.fullname,
                detail: `The reader expects "${readerField.name}" and the writer never wrote it, so the reader has to substitute something and there is no default to substitute. This is the whole of backward compatibility: a field added without a default cannot be read from older data.`,
              });
            }
            return;
          }
          walk(readerField.type, writerField.type, `${fieldPath}/type`);
        });
        return;
      }

      default:
        return;
    }
  };

  /**
   * One writer schema against a reader union: any branch that accepts it.
   *
   * Each branch is tried through a fresh top-level check rather than through
   * `walk`, because a branch that does not match must leave no trace. Recording
   * the failures of the branches that were merely the wrong ones would report
   * every union as broken in several ways at once.
   */
  const walkAgainstReaderUnion = (readerUnion: AvroSchema, writerNode: AvroSchema, path: string): void => {
    if (readerUnion.kind !== "union") return;
    for (const branch of readerUnion.branches) {
      const trial = resolve(
        { schema: branch, registry: reader.registry },
        { schema: writerNode, registry: writer.registry },
        assuming,
      );
      if (trial.length === 0) return;
    }
    const w = deref(writerNode, writer.registry);
    found.push({
      type: "MISSING_UNION_BRANCH",
      path: path === "" ? "/" : path,
      reader: typeLabel(readerUnion, reader.registry),
      writer: typeLabel(w, writer.registry),
      detail: `The writer can produce ${typeLabel(w, writer.registry)} and no branch of the reader's union accepts it. Removing a branch from a union is a backward-incompatible change for exactly this reason, and it is easy to miss because the field still exists and still has a plausible type.`,
    });
  };

  walk(reader.schema, writer.schema, "");
  return found;
};

// ---------------------------------------------------------------------------
// Confluent's compatibility levels
// ---------------------------------------------------------------------------

export type CompatMode =
  | "BACKWARD"
  | "BACKWARD_TRANSITIVE"
  | "FORWARD"
  | "FORWARD_TRANSITIVE"
  | "FULL"
  | "FULL_TRANSITIVE"
  | "NONE";

export const COMPAT_MODES: CompatMode[] = [
  "BACKWARD",
  "BACKWARD_TRANSITIVE",
  "FORWARD",
  "FORWARD_TRANSITIVE",
  "FULL",
  "FULL_TRANSITIVE",
  "NONE",
];

export const MODE_MEANING: Record<CompatMode, string> = {
  BACKWARD: "A consumer using the new schema can read data written with the latest registered one. This is the registry's default when nothing is set.",
  BACKWARD_TRANSITIVE: "A consumer using the new schema can read data written with every registered version, not only the latest.",
  FORWARD: "A consumer still using the latest registered schema can read data written with the new one.",
  FORWARD_TRANSITIVE: "A consumer using any registered version can read data written with the new one.",
  FULL: "Both directions, against the latest registered version.",
  FULL_TRANSITIVE: "Both directions, against every registered version.",
  NONE: "Nothing is checked. Any schema is accepted, and it is on you to know which consumers break.",
};

const isTransitive = (mode: CompatMode): boolean => mode.endsWith("_TRANSITIVE");
const checksBackward = (mode: CompatMode): boolean => mode.startsWith("BACKWARD") || mode.startsWith("FULL");
const checksForward = (mode: CompatMode): boolean => mode.startsWith("FORWARD") || mode.startsWith("FULL");

export interface DirectionResult {
  direction: "backward" | "forward";
  /** Which registered version this was checked against, 1-based and oldest first. */
  version: number;
  /** What the direction means in this instance, in one line. */
  question: string;
  incompatibilities: Incompatibility[];
}

export interface CompatibilityReport {
  mode: CompatMode;
  compatible: boolean;
  results: DirectionResult[];
  /** Versions actually checked, which is one for a non-transitive mode. */
  versionsChecked: number;
}

/**
 * Check a proposed schema against the registered versions, oldest first.
 *
 * A non-transitive mode checks the latest version only, which is the
 * registry's behaviour and the reason a chain of individually backward
 * compatible changes can still leave version 1 unreadable.
 */
export const checkCompatibility = (
  registered: AvroParse[],
  proposed: AvroParse,
  mode: CompatMode,
): CompatibilityReport => {
  if (mode === "NONE" || registered.length === 0) {
    return { mode, compatible: true, results: [], versionsChecked: 0 };
  }

  const against = isTransitive(mode) ? registered : [registered[registered.length - 1]];
  const offset = isTransitive(mode) ? 0 : registered.length - 1;
  const results: DirectionResult[] = [];

  against.forEach((old, index) => {
    const version = offset + index + 1;
    const oldSide: Side = { schema: old.schema, registry: old.registry };
    const newSide: Side = { schema: proposed.schema, registry: proposed.registry };

    if (checksBackward(mode)) {
      results.push({
        direction: "backward",
        version,
        question: `Can a consumer on the new schema read data written with version ${version}?`,
        // Backward: the new schema is the reader.
        incompatibilities: checkReaderWriter(newSide, oldSide),
      });
    }
    if (checksForward(mode)) {
      results.push({
        direction: "forward",
        version,
        question: `Can a consumer still on version ${version} read data written with the new schema?`,
        // Forward: the old schema is the reader.
        incompatibilities: checkReaderWriter(oldSide, newSide),
      });
    }
  });

  return {
    mode,
    compatible: results.every((result) => result.incompatibilities.length === 0),
    results,
    versionsChecked: against.length,
  };
};

// ---------------------------------------------------------------------------
// The structural diff
// ---------------------------------------------------------------------------

export type ChangeImpact =
  | "breaks-backward"
  | "breaks-forward"
  | "breaks-both"
  | "safe"
  | "cosmetic";

export interface SchemaChange {
  id: string;
  path: string;
  impact: ChangeImpact;
  summary: string;
  detail: string;
}

/**
 * What changed, field by field.
 *
 * A different question from compatibility and deliberately a different
 * traversal: this one pairs by name from both sides, so a removed field is
 * visible, and a compatibility check is reader-driven, so a removed field is
 * simply never looked for. The impact on each row is stated from the resolution
 * rules above rather than guessed, and the compatibility checker remains the
 * authority on the verdict.
 */
export const diffSchemas = (before: AvroParse, after: AvroParse): SchemaChange[] => {
  const changes: SchemaChange[] = [];
  // Keyed on the pair of types and deliberately not on the path. Including the
  // path made a recursive schema produce a fresh key at every level, so the
  // guard never fired. Leaving it out also means a named type used in three
  // places is diffed once, reported at the first path it was reached by, which
  // is what somebody reading a list of changes wants.
  const visited = new Set<string>();

  const walk = (a: AvroSchema, b: AvroSchema, path: string): void => {
    const from = deref(a, before.registry);
    const to = deref(b, after.registry);

    const key = `${typeLabel(from)}|${typeLabel(to)}`;
    if (visited.has(key)) return;
    visited.add(key);

    if (from.kind !== to.kind) {
      changes.push({
        id: "TYPE_CHANGED",
        path,
        impact: "breaks-both",
        summary: `${path || "the schema"} changed from ${typeLabel(from, before.registry)} to ${typeLabel(to, after.registry)}`,
        detail:
          "A change of kind is not a promotion, so neither direction resolves. If both shapes have to be readable, the field's type has to become a union of the two for a version, and the union has to be registered before either side switches.",
      });
      return;
    }

    switch (from.kind) {
      case "primitive": {
        if (to.kind !== "primitive") return;
        if (from.type !== to.type) {
          const widened = (PROMOTIONS[to.type] ?? []).includes(from.type);
          const narrowed = (PROMOTIONS[from.type] ?? []).includes(to.type);
          changes.push({
            id: "PRIMITIVE_CHANGED",
            path,
            impact: widened && narrowed ? "safe" : widened ? "breaks-forward" : narrowed ? "breaks-backward" : "breaks-both",
            summary: `${path || "the schema"} changed from ${from.type} to ${to.type}`,
            detail: widened
              ? `A reader of ${to.type} can read ${from.type} data, so this is safe backward. It is not safe forward: a consumer still on ${from.type} cannot read what the new writer produces.`
              : narrowed
                ? `A reader of ${from.type} can read ${to.type} data, so old consumers keep working. A new consumer cannot read the old data, which is what BACKWARD checks.`
                : `Avro promotes int to long, float or double, long to float or double, float to double, and string to bytes and back. ${from.type} to ${to.type} is not one of those.`,
          });
        }
        const fromLogical = from.logicalType?.name ?? null;
        const toLogical = to.logicalType?.name ?? null;
        if (fromLogical !== toLogical) {
          changes.push({
            id: "LOGICAL_TYPE_CHANGED",
            path,
            impact: "cosmetic",
            summary: `${path || "the schema"} changed logical type from ${fromLogical ?? "none"} to ${toLogical ?? "none"}`,
            detail:
              "A logical type is an annotation on the underlying type, so the bytes are identical and Avro's compatibility check does not look at it. Everything that reads the annotation, which is every code generator and every consumer that maps it to a date type, changes behaviour without any of this being reported as a change.",
          });
        }
        return;
      }

      case "array":
        if (to.kind === "array") walk(from.items, to.items, `${path}[]`);
        return;

      case "map":
        if (to.kind === "map") walk(from.values, to.values, `${path}.*`);
        return;

      case "fixed": {
        if (to.kind !== "fixed") return;
        if (from.size !== to.size) {
          changes.push({
            id: "FIXED_SIZE_CHANGED",
            path,
            impact: "breaks-both",
            summary: `${from.fullname} changed size from ${from.size} to ${to.size} bytes`,
            detail: "A fixed carries no length on the wire, so a reader takes exactly the number of bytes its own schema says. A size change misaligns everything after it in the record rather than failing.",
          });
        }
        nameChange(from.fullname, to.fullname, path, to.aliases);
        return;
      }

      case "enum": {
        if (to.kind !== "enum") return;
        nameChange(from.fullname, to.fullname, path, to.aliases);
        const added = to.symbols.filter((symbol) => !from.symbols.includes(symbol));
        const removed = from.symbols.filter((symbol) => !to.symbols.includes(symbol));
        if (added.length > 0) {
          changes.push({
            id: "ENUM_SYMBOL_ADDED",
            path,
            impact: from.default === null ? "breaks-forward" : "safe",
            summary: `${from.fullname} gained ${added.join(", ")}`,
            detail:
              from.default === null
                ? "A consumer on the old schema meets a symbol it has no name for and the deserializer throws. It has no default to fall back on, and adding one now does not help those consumers: the default has to be in the schema they are already using."
                : `Old consumers fall back to ${from.default}, which is what an enum default is for.`,
          });
        }
        if (removed.length > 0) {
          changes.push({
            id: "ENUM_SYMBOL_REMOVED",
            path,
            impact: to.default === null ? "breaks-backward" : "safe",
            summary: `${from.fullname} lost ${removed.join(", ")}`,
            detail:
              to.default === null
                ? "Data already written can carry the removed symbol, and a reader on the new schema has no symbol for it and no default. The old records do not stop existing when the symbol does."
                : `A reader on the new schema falls back to ${to.default} for the removed symbols.`,
          });
        }
        if (from.default !== to.default) {
          changes.push({
            id: "ENUM_DEFAULT_CHANGED",
            path,
            impact: "safe",
            summary: `${from.fullname} default changed from ${from.default ?? "none"} to ${to.default ?? "none"}`,
            detail: "The enum default only affects what a reader does with a symbol it does not know, so it changes nothing about existing data and everything about what happens when the next symbol is added.",
          });
        }
        return;
      }

      case "record": {
        if (to.kind !== "record") return;
        nameChange(from.fullname, to.fullname, path, to.aliases);

        const fromNames = new Set(from.fields.map((field) => field.name));
        const toNames = new Set(to.fields.map((field) => field.name));

        for (const field of to.fields) {
          const fieldPath = path === "" ? field.name : `${path}.${field.name}`;
          const old = from.fields.find(
            (candidate) => candidate.name === field.name || field.aliases.includes(candidate.name),
          );
          if (old === undefined) {
            changes.push({
              id: "FIELD_ADDED",
              path: fieldPath,
              impact: field.hasDefault ? "safe" : "breaks-backward",
              summary: `${fieldPath} was added${field.hasDefault ? " with a default" : " with no default"}`,
              detail: field.hasDefault
                ? "A reader on the new schema substitutes the default when the writer did not have the field, so old data still reads. Old consumers ignore the new field, so this direction is safe too."
                : "A reader on the new schema has nothing to substitute for data written before the field existed, so it cannot read any of it. This is the single most common reason the registry rejects a version, and adding a default is the whole fix.",
            });
            continue;
          }
          if (old.name !== field.name) {
            changes.push({
              id: "FIELD_RENAMED",
              path: fieldPath,
              impact: "safe",
              summary: `${old.name} was renamed to ${field.name}, carried by an alias`,
              detail: "The reader's alias is what makes a rename resolvable: it tells a reader which writer field to take the value from. Without the alias this is a removal and an addition.",
            });
          }
          if (old.hasDefault !== field.hasDefault || JSON.stringify(old.default ?? null) !== JSON.stringify(field.default ?? null)) {
            changes.push({
              id: "FIELD_DEFAULT_CHANGED",
              path: fieldPath,
              impact: field.hasDefault ? "safe" : "breaks-backward",
              summary: `${fieldPath} default changed from ${old.hasDefault ? JSON.stringify(old.default) : "none"} to ${field.hasDefault ? JSON.stringify(field.default) : "none"}`,
              detail: field.hasDefault
                ? "A default is only used when the writer did not write the field, so changing it cannot corrupt existing data. It does change what older records appear to contain when read with the new schema, which is a data change without a data migration."
                : "Removing a default makes the field unreadable from any data written without it, which is every record from before it was added.",
            });
          }
          if ((old.doc ?? "") !== (field.doc ?? "")) {
            changes.push({
              id: "FIELD_DOC_CHANGED",
              path: fieldPath,
              impact: "cosmetic",
              summary: `${fieldPath} documentation changed`,
              detail: "Documentation is not part of the canonical form and not part of compatibility, so the fingerprint does not move either.",
            });
          }
          walk(old.type, field.type, fieldPath);
        }

        for (const field of from.fields) {
          if (toNames.has(field.name)) continue;
          const renamed = to.fields.some((candidate) => candidate.aliases.includes(field.name));
          if (renamed) continue;
          const fieldPath = path === "" ? field.name : `${path}.${field.name}`;
          changes.push({
            id: "FIELD_REMOVED",
            path: fieldPath,
            impact: field.hasDefault ? "safe" : "breaks-forward",
            summary: `${fieldPath} was removed`,
            detail: field.hasDefault
              ? "A consumer still on the old schema substitutes that field's default for records written without it, so removing a field that has a default is safe in both directions."
              : "A consumer still on the old schema expects this field, and the new writer does not write it. With no default there is nothing to substitute, so those consumers fail on the first new record.",
          });
        }

        // Field order is part of the binary layout, but resolution is by name,
        // so reordering is genuinely free. Worth saying, because it looks
        // dangerous and is the one structural change that is not.
        const commonBefore = from.fields.filter((field) => toNames.has(field.name)).map((field) => field.name);
        const commonAfter = to.fields.filter((field) => fromNames.has(field.name)).map((field) => field.name);
        if (commonBefore.join(",") !== commonAfter.join(",")) {
          changes.push({
            id: "FIELD_ORDER_CHANGED",
            path,
            impact: "safe",
            summary: `the fields of ${from.fullname} were reordered`,
            detail: "Avro writes fields in schema order and resolves them by name, so a reader with a different order still finds each value. The encoded bytes differ and the meaning does not.",
          });
        }
        return;
      }

      case "union": {
        if (to.kind !== "union") return;
        const label = (schema: AvroSchema, registry: SchemaRegistry) => typeLabel(schema, registry);
        const fromLabels = from.branches.map((branch) => label(branch, before.registry));
        const toLabels = to.branches.map((branch) => label(branch, after.registry));
        const added = toLabels.filter((item) => !fromLabels.includes(item));
        const removed = fromLabels.filter((item) => !toLabels.includes(item));
        if (added.length > 0) {
          changes.push({
            id: "UNION_BRANCH_ADDED",
            path,
            impact: "breaks-forward",
            summary: `${path || "the union"} gained ${added.join(", ")}`,
            detail: "A consumer on the old schema has no branch for the new one, so it fails on any record that uses it. Adding a branch is safe backward and never safe forward.",
          });
        }
        if (removed.length > 0) {
          changes.push({
            id: "UNION_BRANCH_REMOVED",
            path,
            impact: "breaks-backward",
            summary: `${path || "the union"} lost ${removed.join(", ")}`,
            detail: "Data already written can carry the removed branch and a reader on the new schema has nowhere to put it. The field still exists and still looks reasonable, which is why this one is easy to miss in review.",
          });
        }
        // Pair the branches that survived, so a change inside one is reported.
        for (const branch of to.branches) {
          const match = from.branches.find((candidate) => label(candidate, before.registry) === label(branch, after.registry));
          if (match) walk(match, branch, path);
        }
        return;
      }

      default:
        return;
    }
  };

  const nameChange = (fromName: string, toName: string, path: string, aliases: string[]): void => {
    if (fromName === toName) return;
    const sameShort = shortNameOf(fromName) === shortNameOf(toName);
    const aliased = aliases.includes(fromName);
    changes.push({
      id: sameShort ? "NAMESPACE_CHANGED" : "TYPE_RENAMED",
      path,
      impact: sameShort || aliased ? "cosmetic" : "breaks-both",
      summary: sameShort
        ? `${fromName} moved to the namespace ${namespaceOf(toName) || "(none)"}`
        : `${fromName} was renamed to ${toName}${aliased ? ", carried by an alias" : ""}`,
      detail: sameShort
        ? "Avro's compatibility check compares the short name, so the registry accepts this and reports no incompatibility. Everything downstream disagrees: generated classes move package, the canonical form and therefore the fingerprint change, and any consumer pinning the fullname stops matching. It is a breaking change that passes the check."
        : aliased
          ? "The alias on the new schema tells a reader which writer type this used to be, which is what makes a rename resolvable at all."
          : "Avro matches types by short name and then by the reader's aliases. With neither matching, nothing resolves in either direction.",
    });
  };

  walk(before.schema, after.schema, "");
  return changes;
};

export const IMPACT_LABEL: Record<ChangeImpact, string> = {
  "breaks-backward": "Breaks BACKWARD",
  "breaks-forward": "Breaks FORWARD",
  "breaks-both": "Breaks both",
  safe: "Safe",
  cosmetic: "No wire effect",
};
