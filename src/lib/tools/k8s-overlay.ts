// The workbench half of the four overlay and templating tools.
//
// Split from `kustomize.ts`, `go-template.ts` and `helm-validate.ts` the way
// `avro-analyze.ts` is split from `avro-schema.ts`: those three know nothing
// about a page, and everything that turns one into a verdict lives here.
//
// The four:
//
//   analyzeKustomizeBuild   a kustomization plus inline resources, built
//   analyzeGoTemplate       a Helm template rendered against values
//   analyzeHelmChart        Chart.yaml and values.schema.json, without rendering
//   analyzeValuesDiff       two values.yaml documents compared

import type { AnalysisResult, Finding } from "./findings";
import { parseYaml } from "./yaml-lint";
import {
  buildKustomization,
  readKustomization,
  splitInput,
} from "./kustomize";
import {
  renderTemplate,
  unsupportedFindings,
  type TemplateValue,
} from "./go-template";
import { validateChart } from "./helm-validate";

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  line?: number,
): Finding => ({ id, severity, lens, title, resource, detail, fix, line });

/** Render a document tree back to YAML. Small on purpose: no anchors, no tags. */
export const toYaml = (value: unknown, indent = 0): string => {
  const pad = " ".repeat(indent);

  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (value === "") return '""';
    if (value.includes("\n")) {
      return `|-\n${value.split("\n").map((l) => `${pad}  ${l}`).join("\n")}`;
    }
    if (/^[\s]|[\s]$|^[-?:,[\]{}#&*!|>'"%@`]|: | #|^(true|false|null|yes|no|on|off|~)$|^-?\d+(\.\d+)?$/i.test(value)) {
      return JSON.stringify(value);
    }
    return value;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (item !== null && typeof item === "object") {
          const body = toYaml(item, indent + 2).replace(/^\s+/, "");
          return `${pad}- ${body}`;
        }
        return `${pad}- ${toYaml(item, indent)}`;
      })
      .join("\n");
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  return entries
    .map(([key, item]) => {
      if (item !== null && typeof item === "object" && !Array.isArray(item) && Object.keys(item).length > 0) {
        return `${pad}${key}:\n${toYaml(item, indent + 2)}`;
      }
      if (Array.isArray(item) && item.length > 0) {
        return `${pad}${key}:\n${toYaml(item, indent + 2)}`;
      }
      return `${pad}${key}: ${toYaml(item, indent)}`;
    })
    .join("\n");
};

const renderDocuments = (documents: unknown[]): string =>
  documents.map((doc) => toYaml(doc)).join("\n---\n");

// ---------------------------------------------------------------------------
// 1. Kustomize build
// ---------------------------------------------------------------------------

export const analyzeKustomizeBuild = (source: string): AnalysisResult => {
  const parsed = parseYaml(source);
  if (!parsed.verdict.ok) return { verdict: parsed.verdict, findings: [] };

  const { kustomization: raw, resources } = splitInput(parsed.documents);

  if (!raw) {
    return {
      verdict: {
        ok: false,
        title: "No kustomization found",
        detail:
          "Paste your `kustomization.yaml` and the resources it lists, separated by `---`. This page has no filesystem, so a `resources:` entry naming a path cannot be followed and the documents have to be pasted in alongside.",
      },
      findings: [],
    };
  }

  const kustomization = readKustomization(raw);
  const { documents, findings } = buildKustomization(kustomization, resources);

  if (documents.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "The kustomization parsed and there is nothing to build",
        detail:
          kustomization.unresolvable.length > 0
            ? `Every resource it names is a path or a remote reference, which this page cannot follow. Paste the documents themselves after the kustomization, separated by \`---\`.`
            : "No resource documents were pasted alongside the kustomization.",
      },
      findings,
    };
  }

  const skipped = kustomization.unresolvable.length;

  return {
    verdict: {
      ok: skipped === 0,
      title:
        skipped === 0
          ? `Built ${documents.length} document${documents.length === 1 ? "" : "s"}`
          : `Built ${documents.length} document${documents.length === 1 ? "" : "s"}, with ${skipped} reference${skipped === 1 ? "" : "s"} skipped`,
      detail:
        skipped === 0
          ? "Transformers were applied in kustomize's own order, which is not the order of the fields in the file: patches first, then names, then labels and annotations, then images and replicas. A namePrefix therefore lands on a name a patch may already have changed."
          : "The skipped references are listed below. What is built is built from the pasted documents only, so anything those references would have contributed is missing from the output rather than being wrong in it.",
    },
    findings,
    formatted: renderDocuments(documents),
    formattedLabel: "Built output",
    formattedNote:
      "Re-serialised from the parsed tree, so comments and key order from your input are not preserved. Compare against `kustomize build` before relying on it.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Go template tester
// ---------------------------------------------------------------------------

export interface TemplateInput {
  template: string;
  values: string;
}

export const analyzeGoTemplate = (input: TemplateInput): AnalysisResult => {
  let values: TemplateValue = {};

  if (input.values.trim() !== "") {
    const parsed = parseYaml(input.values);
    if (!parsed.verdict.ok) {
      return {
        verdict: {
          ok: false,
          title: "The values are not valid YAML",
          detail: parsed.verdict.detail,
          line: parsed.verdict.line,
        },
        findings: [],
      };
    }
    values = (parsed.documents[0] ?? {}) as TemplateValue;
  }

  const result = renderTemplate({ template: input.template, values });
  const findings = unsupportedFindings(result);

  if (result.error) {
    return {
      verdict: {
        ok: false,
        title: "The template did not render",
        detail: result.error.message,
        line: result.error.line,
      },
      findings,
    };
  }

  // Rendering to YAML that does not parse is the commonest chart bug, and it is
  // almost always indentation from `indent` where `nindent` was meant.
  const rendered = parseYaml(result.output);
  if (!rendered.verdict.ok && result.output.trim() !== "") {
    findings.push(finding(
      "GT900", "high", "validity",
      "The rendered output is not valid YAML",
      "(output)",
      `${rendered.verdict.detail} This is what a chart does when a template renders but produces something the API server will not accept, and it is nearly always indentation: \`indent\` where \`nindent\` was meant, or a value that needed \`quote\` and did not get it.`,
      "Check the indentation around the block that failed. `nindent` prepends a newline and `indent` does not, which is the difference that produces this.",
      rendered.verdict.line,
    ));
  }

  const blocked = result.unsupported.length;

  return {
    verdict: {
      ok: blocked === 0 && rendered.verdict.ok,
      title:
        blocked === 0
          ? rendered.verdict.ok
            ? "Rendered, and the output parses as YAML"
            : "Rendered, and the output is not valid YAML"
          : `Rendered, with ${blocked} construct${blocked === 1 ? "" : "s"} this engine does not implement`,
      detail:
        blocked === 0
          ? "Everything in this template is implemented here. That is not the same as agreeing with Helm: this is a subset of Go templates plus about forty Sprig functions, and the output should be checked against `helm template` before it matters."
          : "Each unimplemented construct rendered as empty, so the output below is missing whatever it would have produced. They are listed individually rather than summarised, because a template engine that quietly drops a construct produces output that looks complete and is wrong.",
    },
    findings,
    formatted: result.output,
    formattedLabel: "Rendered output",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Helm chart validator
// ---------------------------------------------------------------------------

export interface ChartInput {
  chart: string;
  values: string;
  schema: string;
}

export const analyzeHelmChart = (input: ChartInput): AnalysisResult => analyzeChartInput(input);

const analyzeChartInput = (input: ChartInput): AnalysisResult => {
  if (input.chart.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Paste a Chart.yaml",
        detail:
          "This page checks a chart's metadata, its values and its values.schema.json against each other. It deliberately does not render templates, which is what `helm template` is for and what a linter cannot do.",
      },
      findings: [],
    };
  }

  const chart = parseYaml(input.chart);
  if (!chart.verdict.ok) {
    return { verdict: { ...chart.verdict, title: "Chart.yaml is not valid YAML" }, findings: [] };
  }

  let values: unknown = {};
  if (input.values.trim() !== "") {
    const parsed = parseYaml(input.values);
    if (!parsed.verdict.ok) {
      return { verdict: { ...parsed.verdict, title: "values.yaml is not valid YAML" }, findings: [] };
    }
    values = parsed.documents[0] ?? {};
  }

  let schema: unknown;
  if (input.schema.trim() !== "") {
    try {
      schema = JSON.parse(input.schema);
    } catch (error) {
      return {
        verdict: {
          ok: false,
          title: "values.schema.json is not valid JSON",
          detail: String(error),
        },
        findings: [],
      };
    }
  }

  const findings = validateChart(chart.documents[0] ?? {}, values, schema);
  const blocking = findings.filter((f) => f.severity === "critical").length;

  return {
    verdict: {
      ok: blocking === 0,
      title:
        blocking === 0
          ? findings.length === 0
            ? "This chart's metadata and values are consistent"
            : `Consistent, with ${findings.length} thing${findings.length === 1 ? "" : "s"} worth knowing`
          : `${blocking} problem${blocking === 1 ? "" : "s"} Helm will reject`,
      detail:
        "This checks the metadata, the values and the schema against each other. It does NOT render templates, so it cannot tell you the chart produces valid Kubernetes objects: only `helm template` can, and the template tester on this site renders a single template against values.",
    },
    findings,
  };
};

// ---------------------------------------------------------------------------
// 4. Helm values diff
// ---------------------------------------------------------------------------

/** Every leaf path in a values tree, as dotted keys. */
const flatten = (value: unknown, prefix = ""): Map<string, unknown> => {
  const out = new Map<string, unknown>();
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    if (prefix !== "") out.set(prefix, value);
    return out;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0 && prefix !== "") {
    out.set(prefix, {});
    return out;
  }
  for (const [key, child] of entries) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    for (const [k, v] of flatten(child, path)) out.set(k, v);
  }
  return out;
};

const show = (value: unknown): string =>
  value === undefined ? "(absent)" : typeof value === "object" ? JSON.stringify(value) : String(value);

export interface ValuesDiffInput {
  left: string;
  right: string;
  leftLabel: string;
  rightLabel: string;
}

export const analyzeValuesDiff = (input: ValuesDiffInput): AnalysisResult => {
  const leftParsed = parseYaml(input.left);
  const rightParsed = parseYaml(input.right);

  if (!leftParsed.verdict.ok) {
    return { verdict: { ...leftParsed.verdict, title: `${input.leftLabel} is not valid YAML` }, findings: [] };
  }
  if (!rightParsed.verdict.ok) {
    return { verdict: { ...rightParsed.verdict, title: `${input.rightLabel} is not valid YAML` }, findings: [] };
  }

  const left = flatten(leftParsed.documents[0] ?? {});
  const right = flatten(rightParsed.documents[0] ?? {});
  const findings: Finding[] = [];

  const keys = [...new Set([...left.keys(), ...right.keys()])].sort();
  let changed = 0;
  let onlyLeft = 0;
  let onlyRight = 0;

  const lines: string[] = [];

  for (const key of keys) {
    const inLeft = left.has(key);
    const inRight = right.has(key);
    const a = left.get(key);
    const b = right.get(key);

    if (inLeft && !inRight) {
      onlyLeft += 1;
      lines.push(`- ${key}: ${show(a)}`);
      findings.push(finding(
        "HVD001", "medium", "validity",
        `\`${key}\` is only in ${input.leftLabel}`,
        key,
        `A key present in one values file and absent from the other falls back to the chart's own default, which is a third value neither file states. That is where an override silently stops applying.`,
        `Add \`${key}\` to ${input.rightLabel}, or confirm the chart default is what you want there.`,
      ));
      continue;
    }
    if (!inLeft && inRight) {
      onlyRight += 1;
      lines.push(`+ ${key}: ${show(b)}`);
      findings.push(finding(
        "HVD002", "medium", "validity",
        `\`${key}\` is only in ${input.rightLabel}`,
        key,
        "The other side falls back to the chart's own default here.",
        `Add \`${key}\` to ${input.leftLabel}, or confirm the chart default is what you want there.`,
      ));
      continue;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      changed += 1;
      lines.push(`~ ${key}: ${show(a)}  ->  ${show(b)}`);

      // A type change between the two is worth its own finding: Helm's merge is
      // by key and a list replaces rather than merges, which is the behaviour
      // that surprises people most.
      if (Array.isArray(a) !== Array.isArray(b) || typeof a !== typeof b) {
        findings.push(finding(
          "HVD003", "high", "validity",
          `\`${key}\` changes type between the two`,
          key,
          `${show(a)} and ${show(b)} are different types. Helm merges values by key and a list REPLACES rather than merging, so an override that changes a scalar into a list, or shortens one, discards everything the other side had.`,
          "Check that the override is meant to replace rather than extend. There is no way to append to a list through values.",
        ));
      }
      continue;
    }
    lines.push(`  ${key}: ${show(a)}`);
  }

  const total = changed + onlyLeft + onlyRight;

  return {
    verdict: {
      ok: total === 0,
      title:
        total === 0
          ? "These two are identical"
          : `${total} difference${total === 1 ? "" : "s"}: ${changed} changed, ${onlyLeft} only in ${input.leftLabel}, ${onlyRight} only in ${input.rightLabel}`,
      detail:
        total === 0
          ? "Every leaf path holds the same value in both files."
          : "Compared by flattened leaf path rather than line by line, so a key moved to a different position in the file is not reported as a change. A key present in only one side falls back to the chart's own default there, which is a third value neither file states.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Every leaf path",
    formattedNote: "`~` changed, `+` only in the second, `-` only in the first.",
    formattedApply: false,
  };
};
