// The well-known Kubernetes labels, grouped by whether anything reads them.
//
// The distinction this page exists to draw: **most well-known labels are
// conventions that nothing enforces, and a handful are read by a controller and
// change behaviour.** Treating the first group as load-bearing wastes effort;
// treating the second as decoration causes outages.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const K8S_LABEL_GROUPS: ReferenceGroup[] = [
  {
    title: "Read by the control plane, and they change behaviour",
    blurb:
      "These are not conventions. Something in the cluster reads each one and does something different because of it, so getting one wrong has consequences beyond tidiness.",
    entries: [
      {
        code: "topology.kubernetes.io/zone",
        name: "and topology.kubernetes.io/region",
        meaning:
          "Set by the cloud provider on every node. The scheduler reads them for `topologySpreadConstraints`, the volume binder reads them to keep a pod in the zone its disk lives in, and topology-aware routing reads them to keep Service traffic in-zone.",
        action:
          "Never set these by hand on a cloud node: the provider owns them and will fight you. On bare metal you set them yourself and everything above starts working.",
        command: `kubectl get nodes -L topology.kubernetes.io/zone`,
      },
      {
        code: "kubernetes.io/hostname",
        meaning:
          "Unique per node, and the default `topologyKey` for pod anti-affinity. An anti-affinity rule with this key means one pod per node, which is the commonest use of anti-affinity there is.",
        action:
          "Use it as `topologyKey` for spreading across nodes, and `topology.kubernetes.io/zone` for spreading across zones. Getting these two the wrong way round is why a deployment ends up on one node in three zones.",
      },
      {
        code: "node.kubernetes.io/instance-type",
        meaning: "The machine type, set by the provider. Useful in node affinity to keep a workload off the small nodes.",
        action: "Match on it with node affinity `In` rather than a nodeSelector, so several types can be listed.",
      },
      {
        code: "kubernetes.io/os and kubernetes.io/arch",
        meaning:
          "Set on every node. The scheduler does not read them automatically, but a mixed-architecture or mixed-OS cluster needs them in every workload's nodeSelector or the pod lands somewhere its image cannot run.",
        action:
          "In a cluster with Windows or arm64 nodes, put `kubernetes.io/os: linux` in the nodeSelector of everything that needs Linux. The failure otherwise is a container that will not start with an exec format error.",
      },
      {
        code: "pod-security.kubernetes.io/enforce",
        name: "and /audit and /warn, on a Namespace",
        meaning:
          "Pod Security Admission reads these and rejects, audits or warns about pods that do not meet the level. This is what replaced PodSecurityPolicy in 1.25, and it is configured entirely through these labels.",
        action:
          "Set `warn` and `audit` first and watch what they report, then set `enforce`. Setting enforce straight to `restricted` on a live namespace stops deployments that were working.",
        command: `kubectl label namespace prod \\
  pod-security.kubernetes.io/warn=restricted \\
  pod-security.kubernetes.io/audit=restricted`,
      },
      {
        code: "kubernetes.io/metadata.name",
        meaning:
          "Set automatically on every Namespace and holds the namespace's own name. It exists so a NetworkPolicy can select a namespace by name, which was impossible before it.",
        action:
          "Use it in `namespaceSelector.matchLabels` rather than labelling namespaces by hand. It is guaranteed present and correct.",
      },
      {
        code: "service.kubernetes.io/headless",
        meaning: "Set by the endpoints controller on EndpointSlices belonging to a headless Service.",
        action: "Read it, do not set it.",
      },
    ],
  },
  {
    title: "The recommended set, which nothing enforces",
    blurb:
      "`app.kubernetes.io/*` is a convention from the documentation. No controller reads any of it. Its value is that tooling, dashboards and your own queries can rely on one vocabulary instead of six, and Helm's own templates set them for you.",
    entries: [
      {
        code: "app.kubernetes.io/name",
        meaning: "The name of the application itself, for example `mysql`. Not the instance and not the chart.",
        action: "Set it to the thing, not to the deployment of the thing.",
      },
      {
        code: "app.kubernetes.io/instance",
        meaning:
          "A unique name for this installation, for example `mysql-abcxyz`. Helm sets it to the release name, which is what lets two releases of one chart coexist in a namespace.",
        action:
          "This is the one to put in a Service selector when two instances of the same app share a namespace. Selecting on `name` alone would match both.",
      },
      {
        code: "app.kubernetes.io/version",
        meaning: "The application's version, for example `5.7.21`. Not the chart version.",
        action: "Quote it in a chart, because `1.10` unquoted is a YAML number and becomes `1.1`.",
      },
      {
        code: "app.kubernetes.io/component",
        meaning: "The role within the architecture, for example `database` or `cache`.",
        action: "Useful for selecting one tier of a multi-object application in a query or a dashboard.",
      },
      {
        code: "app.kubernetes.io/part-of",
        meaning: "The higher-level application this is a piece of, for example `wordpress`.",
        action: "This is the one that groups a database and a web tier into one thing in a UI.",
      },
      {
        code: "app.kubernetes.io/managed-by",
        meaning: "What manages this object, for example `Helm` or `argocd`.",
        action:
          "Worth setting, because it answers the question everybody asks about an object nobody recognises: what will reconcile it away if I edit it.",
      },
    ],
  },
  {
    title: "The one that is a trap",
    blurb:
      "Two labels look like conventions and are load-bearing in a way that catches people, both because they are immutable in practice.",
    entries: [
      {
        code: "Labels in spec.selector.matchLabels",
        meaning:
          "A Deployment's, StatefulSet's or DaemonSet's selector is IMMUTABLE after creation. Any label used in it is therefore immutable too, whatever else it means. Adding a common label through Kustomize or Helm that lands in the selector makes the next apply fail.",
        action:
          "Keep the selector to a small, stable set, conventionally `app.kubernetes.io/name` and `app.kubernetes.io/instance` and nothing else. Put everything variable in the template's metadata labels instead, which are freely changeable.",
        command: `# the error, when it happens
# field is immutable
kubectl replace --force -f deployment.yaml   # the only way out`,
      },
      {
        code: "kubernetes.io/ and k8s.io/ prefixes",
        meaning:
          "Reserved for Kubernetes itself. A cluster is free to start using any name under them in a future release, and an admission controller may reject them outright.",
        action:
          "Use your own domain as the prefix for anything you invent: `example.com/team`. This is the same rule as annotations and it is enforced in some distributions and not others, which makes it worse rather than better.",
      },
    ],
  },
  {
    title: "Selecting on them, and the rule that is not obvious",
    blurb: "Two facts about label selectors that decide whether a query does what you meant.",
    entries: [
      {
        code: "Equality against set-based",
        meaning:
          "`matchLabels` is equality only and every entry is ANDed. `matchExpressions` adds `In`, `NotIn`, `Exists` and `DoesNotExist`, and the two are ANDed together when both are present. A Service's `spec.selector` is a flat map and supports equality only: there is no matchExpressions on a Service.",
        action:
          "When a Service seems to be ignoring a selector, check whether you wrote something only a matchExpressions selector supports. It is silently a plain map there.",
        command: `kubectl get pods -l 'app in (api,web),tier notin (test)'
kubectl get pods -l '!canary'`,
      },
      {
        code: "An empty selector",
        meaning:
          "In most places an empty selector matches EVERYTHING, not nothing. The exception that made this famous is PodDisruptionBudget, where `policy/v1beta1` matched nothing and `policy/v1` matches everything, so the same object inverted its meaning across the version bump in 1.25.",
        action:
          "Never leave a selector empty by accident. Check every PDB before upgrading past 1.25: an empty one goes from protecting nothing to blocking every eviction in the namespace.",
      },
    ],
  },
];
