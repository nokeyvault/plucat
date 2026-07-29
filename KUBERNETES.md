# Kubernetes tools

Measured status for the Kubernetes set. **Tier A of the roadmap is
complete**: all seventeen shipped.

The built list below is generated from the registry, so it cannot drift.
The pending list is hand-maintained, because a tool nobody has proposed
cannot be derived from anything.

**60 done, 0 ready to build, 0 blocked on a decision, 0 declined, 72 total.**

Status is measured, not typed: a tool counts as done only when
`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.
Anything where those two disagree is flagged BROKEN, because that combination
has already shipped here once as six registry entries pointing at no page, so
the hub and the sitemap linked to nothing.

Regenerate rather than editing a row by hand:

```bash
node scripts/roadmap-status.mjs
```

## Built (60, generated from the registry)

| Status | Tool | Slug |
|---|---|---|
| **done** | Argo CD Application Generator | `/argocd-application-generator/` |
| **done** | cert-manager Certificate Generator | `/cert-manager-certificate-generator/` |
| **done** | CrashLoopBackOff Guide | `/crashloopbackoff-guide/` |
| **done** | .env to ConfigMap & Secret | `/env-to-configmap/` |
| **done** | Flux HelmRelease Generator | `/flux-helmrelease-generator/` |
| **done** | Helm Chart Scaffold Generator | `/helm-chart-generator/` |
| **done** | Helm Chart Validator | `/helm-chart-validator/` |
| **done** | Helm Values Diff | `/helm-values-diff/` |
| **done** | Ingress to Gateway API Converter | `/ingress-to-gateway-api/` |
| **done** | Kubeconfig Viewer | `/kubeconfig-viewer/` |
| **done** | kubectl Cheat Sheet | `/kubectl-cheat-sheet/` |
| **done** | kubectl JSONPath Tester | `/kubectl-jsonpath-tester/` |
| **done** | Kubernetes API Deprecation Checker | `/kubernetes-api-deprecation-checker/` |
| **done** | Kubernetes API Version Reference | `/kubernetes-api-version-reference/` |
| **done** | Kubernetes Cluster Cost Estimator | `/kubernetes-cluster-cost-estimator/` |
| **done** | Kubernetes CronJob Generator | `/kubernetes-cronjob-generator/` |
| **done** | Kubernetes Deployment Generator | `/kubernetes-deployment-generator/` |
| **done** | Pod Exit Code Reference | `/kubernetes-exit-code-reference/` |
| **done** | Go Template Tester | `/kubernetes-go-template-tester/` |
| **done** | Kubernetes HPA Generator | `/kubernetes-hpa-generator/` |
| **done** | imagePullSecret Generator | `/kubernetes-image-pull-secret-generator/` |
| **done** | Kubernetes Ingress Generator | `/kubernetes-ingress-generator/` |
| **done** | Label Selector Tester | `/kubernetes-label-selector-tester/` |
| **done** | Label & Annotation Validator | `/kubernetes-label-validator/` |
| **done** | Kubernetes Manifest Diff | `/kubernetes-manifest-diff/` |
| **done** | Kubernetes Manifest Topology Visualizer | `/kubernetes-manifest-visualizer/` |
| **done** | Max Pods per Node Calculator | `/kubernetes-max-pods-calculator/` |
| **done** | Resource Name Validator | `/kubernetes-name-validator/` |
| **done** | Kubernetes NetworkPolicy Generator | `/kubernetes-network-policy-generator/` |
| **done** | Kubernetes Network Policy Viewer | `/kubernetes-network-policy-viewer/` |
| **done** | Kubernetes Node Affinity Tester | `/kubernetes-node-affinity-tester/` |
| **done** | Node Capacity Planner | `/kubernetes-node-capacity-calculator/` |
| **done** | Kubernetes Patch Tester | `/kubernetes-patch-tester/` |
| **done** | Kubernetes PodDisruptionBudget Generator | `/kubernetes-pdb-generator/` |
| **done** | Pod and Service CIDR Calculator | `/kubernetes-pod-service-cidr-calculator/` |
| **done** | Pod Status Reference | `/kubernetes-pod-status-reference/` |
| **done** | Kubernetes Probe Generator | `/kubernetes-probe-generator/` |
| **done** | Kubernetes PVC Generator | `/kubernetes-pvc-generator/` |
| **done** | QoS Class Calculator | `/kubernetes-qos-class-calculator/` |
| **done** | Kubernetes Quantity Parser | `/kubernetes-quantity-parser/` |
| **done** | Kubernetes RBAC Generator | `/kubernetes-rbac-generator/` |
| **done** | Kubernetes RBAC Viewer | `/kubernetes-rbac-viewer/` |
| **done** | Kubernetes Resource Calculator | `/kubernetes-resource-calculator/` |
| **done** | Kubernetes ResourceQuota Generator | `/kubernetes-resource-quota-generator/` |
| **done** | Kubernetes Rollout & Probe Timing | `/kubernetes-rollout-timing/` |
| **done** | Kubernetes API Version Checker | `/kubernetes-schema-validator/` |
| **done** | Kubernetes Secret Decoder | `/kubernetes-secret-decoder/` |
| **done** | Kubernetes Secret Encoder | `/kubernetes-secret-encoder/` |
| **done** | Kubernetes SecurityContext Generator | `/kubernetes-security-context-generator/` |
| **done** | ServiceAccount Token Decoder | `/kubernetes-service-account-token-decoder/` |
| **done** | Kubernetes Service Checker | `/kubernetes-service-checker/` |
| **done** | Kubernetes Service Generator | `/kubernetes-service-generator/` |
| **done** | Kubernetes StatefulSet Generator | `/kubernetes-statefulset-generator/` |
| **done** | Taint & Toleration Tester | `/kubernetes-taint-toleration-tester/` |
| **done** | TLS Certificate Decoder | `/kubernetes-tls-certificate-decoder/` |
| **done** | Kubernetes Well-Known Labels | `/kubernetes-well-known-labels/` |
| **done** | Kubernetes YAML Generator | `/kubernetes-yaml-generator/` |
| **done** | Multi-Document YAML Splitter | `/kubernetes-yaml-splitter/` |
| **done** | Kubernetes YAML Validator | `/kubernetes-yaml-validator/` |
| **done** | Kustomize Build | `/kustomize-build/` |

## Not built

### Tier B, agreed and unbuilt (5 of 5 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Node affinity tester | `/kubernetes-node-affinity-tester/` |  |
| **done** | Helm values.yaml diff | `/helm-values-diff/` |  |
| **done** | Well-known labels reference | `/kubernetes-well-known-labels/` |  |
| **done** | API version reference | `/kubernetes-api-version-reference/` |  |
| **done** | Pod and service CIDR calculator | `/kubernetes-pod-service-cidr-calculator/` |  |

### Tier C, blocked on a recorded decision (7 of 7 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Secret encoder | `/kubernetes-secret-encoder/` | **Decision needed.** DECIDED AGAINST. The Secret decoder deliberately does not encode |
| **done** | Schema validator per API version | `/kubernetes-schema-validator/` | **Decision needed.** listed under Deliberately absent: megabytes of OpenAPI schema, and wrong about the visitor's cluster version |
| **done** | Go template tester | `/kubernetes-go-template-tester/` | **Decision needed.** needs Go templates plus Sprig, the same infeasibility that rules out Helm template rendering |
| **done** | Cluster cost estimator | `/kubernetes-cluster-cost-estimator/` | **Decision needed.** requires a bundled price table, a documented trap in this project |
| **done** | kubectl cheat sheet | `/kubectl-cheat-sheet/` | **Decision needed.** the official one dominates the query. Commodity |
| **done** | Kustomize build | `/kustomize-build/` | **Decision needed.** only simple overlays are feasible, so it does not answer the question people have. No decision taken |
| **done** | Helm chart validator | `/helm-chart-validator/` | **Decision needed.** linting cannot render templates, and the objection was about rendering. The Helm Chart Scaffold generator shipping does not resolve this |

## Also open, not a tool

- **Sub-category pages** (`/kubernetes/calculators/`). The roadmap deferred
  this while Kubernetes had nine tools; it now has forty-eight, so the stated
  timing objection has expired. A decision about whether, not when.
- **`tool-search.ts`** is 168 finished lines that nothing calls. Wire it up or
  delete it.
- **`diagram.ts` has no graph primitive.** The topology visualizer wanted a
  layered `DiagramGraph { nodes, edges }` and drew lanes on a depth axis
  instead. Two Kafka visualizers want the same thing.
