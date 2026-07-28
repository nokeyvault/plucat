// Two reference pages over the versioned ConfigDef dataset.
//
// The dataset was built on 2026-07-28 and only the upgrade checker read it. These
// are the two rows the roadmap marked "wants the versioned ConfigDef dataset":
//
//   1. explorer   look a setting up in a chosen version, with its whole history
//   2. defaults   every default in a chosen version, as a table
//
// Neither invents anything. Every value comes from Kafka's own generated
// documentation via `scripts/scrape-kafka-configdef.mjs`, and where a setting does
// not exist in the chosen version these say so rather than falling back to a
// neighbouring version, because "removed in 4.0" is the answer people came for.
//
// The dataset is passed in rather than imported, same as `kafka-config-upgrade.ts`,
// so the page decides which of the seven kinds to fetch and only that one becomes
// a chunk.

import type { AnalysisResult, Finding } from "./findings";
import {
  type ConfigDefDocs,
  type ConfigDefSet,
  type StoredSetting,
  allNames,
  changesFor,
  compareVersions,
  describe,
  fieldAt,
  isKnown,
  lookup,
  minorLine,
  presentIn,
  resolve,
  suggestName,
} from "./kafka-configdef";

export type ConfigKind =
  | "broker"
  | "topic"
  | "producer"
  | "consumer"
  | "streams"
  | "admin"
  | "connect";

/** What the visitor typed, one setting name per line or comma separated. */
export const readNames = (input: string): string[] => {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const raw of input.split(/[\n,;]/)) {
    // A pasted `.properties` line is a reasonable thing to hand this, so the
    // value after the first separator is dropped rather than treated as a name.
    const name = raw.split(/[=:]/)[0].trim().replace(/^#\s*/, "");
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
};

const KIND_LABEL: Record<ConfigKind, string> = {
  broker: "broker",
  topic: "topic",
  producer: "producer",
  consumer: "consumer",
  streams: "Streams",
  admin: "admin client",
  connect: "Connect worker",
};

/** Description blocks flattened to lines, for a plain-text panel. */
const describeLines = (docs: ConfigDefDocs | null, name: string): string[] => {
  if (docs === null) return [];
  const description = describe(docs, name);
  if (description === null) return [];
  const lines: string[] = [];
  for (const block of description.blocks) {
    if (block.kind === "p") {
      lines.push(...wrap(block.text, 76));
    } else {
      for (const [i, item] of block.items.entries()) {
        const bullet = block.kind === "ol" ? `${i + 1}.` : "-";
        const wrapped = wrap(item, 72);
        lines.push(`  ${bullet} ${wrapped[0] ?? ""}`);
        for (const rest of wrapped.slice(1)) lines.push(`     ${rest}`);
      }
    }
    lines.push("");
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
};

/** Greedy wrap. The panel is a fixed-width text block, not HTML. */
const wrap = (text: string, width: number): string[] => {
  const words = text.split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = words[0];
  for (const word of words.slice(1)) {
    if (`${line} ${word}`.length <= width) {
      line = `${line} ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  lines.push(line);
  return lines;
};

/** `key  value` with the key padded, or nothing when the value is absent. */
const row = (label: string, value: string | null): string | null =>
  value === null || value === "" ? null : `  ${label.padEnd(16)}${value}`;

const historyLines = (entry: StoredSetting, label: string, field: Parameters<typeof changesFor>[1]): string[] => {
  const changes = changesFor(entry, field);
  if (changes.length <= 1) return [];
  return [
    `  ${label} changed:`,
    ...changes.map(([version, value]) => `    ${version.padEnd(6)}${value === null ? "(absent)" : value}`),
  ];
};

// --- 1. the explorer -------------------------------------------------------

export interface ExplorerInput {
  set: ConfigDefSet;
  docs: ConfigDefDocs | null;
  kind: ConfigKind;
  version: string;
  names: string[];
}

export function analyzeConfigExplorer(input: ExplorerInput): AnalysisResult {
  const { set, docs, kind, version, names } = input;
  const versions = set.meta.versions;
  const line = minorLine(version);

  if (names.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to look up",
        detail: `Type one or more ${KIND_LABEL[kind]} setting names, one per line. A pasted .properties line works too: everything after the first = or : is ignored.`,
      },
      findings: [],
    };
  }

  if (!versions.includes(line)) {
    return {
      verdict: {
        ok: false,
        title: `Version ${line} is not in this dataset`,
        detail: `The dataset covers ${versions[0]} to ${versions[versions.length - 1]}. Pick one of those, because answering from a neighbouring version would be a guess presented as a fact.`,
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const blocks: string[] = [];
  let known = 0;
  let present = 0;

  for (const name of names) {
    blocks.push(name);
    blocks.push("=".repeat(name.length));

    if (!isKnown(set, name)) {
      const suggestion = suggestName(set, name);
      findings.push({
        id: "KCFG_UNKNOWN",
        severity: "high",
        lens: "validity",
        title: `${name} is not a ${KIND_LABEL[kind]} setting in any version`,
        resource: name,
        detail: `It appears in no version of the ${KIND_LABEL[kind]} ConfigDef from ${versions[0]} to ${versions[versions.length - 1]}. Kafka accepts unknown keys in a client config and logs a warning rather than failing, so a typo here is silent and the value simply never takes effect.${suggestion === null ? "" : ` The closest name in this kind is ${suggestion}.`}`,
        fix:
          suggestion === null
            ? `Check which kind of config this belongs to: the same name often exists for a different one, and this page only holds ${KIND_LABEL[kind]} settings.`
            : `Did you mean ${suggestion}?`,
      });
      blocks.push(`  Not a ${KIND_LABEL[kind]} setting in any version from ${versions[0]} to ${versions[versions.length - 1]}.`);
      if (suggestion !== null) blocks.push(`  Closest name: ${suggestion}`);
      blocks.push("");
      continue;
    }

    known += 1;
    const entry = lookup(set, name);
    if (entry === null) continue;
    const resolved = resolve(set, name, line);

    if (resolved === null) {
      // Known to the kind but absent from this version, which is a different
      // answer from "unknown" and the one the deprecation question needs.
      const removed = entry.until !== null && compareVersions(line, entry.until) > 0;
      const notYet = compareVersions(line, entry.since) < 0;
      findings.push({
        id: removed ? "KCFG_REMOVED" : notYet ? "KCFG_NOT_YET" : "KCFG_GAP",
        severity: "high",
        lens: "validity",
        title: removed
          ? `${name} does not exist in ${line}; it was last present in ${entry.until}`
          : notYet
            ? `${name} does not exist in ${line}; it arrived in ${entry.since}`
            : `${name} is absent from ${line}, between ${entry.since} and ${entry.until ?? "now"}`,
        resource: name,
        detail: removed
          ? `Setting it on ${line} does nothing. A broker rejects an unknown broker property at startup, a topic config is rejected by the API, and a client logs a warning and carries on, so which of those you get depends on where this setting lives rather than on how wrong it is.`
          : notYet
            ? `It was introduced in ${entry.since}. On ${line} the value is ignored, and whatever behaviour it would have controlled follows the older default.`
            : `It exists in ${entry.since} and in ${entry.until ?? "the newest version"} but not in ${line}. Five settings in this dataset really do vanish and come back, so this is recorded rather than smoothed over.`,
        fix: removed
          ? `Remove it, or check what replaced it in ${entry.until} and later.`
          : `Remove it until you are on ${entry.since} or later.`,
      });
      blocks.push(`  Not present in ${line}.`);
      blocks.push(`  Lifecycle       ${entry.since} to ${entry.until ?? "current"}`);
      if (entry.gaps !== undefined && entry.gaps.length > 0) {
        blocks.push(`  Absent in       ${entry.gaps.join(", ")}`);
      }
      blocks.push("");
      continue;
    }

    present += 1;
    const rows = [
      row("Type", resolved.type),
      row(
        "Default",
        resolved.default === null
          ? null
          : resolved.defaultReading === null
            ? resolved.default
            : `${resolved.default}  (${resolved.defaultReading})`,
      ),
      row("Valid values", resolved.validValues),
      row("Importance", resolved.importance),
      row("Update mode", resolved.updateMode),
      row("Server default", resolved.serverDefault),
      row("Since", resolved.since),
      row("Until", resolved.until),
    ].filter((r): r is string => r !== null);
    blocks.push(...rows);

    // The history is the part a static reference table cannot give, and it is why
    // the dataset is versioned rather than a snapshot.
    const history = [
      ...historyLines(entry, "Default", "default"),
      ...historyLines(entry, "Type", "type"),
      ...historyLines(entry, "Valid values", "validValues"),
      ...historyLines(entry, "Importance", "importance"),
    ];
    if (history.length > 0) {
      blocks.push("");
      blocks.push(...history);
    }

    const description = describeLines(docs, name);
    if (description.length > 0 && docs !== null) {
      const wording = describe(docs, name);
      blocks.push("");
      blocks.push(`  Documentation, as worded in ${wording?.version ?? "the newest version"}:`);
      blocks.push(...description.map((l) => `  ${l}`));
    }
    blocks.push("");

    if (entry.deprecated === true) {
      findings.push({
        id: "KCFG_DEPRECATED",
        severity: entry.removalAnnounced === undefined ? "medium" : "high",
        lens: "reliability",
        title: `${name} is deprecated${entry.removalAnnounced === undefined ? "" : `, with removal announced for ${entry.removalAnnounced}`}`,
        resource: name,
        detail:
          entry.removalAnnounced === undefined
            ? `Its own documentation says the setting is deprecated. It still works on ${line}, and there is no ConfigDef flag for this, so nothing warns you at startup.`
            : `Its documentation names ${entry.removalAnnounced} as the removal version, so an upgrade to that release turns this from a working setting into an unknown key.`,
        fix: `Find the replacement named in the documentation above before upgrading past ${entry.removalAnnounced ?? "the current release"}.`,
      });
    }

    if (entry.until !== null) {
      findings.push({
        id: "KCFG_GOES_AWAY",
        severity: "medium",
        lens: "reliability",
        title: `${name} exists in ${line} but not in the newest version in this dataset`,
        resource: name,
        detail: `It was last present in ${entry.until}. Anything relying on it will need changing before an upgrade past that release, and for a broker setting that is a startup failure rather than a warning.`,
        fix: `Plan the replacement now rather than during the upgrade window.`,
      });
    }
  }

  const formatted = blocks.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const summary =
    names.length === 1
      ? present === 1
        ? `${names[0]} in Kafka ${line}`
        : `${names[0]} is not available in Kafka ${line}`
      : `${present} of ${names.length} names exist in Kafka ${line}`;

  return {
    verdict: {
      ok: present === names.length,
      title: summary,
      detail:
        present === names.length
          ? `Read from Kafka's own generated ${KIND_LABEL[kind]} documentation for ${line}. Where a value changed between releases, the change points are listed under it.`
          : `${names.length - known} of these are not ${KIND_LABEL[kind]} settings at all, and ${known - present} exist for this kind but not in ${line}. Those are different problems and are reported separately below.`,
    },
    findings,
    formatted,
    formattedLabel: `Facts from the ${KIND_LABEL[kind]} ConfigDef for ${line}`,
    formattedNote:
      "Scraped from the generated documentation Kafka publishes per release, so it is the primary source rather than a transcription. Descriptions are the wording from the newest version the setting exists in, because Kafka rewords them constantly.",
    formattedApply: false,
  };
}

// --- 2. the defaults reference ---------------------------------------------

export interface DefaultsInput {
  set: ConfigDefSet;
  kind: ConfigKind;
  version: string;
  /** Substring filter on the name. Empty means every setting. */
  filter: string;
  /** Only these importance levels, lowercased. Empty means all. */
  importance: string[];
  /** Only settings whose default differs from the previous version. */
  changedOnly: boolean;
}

export function analyzeDefaultsReference(input: DefaultsInput): AnalysisResult {
  const { set, kind, version, filter, importance, changedOnly } = input;
  const versions = set.meta.versions;
  const line = minorLine(version);

  if (!versions.includes(line)) {
    return {
      verdict: {
        ok: false,
        title: `Version ${line} is not in this dataset`,
        detail: `The dataset covers ${versions[0]} to ${versions[versions.length - 1]}.`,
      },
      findings: [],
    };
  }

  const previous = versions[versions.indexOf(line) - 1] ?? null;
  const needle = filter.trim().toLowerCase();

  interface Row {
    name: string;
    type: string;
    value: string;
    reading: string;
    importance: string;
    changedFrom: string | null;
  }

  const rows: Row[] = [];
  let inVersion = 0;
  let filteredOut = 0;

  for (const name of allNames(set)) {
    const entry = lookup(set, name);
    if (entry === null || !presentIn(entry, line)) continue;
    inVersion += 1;

    if (needle !== "" && !name.toLowerCase().includes(needle)) {
      filteredOut += 1;
      continue;
    }
    const level = (fieldAt(entry, "importance", line) ?? "").toLowerCase();
    if (importance.length > 0 && !importance.includes(level)) {
      filteredOut += 1;
      continue;
    }

    const value = fieldAt(entry, "default", line);
    const before =
      previous !== null && presentIn(entry, previous) ? fieldAt(entry, "default", previous) : null;
    // Only a real change counts: a setting that did not exist in the previous
    // version has no previous default, and calling that a change would report
    // every new setting as a default change.
    const changedFrom =
      previous !== null && presentIn(entry, previous) && before !== value ? before ?? "(none)" : null;

    if (changedOnly && changedFrom === null) {
      filteredOut += 1;
      continue;
    }

    rows.push({
      name,
      type: fieldAt(entry, "type", line) ?? "",
      value: value ?? "(none)",
      reading: fieldAt(entry, "defaultReading", line) ?? "",
      importance: fieldAt(entry, "importance", line) ?? "",
      changedFrom,
    });
  }

  const nameWidth = Math.max(4, ...rows.map((r) => r.name.length));
  const typeWidth = Math.max(4, ...rows.map((r) => r.type.length));
  const valueWidth = Math.min(40, Math.max(7, ...rows.map((r) => r.value.length)));

  const lines: string[] = [];
  lines.push(`Kafka ${KIND_LABEL[kind]} defaults, ${line}`);
  lines.push("=".repeat(`Kafka ${KIND_LABEL[kind]} defaults, ${line}`.length));
  lines.push("");
  lines.push(
    `${"Name".padEnd(nameWidth)}  ${"Type".padEnd(typeWidth)}  ${"Default".padEnd(valueWidth)}  Importance`,
  );
  lines.push(
    `${"-".repeat(nameWidth)}  ${"-".repeat(typeWidth)}  ${"-".repeat(valueWidth)}  ----------`,
  );

  for (const r of rows) {
    const shown = r.value.length > valueWidth ? `${r.value.slice(0, valueWidth - 3)}...` : r.value;
    lines.push(
      `${r.name.padEnd(nameWidth)}  ${r.type.padEnd(typeWidth)}  ${shown.padEnd(valueWidth)}  ${r.importance}`,
    );
    if (r.reading !== "") {
      lines.push(`${" ".repeat(nameWidth)}  ${" ".repeat(typeWidth)}  = ${r.reading}`);
    }
    if (r.changedFrom !== null) {
      lines.push(
        `${" ".repeat(nameWidth)}  ${" ".repeat(typeWidth)}  was ${r.changedFrom} in ${previous}`,
      );
    }
  }

  if (rows.length === 0) {
    lines.push("(nothing matched)");
  }

  const findings: Finding[] = [];

  const changed = rows.filter((r) => r.changedFrom !== null);
  if (changed.length > 0 && previous !== null) {
    findings.push({
      id: "KCFG_DEFAULT_CHANGED",
      severity: "medium",
      lens: "reliability",
      title: `${changed.length} default${changed.length === 1 ? "" : "s"} changed between ${previous} and ${line}`,
      resource: `${KIND_LABEL[kind]} config`,
      detail: `A changed default only affects configs that never set the value explicitly, which is what makes it easy to miss: nothing in your own config file changed, and the behaviour did. ${changed
        .slice(0, 6)
        .map((r) => r.name)
        .join(", ")}${changed.length > 6 ? `, and ${changed.length - 6} more` : ""}.`,
      fix: `Compare your config against this list before upgrading, and set explicitly anything whose old value you were relying on.`,
    });
  }

  const deprecated = rows
    .map((r) => ({ row: r, entry: lookup(set, r.name) }))
    .filter((pair) => pair.entry?.deprecated === true);
  if (deprecated.length > 0) {
    findings.push({
      id: "KCFG_DEPRECATED_PRESENT",
      severity: "low",
      lens: "reliability",
      title: `${deprecated.length} setting${deprecated.length === 1 ? " is" : "s are"} deprecated in ${line}`,
      resource: `${KIND_LABEL[kind]} config`,
      detail: `They still work. ConfigDef carries no deprecation flag, so nothing warns at startup and the only notice is in the prose of the documentation: ${deprecated
        .slice(0, 6)
        .map((p) => p.row.name)
        .join(", ")}${deprecated.length > 6 ? `, and ${deprecated.length - 6} more` : ""}.`,
      fix: `Check each against the config explorer on this site, which shows the removal version where the documentation names one.`,
    });
  }

  return {
    verdict: {
      ok: rows.length > 0,
      title:
        rows.length === 0
          ? `No ${KIND_LABEL[kind]} setting in ${line} matched`
          : `${rows.length} ${KIND_LABEL[kind]} setting${rows.length === 1 ? "" : "s"} in Kafka ${line}`,
      detail:
        rows.length === 0
          ? `${inVersion} settings exist in ${line} and the filters excluded all of them. Clear the filter or widen the importance selection.`
          : `${inVersion} settings exist in ${line}${filteredOut > 0 ? `, and ${filteredOut} were filtered out` : ""}. Defaults are read from Kafka's own generated documentation for that release, not from the newest one.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: `${KIND_LABEL[kind]} defaults for ${line}`,
    formattedNote:
      "One row per setting present in the chosen version. A `= reading` line is Kafka's own human wording of a duration or size, stored separately so a config value still compares equal to the default. A `was` line means the default changed from the previous release in this dataset.",
    formattedApply: false,
  };
}
