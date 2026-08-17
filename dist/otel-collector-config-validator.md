# OpenTelemetry Collector Config Validator

> The exporter no pipeline references. Check how an OpenTelemetry Collector config is wired: which declared components are inert because no pipeline uses them, and whether processor order works.

- Canonical page: https://www.cloudopstoolkit.com/otel-collector-config-validator/
- Category: Observability
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The exporter no pipeline uses

A correctly written otlphttp exporter that no pipeline references, so it never runs. The Collector starts, validates, logs nothing, and every span goes to the debug exporter instead of the backend.

```
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
processors:
  batch: {}
exporters:
  debug: {}
  otlphttp:
    endpoint: https://backend.example.com
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [debug]
```

Produces: `OTEL-UNUSED-EXPORTERS`

### memory_limiter in the wrong place

Processors run in list order, so a limiter placed after batch cannot protect the memory batch already allocated.

```
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
processors:
  batch: {}
  memory_limiter:
    limit_mib: 512
exporters:
  debug: {}
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch, memory_limiter]
      exporters: [debug]
```

Produces: `OTEL-LIMITER-NOT-FIRST`

### The renamed logging exporter

It became debug in v0.86.0 and the alias was removed in v0.92.0, so a current build refuses to start on this. Most tutorials still show it.

```
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
exporters:
  logging:
    verbosity: detailed
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [logging]
```

Produces: `OTEL-RENAMED-COMPONENT`

### An OTLP receiver relying on the old default

The default endpoint moved from 0.0.0.0 to localhost, so in a container this stops accepting traffic from anywhere else while reporting itself healthy.

```
receivers:
  otlp:
    protocols:
      grpc:
exporters:
  debug: {}
service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [debug]
```

Produces: `OTEL-OTLP-DEFAULT-HOST`

## Common mistakes

### Assuming a configured component is a running component

**Why it goes wrong.** The top-level blocks only DECLARE. A component that no pipeline references is inert: the Collector starts, validates, logs nothing, and an unreferenced exporter means telemetry is silently discarded.

**Instead.** Reference every component in a pipeline, or delete the declaration so the config says what it does.

### Putting `memory_limiter` anywhere but first

**Why it goes wrong.** Processors run in list order, so a limiter after another processor cannot protect memory that processor already allocated. The Collector is still killed by the allocation the limiter exists to prevent.

**Instead.** `memory_limiter` first, `batch` last, and anything that filters or samples in between.

### Declaring an extension and not listing it under `service.extensions`

**Why it goes wrong.** Extensions are enabled by the service block. A `health_check` that is only declared does not listen, so a readiness probe against it fails and the pod never becomes ready.

**Instead.** Add every extension you want running to `service.extensions`.

### Copying a config that uses the `logging` exporter

**Why it goes wrong.** It became `debug` in v0.86.0 and the alias was removed in v0.92.0, so a current build refuses to start. Most tutorials still show the old name.

**Instead.** Use the `debug` exporter.

### Relying on the OTLP receiver's default endpoint

**Why it goes wrong.** It moved from `0.0.0.0` to `localhost`. In a container that stops it accepting traffic from anywhere else, and the Collector reports itself healthy while receiving nothing.

**Instead.** Set `endpoint` explicitly. The default has moved once already.

## Others in Observability

- [Prometheus Relabel Config Tester](https://www.cloudopstoolkit.com/prometheus-relabel-tester.md): Trace a Prometheus relabel_configs block rule by rule against real labels. The regex is anchored, which is why most rules do not match what you expect.
- [PromQL Linter and Explainer](https://www.cloudopstoolkit.com/promql-linter.md): Parse a PromQL query and catch what still returns a number: anchored matchers, rate outside its aggregation, and a histogram quantile over raw counters.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
