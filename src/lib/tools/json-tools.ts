// Standalone JSON validation and formatting.
//
// The parser itself is `json-lint.ts`, written for the IAM tool and reused
// here unchanged. What this adds is the generic-JSON layer: pretty printing,
// minifying, and the checks that matter for any JSON rather than for a policy
// document specifically.
//
// The one worth knowing about is precision. JSON numbers are IEEE 754 doubles,
// so an integer above 2^53 silently loses accuracy: a Twitter/X id, a Discord
// snowflake or a database bigint pasted here comes back as a different number,
// with no error anywhere. Every JSON parser in every language does this. It is
// the most consequential thing about the format that nobody is told.

import type { AnalysisResult, Finding } from "./findings";
import { parseJson } from "./json-lint";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** Depth of the deepest nesting, so a pathological document can be reported. */
const depthOf = (value: unknown, depth = 0): number => {
  if (Array.isArray(value)) {
    return value.reduce<number>((max, v) => Math.max(max, depthOf(v, depth + 1)), depth);
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).reduce<number>(
      (max, v) => Math.max(max, depthOf(v, depth + 1)),
      depth,
    );
  }
  return depth;
};

const countNodes = (value: unknown): { keys: number; values: number } => {
  let keys = 0;
  let values = 0;
  const walk = (node: unknown) => {
    values++;
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node && typeof node === "object") {
      for (const [, v] of Object.entries(node as Record<string, unknown>)) {
        keys++;
        walk(v);
      }
    }
  };
  walk(value);
  return { keys, values };
};

/**
 * Integers the source text carries that a double cannot represent. Found by
 * scanning the raw text rather than the parsed value, because by the time it
 * is parsed the damage is already done and invisible.
 */
const findPrecisionLoss = (src: string): Array<{ raw: string; parsed: string; line: number }> => {
  const out: Array<{ raw: string; parsed: string; line: number }> = [];
  // Bare integers only: quoted ids are already safe, which is the fix.
  const pattern = /(^|[\s,:[{])(-?\d{16,})(?=[\s,\]}]|$)/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(src)) !== null) {
    const raw = match[2]!;
    let big: bigint;
    try {
      big = BigInt(raw);
    } catch {
      continue;
    }
    if (big <= MAX_SAFE && big >= -MAX_SAFE) continue;

    const parsed = String(Number(raw));
    if (parsed === raw) continue;

    out.push({
      raw,
      parsed,
      line: src.slice(0, match.index).split("\n").length,
    });
    if (out.length >= 8) break;
  }

  return out;
};

export const analyzeJson = (src: string): AnalysisResult => {
  const trimmed = src.trim();

  if (trimmed === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste some JSON to validate and format it.",
      },
      findings: [],
    };
  }

  const parsed = parseJson(trimmed);
  if (!parsed.verdict.ok) {
    return { verdict: parsed.verdict, findings: parsed.findings };
  }

  const findings: Finding[] = [...parsed.findings];
  const value = parsed.value;

  for (const hit of findPrecisionLoss(trimmed)) {
    findings.push({
      id: "JSON_PRECISION_LOSS",
      severity: "high",
      lens: "validity",
      title: `${hit.raw} cannot be represented exactly and becomes ${hit.parsed}`,
      resource: `line ${hit.line}`,
      line: hit.line,
      detail:
        "JSON numbers are IEEE 754 doubles, so integers above 9,007,199,254,740,991 lose accuracy. Every parser in every language does this silently, with no error. Snowflake ids, database bigints and financial amounts in minor units are the usual casualties.",
      fix: `Quote it as a string: "${hit.raw}". If you control the producer, emit large ids as strings, which is why APIs that hand out 64-bit ids do exactly that.`,
    });
  }

  const depth = depthOf(value);
  if (depth > 20) {
    findings.push({
      id: "JSON_DEEP_NESTING",
      severity: "low",
      lens: "validity",
      title: `Nested ${depth} levels deep`,
      resource: "document",
      detail:
        "Legal, and awkward. Some parsers impose a depth limit for denial-of-service reasons, and a deeply nested document is usually a sign that a structure grew rather than being designed.",
      fix: "No action needed unless a consumer rejects it. If one does, the limit is usually configurable.",
    });
  }

  const { keys, values } = countNodes(value);
  const minified = JSON.stringify(value);
  const pretty = `${JSON.stringify(value, null, 2)}\n`;
  const saved = trimmed.length - minified.length;

  const shape = Array.isArray(value)
    ? `an array of ${value.length} item${value.length === 1 ? "" : "s"}`
    : value === null
      ? "null"
      : typeof value === "object"
        ? `an object with ${Object.keys(value as object).length} top-level key${Object.keys(value as object).length === 1 ? "" : "s"}`
        : `a single ${typeof value} value`;

  return {
    verdict: {
      ok: true,
      title: "Valid JSON",
      detail: `Well-formed: ${shape}, ${keys} key${keys === 1 ? "" : "s"} and ${values} value${values === 1 ? "" : "s"} in total, nested ${depth} level${depth === 1 ? "" : "s"} deep.${saved > 20 ? ` Minifying would save ${saved.toLocaleString("en-US")} characters.` : ""}`,
    },
    findings,
    formatted: pretty === `${trimmed}\n` ? undefined : pretty,
    formattedLabel: "Formatted (2-space indent)",
    formattedNote:
      "Keys stay in the order they appear. Formatting cannot preserve comments, because JSON has none: if the input had any, it would not have parsed.",
  };
};

/** Minified output, for the second panel on the page. */
export const minifyJson = (src: string): string => {
  const parsed = parseJson(src.trim());
  return parsed.verdict.ok ? JSON.stringify(parsed.value) : "";
};
