// Harness for the Kubernetes patch tester.
//
// The assertion that matters is the contrast: the SAME patch applied as
// `strategic` and as `merge` has to produce two different container lists, and
// both are checked explicitly, because that difference is the entire reason the
// page exists. Asserting only that strategic works would pass for an
// implementation that had quietly become one algorithm wearing three names.
//
// Everything else here is a case that would otherwise reach a visitor as
// "something went wrong while checking that input": a patch that is a scalar, a
// null list entry, a pointer that is not a string, a YAML alias cycle.
//
// Run:
//   npx esbuild src/lib/tools/__check-patch.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/patch.mjs" \
//     && node "$TEMP/patch.mjs"

import { load } from "js-yaml";
import { applyPatch } from "./k8s-patch";
import type { PatchType } from "./k8s-patch";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail ? `${label}\n       ${detail}` : label);
};

/** The patched object, parsed back, so assertions read fields rather than text. */
const applied = (original: string, patch: string, type: PatchType): any => {
  const outcome = applyPatch(original, patch, type);
  if (!outcome.result) return { __rejected: outcome.verdict.title, __outcome: outcome };
  return load(outcome.result);
};

const ids = (original: string, patch: string, type: PatchType): string[] =>
  applyPatch(original, patch, type).findings.map((f) => f.id);

// --- the realistic input -----------------------------------------------------

const DEPLOYMENT = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: prod
spec:
  replicas: 2
  template:
    metadata:
      labels:
        app: api
    spec:
      tolerations:
        - key: dedicated
          operator: Equal
          value: api
          effect: NoSchedule
      containers:
        - name: app
          image: nginx:1.25
          ports:
            - containerPort: 8080
          env:
            - name: LOG_LEVEL
              value: info
            - name: REGION
              value: eu-west-1
        - name: metrics
          image: prom/statsd-exporter:v0.26.0
          ports:
            - containerPort: 9102
`;

/** The patch everybody writes: change one container's image. */
const IMAGE_PATCH = `spec:
  template:
    spec:
      containers:
        - name: app
          image: nginx:1.27
`;

// --- 1. the contrast, which is the point of the tool -------------------------

console.log("\n1. the same patch under --type=strategic and --type=merge");

const strategic = applied(DEPLOYMENT, IMAGE_PATCH, "strategic");
const strategicContainers = strategic?.spec?.template?.spec?.containers;

check(
  "strategic  keeps both containers",
  Array.isArray(strategicContainers) && strategicContainers.length === 2,
  `got ${JSON.stringify(strategicContainers)}`,
);
check(
  "strategic  updates app's image in place",
  strategicContainers?.[0]?.name === "app" &&
    strategicContainers?.[0]?.image === "nginx:1.27",
  `got ${JSON.stringify(strategicContainers?.[0])}`,
);
check(
  "strategic  leaves the metrics sidecar untouched",
  strategicContainers?.[1]?.name === "metrics" &&
    strategicContainers?.[1]?.image === "prom/statsd-exporter:v0.26.0",
  `got ${JSON.stringify(strategicContainers?.[1])}`,
);
check(
  "strategic  merging by name does not drop app's env or ports",
  strategicContainers?.[0]?.env?.length === 2 &&
    strategicContainers?.[0]?.ports?.[0]?.containerPort === 8080,
  `got ${JSON.stringify(strategicContainers?.[0])}`,
);
check(
  "strategic  reports the merge, naming what survived",
  ids(DEPLOYMENT, IMAGE_PATCH, "strategic").includes("K8SPATCH_STRATEGIC_MERGED"),
  `findings were ${ids(DEPLOYMENT, IMAGE_PATCH, "strategic").join(", ")}`,
);

const merge = applied(DEPLOYMENT, IMAGE_PATCH, "merge");
const mergeContainers = merge?.spec?.template?.spec?.containers;

check(
  "merge      replaces the whole list, leaving one container",
  Array.isArray(mergeContainers) && mergeContainers.length === 1,
  `got ${JSON.stringify(mergeContainers)}`,
);
check(
  "merge      the surviving container is the patch's, with env and ports gone",
  mergeContainers?.[0]?.name === "app" &&
    mergeContainers?.[0]?.image === "nginx:1.27" &&
    mergeContainers?.[0]?.env === undefined &&
    mergeContainers?.[0]?.ports === undefined,
  `got ${JSON.stringify(mergeContainers?.[0])}`,
);
check(
  "merge      the destructive replacement is reported as critical",
  applyPatch(DEPLOYMENT, IMAGE_PATCH, "merge").findings.some(
    (f) => f.id === "K8SPATCH_MERGE_REPLACES_LIST" && f.severity === "critical",
  ),
  `findings were ${JSON.stringify(applyPatch(DEPLOYMENT, IMAGE_PATCH, "merge").findings.map((f) => [f.id, f.severity]))}`,
);
check(
  "merge      the finding names the element that is lost",
  applyPatch(DEPLOYMENT, IMAGE_PATCH, "merge").findings.some(
    (f) => f.id === "K8SPATCH_MERGE_REPLACES_LIST" && /metrics/.test(f.detail),
  ),
  "the lost container was not named",
);
check(
  "merge      the finding states both element counts",
  applyPatch(DEPLOYMENT, IMAGE_PATCH, "merge").findings.some(
    (f) =>
      f.id === "K8SPATCH_MERGE_REPLACES_LIST" &&
      /2 elements to 1/.test(f.detail),
  ),
  `detail was ${JSON.stringify(applyPatch(DEPLOYMENT, IMAGE_PATCH, "merge").findings.find((f) => f.id === "K8SPATCH_MERGE_REPLACES_LIST")?.detail)}`,
);
check(
  "merge      and strategic really do differ on this input",
  JSON.stringify(strategicContainers) !== JSON.stringify(mergeContainers),
  "the two patch types produced the same container list",
);
check(
  "strategic  says nothing about a destructive replacement",
  !ids(DEPLOYMENT, IMAGE_PATCH, "strategic").includes("K8SPATCH_MERGE_REPLACES_LIST"),
  "the merge-replaces finding fired for a strategic patch",
);

// --- 2. merge keys other than name -------------------------------------------

console.log("\n2. merge keys that are not `name`");

const portPatch = `spec:
  template:
    spec:
      containers:
        - name: app
          ports:
            - containerPort: 8080
              name: http
`;
const portResult = applied(DEPLOYMENT, portPatch, "strategic");
check(
  "ports merge on containerPort, not on name or index",
  portResult?.spec?.template?.spec?.containers?.[0]?.ports?.length === 1 &&
    portResult?.spec?.template?.spec?.containers?.[0]?.ports?.[0]?.name === "http",
  `got ${JSON.stringify(portResult?.spec?.template?.spec?.containers?.[0]?.ports)}`,
);

const envPatch = `spec:
  template:
    spec:
      containers:
        - name: app
          env:
            - name: LOG_LEVEL
              value: debug
`;
const envResult = applied(DEPLOYMENT, envPatch, "strategic");
check(
  "env merges by name, keeping REGION",
  envResult?.spec?.template?.spec?.containers?.[0]?.env?.length === 2 &&
    envResult?.spec?.template?.spec?.containers?.[0]?.env?.[0]?.value === "debug",
  `got ${JSON.stringify(envResult?.spec?.template?.spec?.containers?.[0]?.env)}`,
);

const SERVICE = `apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector:
    app: api
  ports:
    - name: http
      port: 80
      targetPort: 8080
    - name: grpc
      port: 9090
      targetPort: 9090
`;
const svcResult = applied(
  SERVICE,
  `spec:
  ports:
    - port: 80
      targetPort: 8081
`,
  "strategic",
);
check(
  "a Service port list merges on `port`, not on `containerPort`",
  svcResult?.spec?.ports?.length === 2 &&
    svcResult?.spec?.ports?.[0]?.targetPort === 8081 &&
    svcResult?.spec?.ports?.[0]?.name === "http",
  `got ${JSON.stringify(svcResult?.spec?.ports)}`,
);

// --- 3. atomic lists, and finalizers ----------------------------------------

console.log("\n3. lists strategic merge does not merge");

const tolerationPatch = `spec:
  template:
    spec:
      tolerations:
        - key: spot
          operator: Exists
`;
const tolResult = applied(DEPLOYMENT, tolerationPatch, "strategic");
check(
  "tolerations are atomic, so the existing one is discarded",
  tolResult?.spec?.template?.spec?.tolerations?.length === 1 &&
    tolResult?.spec?.template?.spec?.tolerations?.[0]?.key === "spot",
  `got ${JSON.stringify(tolResult?.spec?.template?.spec?.tolerations)}`,
);
check(
  "and that replacement is reported rather than left as a surprise",
  ids(DEPLOYMENT, tolerationPatch, "strategic").includes("K8SPATCH_ATOMIC_LIST"),
  `findings were ${ids(DEPLOYMENT, tolerationPatch, "strategic").join(", ")}`,
);

const NAMESPACE = `apiVersion: v1
kind: Namespace
metadata:
  name: stuck
  finalizers:
    - kubernetes
`;
const finalStrategic = applied(NAMESPACE, `metadata:\n  finalizers: []\n`, "strategic");
check(
  "strategic cannot clear finalizers: the list is a union",
  finalStrategic?.metadata?.finalizers?.length === 1,
  `got ${JSON.stringify(finalStrategic?.metadata?.finalizers)}`,
);
check(
  "and the reason is reported, not silently swallowed",
  ids(NAMESPACE, `metadata:\n  finalizers: []\n`, "strategic").includes(
    "K8SPATCH_PRIMITIVE_UNION",
  ),
  `findings were ${ids(NAMESPACE, `metadata:\n  finalizers: []\n`, "strategic").join(", ")}`,
);
const finalMerge = applied(NAMESPACE, `metadata:\n  finalizers: []\n`, "merge");
check(
  "--type=merge does clear them, which is why people are told to use it",
  Array.isArray(finalMerge?.metadata?.finalizers) &&
    finalMerge.metadata.finalizers.length === 0,
  `got ${JSON.stringify(finalMerge?.metadata?.finalizers)}`,
);

// --- 4. strategic directives -------------------------------------------------

console.log("\n4. $patch and $setElementOrder");

const deleteResult = applied(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      containers:
        - name: metrics
          $patch: delete
`,
  "strategic",
);
check(
  "$patch: delete removes the named element",
  deleteResult?.spec?.template?.spec?.containers?.length === 1 &&
    deleteResult?.spec?.template?.spec?.containers?.[0]?.name === "app",
  `got ${JSON.stringify(deleteResult?.spec?.template?.spec?.containers)}`,
);
check(
  "$patch: delete leaves no $patch key behind in the result",
  !JSON.stringify(deleteResult).includes("$patch"),
  "a $patch directive was written into the object",
);

const replaceResult = applied(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      containers:
        - name: app
          image: nginx:1.27
          $patch: replace
`,
  "strategic",
);
check(
  "$patch: replace on an element drops the fields it does not restate",
  replaceResult?.spec?.template?.spec?.containers?.[0]?.env === undefined &&
    replaceResult?.spec?.template?.spec?.containers?.[0]?.image === "nginx:1.27" &&
    replaceResult?.spec?.template?.spec?.containers?.length === 2,
  `got ${JSON.stringify(replaceResult?.spec?.template?.spec?.containers)}`,
);

const orderResult = applied(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      $setElementOrder/containers:
        - name: metrics
        - name: app
      containers:
        - name: app
          image: nginx:1.27
`,
  "strategic",
);
check(
  "$setElementOrder reorders the merged list",
  orderResult?.spec?.template?.spec?.containers?.[0]?.name === "metrics" &&
    orderResult?.spec?.template?.spec?.containers?.[1]?.name === "app" &&
    orderResult?.spec?.template?.spec?.containers?.[1]?.image === "nginx:1.27",
  `got ${JSON.stringify(orderResult?.spec?.template?.spec?.containers?.map((c: any) => c.name))}`,
);
check(
  "$setElementOrder is not written into the result",
  !JSON.stringify(orderResult).includes("setElementOrder"),
  "the directive survived into the object",
);

const unmodelled = ids(
  DEPLOYMENT,
  `metadata:
  $retainKeys:
    - name
  labels:
    tier: web
`,
  "strategic",
);
check(
  "a directive that is not modelled is reported, not applied silently",
  unmodelled.includes("K8SPATCH_DIRECTIVE_UNMODELLED"),
  `findings were ${unmodelled.join(", ")}`,
);

const newContainer = applied(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      containers:
        - name: sidecar
          image: envoy:v1.31
`,
  "strategic",
);
check(
  "an unmatched element is appended, not prepended",
  newContainer?.spec?.template?.spec?.containers?.length === 3 &&
    newContainer?.spec?.template?.spec?.containers?.[2]?.name === "sidecar",
  `got ${JSON.stringify(newContainer?.spec?.template?.spec?.containers?.map((c: any) => c.name))}`,
);

// --- 5. JSON Patch, RFC 6902 -------------------------------------------------

console.log("\n5. JSON Patch");

const jsonReplace = applied(
  DEPLOYMENT,
  `- op: replace
  path: /spec/template/spec/containers/0/image
  value: nginx:1.27
`,
  "json",
);
check(
  "replace on /spec/template/spec/containers/0/image lands",
  jsonReplace?.spec?.template?.spec?.containers?.[0]?.image === "nginx:1.27",
  `got ${JSON.stringify(jsonReplace?.spec?.template?.spec?.containers?.[0]?.image)}`,
);
check(
  "and it touches nothing else: both containers and all env survive",
  jsonReplace?.spec?.template?.spec?.containers?.length === 2 &&
    jsonReplace?.spec?.template?.spec?.containers?.[0]?.env?.length === 2,
  `got ${JSON.stringify(jsonReplace?.spec?.template?.spec?.containers)}`,
);
check(
  "the change list names exactly the one path",
  applyPatch(
    DEPLOYMENT,
    `- op: replace\n  path: /spec/template/spec/containers/0/image\n  value: nginx:1.27\n`,
    "json",
  ).changeCount === 1,
  `changeCount was ${applyPatch(DEPLOYMENT, `- op: replace\n  path: /spec/template/spec/containers/0/image\n  value: nginx:1.27\n`, "json").changeCount}`,
);

const missingRemove = applyPatch(
  DEPLOYMENT,
  `- op: remove
  path: /spec/template/spec/nodeSelector
`,
  "json",
);
check(
  "remove on a missing path rejects the whole patch",
  missingRemove.verdict.ok === false && missingRemove.result === undefined,
  `verdict was ${JSON.stringify(missingRemove.verdict)}`,
);
check(
  "and says so as a finding, not only in the verdict",
  missingRemove.findings.some((f) => f.id === "K8SPATCH_JSON_MISSING_PATH"),
  `findings were ${missingRemove.findings.map((f) => f.id).join(", ")}`,
);

const missingReplace = applyPatch(
  DEPLOYMENT,
  `- op: replace
  path: /spec/paused
  value: true
`,
  "json",
);
check(
  "replace on a missing path rejects too",
  missingReplace.verdict.ok === false,
  `verdict was ${JSON.stringify(missingReplace.verdict)}`,
);

const addMissing = applyPatch(
  DEPLOYMENT,
  `- op: add
  path: /spec/paused
  value: true
`,
  "json",
);
check(
  "add on the same missing path is fine, which is the distinction",
  addMissing.verdict.ok === true &&
    (load(addMissing.result ?? "") as any)?.spec?.paused === true,
  `verdict was ${JSON.stringify(addMissing.verdict)}`,
);
check(
  "add on a missing path raises no missing-path finding",
  !addMissing.findings.some((f) => f.id === "K8SPATCH_JSON_MISSING_PATH"),
  `findings were ${addMissing.findings.map((f) => f.id).join(", ")}`,
);

const addMissingParent = applyPatch(
  DEPLOYMENT,
  `- op: add
  path: /spec/template/spec/securityContext/runAsUser
  value: 1000
`,
  "json",
);
check(
  "add cannot create the containers above the last segment",
  addMissingParent.verdict.ok === false &&
    addMissingParent.findings.some((f) => f.id === "K8SPATCH_JSON_MISSING_PARENT"),
  `verdict ${addMissingParent.verdict.title}, findings ${addMissingParent.findings.map((f) => f.id).join(", ")}`,
);

const failingTest = applyPatch(
  DEPLOYMENT,
  `- op: test
  path: /spec/replicas
  value: 5
- op: replace
  path: /spec/replicas
  value: 6
`,
  "json",
);
check(
  "a failing test aborts the patch, so the later replace never lands",
  failingTest.verdict.ok === false && failingTest.result === undefined,
  `verdict was ${JSON.stringify(failingTest.verdict)}`,
);
check(
  "and the test failure is reported as critical",
  failingTest.findings.some(
    (f) => f.id === "K8SPATCH_TEST" && f.severity === "critical",
  ),
  `findings were ${JSON.stringify(failingTest.findings.map((f) => [f.id, f.severity]))}`,
);

const passingTest = applyPatch(
  DEPLOYMENT,
  `- op: test
  path: /spec/replicas
  value: 2
- op: replace
  path: /spec/replicas
  value: 6
`,
  "json",
);
check(
  "a passing test lets the rest of the patch through",
  passingTest.verdict.ok === true &&
    (load(passingTest.result ?? "") as any)?.spec?.replicas === 6,
  `verdict was ${JSON.stringify(passingTest.verdict)}`,
);
check(
  "a passing test is reported as info, not silently",
  passingTest.findings.some((f) => f.id === "K8SPATCH_TEST" && f.severity === "info"),
  `findings were ${JSON.stringify(passingTest.findings.map((f) => [f.id, f.severity]))}`,
);

const outOfRange = applyPatch(
  DEPLOYMENT,
  `- op: replace
  path: /spec/template/spec/containers/7/image
  value: nginx:1.27
`,
  "json",
);
check(
  "an out-of-range index is rejected and reported",
  outOfRange.verdict.ok === false &&
    outOfRange.findings.some((f) => f.id === "K8SPATCH_POINTER_RANGE"),
  `findings were ${outOfRange.findings.map((f) => f.id).join(", ")}`,
);

const appended = applied(
  DEPLOYMENT,
  `- op: add
  path: /spec/template/spec/containers/-
  value:
    name: sidecar
    image: envoy:v1.31
`,
  "json",
);
check(
  '"-" appends to a list',
  appended?.spec?.template?.spec?.containers?.length === 3 &&
    appended?.spec?.template?.spec?.containers?.[2]?.name === "sidecar",
  `got ${JSON.stringify(appended?.spec?.template?.spec?.containers?.map((c: any) => c.name))}`,
);

const insertResult = applyPatch(
  DEPLOYMENT,
  `- op: add
  path: /spec/template/spec/containers/0
  value:
    name: sidecar
    image: envoy:v1.31
`,
  "json",
);
check(
  "add at an existing index inserts rather than overwriting",
  (load(insertResult.result ?? "") as any)?.spec?.template?.spec?.containers
    ?.length === 3,
  `got ${JSON.stringify((load(insertResult.result ?? "") as any)?.spec?.template?.spec?.containers?.map((c: any) => c.name))}`,
);
check(
  "and that is called out, because it looks like a replace",
  insertResult.findings.some((f) => f.id === "K8SPATCH_JSON_ADD_INSERTS"),
  `findings were ${insertResult.findings.map((f) => f.id).join(", ")}`,
);

const moved = applied(
  DEPLOYMENT,
  `- op: move
  from: /spec/replicas
  path: /spec/minReadySeconds
`,
  "json",
);
check(
  "move removes the source and creates the destination",
  moved?.spec?.replicas === undefined && moved?.spec?.minReadySeconds === 2,
  `got ${JSON.stringify(moved?.spec)}`,
);

const copied = applied(
  DEPLOYMENT,
  `- op: copy
  from: /metadata/name
  path: /spec/template/metadata/labels/owner
`,
  "json",
);
check(
  "copy leaves the source in place",
  copied?.metadata?.name === "api" &&
    copied?.spec?.template?.metadata?.labels?.owner === "api",
  `got ${JSON.stringify(copied?.spec?.template?.metadata?.labels)}`,
);

// --- 6. JSON Pointer escaping ------------------------------------------------

console.log("\n6. RFC 6901 escaping");

const ANNOTATED = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  annotations:
    kubernetes.io/ingress.class: nginx
    weird~key: kept
spec:
  rules: []
`;

const escaped = applied(
  ANNOTATED,
  `- op: replace
  path: /metadata/annotations/kubernetes.io~1ingress.class
  value: traefik
`,
  "json",
);
check(
  "~1 decodes to a literal slash, so an annotation key is reachable",
  escaped?.metadata?.annotations?.["kubernetes.io/ingress.class"] === "traefik",
  `got ${JSON.stringify(escaped?.metadata?.annotations)}`,
);

const tilde = applied(
  ANNOTATED,
  `- op: replace
  path: /metadata/annotations/weird~0key
  value: changed
`,
  "json",
);
check(
  "~0 decodes to a literal tilde",
  tilde?.metadata?.annotations?.["weird~key"] === "changed",
  `got ${JSON.stringify(tilde?.metadata?.annotations)}`,
);

const doubleEscape = applied(
  `apiVersion: v1
kind: ConfigMap
metadata:
  name: c
data:
  "a~1b": here
`,
  `- op: replace
  path: /data/a~01b
  value: changed
`,
  "json",
);
check(
  '"~01" round-trips to the literal "~1", so the escapes are expanded in the right order',
  doubleEscape?.data?.["a~1b"] === "changed",
  `got ${JSON.stringify(doubleEscape?.data)}`,
);

const unescapedSlash = applyPatch(
  ANNOTATED,
  `- op: replace
  path: /metadata/annotations/kubernetes.io/ingress.class
  value: traefik
`,
  "json",
);
check(
  "an unescaped slash in a key is rejected and named as such",
  unescapedSlash.verdict.ok === false &&
    unescapedSlash.findings.some((f) => f.id === "K8SPATCH_POINTER_UNESCAPED"),
  `findings were ${unescapedSlash.findings.map((f) => f.id).join(", ")}`,
);
check(
  "and the corrected pointer is offered",
  unescapedSlash.findings.some((f) =>
    /kubernetes\.io~1ingress\.class/.test(`${f.fix} ${f.detail}`),
  ),
  "the escaped form was not suggested",
);

const bareTilde = applyPatch(
  ANNOTATED,
  `- op: replace
  path: /metadata/annotations/weird~key
  value: changed
`,
  "json",
);
check(
  "a bare ~ is not a valid pointer and is reported",
  bareTilde.verdict.ok === false &&
    bareTilde.findings.some((f) => f.id === "K8SPATCH_POINTER_UNESCAPED"),
  `findings were ${bareTilde.findings.map((f) => f.id).join(", ")}`,
);

// --- 7. custom resources -----------------------------------------------------

console.log("\n7. the CustomResource honesty case");

const CR = `apiVersion: monitoring.coreos.com/v1
kind: Prometheus
metadata:
  name: main
spec:
  replicas: 2
  containers:
    - name: prometheus
      image: prom/prometheus:v2.53.0
    - name: reloader
      image: quay.io/reloader:v0.74.0
`;
const crStrategic = applyPatch(
  CR,
  `spec:
  containers:
    - name: prometheus
      image: prom/prometheus:v3.0.0
`,
  "strategic",
);
check(
  "strategic against a custom resource is flagged high",
  crStrategic.findings.some(
    (f) => f.id === "K8SPATCH_CUSTOM_RESOURCE" && f.severity === "high",
  ),
  `findings were ${JSON.stringify(crStrategic.findings.map((f) => [f.id, f.severity]))}`,
);
check(
  "a built-in kind gets no such finding",
  !ids(DEPLOYMENT, IMAGE_PATCH, "strategic").includes("K8SPATCH_CUSTOM_RESOURCE"),
  "the custom-resource finding fired for apps/v1",
);
check(
  "spec.containers on a custom resource gets no merge key, and says so",
  crStrategic.findings.some((f) => f.id === "K8SPATCH_CUSTOM_LIST_REPLACED"),
  `findings were ${crStrategic.findings.map((f) => f.id).join(", ")}`,
);
check(
  "the same path on a real Pod does merge by name, so the gate is on the kind",
  (
    load(
      applyPatch(
        `apiVersion: v1
kind: Pod
metadata: { name: p }
spec:
  containers:
    - name: app
      image: nginx:1.25
    - name: side
      image: envoy:v1.31
`,
        `spec:
  containers:
    - name: app
      image: nginx:1.27
`,
        "strategic",
      ).result ?? "",
    ) as any
  )?.spec?.containers?.length === 2,
  "spec.containers on a Pod was replaced instead of merged",
);
check(
  "and it does not invent `name` as the merge key: the list is replaced",
  (load(crStrategic.result ?? "") as any)?.spec?.containers?.length === 1,
  `got ${JSON.stringify((load(crStrategic.result ?? "") as any)?.spec?.containers)}`,
);

const unknownPath = ids(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      containers:
        - name: app
          lifecycle:
            preStop:
              exec:
                command: [sleep, "10"]
`,
  "strategic",
);
check(
  "a modelled atomic path does not report as unknown",
  !unknownPath.includes("K8SPATCH_UNKNOWN_MERGE_KEY"),
  `findings were ${unknownPath.join(", ")}`,
);

// --- 8. no change, and null deletion -----------------------------------------

console.log("\n8. the quiet outcomes");

const noChange = applyPatch(
  DEPLOYMENT,
  `spec:
  replicas: 2
`,
  "strategic",
);
check(
  "a patch that changes nothing says so",
  noChange.verdict.ok === true &&
    noChange.changeCount === 0 &&
    noChange.findings.some((f) => f.id === "K8SPATCH_NO_CHANGE"),
  `verdict ${noChange.verdict.title}, changeCount ${noChange.changeCount}`,
);

const nullDelete = applyPatch(
  DEPLOYMENT,
  `spec:
  replicas: null
`,
  "merge",
);
check(
  "null deletes a key rather than setting it to null",
  (load(nullDelete.result ?? "") as any)?.spec?.replicas === undefined &&
    nullDelete.findings.some((f) => f.id === "K8SPATCH_NULL_DELETES"),
  `got ${JSON.stringify((load(nullDelete.result ?? "") as any)?.spec)}`,
);
const nullDeleteStrategic = applied(DEPLOYMENT, `spec:\n  replicas: null\n`, "strategic");
check(
  "null deletes under strategic merge too",
  nullDeleteStrategic?.spec?.replicas === undefined,
  `got ${JSON.stringify(nullDeleteStrategic?.spec)}`,
);

// --- 9. hostile input returns a verdict, never a throw -----------------------

console.log("\n9. hostile input");

const hostile: Array<[string, string, string, PatchType]> = [
  ["both empty", "", "", "strategic"],
  ["original empty", "", IMAGE_PATCH, "merge"],
  ["patch empty", DEPLOYMENT, "", "json"],
  ["garbage original", "}{ not: [yaml", IMAGE_PATCH, "strategic"],
  ["garbage patch", DEPLOYMENT, "\t- op: nope", "json"],
  ["original is a scalar", "42", IMAGE_PATCH, "strategic"],
  ["original is a list", "- a\n- b\n", IMAGE_PATCH, "merge"],
  ["patch is a scalar, json", DEPLOYMENT, "42", "json"],
  ["patch is a scalar, merge", DEPLOYMENT, "42", "merge"],
  ["patch is a scalar, strategic", DEPLOYMENT, "hello", "strategic"],
  ["patch is a list under merge", DEPLOYMENT, "- a\n- b\n", "merge"],
  ["patch is a mapping under json", DEPLOYMENT, IMAGE_PATCH, "json"],
  ["patch is an empty list under json", DEPLOYMENT, "[]", "json"],
  ["json op list holding a null", DEPLOYMENT, "-\n- op: remove\n  path: /spec\n", "json"],
  ["json op with a non-string path", DEPLOYMENT, "- op: remove\n  path: 5\n", "json"],
  ["json op with no path at all", DEPLOYMENT, "- op: remove\n", "json"],
  ["json op with an unknown op", DEPLOYMENT, "- op: upsert\n  path: /spec\n", "json"],
  ["json op that is a string", DEPLOYMENT, "- just a string\n", "json"],
  ["json add with no value", DEPLOYMENT, "- op: add\n  path: /spec/paused\n", "json"],
  [
    "null container in the original",
    `apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  template:
    spec:
      containers:
        -
        - name: app
          image: nginx:1.25
`,
    IMAGE_PATCH,
    "strategic",
  ],
  [
    "null container in the patch",
    DEPLOYMENT,
    `spec:
  template:
    spec:
      containers:
        -
`,
    "strategic",
  ],
  [
    "patch element with no merge key",
    DEPLOYMENT,
    `spec:
  template:
    spec:
      containers:
        - image: nginx:1.27
`,
    "strategic",
  ],
  [
    "containers is a scalar in the original",
    `apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  template:
    spec:
      containers: nope
`,
    IMAGE_PATCH,
    "strategic",
  ],
  [
    "containers is a mapping in the patch",
    DEPLOYMENT,
    `spec:
  template:
    spec:
      containers:
        app:
          image: nginx:1.27
`,
    "strategic",
  ],
  ["a YAML alias cycle", "a: &x\n  b: *x\n", "a: 1\n", "strategic"],
  ["a cycle in the patch", DEPLOYMENT, "a: &x\n  b: *x\n", "merge"],
  ["multi-document original", `${DEPLOYMENT}---\n${DEPLOYMENT}`, IMAGE_PATCH, "strategic"],
  ["move into own subtree", DEPLOYMENT, "- op: move\n  from: /spec\n  path: /spec/inner\n", "json"],
  ["remove the whole document", DEPLOYMENT, '- op: remove\n  path: ""\n', "json"],
  ["$patch: delete at the root", DEPLOYMENT, "$patch: delete\n", "strategic"],
  ["$patch with a nonsense value", DEPLOYMENT, "$patch: sideways\nspec:\n  replicas: 3\n", "strategic"],
  ["deeply nested patch", DEPLOYMENT, `${"a:\n".repeat(0)}${buildDeep(300)}`, "merge"],
  ["only a document separator", "---\n", "---\n", "strategic"],
  ["original is JSON null", "null\n", IMAGE_PATCH, "merge"],
];

function buildDeep(levels: number): string {
  let out = "";
  for (let i = 0; i < levels; i++) out += `${" ".repeat(i * 2)}k${i}:\n`;
  return `${out}${" ".repeat(levels * 2)}v: 1\n`;
}

for (const [label, orig, p, t] of hostile) {
  try {
    const outcome = applyPatch(orig, p, t);
    const usable =
      !!outcome.verdict &&
      typeof outcome.verdict.ok === "boolean" &&
      typeof outcome.verdict.title === "string" &&
      outcome.verdict.title !== "" &&
      Array.isArray(outcome.findings);
    check(`verdict  ${label}`, usable, `returned ${JSON.stringify(outcome.verdict)}`);
  } catch (err) {
    check(
      `verdict  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
}

// The null entry must not become a container. Coercing it to {} would give the
// merge a nameless element and either invent a container or crash on `.name`.
const nullInOriginal = applied(
  `apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  template:
    spec:
      containers:
        -
        - name: app
          image: nginx:1.25
`,
  IMAGE_PATCH,
  "strategic",
);
check(
  "a null container in the original is left alone, not turned into an object",
  nullInOriginal?.spec?.template?.spec?.containers?.[0] === null &&
    nullInOriginal?.spec?.template?.spec?.containers?.[1]?.image === "nginx:1.27",
  `got ${JSON.stringify(nullInOriginal?.spec?.template?.spec?.containers)}`,
);

const nullInPatch = applyPatch(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      containers:
        -
`,
  "strategic",
);
check(
  "a null element in the patch is reported rather than skipped in silence",
  nullInPatch.findings.some((f) => f.id === "K8SPATCH_LIST_ELEMENT_UNUSABLE"),
  `findings were ${nullInPatch.findings.map((f) => f.id).join(", ")}`,
);
check(
  "and it does not remove either real container",
  (load(nullInPatch.result ?? "") as any)?.spec?.template?.spec?.containers
    ?.length === 2,
  `got ${JSON.stringify((load(nullInPatch.result ?? "") as any)?.spec?.template?.spec?.containers)}`,
);

const noMergeKey = applyPatch(
  DEPLOYMENT,
  `spec:
  template:
    spec:
      containers:
        - image: nginx:1.27
`,
  "strategic",
);
check(
  "a patch element missing its merge key is reported, as the API server would",
  noMergeKey.findings.some((f) => f.id === "K8SPATCH_MISSING_MERGE_KEY"),
  `findings were ${noMergeKey.findings.map((f) => f.id).join(", ")}`,
);

// --- 10. the original is never mutated ---------------------------------------

console.log("\n10. purity");

const src = DEPLOYMENT;
const firstRun = JSON.stringify(applyPatch(src, IMAGE_PATCH, "strategic"));
const secondRun = JSON.stringify(applyPatch(src, IMAGE_PATCH, "strategic"));
check("applying twice gives the same answer", firstRun === secondRun, "the second run differed");

const crossRun = JSON.stringify(applyPatch(src, IMAGE_PATCH, "merge"));
check(
  "and running merge after strategic does not inherit strategic's result",
  crossRun !== firstRun &&
    (load(applyPatch(src, IMAGE_PATCH, "merge").result ?? "") as any)?.spec?.template
      ?.spec?.containers?.length === 1,
  "the two runs shared state",
);

// --- result ------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} patch checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
