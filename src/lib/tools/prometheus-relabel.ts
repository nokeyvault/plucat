// Prometheus relabel_config, traced rule by rule.
//
// Relabeling is the most misread part of a Prometheus config, and the reason is
// a single sentence in the documentation that almost nobody internalises:
//
//   **THE REGEX IS FULLY ANCHORED.** `regex: api` does not match `api-server`.
//   Prometheus wraps every regex as ^(?:...)$ before matching it. People write
//   substring patterns, see a `keep` rule silently drop every target, and go
//   looking at service discovery.
//
// The other five that produce silent wrong behaviour rather than an error:
//
//   - A `replace` whose regex does NOT match is a NO-OP. The target label keeps
//     whatever it had. Nothing is logged, so a mistyped regex looks like a
//     service discovery problem.
//   - An empty replacement DELETES the target label rather than setting it to
//     the empty string. That is the documented way to remove a label and it is
//     also how a label disappears by accident.
//   - `labeldrop` and `labelkeep` match against label NAMES, not values, and
//     ignore source_labels entirely. Prometheus rejects a config that sets both,
//     which is one of the few cases it does error on.
//   - Every label beginning with `__` is discarded after relabeling finishes,
//     except `__name__`. That is what makes `__tmp_` the idiom for scratch
//     values, and it is why a carefully built `__foo` label vanishes.
//   - Multiple source_labels are joined with `;` BEFORE matching, so the regex
//     has to account for the separator. A two-label rule with a one-value regex
//     never matches.
//
// The tool takes the labels a target arrives with and the rules, and prints what
// each rule did: matched or not, what changed, and whether the target survived.
// The trace is the product. A final label set alone tells you the answer and not
// which of eleven rules produced it.

import { load } from "js-yaml";
import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const empty = (what: string): AnalysisResult => ({
  verdict: { ok: false, title: "Nothing to trace", detail: what },
  findings: [],
});

export type RelabelAction =
  | "replace" | "keep" | "drop" | "keepequal" | "dropequal" | "hashmod"
  | "labelmap" | "labeldrop" | "labelkeep" | "lowercase" | "uppercase";

export const ACTIONS: RelabelAction[] = [
  "replace", "keep", "drop", "keepequal", "dropequal", "hashmod",
  "labelmap", "labeldrop", "labelkeep", "lowercase", "uppercase",
];

export interface RelabelRule {
  source_labels?: string[];
  separator?: string;
  regex?: string;
  modulus?: number;
  target_label?: string;
  replacement?: string;
  action?: RelabelAction;
}

export type Labels = Record<string, string>;

export interface StepTrace {
  index: number;
  action: RelabelAction;
  /** The concatenated source value the regex was matched against. */
  sourceValue: string;
  matched: boolean;
  /** Human-readable account of what happened. */
  outcome: string;
  /** Labels after this rule ran. */
  labels: Labels;
  dropped: boolean;
}

/** Prometheus label name rule. `__name__` is legal and is the metric name. */
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Anchor a relabel regex the way Prometheus does.
 *
 * The non-capturing group matters: `^a|b$` without it anchors only the first
 * alternative, so `^(?:a|b)$` and `^a|b$` mean different things and the second
 * is what a naive concatenation produces.
 */
export const anchor = (regex: string): RegExp => new RegExp(`^(?:${regex})$`);

/**
 * FNV-1a 64-bit, which is what `hashmod` uses.
 *
 * BigInt rather than a pair of 32-bit halves. The 64-bit multiply overflows a
 * double at the first step, so a Number implementation returns plausible
 * garbage: it produces a number, distributes targets, and does not match what
 * Prometheus computes, which is the worst possible failure for a shard key.
 */
export const fnv1a64 = (input: string): bigint => {
  const PRIME = 1099511628211n;
  const MASK = (1n << 64n) - 1n;
  let hash = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= BigInt(byte);
    hash = (hash * PRIME) & MASK;
  }
  return hash;
};

/**
 * Expand $1 and ${1} against a match, the way Go's Regexp.Expand does.
 *
 * A reference to a group that does not exist expands to EMPTY rather than being
 * left as literal text, which is how a replacement silently becomes "" and
 * deletes the target label.
 */
export const expand = (replacement: string, match: RegExpMatchArray): string =>
  replacement.replace(/\$(\d+)|\$\{(\d+)\}/g, (_, a, b) => match[Number(a ?? b)] ?? "");

export interface RelabelResult {
  steps: StepTrace[];
  final: Labels;
  dropped: boolean;
  /** Rules that could not run, with the reason. */
  errors: string[];
}

/**
 * Run the rules. Pure: takes labels and rules, returns the trace.
 *
 * Exported so the harness drives it directly rather than through the text
 * layer, and so a future page can reuse it.
 */
export const applyRelabel = (input: Labels, rules: RelabelRule[]): RelabelResult => {
  let labels: Labels = { ...input };
  const steps: StepTrace[] = [];
  const errors: string[] = [];
  let dropped = false;

  rules.forEach((rule, index) => {
    if (dropped) return;

    const action = (rule.action ?? "replace") as RelabelAction;
    const separator = rule.separator ?? ";";
    // The documented defaults. `(.*)` with `$1` is why a replace rule with no
    // regex copies the source value straight to the target.
    const regexText = rule.regex ?? "(.*)";
    const replacement = rule.replacement ?? "$1";
    const sources = rule.source_labels ?? [];

    if (!ACTIONS.includes(action)) {
      errors.push(`rule ${index + 1}: unknown action "${action}"`);
      return;
    }

    let re: RegExp;
    try {
      re = anchor(regexText);
    } catch {
      errors.push(`rule ${index + 1}: regex does not compile: ${regexText}`);
      return;
    }

    // A missing label contributes an empty string, so a two-label rule on a
    // target carrying one of them matches "value;" rather than not matching.
    const sourceValue = sources.map((name) => labels[name] ?? "").join(separator);

    const record = (matched: boolean, outcome: string) => {
      steps.push({ index: index + 1, action, sourceValue, matched, outcome, labels: { ...labels }, dropped });
    };

    switch (action) {
      case "keep": {
        const matched = re.test(sourceValue);
        if (!matched) dropped = true;
        record(matched, matched ? "kept" : "TARGET DROPPED: the regex did not match");
        return;
      }
      case "drop": {
        const matched = re.test(sourceValue);
        if (matched) dropped = true;
        record(matched, matched ? "TARGET DROPPED: the regex matched" : "kept");
        return;
      }
      case "keepequal":
      case "dropequal": {
        const target = labels[rule.target_label ?? ""] ?? "";
        const equal = sourceValue === target;
        const drop = action === "keepequal" ? !equal : equal;
        if (drop) dropped = true;
        record(equal, drop
          ? `TARGET DROPPED: source "${sourceValue}" ${equal ? "equals" : "does not equal"} ${rule.target_label}`
          : "kept");
        return;
      }
      case "labelmap": {
        // Matches label NAMES. Every name matching the regex is copied to a new
        // name built from the replacement.
        let copied = 0;
        for (const name of Object.keys(labels)) {
          const m = name.match(re);
          if (m === null) continue;
          const target = expand(replacement, m);
          if (!LABEL_NAME.test(target)) {
            errors.push(`rule ${index + 1}: labelmap would produce an invalid label name "${target}"`);
            continue;
          }
          labels[target] = labels[name];
          copied += 1;
        }
        record(copied > 0, copied === 0 ? "no label name matched" : `copied ${copied} label${copied === 1 ? "" : "s"}`);
        return;
      }
      case "labeldrop":
      case "labelkeep": {
        if (sources.length > 0) {
          errors.push(`rule ${index + 1}: ${action} does not take source_labels, and Prometheus refuses to load a config that sets them`);
        }
        const before = Object.keys(labels).length;
        const next: Labels = {};
        for (const [name, value] of Object.entries(labels)) {
          const hit = re.test(name);
          const keep = action === "labeldrop" ? !hit : hit;
          if (keep) next[name] = value;
        }
        labels = next;
        const removed = before - Object.keys(labels).length;
        record(removed > 0, removed === 0 ? "no label name matched" : `removed ${removed} label${removed === 1 ? "" : "s"}`);
        return;
      }
      case "hashmod": {
        if (rule.modulus === undefined || rule.modulus <= 0) {
          errors.push(`rule ${index + 1}: hashmod needs a positive modulus`);
          record(false, "skipped: no modulus");
          return;
        }
        if (rule.target_label === undefined) {
          errors.push(`rule ${index + 1}: hashmod needs a target_label`);
          record(false, "skipped: no target_label");
          return;
        }
        const value = String(fnv1a64(sourceValue) % BigInt(rule.modulus));
        labels[rule.target_label] = value;
        record(true, `${rule.target_label} = ${value}`);
        return;
      }
      case "lowercase":
      case "uppercase": {
        if (rule.target_label === undefined) {
          errors.push(`rule ${index + 1}: ${action} needs a target_label`);
          record(false, "skipped: no target_label");
          return;
        }
        const value = action === "lowercase" ? sourceValue.toLowerCase() : sourceValue.toUpperCase();
        labels[rule.target_label] = value;
        record(true, `${rule.target_label} = ${value}`);
        return;
      }
      case "replace":
      default: {
        const m = sourceValue.match(re);
        if (m === null) {
          // The silent one. Nothing changes and nothing is reported.
          record(false, "no change: the regex did not match, so this rule did nothing");
          return;
        }
        if (rule.target_label === undefined) {
          errors.push(`rule ${index + 1}: replace needs a target_label`);
          record(true, "skipped: no target_label");
          return;
        }
        const target = expand(replacement, m);
        const targetName = expand(rule.target_label, m);
        if (!LABEL_NAME.test(targetName)) {
          errors.push(`rule ${index + 1}: "${targetName}" is not a valid label name`);
          record(true, `skipped: invalid target label name "${targetName}"`);
          return;
        }
        if (target === "") {
          // Documented behaviour, and a real source of vanishing labels.
          delete labels[targetName];
          record(true, `${targetName} REMOVED: the replacement expanded to an empty string`);
          return;
        }
        labels[targetName] = target;
        record(true, `${targetName} = ${target}`);
        return;
      }
    }
  });

  return { steps, final: labels, dropped, errors };
};

/** Labels beginning with `__` are discarded after relabeling, except `__name__`. */
export const afterDiscard = (labels: Labels): Labels =>
  Object.fromEntries(
    Object.entries(labels).filter(([name]) => name === "__name__" || !name.startsWith("__")),
  );

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

export function traceRelabel(input: string): AnalysisResult {
  if (input.trim() === "") {
    return empty("Paste a labels block and a relabel_configs block. There is a worked example below.");
  }

  let doc: unknown;
  try {
    doc = load(input);
  } catch (error) {
    return {
      verdict: {
        ok: false,
        title: "Could not parse the YAML",
        detail: error instanceof Error ? error.message : "The document did not parse.",
      },
      findings: [],
    };
  }

  if (!isRecord(doc)) return empty("The document should be a mapping with `labels` and `relabel_configs` keys.");

  const rawLabels = doc.labels;
  const rawRules = doc.relabel_configs ?? doc.metric_relabel_configs;

  if (!isRecord(rawLabels)) {
    return empty("Add a `labels:` mapping holding the labels the target arrives with, such as __address__ and any __meta_ labels.");
  }
  if (!Array.isArray(rawRules)) {
    return empty("Add a `relabel_configs:` list. Each entry is one rule.");
  }

  const labels: Labels = Object.fromEntries(
    Object.entries(rawLabels).map(([k, v]) => [k, v === null || v === undefined ? "" : String(v)]),
  );
  const rules = rawRules.filter(isRecord) as RelabelRule[];

  if (rules.length === 0) return empty("The relabel_configs list is empty.");

  const result = applyRelabel(labels, rules);
  const findings: Finding[] = [];

  for (const error of result.errors) {
    findings.push(f(
      "RELABEL-CONFIG-ERROR", "critical", "validity",
      error, "relabel_configs",
      "Prometheus refuses to load a configuration with this problem, so the rule set as written would not start rather than behaving unexpectedly.",
      "Correct the rule before deploying. The trace below shows what the remaining rules would do.",
    ));
  }

  // The anchoring trap, detected rather than described: a regex that would have
  // matched as a substring but did not match anchored.
  rules.forEach((rule, i) => {
    const step = result.steps.find((s) => s.index === i + 1);
    if (step === undefined || step.matched) return;
    const regexText = rule.regex ?? "(.*)";
    let loose: RegExp;
    try { loose = new RegExp(regexText); } catch { return; }
    if (!loose.test(step.sourceValue)) return;
    findings.push(f(
      "RELABEL-ANCHORED", "critical", "validity",
      `Rule ${i + 1}: the regex matches part of "${step.sourceValue}" but not the whole of it`,
      `rule ${i + 1}`,
      "Prometheus anchors every relabel regex as ^(?:...)$ before matching. A pattern written as a substring search therefore does not match, and for a keep rule that means every target is dropped with nothing logged. This is the single most common relabeling mistake.",
      `Wrap the pattern so it covers the whole value: regex: '.*${regexText}.*' matches as a substring search would, and an explicit anchor is clearer than relying on one.`,
      `"${regexText}" against "${step.sourceValue}"`,
    ));
  });

  // A replace that did nothing.
  const noOps = result.steps.filter((s) => s.action === "replace" && !s.matched);
  if (noOps.length > 0) {
    findings.push(f(
      "RELABEL-REPLACE-NOOP", "high", "reliability",
      `${noOps.length} replace rule${noOps.length === 1 ? "" : "s"} did nothing, because the regex did not match`,
      noOps.map((s) => `rule ${s.index}`).join(", "),
      "A replace whose regex does not match is a silent no-op: the target label keeps whatever it already had, nothing is logged, and the configuration looks correct. This is what makes a mistyped regex present as a service discovery problem.",
      "Check the source value in the trace below against the regex. An empty source value usually means the source label does not exist on this target.",
      noOps.map((s) => `rule ${s.index}: "${s.sourceValue}"`).join("; "),
    ));
  }

  // Source labels that do not exist.
  const missing = new Set<string>();
  rules.forEach((rule) => {
    for (const name of rule.source_labels ?? []) {
      if (!(name in labels)) missing.add(name);
    }
  });
  if (missing.size > 0) {
    findings.push(f(
      "RELABEL-MISSING-SOURCE", "medium", "reliability",
      `${missing.size} source label${missing.size === 1 ? " does" : "s do"} not exist on this target: ${[...missing].join(", ")}`,
      "source_labels",
      "A missing label contributes an empty string rather than failing, so the concatenated value is empty or is just separators. Against the default regex of (.*) that still matches, which is why the rule appears to work and produces nothing.",
      "Check the name against what service discovery actually provides. __meta_ labels exist during relabel_configs and are gone by metric_relabel_configs, which is the usual reason a name is right and the label is absent.",
    ));
  }

  // Scratch labels that will vanish.
  const survived = afterDiscard(result.final);
  const discarded = Object.keys(result.final).filter((n) => !(n in survived));
  if (discarded.length > 0 && !result.dropped) {
    findings.push(f(
      "RELABEL-UNDERSCORE-DISCARDED", "medium", "reliability",
      `${discarded.length} label${discarded.length === 1 ? "" : "s"} will be discarded after relabeling: ${discarded.join(", ")}`,
      "__ labels",
      "Every label beginning with a double underscore is removed once relabeling finishes, with __name__ the only exception. Labels built for intermediate use are meant to go; a label built to keep is not.",
      "If one of these was meant to survive, copy it to a name without the prefix in a later rule. If it is scratch, the __tmp_ prefix is the convention that says so.",
      discarded.join(", "),
    ));
  }

  // labeldrop and labelkeep taking source_labels.
  rules.forEach((rule, i) => {
    const action = rule.action ?? "replace";
    if ((action === "labeldrop" || action === "labelkeep") && (rule.source_labels ?? []).length > 0) {
      findings.push(f(
        "RELABEL-LABELDROP-SOURCE", "critical", "validity",
        `Rule ${i + 1}: ${action} was given source_labels`,
        `rule ${i + 1}`,
        "These actions match against label NAMES and ignore values entirely, so source_labels means nothing to them. Prometheus rejects the configuration outright rather than ignoring the field.",
        `Remove source_labels from the rule. The regex alone selects which label names ${action === "labeldrop" ? "are removed" : "are kept"}.`,
      ));
    }
  });

  const lines: string[] = [];
  lines.push("Input labels");
  for (const [k, v] of Object.entries(labels)) lines.push(`  ${k} = ${v}`);
  lines.push("");
  for (const step of result.steps) {
    lines.push(`Rule ${step.index}  ${step.action}`);
    lines.push(`  source value  "${step.sourceValue}"`);
    lines.push(`  regex         ${step.matched ? "MATCHED" : "did not match"}`);
    lines.push(`  result        ${step.outcome}`);
    lines.push("");
  }
  if (result.dropped) {
    lines.push("TARGET DROPPED. Rules after this point did not run.");
  } else {
    lines.push("Final labels");
    for (const [k, v] of Object.entries(result.final)) lines.push(`  ${k} = ${v}`);
    lines.push("");
    lines.push("After the __ labels are discarded, which is what gets stored");
    for (const [k, v] of Object.entries(survived)) lines.push(`  ${k} = ${v}`);
  }

  return {
    verdict: result.dropped
      ? {
        ok: true,
        title: "The target is dropped",
        detail: `Rule ${result.steps[result.steps.length - 1]?.index} removed it. Rules after that one never ran.`,
      }
      : {
        ok: true,
        title: `Target kept, with ${Object.keys(survived).length} label${Object.keys(survived).length === 1 ? "" : "s"}`,
        detail: `${result.steps.length} rule${result.steps.length === 1 ? "" : "s"} applied. The trace shows what each one matched and changed.`,
      },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Trace",
  };
}
