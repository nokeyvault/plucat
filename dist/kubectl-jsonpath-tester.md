# Kubernetes kubectl JSONPath Tester

> kubectl's dialect, not generic JSONPath. Test a kubectl -o jsonpath template against real kubectl get output and see exactly what it would print.

- Canonical page: https://www.cloudopstoolkit.com/kubectl-jsonpath-tester/
- Category: Kubernetes
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A range expression

kubectl's JSONPath dialect, which is not the same as the JSONPath everyone else uses

```
{range .items[*]}{.metadata.name}{"\n"}{end}
{"apiVersion":"v1","kind":"List","items":[{"metadata":{"name":"a"}},{"metadata":{"name":"b"}}]}
```

Produces: `JSONPATH_SHELL_QUOTING`

### A filter

Selecting by a field value, and why the quoting differs between shells

```
{.items[?(@.status.phase=="Running")].metadata.name}
{"items":[{"metadata":{"name":"a"},"status":{"phase":"Running"}},{"metadata":{"name":"b"},"status":{"phase":"Pending"}}]}
```

Produces: `undefined`

## Common mistakes

### Assuming kubectl JSONPath is standard JSONPath

**Why it goes wrong.** kubectl implements its own dialect: range/end, no filters in some versions, and different quoting. Expressions from other tools often fail.

**Instead.** Test against kubectl's dialect, which is what this page uses.

### Quoting wrongly for the shell

**Why it goes wrong.** Single quotes work in bash and not in PowerShell, and the expression itself contains braces the shell may expand.

**Instead.** Wrap in single quotes on bash and double on PowerShell, escaping inner quotes.

### Expecting JSON output

**Why it goes wrong.** JSONPath output is text. Nested structures print in a Go format that is not JSON.

**Instead.** Use -o json with jq when you need JSON out.

## Others in Kubernetes

- [Kubernetes Patch Tester](https://www.cloudopstoolkit.com/kubernetes-patch-tester.md): Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed.
- [Kubernetes Label Selector Tester](https://www.cloudopstoolkit.com/kubernetes-label-selector-tester.md): Test a label selector against a set of objects and see exactly which key failed and why.
- [Kubernetes Taint & Toleration Tester](https://www.cloudopstoolkit.com/kubernetes-taint-toleration-tester.md): Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection.
- [Kubernetes Node Affinity Tester](https://www.cloudopstoolkit.com/kubernetes-node-affinity-tester.md): Describe your nodes, paste a pod, and see which nodes it can land on and why the rest cannot.
- [Kubernetes Go Template Tester](https://www.cloudopstoolkit.com/kubernetes-go-template-tester.md): Render a Helm template against values in your browser, with a subset of Go text/template plus about forty Sprig functions.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
