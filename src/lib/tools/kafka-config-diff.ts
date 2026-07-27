// Comparing two Kafka configs, semantically rather than textually.
//
// Why this is not `diff a.properties b.properties`: a text diff of two Kafka
// configs is mostly noise, and it misses the changes that matter.
//
//   acks=all      and  acks=-1        are the SAME value. Kafka accepts both.
//   enable.idempotence=true  and  =TRUE   are the same value.
//   key order and blank lines            are not changes at all.
//   a duplicate key                      means only the last one counts.
//
// A text diff reports all four as differences, so people chase them. Meanwhile
// the change that actually alters the durability guarantee, a removed
// `acks=all`, shows up as one deleted line among twenty and reads as tidying up.
//
// The removal case is the one worth the page. Deleting a line does not mean "no
// change": it means the setting falls back to its default, and Kafka 3.0 changed
// several producer defaults, so the same deletion means different things on
// different client versions. That is invisible in every text diff.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseProperties, type PropertyEntry } from "./kafka-properties";

/**
 * Values that are different strings and the same setting.
 *
 * Deliberately small and only where Kafka itself documents the equivalence.
 * Guessing here would be worse than not knowing: telling somebody two configs
 * are equivalent when they are not is the failure mode this whole file exists to
 * avoid, so anything not listed is compared as text.
 */
const ALIASES: Record<string, Record<string, string>> = {
  acks: { "-1": "all", all: "all", "0": "0", "1": "1" },
};

/**
 * Settings whose value is a boolean, so case does not matter.
 *
 * Java's `Boolean.parseBoolean` is case-insensitive, so `TRUE` and `true` are the
 * same. Note it also treats every other string as false, which means `yes` is
 * silently false: that is a fault in the config rather than a diff, and the
 * config linters report it, so this file only normalises case.
 */
const BOOLEAN_KEYS = new Set([
  "enable.idempotence",
  "enable.auto.commit",
  "unclean.leader.election.enable",
  "allow.auto.create.topics",
  "exclude.internal.topics",
  "check.crcs",
  "auto.create.topics.enable",
  "log.cleaner.enable",
  "delete.topic.enable",
]);

/**
 * Settings where a change alters a delivery or durability guarantee rather than
 * a performance characteristic. These are promoted above the rest of the diff,
 * because a config diff with forty rows buries the three that matter.
 */
const GUARANTEE_KEYS = new Set([
  "acks",
  "min.insync.replicas",
  "replication.factor",
  "default.replication.factor",
  "unclean.leader.election.enable",
  "enable.idempotence",
  "enable.auto.commit",
  "isolation.level",
  "transactional.id",
  "auto.offset.reset",
  "max.in.flight.requests.per.connection",
  "retention.ms",
  "retention.bytes",
  "cleanup.policy",
]);

/**
 * Defaults that changed in Kafka 3.0, which is what makes a REMOVED line
 * ambiguous rather than harmless. Removing `acks=all` from a config leaves the
 * producer at `all` on a 3.0+ client and at `1` on an older one, which is the
 * difference between a replicated write and a silently lossy one.
 */
const CHANGED_DEFAULTS: Record<string, { before: string; after: string; since: string }> = {
  acks: { before: "1", after: "all", since: "3.0" },
  "enable.idempotence": { before: "false", after: "true", since: "3.0" },
  retries: { before: "0", after: "2147483647", since: "2.1" },
};

/**
 * Keys whose value must never be echoed into the output.
 *
 * The diff still reports that the value changed, because that is the useful
 * fact, but it prints neither side. This site's stance on not handling
 * credentials casually is documented, and a diff tool that renders both the old
 * and the new password into a results panel is the most convenient possible way
 * to leak two of them at once.
 */
const isSecretKey = (key: string): boolean =>
  /password|jaas\.config|sasl\.(login\.)?(client\.)?secret|ssl\.key\.password|token/i.test(key);

/** The value as Kafka would understand it, for comparison only. */
const canonical = (key: string, value: string): string => {
  const trimmedKey = key.toLowerCase();
  const alias = ALIASES[trimmedKey];
  if (alias && alias[value.trim()] !== undefined) return alias[value.trim()]!;
  if (BOOLEAN_KEYS.has(trimmedKey)) return value.trim().toLowerCase();
  return value;
};

export type ChangeKind = "added" | "removed" | "changed" | "cosmetic";

export interface ConfigChange {
  key: string;
  kind: ChangeKind;
  /** Absent for an addition. Redacted for a credential. */
  before?: string;
  /** Absent for a removal. Redacted for a credential. */
  after?: string;
  /** True when the two sides differ as text but not as configuration. */
  equivalent: boolean;
  beforeLine?: number;
  afterLine?: number;
}

const redact = (key: string, value: string): string =>
  isSecretKey(key) ? `(${value.length} characters, not shown)` : value;

const describe = (value: string): string => {
  if (value === "") return "(empty)";
  // Surrounding whitespace is quoted because it is otherwise invisible in the
  // output, and a reader comparing two values that look identical needs to see
  // why this tool called them different.
  //
  // It is deliberately NOT reported as a fault. Kafka's `ConfigDef.parseType`
  // trims a string before parsing, and the LIST type splits on `\s*,\s*` after
  // trimming, so a trailing space on `bootstrap.servers` is harmless to the Java
  // client. Calling it a problem would be a false positive dressed up as
  // attention to detail.
  if (value !== value.trim()) return `"${value}" (whitespace shown, harmless to the client)`;
  return value;
};

export const diffKafkaConfig = (beforeSrc: string, afterSrc: string): AnalysisResult => {
  const before = parseProperties(beforeSrc);
  const after = parseProperties(afterSrc);

  if (before.entries.length === 0 && after.entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to compare",
        detail:
          "Paste a Kafka config on each side. Either `.properties` form works, including the multi-line `sasl.jaas.config` that spans lines with a trailing backslash.",
      },
      findings: [],
    };
  }

  const keys = [
    ...new Set([...before.effective.keys(), ...after.effective.keys()]),
  ].sort();

  const changes: ConfigChange[] = [];

  for (const key of keys) {
    const b = before.effective.get(key);
    const a = after.effective.get(key);

    if (b && !a) {
      changes.push({
        key,
        kind: "removed",
        before: redact(key, b.value),
        equivalent: false,
        beforeLine: b.line,
      });
      continue;
    }
    if (!b && a) {
      changes.push({
        key,
        kind: "added",
        after: redact(key, a.value),
        equivalent: false,
        afterLine: a.line,
      });
      continue;
    }
    if (!b || !a) continue;

    if (b.value === a.value) continue;

    // Different text. Is it a different setting?
    const same = canonical(key, b.value) === canonical(key, a.value);
    changes.push({
      key,
      kind: same ? "cosmetic" : "changed",
      before: redact(key, b.value),
      after: redact(key, a.value),
      equivalent: same,
      beforeLine: b.line,
      afterLine: a.line,
    });
  }

  const findings: Finding[] = [];

  const severityFor = (key: string, kind: ChangeKind): Severity => {
    if (kind === "cosmetic") return "info";
    if (GUARANTEE_KEYS.has(key.toLowerCase())) return kind === "removed" ? "high" : "medium";
    return "low";
  };

  for (const change of changes) {
    if (change.kind === "cosmetic") {
      findings.push({
        id: "KCFG_EQUIVALENT",
        severity: "info",
        lens: "validity",
        title: `${change.key} is written differently and means the same thing`,
        resource: change.key,
        line: change.afterLine,
        detail: `Both sides resolve to the same value, so this is not a change. ${
          change.key.toLowerCase() === "acks"
            ? "Kafka accepts -1 and all as the same setting."
            : "The value is a boolean, and Java reads it case-insensitively."
        } A text diff reports this as a difference, which is why it is called out here rather than left in the list.`,
        fix: "Nothing to do. Pick one spelling if you want the files to compare cleanly as text.",
      });
      continue;
    }

    if (change.kind === "removed") {
      const fallback = CHANGED_DEFAULTS[change.key.toLowerCase()];
      findings.push({
        id: GUARANTEE_KEYS.has(change.key.toLowerCase())
          ? "KCFG_GUARANTEE_REMOVED"
          : "KCFG_REMOVED",
        severity: severityFor(change.key, "removed"),
        lens: GUARANTEE_KEYS.has(change.key.toLowerCase()) ? "reliability" : "validity",
        title: `${change.key} was removed, so it falls back to its default`,
        resource: change.key,
        line: change.beforeLine,
        detail: fallback
          ? `Removing the line does not leave the value where it was: it leaves it at the client's default, and that default changed in Kafka ${fallback.since}, from ${fallback.before} to ${fallback.after}. So this deletion means different things on either side of that version, and neither is necessarily the ${change.before} it used to be.`
          : `Removing a line is not a no-op. The setting falls back to the default for the client or broker version in use, which is not necessarily the ${change.before} that was written here.`,
        fix: fallback
          ? `Decide which value you want and set it explicitly. Relying on a default that moved between versions is how the same config behaves differently on two clients.`
          : `If ${change.before} was deliberate, keep the line. If the default is what you want, say so in a comment so the next reader knows it was a choice.`,
        evidence: `- ${change.key}=${change.before}`,
      });
      continue;
    }

    if (change.kind === "added") {
      findings.push({
        id: "KCFG_ADDED",
        severity: severityFor(change.key, "added"),
        lens: GUARANTEE_KEYS.has(change.key.toLowerCase()) ? "reliability" : "validity",
        title: `${change.key} was added`,
        resource: change.key,
        line: change.afterLine,
        detail: `Set to ${describe(change.after ?? "")}, where before it was whatever the default is. ${
          GUARANTEE_KEYS.has(change.key.toLowerCase())
            ? "This setting affects a delivery or durability guarantee rather than performance."
            : ""
        }`.trim(),
        fix: "Confirm the value is what you intended, and that it is within the broker's own bounds where one applies.",
        evidence: `+ ${change.key}=${change.after}`,
      });
      continue;
    }

    findings.push({
      id: GUARANTEE_KEYS.has(change.key.toLowerCase())
        ? "KCFG_GUARANTEE_CHANGED"
        : "KCFG_CHANGED",
      severity: severityFor(change.key, "changed"),
      lens: GUARANTEE_KEYS.has(change.key.toLowerCase()) ? "reliability" : "validity",
      title: `${change.key} changed`,
      resource: change.key,
      line: change.afterLine,
      detail: isSecretKey(change.key)
        ? "The value changed. Neither side is shown, because a credential belongs in a secret store rather than in a results panel."
        : `From ${describe(change.before ?? "")} to ${describe(change.after ?? "")}.${
            GUARANTEE_KEYS.has(change.key.toLowerCase())
              ? " This setting affects a delivery or durability guarantee, not just throughput."
              : ""
          }`,
      fix: GUARANTEE_KEYS.has(change.key.toLowerCase())
        ? "Check this against the replication safety checker on this site: acks, min.insync.replicas and replication.factor only make sense read together."
        : "Confirm the new value is intended.",
      evidence: isSecretKey(change.key)
        ? undefined
        : `- ${change.key}=${change.before}\n+ ${change.key}=${change.after}`,
    });
  }

  // Duplicate keys in either input are worth reporting: Java takes the last one
  // silently, so a file with two `acks` lines does not do what a reader scanning
  // it top to bottom expects.
  for (const [label, parsed] of [
    ["Current", before],
    ["Proposed", after],
  ] as const) {
    for (const key of parsed.duplicates) {
      const winner = parsed.effective.get(key);
      findings.push({
        id: "KCFG_DUPLICATE_KEY",
        severity: "medium",
        lens: "validity",
        title: `${key} is set more than once in the ${label.toLowerCase()} config`,
        resource: key,
        line: winner?.line,
        detail: `Java's Properties.load takes the last occurrence and says nothing. Only the value on line ${winner?.line} applies, so the earlier lines read as active configuration while doing nothing.`,
        fix: "Delete the lines that do not apply, so the file says what it does.",
      });
    }
  }

  const real = changes.filter((c) => c.kind !== "cosmetic");
  const cosmetic = changes.filter((c) => c.kind === "cosmetic");
  const guarantee = real.filter((c) => GUARANTEE_KEYS.has(c.key.toLowerCase()));

  const lines: string[] = [];
  const width = Math.max(1, ...keys.map((k) => k.length));
  for (const change of changes) {
    const pad = change.key.padEnd(width);
    if (change.kind === "added") lines.push(`+ ${pad}  ${describe(change.after ?? "")}`);
    else if (change.kind === "removed") lines.push(`- ${pad}  ${describe(change.before ?? "")}`);
    else if (change.kind === "cosmetic")
      lines.push(`= ${pad}  ${change.before} and ${change.after} are the same setting`);
    else
      lines.push(
        `~ ${pad}  ${describe(change.before ?? "")}  ->  ${describe(change.after ?? "")}`,
      );
  }
  if (lines.length === 0) {
    lines.push("No differences. The two configs are the same, key for key and value for value.");
  }

  const title =
    real.length === 0
      ? cosmetic.length === 0
        ? "No effective difference"
        : `No effective difference, ${cosmetic.length} written differently`
      : guarantee.length > 0
        ? `${real.length} change${real.length === 1 ? "" : "s"}, ${guarantee.length} affecting a guarantee`
        : `${real.length} change${real.length === 1 ? "" : "s"}`;

  return {
    verdict: {
      ok: guarantee.length === 0,
      title,
      detail:
        real.length === 0
          ? cosmetic.length === 0
            ? "Both sides resolve to the same effective configuration, so nothing about the clients' behaviour changes."
            : "Both sides resolve to the same effective configuration. The differences are spellings of the same values, which a text diff would have reported as real."
          : guarantee.length > 0
            ? "Some of these change a delivery or durability guarantee rather than a performance characteristic, and they are listed first. A removed line is included in that: it falls back to a default rather than staying where it was."
            : "Nothing here changes a delivery guarantee. The differences are performance and connection settings.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Effective differences",
    formattedNote:
      "Compared as configuration, not as text: key order, blank lines and comments are ignored, a duplicate key resolves to its last value, and acks=-1 is the same setting as acks=all. Credential values are never shown.",
    formattedCanReplaceInput: false,
  };
};

/** Exported for the harness: the entries a side resolves to, last-wins. */
export const effectiveOf = (src: string): Map<string, PropertyEntry> =>
  parseProperties(src).effective;
