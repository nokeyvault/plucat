// Registry for the free tools section (/tools/*).
//
// Single source of truth: the index page, the sitemap, the nav and the
// "related tools" strip on each tool page all read from here, so adding a
// tool is one entry plus its page file.
//
// Every tool runs entirely in the visitor's browser. Nothing they paste is
// uploaded, which is both true and the reason these are safe to publish: we
// never hold a customer's IAM policy or Terraform state.

/**
 * Categories group the tools in the nav dropdown and on the hub. Order here is
 * the order they appear everywhere.
 *
 * Grouped by **platform**, not by what the tool does. People arrive holding a
 * Kubernetes problem or a Terraform problem, so everything Kubernetes sits
 * together regardless of whether it validates or generates. Grouping by verb
 * was tried first and split the two Kubernetes tools across the menu, which is
 * precisely where someone would expect to find them side by side.
 */
export const TOOL_CATEGORIES = [
  {
    key: "kubernetes",
    name: "Kubernetes",
    blurb: "Validate the manifests you have, or generate the one you need.",
  },
  {
    key: "kafka",
    name: "Kafka",
    blurb: "The config that decides whether a message survives, and the bytes on the wire.",
  },
  {
    key: "terraform",
    name: "Terraform",
    blurb: "Check it parses, and format it the way terraform fmt would.",
  },
  {
    key: "docker",
    name: "Docker",
    blurb: "What the image will actually do once it is built and running.",
  },
  {
    key: "web",
    name: "Web security",
    blurb: "The headers that decide what a browser will let your page do.",
  },
  {
    key: "aws",
    name: "AWS",
    blurb: "Policies and buckets: who can actually reach what.",
  },
  {
    key: "data",
    name: "Data formats",
    blurb: "Is it valid, where exactly is it wrong, and what does it become.",
  },
  {
    key: "encoding",
    name: "Encode & decode",
    blurb: "Read what an encoded string actually says, and what it cost to get there.",
  },
  {
    key: "cryptography",
    name: "Cryptography",
    blurb: "Which algorithm for which job, and what each digest is safe for.",
  },
  {
    key: "secrets",
    name: "Identifiers",
    blurb: "Generate a value that has to be unique, and understand what it encodes.",
  },
  {
    key: "general",
    name: "Networking & scheduling",
    blurb: "The things you end up looking up on some ad-filled site instead.",
  },
  {
    key: "cloud",
    name: "Cost & compliance",
    blurb: "Where the money goes, and how far along your controls already are.",
  },
] as const;

export type ToolCategory = (typeof TOOL_CATEGORIES)[number]["key"];

export interface Tool {
  slug: string;
  name: string;
  /** Short label for nav/related strips. */
  short: string;
  tagline: string;
  /** Meta description and index-card body. */
  description: string;
  /** SVG path `d`, 24x24, stroked. */
  icon: string;
  /** Live tools have a page; "soon" ones render as a disabled card. */
  status: "live" | "soon";
  category: ToolCategory;
  /** Primary search intent this page targets, used in the H1 subhead. */
  keyword: string;
}

export const TOOLS: Tool[] = [
  {
    slug: "terraform-scanner",
    name: "Terraform Validator & Formatter",
    short: "Terraform validator",
    tagline: "Does it parse, and is it formatted?",
    description:
      "Check Terraform for syntax errors and get the exact line: unclosed braces, unterminated strings and heredocs. Then see how terraform fmt would format it, with the corrected file ready to copy. Runs in your browser.",
    icon: "M12 2 2 7l10 5 10-5-10-5Z M2 17l10 5 10-5 M2 12l10 5 10-5",
    status: "live",
    category: "terraform",
    keyword: "terraform validator formatter",
  },
  {
    slug: "kubernetes-yaml-generator",
    name: "Kubernetes YAML Generator",
    short: "YAML generator",
    tagline: "Answer a few questions, get a manifest",
    description:
      "Generate a Kubernetes manifest from a short form: Deployment, Service, Ingress, PVC, HPA and PodDisruptionBudget, with resource limits, probes and a hardened security context filled in by default. Every manifest is checked by our own validator before you see it.",
    icon: "M5 3h8l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M13 3v5h5 M9 14h6 M12 11v6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes yaml generator",
  },
  {
    slug: "kubernetes-yaml-validator",
    name: "Kubernetes YAML Validator",
    short: "YAML validator",
    tagline: "Is this YAML valid, and where is it wrong?",
    description:
      "Validate Kubernetes YAML and get the exact line and column of any syntax error, in plain language. Catches tabs, indentation mistakes, the values YAML quietly turns into booleans and octals, and removed API versions. Runs in your browser.",
    icon: "M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes yaml validator",
  },
  {
    slug: "iam-policy-analyzer",
    name: "IAM Policy Validator & Analyzer",
    short: "IAM validator",
    tagline: "Valid JSON? And what does it grant?",
    description:
      "Validate an AWS IAM policy as JSON with the exact line and column of any error, then see how much it actually grants: wildcards, escalation paths and risky trust relationships. Runs in your browser.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.75 11.5h4.5v3.5h-4.5z M10.75 11.5v-1.25a1.25 1.25 0 0 1 2.5 0v1.25",
    status: "live",
    category: "aws",
    keyword: "aws iam policy validator",
  },
  {
    slug: "kubernetes-rollout-timing",
    name: "Kubernetes Rollout & Probe Timing",
    short: "Rollout timing",
    tagline: "Restart loops, capacity dips and stuck drains",
    description:
      "Work out what your probe, rollout and shutdown settings actually do: how long a container has to start before liveness kills it, how much capacity a deploy removes, and whether a PodDisruptionBudget lets a node drain finish.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7v5l3.5 2 M3.5 8.5 6 10",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes liveness probe restart maxunavailable",
  },
  {
    slug: "kubernetes-service-checker",
    name: "Kubernetes Service Checker",
    short: "Service checker",
    tagline: "Will this Service have any endpoints?",
    description:
      "Paste a Service and its workload and find out whether the selector actually matches the pod labels, which key is wrong if it does not, and whether the ports resolve. Runs in your browser.",
    icon: "M5 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M7 7h5a2 2 0 0 1 2 2v6a2 2 0 0 0 2 2h1 M14 7h3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes service no endpoints selector",
  },
  {
    slug: "kubernetes-network-policy-viewer",
    name: "Kubernetes Network Policy Viewer",
    short: "Network policy viewer",
    tagline: "What can reach what, and what just broke",
    description:
      "Resolve NetworkPolicies to see what they actually permit and which pods they flip to default-deny. Flags the missing DNS rule that silently breaks every outbound connection, and egress to the cloud metadata endpoint.",
    icon: "M12 2v6 M12 16v6 M5 12H2 M22 12h-3 M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6.5 6.5 9 9 M17.5 17.5 15 15",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes network policy visualizer",
  },
  {
    slug: "kubernetes-manifest-diff",
    name: "Kubernetes Manifest Diff",
    short: "Manifest diff",
    tagline: "What actually changed",
    description:
      "Compare two sets of manifests by meaning rather than by text. Key order, reordered containers, and everything the cluster wrote itself are ignored, so what is left is your change. Runs in your browser.",
    icon: "M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4 M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4 M12 8v8 M9.5 12h5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes manifest diff yaml",
  },
  {
    slug: "kubernetes-resource-calculator",
    name: "Kubernetes Resource Calculator",
    short: "Resource calculator",
    tagline: "What these manifests actually reserve",
    description:
      "Add up CPU and memory requests and limits across every container and replica, see the QoS class per workload, how many nodes it needs, and the gap between reserved and burstable capacity. Runs in your browser.",
    icon: "M4 20V10 M10 20V4 M16 20v-7 M22 20H2",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes resource requests limits calculator",
  },
  {
    slug: "kubernetes-rbac-viewer",
    name: "Kubernetes RBAC Viewer",
    short: "RBAC viewer",
    tagline: "Who can actually do what",
    description:
      "Paste Roles, ClusterRoles and their bindings and see the effective permissions per subject, with the routes to cluster-admin named: impersonate, escalate, pod creation, token minting and reading Secrets. Runs in your browser.",
    icon: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M3 20a6 6 0 0 1 12 0 M17 11l2 2 4-4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes rbac permissions viewer",
  },
  {
    slug: "kubernetes-deployment-generator",
    name: "Kubernetes Deployment Generator",
    short: "Deployment generator",
    tagline: "See the capacity dip before you deploy",
    description:
      "Generate a Deployment and see the capacity envelope your rollout settings actually produce, drawn to scale. Explains why maxSurge rounds up and maxUnavailable rounds down, that the selector is immutable, and that a failed rollout never rolls itself back.",
    icon: "M4 6h16v5H4z M4 13h16v5H4z M8 8.5h.01 M8 15.5h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes deployment yaml generator",
  },
  {
    slug: "kubernetes-service-generator",
    name: "Kubernetes Service Generator",
    short: "Service generator",
    tagline: "port, targetPort, and which one you meant",
    description:
      "Generate a Service of any type with the port fields explained: targetPort defaults to port rather than to the container's, a NodePort has to be in the 30000 to 32767 range, and externalTrafficPolicy trades the client IP against even balancing.",
    icon: "M5 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M7 7h5a2 2 0 0 1 2 2v6a2 2 0 0 0 2 2h1 M14 7h3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes service yaml generator",
  },
  {
    slug: "kubernetes-statefulset-generator",
    name: "Kubernetes StatefulSet Generator",
    short: "StatefulSet generator",
    tagline: "Stable names, and volumes that outlive you",
    description:
      "Generate a StatefulSet with its volume claim template and the headless Service it requires. Explains why the PVCs are never deleted by scaling down, how OrderedReady lets one stuck pod block every pod after it, and which fields are immutable.",
    icon: "M4 6h16v4H4z M4 14h16v4H4z M7 8h.01 M7 16h.01 M12 10v4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes statefulset generator",
  },
  {
    slug: "kubernetes-pod-status-reference",
    name: "Pod Status Reference",
    short: "Pod status",
    tagline: "Only five of these are real phases",
    description:
      "What every value in the kubectl STATUS column means, and where the real reason lives. Kubernetes defines five phases; everything else, CrashLoopBackOff included, is kubectl synthesising a more useful string from container statuses.",
    icon: "M4 6h16v12H4z M8 10h8 M8 14h5 M4 6l8 6 8-6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes pod status pending containercreating terminating",
  },
  {
    slug: "kubernetes-qos-class-calculator",
    name: "QoS Class Calculator",
    short: "QoS calculator",
    tagline: "And where you sit in the eviction order",
    description:
      "Work out whether a pod is Guaranteed, Burstable or BestEffort, and which container demoted it. One sidecar missing a limit takes the whole pod out of Guaranteed, and QoS is immutable once the pod exists.",
    icon: "M4 20V9 M10 20V4 M16 20v-8 M22 20H2 M7 6l3-3 3 3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes qos class guaranteed burstable besteffort",
  },
  {
    slug: "kubernetes-node-capacity-calculator",
    name: "Node Capacity Planner",
    short: "Node capacity",
    tagline: "Allocatable is not capacity",
    description:
      "Work out what a node can actually schedule once kube-reserved, system-reserved and the eviction threshold are taken out, then bin pack your pods into it and see the stranded capacity.",
    icon: "M4 5h16v6H4z M4 13h16v6H4z M7 8h.01 M7 16h.01 M11 8h6 M11 16h6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes node allocatable capacity calculator",
  },
  {
    slug: "kubernetes-max-pods-calculator",
    name: "Max Pods per Node Calculator",
    short: "Max pods",
    tagline: "The ENI limit, not the 110 default",
    description:
      "Work out the real pod ceiling for a node. On EKS the AWS VPC CNI caps it by ENIs and IPs per instance type, and running out shows as pods stuck in ContainerCreating rather than as a scheduling failure.",
    icon: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 6l2.5 2.5 M18 18l-2.5-2.5",
    status: "live",
    category: "kubernetes",
    keyword: "eks max pods per node eni calculator",
  },
  {
    slug: "kubernetes-label-selector-tester",
    name: "Label Selector Tester",
    short: "Selector tester",
    tagline: "Which key failed, not just that one did",
    description:
      "Test a label selector against a set of objects and see exactly which key failed and why. Covers matchExpressions operators, and the difference between an empty selector that matches everything and an absent one that matches nothing.",
    icon: "M4 7h16 M4 12h10 M4 17h7 M15 15l3 3 4-5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes label selector matchexpressions tester",
  },
  {
    slug: "kubernetes-taint-toleration-tester",
    name: "Taint & Toleration Tester",
    short: "Taint tester",
    tagline: "Tolerations permit, they do not attract",
    description:
      "Work out which pods can schedule onto which tainted nodes, and what toleration would fix a rejection. Explains why a toleration never pulls a pod towards a node, which is the most common misunderstanding here.",
    icon: "M12 3 4 6v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V6l-8-3Z M9 11h6 M12 8v6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes taint toleration tester nodeselector",
  },
  {
    slug: "kubernetes-name-validator",
    name: "Resource Name Validator",
    short: "Name validator",
    tagline: "RFC 1123 subdomain, label, or 1035",
    description:
      "Check Kubernetes object names against the rule that actually applies to them. A Service may not contain a dot where a ConfigMap may, some fields require a leading letter, and a long Deployment name breaks the pod names it generates.",
    icon: "M4 7h16v10H4z M8 11h8 M8 14h4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes name validator dns-1123",
  },
  {
    slug: "kubernetes-label-validator",
    name: "Label & Annotation Validator",
    short: "Label validator",
    tagline: "Why your image tag is not a legal label",
    description:
      "Validate label keys, label values and annotations against their real limits. A label value is capped at 63 characters and may not contain a slash, which is why a URL or an image reference belongs in an annotation.",
    icon: "M20 12 12 4H5a1 1 0 0 0-1 1v7l8 8Z M8.5 8.5h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes label annotation validator",
  },
  {
    slug: "container-image-reference-parser",
    name: "Container Image Reference Parser",
    short: "Image parser",
    tagline: "Is that a registry or a Docker Hub user?",
    description:
      "Break an image reference into registry, namespace, repository, tag and digest, fully qualified. The first path component is only a registry if it has a dot or a colon, which is why myregistry/app quietly resolves to Docker Hub.",
    icon: "M4 8.5 12 4l8 4.5v7L12 20l-8-4.5Z M12 12v8 M4 8.5 12 13l8-4.5",
    status: "live",
    category: "docker",
    keyword: "docker image reference parser tag digest",
  },
  {
    slug: "crashloopbackoff-guide",
    name: "CrashLoopBackOff Guide",
    short: "CrashLoopBackOff",
    tagline: "The status is a timer, not a cause",
    description:
      "Where to actually look when a pod is in CrashLoopBackOff, in the order that finds it fastest. Covers the back-off schedule that only resets after ten minutes of uptime, and the causes that leave nothing useful in the logs.",
    icon: "M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 8v4.5 M12 16h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes crashloopbackoff how to fix",
  },
  {
    slug: "kubernetes-exit-code-reference",
    name: "Pod Exit Code Reference",
    short: "Exit codes",
    tagline: "137 is not always OOMKilled",
    description:
      "What a container exit code means, filterable by number or message. Explains that 137 is SIGKILL and has two unrelated causes, memory limit or an ignored SIGTERM, and how to tell which one you have from lastState.terminated.reason.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 8v5 M12 16h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes exit code 137 143 oomkilled",
  },
  {
    slug: "kubernetes-tls-certificate-decoder",
    name: "TLS Certificate Decoder",
    short: "TLS decoder",
    tagline: "When it expires, and what it covers",
    description:
      "Decode a certificate or a Kubernetes TLS Secret in your browser: expiry, subject alternative names, key size and chain order. Browsers ignore commonName entirely, so a certificate with no SAN is rejected outright, and that is reported first.",
    icon: "M12 2 4 5v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V5l-8-3Z M8.5 11.5h7 M8.5 14.5h4",
    status: "live",
    category: "kubernetes",
    keyword: "tls certificate decoder kubernetes secret",
  },
  {
    slug: "kubernetes-service-account-token-decoder",
    name: "ServiceAccount Token Decoder",
    short: "SA token decoder",
    tagline: "Bound or legacy, and when it dies",
    description:
      "Decode a Kubernetes ServiceAccount token and see which account it belongs to, which pod it is bound to, and when it expires. Legacy tokens have no expiry at all and cannot be revoked, which is reported as what it is.",
    icon: "M4 6h16v4H4z M4 14h9v4H4z M17 14h3v4h-3z M7 8h.01 M7 16h.01",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes service account token decoder",
  },
  {
    slug: "kubernetes-image-pull-secret-generator",
    name: "imagePullSecret Generator",
    short: "imagePullSecret",
    tagline: "The registry URL nobody gets right",
    description:
      "Build a .dockerconfigjson pull secret and understand its structure. Docker Hub must be written as https://index.docker.io/v1/ and nothing else, the key needs its leading dot, and getting either wrong fails the pull silently as anonymous.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M9 6h4v4H9z M3 15h11a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z M17 11a3 3 0 1 1 4 2.8V17h-4Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes imagepullsecret dockerconfigjson generator",
  },
  {
    slug: "cert-manager-certificate-generator",
    name: "cert-manager Certificate Generator",
    short: "cert-manager generator",
    tagline: "Issuer scope, and the rate limit that costs a week",
    description:
      "Generate a cert-manager Certificate with its Issuer or ClusterIssuer. Explains why issuerRef never crosses namespaces, why only DNS01 can issue a wildcard, and why you test against the staging endpoint before spending a production rate limit.",
    icon: "M12 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M9 14.5V21l3-2 3 2v-6.5",
    status: "live",
    category: "kubernetes",
    keyword: "cert-manager certificate generator",
  },
  {
    slug: "flux-helmrelease-generator",
    name: "Flux HelmRelease Generator",
    short: "Flux generator",
    tagline: "With the source it cannot work without",
    description:
      "Generate a Flux HelmRelease together with its HelmRepository or GitRepository source. Explains why sourceRef defaults to the wrong namespace, why a semver range upgrades itself with no git change, and that drift detection is off by default.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 12 19 5 M12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M5.5 18.5 9 15",
    status: "live",
    category: "kubernetes",
    keyword: "flux helmrelease generator",
  },
  {
    slug: "helm-chart-generator",
    name: "Helm Chart Scaffold Generator",
    short: "Helm scaffold",
    tagline: "Chart.yaml, values, and working templates",
    description:
      "Scaffold a Helm chart with a Chart.yaml, values.yaml and templates that indent correctly. Covers the difference between version and appVersion, why nindent exists, and why a list in values.yaml is replaced rather than merged.",
    icon: "M12 3 4 7v10l8 4 8-4V7l-8-4Z M12 12l8-4 M12 12v9 M12 12 4 8",
    status: "live",
    category: "kubernetes",
    keyword: "helm chart generator scaffold",
  },
  {
    slug: "argocd-application-generator",
    name: "Argo CD Application Generator",
    short: "Argo CD generator",
    tagline: "The defaults that are off, turned on",
    description:
      "Generate an Argo CD Application with pruning, self-healing and the delete finalizer set deliberately. Explains why the object must live in Argo CD's namespace, why deleting a file from git deletes nothing, and why Synced does not mean Healthy.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 3v9l6.5 6.5 M12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z M17 3l4 2-2 4",
    status: "live",
    category: "kubernetes",
    keyword: "argocd application yaml generator",
  },
  {
    slug: "kubernetes-ingress-generator",
    name: "Kubernetes Ingress Generator",
    short: "Ingress generator",
    tagline: "pathType, and the TLS secret that fails quietly",
    description:
      "Generate an Ingress with the required pathType on every path, an ingressClassName rather than the deprecated annotation, and TLS wired correctly. Explains why a missing TLS secret makes the controller serve its own self-signed certificate instead of erroring.",
    icon: "M12 3v5 M5 21v-6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v6 M9 8h6 M3 21h18",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes ingress yaml generator",
  },
  {
    slug: "kubernetes-hpa-generator",
    name: "Kubernetes HPA Generator",
    short: "HPA generator",
    tagline: "Why it says unknown and never scales",
    description:
      "Generate a HorizontalPodAutoscaler on autoscaling/v2. Explains that CPU targets are a percentage of the request rather than the limit, so a pod with no CPU request can never be scaled, and why scale-down waits five minutes by default.",
    icon: "M4 20V8 M10 20v-6 M16 20V4 M22 20H2 M13 7l3-3 3 3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes hpa autoscaler generator",
  },
  {
    slug: "kubernetes-security-context-generator",
    name: "Kubernetes SecurityContext Generator",
    short: "SecurityContext generator",
    tagline: "Pod level, container level, and which wins",
    description:
      "Generate a hardened pod and container securityContext. Explains which fields exist at which level, why runAsNonRoot does not set a user, and why a read-only root filesystem needs a writable /tmp or the container dies on its first temp file.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.5 12.5l1.8 1.8 3.7-3.8",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes securitycontext generator hardening",
  },
  {
    slug: "kubernetes-probe-generator",
    name: "Kubernetes Probe Generator",
    short: "Probe generator",
    tagline: "How long it gets to start before liveness kills it",
    description:
      "Generate liveness, readiness and startup probes, with the startup budget worked out and drawn to scale. Explains why initialDelaySeconds delays every later check too, and why a liveness probe that touches the database restarts every replica at once.",
    icon: "M3 12h4l2-7 4 14 2-7h6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes liveness readiness probe generator",
  },
  {
    slug: "kubernetes-pvc-generator",
    name: "Kubernetes PVC Generator",
    short: "PVC generator",
    tagline: "Access modes your storage can actually do",
    description:
      "Generate a PersistentVolumeClaim, with the access mode checked against what real storage backends support. EBS and Azure Disk cannot do ReadWriteMany, and a PVC asking for it stays Pending forever with nothing explaining why.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3v10c0 1.7-3.6 3-8 3s-8-1.3-8-3Z M4 7c0 1.7 3.6 3 8 3s8-1.3 8-3 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes pvc generator persistentvolumeclaim",
  },
  {
    slug: "kubernetes-resource-quota-generator",
    name: "Kubernetes ResourceQuota Generator",
    short: "ResourceQuota generator",
    tagline: "And the LimitRange that stops it breaking deploys",
    description:
      "Generate a ResourceQuota with the matching LimitRange, because the two are only safe together. The moment a quota sets requests.cpu, every pod without one is rejected, and the next deploy fails in a way that looks like the deploy broke.",
    icon: "M4 5h16v14H4z M4 10h16 M9 10v9 M12 5v5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes resourcequota limitrange generator",
  },
  {
    slug: "kubernetes-cronjob-generator",
    name: "Kubernetes CronJob Generator",
    short: "CronJob generator",
    tagline: "The fields that decide whether it runs",
    description:
      "Generate a CronJob with a timezone, a starting deadline and a hard timeout. Explains the 100 missed schedules cliff that stops a CronJob permanently, why overlapping runs are the default, and the 52 character name limit that silently breaks every Job it creates.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7.5V12l3 1.8 M17 3.5l2.5 2 M7 3.5 4.5 5.5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes cronjob generator yaml",
  },
  {
    slug: "kubernetes-network-policy-generator",
    name: "Kubernetes NetworkPolicy Generator",
    short: "NetworkPolicy generator",
    tagline: "With the DNS rule already in it",
    description:
      "Generate a NetworkPolicy that does not break DNS, excludes the cloud metadata endpoint from broad CIDR rules, and makes you choose whether your selectors are ANDed or ORed. Checked by our own NetworkPolicy analyzer as you type.",
    icon: "M12 2v6 M12 16v6 M5 12H2 M22 12h-3 M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6.5 6.5 9 9 M17.5 17.5 15 15 M6.5 17.5 9 15",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes network policy generator",
  },
  {
    slug: "kubernetes-rbac-generator",
    name: "Kubernetes RBAC Generator",
    short: "RBAC generator",
    tagline: "And what it actually grants",
    description:
      "Generate a Role or ClusterRole with its binding, checked by our own RBAC analyzer. Names the escalating verbs, the core API group that is an empty string, and why resourceNames does not restrict list or watch.",
    icon: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M3 20a6 6 0 0 1 12 0 M17 11l2 2 4-4 M18 17h5",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes rbac role generator",
  },
  {
    slug: "kubernetes-pdb-generator",
    name: "Kubernetes PodDisruptionBudget Generator",
    short: "PDB generator",
    tagline: "Can this budget ever be satisfied?",
    description:
      "Generate a PodDisruptionBudget and find out how many pods it actually leaves evictable. Catches the budgets that make kubectl drain retry forever, the fixed minAvailable that deadlocks on scale-down, and the empty selector that inverted meaning in policy/v1.",
    icon: "M12 3 4 6v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V6l-8-3Z M9 12h6 M12 9v6",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes poddisruptionbudget generator",
  },
  {
    slug: "kubernetes-api-deprecation-checker",
    name: "Kubernetes API Deprecation Checker",
    short: "Deprecation checker",
    tagline: "What breaks on the next upgrade",
    description:
      "Paste your manifests, pick a target version, and see which objects stop applying and which break later. Covers every API removal through 1.32, plus the field changes a version bump does not fix: the required pathType, the HPA target shape, and the PodDisruptionBudget selector that inverts meaning.",
    icon: "M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes deprecated api checker",
  },
  {
    slug: "kubeconfig-viewer",
    name: "Kubeconfig Viewer",
    short: "Kubeconfig viewer",
    tagline: "Read it without handing it to anyone",
    description:
      "See every context, cluster and user in a kubeconfig, with client certificate expiry decoded from the certificate itself. Flags system:masters, exec plugins that run code on your machine, and the fact that Kubernetes has no certificate revocation at all.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M14.5 9.5a2 2 0 1 0-2.8 1.8L9 14v1.5h1.5L11 15h1v-1h1l.8-.8a2 2 0 0 0 .7-3.7Z",
    status: "live",
    category: "kubernetes",
    keyword: "kubeconfig viewer decoder",
  },
  {
    slug: "kubernetes-quantity-parser",
    name: "Kubernetes Quantity Parser",
    short: "Quantity parser",
    tagline: "What 512Mi, 100m and 1e3 actually mean",
    description:
      "Convert and validate Kubernetes resource quantities: millicores to cores, Mi to MB, and every suffix the API server accepts. Catches memory: 500m, which is half a byte rather than 500 megabytes, and the MB and K suffixes that are rejected outright.",
    icon: "M4 7h16 M4 12h10 M4 17h13 M18 15l3 2-3 2",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes cpu millicore memory unit converter",
  },
  {
    slug: "kubernetes-yaml-splitter",
    name: "Multi-Document YAML Splitter",
    short: "YAML splitter",
    tagline: "One file per object, in apply order",
    description:
      "Split a multi-document manifest into one file per object, with the original text preserved comment for comment. Names each file in apply order, and flags the objects defined twice, where the second silently wins.",
    icon: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
    status: "live",
    category: "kubernetes",
    keyword: "split multi document kubernetes yaml",
  },
  {
    slug: "env-to-configmap",
    name: ".env to ConfigMap & Secret",
    short: ".env converter",
    tagline: "Split the credentials out on the way",
    description:
      "Turn a .env file into a ConfigMap and a Secret, with the credentials separated automatically. Names the keys that envFrom silently drops, and the values YAML turns into numbers so the apply fails.",
    icon: "M5 3h9l5 5v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z M14 3v5h5 M8 13h8 M8 16.5h5",
    status: "live",
    category: "kubernetes",
    keyword: "env file to kubernetes configmap",
  },
  {
    slug: "kubernetes-secret-decoder",
    name: "Kubernetes Secret Decoder",
    short: "Secret decoder",
    tagline: "See what is actually in there",
    description:
      "Decode the base64 in a Kubernetes Secret manifest and see every value in plain text, with the credentials it recognises called out. Runs entirely in your browser, which is the only sane place to paste a Secret.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M8.5 12h7 M8.5 15h4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes secret decoder base64",
  },
  {
    slug: "cidr-calculator",
    name: "VPC Subnet & CIDR Calculator",
    short: "CIDR calculator",
    tagline: "How many hosts, and does it overlap?",
    description:
      "Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one. Paste several and it checks them for overlaps.",
    icon: "M3 12h18 M12 3v18 M5.6 5.6l12.8 12.8 M18.4 5.6 5.6 18.4",
    status: "live",
    category: "general",
    keyword: "vpc subnet cidr calculator",
  },
  {
    slug: "cron-expression-parser",
    name: "Cron Expression Explainer",
    short: "Cron explainer",
    tagline: "What it means, and when it next runs",
    description:
      "Turn a cron expression into a sentence, see its next six run times in UTC and your own timezone, and catch the traps: the day-of-month and day-of-week OR rule, impossible dates, and the CronJob timezone default.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7v5l3.5 2",
    status: "live",
    category: "general",
    keyword: "cron expression parser explainer",
  },
  {
    slug: "vpc-subnet-planner",
    name: "VPC Subnet Planner",
    short: "Subnet planner",
    tagline: "Lay out the whole VPC at once",
    description:
      "Give it a VPC CIDR, a number of availability zones and your tiers, and get every subnet range allocated, with the AWS usable-host count, deliberate headroom for growth, and an optional Terraform locals block.",
    icon: "M4 5h16v5H4z M4 14h7v5H4z M13 14h7v5h-7z",
    status: "live",
    category: "general",
    keyword: "vpc subnet planner terraform",
  },
  {
    slug: "cron-expression-generator",
    name: "Cron Expression Generator",
    short: "Cron generator",
    tagline: "Pick a schedule, get the expression",
    description:
      "Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults. It refuses the combinations that look right and silently skip runs.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7.5v4.5l3 1.8 M9.5 12h5",
    status: "live",
    category: "general",
    keyword: "cron expression generator",
  },
  {
    slug: "json-validator",
    name: "JSON Validator & Formatter",
    short: "JSON validator",
    tagline: "Valid? And where exactly is it wrong?",
    description:
      "Validate and format JSON with the exact line and column of any error, named for what it actually is: trailing comma, single quotes, unquoted key, comment. Also catches large integers that silently lose precision.",
    icon: "M8 4H6a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h2 M16 4h2a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2h-2",
    status: "live",
    category: "data",
    keyword: "json validator formatter",
  },
  {
    slug: "yaml-validator",
    name: "YAML Validator",
    short: "YAML validator",
    tagline: "The line, the column, and the reason",
    description:
      "Validate any YAML and get the exact position of a syntax error in plain language. Catches tabs, indentation that does not line up, and the unquoted values YAML quietly turns into booleans and octals.",
    icon: "M4 6h16 M4 12h10 M4 18h13 M18 9l3 3-3 3",
    status: "live",
    category: "data",
    keyword: "yaml validator online",
  },
  {
    slug: "yaml-json-converter",
    name: "YAML to JSON Converter",
    short: "YAML/JSON converter",
    tagline: "Either direction, and what it costs",
    description:
      "Convert YAML to JSON or back, with the direction detected automatically and key order preserved. Tells you what the conversion loses: comments, anchors, the document separator.",
    icon: "M4 8h13l-3-3 M20 16H7l3 3",
    status: "live",
    category: "data",
    keyword: "yaml to json converter",
  },
  {
    slug: "base64-encode-decode",
    name: "Base64 Encoder & Decoder",
    short: "Base64",
    tagline: "Both directions, UTF-8 done right",
    description:
      "Encode or decode base64 with the direction detected automatically. Non-ASCII text survives the round trip, both alphabets are handled, and binary output is a hex dump rather than replacement characters.",
    icon: "M4 7h6v10H4z M14 7h6v4h-6z M14 13h6v4h-6z",
    status: "live",
    category: "encoding",
    keyword: "base64 encode decode",
  },
  {
    slug: "unix-timestamp-converter",
    name: "Unix Timestamp Converter",
    short: "Timestamp",
    tagline: "Seconds or milliseconds? It says which",
    description:
      "Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone. Units are detected from the digit count and named, and the 2038 limit is flagged.",
    icon: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z M12 7.5V12l3.5 2",
    status: "live",
    category: "encoding",
    keyword: "unix timestamp converter",
  },
  {
    slug: "dockerfile-linter",
    name: "Dockerfile Linter",
    short: "Dockerfile linter",
    tagline: "What this image will do to you later",
    description:
      "Check a Dockerfile in your browser for the mistakes that cost you later: unpinned base images, containers running as root, credentials baked into a layer, shell-form CMD that never receives SIGTERM, and the layer ordering that makes every build slow.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M14 11h4v4h-4z M9 6h4v4H9z M3 15h18a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z",
    status: "live",
    category: "docker",
    keyword: "dockerfile linter best practices",
  },
  {
    slug: "docker-run-to-kubernetes",
    name: "docker run to Kubernetes YAML",
    short: "docker run converter",
    tagline: "And the flags that have no equivalent",
    description:
      "Turn a docker run command into a Deployment and a Service, with the differences named rather than glossed over: -m 512m is 512 mebibytes to Docker and half a byte to Kubernetes, there is no host port, and trailing words are args rather than command.",
    icon: "M4 11h4v4H4z M9 11h4v4H9z M9 6h4v4H9z M3 15h11a5 5 0 0 1-5 4H8a5 5 0 0 1-5-4Z M17 4l4 4-4 4 M21 8h-6",
    status: "live",
    category: "docker",
    keyword: "docker run to kubernetes yaml converter",
  },
  {
    slug: "csp-evaluator",
    name: "CSP Evaluator",
    short: "CSP evaluator",
    tagline: "Does this policy actually stop anything?",
    description:
      "Paste a Content-Security-Policy header and find out what it really enforces. Flags unsafe-inline, wildcards and data: script sources, and the directives like base-uri and frame-ancestors that do not fall back to default-src.",
    icon: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9.5 12.5l1.8 1.8 3.7-3.8",
    status: "live",
    category: "web",
    keyword: "content security policy checker",
  },
  {
    slug: "jwt-decoder",
    name: "JWT Decoder & Inspector",
    short: "JWT decoder",
    tagline: "Read the claims, and what is wrong with them",
    description:
      "Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired. Flags alg: none, missing expiry, long lifetimes and secrets sitting in the payload.",
    icon: "M4 6h16v4H4z M4 14h9v4H4z M17 14h3v4h-3z",
    status: "live",
    category: "encoding",
    keyword: "jwt decoder online",
  },
  {
    slug: "hash-generator",
    name: "Hash Generator",
    short: "Hash generator",
    tagline: "MD5 through SHA-512, and which to trust",
    description:
      "Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser. Says which algorithms are broken and why, and explains the trailing-newline difference that makes this disagree with sha256sum.",
    icon: "M9 3 7 21 M17 3l-2 18 M4 8.5h17 M3 15.5h17",
    status: "live",
    category: "cryptography",
    keyword: "sha256 md5 hash generator",
  },
  {
    slug: "which-cryptography-algorithm",
    name: "Which Algorithm Should I Use?",
    short: "Algorithm chooser",
    tagline: "The right one, and the wrong ones",
    description:
      "Which cryptographic algorithm for which job, with real parameters: password storage, API keys, encryption at rest, signing, key derivation, MACs and randomness. Includes the two cases where the usual advice is applied too hard.",
    icon: "M12 3 4 7v6c0 5 3.4 8.9 8 10 4.6-1.1 8-5 8-10V7l-8-4Z M12 8v5 M12 16h.01",
    status: "live",
    category: "cryptography",
    keyword: "which hashing algorithm should i use",
  },
  {
    slug: "uuid-generator",
    name: "UUID Generator",
    short: "UUID generator",
    tagline: "v4 for random, v7 for sortable",
    description:
      "Generate UUIDs in bulk, version 4 or the newer time-ordered version 7, in any format you need. Explains why a random UUID makes a poor primary key and shows the timestamp embedded in every v7 value.",
    icon: "M4 7h16v10H4z M8 11h.01 M12 11h.01 M16 11h.01 M8 14h8",
    status: "live",
    category: "secrets",
    keyword: "uuid generator v4 v7",
  },
  {
    slug: "iam-policy-evaluator",
    name: "IAM Policy Evaluator",
    short: "IAM evaluator",
    tagline: "Is this actually allowed?",
    description:
      "Paste your IAM policies, name an action, resource and principal, and get a straight allowed or denied with the exact statement that decided it. Evaluates AWS's real precedence locally: explicit deny wins, NotAction, wildcards, SCPs and permissions boundaries.",
    icon: "M12 3 4 6v6c0 5 3.4 9.2 8 10 4.6-.8 8-5 8-10V6l-8-3Z M9 12.5l2 2 4.5-4.5",
    status: "live",
    category: "aws",
    keyword: "iam policy simulator evaluator",
  },
  {
    slug: "cloud-waste-calculator",
    name: "Cloud Waste Calculator",
    short: "Waste calculator",
    tagline: "Estimate what you are burning",
    description:
      "Estimate how much of your cloud bill is going to idle instances, unattached disks, forgotten snapshots and orphaned IPs, based on your spend and workload profile.",
    icon: "M12 1v22 M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
    status: "soon",
    category: "cloud",
    keyword: "cloud waste calculator",
  },
  {
    slug: "s3-bucket-policy-analyzer",
    name: "S3 Bucket Policy Analyzer",
    short: "S3 policy analyzer",
    tagline: "Is this bucket actually public?",
    description:
      "Paste an S3 bucket policy and get a straight answer on whether anyone on the internet can read, write or list it, plus the guardrails it is missing. Runs in your browser.",
    icon: "M4 7h16l-1.4 12.3a2 2 0 0 1-2 1.7H7.4a2 2 0 0 1-2-1.7Z M4 7c0-1.6 3.6-2.9 8-2.9s8 1.3 8 2.9-3.6 2.9-8 2.9S4 8.6 4 7Z",
    status: "live",
    category: "aws",
    keyword: "s3 bucket policy analyzer",
  },
  {
    slug: "s3-bucket-policy-generator",
    name: "S3 Bucket Policy Generator",
    short: "S3 policy generator",
    tagline: "Pick a pattern, get a safe policy",
    description:
      "Generate an S3 bucket policy for private, CloudFront, cross-account or public-read access, with HTTPS-only, SSE-KMS, VPC endpoint and organization guardrails. Checked by our own analyzer before you see it.",
    icon: "M4 7h16l-1.4 12.3a2 2 0 0 1-2 1.7H7.4a2 2 0 0 1-2-1.7Z M4 7c0-1.6 3.6-2.9 8-2.9s8 1.3 8 2.9-3.6 2.9-8 2.9S4 8.6 4 7Z M12 11v6 M9 14h6",
    status: "live",
    category: "aws",
    keyword: "s3 bucket policy generator",
  },
  {
    slug: "aws-arn-decoder",
    name: "AWS ARN Decoder",
    short: "ARN decoder",
    tagline: "Split it up, and check it is right",
    description:
      "Paste one ARN or a hundred and see every field broken out and explained, with the mistakes that make an ARN silently match nothing: wrong partition for the region, a region on a global service, a short account id.",
    icon: "M4 8h16 M4 16h16 M9 4 7 20 M17 4l-2 16",
    status: "live",
    category: "aws",
    keyword: "aws arn decoder parser",
  },
  {
    slug: "cis-benchmark-explorer",
    name: "CIS Benchmark Explorer",
    short: "CIS explorer",
    tagline: "Work the controls, track the gaps",
    description:
      "Browse the CIS Foundations Benchmark controls for AWS, Azure and GCP, tick off what you have covered, and export a gap report for your auditor.",
    icon: "M9 4.5h6v2.5H9z M9 5.75H7a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6.75a1 1 0 0 0-1-1h-2 M9.5 13l2 2 3.5-3.5",
    status: "soon",
    category: "cloud",
    keyword: "cis benchmark checklist",
  },
  {
    slug: "docker-compose-to-kubernetes",
    name: "Docker Compose to Kubernetes",
    short: "Compose converter",
    tagline: "And why depends_on has no equivalent",
    description:
      "Turn a docker-compose.yml into Deployments, Services, PersistentVolumeClaims and ConfigMaps, with the parts that do not translate named rather than dropped: depends_on does not order pod startup, a bind mount has no cluster equivalent, Compose command maps to Kubernetes args, and mem_limit: 512m means 512 mebibytes rather than half a byte.",
    icon: "M2 4h6v4H2z M2 10h6v4H2z M2 16h6v4H2z M10 12h3.5 M12.5 10l2 2-2 2 M19 8l3.5 2v4l-3.5 2-3.5-2v-4Z",
    status: "live",
    // Docker, not Kubernetes. The rule is to categorise by what the visitor is
    // holding, and they are holding a Compose file. Same call as the docker run
    // converter, which is recorded in the engine README.
    category: "docker",
    keyword: "docker compose to kubernetes converter",
  },
  {
    slug: "ingress-to-gateway-api",
    name: "Ingress to Gateway API Converter",
    short: "Ingress to Gateway API",
    tagline: "Which annotations silently stop working",
    description:
      "Convert Ingress objects into a Gateway plus one HTTPRoute each, with every controller-specific annotation classified: direct equivalent, implementation-specific extension, or none at all. Names the ones that fail silently after the migration, the pathType that cannot be mapped, and the ReferenceGrants that cross-namespace references need. Runs in your browser.",
    icon: "M5 3v18 M19 3v18 M9 12h6.5 M13 9.5 15.5 12 13 14.5",
    status: "live",
    category: "kubernetes",
    keyword: "ingress to gateway api converter",
  },
  {
    slug: "kubernetes-manifest-visualizer",
    name: "Kubernetes Manifest Topology Visualizer",
    short: "Manifest visualizer",
    tagline: "What points at what, and what points at nothing",
    description:
      "Paste a bundle of manifests and see the object graph. Resolves Ingress to Service, Service to pods, and every ConfigMap, Secret, PVC and ServiceAccount a workload names, then reports the references that lead nowhere. Runs in your browser.",
    icon: "M12 6.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z M5 21.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z M12 6.5v4 M12 10.5H5V16 M12 10.5h7V16 M17 18l4 4 M21 18l-4 4",
    status: "live",
    category: "kubernetes",
    keyword: "kubernetes manifest reference graph missing configmap",
  },
  {
    slug: "kubernetes-patch-tester",
    name: "Kubernetes Patch Tester",
    short: "Patch tester",
    tagline: "Which --type, and what it deletes",
    description:
      "Apply a patch to a Kubernetes object as strategic, merge or json and see the resulting object plus every field that changed. A merge patch replaces whole lists, which is how a one-line image bump deletes a sidecar. Runs in your browser.",
    icon: "M3 5h11v11H3z M6 9h5 M6 12h3 M14 13h7v7h-7z M17.5 15v3 M16 16.5h3",
    status: "live",
    category: "kubernetes",
    keyword: "kubectl patch strategic merge json",
  },
  {
    slug: "kubectl-jsonpath-tester",
    name: "kubectl JSONPath Tester",
    short: "JSONPath tester",
    tagline: "kubectl's dialect, not generic JSONPath",
    description:
      "Test a kubectl -o jsonpath template against real kubectl get output and see exactly what it would print. Implements k8s.io/client-go/util/jsonpath rather than generic JSONPath: the {} wrapper, range and end, escaped dots in label and annotation keys, and the filters kubectl actually supports. Explains why a path that matches nothing prints nothing and exits 0.",
    icon: "M9 4H7a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2h2 M9.5 12h.01 M13 12h.01 M16.5 12h.01 M19 9.5 21.5 12 19 14.5",
    status: "live",
    category: "kubernetes",
    keyword: "kubectl jsonpath tester expression",
  },
  {
    slug: "confluent-wire-format-decoder",
    name: "Confluent Wire Format Decoder",
    short: "Wire format decoder",
    tagline: "The five junk bytes in front of your payload",
    description:
      "Paste a Kafka message as base64 or hex and get the first five bytes explained: the magic byte, the 4-byte big-endian schema id, and where the payload actually starts, which is a different offset for protobuf than for Avro. Runs in your browser, so the id is read and never looked up.",
    icon: "M3 7h3v10H3z M8 7h8v10H8z M10 7v10 M12 7v10 M14 7v10 M18 7h3v10h-3z",
    status: "live",
    category: "kafka",
    keyword: "confluent wire format schema id",
  },
  {
    slug: "kafka-partitioner-calculator",
    name: "Kafka Partitioner Calculator",
    short: "Partitioner calculator",
    tagline: "Which partition does this key land on?",
    description:
      "Work out which Kafka partition each message key lands on: murmur2 with seed 0x9747b28c over the UTF-8 key bytes, masked and taken modulo the partition count, exactly as the Java producer does. See the resulting distribution, and which keys move if you add partitions. Runs in your browser.",
    icon: "M4 3v18 M7 7h13 M7 12h7 M7 17h10",
    status: "live",
    category: "kafka",
    keyword: "kafka partitioner calculator",
  },
  {
    slug: "kafka-topic-name-validator",
    name: "Kafka Topic Name Validator",
    short: "Topic name validator",
    tagline: "Legal, risky, or 249 characters too long?",
    description:
      "Check Kafka topic names in your browser. The exact offending character with a caret, the 249 character limit and why it is not 255, the reserved internal topics, and the \".\" against \"_\" collision that makes two legal topics report one set of metrics.",
    icon: "M3 5h18v8H3z M7 9h3.5 M13.5 9h3.5 M9.5 16.5 12 14 14.5 16.5 M6 20h12",
    status: "live",
    category: "kafka",
    keyword: "kafka topic name validator rules",
  },
  {
    slug: "kafka-replication-safety-checker",
    name: "Kafka Replication Safety Checker",
    short: "Replication safety",
    tagline: "How many brokers can you lose",
    description:
      "Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.factor, min.insync.replicas, acks and unclean.leader.election.enable read together. Runs in your browser.",
    icon: "M3 3h18v5H3z M3 9.5h18v5H3z M3 16h18v5H3z M7 5.5h.01 M7 12h.01 M7 18.5h.01",
    status: "live",
    category: "kafka",
    keyword: "kafka min.insync.replicas acks replication factor",
  },
  {
    slug: "kafka-producer-config-linter",
    name: "Kafka Producer Config Linter",
    short: "Producer config linter",
    tagline: "Will it start, and will it lose a record?",
    description:
      "Lint a Kafka producer .properties file in your browser: the settings that stop the client starting, the acks and idempotence defaults that changed in Kafka 3.0, silent reordering with more than one request in flight, and why delivery.timeout.ms bounds retries rather than the retry count.",
    icon: "M3 5h14 M3 10h9 M3 15h14 M14 19.5l2.5 2.5L22 16",
    status: "live",
    category: "kafka",
    keyword: "kafka producer acks idempotence config",
  },
  {
    slug: "kafka-acl-generator",
    name: "Kafka ACL Generator",
    short: "ACL generator",
    tagline: "The grant you forgot is on another resource type",
    description:
      "Generate the kafka-acls.sh commands an activity actually needs, with the reason for each grant. A producer needs DESCRIBE as well as WRITE because it fetches metadata first. A consumer needs READ on the group, which is a separate resource type and the most commonly forgotten grant. A transactional producer needs a third. Every authorization error names the resource it tried, never the one it lacked.",
    icon: "M12 3l8 4v6c0 4-3.4 7.3-8 8-4.6-.7-8-4-8-8V7z M9 12l2 2 4-4",
    status: "live",
    category: "kafka",
    keyword: "kafka acl generator kafka-acls authorization permissions",
  },
  {
    slug: "kafka-topic-config-generator",
    name: "Kafka Topic Config Generator",
    short: "Topic config generator",
    tagline: "min.insync.replicas is the one that matters",
    description:
      "Generate a kafka-topics.sh create command or a topic properties file, with the replication factor and min.insync.replicas checked against each other. Setting them equal means the topic stops accepting acks=all writes the moment one broker restarts, including for a routine rolling upgrade, and it is the most common way a durably configured topic becomes unavailable.",
    icon: "M4 5h16v4H4z M4 13h16v6H4z M8 5v4 M12 5v4 M16 5v4",
    status: "live",
    category: "kafka",
    keyword: "kafka topic config generator retention min insync replicas",
  },
  {
    slug: "kafka-client-properties-generator",
    name: "Kafka client.properties Generator",
    short: "client.properties generator",
    tagline: "The file every CLI tool asks for",
    description:
      "Generate the client.properties that kafka-topics.sh, kafka-acls.sh and kafka-consumer-groups.sh take with --command-config. Connection and security only, with no password in it: credentials are referenced from a mounted secret through Kafka's own FileConfigProvider. The flag differs per tool and passing the wrong one is silently ignored, which the notes name.",
    icon: "M9 3h6v4H9z M5 7h14v14H5z M9 12h6 M9 16h6",
    status: "live",
    category: "kafka",
    keyword: "kafka client properties command-config sasl ssl cli",
  },
  {
    slug: "kafka-producer-config-generator",
    name: "Kafka Producer Config Generator",
    short: "Producer config generator",
    tagline: "No password field, on purpose",
    description:
      "Generate a Kafka producer .properties file from a few choices, with acks, enable.idempotence, retries and max.in.flight set together because they only mean anything read as a group. There is no password field: the output references a mounted secret through Kafka's own FileConfigProvider and the commands to create it come with it. Checked by the producer config linter on this site as you change it.",
    icon: "M4 6h10 M4 12h16 M4 18h7 M17 4l3 3-3 3",
    status: "live",
    category: "kafka",
    keyword: "kafka producer config generator properties sasl",
  },
  {
    slug: "kafka-consumer-config-generator",
    name: "Kafka Consumer Config Generator",
    short: "Consumer config generator",
    tagline: "The commit mode decides the semantics",
    description:
      "Generate a Kafka consumer .properties file, with the heartbeat kept in proportion to the session timeout and the cooperative assignor emitted the way it can actually be adopted. Automatic commits give at-most-once and manual give at-least-once, so the choice is presented as the semantics rather than as a boolean. No password field: credentials go through a config provider reference.",
    icon: "M20 6H10 M20 12H4 M20 18h-7 M7 4L4 7l3 3",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer config generator properties group",
  },
  {
    slug: "kafka-storage-calculator",
    name: "Kafka Disk and Retention Calculator",
    short: "Disk and retention",
    tagline: "retention.bytes is per partition",
    description:
      "Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.bytes to set for it. retention.bytes is per partition rather than per topic, which is the single most expensive misreading in Kafka configuration, and a segment is only deleted once closed, so a partition holds more than its budget allows. Both are in the arithmetic.",
    icon: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3v10c0 1.7-3.6 3-8 3s-8-1.3-8-3z M4 7c0 1.7 3.6 3 8 3s8-1.3 8-3 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    status: "live",
    category: "kafka",
    keyword: "kafka disk retention sizing storage calculator",
  },
  {
    slug: "kafka-partition-calculator",
    name: "Kafka Partition Count Calculator",
    short: "Partition count",
    tagline: "The number you can never reduce",
    description:
      "Choose a partition count from target throughput, per-partition throughput and consumer group size, and see which of the three actually binds. Partitions can be added and never removed, and adding them rehashes keys so per-key ordering breaks across the change, which makes this one of the few Kafka numbers worth overshooting deliberately.",
    icon: "M4 6h16 M4 12h16 M4 18h16 M9 3v18 M15 3v18",
    status: "live",
    category: "kafka",
    keyword: "kafka partition count calculator throughput parallelism",
  },
  {
    slug: "kafka-cluster-sizing-calculator",
    name: "Kafka Cluster Sizing and Replication Traffic",
    short: "Cluster sizing",
    tagline: "The traffic no client metric shows",
    description:
      "Size a Kafka cluster on network, disk and the replication floor at once, and see which binds. Replication carries the produce traffic times the replication factor minus one between brokers, which is invisible to every producer and consumer metric, so a network budget built from client figures alone comes out low by exactly that much. Cross-zone replication is costed too.",
    icon: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M8 8l-2-2 M16 8l2-2 M8 16l-2 2 M16 16l2 2 M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    status: "live",
    category: "kafka",
    keyword: "kafka cluster sizing brokers replication traffic bandwidth",
  },
  {
    slug: "kafka-consumer-lag-calculator",
    name: "Kafka Consumer Lag Catch-Up Calculator",
    short: "Consumer lag",
    tagline: "Whether it ever clears, not just when",
    description:
      "Work out how long a Kafka consumer backlog takes to clear, and whether it clears at all. A backlog drains from the surplus between the consume rate and the produce rate, not from the consume rate, so dividing lag by throughput gives a comforting number that describes nothing. If there is no surplus the answer is not a large number, it is never.",
    icon: "M3 17l6-6 4 4 8-8 M17 7h4v4 M3 21h18",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer lag catch up calculator backlog",
  },
  {
    slug: "kafka-jaas-config-decoder",
    name: "Kafka JAAS Config Decoder",
    short: "JAAS config decoder",
    tagline: "The line that stops SASL working",
    description:
      "Decode and check a sasl.jaas.config value in your browser, without the password ever being printed back. Catches the missing trailing semicolon, a login module that does not match sasl.mechanism, a security.protocol that means none of it is read, an unclosed quote in a password, and a config provider reference that was never wired up. Paste the whole .properties file and the three settings are checked against each other.",
    icon: "M8 11V7a4 4 0 0 1 8 0v4 M6 11h12v9H6z M12 15v2",
    status: "live",
    category: "kafka",
    keyword: "kafka sasl jaas config plain scram kerberos",
  },
  {
    slug: "kafka-crc32c-calculator",
    name: "Kafka CRC32C Calculator and Batch Verifier",
    short: "CRC32C calculator",
    tagline: "Which CRC, over which bytes",
    description:
      "Compute CRC32C and CRC32 over any bytes, or paste a whole record batch and have its stored checksum verified. Kafka switched from CRC32 to CRC32C with message format v2, and the v2 checksum covers from the attributes field rather than the whole batch, so a mismatch is usually the wrong algorithm, the wrong range or a truncated copy rather than corrupt data. The report names which.",
    icon: "M12 3a9 9 0 1 0 9 9 M12 3v9l6 3 M4.5 7.5 3 6",
    status: "live",
    category: "kafka",
    keyword: "kafka crc32c checksum record batch castagnoli",
  },
  {
    slug: "kafka-config-upgrade-checker",
    name: "Kafka Config Upgrade Checker",
    short: "Config upgrade checker",
    tagline: "What breaks when you upgrade Kafka",
    description:
      "Paste a Kafka config, pick the version you run and the version you are moving to, and see what stops existing, what value stops being accepted, and which default moves under a setting you never wrote down. Reads Kafka's own ConfigDef for all sixteen releases from 2.5 to 4.1, and separates the settings that are silently ignored from the ones that stop a broker booting.",
    icon: "M12 3v12 M7.5 10.5 12 15l4.5-4.5 M4 19h16",
    status: "live",
    category: "kafka",
    keyword: "kafka upgrade deprecated config removed 4.0 kraft",
  },
  {
    slug: "kafka-config-diff",
    name: "Kafka Config Diff",
    short: "Config diff",
    tagline: "Which change actually changed something",
    description:
      "Compare two Kafka configs by what they mean rather than by their text. acks=-1 and acks=all are named as the same setting, key order and duplicate keys are resolved the way a client resolves them, and a deleted line is reported as the fallback to a default that it is, including the defaults that moved in Kafka 3.0. Credential values are never shown.",
    icon: "M4 4h7v16H4z M13 4h7v16h-7z M6.5 9h2 M15.5 9h2 M6.5 13h2 M15.5 13h2 M15.5 16.5h2",
    status: "live",
    category: "kafka",
    keyword: "kafka config diff compare properties",
  },
  {
    slug: "kafka-consumer-config-linter",
    name: "Kafka Consumer Config Linter",
    short: "Consumer config linter",
    tagline: "Why the group rebalances, and where the records went",
    description:
      "Paste a Kafka consumer .properties file and get the rebalance, offset and delivery problems named with the exact line: max.poll.records against max.poll.interval.ms, the heartbeat and session timeout pair, the auto-commit that quietly gives you at-most-once, and auto.offset.reset=latest skipping every message already in the topic. Runs in your browser.",
    icon: "M3 5h11 M3 10h11 M3 15h11 M18 6v9 M15 12l3 3 3-3",
    status: "live",
    category: "kafka",
    keyword: "kafka consumer config linter",
  },
];

export const LIVE_TOOLS = TOOLS.filter((t) => t.status === "live");

export const getTool = (slug: string): Tool => {
  const tool = TOOLS.find((t) => t.slug === slug);
  if (!tool) throw new Error(`Unknown tool slug: ${slug}`);
  return tool;
};

/** Live tools grouped by category, in category order. Empty groups are dropped. */
export const TOOLS_BY_CATEGORY = TOOL_CATEGORIES.map((category) => ({
  ...category,
  tools: TOOLS.filter((t) => t.category === category.key),
})).filter((group) => group.tools.length > 0);
