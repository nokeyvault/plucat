// Connect SMT predicates, evaluated against a record you describe.
//
// ## What a predicate actually does, and the two things everyone gets wrong
//
// A predicate does **not** filter records. It gates a single transform: when it
// does not match, that one transform is skipped and the record carries on
// through the rest of the chain unchanged. Filtering is what you get by gating
// the `Filter` transform with one, and that composition is the source of the
// two mistakes this page exists to catch:
//
//   1. **`negate` inverts the gate, not the predicate's meaning.**
//      `transforms.drop.predicate=isTombstone` with `negate=true` on a `Filter`
//      transform drops everything that is NOT a tombstone. Reading it as "drop
//      tombstones" is backwards, and the config reads that way in English.
//   2. **A predicate attached to nothing does nothing.** No error, no warning.
//      A chain that looks conditional runs unconditionally.
//
// ## The three predicates Kafka ships, and what each really tests
//
// There are exactly three in Apache Kafka, and all three are about the record's
// envelope rather than its contents:
//
//   - **`TopicNameMatches`** takes a Java regex in `pattern`, and it is a FULL
//     match, not a search. `orders` does not match the topic `orders-eu`.
//   - **`HasHeaderKey`** takes a header `name` and is true when a header with
//     that key is present, whatever its value, including an empty one.
//   - **`RecordIsTombstone`** is true when the record's VALUE is null. A null
//     key has nothing to do with it, and an empty value is not a tombstone.

import type { AnalysisResult, Finding } from "./findings";
import { parseProperties } from "./kafka-properties";

// ---------------------------------------------------------------------------
// The three predicates
// ---------------------------------------------------------------------------

export type PredicateType = "TopicNameMatches" | "HasHeaderKey" | "RecordIsTombstone";

export const PREDICATE_CLASSES: Record<string, PredicateType> = {
  "org.apache.kafka.connect.transforms.predicates.TopicNameMatches": "TopicNameMatches",
  "org.apache.kafka.connect.transforms.predicates.HasHeaderKey": "HasHeaderKey",
  "org.apache.kafka.connect.transforms.predicates.RecordIsTombstone": "RecordIsTombstone",
};

export interface PredicateSpec {
  alias: string;
  type: string;
  known?: PredicateType;
  settings: Map<string, string>;
  /** Transform aliases gating on this predicate, with their negate flag. */
  usedBy: Array<{ alias: string; negate: boolean }>;
}

export interface RecordSpec {
  topic: string;
  key: string;
  /** `null` written literally means a tombstone. */
  value: string;
  /** `name: value` per line. */
  headers: Array<[string, string]>;
}

export interface PredicateOutcome {
  alias: string;
  type: string;
  /** Whether the predicate itself matched. */
  matched: boolean;
  /** Why, in one line. */
  because: string;
  /** Per gated transform: does it run? */
  gates: Array<{ transform: string; negate: boolean; runs: boolean }>;
  error?: string;
}

// ---------------------------------------------------------------------------
// Parsing the record description
// ---------------------------------------------------------------------------

/**
 * A record, described in a tiny line format rather than as JSON.
 *
 * `topic:`, `key:`, `value:` and `header.<name>:` one per line. JSON was the
 * obvious alternative and is worse here: the value has to be able to be
 * literally `null` to describe a tombstone, and a JSON `null` and the string
 * `"null"` look identical once somebody hand-types it.
 */
export const parseRecordSpec = (source: string): RecordSpec => {
  const record: RecordSpec = { topic: "", key: "", value: "", headers: [] };

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;

    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "topic") record.topic = value;
    else if (key === "key") record.key = value;
    else if (key === "value") record.value = value;
    else if (key.startsWith("header.")) record.headers.push([line.slice(7, colon).trim(), value]);
  }

  return record;
};

/** The literal word `null`, which is the only way to describe a tombstone. */
const isNullLiteral = (value: string): boolean => value.trim().toLowerCase() === "null";

// ---------------------------------------------------------------------------
// Reading the predicate configuration
// ---------------------------------------------------------------------------

export const parsePredicateConfig = (source: string): PredicateSpec[] => {
  const doc = parseProperties(source);
  const values = new Map<string, string>();
  for (const [key, entry] of doc.effective) values.set(key, entry.value);

  const aliases = (values.get("predicates") ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => a !== "");

  const transformAliases = (values.get("transforms") ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter((a) => a !== "");

  const specs: PredicateSpec[] = [];

  for (const alias of aliases) {
    const prefix = `predicates.${alias}.`;
    const type = values.get(`${prefix}type`) ?? "";
    const settings = new Map<string, string>();
    for (const [key, value] of values) {
      if (!key.startsWith(prefix) || key === `${prefix}type`) continue;
      settings.set(key.slice(prefix.length), value);
    }

    const usedBy: Array<{ alias: string; negate: boolean }> = [];
    for (const transform of transformAliases) {
      if (values.get(`transforms.${transform}.predicate`) !== alias) continue;
      usedBy.push({
        alias: transform,
        negate: (values.get(`transforms.${transform}.negate`) ?? "false").toLowerCase() === "true",
      });
    }

    specs.push({
      alias,
      type,
      known: PREDICATE_CLASSES[type] ?? shortMatch(type),
      settings,
      usedBy,
    });
  }

  return specs;
};

/** Accept a bare class name too, since people paste `HasHeaderKey` alone. */
const shortMatch = (type: string): PredicateType | undefined => {
  const short = type.slice(type.lastIndexOf(".") + 1);
  return (Object.values(PREDICATE_CLASSES) as string[]).includes(short)
    ? (short as PredicateType)
    : undefined;
};

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/**
 * Java's `Pattern.matches`, which is a FULL match.
 *
 * This is the trap in `TopicNameMatches`: `orders` does not match the topic
 * `orders-eu`, because Java anchors the whole string. JavaScript's `test` does
 * not, so anchoring here is what makes the answer agree with Connect.
 */
export const javaFullMatch = (pattern: string, value: string): { matched: boolean; error?: string } => {
  try {
    // Anchored explicitly rather than with the `y` flag, so an alternation in
    // the pattern cannot escape the anchor: `a|b` anchored as `^(?:a|b)$`.
    const regex = new RegExp(`^(?:${pattern})$`);
    return { matched: regex.test(value) };
  } catch (error) {
    return { matched: false, error: `That is not a valid regular expression: ${String(error)}` };
  }
};

export const evaluatePredicate = (spec: PredicateSpec, record: RecordSpec): PredicateOutcome => {
  const base = { alias: spec.alias, type: spec.type, gates: [] as PredicateOutcome["gates"] };

  if (spec.known === undefined) {
    return {
      ...base,
      matched: false,
      because: "This predicate class is not one of the three Kafka ships, so it cannot be evaluated here.",
      error: "unknown predicate type",
      gates: spec.usedBy.map((u) => ({ transform: u.alias, negate: u.negate, runs: false })),
    };
  }

  let matched = false;
  let because = "";
  let error: string | undefined;

  if (spec.known === "TopicNameMatches") {
    const pattern = spec.settings.get("pattern") ?? "";
    if (pattern === "") {
      matched = false;
      because = "No `pattern` is set, and Connect rejects the config at startup.";
      error = "missing pattern";
    } else {
      const result = javaFullMatch(pattern, record.topic);
      matched = result.matched;
      error = result.error;
      because = result.error
        ? result.error
        : matched
          ? `\`${pattern}\` fully matches the topic \`${record.topic}\`.`
          : `\`${pattern}\` does not fully match \`${record.topic}\`. Java anchors the whole string, so a pattern has to cover the entire topic name.`;
    }
  } else if (spec.known === "HasHeaderKey") {
    const name = spec.settings.get("name") ?? "";
    if (name === "") {
      matched = false;
      because = "No `name` is set, and Connect rejects the config at startup.";
      error = "missing name";
    } else {
      matched = record.headers.some(([header]) => header === name);
      because = matched
        ? `A header named \`${name}\` is present. Its value is not looked at.`
        : `No header named \`${name}\`. Header names are case-sensitive.`;
    }
  } else {
    matched = isNullLiteral(record.value);
    because = matched
      ? "The record value is null, which is what a tombstone is."
      : record.value === ""
        ? "The record value is empty, which is NOT a tombstone. Only a null value is."
        : "The record value is not null.";
  }

  return {
    ...base,
    matched,
    because,
    error,
    gates: spec.usedBy.map((u) => ({
      transform: u.alias,
      negate: u.negate,
      // negate inverts the gate: the transform runs when the predicate does NOT
      // match. This one line is the whole reason the page exists.
      runs: u.negate ? !matched : matched,
    })),
  };
};

// ---------------------------------------------------------------------------
// The analyzer
// ---------------------------------------------------------------------------

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export interface PredicateInput {
  config: string;
  record: string;
}

export const analyzeSmtPredicates = (input: PredicateInput): AnalysisResult => {
  const specs = parsePredicateConfig(input.config);

  if (specs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No predicates found",
        detail:
          "This page needs a `predicates=` line naming at least one alias, plus a `predicates.<alias>.type`. Paste the predicate and transform parts of your connector config.",
      },
      findings: [],
    };
  }

  const record = parseRecordSpec(input.record);
  const findings: Finding[] = [];
  const outcomes = specs.map((spec) => evaluatePredicate(spec, record));

  if (record.topic === "") {
    findings.push(finding(
      "SMT001", "medium", "validity",
      "No topic given for the record",
      "(record)",
      "`TopicNameMatches` tests the topic name, so without one it can only ever report no match.",
      "Add a `topic:` line to the record description.",
    ));
  }

  for (const [i, outcome] of outcomes.entries()) {
    const spec = specs[i]!;

    if (spec.known === undefined) {
      findings.push(finding(
        "SMT002", "high", "validity",
        `\`${spec.alias}\` is not one of the three predicates Kafka ships`,
        spec.type || spec.alias,
        `Apache Kafka provides \`TopicNameMatches\`, \`HasHeaderKey\` and \`RecordIsTombstone\`. Anything else is a custom or third-party predicate, and this page cannot evaluate one it does not implement.`,
        "Check the class name, or evaluate this one against the connector itself.",
      ));
      continue;
    }

    if (outcome.error) {
      findings.push(finding(
        "SMT003", "critical", "validity",
        `\`${spec.alias}\` is misconfigured`,
        `predicates.${spec.alias}`,
        outcome.because,
        spec.known === "TopicNameMatches"
          ? `Set \`predicates.${spec.alias}.pattern\`.`
          : `Set \`predicates.${spec.alias}.name\`.`,
      ));
    }

    if (spec.usedBy.length === 0) {
      findings.push(finding(
        "SMT004", "high", "reliability",
        `\`${spec.alias}\` is defined and gates nothing`,
        `predicates.${spec.alias}`,
        "A predicate on its own has no effect at all. It only does something once a transform names it through `transforms.<alias>.predicate`, and Connect raises no error for an unused one.",
        `Attach it with \`transforms.<some-transform>.predicate=${spec.alias}\`, or remove it.`,
      ));
    }

    // The negate reading, spelled out because English gets it backwards.
    for (const gate of outcome.gates) {
      if (!gate.negate) continue;
      findings.push(finding(
        "SMT005", "info", "reliability",
        `\`${gate.transform}\` runs when \`${spec.alias}\` does NOT match`,
        `transforms.${gate.transform}`,
        `\`negate=true\` inverts the gate rather than the predicate. Read it as "run this transform unless the predicate matches", which is the opposite of how the two option names read together in English.`,
        "Nothing to fix if that is what you meant. On a `Filter` transform this is the difference between dropping the matching records and keeping only them.",
      ));
    }
  }

  const matchCount = outcomes.filter((o) => o.matched).length;

  return {
    verdict: {
      ok: outcomes.every((o) => o.error === undefined),
      title:
        outcomes.length === 1
          ? outcomes[0]!.matched
            ? `\`${outcomes[0]!.alias}\` matches this record`
            : `\`${outcomes[0]!.alias}\` does not match this record`
          : `${matchCount} of ${outcomes.length} predicates match this record`,
      detail: outcomes.map((o) => o.because).join(" "),
    },
    findings,
    formatted: renderOutcomes(outcomes, record),
    formattedLabel: "What happens to this record",
    formattedApply: false,
  };
};

const renderOutcomes = (outcomes: PredicateOutcome[], record: RecordSpec): string => {
  const lines: string[] = [];

  lines.push("Record");
  lines.push(`  topic   ${record.topic || "(not set)"}`);
  lines.push(`  key     ${record.key || "(empty)"}`);
  lines.push(`  value   ${isNullLiteral(record.value) ? "null  <- tombstone" : record.value || "(empty)"}`);
  for (const [name, value] of record.headers) lines.push(`  header  ${name} = ${value}`);
  lines.push("");

  for (const outcome of outcomes) {
    lines.push(`${outcome.alias}  (${outcome.type.slice(outcome.type.lastIndexOf(".") + 1) || "no type"})`);
    lines.push(`  matches: ${outcome.matched ? "YES" : "no"}`);
    lines.push(`  because: ${outcome.because}`);
    if (outcome.gates.length === 0) {
      lines.push("  gates:   nothing, so this predicate has no effect");
    } else {
      for (const gate of outcome.gates) {
        lines.push(
          `  gates:   ${gate.transform}${gate.negate ? "  (negate=true)" : ""}  ->  ${gate.runs ? "RUNS" : "skipped"}`,
        );
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
};
