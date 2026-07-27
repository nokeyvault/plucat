// Harness for the manifest topology visualizer.
//
// The point of this page is that a broken reference in Kubernetes is silent, so
// the assertions here are mostly about the two directions that silence can go
// wrong in: a reference that resolves must not be reported, and a reference that
// does not resolve must be reported as the right kind of failure. A "does it
// throw" check on its own would pass for an analyzer that had started answering
// every input with an empty graph.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. a healthy bundle produces zero findings          the false-positive gate
//   2. the edges are actually found                     asserted through the
//                                                       rendered graph, because
//                                                       an empty graph would
//                                                       otherwise pass check 1
//   3. a volume failure and an env failure are          they are different
//      reported under different ids                     failures at different
//                                                       moments in a pod's life
//   4. a volumeClaimTemplate generates, not references  the naive reading makes
//                                                       every StatefulSet broken
//   5. hostile input returns a verdict                  mountWorkbench blames
//                                                       the site on a throw
//   6. no em dashes or en dashes in the three files     house rule, and it has
//                                                       shipped broken before
//
// Run:
//   npx esbuild src/lib/tools/__check-topology.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/topo.mjs" \
//     && node "$TEMP/topo.mjs"

import { readFileSync } from "node:fs";
import { analyzeTopology } from "./k8s-topology";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail ? `${label}\n       ${detail}` : label);
  }
};

const ids = (result: AnalysisResult): string[] => result.findings.map((f) => f.id);

const hasId = (result: AnalysisResult, id: string): boolean => ids(result).includes(id);

const severityOf = (result: AnalysisResult, id: string): string =>
  result.findings.find((f) => f.id === id)?.severity ?? "(absent)";

const detailOf = (result: AnalysisResult, id: string): string =>
  result.findings.find((f) => f.id === id)?.detail ?? "";

// ---------------------------------------------------------------------------
// 1. A healthy bundle
// ---------------------------------------------------------------------------

const HEALTHY = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  tls:
    - hosts: [app.example.com]
      secretName: app-tls
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: api
                port:
                  number: 80
---
apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports:
    - name: http
      port: 80
      targetPort: 8080
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  replicas: 2
  selector: { matchLabels: { app: api } }
  template:
    metadata:
      labels: { app: api }
    spec:
      serviceAccountName: api
      imagePullSecrets:
        - name: registry
      containers:
        - name: app
          image: example.com/api:1
          ports:
            - containerPort: 8080
          envFrom:
            - configMapRef: { name: app-config }
          env:
            - name: DB_PASSWORD
              valueFrom:
                secretKeyRef: { name: db, key: password }
          volumeMounts:
            - { name: config, mountPath: /etc/app }
            - { name: data, mountPath: /data }
      volumes:
        - name: config
          configMap: { name: app-config }
        - name: data
          persistentVolumeClaim: { claimName: api-data }
---
apiVersion: v1
kind: ConfigMap
metadata: { name: app-config, namespace: prod }
data:
  LOG_LEVEL: "info"
---
apiVersion: v1
kind: Secret
metadata: { name: db, namespace: prod }
stringData:
  password: hunter2
---
apiVersion: v1
kind: Secret
metadata: { name: registry, namespace: prod }
type: kubernetes.io/dockerconfigjson
data: {}
---
apiVersion: v1
kind: Secret
metadata: { name: app-tls, namespace: prod }
type: kubernetes.io/tls
data: {}
---
apiVersion: v1
kind: ServiceAccount
metadata: { name: api, namespace: prod }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: api-data, namespace: prod }
spec:
  accessModes: [ReadWriteOnce]
  resources: { requests: { storage: 1Gi } }
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api, namespace: prod }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 2
  maxReplicas: 5
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: api, namespace: prod }
spec:
  minAvailable: 1
  selector: { matchLabels: { app: api } }
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: api, namespace: prod }
spec:
  podSelector: { matchLabels: { app: api } }
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: { matchLabels: { app: web } }
`;

console.log("\n1. a healthy bundle is clean, and its edges are actually found");

const healthy = analyzeTopology(HEALTHY);

check(
  "healthy  verdict passes",
  healthy.verdict.ok,
  `verdict: ${healthy.verdict.title}`,
);
check(
  "healthy  zero findings",
  healthy.findings.length === 0,
  `reported: ${ids(healthy).join(", ") || "(none)"}`,
);
check(
  "healthy  nothing is marked as absent",
  !(healthy.formatted ?? "").includes("NOT IN THIS INPUT"),
  "an edge in a complete bundle was reported as unresolvable",
);

// Check 1 would also pass for an analyzer that found no edges at all, so the
// edges themselves are asserted. These are exactly the ones the page promises.
const EXPECTED_EDGES = [
  "-> Service/prod/api",
  "-> Deployment/prod/api",
  "-> ConfigMap/prod/app-config",
  "-> Secret/prod/db",
  "-> Secret/prod/registry",
  "-> Secret/prod/app-tls",
  "-> ServiceAccount/prod/api",
  "-> PersistentVolumeClaim/prod/api-data",
];
for (const edge of EXPECTED_EDGES) {
  check(
    `healthy  graph contains ${edge}`,
    (healthy.formatted ?? "").includes(edge),
    "the edge is missing from the rendered graph",
  );
}
check(
  "healthy  the Ingress is a root and the chain hangs off it",
  (healthy.formatted ?? "").startsWith("Ingress/prod/web"),
  `graph began: ${(healthy.formatted ?? "").split("\n")[0]}`,
);
check(
  "healthy  one diagram lane per object",
  healthy.diagram?.tracks?.rows.length === 12,
  `rows: ${healthy.diagram?.tracks?.rows.length}, expected 12`,
);
check(
  "healthy  no zero-size segment reaches the bar",
  (healthy.diagram?.segments ?? []).every((s) => s.size > 0),
  "a zero-size segment renders as an empty labelled block",
);
check(
  "healthy  every segment carries a title, for when it is too narrow to label",
  (healthy.diagram?.segments ?? []).every((s) => (s.title ?? "").trim() !== ""),
  "a bar segment has no hover text, so a sliver would be unreadable",
);
check(
  "healthy  every span sits inside the axis",
  (healthy.diagram?.tracks?.rows ?? []).every((row) =>
    row.spans.every(
      (s) =>
        s.start >= 0 &&
        s.size > 0 &&
        s.start + s.size <= (healthy.diagram?.tracks?.axisSize ?? 0),
    ),
  ),
  "a span was placed outside the axis, which draws off the end of the lane",
);
check(
  "healthy  no lane is toned as connected to nothing",
  (healthy.diagram?.tracks?.rows ?? []).every((row) =>
    row.spans.every((s) => s.tone !== "free" && s.tone !== "violet"),
  ),
  "a lane in a complete bundle was toned as dangling or unconnected",
);

// ---------------------------------------------------------------------------
// 2. Ingress edges
// ---------------------------------------------------------------------------

console.log("\n2. Ingress to Service, present, absent, and reaching nothing");

const ingressTo = (svcName: string, port: string, rest = "") => `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: ${svcName}
                port:
                  ${port}
${rest}`;

const SERVICE_AND_POD = `---
apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports:
    - name: http
      port: 80
      targetPort: 8080
---
apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers:
    - name: app
      image: nginx
`;

const missingService = analyzeTopology(ingressTo("checkout", "number: 80", SERVICE_AND_POD));
check(
  "ingress  a backend Service that is not in the paste is reported",
  hasId(missingService, "TOPO_INGRESS_SERVICE_MISSING"),
  `reported: ${ids(missingService).join(", ") || "(none)"}`,
);
check(
  "ingress  a missing backend is worded as absent from the input, not as nonexistent",
  missingService.findings.some(
    (f) => f.id === "TOPO_INGRESS_SERVICE_MISSING" && /not in this input/.test(f.title),
  ),
  "the finding claims the object does not exist",
);
check(
  "ingress  a resolvable backend in the same bundle is not reported",
  !hasId(
    analyzeTopology(ingressTo("api", "number: 80", SERVICE_AND_POD)),
    "TOPO_INGRESS_SERVICE_MISSING",
  ),
  "a Service that is present was reported as absent",
);

// The worse case: everything exists and the route still 503s.
const SERVICE_NO_PODS = `---
apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports:
    - port: 80
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod, labels: { app: api } }
spec:
  selector: { matchLabels: { app: api-pods } }
  template:
    metadata:
      labels: { app: api-pods }
    spec:
      containers:
        - name: app
          image: nginx
`;

const noPods = analyzeTopology(ingressTo("api", "number: 80", SERVICE_NO_PODS));
check(
  "ingress  a Service that exists but selects nothing is reported on the Ingress too",
  hasId(noPods, "TOPO_INGRESS_SERVICE_NO_PODS"),
  `reported: ${ids(noPods).join(", ") || "(none)"}`,
);
check(
  "ingress  that case is critical, above a merely absent Service",
  severityOf(noPods, "TOPO_INGRESS_SERVICE_NO_PODS") === "critical" &&
    severityOf(missingService, "TOPO_INGRESS_SERVICE_MISSING") === "high",
  `no-pods was ${severityOf(noPods, "TOPO_INGRESS_SERVICE_NO_PODS")}, missing was ${severityOf(missingService, "TOPO_INGRESS_SERVICE_MISSING")}`,
);
check(
  "service  the metadata.labels versus pod template mix-up is named",
  /metadata\.labels/.test(detailOf(noPods, "TOPO_SERVICE_NO_PODS")),
  `detail: ${detailOf(noPods, "TOPO_SERVICE_NO_PODS")}`,
);

// Named versus numbered. The Ingress port name is the SERVICE port name.
const namedOk = analyzeTopology(ingressTo("api", "name: http", SERVICE_AND_POD));
check(
  "ingress  a port name the Service declares resolves",
  !hasId(namedOk, "TOPO_INGRESS_PORT_MISSING"),
  `reported: ${ids(namedOk).join(", ") || "(none)"}`,
);
const namedBad = analyzeTopology(ingressTo("api", "name: web", SERVICE_AND_POD));
check(
  "ingress  a port name the Service does not declare is reported",
  hasId(namedBad, "TOPO_INGRESS_PORT_MISSING"),
  `reported: ${ids(namedBad).join(", ") || "(none)"}`,
);
const numberBad = analyzeTopology(ingressTo("api", "number: 8080", SERVICE_AND_POD));
check(
  "ingress  the container port, used as the Service port, is reported",
  hasId(numberBad, "TOPO_INGRESS_PORT_MISSING") &&
    /8080/.test(numberBad.findings.find((f) => f.id === "TOPO_INGRESS_PORT_MISSING")?.title ?? ""),
  `reported: ${ids(numberBad).join(", ") || "(none)"}`,
);

const tlsMissing = analyzeTopology(
  ingressTo("api", "number: 80", `${SERVICE_AND_POD}`).replace(
    "spec:\n  rules:",
    "spec:\n  tls:\n    - secretName: app-tls\n  rules:",
  ),
);
check(
  "ingress  a TLS secret that is not in the paste is reported",
  hasId(tlsMissing, "TOPO_INGRESS_TLS_SECRET_MISSING"),
  `reported: ${ids(tlsMissing).join(", ") || "(none)"}`,
);

// ---------------------------------------------------------------------------
// 3. Service to pods
// ---------------------------------------------------------------------------

console.log("\n3. Service selectors, against every pod template kind");

const svcAnd = (workload: string) => `apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports:
    - port: 80
---
${workload}`;

const TEMPLATES: Array<[string, string]> = [
  [
    "Deployment",
    `apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  template:
    metadata: { labels: { app: api } }
    spec:
      containers: [{ name: c, image: nginx }]`,
  ],
  [
    "StatefulSet",
    `apiVersion: apps/v1
kind: StatefulSet
metadata: { name: api, namespace: prod }
spec:
  serviceName: api
  template:
    metadata: { labels: { app: api } }
    spec:
      containers: [{ name: c, image: nginx }]`,
  ],
  [
    "DaemonSet",
    `apiVersion: apps/v1
kind: DaemonSet
metadata: { name: api, namespace: prod }
spec:
  template:
    metadata: { labels: { app: api } }
    spec:
      containers: [{ name: c, image: nginx }]`,
  ],
  [
    "Job",
    `apiVersion: batch/v1
kind: Job
metadata: { name: api, namespace: prod }
spec:
  template:
    metadata: { labels: { app: api } }
    spec:
      containers: [{ name: c, image: nginx }]`,
  ],
  [
    "CronJob",
    `apiVersion: batch/v1
kind: CronJob
metadata: { name: api, namespace: prod }
spec:
  schedule: "* * * * *"
  jobTemplate:
    spec:
      template:
        metadata: { labels: { app: api } }
        spec:
          containers: [{ name: c, image: nginx }]`,
  ],
  [
    "Pod",
    `apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]`,
  ],
];

for (const [kind, workload] of TEMPLATES) {
  const result = analyzeTopology(svcAnd(workload));
  check(
    `service  matches the pod template of a ${kind}`,
    !hasId(result, "TOPO_SERVICE_NO_PODS"),
    `reported: ${ids(result).join(", ") || "(none)"}`,
  );
}

const wrongNs = analyzeTopology(
  svcAnd(`apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: staging, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]`),
);
check(
  "service  a matching pod in another namespace does not count",
  hasId(wrongNs, "TOPO_SERVICE_NO_PODS") &&
    /another namespace/.test(detailOf(wrongNs, "TOPO_SERVICE_NO_PODS")),
  `reported: ${ids(wrongNs).join(", ") || "(none)"}`,
);

// A Service selector has no matchLabels wrapper. Reading one as a selector
// would match every pod, which is the opposite of the truth.
const wrappedSelector = analyzeTopology(`apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector:
    matchLabels: { app: api }
  ports: [{ port: 80 }]
---
apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]
`);
check(
  "service  a matchLabels wrapper in a Service selector is reported as the wrong shape",
  hasId(wrappedSelector, "TOPO_SERVICE_SELECTOR_SHAPE"),
  `reported: ${ids(wrappedSelector).join(", ") || "(none)"}`,
);
check(
  "service  and it is not silently read as a LabelSelector that matches the pod",
  !(wrappedSelector.formatted ?? "").includes("-> Pod/prod/api-0"),
  "the wrapper was read as a working selector",
);

// Nothing to match against is not the same as matching nothing.
const serviceAlone = analyzeTopology(`apiVersion: v1
kind: Service
metadata: { name: api, namespace: prod }
spec:
  selector: { app: api }
  ports: [{ port: 80 }]
`);
check(
  "service  with no pod template in the paste, no endpoint claim is made",
  hasId(serviceAlone, "TOPO_SERVICE_NOTHING_TO_MATCH") &&
    !hasId(serviceAlone, "TOPO_SERVICE_NO_PODS"),
  `reported: ${ids(serviceAlone).join(", ") || "(none)"}`,
);

// A selectorless Service takes its endpoints from an EndpointSlice this tool
// cannot see, so it is neither an orphan nor a broken selector.
const selectorless = analyzeTopology(`apiVersion: v1
kind: Service
metadata: { name: external, namespace: prod }
spec:
  ports: [{ port: 443 }]
`);
check(
  "service  a Service with no selector is not reported as broken or orphaned",
  selectorless.findings.length === 0,
  `reported: ${ids(selectorless).join(", ") || "(none)"}`,
);

// ---------------------------------------------------------------------------
// 4. ConfigMaps, Secrets and PVCs, and the different ways they fail
// ---------------------------------------------------------------------------

console.log("\n4. config, secrets and storage: the same absence, four failures");

const podWith = (body: string) => `apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  template:
    metadata: { labels: { app: api } }
    spec:
${body}
`;

const volumeMissing = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
      volumes:
        - name: config
          configMap: { name: app-config }`),
);
check(
  "volume   a ConfigMap volume with no ConfigMap is reported as a mount failure",
  hasId(volumeMissing, "TOPO_VOLUME_SOURCE_MISSING") &&
    !hasId(volumeMissing, "TOPO_ENV_SOURCE_MISSING"),
  `reported: ${ids(volumeMissing).join(", ") || "(none)"}`,
);
check(
  "volume   the ContainerCreating hang is named, since that is the only symptom",
  /ContainerCreating/.test(detailOf(volumeMissing, "TOPO_VOLUME_SOURCE_MISSING")),
  `detail: ${detailOf(volumeMissing, "TOPO_VOLUME_SOURCE_MISSING")}`,
);

const envMissing = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
          env:
            - name: TOKEN
              valueFrom:
                secretKeyRef: { name: api-token, key: token }`),
);
check(
  "env      a secretKeyRef with no Secret is a different id from a volume",
  hasId(envMissing, "TOPO_ENV_SOURCE_MISSING") &&
    !hasId(envMissing, "TOPO_VOLUME_SOURCE_MISSING"),
  `reported: ${ids(envMissing).join(", ") || "(none)"}`,
);
check(
  "env      the start-time failure is named, not the mount-time one",
  /CreateContainerConfigError/.test(detailOf(envMissing, "TOPO_ENV_SOURCE_MISSING")),
  `detail: ${detailOf(envMissing, "TOPO_ENV_SOURCE_MISSING")}`,
);

// One absent ConfigMap used both ways is one finding, described by the failure
// that happens first. The mount hangs the pod before the env var is ever read,
// so reporting the env failure would send you to the wrong place.
const bothWays = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
          envFrom:
            - configMapRef: { name: app-config }
      volumes:
        - name: config
          configMap: { name: app-config }`),
);
check(
  "modes    a target referenced two ways is one finding, not two",
  bothWays.findings.filter((f) => f.resource === "Deployment/prod/api").length === 1,
  `reported: ${ids(bothWays).join(", ")}`,
);
check(
  "modes    and it is described by the mount, which hangs the pod first",
  hasId(bothWays, "TOPO_VOLUME_SOURCE_MISSING"),
  `reported: ${ids(bothWays).join(", ")}`,
);
check(
  "modes    with both fields listed as evidence",
  /volume "config"/.test(
    bothWays.findings.find((f) => f.id === "TOPO_VOLUME_SOURCE_MISSING")?.evidence ?? "",
  ) &&
    /envFrom/.test(
      bothWays.findings.find((f) => f.id === "TOPO_VOLUME_SOURCE_MISSING")?.evidence ?? "",
    ),
  `evidence: ${bothWays.findings.find((f) => f.id === "TOPO_VOLUME_SOURCE_MISSING")?.evidence}`,
);

const envFromMissing = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
          envFrom:
            - configMapRef: { name: app-config }`),
);
check(
  "env      envFrom is followed as well as env[].valueFrom",
  hasId(envFromMissing, "TOPO_ENV_SOURCE_MISSING"),
  `reported: ${ids(envFromMissing).join(", ") || "(none)"}`,
);

// The killer: the object is there, the name is right, the key is not.
const keyMissing = analyzeTopology(`${podWith(`      containers:
        - name: app
          image: nginx
          env:
            - name: LEVEL
              valueFrom:
                configMapKeyRef: { name: app-config, key: LOG_LEVEL }`)}---
apiVersion: v1
kind: ConfigMap
metadata: { name: app-config, namespace: prod }
data:
  log_level: "info"
`);
check(
  "key      a key absent from a ConfigMap that IS present is reported",
  hasId(keyMissing, "TOPO_ENV_KEY_MISSING") &&
    !hasId(keyMissing, "TOPO_ENV_SOURCE_MISSING"),
  `reported: ${ids(keyMissing).join(", ") || "(none)"}`,
);
check(
  "key      the keys that do exist are shown, since that is the fix",
  /log_level/.test(
    keyMissing.findings.find((f) => f.id === "TOPO_ENV_KEY_MISSING")?.evidence ?? "",
  ),
  "the evidence does not list the keys the object defines",
);

const optionalMissing = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
          env:
            - name: TOKEN
              valueFrom:
                secretKeyRef: { name: api-token, key: token, optional: true }`),
);
check(
  "optional an absent target marked optional: true is not a failure",
  hasId(optionalMissing, "TOPO_OPTIONAL_REF_MISSING") &&
    !hasId(optionalMissing, "TOPO_ENV_SOURCE_MISSING"),
  `reported: ${ids(optionalMissing).join(", ") || "(none)"}`,
);
check(
  "optional and it is reported as info, not as a break",
  severityOf(optionalMissing, "TOPO_OPTIONAL_REF_MISSING") === "info",
  `severity: ${severityOf(optionalMissing, "TOPO_OPTIONAL_REF_MISSING")}`,
);

const pvcMissing = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
      volumes:
        - name: data
          persistentVolumeClaim: { claimName: api-data }`),
);
check(
  "pvc      a claimName with no PVC is reported as a scheduling failure",
  hasId(pvcMissing, "TOPO_PVC_MISSING") &&
    /Pending/.test(detailOf(pvcMissing, "TOPO_PVC_MISSING")),
  `reported: ${ids(pvcMissing).join(", ") || "(none)"}`,
);

// A secret volume names its object with secretName, not name.
const secretVolume = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
      volumes:
        - name: tls
          secret: { secretName: app-tls }`),
);
check(
  "volume   secretName is read, not the volume's own name",
  secretVolume.findings.some(
    (f) => f.id === "TOPO_VOLUME_SOURCE_MISSING" && /Secret\/prod\/app-tls/.test(f.title),
  ),
  `reported: ${ids(secretVolume).join(", ") || "(none)"}`,
);

const projected = analyzeTopology(
  podWith(`      containers:
        - name: app
          image: nginx
      volumes:
        - name: bundle
          projected:
            sources:
              - configMap: { name: ca-bundle }
              - serviceAccountToken: { path: token }`),
);
check(
  "volume   a projected source is followed, and a token source is not a reference",
  projected.findings.filter((f) => f.id === "TOPO_VOLUME_SOURCE_MISSING").length === 1,
  `reported: ${ids(projected).join(", ") || "(none)"}`,
);

const pullMissing = analyzeTopology(
  podWith(`      imagePullSecrets:
        - name: registry
      containers:
        - name: app
          image: private.example.com/api`),
);
check(
  "pull     a missing imagePullSecret is medium, because it blocks nothing",
  severityOf(pullMissing, "TOPO_IMAGE_PULL_SECRET_MISSING") === "medium",
  `reported: ${ids(pullMissing).join(", ")}`,
);

// ---------------------------------------------------------------------------
// 5. ServiceAccounts
// ---------------------------------------------------------------------------

console.log("\n5. ServiceAccount, which is the one that stops the pod existing");

const saMissing = analyzeTopology(
  podWith(`      serviceAccountName: api
      containers:
        - name: app
          image: nginx`),
);
check(
  "sa       a named ServiceAccount that is not in the paste is reported",
  hasId(saMissing, "TOPO_SERVICEACCOUNT_MISSING"),
  `reported: ${ids(saMissing).join(", ") || "(none)"}`,
);
check(
  "sa       default is never reported, because every namespace has one",
  !hasId(
    analyzeTopology(
      podWith(`      serviceAccountName: default
      containers:
        - name: app
          image: nginx`),
    ),
    "TOPO_SERVICEACCOUNT_MISSING",
  ),
  "the automatically created default ServiceAccount was reported as absent",
);
check(
  "sa       the deprecated serviceAccount spelling is followed too",
  hasId(
    analyzeTopology(
      podWith(`      serviceAccount: api
      containers:
        - name: app
          image: nginx`),
    ),
    "TOPO_SERVICEACCOUNT_MISSING",
  ),
  "spec.serviceAccount was ignored, so its reference went unchecked",
);

const bindings = analyzeTopology(`apiVersion: v1
kind: ServiceAccount
metadata: { name: api, namespace: prod }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: api, namespace: prod }
roleRef: { kind: Role, name: api-reader, apiGroup: rbac.authorization.k8s.io }
subjects:
  - kind: ServiceAccount
    name: api
    namespace: prod
`);
check(
  "rbac     a roleRef that is not in the paste is reported as absent from the input",
  hasId(bindings, "TOPO_ROLEREF_MISSING") &&
    /not in this input/.test(
      bindings.findings.find((f) => f.id === "TOPO_ROLEREF_MISSING")?.title ?? "",
    ),
  `reported: ${ids(bindings).join(", ") || "(none)"}`,
);
check(
  "rbac     a bound ServiceAccount is not an orphan",
  !bindings.findings.some((f) => f.id === "TOPO_ORPHAN" && f.resource.includes("ServiceAccount")),
  `reported: ${ids(bindings).join(", ")}`,
);

// ---------------------------------------------------------------------------
// 6. StatefulSet volumeClaimTemplates generate, they do not reference
// ---------------------------------------------------------------------------

console.log("\n6. a volumeClaimTemplate generates PVCs rather than referencing them");

const sts = analyzeTopology(`apiVersion: apps/v1
kind: StatefulSet
metadata: { name: db, namespace: prod }
spec:
  serviceName: db
  replicas: 3
  template:
    metadata: { labels: { app: db } }
    spec:
      containers:
        - name: pg
          image: postgres
          volumeMounts:
            - { name: data, mountPath: /var/lib/postgresql }
  volumeClaimTemplates:
    - metadata: { name: data }
      spec:
        accessModes: [ReadWriteOnce]
        resources: { requests: { storage: 10Gi } }
`);
check(
  "sts      a volumeClaimTemplate is not reported as a missing PVC",
  !hasId(sts, "TOPO_PVC_MISSING"),
  `reported: ${ids(sts).join(", ") || "(none)"}`,
);
check(
  "sts      it is shown as generating, with the names it will create",
  (sts.formatted ?? "").includes("generates PersistentVolumeClaim/prod/data-db-0..2"),
  `graph was:\n${sts.formatted}`,
);
check(
  "sts      and the generated claim is not marked as absent from the input",
  !(sts.formatted ?? "").includes("NOT IN THIS INPUT"),
  "a generated PVC was reported as a dangling reference",
);
check(
  "sts      one replica generates one claim, not a range",
  (
    analyzeTopology(
      `apiVersion: apps/v1
kind: StatefulSet
metadata: { name: db, namespace: prod }
spec:
  serviceName: db
  replicas: 1
  template:
    metadata: { labels: { app: db } }
    spec:
      containers: [{ name: pg, image: postgres }]
  volumeClaimTemplates:
    - metadata: { name: data }
      spec: { accessModes: [ReadWriteOnce] }
`,
    ).formatted ?? ""
  ).includes("PersistentVolumeClaim/prod/data-db-0 "),
  "the single-replica claim name was rendered as a range",
);

// ---------------------------------------------------------------------------
// 7. HPA, PDB, NetworkPolicy
// ---------------------------------------------------------------------------

console.log("\n7. the controllers that point at workloads");

const hpaOrphaned = analyzeTopology(`apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api, namespace: prod }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 1
  maxReplicas: 5
`);
check(
  "hpa      a scaleTargetRef with no workload in the paste is reported",
  hasId(hpaOrphaned, "TOPO_HPA_TARGET_MISSING"),
  `reported: ${ids(hpaOrphaned).join(", ") || "(none)"}`,
);
check(
  "hpa      FailedGetScale is named, since that is where it shows up",
  /FailedGetScale/.test(detailOf(hpaOrphaned, "TOPO_HPA_TARGET_MISSING")),
  `detail: ${detailOf(hpaOrphaned, "TOPO_HPA_TARGET_MISSING")}`,
);
check(
  "hpa      a target of a kind this tool does not follow is not called absent",
  !hasId(
    analyzeTopology(`apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api, namespace: prod }
spec:
  scaleTargetRef: { apiVersion: argoproj.io/v1alpha1, kind: Rollout, name: api }
  maxReplicas: 5
---
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata: { name: api, namespace: prod }
spec: {}
`),
    "TOPO_HPA_TARGET_MISSING",
  ),
  "an object that IS in the paste was reported as absent because its kind is untracked",
);

const pdbNoSelector = analyzeTopology(`apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: api, namespace: prod }
spec:
  minAvailable: 1
---
apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]
`);
check(
  "pdb      a null selector in policy/v1 matches no pods and is reported",
  hasId(pdbNoSelector, "TOPO_PDB_NO_SELECTOR"),
  `reported: ${ids(pdbNoSelector).join(", ") || "(none)"}`,
);

const pdbEmpty = analyzeTopology(`apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: api, namespace: prod }
spec:
  minAvailable: 1
  selector: {}
---
apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]
`);
check(
  "pdb      an empty selector covers the namespace, so it is not reported",
  !hasId(pdbEmpty, "TOPO_PDB_NO_PODS") && !hasId(pdbEmpty, "TOPO_PDB_NO_SELECTOR"),
  `reported: ${ids(pdbEmpty).join(", ") || "(none)"}`,
);

const pdbExpressions = analyzeTopology(`apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: api, namespace: prod }
spec:
  minAvailable: 1
  selector:
    matchExpressions:
      - { key: app, operator: In, values: [api, web] }
---
apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]
`);
check(
  "pdb      matchExpressions are evaluated, unlike a Service selector",
  !hasId(pdbExpressions, "TOPO_PDB_NO_PODS"),
  `reported: ${ids(pdbExpressions).join(", ") || "(none)"}`,
);

const netpolNoPods = analyzeTopology(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: api, namespace: prod }
spec:
  podSelector: { matchLabels: { app: apiserver } }
  policyTypes: [Ingress]
  ingress: []
---
apiVersion: v1
kind: Pod
metadata: { name: api-0, namespace: prod, labels: { app: api } }
spec:
  containers: [{ name: c, image: nginx }]
`);
check(
  "netpol   a podSelector matching nothing is reported as inert",
  hasId(netpolNoPods, "TOPO_NETPOL_NO_PODS"),
  `reported: ${ids(netpolNoPods).join(", ") || "(none)"}`,
);
check(
  "netpol   an empty podSelector is the default-deny shape and is not reported",
  !hasId(
    analyzeTopology(`apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: deny, namespace: prod }
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
`),
    "TOPO_NETPOL_NO_PODS",
  ),
  "the recommended namespace-wide default-deny policy was reported as broken",
);

// ---------------------------------------------------------------------------
// 8. Orphans
// ---------------------------------------------------------------------------

console.log("\n8. orphans, and the objects that must not be called orphans");

const orphan = analyzeTopology(`apiVersion: v1
kind: ConfigMap
metadata: { name: leftover, namespace: prod }
data:
  OLD: "1"
`);
check(
  "orphan   a ConfigMap nothing mounts is reported",
  hasId(orphan, "TOPO_ORPHAN"),
  `reported: ${ids(orphan).join(", ") || "(none)"}`,
);
check(
  "orphan   a mounted ConfigMap is not reported",
  !hasId(
    analyzeTopology(`${podWith(`      containers:
        - name: app
          image: nginx
      volumes:
        - name: config
          configMap: { name: leftover }`)}---
apiVersion: v1
kind: ConfigMap
metadata: { name: leftover, namespace: prod }
data: { OLD: "1" }
`),
    "TOPO_ORPHAN",
  ),
  "a ConfigMap with a consumer in the paste was reported as an orphan",
);
check(
  "orphan   the default ServiceAccount is never an orphan, since pods use it implicitly",
  !hasId(
    analyzeTopology(`apiVersion: v1
kind: ServiceAccount
metadata: { name: default, namespace: prod }
imagePullSecrets:
  - name: registry
---
apiVersion: v1
kind: Secret
metadata: { name: registry, namespace: prod }
data: {}
`),
    "TOPO_ORPHAN",
  ),
  "the default ServiceAccount was reported as an orphan",
);

// ---------------------------------------------------------------------------
// 9. Hostile input: a verdict, never a throw
// ---------------------------------------------------------------------------

console.log("\n9. hostile input returns a verdict rather than throwing");

const returnsVerdict = (label: string, src: string) => {
  try {
    const result = analyzeTopology(src);
    check(
      `no throw ${label}`,
      !!result.verdict && typeof result.verdict.ok === "boolean",
      "returned without a usable verdict",
    );
  } catch (err) {
    check(
      `no throw ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
};

returnsVerdict("empty", "");
returnsVerdict("whitespace only", "   \n\n  \t\n");
returnsVerdict("plain prose", "this is not yaml, it is a sentence");
returnsVerdict("a bare scalar document", "42");
returnsVerdict("JSON null", "null");
returnsVerdict("a top-level list", "- a\n- b\n");
returnsVerdict("unparseable yaml", "kind: Deployment\n\tname: bad\n");
returnsVerdict("an object with no kind", "metadata: { name: x }\n");
returnsVerdict("kind but no name", "kind: Service\nspec: { selector: { a: b } }\n");
returnsVerdict("metadata is a string", "kind: Service\nmetadata: oops\n");
returnsVerdict("spec is a list", "kind: Service\nmetadata: { name: s }\nspec: [1, 2]\n");
returnsVerdict(
  "null containers, volumes, env and ports",
  `apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  template:
    metadata: { labels: { app: api } }
    spec:
      imagePullSecrets:
        -
      volumes:
        -
        - name: config
          configMap:
      containers:
        -
        - name: app
          image: nginx
          ports:
            -
          envFrom:
            -
          env:
            -
            - name: X
              valueFrom:
`,
);
returnsVerdict(
  "null ingress paths, rules and tls",
  `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: web, namespace: prod }
spec:
  tls:
    -
  rules:
    -
    - host: a.example.com
      http:
        paths:
          -
          - backend:
`,
);
returnsVerdict(
  "null subjects and a scalar roleRef",
  `apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: b, namespace: prod }
roleRef: oops
subjects:
  -
`,
);
returnsVerdict(
  "selectors that are scalars and lists",
  `apiVersion: v1
kind: Service
metadata: { name: s, namespace: prod }
spec:
  selector: oops
  ports: oops
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: p, namespace: prod }
spec:
  selector: [1, 2]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: n, namespace: prod }
spec:
  podSelector:
    matchExpressions:
      -
      - { key: app, operator: Nonsense, values: [x] }
`,
);
returnsVerdict(
  "labels whose values are maps",
  `apiVersion: v1
kind: Pod
metadata:
  name: p
  namespace: prod
  labels:
    app: { nested: true }
spec:
  containers: [{ name: c, image: nginx }]
`,
);
returnsVerdict(
  "a StatefulSet with a null volumeClaimTemplate and a string replicas",
  `apiVersion: apps/v1
kind: StatefulSet
metadata: { name: db, namespace: prod }
spec:
  replicas: "three"
  template: { metadata: { labels: { app: db } }, spec: { containers: [{ name: c, image: p }] } }
  volumeClaimTemplates:
    -
    - metadata:
`,
);
returnsVerdict(
  "an HPA with a null scaleTargetRef",
  `apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: h, namespace: prod }
spec:
  scaleTargetRef:
`,
);

// A null entry names nothing, so dropping it must not change the answer.
const NULL_CONTAINER = `apiVersion: apps/v1
kind: Deployment
metadata: { name: api, namespace: prod }
spec:
  template:
    metadata: { labels: { app: api } }
    spec:
      containers:
        -
        - name: app
          image: nginx
          envFrom:
            - configMapRef: { name: app-config }
`;
const CLEAN_CONTAINER = NULL_CONTAINER.replace("        -\n", "");
check(
  "no drift a null container next to a real one gives the same result",
  JSON.stringify(analyzeTopology(NULL_CONTAINER)) ===
    JSON.stringify(analyzeTopology(CLEAN_CONTAINER)),
  "the null entry changed the graph or the findings",
);
check(
  "no drift and it does not invent a reference",
  analyzeTopology(NULL_CONTAINER).findings.filter((f) => f.id === "TOPO_ENV_SOURCE_MISSING")
    .length === 1,
  "a null container produced or hid a reference",
);

// A garbage document must not produce a confident empty graph.
const garbage = analyzeTopology("this is not yaml, it is a sentence");
check(
  "garbage prose fails the verdict rather than passing with an empty graph",
  !garbage.verdict.ok,
  `verdict: ${garbage.verdict.ok} ${garbage.verdict.title}`,
);

// ---------------------------------------------------------------------------
// 10. Every finding is complete, and the house style holds
// ---------------------------------------------------------------------------

console.log("\n10. finding shape and house style");

const ALL_SOURCES = [
  HEALTHY,
  ingressTo("checkout", "number: 80", SERVICE_AND_POD),
  ingressTo("api", "number: 8080", SERVICE_NO_PODS),
  podWith(`      serviceAccountName: api
      containers:
        - name: app
          image: nginx
      volumes:
        - name: config
          configMap: { name: app-config }
        - name: data
          persistentVolumeClaim: { claimName: api-data }`),
  orphanSource(),
];

function orphanSource() {
  return `apiVersion: v1
kind: ConfigMap
metadata: { name: leftover, namespace: prod }
data: { OLD: "1" }
`;
}

let incomplete = 0;
for (const src of ALL_SOURCES) {
  for (const f of analyzeTopology(src).findings) {
    if (
      f.id.trim() === "" ||
      f.title.trim() === "" ||
      f.resource.trim() === "" ||
      f.detail.trim() === "" ||
      f.fix.trim() === ""
    ) {
      incomplete += 1;
    }
  }
}
check(
  "shape    every finding carries an id, title, resource, detail and fix",
  incomplete === 0,
  `${incomplete} findings were missing a field`,
);

// Both patterns are assembled at runtime rather than written as literals. A
// literal em dash or a literal HTML entity in this file would be found by the
// scan of this file, so the check would fail on its own source and there would
// be no way to tell that from a real violation.
const DASH_RE = new RegExp(
  [
    String.fromCharCode(0x2013),
    String.fromCharCode(0x2014),
    ["&", "mdash;"].join(""),
    ["&", "ndash;"].join(""),
  ].join("|"),
  "g",
);
const SPACE_COMMA_RE = new RegExp(["[^,", "\\s]", " ", ","].join(""));

const FILES = [
  "src/lib/tools/k8s-topology.ts",
  "src/lib/tools/__check-topology.ts",
  "src/pages/kubernetes-manifest-visualizer.astro",
];
for (const file of FILES) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    check(`style    ${file} exists`, false, "could not be read");
    continue;
  }
  const dashes = [...text.matchAll(DASH_RE)];
  check(
    `style    ${file} has no em or en dashes`,
    dashes.length === 0,
    `${dashes.length} found, first near: ${text.slice(Math.max(0, (dashes[0]?.index ?? 0) - 60), (dashes[0]?.index ?? 0) + 20)}`,
  );
  check(
    `style    ${file} has no space before a comma`,
    !SPACE_COMMA_RE.test(text),
    "a space before a comma reached the source",
  );
}

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} topology checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
