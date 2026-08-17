# PromQL Linter and Explainer

> The queries that return the wrong number. Parse a PromQL query and catch what still returns a number: anchored matchers, rate outside its aggregation, and a histogram quantile over raw counters.

- Canonical page: https://www.cloudopstoolkit.com/promql-linter/
- Category: Observability
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The anchored matcher that returns nothing

A regex label matcher written as a substring search. Prometheus anchors it, so it matches the job called exactly "api" and no series come back.

```
sum by (job) (rate(http_requests_total{job=~"api"}[5m]))
```

Produces: `PROMQL-REGEX-ANCHORED`

### rate() outside the aggregation

Counters summed before the rate is taken. Counter resets are per series, so one process restarting drags the total down and the correction cannot tell that from a real decrease.

```
rate(sum(http_requests_total)[5m:])
```

Produces: `PROMQL-RATE-AFTER-AGGREGATION`

### A histogram quantile over raw counters

Bucket series are cumulative since process start, so this is the 99th percentile of every request the process has ever served. It barely moves, which reads as stability.

```
histogram_quantile(0.99, http_request_duration_seconds_bucket)
```

Produces: `PROMQL-HISTOGRAM-NO-RATE`

### A range too short to hold two samples

rate() computes a slope and needs two points. At the default 15 second scrape interval this window holds one, so the graph is empty and the exporter gets blamed.

```
rate(http_requests_total[15s])
```

Produces: `PROMQL-RANGE-TOO-SHORT`

### An aggregation that drops le

le is the bucket boundary. Aggregating by job instead of le leaves the quantile function nothing to work with.

```
histogram_quantile(0.99, sum by (job) (rate(http_request_duration_seconds_bucket[5m])))
```

Produces: `PROMQL-HISTOGRAM-NO-LE`

## Common mistakes

### Writing a label matcher regex as a substring search

**Why it goes wrong.** Prometheus anchors matcher regexes as `^(?:...)$`, so `{job=~"api"}` does not match `api-server`. The query returns no series and nothing errors.

**Instead.** Use `{job=~".*api.*"}` for a substring, or `{job="api"}` for an exact match, which is faster because it uses the index.

### Aggregating counters and then taking the rate

**Why it goes wrong.** Counter resets are per series. Summing first means one process restarting drags the total down, and the reset correction cannot tell that from a genuine decrease. The query runs and returns wrong numbers exactly during a deploy.

**Instead.** Rate first, aggregate second: `sum(rate(x[5m]))`, never `rate(sum(x)[5m:])`.

### Passing raw bucket counters to histogram_quantile

**Why it goes wrong.** Bucket series are cumulative since process start, so the quantile describes every request ever served. It barely moves, which during an incident looks like stability.

**Instead.** `histogram_quantile(0.99, sum by (le) (rate(x_bucket[5m])))`. The `le` label is the bucket boundary and the function cannot work without it.

### Choosing a range window without checking the scrape interval

**Why it goes wrong.** rate() needs two samples in the window to compute anything. At a 15s scrape, `[15s]` holds one and returns nothing, and `[30s]` empties whenever a single scrape is missed.

**Instead.** At least four times the scrape interval, so `[1m]` at 15s. That survives one missed scrape.

### Using a bare comparison on a graph

**Why it goes wrong.** `up > 5` filters rather than returning true or false: series that do not satisfy it disappear entirely, which reads as missing data rather than as a low value.

**Instead.** Add `bool` to get 1 and 0. Leave it off for alerting rules, where an empty result correctly means no alert.

## Related, and why

| Tool | Why |
|---|---|
| [Prometheus Relabel Config Tester](https://www.cloudopstoolkit.com/prometheus-relabel-tester.md) | if no series come back at all, because a relabel rule can drop the target before a query ever sees it, and its regex is anchored the same way |

## Others in Observability

- [OpenTelemetry Collector Config Validator](https://www.cloudopstoolkit.com/otel-collector-config-validator.md): Check how an OpenTelemetry Collector config is wired: which declared components are inert because no pipeline uses them, and whether processor order works.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
