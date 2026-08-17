// Harness for otel-collector.ts.
//
// The rule that matters is "declared but never referenced in a pipeline", and
// it has to be right in both directions: a false positive on a component that
// IS wired would train people to ignore the tool, and a false negative is the
// silent data loss it exists to catch.
//
// Connectors are the case that catches a naive implementation: a connector is
// referenced as an exporter in one pipeline and as a receiver in another, so
// checking each list against its own kind reports it unused twice.

import { analyzeOtelConfig, componentType, RENAMED } from "./otel-collector";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

const GOOD = `
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
processors:
  memory_limiter:
    limit_mib: 512
  batch: {}
exporters:
  otlphttp:
    endpoint: https://backend.example.com
extensions:
  health_check: {}
service:
  extensions: [health_check]
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, batch]
      exporters: [otlphttp]
`;

ok("empty input is not an error", analyzeOtelConfig("").findings.length === 0);
ok("bad YAML is reported", analyzeOtelConfig("a: [").verdict.title === "Could not parse the YAML");
ok("a non-mapping is reported", analyzeOtelConfig("- a\n- b").verdict.title === "Not a Collector config");

ok("componentType strips the instance name", componentType("otlp/2") === "otlp");
ok("and leaves a bare type alone", componentType("otlp") === "otlp");

// The clean config must be clean. A validator that fires on a correct config is
// worse than none.
{
  const r = analyzeOtelConfig(GOOD);
  ok("a correct config raises nothing critical", !r.findings.some((x) => x.severity === "critical"));
  ok("and nothing high", !r.findings.some((x) => x.severity === "high"));
  ok("and says every component is referenced", r.verdict.detail.includes("Every declared component"));
  silent("a correct config", r, "OTEL-UNUSED-EXPORTERS");
  silent("a correct config", r, "OTEL-LIMITER-NOT-FIRST");
  silent("a correct config", r, "OTEL-NO-BATCH");
  silent("a correct config", r, "OTEL-OTLP-DEFAULT-HOST");
}

// THE rule: an exporter that is declared and never wired.
{
  const r = analyzeOtelConfig(GOOD.replace("      exporters: [otlphttp]", "      exporters: [otlphttp]\nexporters_unused: {}")
    .replace("exporters:\n  otlphttp:", "exporters:\n  prometheus: {}\n  otlphttp:"));
  fires("a declared but unwired exporter", r, "OTEL-UNUSED-EXPORTERS");
  ok("and it names the component", r.findings.some((x) => x.id === "OTEL-UNUSED-EXPORTERS" && x.title.includes("prometheus")));
  ok("and the panel calls it inert", (r.formatted ?? "").includes("INERT"));
}
{
  // Appended at the END of the receivers block. Inserting it directly after
  // `otlp:` put it between the key and its own `protocols:` child, which is a
  // YAML nesting error rather than an extra receiver: the parse failed and the
  // check reported a missing finding on a config that never loaded.
  const r = analyzeOtelConfig(GOOD.replace("processors:", "  zipkin: {}\nprocessors:"));
  ok("the extra receiver config still parses", r.verdict.title !== "Could not parse the YAML");
  fires("a declared but unwired receiver", r, "OTEL-UNUSED-RECEIVERS");
}
{
  const r = analyzeOtelConfig(GOOD.replace("  batch: {}", "  batch: {}\n  attributes: {}"));
  fires("a declared but unwired processor", r, "OTEL-UNUSED-PROCESSORS");
}
{
  const r = analyzeOtelConfig(GOOD.replace("  extensions: [health_check]", "  extensions: []"));
  fires("an extension not in service.extensions", r, "OTEL-UNUSED-EXTENSIONS");
  silent("an enabled extension", analyzeOtelConfig(GOOD), "OTEL-UNUSED-EXTENSIONS");
}

// A connector is an exporter in one pipeline and a receiver in another, and
// must NOT be reported unused in either.
{
  const withConnector = `
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
connectors:
  spanmetrics: {}
exporters:
  otlphttp:
    endpoint: https://backend.example.com
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [spanmetrics]
    metrics:
      receivers: [spanmetrics]
      exporters: [otlphttp]
`;
  const r = analyzeOtelConfig(withConnector);
  silent("a connector used as an exporter", r, "OTEL-UNUSED-EXPORTERS");
  silent("a connector used as a receiver", r, "OTEL-UNUSED-RECEIVERS");
  silent("a connector referenced in both roles", r, "OTEL-UNDECLARED");
}

// Referenced but not declared.
{
  const r = analyzeOtelConfig(GOOD.replace("      exporters: [otlphttp]", "      exporters: [otlphttp, kafka]"));
  fires("a pipeline referencing an undeclared exporter", r, "OTEL-UNDECLARED");
  ok("and it names the missing id", r.findings.some((x) => x.id === "OTEL-UNDECLARED" && x.title.includes("kafka")));
}
// Instance ids are exact: otlp and otlp/2 are different components.
{
  const r = analyzeOtelConfig(GOOD.replace("      receivers: [otlp]", "      receivers: [otlp/2]"));
  fires("otlp/2 when only otlp is declared", r, "OTEL-UNDECLARED");
}

// Pipeline shape.
{
  fires("a pipeline with no receivers",
    analyzeOtelConfig(GOOD.replace("      receivers: [otlp]", "      receivers: []")), "OTEL-PIPELINE-NO-RECEIVER");
  fires("a pipeline with no exporters",
    analyzeOtelConfig(GOOD.replace("      exporters: [otlphttp]", "      exporters: []")), "OTEL-PIPELINE-NO-EXPORTER");
  fires("an unknown signal",
    analyzeOtelConfig(GOOD.replace("    traces:", "    tracez:")), "OTEL-BAD-SIGNAL");
  silent("a named pipeline of a known signal",
    analyzeOtelConfig(GOOD.replace("    traces:", "    traces/second:")), "OTEL-BAD-SIGNAL");
  fires("no pipelines at all",
    analyzeOtelConfig("receivers:\n  otlp: {}\nservice: {}"), "OTEL-NO-PIPELINES");
}

// Processor order.
{
  fires("memory_limiter after batch",
    analyzeOtelConfig(GOOD.replace("[memory_limiter, batch]", "[batch, memory_limiter]")), "OTEL-LIMITER-NOT-FIRST");
  silent("memory_limiter first", analyzeOtelConfig(GOOD), "OTEL-LIMITER-NOT-FIRST");
  fires("batch first with other processors",
    analyzeOtelConfig(GOOD.replace("[memory_limiter, batch]", "[batch, memory_limiter]")), "OTEL-BATCH-FIRST");
  fires("processors with no batch",
    analyzeOtelConfig(GOOD.replace("[memory_limiter, batch]", "[memory_limiter]")), "OTEL-NO-BATCH");
  // The order rule must key on the TYPE, so a named instance still counts.
  silent("memory_limiter/1 first",
    analyzeOtelConfig(GOOD.replace("  memory_limiter:", "  memory_limiter/1:").replace("[memory_limiter, batch]", "[memory_limiter/1, batch]")),
    "OTEL-LIMITER-NOT-FIRST");
}

// Renamed components.
{
  const r = analyzeOtelConfig(GOOD.replace("  otlphttp:\n    endpoint: https://backend.example.com", "  logging:\n    verbosity: detailed")
    .replace("      exporters: [otlphttp]", "      exporters: [logging]"));
  fires("the logging exporter", r, "OTEL-RENAMED-COMPONENT");
  ok("and it names the replacement", r.findings.some((x) => x.id === "OTEL-RENAMED-COMPONENT" && x.fix.includes("debug")));
  silent("a current exporter", analyzeOtelConfig(GOOD), "OTEL-RENAMED-COMPONENT");
  ok("the rename table has a replacement for every entry",
    Object.values(RENAMED).every((v) => v.to.length > 0 && v.when.length > 0));
}

// The OTLP default endpoint change.
{
  const noEndpoint = GOOD.replace("      grpc:\n        endpoint: 0.0.0.0:4317", "      grpc: {}");
  fires("an otlp receiver with no explicit endpoint", analyzeOtelConfig(noEndpoint), "OTEL-OTLP-DEFAULT-HOST");
  silent("an explicit endpoint", analyzeOtelConfig(GOOD), "OTEL-OTLP-DEFAULT-HOST");
}

// The panel.
{
  const panel = analyzeOtelConfig(GOOD).formatted ?? "";
  ok("the panel shows the pipeline", panel.includes("pipeline traces"));
  ok("the panel shows processor order with arrows", panel.includes("memory_limiter -> batch"));
  ok("the panel shows the receivers", panel.includes("receivers   otlp"));

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const r = analyzeOtelConfig(GOOD);
  ok("no em or en dashes anywhere in the output", !dashes.test(
    [panel, r.verdict.title, r.verdict.detail, ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""])].join("\n"),
  ));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} otel-collector checks pass`);
