// Harness for the Docker Compose to Kubernetes converter.
//
// Three things are pinned here, in this order of importance:
//
//   1. the analyzer contract: hostile input returns a verdict, never a throw,
//      because mountWorkbench turns a throw into "something went wrong while
//      checking that input" and the visitor gets no answer at all;
//   2. the traps the tool exists for: the command/args inversion, the `512m`
//      unit collision, depends_on, and bind mounts. Each of these is a silent
//      wrong answer in every converter that does not handle it, so each one
//      gets an assertion that fails if the handling is removed;
//   3. every manifest this tool emits parses as YAML, checked with the same
//      loader the site uses, because a converter that emits unparseable output
//      is worse than one that refuses.
//
// Run:
//   npx esbuild src/lib/tools/__check-compose.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/compose.mjs" \
//     && node "$TEMP/compose.mjs"

import { loadAll } from "js-yaml";
import { analyzeCompose } from "./compose";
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

const has = (result: AnalysisResult, id: string): boolean =>
  result.findings.some((f) => f.id === id);

const severityOf = (result: AnalysisResult, id: string): string | undefined =>
  result.findings.find((f) => f.id === id)?.severity;

/** Every emitted document has to parse, or the page ships broken YAML. */
const parses = (result: AnalysisResult): { ok: boolean; reason?: string } => {
  if (result.formatted === undefined) return { ok: true };
  try {
    const documents: unknown[] = [];
    loadAll(result.formatted, (d) => documents.push(d));
    return documents.length > 0
      ? { ok: true }
      : { ok: false, reason: "output held no documents" };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message.split("\n")[0] : String(err) };
  }
};

/** Objects of a given kind in the output, keyed by name. */
const objects = (result: AnalysisResult, kind: string): Record<string, any>[] => {
  const out: Record<string, any>[] = [];
  if (result.formatted === undefined) return out;
  loadAll(result.formatted, (d) => {
    if (d && typeof d === "object" && (d as any).kind === kind) out.push(d as any);
  });
  return out;
};

const containerOf = (result: AnalysisResult, name: string): any => {
  const deployment = objects(result, "Deployment").find((d) => d.metadata?.name === name);
  return deployment?.spec?.template?.spec?.containers?.[0];
};

// --- a realistic multi-service file ------------------------------------------

const stack = `version: "3.9"
services:
  web:
    image: nginx:1.25
    ports:
      - "8080:80"
    volumes:
      - ./html:/usr/share/nginx/html:ro
    depends_on:
      api:
        condition: service_healthy
    networks:
      - frontend
    restart: always
  api:
    image: ghcr.io/acme/api:2.1.0
    command: ["--port", "9000"]
    entrypoint: /app/bin/server
    environment:
      LOG_LEVEL: debug
      PORT: 9000
      DB_PASSWORD: hunter2
    env_file:
      - .env.production
    expose:
      - "9000"
    mem_limit: 512m
    cpus: 0.5
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:9000/healthz"]
      interval: 10s
      timeout: 3s
      retries: 3
      start_period: 40s
    depends_on:
      - db
    networks:
      - frontend
      - backend
  db:
    image: postgres:16
    volumes:
      - pgdata:/var/lib/postgresql/data
    environment:
      - POSTGRES_PASSWORD=hunter2
      - POSTGRES_USER
    networks:
      - backend
    restart: "no"
volumes:
  pgdata:
networks:
  frontend:
  backend:
`;

const main = analyzeCompose(stack);

console.log("\nthe multi-service file converts");

check("verdict is returned", typeof main.verdict?.ok === "boolean");
check("output parses as YAML", parses(main).ok, parses(main).reason);
check(
  "three Deployments",
  objects(main, "Deployment").length === 3,
  `got ${objects(main, "Deployment").length}`,
);
check(
  "two Services, because db publishes nothing",
  objects(main, "Service").length === 2,
  `got ${objects(main, "Service")
    .map((s) => s.metadata?.name)
    .join(", ")}`,
);
check(
  "one PersistentVolumeClaim, named after the compose volume",
  objects(main, "PersistentVolumeClaim").length === 1 &&
    objects(main, "PersistentVolumeClaim")[0].metadata?.name === "pgdata",
);
check(
  "two ConfigMaps, one per service with non-secret env",
  objects(main, "ConfigMap").length === 2,
  `got ${objects(main, "ConfigMap")
    .map((c) => c.metadata?.name)
    .join(", ")}`,
);
check(
  "the db service with no ports produced no Service object",
  !objects(main, "Service").some((s) => s.metadata?.name === "db"),
);
check("that gap is reported", has(main, "COMPOSE_NO_SERVICE"));

// --- the inversion -------------------------------------------------------------

console.log("\ncommand and entrypoint invert");

const api = containerOf(main, "api");
check(
  "compose `command` became kubernetes `args`",
  JSON.stringify(api?.args) === JSON.stringify(["--port", "9000"]),
  `args were ${JSON.stringify(api?.args)}`,
);
check(
  "compose `entrypoint` became kubernetes `command`",
  JSON.stringify(api?.command) === JSON.stringify(["/app/bin/server"]),
  `command was ${JSON.stringify(api?.command)}`,
);
check(
  "the words never land in `command` as written",
  !JSON.stringify(api?.command ?? []).includes("--port"),
  "the compose command leaked into kubernetes command, which discards the entrypoint",
);
check("the inversion is explained", has(main, "COMPOSE_COMMAND_INVERTS"));

// A string command is shell-quoted, not a list, and has to survive tokenising.
const shellCommand = analyzeCompose(`services:
  app:
    image: busybox
    command: sh -c "echo hello world"
`);
check(
  "a string command tokenises rather than becoming one argv element",
  JSON.stringify(containerOf(shellCommand, "app")?.args) ===
    JSON.stringify(["sh", "-c", "echo hello world"]),
  `args were ${JSON.stringify(containerOf(shellCommand, "app")?.args)}`,
);

// --- memory units ----------------------------------------------------------------

console.log("\nmem_limit: 512m converts rather than copying");

check(
  "the limit is 512Mi",
  api?.resources?.limits?.memory === "512Mi",
  `limit was ${JSON.stringify(api?.resources?.limits?.memory)}`,
);
check(
  "512m never reaches the manifest",
  !/memory: ?512m\b/.test(main.formatted ?? ""),
  "the milli-byte value was copied through",
);
check("the collision is a critical finding", severityOf(main, "COMPOSE_MEMORY_SUFFIX") === "critical");
check(
  "cpus: 0.5 becomes 500m",
  api?.resources?.limits?.cpu === "500m",
  `cpu limit was ${JSON.stringify(api?.resources?.limits?.cpu)}`,
);

const gigabytes = analyzeCompose(`services:
  app:
    image: busybox
    mem_limit: 2g
`);
check(
  "2g becomes 2Gi",
  containerOf(gigabytes, "app")?.resources?.limits?.memory === "2Gi",
  `limit was ${JSON.stringify(containerOf(gigabytes, "app")?.resources?.limits?.memory)}`,
);

const plainBytes = analyzeCompose(`services:
  app:
    image: busybox
    mem_limit: 536870912
`);
check(
  "a bare byte count is passed through unchanged",
  containerOf(plainBytes, "app")?.resources?.limits?.memory === 536870912,
  `limit was ${JSON.stringify(containerOf(plainBytes, "app")?.resources?.limits?.memory)}`,
);
check(
  "and a bare byte count does not raise the suffix finding",
  !has(plainBytes, "COMPOSE_MEMORY_SUFFIX"),
  "the unit warning fired on a value with no unit",
);

// --- depends_on --------------------------------------------------------------------

console.log("\ndepends_on has no equivalent and says so");

check("reported", has(main, "COMPOSE_DEPENDS_ON"));
check(
  "critical, because a condition was set",
  severityOf(main, "COMPOSE_DEPENDS_ON") === "critical",
  `severity was ${severityOf(main, "COMPOSE_DEPENDS_ON")}`,
);
check(
  "both relationships are listed as evidence",
  (main.findings.find((f) => f.id === "COMPOSE_DEPENDS_ON")?.evidence ?? "").includes("web -> api") &&
    (main.findings.find((f) => f.id === "COMPOSE_DEPENDS_ON")?.evidence ?? "").includes("api -> db"),
);
check(
  "the fix names a readiness probe and a retry, not an init container hack",
  /readiness probe/i.test(main.findings.find((f) => f.id === "COMPOSE_DEPENDS_ON")?.fix ?? "") &&
    /retry/i.test(main.findings.find((f) => f.id === "COMPOSE_DEPENDS_ON")?.fix ?? ""),
);

const plainDepends = analyzeCompose(`services:
  a:
    image: busybox
    depends_on:
      - b
  b:
    image: busybox
`);
check(
  "the list form is high rather than critical",
  severityOf(plainDepends, "COMPOSE_DEPENDS_ON") === "high",
  `severity was ${severityOf(plainDepends, "COMPOSE_DEPENDS_ON")}`,
);

// --- bind mounts ----------------------------------------------------------------------

console.log("\na bind mount is reported, not invented into a hostPath");

check("reported", has(main, "COMPOSE_BIND_MOUNT"));
check(
  "no hostPath anywhere in the output",
  !(main.formatted ?? "").includes("hostPath"),
  "a hostPath was emitted, which fails the moment the pod moves node",
);
const web = objects(main, "Deployment").find((d) => d.metadata?.name === "web");
check(
  "the bind mount is not silently mounted from somewhere else",
  (web?.spec?.template?.spec?.containers?.[0]?.volumeMounts ?? []).length === 0,
  "a volumeMount was created for a source that does not exist in the cluster",
);
check(
  "the dropped mount is named in the output as a comment",
  (main.formatted ?? "").includes("./html:/usr/share/nginx/html"),
  "the mount vanished from the manifests with no trace",
);

const namedVolume = objects(main, "Deployment").find((d) => d.metadata?.name === "db");
check(
  "a named volume does become a PVC reference",
  namedVolume?.spec?.template?.spec?.volumes?.[0]?.persistentVolumeClaim?.claimName === "pgdata",
);

// --- ports -------------------------------------------------------------------------------

console.log("\nports");

check("the host port mapping is reported", has(main, "COMPOSE_HOST_PORT"));
check(
  "the fix says port-forward",
  /port-forward/.test(main.findings.find((f) => f.id === "COMPOSE_HOST_PORT")?.fix ?? ""),
);
check(
  "no NodePort was emitted",
  !(main.formatted ?? "").includes("NodePort"),
  "a NodePort that cannot be 8080 was emitted anyway",
);
const webService = objects(main, "Service").find((s) => s.metadata?.name === "web");
check(
  "the Service uses the container port, not the host port",
  webService?.spec?.ports?.[0]?.port === 80,
  `port was ${JSON.stringify(webService?.spec?.ports?.[0]?.port)}`,
);

const portForms = analyzeCompose(`services:
  app:
    image: busybox
    ports:
      - "53:53/udp"
      - "127.0.0.1:8001:8001"
      - target: 9000
        published: "9000"
        protocol: tcp
      - "8000-8010:8000-8010"
      - 3000
`);
check("the port forms parse", parses(portForms).ok, parses(portForms).reason);
const portList = containerOf(portForms, "app")?.ports ?? [];
check(
  "udp, ip-qualified, long form and bare forms all landed",
  portList.length === 4,
  `got ${JSON.stringify(portList)}`,
);
check(
  "the protocol survives on the udp one",
  portList.some((p: any) => p.containerPort === 53 && p.protocol === "UDP"),
);
check("the range is refused rather than half-translated", has(portForms, "COMPOSE_PORT_UNREADABLE"));
check("the loopback bind is reported", has(portForms, "COMPOSE_LOCALHOST_BIND"));
check(
  "a multi-port Service names every port",
  (objects(portForms, "Service")[0]?.spec?.ports ?? []).every(
    (p: any) => typeof p.name === "string" && p.name.length > 0 && p.name.length <= 15,
  ),
);

// --- secrets ------------------------------------------------------------------------------

console.log("\ncredential-looking values");

check("reported", has(main, "COMPOSE_ENV_SECRET"));
check(
  "the value is not written into the manifest",
  !(main.formatted ?? "").includes("hunter2"),
  "a password reached the generated YAML",
);
check(
  "no Secret object is generated",
  objects(main, "Secret").length === 0,
  "a Secret carrying the value was emitted, which is the workflow this project refuses to smooth",
);
check(
  "a secretKeyRef is used instead",
  JSON.stringify(api?.env ?? []).includes("secretKeyRef"),
);
check(
  "non-secret values stay in the ConfigMap and are quoted",
  /LOG_LEVEL: "debug"/.test(main.formatted ?? "") && /PORT: "9000"/.test(main.formatted ?? ""),
  "a ConfigMap value was emitted unquoted, which the API server rejects for a string map",
);

// --- healthcheck ---------------------------------------------------------------------------

console.log("\nhealthcheck");

check("a readiness probe was generated", api?.readinessProbe !== undefined);
check("a liveness probe was generated", api?.livenessProbe !== undefined);
check(
  "the interval became periodSeconds",
  api?.readinessProbe?.periodSeconds === 10,
  `periodSeconds was ${JSON.stringify(api?.readinessProbe?.periodSeconds)}`,
);
check(
  "start_period became a startup probe rather than nothing",
  api?.startupProbe !== undefined && has(main, "COMPOSE_START_PERIOD"),
);
check(
  "the startup probe threshold covers the 40s start period at a 10s period",
  api?.startupProbe?.failureThreshold === 4,
  `threshold was ${JSON.stringify(api?.startupProbe?.failureThreshold)}`,
);
check(
  "CMD form is exec'd directly with no shell",
  JSON.stringify(api?.readinessProbe?.exec?.command?.[0]) === JSON.stringify("curl"),
  `command was ${JSON.stringify(api?.readinessProbe?.exec?.command)}`,
);

const shellHealth = analyzeCompose(`services:
  app:
    image: busybox
    healthcheck:
      test: curl -f http://localhost/ || exit 1
      interval: 1m30s
`);
const shellProbe = containerOf(shellHealth, "app")?.readinessProbe;
check(
  "the shell form is wrapped in sh -c",
  JSON.stringify(shellProbe?.exec?.command?.slice(0, 2)) === JSON.stringify(["sh", "-c"]),
  `command was ${JSON.stringify(shellProbe?.exec?.command)}`,
);
check("and the shell requirement is called out", has(shellHealth, "COMPOSE_HEALTHCHECK_SHELL"));
check(
  "a compound duration parses: 1m30s is 90 seconds",
  shellProbe?.periodSeconds === 90,
  `periodSeconds was ${JSON.stringify(shellProbe?.periodSeconds)}`,
);

const disabled = analyzeCompose(`services:
  app:
    image: busybox
    healthcheck:
      test: ["NONE"]
`);
check(
  "test: [NONE] produces no probe",
  containerOf(disabled, "app")?.readinessProbe === undefined,
);

// --- the remaining named traps ---------------------------------------------------------------

console.log("\nthe rest of what does not translate");

check("networks are reported, not dropped", has(main, "COMPOSE_NETWORKS"));
check("env_file is reported", has(main, "COMPOSE_ENV_FILE"));
check('restart: "no" is reported', has(main, "COMPOSE_RESTART_NO"));
check(
  "restart: always produced no restartPolicy field, because Always is the default",
  !(main.formatted ?? "").includes("restartPolicy"),
);
check(
  "a shell-passthrough variable is reported",
  has(main, "COMPOSE_ENV_PASSTHROUGH"),
  "POSTGRES_USER with no value was silently emitted as empty",
);
check("version: is called obsolete", has(main, "COMPOSE_VERSION_OBSOLETE"));

const interpolation = analyzeCompose(`services:
  app:
    image: busybox
    environment:
      API_HOST: \${API_HOST}
`);
check("compose interpolation is reported", has(interpolation, "COMPOSE_INTERPOLATION"));

const buildOnly = analyzeCompose(`services:
  app:
    build: .
`);
check("a build-only service is a critical finding", severityOf(buildOnly, "COMPOSE_NO_IMAGE") === "critical");
check("and it still emits parseable YAML", parses(buildOnly).ok, parses(buildOnly).reason);

const shared = analyzeCompose(`services:
  a:
    image: busybox
    volumes:
      - data:/data
  b:
    image: busybox
    volumes:
      - data:/data
volumes:
  data:
`);
check("a volume shared by two services is reported", has(shared, "COMPOSE_SHARED_VOLUME"));
check(
  "and the claim asks for ReadWriteMany rather than wedging on ReadWriteOnce",
  objects(shared, "PersistentVolumeClaim")[0]?.spec?.accessModes?.[0] === "ReadWriteMany",
);

const globalMode = analyzeCompose(`services:
  agent:
    image: busybox
    deploy:
      mode: global
      replicas: 3
      placement:
        constraints:
          - node.role == worker
`);
check("deploy.mode global is named as a DaemonSet", has(globalMode, "COMPOSE_DEPLOY_GLOBAL"));
check("deploy.placement is named as Swarm-only", has(globalMode, "COMPOSE_DEPLOY_SWARM"));
check(
  "deploy.replicas does map to spec.replicas",
  objects(globalMode, "Deployment")[0]?.spec?.replicas === 3,
);

const traefik = analyzeCompose(`services:
  web:
    image: nginx
    ports:
      - "80"
    labels:
      - "traefik.http.routers.web.rule=Host(\`example.com\`)"
`);
check("traefik routing labels are reported", has(traefik, "COMPOSE_ROUTING_LABELS"));

const renamed = analyzeCompose(`services:
  My_App:
    image: busybox
`);
check("a non-DNS service name is renamed and reported", has(renamed, "COMPOSE_NAME_NOT_DNS"));
check(
  "and the renamed object is what appears in the output",
  objects(renamed, "Deployment")[0]?.metadata?.name === "my-app",
  `name was ${objects(renamed, "Deployment")[0]?.metadata?.name}`,
);

const namespaceShare = analyzeCompose(`services:
  sidecar:
    image: busybox
    network_mode: "service:app"
  app:
    image: busybox
`);
check(
  "network_mode: service:x is named as one pod, not two Deployments",
  has(namespaceShare, "COMPOSE_NETWORK_MODE_SERVICE"),
);

// --- the contract: hostile input returns a verdict --------------------------------------------

console.log("\nthe contract: a verdict, never a throw");

const hostile: Array<[string, string]> = [
  ["empty", ""],
  ["whitespace", "   \n\n  "],
  ["not yaml at all", "{{{ this is not yaml ["],
  ["a bare scalar document", "hello"],
  ["a top-level list", "- a\n- b\n"],
  ["yaml null", "~\n"],
  ["services is null", "services:\n"],
  ["services is a list", "services:\n  - web\n  - api\n"],
  ["services is a scalar", "services: web\n"],
  ["services is empty", "services: {}\n"],
  ["a service with a null body", "services:\n  web:\n"],
  ["a service that is a scalar", "services:\n  web: nginx\n"],
  ["a null entry in the ports list", "services:\n  web:\n    image: nginx\n    ports:\n      -\n"],
  ["a null entry in environment", "services:\n  web:\n    image: nginx\n    environment:\n      -\n"],
  ["a null entry in volumes", "services:\n  web:\n    image: nginx\n    volumes:\n      -\n"],
  ["a null entry in depends_on", "services:\n  web:\n    image: nginx\n    depends_on:\n      -\n"],
  ["environment is a scalar", "services:\n  web:\n    image: nginx\n    environment: LOG=1\n"],
  ["ports is a scalar", "services:\n  web:\n    image: nginx\n    ports: 8080\n"],
  ["volumes is a scalar", "services:\n  web:\n    image: nginx\n    volumes: /data\n"],
  ["depends_on is a scalar", "services:\n  web:\n    image: nginx\n    depends_on: db\n"],
  ["deploy is a scalar", "services:\n  web:\n    image: nginx\n    deploy: yes\n"],
  ["healthcheck is a scalar", "services:\n  web:\n    image: nginx\n    healthcheck: true\n"],
  ["healthcheck.test is a map", "services:\n  web:\n    image: nginx\n    healthcheck:\n      test: {a: b}\n"],
  ["command is a map", "services:\n  web:\n    image: nginx\n    command: {a: b}\n"],
  ["mem_limit is a map", "services:\n  web:\n    image: nginx\n    mem_limit: {a: b}\n"],
  ["mem_limit is nonsense", "services:\n  web:\n    image: nginx\n    mem_limit: lots\n"],
  ["cpus is nonsense", "services:\n  web:\n    image: nginx\n    cpus: some\n"],
  ["a long-form port with no target", "services:\n  web:\n    image: nginx\n    ports:\n      - published: 80\n"],
  ["a long-form volume with no target", "services:\n  web:\n    image: nginx\n    volumes:\n      - type: volume\n"],
  ["top-level volumes is a list", "services:\n  web:\n    image: nginx\nvolumes:\n  - data\n"],
  ["an empty service name", 'services:\n  "":\n    image: nginx\n'],
  ["extremely nested nonsense", "services:\n  web:\n    image: nginx\n    deploy:\n      resources:\n        limits: [1, 2, 3]\n"],
  ["a numeric image", "services:\n  web:\n    image: 12345\n"],
  ["duplicate-looking keys in environment map", "services:\n  web:\n    image: nginx\n    environment:\n      A: null\n      B: {}\n      C: [1]\n"],
];

for (const [label, input] of hostile) {
  try {
    const result = analyzeCompose(input);
    const usable = !!result.verdict && typeof result.verdict.ok === "boolean";
    check(`no throw  ${label}`, usable, "returned without a usable verdict");
    const parsed = parses(result);
    check(`parses   ${label}`, parsed.ok, parsed.reason);
  } catch (err) {
    check(
      `no throw  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
}

// A YAML syntax error should come back as the parser's verdict with a position,
// not as a generic failure, because the line number is the whole product here.
const broken = analyzeCompose("services:\n  web:\n\timage: nginx\n");
check(
  "a YAML syntax error reports a line",
  !broken.verdict.ok && typeof broken.verdict.line === "number",
  `verdict was ${JSON.stringify(broken.verdict)}`,
);

// --- no drift: a null entry does not change the answer ------------------------------------------
//
// The contract harness's second rule. Dropping a null must give the same result
// as an input that never had one, or the skip is quietly changing a count.

const withNull = analyzeCompose(`services:
  web:
    image: nginx:1.25
    ports:
      -
      - "80"
`);
const withoutNull = analyzeCompose(`services:
  web:
    image: nginx:1.25
    ports:
      - "80"
`);
check(
  "a null port entry gives the same result as no null entry",
  JSON.stringify(withNull) === JSON.stringify(withoutNull),
  "the null entry moved the answer",
);

// --- house style ---------------------------------------------------------------------------------

console.log("\nhouse style");

const allText = JSON.stringify(main) + JSON.stringify(portForms) + JSON.stringify(shared);
check(
  "no em dash or en dash in any emitted string",
  !/[–—]/.test(allText) && !/&[mn]dash;/.test(allText),
  "a dash character reached the output copy",
);
check(
  "no space before a comma",
  !/ ,/.test(allText),
  "a space precedes a comma somewhere in the output copy",
);
check(
  "every finding carries a fix and a detail",
  main.findings.every((f) => f.fix.length > 20 && f.detail.length > 20),
);
check(
  "every finding id is namespaced",
  main.findings.every((f) => f.id.startsWith("COMPOSE_")),
);

// --- result ------------------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} compose checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
