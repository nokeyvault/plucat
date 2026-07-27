// docker-compose.yml to Kubernetes manifests.
//
// kompose does this on a laptop and nothing equivalent runs in a browser,
// which is the reason this page exists. The conversion itself is mechanical.
// What is not mechanical, and what a converter that stays quiet turns into a
// production incident, is the set of Compose features whose closest Kubernetes
// spelling means something different or does not exist at all:
//
//  - `depends_on` has no equivalent. None. Compose starts containers in order
//    and, with a condition, waits for a healthcheck. Kubernetes starts every
//    pod at once and expects the application to cope. This is the single most
//    misunderstood part of the migration, so it is reported loudly rather than
//    dropped.
//  - A host bind mount (`./html:/usr/share/nginx/html`) has no cluster
//    equivalent. A named volume becomes a PVC; a bind mount becomes nothing.
//    Emitting a hostPath would be a lie that also fails on a second node, so
//    the mount is reported and left out.
//  - `command` and `entrypoint` invert. Compose `command` overrides the image
//    CMD, Kubernetes `command` overrides the ENTRYPOINT. So Compose `command`
//    maps to Kubernetes `args`, which is the same inversion docker-run.ts
//    documents, and nearly every converter gets it the wrong way round.
//  - `mem_limit: 512m` is 512 mebibytes to Compose and half a byte to
//    Kubernetes, because `m` is mega in one and milli in the other. Converted
//    here, not copied.
//  - `ports: "8080:80"` maps a host port and a cluster has no host to map to.
//    A NodePort cannot be 8080 either, so the honest answer is port-forward.
//  - `networks` are close to meaningless: Kubernetes has one flat pod network
//    and isolation is a NetworkPolicy, which is a deliberate separate object.
//
// Environment values that look like credentials become a `secretKeyRef` and no
// Secret object is generated. That is the same call the YAML generator and the
// docker run converter make, and it is written up in the engine README: the
// step worth refusing to smooth is the one that writes the value into a file.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseYaml } from "./yaml-lint";
import { tokenize } from "./docker-run";

// --- shape guards ------------------------------------------------------------
//
// Every one of these exists because a Compose file is full of fields that are
// legally either a scalar, a list or a map, and because a bare `- ` is valid
// YAML that parses to null. Guarding a list with Array.isArray and then
// trusting its elements is the bug that keeps shipping, so nothing below reads
// a field off an element without checking the element first.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** A field that may be one scalar, a list of scalars, or something unusable. */
const scalarList = (value: unknown): string[] => {
  if (isScalar(value)) return [String(value)];
  if (Array.isArray(value)) return value.filter(isScalar).map(String);
  return [];
};

const text = (value: unknown): string | undefined =>
  isScalar(value) ? String(value) : undefined;

const truthy = (value: unknown): boolean =>
  value === true || value === "true" || value === "yes" || value === 1;

// --- naming ------------------------------------------------------------------

/** Kubernetes object names are DNS-1123 subdomains. Compose names are not. */
const dnsName = (raw: string): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 63);
  return cleaned || "app";
};

/**
 * Service port names are IANA_SVC_NAMEs, not DNS names: 15 characters, at
 * least one letter, no two adjacent hyphens. A Service with more than one port
 * requires them, which is a validation error people meet only after the file
 * already looked finished.
 */
const portName = (protocol: string, port: number): string =>
  `${protocol.toLowerCase()}-${port}`.slice(0, 15);

// --- YAML emission -----------------------------------------------------------

const yamlString = (value: string): string => {
  if (value === "") return '""';
  if (/^[A-Za-z0-9_./-]+$/.test(value) && !/^[0-9.]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
};

const yamlList = (values: string[]): string =>
  `[${values
    .map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`)
    .join(", ")}]`;

/**
 * ConfigMap data is map[string]string, so every value is quoted with no
 * exceptions. An unquoted `8080` or `true` is rejected by the API server with
 * a Go unmarshalling error that never names the key, and deciding case by case
 * which values already look like strings is how that error gets shipped.
 */
const configValue = (value: string): string => {
  if (value === "") return '""';
  if (value.includes("\n")) {
    const chomp = value.endsWith("\n") ? "|" : "|-";
    const body = value
      .replace(/\n$/, "")
      .split("\n")
      .map((line) => `    ${line}`)
      .join("\n");
    return `${chomp}\n${body}`;
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\t/g, "\\t")}"`;
};

// --- units -------------------------------------------------------------------

/**
 * Compose byte suffixes are 1024-based: b, k/kb, m/mb, g/gb, case-insensitive.
 * Converting rather than copying is the whole point: `512m` in a Compose file
 * and `512m` in a manifest are eleven orders of magnitude apart.
 */
const composeBytes = (raw: string): string | null => {
  const trimmed = raw.trim();
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*([bkmg])(?:b|i|ib)?$/i.exec(trimmed);
  if (!m) {
    return /^[0-9]+$/.test(trimmed) ? trimmed : null;
  }
  const suffix: Record<string, string> = { b: "", k: "Ki", m: "Mi", g: "Gi" };
  return `${m[1]}${suffix[m[2].toLowerCase()]}`;
};

/** Compose `cpus: 0.5` is a fraction of a core. Kubernetes wants millicores. */
const composeCpus = (raw: string): string | null => {
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) return null;
  return `${Math.round(value * 1000)}m`;
};

/**
 * Compose durations are Go durations and may be compound: `1m30s`, `100ms`,
 * `2h`. A bare number is seconds. Returns seconds.
 */
const parseDuration = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (raw === "") return null;
  if (/^[0-9]+(\.[0-9]+)?$/.test(raw)) return Number(raw);
  if (!/^(?:[0-9]+(?:\.[0-9]+)?(?:us|ms|s|m|h))+$/.test(raw)) return null;

  const factor: Record<string, number> = { us: 0.000001, ms: 0.001, s: 1, m: 60, h: 3600 };
  let total = 0;
  for (const part of raw.matchAll(/([0-9]+(?:\.[0-9]+)?)(us|ms|s|m|h)/g)) {
    total += Number(part[1]) * factor[part[2]];
  }
  return total;
};

const seconds = (value: number): number => Math.max(1, Math.round(value));

// --- credential classification ------------------------------------------------
//
// Deliberately the same judgement as env-configmap.ts, which is the file that
// owns this question on this site. Keep the two in step: a value moved to a
// Secret by one tool and left in a ConfigMap by the other is worse than either
// answer on its own.

const SECRET_KEY_PATTERNS: RegExp[] = [
  /(^|_)(PASSWORD|PASSWD|PWD)($|_)/i,
  /(^|_)SECRET($|_)|SECRET_KEY|CLIENT_SECRET/i,
  /(^|_)(TOKEN|APIKEY|API_KEY|ACCESS_KEY|SECRET_ACCESS_KEY)($|_)/i,
  /PRIVATE_KEY|_PEM$|(^|_)CREDENTIALS?($|_)/i,
  /(^|_)(DSN|DATABASE_URL|DB_URL|CONNECTION_STRING)($|_)/i,
  /(^|_)SALT($|_)|(^|_)PASSPHRASE($|_)/i,
];

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^(AKIA|ASIA)[0-9A-Z]{16}$/,
  /^gh[pousr]_[A-Za-z0-9]{16,}$/,
  /^xox[baprs]-[A-Za-z0-9-]+$/,
  /^(postgres|postgresql|mysql|mongodb(\+srv)?|redis|rediss|amqp):\/\/[^\s]*:[^\s]*@/,
];

const looksSecret = (key: string, value: string): boolean => {
  if (SECRET_VALUE_PATTERNS.some((p) => p.test(value))) return true;
  if (/PUBLIC/i.test(key)) return false;
  if (!SECRET_KEY_PATTERNS.some((p) => p.test(key))) return false;
  // A placeholder is not a credential, and .env.example files are full of them.
  if (value === "" || /^(changeme|xxx+|your[-_]|<.*>|\$\{.*\})$/i.test(value)) return false;
  return true;
};

/** What envFrom accepts. Anything else is skipped without failing the pod. */
const VALID_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// --- ports --------------------------------------------------------------------

interface PortSpec {
  containerPort: number;
  hostPort?: number;
  hostIp?: string;
  protocol: "TCP" | "UDP";
  raw: string;
}

const portNumber = (raw: string): number | null => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : null;
};

/**
 * Compose short port syntax: `3000`, `8080:80`, `127.0.0.1:8001:8001`,
 * `[::1]:8080:80`, `6060:6060/udp`, and ranges, which have no single-field
 * equivalent and are refused rather than half-translated.
 */
const parseShortPort = (raw: string): PortSpec | { error: string } => {
  const [body, proto] = raw.split("/");
  const protocol: "TCP" | "UDP" = (proto ?? "tcp").toLowerCase() === "udp" ? "UDP" : "TCP";

  // An IPv6 host address contains colons that are not separators.
  let rest = body;
  let hostIp: string | undefined;
  const bracketed = /^\[([^\]]*)\]:/.exec(rest);
  if (bracketed) {
    hostIp = bracketed[1];
    rest = rest.slice(bracketed[0].length);
  }

  const parts = rest.split(":");
  if (parts.some((p) => /^[0-9]+-[0-9]+$/.test(p))) {
    return { error: "range" };
  }

  if (parts.length === 1) {
    const container = portNumber(parts[0]);
    return container === null
      ? { error: "unreadable" }
      : { containerPort: container, hostIp, protocol, raw };
  }
  if (parts.length === 2) {
    const container = portNumber(parts[1]);
    if (container === null) return { error: "unreadable" };
    return {
      containerPort: container,
      hostPort: portNumber(parts[0]) ?? undefined,
      hostIp,
      protocol,
      raw,
    };
  }
  if (parts.length === 3 && hostIp === undefined) {
    const container = portNumber(parts[2]);
    if (container === null) return { error: "unreadable" };
    return {
      containerPort: container,
      hostPort: portNumber(parts[1]) ?? undefined,
      hostIp: parts[0],
      protocol,
      raw,
    };
  }
  return { error: "unreadable" };
};

// --- volumes --------------------------------------------------------------------

interface VolumeSpec {
  kind: "named" | "bind" | "anonymous" | "tmpfs";
  source?: string;
  mountPath: string;
  readOnly: boolean;
  raw: string;
}

const isPathSource = (source: string): boolean =>
  source.startsWith("/") ||
  source.startsWith(".") ||
  source.startsWith("~") ||
  source.startsWith("$") ||
  /^[A-Za-z]:[\\/]/.test(source);

/** Compose short volume syntax: `TARGET`, `SOURCE:TARGET`, `SOURCE:TARGET:ro`. */
const parseShortVolume = (raw: string): VolumeSpec | null => {
  // A Windows source path carries a colon that is not a separator. Lift the
  // drive prefix out before splitting rather than writing a lookahead: the
  // obvious lookahead also matches the separator in `/data:/mnt`.
  let work = raw;
  let drive = "";
  const windows = /^([A-Za-z]:[\\/])/.exec(work);
  if (windows) {
    drive = windows[1];
    work = work.slice(drive.length);
  }

  const parts = work.split(":");
  if (drive) parts[0] = drive + parts[0];

  if (parts.length === 1) {
    return parts[0].startsWith("/")
      ? { kind: "anonymous", mountPath: parts[0], readOnly: false, raw }
      : null;
  }

  const source = parts[0];
  const mountPath = parts[1];
  if (!mountPath.startsWith("/")) return null;
  const options = parts.slice(2).join(",");

  return {
    kind: isPathSource(source) ? "bind" : "named",
    source,
    mountPath,
    readOnly: /(^|,)ro(,|$)/.test(options),
    raw,
  };
};

const parseLongVolume = (entry: Record<string, unknown>): VolumeSpec | null => {
  const target = text(entry.target);
  if (!target) return null;
  const declared = (text(entry.type) ?? "").toLowerCase();
  const source = text(entry.source);
  const kind: VolumeSpec["kind"] =
    declared === "bind"
      ? "bind"
      : declared === "tmpfs"
        ? "tmpfs"
        : declared === "volume"
          ? source
            ? "named"
            : "anonymous"
          : source
            ? isPathSource(source)
              ? "bind"
              : "named"
            : "anonymous";

  return {
    kind,
    source,
    mountPath: target,
    readOnly: truthy(entry.read_only),
    raw: `${source ?? ""}${source ? ":" : ""}${target}`,
  };
};

// --- healthcheck ------------------------------------------------------------------

interface ProbeSpec {
  command: string[];
  periodSeconds: number;
  timeoutSeconds?: number;
  failureThreshold?: number;
  startPeriodSeconds?: number;
}

/**
 * Compose `test` is a string, or a list whose first element is CMD, CMD-SHELL
 * or NONE. The shell form is the one that needs care: `sh -c` has to be made
 * explicit, because a Kubernetes exec probe runs argv directly with no shell,
 * so a copied `curl -f http://x | grep ok` would look right and never work.
 */
const probeCommand = (value: unknown): { command: string[] } | "disabled" | null => {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === "NONE") return "disabled";
    return { command: ["sh", "-c", trimmed] };
  }
  if (!Array.isArray(value)) return null;
  const parts = value.filter(isScalar).map(String);
  if (parts.length === 0) return null;
  if (parts[0] === "NONE") return "disabled";
  if (parts[0] === "CMD") {
    return parts.length > 1 ? { command: parts.slice(1) } : null;
  }
  if (parts[0] === "CMD-SHELL") {
    const script = parts.slice(1).join(" ").trim();
    return script === "" ? null : { command: ["sh", "-c", script] };
  }
  // Not a form the spec allows, but treating it as argv is closer to the
  // intent than dropping it, and the probe is visible in the output either way.
  return { command: parts };
};

// --- source attribution --------------------------------------------------------

/**
 * Line of each service key in the source, so a finding can point at it. The
 * parse tree carries no positions, and re-parsing with a position-aware loader
 * to attribute a warning is more machinery than the answer is worth.
 */
const serviceLines = (src: string, names: string[]): Map<string, number> => {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const found = new Map<string, number>();
  let inServices = false;
  let indent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^services:\s*(#.*)?$/.test(line)) {
      inServices = true;
      continue;
    }
    if (!inServices) continue;
    if (/^\S/.test(line)) {
      inServices = false;
      continue;
    }
    const m = /^(\s+)(["']?)([A-Za-z0-9_.-]+)\2:\s*(#.*)?$/.exec(line);
    if (!m) continue;
    if (indent === -1) indent = m[1].length;
    if (m[1].length !== indent) continue;
    if (names.includes(m[3]) && !found.has(m[3])) found.set(m[3], i + 1);
  }
  return found;
};

// --- per-service plan ------------------------------------------------------------

interface EnvVar {
  key: string;
  /** null means Compose would take the value from the shell it ran in. */
  value: string | null;
  secret: boolean;
}

interface ServicePlan {
  key: string;
  name: string;
  line?: number;
  image: string;
  ports: PortSpec[];
  env: EnvVar[];
  volumes: VolumeSpec[];
  yaml: string[];
}

// --- entry point --------------------------------------------------------------

export const analyzeCompose = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste a docker-compose.yml. Every service becomes a Deployment, and everything that does not translate is listed rather than dropped.",
      },
      findings: [],
    };
  }

  const parsed = parseYaml(src);
  if (!parsed.verdict.ok) return { verdict: parsed.verdict, findings: [] };

  const document = parsed.documents.find((d) => d !== null && d !== undefined);
  if (!isRecord(document)) {
    return {
      verdict: {
        ok: false,
        title: "This is not a Compose file",
        detail:
          Array.isArray(document)
            ? "The top level of the file is a list. A Compose file is a mapping with a `services:` key at the top level."
            : "The file parses as YAML but the top level is not a mapping, so there is no `services:` key to read.",
      },
      findings: [],
    };
  }

  const services = document.services;
  if (!isRecord(services)) {
    return {
      verdict: {
        ok: false,
        title: services === undefined ? "No services in this file" : "`services` is not a mapping",
        detail:
          services === undefined
            ? "A Compose file needs a top-level `services:` key whose children are the service names. Nothing else in the file describes a workload."
            : "`services:` must be a mapping of service name to definition. A list of names carries no image, no ports and nothing to convert.",
      },
      findings: [],
    };
  }

  const names = Object.keys(services);
  if (names.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No services in this file",
        detail: "`services:` is present but empty, so there is nothing to convert.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines = serviceLines(src, names);
  const add = (finding: Finding) => findings.push(finding);

  // Findings that would otherwise repeat once per service are collected and
  // emitted once with the service list. A six-service Compose file would
  // otherwise produce six identical depends_on cards, which buries the ones
  // that differ.
  const dependsPlain: string[] = [];
  const dependsCondition: string[] = [];
  const bindMounts: string[] = [];
  const envFiles: string[] = [];
  const networkNames = new Set<string>();
  const noPorts: string[] = [];
  const noUser: string[] = [];
  const buildOnly: string[] = [];
  const invalidEnvNames: string[] = [];
  const interpolated: string[] = [];
  const routingLabels: string[] = [];
  const usedNamedVolumes = new Map<string, string[]>();

  // --- top-level fields ----------------------------------------------------

  if (document.version !== undefined) {
    add({
      id: "COMPOSE_VERSION_OBSOLETE",
      severity: "info",
      lens: "validity",
      title: "`version:` is obsolete and was ignored",
      resource: "version",
      detail:
        "The Compose Specification dropped the top-level version field, and Compose v2 prints a warning about it. It never described a Kubernetes API version and nothing here reads it.",
      fix: "Delete the line. It changes nothing in Compose either.",
    });
  }

  for (const key of ["configs", "secrets"] as const) {
    if (document[key] !== undefined) {
      add({
        id: "COMPOSE_TOP_LEVEL_SECRETS",
        severity: "medium",
        lens: "security",
        title: `Top-level \`${key}:\` was not converted`,
        resource: key,
        detail:
          "Compose reads these from files on the machine running it, and this tool has only the YAML you pasted. The Kubernetes equivalent is a ConfigMap or a Secret mounted as a volume, which is a different object with a different lifecycle.",
        fix:
          key === "secrets"
            ? "Create the Secret out of band with `kubectl create secret generic ... --from-file=...`, then mount it. Do not paste the file contents into a manifest."
            : "Create a ConfigMap with `--from-file=` and mount it at the same path.",
      });
    }
  }

  const declaredVolumes = isRecord(document.volumes) ? document.volumes : {};
  const externalVolumes = new Set<string>();
  for (const [declared, definition] of Object.entries(declaredVolumes)) {
    if (isRecord(definition) && truthy(definition.external)) externalVolumes.add(declared);
  }

  // --- services ------------------------------------------------------------

  const plans: ServicePlan[] = [];

  for (const key of names) {
    const definition = services[key];
    if (!isRecord(definition)) {
      add({
        id: "COMPOSE_SERVICE_UNREADABLE",
        severity: "high",
        lens: "validity",
        title: `Service \`${key}\` has no definition`,
        resource: key,
        line: lines.get(key),
        detail:
          definition === null || definition === undefined
            ? "The key is there and the body is empty, so there is no image and nothing to build a pod spec from. Compose rejects this too."
            : "A service definition must be a mapping. This one is a single value, so there is nothing to read fields off.",
        fix: "Give the service at least an `image:`, or delete the key.",
      });
      continue;
    }

    const name = dnsName(key);
    const line = lines.get(key);
    const yaml: string[] = [];
    const push = (row: string) => yaml.push(row);

    if (name !== key) {
      add({
        id: "COMPOSE_NAME_NOT_DNS",
        severity: "medium",
        lens: "validity",
        title: `Service \`${key}\` was renamed to \`${name}\``,
        resource: key,
        line,
        detail:
          "Kubernetes object names are DNS-1123 subdomains: lowercase letters, digits, `-` and `.`, starting and ending with an alphanumeric. Compose allows underscores and uppercase, and both are common in service names.",
        fix: `This name also becomes the DNS name other pods use, so anything hard-coding \`${key}\` as a hostname has to change to \`${name}\`.`,
      });
    }

    // --- image ------------------------------------------------------------
    let image = text(definition.image) ?? "";
    if (image === "") {
      buildOnly.push(key);
      image = `REPLACE-ME/${name}:TAG`;
    }

    if (definition.build !== undefined) {
      add({
        id: "COMPOSE_BUILD",
        severity: "high",
        lens: "validity",
        title: `\`build:\` on ${key} has no equivalent`,
        resource: key,
        line,
        detail:
          "Compose builds an image from a Dockerfile as part of bringing the stack up. Kubernetes never builds anything: it pulls an image that already exists in a registry a node can reach.",
        fix: `Build and push first, then set the image to the pushed reference. \`docker build -t registry/${name}:v1 . && docker push registry/${name}:v1\`.`,
      });
    }

    const tagless = !image.includes("@") && !(image.split("/").pop() ?? "").includes(":");
    const tag = image.includes("@")
      ? "digest"
      : tagless
        ? "latest"
        : image.split(":").pop();
    if ((tag === "latest" || tagless) && definition.image !== undefined) {
      add({
        id: "COMPOSE_IMAGE_LATEST",
        severity: "high",
        lens: "reliability",
        title: tagless
          ? `${key} has no image tag, so it is :latest`
          : `${key} is pinned to :latest`,
        resource: image,
        line,
        detail:
          "With :latest the default imagePullPolicy becomes Always, so every pod restart can pull a different image. Two replicas of one Deployment can end up on different builds, and a rollback has nothing to roll back to.",
        fix: "Pin a tag, or a digest: `image@sha256:...` is the only form that is actually immutable.",
      });
    }

    if (definition.container_name !== undefined) {
      add({
        id: "COMPOSE_CONTAINER_NAME",
        severity: "low",
        lens: "validity",
        title: `\`container_name\` on ${key} was not used`,
        resource: key,
        line,
        detail:
          "A Deployment names its pods itself, appending a replica set hash and a random suffix, and it has to: two replicas cannot share a name. Fixing the name would also cap the workload at one replica.",
        fix: `Address the workload through the Service name \`${name}\` instead. That is the stable name, and it is what other pods should use.`,
      });
    }

    // --- command and entrypoint --------------------------------------------
    // The inversion. Compose `command` overrides the image CMD, and in
    // Kubernetes the field that overrides CMD is `args`. Compose `entrypoint`
    // overrides ENTRYPOINT, which is Kubernetes `command`.
    const commandWords =
      typeof definition.command === "string"
        ? tokenize(definition.command)
        : scalarList(definition.command);
    const entrypointWords =
      typeof definition.entrypoint === "string"
        ? tokenize(definition.entrypoint)
        : scalarList(definition.entrypoint);

    if (commandWords.length > 0 || entrypointWords.length > 0) {
      add({
        id: "COMPOSE_COMMAND_INVERTS",
        severity: "info",
        lens: "validity",
        title: `${key}: Compose \`command\` became Kubernetes \`args\``,
        resource: key,
        line,
        detail:
          "The two fields swap meaning. Compose `command` replaces the image CMD and leaves the ENTRYPOINT in place, and the Kubernetes field that replaces CMD is `args`. Kubernetes `command` replaces the ENTRYPOINT, so copying the name across discards the entrypoint the image was built around.",
        fix: "Nothing to change here. This is the distinction worth holding on to when hand-editing the result, because the failure it causes is a container that exits immediately or cannot find a binary that is definitely present.",
      });
    }

    // --- environment --------------------------------------------------------
    const env: EnvVar[] = [];
    const readEnv = (envKey: string, envValue: string | null) => {
      const resolved = envValue ?? "";
      env.push({ key: envKey, value: envValue, secret: looksSecret(envKey, resolved) });
      if (!VALID_ENV_NAME.test(envKey)) invalidEnvNames.push(`${key}: ${envKey}`);
      if (/\$\{[^}]+\}/.test(resolved)) interpolated.push(`${key}: ${envKey}`);
    };

    if (Array.isArray(definition.environment)) {
      for (const entry of definition.environment) {
        if (!isScalar(entry)) continue;
        const raw = String(entry);
        const eq = raw.indexOf("=");
        if (eq === -1) readEnv(raw, null);
        else readEnv(raw.slice(0, eq), raw.slice(eq + 1));
      }
    } else if (isRecord(definition.environment)) {
      for (const [envKey, envValue] of Object.entries(definition.environment)) {
        if (envValue === null || envValue === undefined) readEnv(envKey, null);
        else if (isScalar(envValue)) readEnv(envKey, String(envValue));
      }
    }

    const passthrough = env.filter((e) => e.value === null);
    if (passthrough.length > 0) {
      add({
        id: "COMPOSE_ENV_PASSTHROUGH",
        severity: "high",
        lens: "validity",
        title:
          passthrough.length === 1
            ? `${passthrough[0].key} on ${key} takes its value from your shell`
            : `${passthrough.length} variables on ${key} take their values from your shell`,
        resource: key,
        line,
        detail:
          "A bare name in `environment:` copies the variable out of the environment Compose was run in. There is no such environment for a pod, and this tool cannot see yours. They are emitted with an empty value so they are visible rather than silently absent.",
        fix: "Set the value explicitly, or point it at a ConfigMap or Secret key with `valueFrom`.",
        evidence: passthrough.map((e) => e.key).join("\n"),
      });
    }

    for (const file of scalarList(definition.env_file)) {
      envFiles.push(`${key}: ${file}`);
    }
    if (Array.isArray(definition.env_file)) {
      for (const entry of definition.env_file) {
        if (isRecord(entry) && text(entry.path)) envFiles.push(`${key}: ${text(entry.path)}`);
      }
    }

    const secretEnv = env.filter((e) => e.secret);
    if (secretEnv.length > 0) {
      add({
        id: "COMPOSE_ENV_SECRET",
        severity: "critical",
        lens: "security",
        title: `${secretEnv.length} value${secretEnv.length === 1 ? "" : "s"} on ${key} look${secretEnv.length === 1 ? "s" : ""} like a credential`,
        resource: secretEnv.map((e) => e.key).join(", "),
        line,
        detail:
          "In a Compose file on your laptop the value is one file. In a manifest it is in git, in every clone and in every CI cache. These became a `secretKeyRef` and no Secret object was generated, deliberately: writing the value into a file is the step worth not automating.",
        fix: `Create it out of band: \`kubectl create secret generic ${name}-secrets --from-literal=${secretEnv[0].key}=...\`, or use Sealed Secrets, the External Secrets Operator or SOPS so what lands in git is already encrypted.`,
        evidence: secretEnv.map((e) => `${e.key}=...`).join("\n"),
      });
    }

    // --- ports ---------------------------------------------------------------
    const ports: PortSpec[] = [];
    const rawPorts = Array.isArray(definition.ports)
      ? definition.ports
      : isScalar(definition.ports)
        ? [definition.ports]
        : [];

    for (const entry of rawPorts) {
      if (isScalar(entry)) {
        const result = parseShortPort(String(entry));
        if ("error" in result) {
          add({
            id: "COMPOSE_PORT_UNREADABLE",
            severity: "medium",
            lens: "validity",
            title: `Could not convert \`${String(entry)}\` on ${key}`,
            resource: key,
            line,
            detail:
              result.error === "range"
                ? "A port range has no equivalent field. A Service lists its ports one at a time, and so does a container."
                : "That is not a port mapping this tool recognises. Compose accepts `PORT`, `HOST:CONTAINER`, `IP:HOST:CONTAINER` and an optional `/udp`.",
            fix: "List the ports individually, then re-run.",
          });
          continue;
        }
        ports.push(result);
        continue;
      }
      if (!isRecord(entry)) continue;

      const target = text(entry.target);
      const container = target === undefined ? null : portNumber(target);
      if (container === null) {
        add({
          id: "COMPOSE_PORT_UNREADABLE",
          severity: "medium",
          lens: "validity",
          title: `A long-form port entry on ${key} has no usable \`target\``,
          resource: key,
          line,
          detail:
            "In the long syntax `target` is the container port and it is the only required field. A range or a missing value leaves nothing to put on the container.",
          fix: "Set `target:` to a single port number.",
        });
        continue;
      }
      const published = text(entry.published);
      ports.push({
        containerPort: container,
        hostPort: published === undefined ? undefined : (portNumber(published) ?? undefined),
        hostIp: text(entry.host_ip),
        protocol: (text(entry.protocol) ?? "tcp").toLowerCase() === "udp" ? "UDP" : "TCP",
        raw: `${published ?? ""}${published ? ":" : ""}${container}`,
      });
    }

    for (const exposed of scalarList(definition.expose)) {
      const value = portNumber(String(exposed).split("/")[0]);
      if (value === null) continue;
      if (ports.some((p) => p.containerPort === value)) continue;
      ports.push({ containerPort: value, protocol: "TCP", raw: String(exposed) });
    }

    const mapped = ports.filter(
      (p) => p.hostPort !== undefined && p.hostPort !== p.containerPort,
    );
    if (mapped.length > 0) {
      add({
        id: "COMPOSE_HOST_PORT",
        severity: "high",
        lens: "reliability",
        title: `${key} publishes ${mapped.map((p) => p.raw).join(", ")}, and there is no host port in Kubernetes`,
        resource: `Service/${name}`,
        line,
        detail: `A published port maps a port on the machine running Compose, and a cluster has no such machine. The Service below gives the pods a stable name and address inside the cluster; getting to it from outside is a separate decision. A NodePort cannot be ${mapped[0].hostPort} either, because the range is 30000 to 32767 unless the API server was started with a different one.`,
        fix: `For local access use \`kubectl port-forward svc/${name} ${mapped[0].hostPort}:${mapped[0].containerPort}\`, which is the true equivalent of what the mapping did. For real traffic use an Ingress or a LoadBalancer Service.`,
      });
    }

    const loopback = ports.filter((p) => p.hostIp && /^(127\.|::1$|localhost$)/.test(p.hostIp));
    if (loopback.length > 0) {
      add({
        id: "COMPOSE_LOCALHOST_BIND",
        severity: "medium",
        lens: "security",
        title: `${key} bound ${loopback[0].raw} to localhost, the Service does not`,
        resource: `Service/${name}`,
        line,
        detail:
          "Binding to the loopback address was the access control. A ClusterIP Service is reachable from every pod in the cluster, in every namespace, by default.",
        fix: "Add a NetworkPolicy admitting only the workloads that should reach it. Cluster networking is flat until one exists.",
      });
    }

    if (ports.length === 0) noPorts.push(key);

    // --- volumes ------------------------------------------------------------
    const volumes: VolumeSpec[] = [];
    const rawVolumes = Array.isArray(definition.volumes)
      ? definition.volumes
      : typeof definition.volumes === "string"
        ? [definition.volumes]
        : [];

    for (const entry of rawVolumes) {
      const volume = isScalar(entry)
        ? parseShortVolume(String(entry))
        : isRecord(entry)
          ? parseLongVolume(entry)
          : null;
      if (!volume) continue;
      if (volume.kind === "bind") {
        bindMounts.push(`${key}: ${volume.raw}`);
        continue;
      }
      if (volume.kind === "named" && volume.source) {
        usedNamedVolumes.set(volume.source, [
          ...(usedNamedVolumes.get(volume.source) ?? []),
          key,
        ]);
        if (!(volume.source in declaredVolumes)) {
          add({
            id: "COMPOSE_VOLUME_UNDECLARED",
            severity: "medium",
            lens: "validity",
            title: `Named volume \`${volume.source}\` is not declared`,
            resource: key,
            line,
            detail:
              "A named volume has to appear under the top-level `volumes:` key. Compose refuses the file without it, so this is a problem before it is a conversion problem.",
            fix: `Add \`${volume.source}:\` under the top-level \`volumes:\`. A PersistentVolumeClaim is generated for it below either way.`,
          });
        }
      }
      volumes.push(volume);
    }

    if (definition.volumes_from !== undefined) {
      add({
        id: "COMPOSE_VOLUMES_FROM",
        severity: "medium",
        lens: "validity",
        title: `\`volumes_from\` on ${key} has no equivalent`,
        resource: key,
        line,
        detail:
          "It reuses another container's mounts, which only makes sense when both containers are on one machine. Two pods do not share a mount namespace, and two pods on different nodes do not share storage at all.",
        fix: "Put both containers in the same pod and mount the same volume in each, or give each its own claim.",
      });
    }

    // --- resources ------------------------------------------------------------
    const deploy = isRecord(definition.deploy) ? definition.deploy : {};
    const deployResources = isRecord(deploy.resources) ? deploy.resources : {};
    const deployLimits = isRecord(deployResources.limits) ? deployResources.limits : {};
    const deployReservations = isRecord(deployResources.reservations)
      ? deployResources.reservations
      : {};

    let memLimit: string | undefined;
    let memRequest: string | undefined;
    let cpuLimit: string | undefined;
    let cpuRequest: string | undefined;

    const readMemory = (raw: string | undefined, field: string): string | undefined => {
      if (raw === undefined) return undefined;
      const converted = composeBytes(raw);
      if (!converted) {
        add({
          id: "COMPOSE_MEMORY_UNREADABLE",
          severity: "medium",
          lens: "validity",
          title: `Could not read \`${field}: ${raw}\` on ${key}`,
          resource: key,
          line,
          detail:
            "Compose accepts a number of bytes with an optional b, k, m or g suffix. Nothing was written to the manifest for this field.",
          fix: "Set the memory value by hand in the output.",
        });
        return undefined;
      }
      // The trap this tool exists for. Compose reads `m` as mebibytes and
      // Kubernetes reads it as milli, so a copied value asks for half a byte.
      if (/^[0-9.]+\s*[bkmgBKMG]$/.test(raw.trim())) {
        add({
          id: "COMPOSE_MEMORY_SUFFIX",
          severity: "critical",
          lens: "reliability",
          title: `${field}: ${raw} on ${key} becomes ${converted}, not ${raw}`,
          resource: `${key}.resources.${field.includes("reserv") ? "requests" : "limits"}.memory`,
          line,
          detail:
            "Compose byte suffixes are 1024-based: `m` is mebibytes. In a Kubernetes quantity `m` is milli, one thousandth. Copied across as written, `memory: 512m` asks for half a byte, the API server accepts it without complaint, and the container is OOMKilled on its first allocation with nothing useful in the events.",
          fix: `Use \`${converted}\`, which is what the Compose value actually meant.`,
          evidence: `compose: ${field}: ${raw}   ->   kubernetes: memory: ${converted}`,
        });
      }
      return converted;
    };

    memLimit = readMemory(text(definition.mem_limit) ?? text(deployLimits.memory), "mem_limit");
    memRequest = readMemory(
      text(definition.mem_reservation) ?? text(deployReservations.memory),
      "mem_reservation",
    );

    const cpuRaw = text(definition.cpus) ?? text(deployLimits.cpus);
    if (cpuRaw !== undefined) {
      cpuLimit = composeCpus(cpuRaw) ?? undefined;
      if (!cpuLimit) {
        add({
          id: "COMPOSE_CPUS_UNREADABLE",
          severity: "medium",
          lens: "validity",
          title: `Could not read \`cpus: ${cpuRaw}\` on ${key}`,
          resource: key,
          line,
          detail: "`cpus` takes a decimal number of cores, for example 0.5 or 1.5.",
          fix: "Set the CPU value by hand in the output.",
        });
      }
    }
    const cpuReservation = text(deployReservations.cpus);
    if (cpuReservation !== undefined) cpuRequest = composeCpus(cpuReservation) ?? undefined;

    if (definition.cpu_shares !== undefined) {
      add({
        id: "COMPOSE_CPU_SHARES",
        severity: "low",
        lens: "reliability",
        title: `\`cpu_shares\` on ${key} is not a CPU request`,
        resource: key,
        line,
        detail:
          "cpu_shares is a relative weight applied only when the CPU is contended, and it reserves nothing. A Kubernetes CPU request is a reservation the scheduler subtracts from the node before placing anything else.",
        fix: "Set `resources.requests.cpu` to the cores the process actually needs, measured rather than guessed.",
      });
    }

    // --- restart --------------------------------------------------------------
    const restart = text(definition.restart) ?? text(isRecord(deploy.restart_policy) ? deploy.restart_policy.condition : undefined);
    if (restart === "no" || restart === "none") {
      add({
        id: "COMPOSE_RESTART_NO",
        severity: "high",
        lens: "validity",
        title: `\`restart: "no"\` on ${key} cannot be expressed by a Deployment`,
        resource: key,
        line,
        detail:
          "A Deployment's pod template is required to use restartPolicy: Always, and the API server rejects anything else. A container meant to run once and stop is a Job, which is the object that carries OnFailure and Never.",
        fix: "Change `kind` to Job for this one, set restartPolicy: OnFailure or Never on the pod template, and drop `replicas` and `selector`.",
      });
    } else if (restart === "on-failure") {
      add({
        id: "COMPOSE_RESTART_ON_FAILURE",
        severity: "medium",
        lens: "validity",
        title: `\`restart: on-failure\` on ${key} became restart-always`,
        resource: key,
        line,
        detail:
          "A Deployment restarts a container whatever the exit code, so a process that exits 0 on purpose is started again immediately and ends up in CrashLoopBackOff. Compose would have left it stopped.",
        fix: "If a clean exit means the work is finished, this is a Job with restartPolicy: OnFailure rather than a Deployment.",
      });
    } else if (restart === "unless-stopped") {
      add({
        id: "COMPOSE_RESTART_UNLESS_STOPPED",
        severity: "info",
        lens: "validity",
        title: `\`restart: unless-stopped\` on ${key} needs no field`,
        resource: key,
        line,
        detail:
          "Always is the only restartPolicy a Deployment allows and it is the default, so nothing was written. There is also no stopped state to be the exception to: the closest thing is scaling the Deployment to zero.",
        fix: "Nothing to change. `kubectl scale deploy/" + name + " --replicas=0` is what stopping looks like.",
      });
    }

    // --- depends_on ------------------------------------------------------------
    if (Array.isArray(definition.depends_on)) {
      for (const entry of definition.depends_on) {
        if (isScalar(entry)) dependsPlain.push(`${key} -> ${String(entry)}`);
      }
    } else if (isRecord(definition.depends_on)) {
      for (const [target, condition] of Object.entries(definition.depends_on)) {
        const wanted = isRecord(condition) ? text(condition.condition) : undefined;
        if (wanted === "service_healthy" || wanted === "service_completed_successfully") {
          dependsCondition.push(`${key} -> ${target} (${wanted})`);
        } else {
          dependsPlain.push(`${key} -> ${target}`);
        }
      }
    } else if (isScalar(definition.depends_on)) {
      dependsPlain.push(`${key} -> ${String(definition.depends_on)}`);
    }

    // --- networks ---------------------------------------------------------------
    if (Array.isArray(definition.networks)) {
      for (const entry of definition.networks) if (isScalar(entry)) networkNames.add(String(entry));
    } else if (isRecord(definition.networks)) {
      for (const entry of Object.keys(definition.networks)) networkNames.add(entry);
    } else if (isScalar(definition.networks)) {
      networkNames.add(String(definition.networks));
    }

    const networkMode = text(definition.network_mode);
    if (networkMode && networkMode.startsWith("service:")) {
      add({
        id: "COMPOSE_NETWORK_MODE_SERVICE",
        severity: "medium",
        lens: "validity",
        title: `${key} shares a network namespace with ${networkMode.slice(8)}`,
        resource: key,
        line,
        detail:
          "`network_mode: service:x` puts both containers on one address, so they reach each other on localhost. The Kubernetes equivalent is not two Deployments: it is two containers in one pod, which is the only unit that shares a network namespace.",
        fix: `Merge ${key} into the ${dnsName(networkMode.slice(8))} Deployment as a second container in the same pod spec, and delete this Deployment.`,
      });
    }

    // --- labels --------------------------------------------------------------
    const hasRoutingLabels = (value: unknown): boolean => {
      const entries = Array.isArray(value)
        ? value.filter(isScalar).map(String)
        : isRecord(value)
          ? Object.keys(value)
          : [];
      return entries.some((entry) => /^(traefik|virtual_host|VIRTUAL_HOST|caddy)/i.test(entry));
    };
    if (hasRoutingLabels(definition.labels)) routingLabels.push(key);

    // --- security ---------------------------------------------------------------
    const user = text(definition.user);
    if (!user) noUser.push(key);

    if (truthy(definition.privileged)) {
      add({
        id: "COMPOSE_PRIVILEGED",
        severity: "critical",
        lens: "security",
        title: `${key} runs privileged`,
        resource: `${key}.securityContext`,
        line,
        detail:
          "A privileged container gets every capability, an unmasked /proc and /sys, and access to every device on the node. It is a root shell on the node with extra steps, and most admission policies reject it outright.",
        fix: "Add only the capability the workload actually needed with `capabilities.add`. Privileged is usually there because one specific operation needed one specific capability.",
      });
    }

    const capsAdd = scalarList(definition.cap_add).map((c) => c.toUpperCase().replace(/^CAP_/, ""));
    const capsDrop = scalarList(definition.cap_drop).map((c) => c.toUpperCase().replace(/^CAP_/, ""));

    // --- healthcheck -------------------------------------------------------------
    let probe: ProbeSpec | undefined;
    const healthcheck = isRecord(definition.healthcheck) ? definition.healthcheck : undefined;
    if (healthcheck && !truthy(healthcheck.disable)) {
      const command = probeCommand(healthcheck.test);
      if (command && command !== "disabled") {
        const interval = parseDuration(healthcheck.interval);
        const timeout = parseDuration(healthcheck.timeout);
        const retries = Number(healthcheck.retries);
        const startPeriod = parseDuration(healthcheck.start_period);
        probe = {
          command: command.command,
          periodSeconds: interval === null ? 30 : seconds(interval),
          timeoutSeconds: timeout === null ? undefined : seconds(timeout),
          failureThreshold: Number.isInteger(retries) && retries > 0 ? retries : undefined,
          startPeriodSeconds: startPeriod === null ? undefined : seconds(startPeriod),
        };

        add({
          id: "COMPOSE_HEALTHCHECK",
          severity: "info",
          lens: "reliability",
          title: `${key}: the healthcheck became a readiness probe and a liveness probe`,
          resource: `${key}.probes`,
          line,
          detail:
            "Compose has one healthcheck and Kubernetes has three probes that answer different questions: readiness decides whether traffic is routed here, liveness decides whether to restart, and startup holds the other two off while a slow process boots. The same command is used for readiness and liveness, which is the safe default and not always the right one.",
          fix:
            "Split them if the answers differ. A liveness probe that checks a downstream dependency will restart this pod when the dependency is the thing that is down, which is the classic way a probe turns one outage into two.",
        });

        if (typeof healthcheck.test === "string" || (Array.isArray(healthcheck.test) && healthcheck.test[0] === "CMD-SHELL")) {
          add({
            id: "COMPOSE_HEALTHCHECK_SHELL",
            severity: "medium",
            lens: "reliability",
            title: `${key} uses the shell form of \`test\`, which needs \`sh -c\` here`,
            resource: `${key}.probes`,
            line,
            detail:
              "A Kubernetes exec probe runs argv directly with no shell, so pipes, `&&` and variable expansion do not work. The command was wrapped in `sh -c` to preserve the behaviour, which also requires a shell to exist in the image: a distroless or scratch image has none, and the probe fails with exit 127 forever.",
            fix: "If the image has no shell, rewrite the check as an httpGet or tcpSocket probe, which need nothing inside the container.",
          });
        }

        if (probe.startPeriodSeconds !== undefined) {
          add({
            id: "COMPOSE_START_PERIOD",
            severity: "info",
            lens: "reliability",
            title: `${key}: \`start_period\` became a startup probe`,
            resource: `${key}.startupProbe`,
            line,
            detail:
              "start_period is the grace window before a failing healthcheck counts against the container. initialDelaySeconds is the closest single field and it is worse: it delays the first check and nothing else, so a slow start still trips the liveness probe. A startup probe holds liveness and readiness off entirely until it succeeds once.",
            fix: "The failureThreshold below is start_period divided by the period. Raise it if the real cold start is longer than the Compose value admitted.",
          });
        }
      } else if (command === null && healthcheck.test !== undefined) {
        add({
          id: "COMPOSE_HEALTHCHECK_UNREADABLE",
          severity: "medium",
          lens: "validity",
          title: `Could not read the healthcheck on ${key}`,
          resource: key,
          line,
          detail:
            "`test` must be a string, or a list starting with CMD, CMD-SHELL or NONE. No probe was generated, so the pod counts as ready the moment its process starts.",
          fix: "Add a readinessProbe by hand. Without one, traffic arrives before the application can serve it.",
        });
      }
    } else if (!healthcheck) {
      // Nothing is invented here: this is a statement about the output, not a
      // claim about the input, which is why it is info and not a warning.
      add({
        id: "COMPOSE_NO_HEALTHCHECK",
        severity: "medium",
        lens: "reliability",
        title: `${key} has no healthcheck, and Kubernetes ignores the image's HEALTHCHECK`,
        resource: `${key}.probes`,
        line,
        detail:
          "A HEALTHCHECK baked into a Dockerfile has no effect in Kubernetes: the kubelet does not read it and never has. Without a readiness probe the pod is added to the Service endpoints the moment the process starts, so requests arrive before the application can answer them.",
        fix: "Add a readinessProbe. It is the difference between a rolling update that drops requests and one that does not.",
      });
    }

    // --- assorted fields with no equivalent -------------------------------------
    for (const [field, detail, fix] of [
      [
        "ulimits",
        "Kubernetes has no per-container ulimit field anywhere in the pod spec. The values come from the container runtime's configuration on each node, so a workload that needed a raised nofile limit gets whatever containerd was configured with.",
        "Change it in the runtime configuration on the nodes, or raise it from the container's own entrypoint.",
      ],
      [
        "devices",
        "A device mapping assumes the node has that device at that path. Kubernetes exposes hardware through device plugins, which advertise an extended resource the scheduler can actually place against.",
        "Install the device plugin for the hardware and request its extended resource, or use a privileged pod if this is a node agent and you accept that.",
      ],
      [
        "extends",
        "`extends` merges another file that is not in front of this tool, so whatever it contributed is missing from the output entirely.",
        "Run `docker compose config` to render the merged file, then paste that.",
      ],
      [
        "links",
        "Links were deprecated in Docker years ago. The equivalent is DNS: a Service called `db` resolves at `db` inside the same namespace and at `db.other-ns.svc.cluster.local` from elsewhere.",
        "Delete them and use the Service name as the hostname.",
      ],
    ] as const) {
      if (definition[field] !== undefined) {
        add({
          id: `COMPOSE_${field.toUpperCase()}`,
          severity: "medium",
          lens: "validity",
          title: `\`${field}\` on ${key} was not converted`,
          resource: key,
          line,
          detail,
          fix,
        });
      }
    }

    const shmSize = text(definition.shm_size);
    if (shmSize) {
      add({
        id: "COMPOSE_SHM_SIZE",
        severity: "medium",
        lens: "reliability",
        title: `\`shm_size\` on ${key} became a memory-backed emptyDir`,
        resource: `${key}.volumes`,
        line,
        detail:
          "Kubernetes gives every container a 64Mi /dev/shm and has no field to change it. A memory-backed emptyDir mounted there is the standard workaround. PyTorch dataloaders and headless Chrome are the two things that hit this constantly, and the failure is a bus error that mentions nothing about shared memory.",
        fix: "The emptyDir in the output does it. Memory-backed emptyDir counts against the container's memory limit, so raise the limit by the same amount.",
      });
    }

    // --- emission ---------------------------------------------------------------

    const replicasRaw = deploy.replicas ?? definition.scale;
    const replicas =
      typeof replicasRaw === "number" && Number.isInteger(replicasRaw) && replicasRaw >= 0
        ? replicasRaw
        : 1;

    if (text(deploy.mode) === "global") {
      add({
        id: "COMPOSE_DEPLOY_GLOBAL",
        severity: "high",
        lens: "validity",
        title: `\`deploy.mode: global\` on ${key} is a DaemonSet, not a Deployment`,
        resource: key,
        line,
        detail:
          "Global mode runs one task on every node, which is exactly what a DaemonSet does. A Deployment with a replica count does something different: the scheduler is free to put two replicas on one node and none on another.",
        fix: "Change `kind: Deployment` to `kind: DaemonSet` and delete the `replicas` field, which a DaemonSet does not have.",
      });
    }

    for (const swarmField of ["placement", "update_config", "rollback_config", "endpoint_mode"]) {
      if (deploy[swarmField] !== undefined) {
        add({
          id: "COMPOSE_DEPLOY_SWARM",
          severity: "low",
          lens: "validity",
          title: `\`deploy.${swarmField}\` on ${key} is Swarm-only`,
          resource: key,
          line,
          detail:
            "Only `deploy.replicas` and `deploy.resources` carry over. The rest of the deploy block describes Swarm scheduling, and its nearest Kubernetes relatives are separate fields with different semantics: nodeSelector and affinity for placement, strategy.rollingUpdate for updates.",
          fix: "Write the placement or rollout rule as the Kubernetes field it corresponds to, rather than expecting a translation.",
        });
      }
    }

    push("apiVersion: apps/v1");
    push("kind: Deployment");
    push("metadata:");
    push(`  name: ${name}`);
    push("  labels:");
    push(`    app.kubernetes.io/name: ${name}`);
    push("spec:");
    push(`  replicas: ${replicas}`);
    push("  selector:");
    push("    matchLabels:");
    push(`      app.kubernetes.io/name: ${name}`);
    push("  template:");
    push("    metadata:");
    push("      labels:");
    push(`        app.kubernetes.io/name: ${name}`);
    push("    spec:");

    const grace = parseDuration(definition.stop_grace_period);
    if (grace !== null) push(`      terminationGracePeriodSeconds: ${seconds(grace)}`);

    if (networkMode === "host") {
      push("      hostNetwork: true");
      push("      # Required with hostNetwork, or no Service name resolves.");
      push("      dnsPolicy: ClusterFirstWithHostNet");
    }

    const extraHosts = scalarList(definition.extra_hosts)
      .map((entry) => entry.split(/[:=]/))
      .filter((parts) => parts.length === 2 && parts[0] !== "" && parts[1] !== "");
    if (extraHosts.length > 0) {
      push("      hostAliases:");
      for (const [host, ip] of extraHosts) {
        push(`        - ip: ${yamlString(ip)}`);
        push("          hostnames:");
        push(`            - ${yamlString(host)}`);
      }
    }

    const [uid, gid] = (user ?? "").split(":");
    push("      securityContext:");
    if (uid && /^[0-9]+$/.test(uid)) {
      push(`        runAsUser: ${uid}`);
      if (gid && /^[0-9]+$/.test(gid)) push(`        runAsGroup: ${gid}`);
      push(`        fsGroup: ${gid && /^[0-9]+$/.test(gid) ? gid : uid}`);
    } else {
      push("        runAsNonRoot: true");
    }

    push("      containers:");
    push(`        - name: ${name}`);
    push(`          image: ${yamlString(image)}`);

    const pullPolicy = text(definition.pull_policy);
    if (pullPolicy === "always") push("          imagePullPolicy: Always");
    else if (pullPolicy === "never") push("          imagePullPolicy: Never");

    // The inversion, in the output rather than only in the finding.
    if (entrypointWords.length > 0) push(`          command: ${yamlList(entrypointWords)}`);
    if (commandWords.length > 0) push(`          args: ${yamlList(commandWords)}`);

    const workingDir = text(definition.working_dir);
    if (workingDir) push(`          workingDir: ${yamlString(workingDir)}`);
    if (truthy(definition.stdin_open)) push("          stdin: true");
    if (truthy(definition.tty)) push("          tty: true");

    if (ports.length > 0) {
      push("          ports:");
      for (const port of ports) {
        push(`            - containerPort: ${port.containerPort}`);
        if (port.protocol === "UDP") push("              protocol: UDP");
      }
    }

    const plainEnv = env.filter((e) => !e.secret);
    if (plainEnv.length > 0) {
      push("          envFrom:");
      push("            - configMapRef:");
      push(`                name: ${name}-config`);
    }
    if (secretEnv.length > 0) {
      push("          env:");
      for (const pair of secretEnv) {
        push(`            - name: ${pair.key}`);
        push("              valueFrom:");
        push("                secretKeyRef:");
        push(`                  name: ${name}-secrets`);
        push(`                  key: ${pair.key}`);
      }
    }

    push("          resources:");
    push("            requests:");
    push(`              cpu: ${cpuRequest ?? cpuLimit ?? "100m"}`);
    push(`              memory: ${memRequest ?? memLimit ?? "128Mi"}`);
    push("            limits:");
    push(`              cpu: ${cpuLimit ?? "500m"}`);
    push(`              memory: ${memLimit ?? "256Mi"}`);

    push("          securityContext:");
    push("            allowPrivilegeEscalation: false");
    if (truthy(definition.privileged)) push("            privileged: true");
    if (truthy(definition.read_only)) push("            readOnlyRootFilesystem: true");
    push("            capabilities:");
    push(`              drop: ${yamlList(capsDrop.length > 0 ? capsDrop : ["ALL"])}`);
    if (capsAdd.length > 0) push(`              add: ${yamlList(capsAdd)}`);

    if (probe) {
      const writeProbe = (kind: string) => {
        push(`          ${kind}:`);
        push("            exec:");
        push(`              command: ${yamlList(probe!.command)}`);
        push(`            periodSeconds: ${probe!.periodSeconds}`);
        if (probe!.timeoutSeconds !== undefined) {
          push(`            timeoutSeconds: ${probe!.timeoutSeconds}`);
        }
        if (probe!.failureThreshold !== undefined) {
          push(`            failureThreshold: ${probe!.failureThreshold}`);
        }
      };
      writeProbe("readinessProbe");
      writeProbe("livenessProbe");
      if (probe.startPeriodSeconds !== undefined) {
        push("          startupProbe:");
        push("            exec:");
        push(`              command: ${yamlList(probe.command)}`);
        push(`            periodSeconds: ${probe.periodSeconds}`);
        push(
          `            failureThreshold: ${Math.max(1, Math.ceil(probe.startPeriodSeconds / probe.periodSeconds))}`,
        );
      }
    }

    // Bind mounts are named here as comments rather than emitted as hostPath.
    // hostPath would apply, would work on a single-node cluster, and would fail
    // the moment the pod moved, which is the worst of the three options.
    const bindComments = rawVolumes
      .map((entry) => (isScalar(entry) ? parseShortVolume(String(entry)) : isRecord(entry) ? parseLongVolume(entry) : null))
      .filter((v): v is VolumeSpec => v !== null && v.kind === "bind");

    const tmpfsPaths = scalarList(definition.tmpfs).map((p) => p.split(":")[0]);
    const needsTmp = truthy(definition.read_only);
    const mountable = volumes.filter((v) => v.kind !== "bind");

    if (bindComments.length > 0) {
      push("          # These were bind mounts and have no cluster equivalent:");
      for (const volume of bindComments) push(`          #   ${volume.raw}`);
    }

    if (mountable.length > 0 || tmpfsPaths.length > 0 || needsTmp || shmSize) {
      push("          volumeMounts:");
      mountable.forEach((volume, index) => {
        push(`            - name: ${volumeName(volume, index)}`);
        push(`              mountPath: ${yamlString(volume.mountPath)}`);
        if (volume.readOnly) push("              readOnly: true");
      });
      tmpfsPaths.forEach((path, index) => {
        push(`            - name: tmpfs-${index + 1}`);
        push(`              mountPath: ${yamlString(path)}`);
      });
      if (shmSize) {
        push("            - name: dshm");
        push("              mountPath: /dev/shm");
      }
      if (needsTmp) {
        push("            - name: tmp");
        push("              mountPath: /tmp");
      }

      push("      volumes:");
      mountable.forEach((volume, index) => {
        const vname = volumeName(volume, index);
        push(`        - name: ${vname}`);
        if (volume.kind === "named" && volume.source) {
          push("          persistentVolumeClaim:");
          push(`            claimName: ${dnsName(volume.source)}`);
        } else if (volume.kind === "tmpfs") {
          push("          emptyDir:");
          push("            medium: Memory");
        } else {
          push("          emptyDir: {}");
        }
      });
      tmpfsPaths.forEach((_, index) => {
        push(`        - name: tmpfs-${index + 1}`);
        push("          emptyDir:");
        push("            medium: Memory");
      });
      if (shmSize) {
        push("        - name: dshm");
        push("          emptyDir:");
        push("            medium: Memory");
        const size = composeBytes(shmSize);
        if (size) push(`            sizeLimit: ${size}`);
      }
      if (needsTmp) {
        // Same reasoning as the YAML generator: a read-only root filesystem
        // without a writable /tmp kills most images on their first temp file.
        push("        - name: tmp");
        push("          emptyDir: {}");
      }
    }

    const anonymous = mountable.filter((v) => v.kind === "anonymous");
    if (anonymous.length > 0) {
      add({
        id: "COMPOSE_ANONYMOUS_VOLUME",
        severity: "medium",
        lens: "reliability",
        title: `${anonymous.length} anonymous volume${anonymous.length === 1 ? "" : "s"} on ${key} became emptyDir`,
        resource: key,
        line,
        detail:
          "An anonymous Compose volume outlives its container and is still there after `docker compose up` runs again. An emptyDir is deleted when the pod goes away, and a Deployment replaces pods routinely.",
        fix: "Use a PersistentVolumeClaim if anything in there has to survive a restart. emptyDir is right for caches and scratch space.",
        evidence: anonymous.map((v) => v.mountPath).join("\n"),
      });
    }

    plans.push({ key, name, line, image, ports, env, volumes: mountable, yaml });
  }

  if (plans.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing usable to convert",
        detail: `${names.length} service key${names.length === 1 ? " was" : "s were"} found and none had a definition this tool could read.`,
      },
      findings,
    };
  }

  // --- the collected, file-level findings -----------------------------------

  if (dependsPlain.length > 0 || dependsCondition.length > 0) {
    const total = dependsPlain.length + dependsCondition.length;
    add({
      id: "COMPOSE_DEPENDS_ON",
      // Critical only when a condition was set, because that is the case where
      // Compose genuinely waits and the application was allowed to assume it.
      // The plain form only orders the start, so an application that survived
      // a `docker compose restart` already retries.
      severity: dependsCondition.length > 0 ? "critical" : "high",
      lens: "reliability",
      title: `${total} \`depends_on\` relationship${total === 1 ? "" : "s"} disappeared, because Kubernetes has no equivalent`,
      resource: "depends_on",
      detail:
        dependsCondition.length > 0
          ? "There is no field, no annotation and no object that orders pod startup. `condition: service_healthy` makes Compose block until the dependency's healthcheck passes, and nothing in Kubernetes does that: every pod is created at once, and the one that comes up first will find its dependency missing. Init containers order containers inside one pod, not pods against each other."
          : "There is no field, no annotation and no object that orders pod startup. Compose starts the dependency first, Kubernetes creates every pod at the same moment, and the deciding factor becomes image pull time.",
      fix: "Give the dependency a readiness probe so it only receives traffic once it can serve it, and make the dependent application retry its first connection with a backoff. That is the design Kubernetes expects, and it is also what survives the dependency restarting at three in the morning, which ordered startup never covered.",
      evidence: [...dependsCondition, ...dependsPlain].join("\n"),
    });
  }

  if (bindMounts.length > 0) {
    add({
      id: "COMPOSE_BIND_MOUNT",
      severity: "high",
      lens: "validity",
      title: `${bindMounts.length} bind mount${bindMounts.length === 1 ? " has" : "s have"} no cluster equivalent`,
      resource: "volumes",
      detail:
        "A bind mount takes a directory from the machine running Compose. Cluster nodes do not have your working copy, and a pod can be scheduled onto any of them. No hostPath was emitted: it would apply cleanly, work on a single-node cluster, and break the first time the pod moved, which is worse than not translating it. hostPath is also a standard privilege escalation route and most admission policies reject it.",
      fix: "Configuration files become a ConfigMap mounted as a volume. Application code becomes part of the image. Data becomes a PersistentVolumeClaim. A bind mount used for live reload during development has no production equivalent and does not need one.",
      evidence: bindMounts.join("\n"),
    });
  }

  if (envFiles.length > 0) {
    add({
      id: "COMPOSE_ENV_FILE",
      severity: "high",
      lens: "validity",
      title: `${envFiles.length} \`env_file\` reference${envFiles.length === 1 ? "" : "s"} could not be read`,
      resource: "env_file",
      detail:
        "The file is on your machine and this tool has only the YAML you pasted, so nothing from it reached the output. Every variable it set is missing, which usually surfaces as an application falling back to defaults rather than as an error.",
      fix: "Paste the file into the .env to ConfigMap converter on this site, which also separates the credentials into a Secret, then reference the result with `envFrom`.",
      evidence: envFiles.join("\n"),
    });
  }

  if (networkNames.size > 0) {
    add({
      id: "COMPOSE_NETWORKS",
      severity: "medium",
      lens: "security",
      title:
        networkNames.size === 1
          ? "1 network was dropped, and the isolation with it"
          : `${networkNames.size} networks were dropped, and the isolation with them`,
      resource: "networks",
      detail:
        "A user-defined Compose network does two things: it gives containers a DNS name, and it keeps containers off it from reaching them. Kubernetes gives every pod a name and an address already, so the first half needs no translation. The second half has no default: the pod network is flat, and every pod in every namespace can reach every other pod until a NetworkPolicy says otherwise.",
      fix: "If a network was a security boundary, write it as a NetworkPolicy. There is a generator for one on this site. Note that a namespace with no NetworkPolicy selecting a pod allows all traffic, so the policy has to be added deliberately.",
      evidence: [...networkNames].join("\n"),
    });
  }

  if (noPorts.length > 0) {
    add({
      id: "COMPOSE_NO_SERVICE",
      severity: "high",
      lens: "reliability",
      title:
        noPorts.length === 1
          ? `${noPorts[0]} publishes no port, so nothing resolves its name`
          : `${noPorts.length} services publish no port, so nothing resolves their names`,
      resource: noPorts.join(", "),
      detail:
        "In Compose every service is reachable from every other by its name on whatever port it listens on, whether or not `ports:` is set. In Kubernetes the DNS name comes from a Service object, and no Service was generated here because the file never says which port to use. A dependent workload gets NXDOMAIN, which reads like a typo rather than a missing object.",
      fix: "Add `expose:` with the listening port in the Compose file and re-run, or write the Service by hand. This is the most common reason a converted stack starts and then cannot talk to itself.",
    });
  }

  if (buildOnly.length > 0) {
    add({
      id: "COMPOSE_NO_IMAGE",
      severity: "critical",
      lens: "validity",
      title: `${buildOnly.length} service${buildOnly.length === 1 ? " has" : "s have"} no image`,
      resource: buildOnly.join(", "),
      detail:
        "A pod spec cannot be applied without an image reference, and the placeholder in the output is not one. Compose could build the image; Kubernetes only pulls.",
      fix: "Build and push to a registry the nodes can reach, then replace the REPLACE-ME placeholder with the pushed reference. If that registry is private, add an imagePullSecret or the pull fails with ImagePullBackOff, which reads like the image does not exist.",
    });
  }

  if (invalidEnvNames.length > 0) {
    add({
      id: "COMPOSE_ENV_NAME_DROPPED",
      severity: "high",
      lens: "reliability",
      title: `${invalidEnvNames.length} environment key${invalidEnvNames.length === 1 ? " is" : "s are"} dropped silently by envFrom`,
      resource: "environment",
      detail:
        "envFrom turns every ConfigMap key into a variable, and a variable name must match [A-Za-z_][A-Za-z0-9_]*. A key that does not is skipped, an InvalidVariableNames event is written to the pod, and the container starts anyway. The application sees the variable as unset.",
      fix: "Rename the key, or reference it explicitly with `env.valueFrom.configMapKeyRef`, which has no such restriction.",
      evidence: invalidEnvNames.join("\n"),
    });
  }

  if (interpolated.length > 0) {
    add({
      id: "COMPOSE_INTERPOLATION",
      severity: "high",
      lens: "validity",
      title:
        interpolated.length === 1
          ? "A value contains ${...}, which Compose substitutes and Kubernetes does not"
          : `${interpolated.length} values contain \${...}, which Compose substitutes and Kubernetes does not`,
      resource: "environment",
      detail:
        "Compose replaces ${VAR} from the shell or the .env file before the container starts, so the real value is never in the file. Kubernetes performs no ${} substitution at all: the literal text reaches the container. Its own expansion syntax is $(VAR) and it only sees other variables in the same container.",
      fix: "Put the resolved value in the ConfigMap, or move it to a Secret. `docker compose config` prints the file with every substitution already applied, which is the version worth pasting here.",
      evidence: interpolated.join("\n"),
    });
  }

  if (routingLabels.length > 0) {
    add({
      id: "COMPOSE_ROUTING_LABELS",
      severity: "high",
      lens: "validity",
      title: `Routing labels on ${routingLabels.join(", ")} do nothing in Kubernetes`,
      resource: "labels",
      detail:
        "Traefik and the nginx-proxy family read container labels to build their routing table, so in Compose the label is the ingress configuration. Nothing in Kubernetes reads a pod label that way: routing is an Ingress or a Gateway API object, and the equivalent of the label is a host and path rule on it.",
      fix: "Write an Ingress with the host and path the labels described, and point it at the Service. Traefik on Kubernetes reads Ingress and IngressRoute objects, not labels.",
    });
  }

  if (noUser.length > 0) {
    add({
      id: "COMPOSE_NO_USER",
      severity: "medium",
      lens: "security",
      title: `${noUser.length} service${noUser.length === 1 ? " sets" : "s set"} no \`user\`, so the image decides`,
      resource: noUser.join(", "),
      detail:
        "Most images still default to root. The output sets runAsNonRoot: true, which makes the kubelet refuse to start the container rather than run it as uid 0, so this surfaces as a clear CreateContainerConfigError instead of a silent root process.",
      fix: "Set runAsUser to a uid the image can actually use, or remove runAsNonRoot for the images that genuinely need root and accept that.",
    });
  }

  const lowPorts = plans.flatMap((p) => p.ports.filter((port) => port.containerPort < 1024));
  if (lowPorts.length > 0) {
    add({
      id: "COMPOSE_CAP_DROP_BIND",
      severity: "medium",
      lens: "reliability",
      title: `Dropping all capabilities removes the one needed to bind port ${lowPorts[0].containerPort}`,
      resource: "securityContext.capabilities",
      detail:
        "The output drops every capability, which is the right default and removes NET_BIND_SERVICE with the rest. A process that binds a port below 1024 as a non-root user needs that capability back, and the failure is a permission denied on bind that looks nothing like a securityContext problem.",
      fix: "Either add NET_BIND_SERVICE back for that container, or change the application to listen on a port above 1024 and let the Service map 80 to it. The second is the better answer and costs one line on the Service.",
    });
  }

  // --- PersistentVolumeClaims --------------------------------------------------

  const pvcs: string[] = [];
  for (const [named, users] of usedNamedVolumes) {
    if (externalVolumes.has(named)) {
      add({
        id: "COMPOSE_VOLUME_EXTERNAL",
        severity: "medium",
        lens: "validity",
        title: `Volume \`${named}\` is external, so no claim was generated`,
        resource: named,
        detail:
          "An external volume is one Compose expects to already exist. The equivalent is a PersistentVolumeClaim that is already bound, and the manifests below reference it by name without creating it.",
        fix: `Check that a PVC called \`${dnsName(named)}\` exists in the target namespace before applying, or remove \`external: true\` and let the claim below be created.`,
      });
      continue;
    }

    const shared = users.length > 1;
    const claim = dnsName(named);
    pvcs.push(
      [
        "apiVersion: v1",
        "kind: PersistentVolumeClaim",
        "metadata:",
        `  name: ${claim}`,
        "spec:",
        "  accessModes:",
        // A shared claim is emitted as ReadWriteMany on purpose. RWO would
        // apply and then wedge the second pod in ContainerCreating forever with
        // a multi-attach error; RWX on a storage class that does not offer it
        // leaves the claim Pending with an event that says exactly why.
        shared ? "    - ReadWriteMany" : "    - ReadWriteOnce",
        "  resources:",
        "    requests:",
        "      storage: 1Gi",
      ].join("\n"),
    );

    if (shared) {
      add({
        id: "COMPOSE_SHARED_VOLUME",
        severity: "high",
        lens: "reliability",
        title: `\`${named}\` is mounted by ${users.length} services, which needs ReadWriteMany`,
        resource: users.join(", "),
        detail:
          "On one machine a named volume is a directory two containers can both open. In a cluster the pods can be on different nodes, and the default storage in every managed cluster (EBS, GCE PD, Azure Disk) is ReadWriteOnce: one node at a time. The second pod stops in ContainerCreating with a multi-attach error.",
        fix: "Use a filesystem that supports ReadWriteMany (EFS, Azure Files, Filestore, CephFS, NFS), or work out whether the sharing was incidental and give each workload its own claim.",
      });
    }
  }

  if (pvcs.length > 0) {
    add({
      id: "COMPOSE_PVC_SIZE",
      severity: "medium",
      lens: "validity",
      title:
        pvcs.length === 1
          ? "The claim defaults to 1Gi, because Compose never states a size"
          : `${pvcs.length} claims default to 1Gi, because Compose never states a size`,
      resource: "PersistentVolumeClaim",
      detail:
        "A Compose named volume has no size: it grows into whatever the host disk has. A PVC must request one, and on most storage classes the request is what gets provisioned and billed. No storageClassName is set either, so the cluster default is used, and whether that default expands, snapshots, or survives the node is a property of the class rather than of the claim.",
      fix: "Set a real size, and set storageClassName explicitly rather than relying on the cluster default being the one you expect.",
    });
  }

  // --- ConfigMaps ---------------------------------------------------------------

  const configMaps: string[] = [];
  for (const plan of plans) {
    const plain = plan.env.filter((e) => !e.secret);
    if (plain.length === 0) continue;
    configMaps.push(
      [
        "apiVersion: v1",
        "kind: ConfigMap",
        "metadata:",
        `  name: ${plan.name}-config`,
        "data:",
        ...plain.map((e) => `  ${yamlString(e.key)}: ${configValue(e.value ?? "")}`),
      ].join("\n"),
    );
  }

  // --- Services -----------------------------------------------------------------

  const serviceObjects: string[] = [];
  for (const plan of plans) {
    if (plan.ports.length === 0) continue;
    const rows = [
      "apiVersion: v1",
      "kind: Service",
      "metadata:",
      `  name: ${plan.name}`,
      "spec:",
      "  type: ClusterIP",
      "  selector:",
      `    app.kubernetes.io/name: ${plan.name}`,
      "  ports:",
    ];
    for (const port of plan.ports) {
      rows.push(`    - port: ${port.containerPort}`);
      rows.push(`      targetPort: ${port.containerPort}`);
      if (port.protocol === "UDP") rows.push("      protocol: UDP");
      // A Service with more than one port requires a name on every one of
      // them, and the API server rejects the object otherwise.
      if (plan.ports.length > 1) {
        rows.push(`      name: ${portName(port.protocol, port.containerPort)}`);
      }
    }
    serviceObjects.push(rows.join("\n"));
  }

  const multiPort = plans.some((p) => p.ports.length > 1);
  if (multiPort) {
    add({
      id: "COMPOSE_SERVICE_PORT_NAMES",
      severity: "low",
      lens: "validity",
      title: "A Service with more than one port requires a name on every port",
      resource: "Service",
      detail:
        "With one port the name is optional, and with two the API server rejects the object outright. The names below are generated. They are IANA_SVC_NAMEs, not DNS names: 15 characters at most, at least one letter, and no two adjacent hyphens.",
      fix: "Keep the names when editing. An Ingress can also reference a Service port by name, which survives the port number changing.",
    });
  }

  // --- output ---------------------------------------------------------------------
  // Order matters for a single `kubectl apply -f`: the claims and the config a
  // pod mounts should exist before the pod that references them, or the pod
  // spends its first minute in ContainerCreating for no reason.

  const documents = [...pvcs, ...configMaps, ...plans.map((p) => p.yaml.join("\n")), ...serviceObjects];

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const highs = findings.filter((f) => f.severity === "high").length;
  const serviceCount = plans.length;

  return {
    verdict: {
      ok: criticals === 0,
      title:
        criticals > 0
          ? `Converted, with ${criticals} thing${criticals === 1 ? "" : "s"} that will not behave the same`
          : highs > 0
            ? `Converted, with ${highs} difference${highs === 1 ? "" : "s"} worth reading`
            : `Converted ${serviceCount} service${serviceCount === 1 ? "" : "s"}`,
      detail: `${serviceCount} service${serviceCount === 1 ? "" : "s"} became ${serviceCount === 1 ? "a Deployment" : `${serviceCount} Deployments`}${serviceObjects.length > 0 ? `, ${serviceObjects.length} Service${serviceObjects.length === 1 ? "" : "s"}` : ""}${pvcs.length > 0 ? `, ${pvcs.length} PersistentVolumeClaim${pvcs.length === 1 ? "" : "s"}` : ""}${configMaps.length > 0 ? ` and ${configMaps.length} ConfigMap${configMaps.length === 1 ? "" : "s"}` : ""}. Compose describes containers on one machine that start in an order you chose; Kubernetes describes workloads a scheduler places, replicates and restarts in no order at all. The findings are the places where that difference shows.`,
    },
    findings,
    formatted: `${documents.join("\n---\n")}\n`,
    formattedLabel: "Kubernetes manifests",
    formattedApply: false,
    formattedNote:
      "Requests equal limits where the Compose file set one, which makes the pod Guaranteed. Bind mounts are listed as comments rather than emitted as hostPath. Credential-looking values are a secretKeyRef and no Secret object is generated, because that would write the value into a file. A ConfigMap consumed with envFrom is read once at container start: editing it later changes nothing until the pod restarts, and nothing restarts the pod for you.",
  };
};

/** A volume name has to be a DNS label, and a mount path is not one. */
const volumeName = (volume: VolumeSpec, index: number): string => {
  if (volume.kind === "named" && volume.source) return dnsName(volume.source);
  const leaf = volume.mountPath.split("/").filter(Boolean).pop() ?? "";
  const base = dnsName(leaf);
  return base && base !== "app" ? base : `volume-${index + 1}`;
};
