// Generic YAML validation, and conversion between YAML and JSON.
//
// The Kubernetes validator is this plus a large pile of Kubernetes rules. This
// page exists separately because "yaml validator" is a far bigger search than
// "kubernetes yaml validator", and most of what goes wrong with YAML has
// nothing to do with Kubernetes: it is tabs, indentation, and the handful of
// unquoted values that change type on you.

import { dump } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";
import { parseJson } from "./json-lint";
import { formatYaml, lintYamlLines, parseYaml } from "./yaml-lint";

const describe = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `a list of ${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  if (value === null || value === undefined) return "empty";
  if (typeof value === "object") {
    const keys = Object.keys(value as object).length;
    return `a mapping with ${keys} top-level key${keys === 1 ? "" : "s"}`;
  }
  return `a single ${typeof value} value`;
};

export const analyzeYamlDocument = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste some YAML to validate it.",
      },
      findings: [],
    };
  }

  // The line-based rules run first and survive a parse failure, which is when
  // "there is a tab on line 12" is most useful.
  const findings: Finding[] = lintYamlLines(src);
  const cleaned = formatYaml(src);
  const formatted = cleaned !== src.replace(/\r\n/g, "\n") ? cleaned : undefined;

  const { verdict, documents } = parseYaml(src);

  if (!verdict.ok) {
    return {
      verdict,
      findings,
      formatted,
      formattedLabel: "Cleaned up (whitespace only)",
      formattedNote:
        "Tabs converted to spaces, trailing whitespace stripped, line endings normalised. Comments, key order and quoting are untouched.",
    };
  }

  const real = documents.filter((d) => d !== null && d !== undefined);
  const shapes = real.map(describe);

  return {
    verdict: {
      ...verdict,
      detail:
        real.length === 0
          ? "The file parses, but there is nothing in it."
          : real.length === 1
            ? `Parses cleanly as ${shapes[0]}.`
            : `Parses cleanly as ${real.length} documents: ${shapes.join(", ")}.`,
    },
    findings,
    formatted,
    formattedLabel: "Cleaned up (whitespace only)",
    formattedNote:
      "Tabs converted to spaces, trailing whitespace stripped, line endings normalised, final newline added. Comments, key order and quoting are left exactly as written, which is why this is not a full reformat.",
  };
};

// --- conversion ------------------------------------------------------------

/** Guess which way round the input is, so the tool needs no mode switch. */
const looksLikeJson = (src: string): boolean => {
  const t = src.trim();
  return (t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"));
};

export const convertYamlJson = (src: string): AnalysisResult => {
  const trimmed = src.trim();

  if (trimmed === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "Paste YAML or JSON. The direction is detected automatically.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  if (looksLikeJson(trimmed)) {
    // --- JSON in, YAML out -------------------------------------------------
    const parsed = parseJson(trimmed);
    if (!parsed.verdict.ok) {
      return { verdict: parsed.verdict, findings: parsed.findings };
    }

    const yaml = dump(parsed.value, {
      indent: 2,
      lineWidth: -1,
      noRefs: true,
      quotingType: '"',
      sortKeys: false,
    });

    // Going to YAML can create the type traps YAML is famous for, so warn
    // about the specific strings that will change meaning on the way back.
    const risky = /^(y|n|yes|no|on|off|true|false|null|~)$/i;
    const walk = (node: unknown, path: string) => {
      if (typeof node === "string") {
        if (risky.test(node.trim())) {
          findings.push({
            id: "CONVERT_YAML_TYPE_TRAP",
            severity: "medium",
            lens: "validity",
            title: `"${node}" at ${path} becomes ambiguous in YAML`,
            resource: path,
            detail:
              "It is unambiguously a string in JSON. In YAML, parsers following the 1.1 spec (which includes the Go library Kubernetes uses) read it as a boolean or null instead. The output below quotes it, so this file is safe: the risk is somebody removing the quotes later.",
            fix: "Leave the quotes in place. This is the Norway problem, named for the country code NO.",
          });
        }
        return;
      }
      if (Array.isArray(node)) {
        node.forEach((v, i) => walk(v, `${path}[${i}]`));
        return;
      }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          walk(v, path === "" ? k : `${path}.${k}`);
        }
      }
    };
    walk(parsed.value, "");

    return {
      verdict: {
        ok: true,
        title: "Converted JSON to YAML",
        detail:
          "Direction detected from the input. Key order is preserved, and values that YAML would otherwise misread are quoted.",
      },
      findings: [...parsed.findings, ...findings],
      formatted: yaml,
      formattedLabel: "YAML",
      formattedApply: false,
    };
  }

  // --- YAML in, JSON out ---------------------------------------------------
  const { verdict, documents } = parseYaml(trimmed);
  if (!verdict.ok) {
    return { verdict, findings: lintYamlLines(trimmed) };
  }

  const real = documents.filter((d) => d !== undefined);

  if (real.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "The YAML parses but contains no documents.",
      },
      findings: [],
    };
  }

  if (real.length > 1) {
    findings.push({
      id: "CONVERT_MULTI_DOCUMENT",
      severity: "medium",
      lens: "validity",
      title: `${real.length} YAML documents became a JSON array`,
      resource: "document",
      detail:
        "JSON has no equivalent of the --- separator, so a multi-document YAML file can only become an array of documents. Anything expecting a single object will reject it.",
      fix: "Convert one document at a time if the consumer expects a single object.",
    });
  }

  if (/^\s*#|\s#\s/m.test(trimmed)) {
    findings.push({
      id: "CONVERT_COMMENTS_LOST",
      severity: "low",
      lens: "validity",
      title: "Comments are dropped, because JSON has none",
      resource: "document",
      detail:
        "The input has comments and the output cannot carry them. This is not a limitation of the tool: JSON has no comment syntax at all, which is one of the main reasons config files are written in YAML.",
      fix: "Keep the YAML as the source of truth and treat the JSON as generated output.",
    });
  }

  if (/&\w+|\*\w+/.test(trimmed)) {
    findings.push({
      id: "CONVERT_ANCHORS_EXPANDED",
      severity: "medium",
      lens: "validity",
      title: "Anchors and aliases were expanded, not preserved",
      resource: "document",
      detail:
        "YAML anchors (&name) and aliases (*name) let a document reuse a block. JSON has no such mechanism, so each reference is written out in full. The result is correct and larger, and editing one copy no longer changes the others.",
      fix: "Nothing to fix, but be aware the output has lost the relationship the anchors expressed.",
    });
  }

  const value = real.length === 1 ? real[0] : real;
  const json = `${JSON.stringify(value, null, 2)}\n`;

  return {
    verdict: {
      ok: true,
      title: "Converted YAML to JSON",
      detail: `Direction detected from the input. ${real.length === 1 ? `The document is ${describe(real[0])}.` : `${real.length} documents became a JSON array.`}`,
    },
    findings,
    formatted: json,
    formattedLabel: "JSON",
    formattedApply: false,
  };
};
