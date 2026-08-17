# Prometheus Relabel Config Tester

> Which rule dropped the target. Trace a Prometheus relabel_configs block rule by rule against real labels. The regex is anchored, which is why most rules do not match what you expect.

- Canonical page: https://www.cloudopstoolkit.com/prometheus-relabel-tester/
- Category: Observability
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The anchored regex that drops everything

A keep rule written as a substring search. Prometheus anchors it, so it matches nothing and every target is dropped, with nothing logged to say why.

```
labels:
  __meta_kubernetes_pod_name: api-server-7d9f
  __meta_kubernetes_namespace: production
  job: kubernetes-pods

relabel_configs:
  - source_labels: [__meta_kubernetes_pod_name]
    regex: api
    action: keep
```

Produces: `RELABEL-ANCHORED`

### The replace that silently did nothing

A mistyped regex. The rule does not match, so the target label keeps its old value, nothing errors, and the wrong value ships.

```
labels:
  __address__: 10.0.0.1:9100
  instance: old-value
  job: node

relabel_configs:
  - source_labels: [__address__]
    regex: '([^;]+);.*'
    target_label: instance
    replacement: $1
```

Produces: `RELABEL-REPLACE-NOOP`

### The scratch label that vanishes

A value built into a __ label, which is discarded when relabeling finishes. Only __name__ survives the prefix.

```
labels:
  __meta_kubernetes_pod_annotation_team: payments
  job: kubernetes-pods

relabel_configs:
  - source_labels: [__meta_kubernetes_pod_annotation_team]
    regex: (.+)
    target_label: __team
    replacement: $1
```

Produces: `RELABEL-UNDERSCORE-DISCARDED`

### labeldrop given source_labels

One of the few relabeling mistakes Prometheus refuses to start on rather than doing something surprising. These actions match label names and take no source_labels at all.

```
labels:
  __meta_kubernetes_pod_label_app: web
  job: k8s

relabel_configs:
  - action: labeldrop
    source_labels: [job]
    regex: __meta_.*
```

Produces: `RELABEL-LABELDROP-SOURCE`

## Common mistakes

### Writing a relabel regex as a substring search

**Why it goes wrong.** Prometheus anchors every regex as `^(?:...)$`, so `regex: api` does not match `api-server`. On a `keep` rule that drops every target, with nothing logged.

**Instead.** Write `.*api.*` when you mean a substring, or match the whole value. This is the single most common relabeling mistake.

### Assuming a replace rule that does not match will clear the label

**Why it goes wrong.** It is a silent no-op. The target label keeps whatever it already had, nothing is logged, and the config reads as correct.

**Instead.** Check the source value against the regex in the trace. An empty source value usually means the source label does not exist on that target.

### Using a regex with no capture group and the default replacement

**Why it goes wrong.** The default `replacement` is `$1`. With no group in the regex, `$1` expands to an empty string, and an empty replacement DELETES the target label rather than setting it.

**Instead.** Add the capture group, or set `replacement` explicitly to the literal you want.

### Giving labeldrop or labelkeep source_labels

**Why it goes wrong.** Both match against label NAMES and ignore values. Prometheus rejects the whole configuration at load rather than ignoring the field, so the server does not start.

**Instead.** Use the regex alone. It selects which label names are removed or kept.

### Building a label that starts with a double underscore and expecting it to survive

**Why it goes wrong.** Every `__` label is discarded once relabeling finishes, with `__name__` the only exception. That is why `__tmp_` is the convention for scratch values.

**Instead.** Copy the value to a name without the prefix in a later rule if it needs to be stored.

## Related, and why

| Tool | Why |
|---|---|
| [PromQL Linter and Explainer](https://www.cloudopstoolkit.com/promql-linter.md) | if the target is scraped and the query still returns nothing, because a label matcher regex is anchored exactly as these rules are |

## Others in Observability

- [OpenTelemetry Collector Config Validator](https://www.cloudopstoolkit.com/otel-collector-config-validator.md): Check how an OpenTelemetry Collector config is wired: which declared components are inert because no pipeline uses them, and whether processor order works.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
