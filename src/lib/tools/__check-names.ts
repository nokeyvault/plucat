import { validateResourceNames, validateLabels } from "./k8s-names";

let failures = 0;
const check = (label: string, ok: boolean, extra?: unknown) => {
  if (!ok) {
    failures++;
    console.log(`FAIL ${label}`, extra ?? "");
  } else {
    console.log(`ok   ${label}`);
  }
};

// --- names: the rule differs per kind -------------------------------------

const dotted = validateResourceNames(
  ["configmap/api.internal", "service/api.internal", "namespace/api.internal"].join("\n"),
);
check(
  "dot is fine for a ConfigMap and not for a Service or a Namespace",
  dotted.findings.filter((f) => f.id === "K8S_NAME_DOT_IN_LABEL").length === 2,
  dotted.findings.map((f) => `${f.id} ${f.resource}`),
);

const leadingDigit = validateResourceNames("service/1st-api\ndeployment/1st-api");
check(
  "leading digit rejected only for a Service",
  leadingDigit.findings.filter((f) => f.id === "K8S_NAME_LEADING_DIGIT").length === 1,
  leadingDigit.findings.map((f) => `${f.id} ${f.resource}`),
);
check(
  "no suggestion invented for a leading digit",
  !leadingDigit.findings.some((f) => f.fix.startsWith("Use ")),
  leadingDigit.findings.map((f) => f.fix),
);

const upper = validateResourceNames("deployment/My_API");
const upperFinding = upper.findings[0]!;
check("uppercase and underscore both reported", upper.findings.length === 1, upper.findings.map((f) => f.id));
check(
  "correction offered for uppercase and underscore",
  upperFinding.fix === "Use my-api.",
  upperFinding.fix,
);
console.log("--- evidence ---\n" + upperFinding.evidence + "\n----------------");

// --- derived limits --------------------------------------------------------

const cronjob = validateResourceNames(`cronjob/${"a".repeat(53)}`);
check(
  "CronJob over 52 reported",
  cronjob.findings.some((f) => f.id === "K8S_NAME_CRONJOB_52"),
  cronjob.findings.map((f) => f.id),
);
const cronjobOk = validateResourceNames(`cronjob/${"a".repeat(52)}`);
check("CronJob at exactly 52 is clean", cronjobOk.findings.length === 0, cronjobOk.findings);

const job = validateResourceNames(`job/${"a".repeat(64)}`);
check(
  "Job over 63 is critical",
  job.findings.some((f) => f.id === "K8S_NAME_JOB_63" && f.severity === "critical"),
  job.findings.map((f) => `${f.id}:${f.severity}`),
);

const deployment = validateResourceNames(`deployment/${"a".repeat(47)}`);
check(
  "Deployment headroom at 46",
  deployment.findings.some((f) => f.id === "K8S_NAME_DEPLOYMENT_HEADROOM"),
  deployment.findings.map((f) => f.id),
);
const deploymentOk = validateResourceNames(`deployment/${"a".repeat(46)}`);
check("Deployment at 46 is clean", deploymentOk.findings.length === 0, deploymentOk.findings);

// --- manifests -------------------------------------------------------------

const manifest = `apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: ${"s".repeat(62)}
  namespace: Prod
spec:
  replicas: 3
  template:
    spec:
      containers:
        - name: my_app
          ports:
            - name: 8080
      volumes:
        - name: data
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  ports:
    - name: http-metrics-endpoint
      port: 80
`;
const fromManifest = validateResourceNames(manifest);
const ids = fromManifest.findings.map((f) => f.id);
check("namespace uppercase caught", ids.includes("K8S_NAME_UPPERCASE"), ids);
check("container underscore caught", ids.includes("K8S_NAME_UNDERSCORE"), ids);
check(
  "numeric port name caught as not-a-string and no-letter",
  ids.includes("K8S_NAME_NOT_A_STRING") && ids.includes("K8S_PORT_NAME_NO_LETTER"),
  ids,
);
check("port name over 15 caught", ids.includes("K8S_PORT_NAME_TOO_LONG"), ids);
check(
  "StatefulSet headroom uses the replica count",
  fromManifest.findings.some(
    (f) => f.id === "K8S_NAME_STATEFULSET_HEADROOM" && f.detail.includes("highest ordinal at 2"),
  ),
  fromManifest.findings.filter((f) => f.id === "K8S_NAME_STATEFULSET_HEADROOM").map((f) => f.detail),
);
check(
  "lines attributed",
  fromManifest.findings.every((f) => f.line === undefined || f.line > 0),
  fromManifest.findings.map((f) => `${f.id}:${f.line}`),
);
console.log("--- names table ---\n" + fromManifest.formatted + "\n-------------------");

const clean = validateResourceNames(`apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: prod
spec:
  template:
    spec:
      containers:
        - name: app
          ports:
            - name: http
`);
check("a clean manifest produces no findings", clean.findings.length === 0, clean.findings);
check("a clean manifest passes", clean.verdict.ok === true, clean.verdict);

const generate = validateResourceNames(`apiVersion: v1
kind: Pod
metadata:
  generateName: worker-
`);
check(
  "generateName reported",
  generate.findings.some((f) => f.id === "K8S_NAME_GENERATENAME"),
  generate.findings.map((f) => f.id),
);

// --- generateName carries the derived limits too ----------------------------
//
// The gap this closes: a base was checked for *validity* against
// base.slice(0, 58) + "abcde", but never against the lower limit its kind
// carries. So a CronJob with a 55 character base returned a green verdict while
// the identical string in metadata.name correctly tripped K8S_NAME_CRONJOB_52.
// The limit is real, because a CronJob appends a timestamp to name its Jobs.
//
// The two paths share one derivedLimit() call precisely so they cannot drift
// again, so these assert the pairing rather than only the finding.

const cronGenLong = validateResourceNames(`apiVersion: batch/v1
kind: CronJob
metadata:
  generateName: ${"a".repeat(55)}
`);
check(
  "CronJob generateName past 52 is reported, as the name it becomes",
  cronGenLong.findings.some((f) => f.id === "K8S_NAME_CRONJOB_52"),
  cronGenLong.findings.map((f) => f.id),
);
check(
  "the generateName limit finding does not pass as a clean verdict",
  cronGenLong.verdict.ok === false,
  cronGenLong.verdict,
);
check(
  "the fix names the budget for the base, not for the finished name",
  cronGenLong.findings.some(
    (f) => f.id === "K8S_NAME_CRONJOB_52" && f.fix.includes("47"),
  ),
  cronGenLong.findings.map((f) => f.fix),
);

// 47 base + 5 appended = 52, exactly the CronJob limit and therefore clean.
// The boundary matters: an off-by-one here is the whole bug in the other
// direction, reporting a name that would have been accepted.
const cronGenEdge = validateResourceNames(`apiVersion: batch/v1
kind: CronJob
metadata:
  generateName: ${"a".repeat(47)}
`);
check(
  "a CronJob base of 47 lands exactly on 52 and is clean",
  !cronGenEdge.findings.some((f) => f.id === "K8S_NAME_CRONJOB_52"),
  cronGenEdge.findings.map((f) => `${f.id} ${f.resource}`),
);

// A Job's derived limit is 63 and the generator caps at 58 + 5, so this row can
// never fire through generateName. Asserted so that the arithmetic stays the
// thing deciding it, rather than someone "fixing" the unreachable branch.
const jobGen = validateResourceNames(`apiVersion: batch/v1
kind: Job
metadata:
  generateName: ${"a".repeat(58)}
`);
check(
  "a Job generateName cannot exceed 63 and is not reported",
  !jobGen.findings.some((f) => f.id === "K8S_NAME_JOB_63"),
  jobGen.findings.map((f) => f.id),
);

// The two paths must agree. Same string, same kind, one in each field.
const asName = validateResourceNames(`cronjob/${"a".repeat(55)}`);
check(
  "the same 55 character string trips the same rule in either field",
  asName.findings.some((f) => f.id === "K8S_NAME_CRONJOB_52") &&
    cronGenLong.findings.some((f) => f.id === "K8S_NAME_CRONJOB_52"),
  { name: asName.findings.map((f) => f.id), generate: cronGenLong.findings.map((f) => f.id) },
);

// The synthesised sample is not a name the visitor wrote, so it must not show
// up as a row in the table. This was a decision taken, not an accident.
check(
  "the synthesised sample is kept out of the checked-names table",
  !JSON.stringify(cronGenLong.formatted ?? "").includes("abcde"),
  cronGenLong.formatted,
);

const brokenYaml = validateResourceNames(`kind: Deployment
metadata:
  name: my_api
   bad indent: true
`);
check(
  "unparseable YAML falls back to a line scan",
  brokenYaml.findings.some((f) => f.id === "K8S_NAME_YAML_UNPARSED") &&
    brokenYaml.findings.some((f) => f.id === "K8S_NAME_UNDERSCORE"),
  brokenYaml.findings.map((f) => f.id),
);

const bare = validateResourceNames("api.internal\n1st-api\nplain-name");
check(
  "bare list gets the cross-rule note twice",
  bare.findings.filter((f) => f.id === "K8S_NAME_RULE_DEPENDS_ON_KIND").length === 2,
  bare.findings.map((f) => `${f.id} ${f.resource}`),
);
check(
  "plain name is silent",
  bare.findings.every((f) => !f.resource.includes("plain-name")),
  bare.findings.map((f) => f.resource),
);

// --- labels ----------------------------------------------------------------

const labelBasics = validateLabels(
  [
    "app.kubernetes.io/name=api",
    "app.kubernetes.io/version=1.2.3+build.5",
    "app=registry.example.com/team/api:1.4.0",
    "team/sub/owner=platform",
    "Env=Production",
    "empty=",
  ].join("\n"),
);
const labelIds = labelBasics.findings.map((f) => f.id);
check("plus sign in a version value caught", labelIds.includes("K8S_LABEL_VALUE_PLUS"), labelIds);
check(
  "the plus fix suggests the underscore form",
  labelBasics.findings.some((f) => f.fix.includes("1.2.3_build.5")),
  labelBasics.findings.map((f) => f.fix),
);
check("image reference caught", labelIds.includes("K8S_LABEL_VALUE_SLASH"), labelIds);
check(
  "image reference is pushed to an annotation",
  labelBasics.findings.some((f) => f.fix.includes("annotation")),
);
check("two slashes in a key caught", labelIds.includes("K8S_LABEL_KEY_TWO_SLASHES"), labelIds);
check(
  "uppercase is legal in a label value",
  !labelBasics.findings.some((f) => f.title.includes("Env")),
  labelBasics.findings.map((f) => `${f.id} ${f.title}`),
);
check("empty value reported as legal info", labelIds.includes("K8S_LABEL_VALUE_EMPTY"), labelIds);
console.log("--- labels table ---\n" + labelBasics.formatted + "\n--------------------");

const keyCase = validateLabels("Example.COM/team=platform");
check(
  "uppercase in a key prefix is invalid",
  keyCase.findings.some((f) => f.id === "K8S_LABEL_KEY_PREFIX_INVALID"),
  keyCase.findings.map((f) => f.id),
);
const keyNameCase = validateLabels("example.com/Team_Name=platform");
check(
  "uppercase and underscore in the key name are fine",
  keyNameCase.findings.length === 0,
  keyNameCase.findings.map((f) => `${f.id} ${f.title}`),
);

const long = validateLabels(`k=${"a".repeat(64)}`);
check(
  "64 character value rejected at position 64",
  long.findings.some(
    (f) => f.id === "K8S_LABEL_VALUE_TOO_LONG" && (f.evidence ?? "").includes("position 64"),
  ),
  long.findings.map((f) => f.evidence),
);
const long63 = validateLabels(`k=${"a".repeat(63)}`);
check("63 characters is clean", long63.findings.length === 0, long63.findings);

const annotations = validateLabels(`apiVersion: v1
kind: ConfigMap
metadata:
  name: big
  annotations:
    example.com/blob: "${"x".repeat(200000)}"
    kubectl.kubernetes.io/last-applied-configuration: "{}"
`);
const annIds = annotations.findings.map((f) => f.id);
check("annotation budget half warning", annIds.includes("K8S_ANNOTATION_BUDGET_HALF"), annIds);
check("last-applied noticed", annIds.includes("K8S_ANNOTATION_LAST_APPLIED"), annIds);
check(
  "the long annotation value itself is not a finding",
  !annIds.includes("K8S_LABEL_VALUE_TOO_LONG"),
  annIds,
);

const over = validateLabels(`kind: ConfigMap
metadata:
  name: big
  annotations:
    example.com/blob: "${"x".repeat(300000)}"
`);
check(
  "annotation budget exceeded",
  over.findings.some((f) => f.id === "K8S_ANNOTATION_BUDGET_EXCEEDED"),
  over.findings.map((f) => f.id),
);

const selector = validateLabels(`apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  labels:
    app.kubernetes.io/name: api
spec:
  selector:
    matchLabels:
      app.kubernetes.io/name: api
  template:
    metadata:
      labels:
        app.kubernetes.io/name: api
        app.kubernetes.io/version: 1.24
`);
const selIds = selector.findings.map((f) => f.id);
check("selector immutability reported", selIds.includes("K8S_SELECTOR_IMMUTABLE"), selIds);
check("unquoted version caught", selIds.includes("K8S_LABEL_VALUE_NOT_A_STRING"), selIds);
console.log("--- selector table ---\n" + selector.formatted + "\n----------------------");

const reserved = validateLabels(
  "kubernetes.io/team=platform\ntopology.kubernetes.io/zone=eu-west-1a\napp.kubernetes.io/partof=shop",
);
const resIds = reserved.findings.map((f) => f.id);
check("reserved prefix flagged", resIds.includes("K8S_LABEL_RESERVED_PREFIX"), resIds);
check(
  "a real Kubernetes key is not flagged",
  reserved.findings.every((f) => !f.title.includes("topology")),
  reserved.findings.map((f) => f.title),
);
check("near miss on the recommended set", resIds.includes("K8S_LABEL_APP_KEY_UNKNOWN"), resIds);
check(
  "the near miss names the right key",
  reserved.findings.some((f) => f.title.includes("app.kubernetes.io/part-of")),
  reserved.findings.map((f) => f.title),
);

const cleanLabels = validateLabels("app.kubernetes.io/name=api\napp.kubernetes.io/version=1.4.0");
check("a clean label set is silent", cleanLabels.findings.length === 0, cleanLabels.findings);
check("a clean label set passes", cleanLabels.verdict.ok === true, cleanLabels.verdict);

// --- empty and junk inputs -------------------------------------------------

check("empty names input", validateResourceNames("   ").verdict.ok === false);
check("empty labels input", validateLabels("   ").verdict.ok === false);
check(
  "no throw on hostile input",
  (() => {
    const junk = '<img onerror=alert(1)>\n \n' + "-".repeat(300) + "\n..\n.a.\n";
    validateResourceNames(junk);
    validateLabels(junk);
    return true;
  })(),
);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
