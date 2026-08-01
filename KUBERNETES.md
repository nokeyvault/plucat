# Kubernetes tools

Measured status for the Kubernetes set. **Tier A of the roadmap is
complete**: all seventeen shipped.

The built list below is generated from the registry, so it cannot drift.
The pending list is hand-maintained, because a tool nobody has proposed
cannot be derived from anything.

**55 done, 2 ready to build, 1 blocked on a decision, 0 declined, 67 total.**

Status is measured, not typed: a tool counts as done only when
`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.
Anything where those two disagree is flagged BROKEN, because that combination
has already shipped here once as six registry entries pointing at no page, so
the hub and the sitemap linked to nothing.

Regenerate rather than editing a row by hand:

```bash
node scripts/roadmap-status.mjs
```

## Built (55, generated from the registry)

| Status | Tool | Slug |
|---|---|---|
| **done** | Kubernetes Argo CD Application Generator | `/argocd-application-generator/` |
| **done** | Kubernetes cert-manager Certificates | `/cert-manager-certificate-generator/` |
| **done** | Kubernetes CrashLoopBackOff Guide | `/crashloopbackoff-guide/` |
| **done** | Kubernetes .env to ConfigMap & Secret | `/env-to-configmap/` |
| **done** | Kubernetes Flux HelmRelease Generator | `/flux-helmrelease-generator/` |
| **done** | Kubernetes Helm Chart Generator | `/helm-chart-generator/` |
| **done** | Kubernetes Helm Chart Validator | `/helm-chart-validator/` |
| **done** | Kubernetes Helm Values Diff | `/helm-values-diff/` |
| **done** | Kubernetes Ingress to Gateway API | `/ingress-to-gateway-api/` |
| **done** | Kubernetes Kubeconfig Viewer | `/kubeconfig-viewer/` |
| **done** | Kubernetes kubectl JSONPath Tester | `/kubectl-jsonpath-tester/` |
| **done** | Kubernetes API Deprecation Checker | `/kubernetes-api-deprecation-checker/` |
| **done** | Kubernetes API Version Checker | `/kubernetes-api-version-checker/` |
| **done** | Kubernetes Cluster Cost Estimator | `/kubernetes-cluster-cost-estimator/` |
| **done** | Kubernetes CronJob Generator | `/kubernetes-cronjob-generator/` |
| **done** | Kubernetes Deployment Generator | `/kubernetes-deployment-generator/` |
| **done** | Kubernetes Go Template Tester | `/kubernetes-go-template-tester/` |
| **done** | Kubernetes HPA Generator | `/kubernetes-hpa-generator/` |
| **done** | Kubernetes imagePullSecret Generator | `/kubernetes-image-pull-secret-generator/` |
| **done** | Kubernetes Ingress Generator | `/kubernetes-ingress-generator/` |
| **done** | Kubernetes Label Selector Tester | `/kubernetes-label-selector-tester/` |
| **done** | Kubernetes Label & Annotation Validator | `/kubernetes-label-validator/` |
| **done** | Kubernetes Manifest Diff | `/kubernetes-manifest-diff/` |
| **done** | Kubernetes Manifest Visualizer | `/kubernetes-manifest-visualizer/` |
| **done** | Kubernetes Max Pods per Node Calculator | `/kubernetes-max-pods-calculator/` |
| **done** | Kubernetes Resource Name Validator | `/kubernetes-name-validator/` |
| **done** | Kubernetes NetworkPolicy Generator | `/kubernetes-network-policy-generator/` |
| **done** | Kubernetes Network Policy Viewer | `/kubernetes-network-policy-viewer/` |
| **done** | Kubernetes Node Affinity Tester | `/kubernetes-node-affinity-tester/` |
| **done** | Kubernetes Node Capacity Planner | `/kubernetes-node-capacity-calculator/` |
| **done** | Kubernetes Patch Tester | `/kubernetes-patch-tester/` |
| **done** | Kubernetes PodDisruptionBudget Generator | `/kubernetes-pdb-generator/` |
| **done** | Kubernetes Pod and Service CIDR | `/kubernetes-pod-service-cidr-calculator/` |
| **done** | Kubernetes Probe Generator | `/kubernetes-probe-generator/` |
| **done** | Kubernetes PVC Generator | `/kubernetes-pvc-generator/` |
| **done** | Kubernetes QoS Class Calculator | `/kubernetes-qos-class-calculator/` |
| **done** | Kubernetes Quantity Parser | `/kubernetes-quantity-parser/` |
| **done** | Kubernetes RBAC Generator | `/kubernetes-rbac-generator/` |
| **done** | Kubernetes RBAC Viewer | `/kubernetes-rbac-viewer/` |
| **done** | Kubernetes Resource Calculator | `/kubernetes-resource-calculator/` |
| **done** | Kubernetes ResourceQuota Generator | `/kubernetes-resource-quota-generator/` |
| **done** | Kubernetes Rollout & Probe Timing | `/kubernetes-rollout-timing/` |
| **done** | Kubernetes Secret Decoder | `/kubernetes-secret-decoder/` |
| **done** | Kubernetes Secret Encoder | `/kubernetes-secret-encoder/` |
| **done** | Kubernetes SecurityContext Generator | `/kubernetes-security-context-generator/` |
| **done** | Kubernetes ServiceAccount Token Decoder | `/kubernetes-service-account-token-decoder/` |
| **done** | Kubernetes Service Checker | `/kubernetes-service-checker/` |
| **done** | Kubernetes Service Generator | `/kubernetes-service-generator/` |
| **done** | Kubernetes StatefulSet Generator | `/kubernetes-statefulset-generator/` |
| **done** | Kubernetes Taint & Toleration Tester | `/kubernetes-taint-toleration-tester/` |
| **done** | Kubernetes TLS Certificate Decoder | `/kubernetes-tls-certificate-decoder/` |
| **done** | Kubernetes YAML Generator | `/kubernetes-yaml-generator/` |
| **done** | Kubernetes Multi-Document YAML Splitter | `/kubernetes-yaml-splitter/` |
| **done** | Kubernetes YAML Validator | `/kubernetes-yaml-validator/` |
| **done** | Kubernetes Kustomize Build | `/kustomize-build/` |

## Not built

### Tier B, agreed and unbuilt (3 of 5 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Node affinity tester | `/kubernetes-node-affinity-tester/` |  |
| **done** | Helm values.yaml diff | `/helm-values-diff/` |  |
| pending | Well-known labels reference | `/kubernetes-well-known-labels/` |  |
| pending | API version reference | `/kubernetes-api-version-reference/` |  |
| **done** | Pod and service CIDR calculator | `/kubernetes-pod-service-cidr-calculator/` |  |

### Tier C, blocked on a recorded decision (6 of 7 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Secret encoder | `/kubernetes-secret-encoder/` | **Decision needed.** DECIDED AGAINST. The Secret decoder deliberately does not encode |
| **done** | API version checker per target cluster | `/kubernetes-api-version-checker/` | **Decision needed.** the FIELD-level half stays absent: megabytes of OpenAPI schema, and wrong about the visitor's cluster version. What shipped is the apiVersion and kind half, which is the part that breaks applies between releases. The slug said schema-validator until 2026-08-01 and now matches |
| **done** | Go template tester | `/kubernetes-go-template-tester/` | **Decision needed.** needs Go templates plus Sprig, the same infeasibility that rules out Helm template rendering |
| **done** | Cluster cost estimator | `/kubernetes-cluster-cost-estimator/` | **Decision needed.** requires a bundled price table, a documented trap in this project |
| pending | kubectl cheat sheet | `/kubectl-cheat-sheet/` | **Decision needed.** the official one dominates the query. Commodity |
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
