// Harness for Kustomize, the Helm chart validator, the values diff and the
// five small cluster tools.
//
// What is pinned, and why each earns its place:
//
//   1. **Kustomize's transformer ORDER**, which is the fact the tool exists to
//      show: patches run before name prefixes, so a prefix lands on a name the
//      patch may already have changed. Applying them in field order gives a
//      different and plausible answer.
//   2. **Anything needing a filesystem is REPORTED, never silently dropped.**
//      A base treated as empty produces output that looks complete and is
//      missing most of the cluster.
//   3. **commonLabels reaching the selector**, which is what makes a Kustomize
//      change break the next apply with `field is immutable`.
//   4. **Helm's version rules**: `version` must be SemVer 2 and `appVersion`
//      need not be, which is why the two look interchangeable and are not.
//   5. **Node affinity: required excludes, preferred only scores.** A preferred
//      rule matching nothing must not exclude anything, or the tool inverts the
//      single most important distinction in scheduling.
//   6. **NotIn matches a node with no such label**, which reads backwards and
//      is correct.
//   7. **Nothing throws**, across every analyzer.
//
// Run:
//   npx esbuild src/lib/tools/__check-k8s-overlay.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/k8sov.mjs" \
//     && node "$TEMP/k8sov.mjs"

import { parseYaml } from "./yaml-lint";
import { buildKustomization, readKustomization, rewriteImage, splitInput } from "./kustomize";
import { SEMVER, validateChart } from "./helm-validate";
import {
  analyzeGoTemplate,
  analyzeHelmChart,
  analyzeKustomizeBuild,
  analyzeValuesDiff,
} from "./k8s-overlay";
import {
  checkApiVersions,
  compareVersions,
  encodeK8sSecret,
  estimateClusterCost,
  parseNodes,
  planClusterCidrs,
  testNodeAffinity,
} from "./k8s-cluster";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

const build = (source: string) => {
  const parsed = parseYaml(source);
  const { kustomization, resources } = splitInput(parsed.documents);
  return buildKustomization(readKustomization(kustomization ?? {}), resources);
};

const DEPLOY = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 1
  selector:
    matchLabels: { app: api }
  template:
    metadata:
      labels: { app: api }
    spec:
      containers:
        - name: api
          image: myapp:1.0.0`;

// ---------------------------------------------------------------------------
// 1. Transformer order: patches run BEFORE name prefixes
// ---------------------------------------------------------------------------

{
  // The patch renames the object; the prefix must then apply to the NEW name.
  const result = build(`namePrefix: prod-
patches:
  - target: { kind: Deployment, name: api }
    patch:
      metadata:
        name: renamed
---
${DEPLOY}`);
  const doc = result.documents[0] as { metadata: { name: string } };
  same(
    "a namePrefix lands on the name the patch already changed",
    doc.metadata.name,
    "prod-renamed",
  );
}

{
  const result = build(`namePrefix: prod-
nameSuffix: -v2
---
${DEPLOY}`);
  const doc = result.documents[0] as { metadata: { name: string } };
  same("prefix and suffix both apply", doc.metadata.name, "prod-api-v2");
}

{
  // replicas: targets the ORIGINAL name, before affixes, which is what
  // kustomize does and is easy to get wrong.
  const result = build(`namePrefix: prod-
replicas:
  - name: api
    count: 5
---
${DEPLOY}`);
  const doc = result.documents[0] as { spec: { replicas: number } };
  same("replicas matches the pre-prefix name", doc.spec.replicas, 5);
}

// ---------------------------------------------------------------------------
// 2. Anything needing a filesystem is reported, never dropped
// ---------------------------------------------------------------------------

{
  const result = build(`resources:
  - ../base
  - https://github.com/example/repo//overlay
namePrefix: prod-
---
${DEPLOY}`);
  same("both unresolvable references are reported", result.findings.filter((f) => f.id === "KZM001").length, 2);
  const remote = result.findings.find((f) => f.title.includes("github.com"));
  check("a remote reference says it is remote", (remote?.detail ?? "").includes("network"), remote?.detail);
  const path = result.findings.find((f) => f.title.includes("../base"));
  check("a path says there is no filesystem", (path?.detail ?? "").includes("filesystem"), path?.detail);
  same("and the pasted resource is still built", result.documents.length, 1);
}
{
  const result = build(`configMapGenerator:
  - name: cfg
    files: [config.yaml]
---
${DEPLOY}`);
  check("a file-based generator is reported", result.findings.some((f) => f.id === "KZM001"));
  check("and no ConfigMap is invented for it", !result.documents.some((d) => (d as { kind?: string }).kind === "ConfigMap"));
}
{
  const result = build(`configMapGenerator:
  - name: cfg
    literals: [A=1, B=two]
---
${DEPLOY}`);
  const cfg = result.documents.find((d) => (d as { kind?: string }).kind === "ConfigMap") as
    | { metadata: { name: string }; data: Record<string, string> }
    | undefined;
  check("a literals generator IS built", cfg !== undefined);
  same("with its data", cfg?.data.A, "1");
  check("and a marked suffix rather than a faked hash", cfg?.metadata.name.includes("<hash>") === true, cfg?.metadata.name);
  check("which is reported", result.findings.some((f) => f.id === "KZM002"));
}
{
  const result = build(`configMapGenerator:
  - name: cfg
    literals: [A=1]
    options:
      disableNameSuffixHash: true
---
${DEPLOY}`);
  const cfg = result.documents.find((d) => (d as { kind?: string }).kind === "ConfigMap") as { metadata: { name: string } };
  same("disableNameSuffixHash removes the suffix", cfg.metadata.name, "cfg");
}

// ---------------------------------------------------------------------------
// 3. commonLabels reaches the selector, which is immutable
// ---------------------------------------------------------------------------

{
  const result = build(`commonLabels:
  env: prod
---
${DEPLOY}`);
  const doc = result.documents[0] as {
    metadata: { labels: Record<string, string> };
    spec: { selector: { matchLabels: Record<string, string> }; template: { metadata: { labels: Record<string, string> } } };
  };
  same("the label reaches the object", doc.metadata.labels.env, "prod");
  same("and the pod template", doc.spec.template.metadata.labels.env, "prod");
  same("and the SELECTOR, which is the immutability trap", doc.spec.selector.matchLabels.env, "prod");
  check("and that is reported", result.findings.some((f) => f.id === "KZM005"));
}
{
  const result = build(`namespace: prod
---
${DEPLOY}
---
apiVersion: v1
kind: Namespace
metadata:
  name: other`);
  const deployment = result.documents[0] as { metadata: { namespace?: string } };
  const namespace = result.documents[1] as { metadata: { namespace?: string } };
  same("a namespaced kind gets the namespace", deployment.metadata.namespace, "prod");
  same("a cluster-scoped kind does NOT", namespace.metadata.namespace, undefined);
}
{
  const result = build(`patches:
  - target: { kind: Deployment, name: nope }
    patch:
      metadata: { name: x }
---
${DEPLOY}`);
  check("a patch matching nothing is reported", result.findings.some((f) => f.id === "KZM004"));
}

// image rewriting, which has a tag-vs-digest subtlety
same("newTag replaces the tag", rewriteImage("myapp:1.0.0", [{ name: "myapp", newTag: "2.0.0" }]), "myapp:2.0.0");
same("newName replaces the name", rewriteImage("myapp:1.0.0", [{ name: "myapp", newName: "other" }]), "other:1.0.0");
same("a digest wins over a tag", rewriteImage("myapp:1.0.0", [{ name: "myapp", digest: "sha256:abc" }]), "myapp@sha256:abc");
same("an untagged image gains a tag", rewriteImage("myapp", [{ name: "myapp", newTag: "2.0.0" }]), "myapp:2.0.0");
same("a registry port is not read as a tag", rewriteImage("reg:5000/myapp:1.0", [{ name: "reg:5000/myapp", newTag: "2.0" }]), "reg:5000/myapp:2.0");
// The case that actually distinguishes the rule: a registry port and NO tag.
// With a tag present, "last colon" and "colon after the last slash" agree, so
// the tagged case above cannot see a mutation that drops the slash comparison.
same(
  "an UNTAGGED image with a registry port keeps its whole name",
  rewriteImage("reg:5000/myapp", [{ name: "reg:5000/myapp", newTag: "2.0" }]),
  "reg:5000/myapp:2.0",
);
same(
  "and is left alone when no rule matches",
  rewriteImage("reg:5000/myapp", [{ name: "other", newTag: "2.0" }]),
  "reg:5000/myapp",
);
same("a non-matching rule leaves it alone", rewriteImage("other:1.0.0", [{ name: "myapp", newTag: "2.0.0" }]), "other:1.0.0");

// ---------------------------------------------------------------------------
// 4. Helm: version is SemVer, appVersion is not
// ---------------------------------------------------------------------------

check("SemVer accepts three numeric parts", SEMVER.test("1.0.0"));
check("and a pre-release", SEMVER.test("1.0.0-alpha.1"));
check("and rejects two parts", !SEMVER.test("1.0"));
check("and rejects a leading v", !SEMVER.test("v1.0.0"));

const chartIds = (chart: unknown, values: unknown = {}, schema?: unknown) =>
  validateChart(chart, values, schema).map((f) => f.id);

{
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0" });
  check("a non-SemVer version is reported", ids.includes("HC005"), ids.join(","));
}
{
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0", appVersion: "1.10" });
  check("a QUOTED appVersion is fine", !ids.includes("HC006"), ids.join(","));
}
{
  // The trap: unquoted in YAML it arrives as a number.
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0", appVersion: 1.1 });
  check("a NUMERIC appVersion is reported", ids.includes("HC006"), ids.join(","));
}
{
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0", kubeVersion: "1.29" });
  check("a bare kubeVersion is reported as a constraint mistake", ids.includes("HC008"), ids.join(","));
}
{
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0", kubeVersion: ">=1.29.0-0" });
  check("a proper constraint is not reported", !ids.includes("HC008") && !ids.includes("HC009"), ids.join(","));
}
{
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0", kubeVersion: ">=1.29.0" });
  check("a constraint without -0 is reported as excluding pre-releases", ids.includes("HC009"), ids.join(","));
}
{
  // A default that violates the chart's own schema fails every install.
  const schema = { type: "object", required: ["replicaCount"], properties: { replicaCount: { type: "integer", minimum: 1 } } };
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0" }, { replicaCount: "three" }, schema);
  check("a values default of the wrong type is reported", ids.includes("HC011"), ids.join(","));

  const below = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0" }, { replicaCount: 0 }, schema);
  check("and one below the minimum", below.includes("HC013"), below.join(","));

  const missing = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0" }, {}, schema);
  check("and a required key absent from values", missing.includes("HC010"), missing.join(","));

  const good = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0" }, { replicaCount: 2 }, schema);
  check("a conforming default is not reported", !good.some((id) => ["HC010", "HC011", "HC013"].includes(id)), good.join(","));
}
{
  const ids = chartIds({ apiVersion: "v2", name: "c", version: "1.0.0" });
  check("the does-not-render limit is always stated", ids.includes("HC900"), ids.join(","));
}

// ---------------------------------------------------------------------------
// 5. Node affinity: required excludes, preferred only scores
// ---------------------------------------------------------------------------

const NODES = `n1: zone=a,type=big
n2: zone=b,type=small
n3: zone=c`;

same("nodes parse", parseNodes(NODES).length, 3);
same("with their labels", parseNodes(NODES)[0]!.labels.zone, "a");

const affinity = (pod: string) => testNodeAffinity({ nodes: NODES, pod });

{
  const result = affinity(`spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: zone
                operator: In
                values: [a, b]`);
  check("a required In rule excludes the rest", result.verdict.title.includes("2 of 3"), result.verdict.title);
}
{
  // The critical distinction: a preferred rule matching NOTHING must exclude
  // nothing at all.
  const result = affinity(`spec:
  affinity:
    nodeAffinity:
      preferredDuringSchedulingIgnoredDuringExecution:
        - weight: 100
          preference:
            matchExpressions:
              - key: zone
                operator: In
                values: [nowhere]`);
  check("a preferred rule matching nothing excludes NOTHING", result.verdict.title.includes("3 of 3"), result.verdict.title);
  check("and it is reported as a scoring hint", result.findings.some((f) => f.id === "NA002"));
}
{
  const result = affinity(`spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: zone
                operator: In
                values: [nowhere]`);
  check("a required rule matching nothing leaves nothing eligible", !result.verdict.ok, result.verdict.title);
  check("and says the pod stays Pending", result.findings.some((f) => f.id === "NA001"));
}
{
  // NotIn matches a node that has no such label at all, which reads backwards.
  const result = affinity(`spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: type
                operator: NotIn
                values: [big]`);
  check(
    "NotIn matches a node with no such label, so n2 and n3 qualify",
    result.verdict.title.includes("2 of 3"),
    result.verdict.title,
  );
}
{
  // Terms are ORed: two terms that each match one node give two nodes.
  const result = affinity(`spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: zone
                operator: In
                values: [a]
          - matchExpressions:
              - key: zone
                operator: In
                values: [b]`);
  check("nodeSelectorTerms are ORed", result.verdict.title.includes("2 of 3"), result.verdict.title);
}
{
  // Expressions inside ONE term are ANDed: only n1 has both.
  const result = affinity(`spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: zone
                operator: In
                values: [a]
              - key: type
                operator: In
                values: [big]`);
  check("expressions inside one term are ANDed", result.verdict.title.includes("1 of 3"), result.verdict.title);
}
{
  // The case that distinguishes AND from OR needs a node matching exactly ONE
  // of two expressions. In the three nodes above, every node either matches
  // both or neither, so an OR mutation gives the same answer and survives.
  const partial = testNodeAffinity({
    nodes: "m1: zone=a,type=big\nm2: zone=a,type=small",
    pod: `spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - key: zone
                operator: In
                values: [a]
              - key: type
                operator: In
                values: [big]`,
  });
  check(
    "a node matching only one expression of a term is EXCLUDED",
    partial.verdict.title.includes("1 of 2"),
    partial.verdict.title,
  );
}
{
  const result = affinity(`spec:
  nodeSelector:
    zone: a`);
  check("a nodeSelector narrows to equality", result.verdict.title.includes("1 of 3"), result.verdict.title);
}
{
  const result = affinity("spec: {}");
  check("no constraints leaves everything eligible", result.verdict.title.includes("3 of 3"), result.verdict.title);
  check("and says so", result.findings.some((f) => f.id === "NA003"));
}

// ---------------------------------------------------------------------------
// 6. Cluster CIDRs
// ---------------------------------------------------------------------------

const cidr = (podCidr: string, serviceCidr: string, mask: number, nodes: number) =>
  planClusterCidrs({ podCidr, serviceCidr, nodeCidrMaskSize: mask, nodes });

{
  const result = cidr("10.244.0.0/16", "10.96.0.0/12", 24, 100);
  check("a /16 with a /24 per node allows 256", result.verdict.title.includes("256"), result.verdict.title);
  check("and 100 nodes fits", result.verdict.ok, result.verdict.title);
}
{
  const result = cidr("10.244.0.0/16", "10.96.0.0/12", 24, 300);
  check("300 nodes does not fit and is reported", result.findings.some((f) => f.id === "CP002"), result.verdict.title);
}
{
  const result = cidr("10.244.0.0/16", "10.96.0.0/12", 26, 100);
  check("a /26 per node gives 62 addresses, below maxPods", result.findings.some((f) => f.id === "CP003"));
}
{
  // Overlap, which produces the strangest symptoms available.
  const result = cidr("10.96.0.0/16", "10.96.0.0/12", 24, 10);
  check("an overlap is reported", result.findings.some((f) => f.id === "CP004"));
}
{
  const result = cidr("10.244.0.0/16", "10.96.0.0/12", 24, 10);
  check("disjoint ranges are not reported as overlapping", !result.findings.some((f) => f.id === "CP004"));
}
{
  const result = cidr("10.244.0.0/24", "10.96.0.0/12", 16, 10);
  check("a per-node mask shorter than the pod CIDR is refused", !result.verdict.ok);
  check("and named", result.findings.some((f) => f.id === "CP001"));
}

// ---------------------------------------------------------------------------
// 7. Secret encoder, cost estimator, API versions
// ---------------------------------------------------------------------------

{
  const result = encodeK8sSecret({ name: "s", namespace: "", type: "Opaque", data: "user: admin", stringData: false });
  check("the value is base64 encoded", (result.formatted ?? "").includes("YWRtaW4="), result.formatted);
  check("and the base64-is-not-encryption warning is CRITICAL", result.findings.some((f) => f.id === "SE900" && f.severity === "critical"));
  check("and the at-rest warning is present", result.findings.some((f) => f.id === "SE901"));
}
{
  const result = encodeK8sSecret({ name: "s", namespace: "", type: "Opaque", data: "user: admin", stringData: true });
  check("stringData keeps the value readable", (result.formatted ?? "").includes("stringData:"), result.formatted);
  check("and does not encode it", !(result.formatted ?? "").includes("YWRtaW4="));
}
{
  const result = encodeK8sSecret({ name: "s", namespace: "", type: "Opaque", data: "bad key!: v", stringData: false });
  check("an illegal key is reported", result.findings.some((f) => f.id === "SE001"));
}

{
  const result = estimateClusterCost({
    nodes: "general, 10, 4, 16, 0.10",
    controlPlaneHourly: 0.1,
    requestedCpu: 4,
    requestedMemoryGib: 16,
    storageGib: 100,
    storageMonthlyPerGib: 0.1,
    egressGibPerMonth: 100,
    egressPerGib: 0.09,
  });
  check("a cost is produced", result.verdict.ok, result.verdict.title);
  check("low utilisation is reported", result.findings.some((f) => f.id === "CC001"), result.verdict.title);
  check("and the no-price-table note is always present", result.findings.some((f) => f.id === "CC004"));
}
{
  const result = estimateClusterCost({
    nodes: "", controlPlaneHourly: 0, requestedCpu: 0, requestedMemoryGib: 0,
    storageGib: 0, storageMonthlyPerGib: 0, egressGibPerMonth: 0, egressPerGib: 0,
  });
  check("no node groups is refused with the reason", !result.verdict.ok);
  check("which names the missing price table decision", result.verdict.detail.includes("no bundled price table") || result.verdict.detail.includes("bundled price table"), result.verdict.detail);
}

same("compareVersions orders", compareVersions("1.29", "1.25") > 0, true);
same("and handles equality", compareVersions("1.25", "1.25"), 0);
same("and patch parts", compareVersions("1.25.1", "1.25") > 0, true);

{
  const result = checkApiVersions({
    manifest: "apiVersion: policy/v1beta1\nkind: PodDisruptionBudget\nmetadata:\n  name: p",
    targetVersion: "1.29",
  });
  check("a removed apiVersion is critical on a later cluster", result.findings.some((f) => f.id === "AV001"));
  check("and names the replacement", result.findings.some((f) => f.fix.includes("policy/v1")));
}
{
  const result = checkApiVersions({
    manifest: "apiVersion: policy/v1beta1\nkind: PodDisruptionBudget\nmetadata:\n  name: p",
    targetVersion: "1.21",
  });
  check("the same object is only deprecated on an earlier cluster", result.findings.some((f) => f.id === "AV002"));
}
{
  const result = checkApiVersions({
    manifest: "apiVersion: policy/v1beta1\nkind: PodSecurityPolicy\nmetadata:\n  name: p",
    targetVersion: "1.29",
  });
  const psp = result.findings.find((f) => f.id === "AV001");
  check("PodSecurityPolicy is reported as having no replacement", (psp?.fix ?? "").includes("no direct replacement"), psp?.fix);
}
{
  const result = checkApiVersions({
    manifest: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: d",
    targetVersion: "1.29",
  });
  check("a current apiVersion passes", result.verdict.ok, result.verdict.title);
}

// ---------------------------------------------------------------------------
// 8. Values diff
// ---------------------------------------------------------------------------

{
  const result = analyzeValuesDiff({
    left: "a: 1\nb:\n  c: 2",
    right: "a: 1\nb:\n  c: 3",
    leftLabel: "base",
    rightLabel: "prod",
  });
  check("a changed leaf is found", result.verdict.title.includes("1 changed"), result.verdict.title);
}
{
  const result = analyzeValuesDiff({ left: "a: 1", right: "a: 1\nb: 2", leftLabel: "base", rightLabel: "prod" });
  check("a key only on one side is reported", result.findings.some((f) => f.id === "HVD002"));
}
{
  const result = analyzeValuesDiff({ left: "a: [1,2,3]", right: "a: x", leftLabel: "base", rightLabel: "prod" });
  check("a type change is reported separately", result.findings.some((f) => f.id === "HVD003"));
}
{
  const result = analyzeValuesDiff({ left: "a: 1", right: "a: 1", leftLabel: "base", rightLabel: "prod" });
  check("identical files are reported identical", result.verdict.ok, result.verdict.title);
}

// ---------------------------------------------------------------------------
// 9. Nothing throws
// ---------------------------------------------------------------------------

const HOSTILE = ["", "   ", "{", "[]", "null", "a: [", "---\n---\n---", "not: yaml: at: all", ": :", "\t\ttab"];
let survived = 0;

for (const source of HOSTILE) {
  for (const run of [
    () => analyzeKustomizeBuild(source),
    () => analyzeGoTemplate({ template: source, values: source }),
    () => analyzeHelmChart({ chart: source, values: source, schema: source }),
    () => analyzeValuesDiff({ left: source, right: source, leftLabel: "a", rightLabel: "b" }),
    () => testNodeAffinity({ nodes: source, pod: source }),
    () => checkApiVersions({ manifest: source, targetVersion: source }),
    () => encodeK8sSecret({ name: source, namespace: source, type: source, data: source, stringData: false }),
    () => planClusterCidrs({ podCidr: source, serviceCidr: source, nodeCidrMaskSize: 24, nodes: 1 }),
    () => estimateClusterCost({
      nodes: source, controlPlaneHourly: 0, requestedCpu: 0, requestedMemoryGib: 0,
      storageGib: 0, storageMonthlyPerGib: 0, egressGibPerMonth: 0, egressPerGib: 0,
    }),
  ]) {
    try {
      const result = run();
      if (typeof result.verdict.ok === "boolean") survived += 1;
    } catch (error) {
      failures.push(`hostile input threw: ${JSON.stringify(source.slice(0, 20))}\n       ${String(error)}`);
    }
  }
}
same("every analyzer returns a verdict for every hostile input", survived, HOSTILE.length * 9);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} k8s overlay checks passed`
    : `${pass}/${pass + failures.length} k8s overlay checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
