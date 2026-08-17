// OpenTelemetry Collector configuration.
//
// The Collector's config has one property that produces more silent failures
// than everything else combined: **a component you configure does nothing until
// you also reference it in a pipeline.** The top-level `receivers`, `processors`
// and `exporters` blocks are DECLARATIONS. `service.pipelines` is what wires
// them. A perfectly written exporter that is missing from the pipeline list
// starts, validates, logs nothing, and drops every span.
//
// The other rules worth having:
//
//   - A component referenced in a pipeline but never declared is a STARTUP
//     error, which is the good failure: loud and immediate.
//   - Processor order is the order of the list, and it matters.
//     `memory_limiter` belongs first, because a limiter placed after an
//     expensive processor cannot protect the memory that processor already used.
//   - The `logging` exporter was renamed `debug`. Configs written before that
//     rename still appear in every tutorial.
//   - The OTLP receiver's default endpoint moved from `0.0.0.0:4317` to
//     `localhost:4317`. A config that relied on the old default silently stops
//     accepting traffic from outside the container.
//
// It validates STRUCTURE and wiring, not component settings: there are hundreds
// of components and their options change every release, so a bundled schema
// would rot exactly the way the price tables this repo refuses to ship would.
// The page says so.

import { load } from "js-yaml";
import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const SIGNALS = ["traces", "metrics", "logs", "profiles"];

/** The processor order the Collector documentation recommends. */
const ORDER_HINTS: Array<{ name: string; position: "first" | "late" }> = [
  { name: "memory_limiter", position: "first" },
  { name: "batch", position: "late" },
];

/** Components renamed upstream, with what replaced them. */
export const RENAMED: Record<string, { to: string; when: string; kind: string }> = {
  logging: { to: "debug", when: "v0.86.0, and the alias was removed in v0.92.0", kind: "exporter" },
  jaeger: { to: "otlp", when: "the Jaeger receiver and exporter were removed after Jaeger adopted OTLP natively", kind: "component" },
  opencensus: { to: "otlp", when: "OpenCensus reached end of life", kind: "component" },
};

const names = (value: unknown): string[] =>
  isRecord(value) ? Object.keys(value) : [];

/** `otlp/2` and `otlp` are the same component TYPE with different instance ids. */
export const componentType = (id: string): string => id.split("/")[0];

export interface Pipeline {
  name: string;
  signal: string;
  receivers: string[];
  processors: string[];
  exporters: string[];
}

export function analyzeOtelConfig(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste an OpenTelemetry Collector config." },
      findings: [],
    };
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

  if (!isRecord(doc)) {
    return {
      verdict: { ok: false, title: "Not a Collector config", detail: "The document should be a mapping with receivers, exporters and a service block." },
      findings: [],
    };
  }

  const declared = {
    receivers: names(doc.receivers),
    processors: names(doc.processors),
    exporters: names(doc.exporters),
    extensions: names(doc.extensions),
    connectors: names(doc.connectors),
  };

  const service = isRecord(doc.service) ? doc.service : {};
  const rawPipelines = isRecord(service.pipelines) ? service.pipelines : {};
  const serviceExtensions = Array.isArray(service.extensions) ? service.extensions.map(String) : [];

  const pipelines: Pipeline[] = Object.entries(rawPipelines).map(([name, body]) => {
    const b = isRecord(body) ? body : {};
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
    return {
      name,
      signal: name.split("/")[0],
      receivers: list(b.receivers),
      processors: list(b.processors),
      exporters: list(b.exporters),
    };
  });

  const findings: Finding[] = [];

  if (pipelines.length === 0) {
    findings.push(f(
      "OTEL-NO-PIPELINES", "critical", "validity",
      "There are no pipelines under service.pipelines",
      "service",
      "Nothing the config declares is active without a pipeline referencing it. A Collector with no pipelines starts, reports itself healthy, and processes nothing at all.",
      "Add at least one, such as service.pipelines.traces with a receiver and an exporter.",
    ));
  }

  // Used sets, per kind. A connector counts as both an exporter and a receiver,
  // which is the whole point of a connector and the reason it is easy to think
  // one is unused.
  const used = {
    receivers: new Set<string>(),
    processors: new Set<string>(),
    exporters: new Set<string>(),
  };
  for (const p of pipelines) {
    p.receivers.forEach((x) => used.receivers.add(x));
    p.processors.forEach((x) => used.processors.add(x));
    p.exporters.forEach((x) => used.exporters.add(x));
  }

  // 1. Declared but never referenced. THE silent failure.
  for (const kind of ["receivers", "processors", "exporters"] as const) {
    const orphans = declared[kind].filter((id) => !used[kind].has(id) && !declared.connectors.includes(id));
    if (orphans.length > 0) {
      findings.push(f(
        `OTEL-UNUSED-${kind.toUpperCase()}`, "critical", "reliability",
        `${orphans.length} ${kind.slice(0, -1)}${orphans.length === 1 ? "" : "s"} declared and never used in a pipeline: ${orphans.join(", ")}`,
        kind,
        "The top-level blocks are declarations. A component is only active once a pipeline lists it, and an unreferenced one is silently inert: the Collector starts, validates the config, logs nothing, and the component never runs. For an exporter that means telemetry is being dropped.",
        `Add ${orphans.join(", ")} to the relevant pipeline's ${kind} list, or delete the declaration so the config says what it does.`,
        orphans.join(", "),
      ));
    }
  }

  const unusedExtensions = declared.extensions.filter((id) => !serviceExtensions.includes(id));
  if (unusedExtensions.length > 0) {
    findings.push(f(
      "OTEL-UNUSED-EXTENSIONS", "high", "reliability",
      `${unusedExtensions.length} extension${unusedExtensions.length === 1 ? "" : "s"} declared and not enabled: ${unusedExtensions.join(", ")}`,
      "extensions",
      "Extensions are enabled by service.extensions, not by being declared. A health_check or pprof extension that is only declared does not listen, so a readiness probe pointed at it fails and the Collector looks broken when the config looks complete.",
      `Add ${unusedExtensions.join(", ")} to service.extensions.`,
    ));
  }

  // 2. Referenced but not declared. A startup error.
  for (const p of pipelines) {
    for (const kind of ["receivers", "processors", "exporters"] as const) {
      const missing = p[kind].filter((id) => !declared[kind].includes(id) && !declared.connectors.includes(id));
      if (missing.length === 0) continue;
      findings.push(f(
        "OTEL-UNDECLARED", "critical", "validity",
        `Pipeline ${p.name} references ${kind} that are not declared: ${missing.join(", ")}`,
        p.name,
        "The Collector refuses to start with this, which is the good failure mode: it is loud and it happens immediately rather than in production.",
        `Declare ${missing.join(", ")} under the top-level ${kind} block, or correct the name. Note that ids are exact: otlp and otlp/2 are different instances.`,
      ));
    }
  }

  // 3. Pipeline shape.
  for (const p of pipelines) {
    if (!SIGNALS.includes(p.signal)) {
      findings.push(f(
        "OTEL-BAD-SIGNAL", "critical", "validity",
        `Pipeline "${p.name}" does not name a signal the Collector knows`,
        p.name,
        `A pipeline is named <signal> or <signal>/<name>, where the signal is one of ${SIGNALS.join(", ")}. Anything else fails at startup.`,
        `Rename it, for example ${SIGNALS[0]}/${p.name}.`,
      ));
    }
    if (p.receivers.length === 0) {
      findings.push(f(
        "OTEL-PIPELINE-NO-RECEIVER", "critical", "validity",
        `Pipeline ${p.name} has no receivers`,
        p.name,
        "A pipeline with nothing feeding it cannot start. The Collector rejects the config.",
        "Add a receiver, or remove the pipeline.",
      ));
    }
    if (p.exporters.length === 0) {
      findings.push(f(
        "OTEL-PIPELINE-NO-EXPORTER", "critical", "validity",
        `Pipeline ${p.name} has no exporters`,
        p.name,
        "Data enters and has nowhere to go. The Collector rejects this rather than discarding silently, which is the one case where dropping data is a startup error instead of a runtime surprise.",
        "Add an exporter to the pipeline.",
      ));
    }

    // 4. Processor order.
    for (const hint of ORDER_HINTS) {
      const at = p.processors.findIndex((id) => componentType(id) === hint.name);
      if (at === -1) continue;
      if (hint.position === "first" && at !== 0) {
        findings.push(f(
          "OTEL-LIMITER-NOT-FIRST", "high", "reliability",
          `memory_limiter is processor ${at + 1} of ${p.processors.length} in ${p.name}, not the first`,
          p.name,
          "Processors run in list order. A limiter placed after other processors cannot protect the memory those processors have already allocated, so the Collector can still be killed by the allocation the limiter exists to prevent.",
          `Move memory_limiter to the front: processors: [memory_limiter, ${p.processors.filter((x) => componentType(x) !== "memory_limiter").join(", ")}].`,
          `[${p.processors.join(", ")}]`,
        ));
      }
      if (hint.position === "late" && at === 0 && p.processors.length > 1) {
        findings.push(f(
          "OTEL-BATCH-FIRST", "medium", "cost",
          `batch is the first processor in ${p.name}`,
          p.name,
          "Batching before the processors that drop or sample data means the work of batching is done on records that are then thrown away, and it puts the batch buffer in front of memory_limiter rather than behind it.",
          "Put batch last among the processors, after anything that filters, samples or transforms.",
        ));
      }
    }
    if (p.processors.length > 0 && !p.processors.some((id) => componentType(id) === "batch")) {
      findings.push(f(
        "OTEL-NO-BATCH", "medium", "cost",
        `Pipeline ${p.name} has no batch processor`,
        p.name,
        "Without batching, every record is exported on its own. That multiplies outbound requests, and on a metered backend it multiplies the bill for the same data.",
        "Add batch as the last processor. The Collector documentation recommends it on every pipeline.",
      ));
    }
  }

  // 5. Renamed and removed components.
  for (const kind of ["receivers", "processors", "exporters", "extensions"] as const) {
    for (const id of declared[kind]) {
      const rename = RENAMED[componentType(id)];
      if (rename === undefined) continue;
      findings.push(f(
        "OTEL-RENAMED-COMPONENT", "high", "validity",
        `"${id}" was renamed or removed upstream`,
        id,
        `The ${componentType(id)} ${rename.kind} is gone: ${rename.when}. A current Collector build fails to start on it, and most tutorials still show the old name.`,
        `Use ${rename.to} instead.`,
      ));
    }
  }

  // 6. The OTLP endpoint default change, which is a real deployment trap.
  const receivers = isRecord(doc.receivers) ? doc.receivers : {};
  for (const [id, body] of Object.entries(receivers)) {
    if (componentType(id) !== "otlp") continue;
    const protocols = isRecord(body) && isRecord(body.protocols) ? body.protocols : undefined;
    if (protocols === undefined) continue;
    for (const [proto, cfg] of Object.entries(protocols)) {
      const endpoint = isRecord(cfg) ? cfg.endpoint : undefined;
      if (endpoint === undefined || endpoint === null) {
        findings.push(f(
          "OTEL-OTLP-DEFAULT-HOST", "high", "reliability",
          `${id} ${proto} has no explicit endpoint, and the default changed to localhost`,
          id,
          "The OTLP receiver used to default to 0.0.0.0, and now defaults to localhost. In a container or a pod that means it stops accepting traffic from anywhere else, and the symptom is a Collector that is healthy and receives nothing.",
          `Set it explicitly. endpoint: 0.0.0.0:${proto === "grpc" ? "4317" : "4318"} to accept from outside, and localhost if that is genuinely what you want. Explicit is better either way, because the default has moved once already.`,
        ));
      }
    }
  }

  const panel: string[] = [];
  panel.push(`Declared: ${declared.receivers.length} receivers, ${declared.processors.length} processors, ${declared.exporters.length} exporters, ${declared.extensions.length} extensions`);
  panel.push("");
  for (const p of pipelines) {
    panel.push(`pipeline ${p.name}`);
    panel.push(`  receivers   ${p.receivers.join(", ") || "(none)"}`);
    panel.push(`  processors  ${p.processors.join(" -> ") || "(none)"}`);
    panel.push(`  exporters   ${p.exporters.join(", ") || "(none)"}`);
    panel.push("");
  }
  const inert = [
    ...declared.receivers.filter((x) => !used.receivers.has(x)),
    ...declared.processors.filter((x) => !used.processors.has(x)),
    ...declared.exporters.filter((x) => !used.exporters.has(x)),
  ];
  panel.push(inert.length === 0
    ? "Every declared component is referenced by a pipeline."
    : `INERT, declared but in no pipeline: ${inert.join(", ")}`);

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that stop this working`
        : findings.some((x) => x.severity === "high")
          ? `${pipelines.length} pipeline${pipelines.length === 1 ? "" : "s"}, with something worth checking`
          : `${pipelines.length} pipeline${pipelines.length === 1 ? "" : "s"}, wired correctly`,
      detail: inert.length > 0
        ? `${inert.length} declared component${inert.length === 1 ? " is" : "s are"} in no pipeline and therefore inert.`
        : "Every declared component is referenced by a pipeline.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Wiring",
  };
}
