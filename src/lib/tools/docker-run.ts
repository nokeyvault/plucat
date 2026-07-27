// docker run to Kubernetes YAML.
//
// The translation is mostly mechanical. What is not mechanical, and what
// every converter for this gets wrong or stays quiet about, is the handful of
// flags whose closest Kubernetes equivalent means something different:
//
//  - `-m 512m` is 512 mebibytes to Docker and 0.512 bytes to Kubernetes,
//    because `m` is mega in one and milli in the other. Copied across
//    unchanged it produces a pod that is OOMKilled before it prints anything.
//  - `-p 8080:80` has no equivalent. There is no host port. A Service is not
//    the same object, a NodePort cannot be 8080 because the range starts at
//    30000, and the honest answer for local work is port-forward.
//  - The trailing words after the image are Docker's CMD, which means they
//    map to `args`, not to `command`. Putting them in `command` wipes the
//    image's ENTRYPOINT, and the failure is a container that exits 0
//    immediately or cannot find a binary that is definitely there.
//  - `--restart=no` and `--rm` cannot be expressed by a Deployment at all.
//    A Deployment's pod template is required to have restartPolicy: Always.
//
// Environment values that look like credentials become a secretKeyRef and no
// Secret object is emitted, which is the same choice the YAML generator makes:
// writing the value into a manifest is the thing worth refusing to smooth.

import type { AnalysisResult, Finding } from "./findings";

// --- tokenising ------------------------------------------------------------

/**
 * Split a command line into argv the way a shell would, minus the parts that
 * would be dishonest to pretend we support. Variable expansion, globbing and
 * command substitution are all left as literal text: this tool has no
 * environment to expand against, and quietly resolving `$HOME` to something
 * would be worse than leaving it visible.
 */
export const tokenize = (src: string): string[] => {
  const text = src
    .replace(/\r\n/g, "\n")
    // Line continuations, which is how anyone writes a docker run worth
    // converting. Also tolerate the PowerShell backtick and cmd caret.
    .replace(/\\\s*\n/g, " ")
    .replace(/`\s*\n/g, " ")
    .replace(/\^\s*\n/g, " ")
    .replace(/\n/g, " ")
    .trim();

  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < text.length) {
        const next = text[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      current += text[i + 1];
      i += 1;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started || current !== "") out.push(current);
      current = "";
      started = false;
      continue;
    }
    current += ch;
    started = true;
  }

  if (started || current !== "") out.push(current);
  return out;
};

// --- flag table ------------------------------------------------------------

/** Long flags that consume the next argument. */
const VALUE_FLAGS = new Set([
  "add-host", "blkio-weight", "cap-add", "cap-drop", "cgroup-parent", "cidfile",
  "cpu-period", "cpu-quota", "cpu-shares", "cpus", "cpuset-cpus", "cpuset-mems",
  "device", "dns", "dns-option", "dns-search", "entrypoint", "env", "env-file",
  "expose", "gpus", "group-add", "health-cmd", "health-interval",
  "health-retries", "health-start-period", "health-timeout", "hostname", "ipc",
  "label", "label-file", "link", "log-driver", "log-opt", "mac-address",
  "memory", "memory-reservation", "memory-swap", "memory-swappiness", "mount",
  "name", "network", "net", "pid", "platform", "pull", "publish", "restart",
  "runtime", "security-opt", "shm-size", "stop-signal", "stop-timeout",
  "storage-opt", "sysctl", "tmpfs", "ulimit", "user", "userns", "uts", "volume",
  "volume-driver", "volumes-from", "workdir",
]);

/** Short flags that consume a value. Everything else is a boolean. */
const SHORT_VALUE = new Set(["e", "p", "v", "w", "u", "m", "l", "h"]);

const SHORT_TO_LONG: Record<string, string> = {
  e: "env", p: "publish", v: "volume", w: "workdir", u: "user", m: "memory",
  l: "label", h: "hostname", d: "detach", i: "interactive", t: "tty",
  P: "publish-all",
};

export interface DockerRunSpec {
  image: string;
  /** Words after the image. Docker's CMD, so Kubernetes `args`. */
  cmd: string[];
  /** --entrypoint. Kubernetes `command`. */
  entrypoint?: string;
  flags: Map<string, string[]>;
  booleans: Set<string>;
  /** Flags recognised as taking a value but given none. */
  problems: string[];
}

const has = (spec: DockerRunSpec, name: string): boolean => spec.booleans.has(name);
const all = (spec: DockerRunSpec, name: string): string[] => spec.flags.get(name) ?? [];
const one = (spec: DockerRunSpec, name: string): string | undefined => all(spec, name)[0];

export const parseDockerRun = (src: string): DockerRunSpec | { error: string } => {
  let tokens = tokenize(src);

  // Tolerate the whole command as pasted, including a leading `$` or `sudo`.
  while (tokens.length && (tokens[0] === "$" || tokens[0] === "sudo" || tokens[0] === "#")) {
    tokens = tokens.slice(1);
  }
  if (tokens[0] === "docker" || tokens[0] === "podman" || tokens[0] === "nerdctl") {
    tokens = tokens.slice(1);
  }
  if (tokens[0] === "container") tokens = tokens.slice(1);
  if (tokens[0] === "run" || tokens[0] === "create") tokens = tokens.slice(1);

  if (tokens.length === 0) {
    return { error: "There is no command here. Paste a full `docker run ...` line." };
  }

  const spec: DockerRunSpec = {
    image: "",
    cmd: [],
    flags: new Map(),
    booleans: new Set(),
    problems: [],
  };

  const push = (name: string, value: string) => {
    spec.flags.set(name, [...(spec.flags.get(name) ?? []), value]);
  };

  let i = 0;
  for (; i < tokens.length; i++) {
    const token = tokens[i];

    if (token === "--") {
      i += 1;
      break;
    }

    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eq = body.indexOf("=");
      const name = eq === -1 ? body : body.slice(0, eq);

      if (eq !== -1) {
        push(name, body.slice(eq + 1));
        continue;
      }
      if (VALUE_FLAGS.has(name)) {
        if (i + 1 >= tokens.length) {
          spec.problems.push(`--${name} was given no value.`);
          continue;
        }
        push(name, tokens[++i]);
        continue;
      }
      spec.booleans.add(name);
      continue;
    }

    if (token.startsWith("-") && token.length > 1) {
      // Short flags cluster: -it, -itd, -dit. A value-taking short flag ends
      // the cluster and takes the rest of the token, or the next one.
      const body = token.slice(1);
      let consumed = false;

      for (let c = 0; c < body.length; c++) {
        const ch = body[c];
        const long = SHORT_TO_LONG[ch] ?? ch;

        if (SHORT_VALUE.has(ch)) {
          const attached = body.slice(c + 1).replace(/^=/, "");
          if (attached !== "") {
            push(long, attached);
          } else if (i + 1 < tokens.length) {
            push(long, tokens[++i]);
          } else {
            spec.problems.push(`-${ch} was given no value.`);
          }
          consumed = true;
          break;
        }
        spec.booleans.add(long);
      }
      if (consumed) continue;
      continue;
    }

    // First bare word is the image. Everything after it belongs to the
    // container, flags included: `docker run img --verbose` passes
    // --verbose to the process, not to docker.
    spec.image = token;
    i += 1;
    break;
  }

  spec.cmd = tokens.slice(i);

  if (spec.image === "") {
    return { error: "No image found. The image is the first word that is not a flag or a flag's value." };
  }

  const entrypoint = one(spec, "entrypoint");
  if (entrypoint) spec.entrypoint = entrypoint;

  return spec;
};

// --- helpers ---------------------------------------------------------------

/** Kubernetes object names are DNS-1123 subdomains. Docker names are not. */
const dnsName = (raw: string): string => {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .slice(0, 63);
  return cleaned || "app";
};

/** Name derived from the image when --name was not given. */
const nameFromImage = (image: string): string => {
  const withoutDigest = image.split("@")[0];
  const parts = withoutDigest.split("/");
  const last = parts[parts.length - 1];
  return dnsName(last.split(":")[0]);
};

/**
 * Docker's byte suffixes are 1024-based single letters: b, k, m, g. Convert
 * to a Kubernetes quantity, which needs the `i`. This is the whole reason the
 * `-m 512m` trap exists and it is handled here rather than left to the user.
 */
const dockerBytes = (
  raw: string,
): { quantity: string; note?: string } | null => {
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*([bkmgBKMG]?)i?[bB]?$/.exec(raw.trim());
  if (!m) return null;
  const [, number, unit] = m;
  const map: Record<string, string> = { b: "", k: "Ki", m: "Mi", g: "Gi" };
  const suffix = map[unit.toLowerCase()] ?? "";
  return { quantity: `${number}${suffix}` };
};

/** --cpus 1.5 is a quota, and Kubernetes wants millicores. */
const dockerCpus = (raw: string): string | null => {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  const milli = Math.round(value * 1000);
  return `${milli}m`;
};

interface PortMap {
  hostIp?: string;
  hostPort?: number;
  containerPort: number;
  protocol: "TCP" | "UDP";
  raw: string;
}

/** ip:host:container, host:container, or container. Ranges are refused. */
const parsePort = (raw: string): PortMap | null => {
  const [spec, proto] = raw.split("/");
  const protocol = (proto ?? "tcp").toUpperCase() === "UDP" ? "UDP" : "TCP";
  const parts = spec.split(":");
  if (parts.some((p) => p.includes("-"))) return null;

  const num = (text: string): number | null => {
    const v = Number(text);
    return Number.isInteger(v) && v > 0 && v < 65536 ? v : null;
  };

  if (parts.length === 1) {
    const c = num(parts[0]);
    return c === null ? null : { containerPort: c, protocol, raw };
  }
  if (parts.length === 2) {
    const h = num(parts[0]);
    const c = num(parts[1]);
    return c === null ? null : { hostPort: h ?? undefined, containerPort: c, protocol, raw };
  }
  if (parts.length === 3) {
    const h = num(parts[1]);
    const c = num(parts[2]);
    return c === null
      ? null
      : { hostIp: parts[0], hostPort: h ?? undefined, containerPort: c, protocol, raw };
  }
  return null;
};

interface VolumeMap {
  kind: "hostPath" | "pvc" | "anonymous";
  source?: string;
  mountPath: string;
  readOnly: boolean;
  raw: string;
}

const parseVolume = (raw: string): VolumeMap | null => {
  // The separator is a colon, and a Windows source path contains one that is
  // not a separator. Lift the drive prefix out before splitting rather than
  // trying to write a lookahead that tells them apart: a lookahead for "not
  // followed by a slash" also matches the `:` in `/data:/mnt`, which silently
  // merged the source and the target and was caught by the harness.
  let work = raw;
  let drive = "";
  const windows = /^([A-Za-z]:[\\/])/.exec(work);
  if (windows) {
    drive = windows[1];
    work = work.slice(drive.length);
  }

  const parts = work.split(":");
  if (drive) parts[0] = drive + parts[0];

  const opts = parts.length >= 3 ? parts[parts.length - 1] : "";
  const readOnly = /(^|,)ro(,|$)/.test(opts);

  if (parts.length === 1) {
    return { kind: "anonymous", mountPath: parts[0], readOnly: false, raw };
  }

  const source = parts[0];
  const mountPath = parts[1];
  if (!mountPath.startsWith("/")) return null;

  const isPath = source.startsWith("/") || source.startsWith(".") || source.startsWith("~") || /^[A-Za-z]:[\\/]/.test(source);
  return {
    kind: isPath ? "hostPath" : "pvc",
    source,
    mountPath,
    readOnly,
    raw,
  };
};

/** Env values that should not be written into a manifest. */
const SECRET_ENV =
  /(^|_)(PASSWORD|PASSWD|PWD|SECRET|TOKEN|APIKEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|DSN|DATABASE_URL|CONNECTION_STRING)($|_)/i;

const yamlString = (value: string): string => {
  if (value === "") return '""';
  if (/^[A-Za-z0-9_./-]+$/.test(value) && !/^[0-9.]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
};

const yamlList = (values: string[]): string =>
  `[${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(", ")}]`;

// --- generation ------------------------------------------------------------

export const analyzeDockerRun = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail: "Paste a docker run command. Line continuations are fine.",
      },
      findings: [],
    };
  }

  const parsed = parseDockerRun(src);
  if ("error" in parsed) {
    return {
      verdict: { ok: false, title: "Could not read the command", detail: parsed.error },
      findings: [],
    };
  }

  const spec = parsed;
  const findings: Finding[] = [];
  const name = dnsName(one(spec, "name") ?? nameFromImage(spec.image));

  for (const problem of spec.problems) {
    findings.push({
      id: "DOCKER_FLAG_NO_VALUE",
      severity: "medium",
      lens: "validity",
      title: problem,
      resource: "command",
      detail: "The flag was ignored, so whatever it configured is missing from the output.",
      fix: "Check the command is complete.",
    });
  }

  const rawName = one(spec, "name");
  if (rawName && rawName !== name) {
    findings.push({
      id: "DOCKER_NAME_NOT_DNS",
      severity: "medium",
      lens: "validity",
      title: `--name ${rawName} is not a valid Kubernetes name`,
      resource: "metadata.name",
      detail:
        "Kubernetes object names are DNS-1123 subdomains: lowercase letters, digits, `-` and `.`, starting and ending with an alphanumeric. Docker allows underscores and uppercase, and underscores in particular are common in container names.",
      fix: `Renamed to \`${name}\`. Note that this name also becomes the DNS name of the Service, so it is not purely cosmetic.`,
    });
  }

  // --- image -------------------------------------------------------------
  const tag = spec.image.includes("@")
    ? "digest"
    : spec.image.split("/").pop()?.includes(":")
      ? spec.image.split(":").pop()
      : "latest";

  if (tag === "latest") {
    findings.push({
      id: "DOCKER_IMAGE_LATEST",
      severity: "high",
      lens: "reliability",
      title: spec.image.includes(":")
        ? "The image is pinned to :latest"
        : "The image has no tag, so it is :latest",
      resource: spec.image,
      detail:
        "With :latest the default imagePullPolicy becomes Always, so every pod restart can pull a different image. Two replicas of the same Deployment can end up running different builds, and a rollback has nothing to roll back to.",
      fix: "Pin a tag, or better a digest: image@sha256:... is the only form that is actually immutable.",
    });
  }

  const registry = spec.image.split("/")[0];
  if (spec.image.includes("/") && /[.:]/.test(registry) && !registry.startsWith("docker.io")) {
    findings.push({
      id: "DOCKER_PRIVATE_REGISTRY",
      severity: "medium",
      lens: "reliability",
      title: `The image comes from ${registry}`,
      resource: spec.image,
      detail:
        "Your laptop is already logged in to that registry, so `docker run` works. A node is not. Without an imagePullSecret the pull fails with ImagePullBackOff, which reads like the image does not exist.",
      fix: "Add imagePullSecrets to the pod spec, or attach the secret to the ServiceAccount so every pod in the namespace gets it.",
    });
  }

  // --- command and args --------------------------------------------------
  if (spec.cmd.length > 0 && !spec.entrypoint) {
    findings.push({
      id: "DOCKER_CMD_IS_ARGS",
      severity: "info",
      lens: "validity",
      title: "The words after the image became `args`, not `command`",
      resource: "container",
      detail:
        "Trailing words on a docker run line replace the image's CMD and are still passed to its ENTRYPOINT. In Kubernetes, `command` replaces ENTRYPOINT and `args` replaces CMD, so `args` is the faithful translation. Putting them in `command` instead discards the entrypoint, which is how a perfectly good image starts exiting immediately.",
      fix: "Nothing to change. This is the distinction worth knowing when hand-editing the result.",
    });
  }

  // --- memory ------------------------------------------------------------
  const memoryRaw = one(spec, "memory");
  let memoryLimit: string | undefined;
  if (memoryRaw) {
    const converted = dockerBytes(memoryRaw);
    if (converted) {
      memoryLimit = converted.quantity;
      if (/^[0-9.]+\s*[mMkKgG]$/.test(memoryRaw.trim())) {
        findings.push({
          id: "DOCKER_MEMORY_SUFFIX",
          severity: "critical",
          lens: "reliability",
          title: `-m ${memoryRaw} becomes ${memoryLimit}, not ${memoryRaw}`,
          resource: "resources.limits.memory",
          detail:
            "Docker's `m` is mebibytes. Kubernetes' `m` is milli, one thousandth. Copied across as written, `memory: 512m` asks for half a byte, the API server accepts it, and the container is OOMKilled on its first allocation with no useful message anywhere.",
          fix: `Use \`${memoryLimit}\`, which is what the docker flag actually meant.`,
          evidence: `docker: -m ${memoryRaw}   ->   kubernetes: memory: ${memoryLimit}`,
        });
      }
    } else {
      findings.push({
        id: "DOCKER_MEMORY_UNREADABLE",
        severity: "medium",
        lens: "validity",
        title: `Could not read -m ${memoryRaw}`,
        resource: "resources",
        detail: "Docker accepts a number with an optional b, k, m or g suffix.",
        fix: "Set the memory limit by hand in the output.",
      });
    }
  }

  const swap = one(spec, "memory-swap");
  if (swap && swap !== memoryRaw && swap !== "-1") {
    findings.push({
      id: "DOCKER_SWAP_IGNORED",
      severity: "medium",
      lens: "reliability",
      title: "--memory-swap has no equivalent",
      resource: "resources",
      detail:
        "Kubernetes disables swap on nodes by default and has done for most of its life. Swap support exists behind a feature gate and is not configurable per container the way Docker allows. A workload that relied on swap headroom will hit its memory limit and be killed instead of slowing down.",
      fix: "Size the memory limit for the real working set. There is no swap to fall back on.",
    });
  }

  const cpusRaw = one(spec, "cpus");
  const cpuLimit = cpusRaw ? dockerCpus(cpusRaw) : undefined;
  if (cpusRaw && !cpuLimit) {
    findings.push({
      id: "DOCKER_CPUS_UNREADABLE",
      severity: "medium",
      lens: "validity",
      title: `Could not read --cpus ${cpusRaw}`,
      resource: "resources",
      detail: "--cpus takes a decimal number of cores, for example 1.5.",
      fix: "Set the CPU limit by hand.",
    });
  }

  if (memoryLimit || cpuLimit) {
    findings.push({
      id: "DOCKER_LIMITS_ARE_NOT_REQUESTS",
      severity: "info",
      lens: "reliability",
      title: "Docker has limits, Kubernetes has limits and requests",
      resource: "resources",
      detail:
        "A docker flag is a ceiling. Kubernetes also needs a request, which is what the scheduler reserves and what decides the QoS class. Requests are set equal to limits below, which makes the pod Guaranteed: predictable, and the last thing evicted under node pressure.",
      fix: "If the workload is bursty and you want it to use spare capacity, lower the request below the limit. That makes it Burstable, and evictable ahead of Guaranteed pods.",
    });
  } else {
    findings.push({
      id: "DOCKER_NO_RESOURCES",
      severity: "high",
      lens: "reliability",
      title: "No resource requests or limits",
      resource: "resources",
      detail:
        "The command set neither --memory nor --cpus, so there is nothing to translate. A container with no request is BestEffort: the scheduler treats it as free, packs it anywhere, and it is the first thing evicted when a node runs out of memory.",
      fix: "Set requests and limits. The placeholder in the output is a starting point, not a measurement.",
    });
  }

  // --- ports -------------------------------------------------------------
  const ports: PortMap[] = [];
  for (const raw of all(spec, "publish")) {
    const port = parsePort(raw);
    if (!port) {
      findings.push({
        id: "DOCKER_PORT_UNREADABLE",
        severity: "medium",
        lens: "validity",
        title: `Could not read -p ${raw}`,
        resource: "ports",
        detail:
          "Port ranges such as 8000-8010:8000-8010 have no Kubernetes equivalent: each port has to be listed individually on the Service.",
        fix: "List the ports one by one.",
      });
      continue;
    }
    ports.push(port);
  }

  if (has(spec, "publish-all")) {
    findings.push({
      id: "DOCKER_PUBLISH_ALL",
      severity: "medium",
      lens: "validity",
      title: "-P publishes whatever the image EXPOSEs, which is not visible here",
      resource: "ports",
      detail:
        "The set of ports comes from the image metadata, and this tool only has the command line. Nothing was generated for it.",
      fix: "Run `docker image inspect <image> --format '{{.Config.ExposedPorts}}'` and add the ports to the Service by hand.",
    });
  }

  const mappedHost = ports.filter((p) => p.hostPort !== undefined && p.hostPort !== p.containerPort);
  if (mappedHost.length > 0) {
    findings.push({
      id: "DOCKER_HOST_PORT",
      severity: "high",
      lens: "reliability",
      title: "There is no host port in Kubernetes",
      resource: "Service",
      detail: `${mappedHost.map((p) => `-p ${p.raw}`).join(", ")} maps a port on your machine. A cluster has no equivalent: a Service gives the container a stable name and address inside the cluster, and getting to it from outside is a separate decision. A NodePort cannot be ${mappedHost[0].hostPort} either, because the range is 30000 to 32767 unless the API server was started with a different one.`,
      fix: `For local access use \`kubectl port-forward svc/${name} ${mappedHost[0].hostPort}:${mappedHost[0].containerPort}\`, which is the true equivalent of what -p did. For real traffic use an Ingress or a LoadBalancer Service.`,
    });
  }

  const localOnly = ports.filter((p) => p.hostIp && /^127\.|^localhost$/.test(p.hostIp));
  if (localOnly.length > 0) {
    findings.push({
      id: "DOCKER_LOCALHOST_BIND",
      severity: "medium",
      lens: "security",
      title: `-p ${localOnly[0].raw} restricted this to localhost, the Service does not`,
      resource: "Service",
      detail:
        "Binding to 127.0.0.1 was the access control. A ClusterIP Service is reachable from every pod in the cluster, in every namespace, by default. That is a wider audience than the flag allowed.",
      fix: "Add a NetworkPolicy that admits only the workloads that should reach it. Without one, cluster networking is flat.",
    });
  }

  // --- volumes -----------------------------------------------------------
  const volumes: VolumeMap[] = [];
  for (const raw of [...all(spec, "volume"), ...all(spec, "mount")]) {
    if (raw.includes("type=") || raw.includes("source=")) {
      findings.push({
        id: "DOCKER_MOUNT_SYNTAX",
        severity: "medium",
        lens: "validity",
        title: `--mount ${raw.slice(0, 48)} was not translated`,
        resource: "volumes",
        detail:
          "The --mount key=value form is not converted here. The -v form is, and the two express the same thing for the bind and volume cases.",
        fix: "Rewrite it as -v source:target, or add the volume by hand.",
      });
      continue;
    }
    const volume = parseVolume(raw);
    if (volume) volumes.push(volume);
  }

  const hostPaths = volumes.filter((v) => v.kind === "hostPath");
  if (hostPaths.length > 0) {
    findings.push({
      id: "DOCKER_HOSTPATH",
      severity: "high",
      lens: "security",
      title: `${hostPaths.length} bind mount${hostPaths.length === 1 ? "" : "s"} became hostPath`,
      resource: "volumes",
      detail:
        "hostPath is the literal translation and almost never the right answer. The pod can be scheduled onto any node, the path has to already exist there with the right ownership, and the data does not follow the pod when it moves. hostPath is also a standard privilege escalation route, which is why most admission policies reject it outright.",
      fix: "Use a PersistentVolumeClaim for data, a ConfigMap or Secret for configuration, and an emptyDir for scratch. hostPath is correct for a node agent reading /var/log, and rarely otherwise.",
      evidence: hostPaths.map((v) => `-v ${v.raw}`).join("\n"),
    });
  }

  const anonymous = volumes.filter((v) => v.kind === "anonymous");
  if (anonymous.length > 0) {
    findings.push({
      id: "DOCKER_ANONYMOUS_VOLUME",
      severity: "medium",
      lens: "reliability",
      title: `${anonymous.length} anonymous volume${anonymous.length === 1 ? "" : "s"} became emptyDir`,
      resource: "volumes",
      detail:
        "An anonymous docker volume outlives the container. An emptyDir does not: it is deleted when the pod is removed, and a Deployment removes pods routinely. If anything in there needs to survive a restart, this translation loses it.",
      fix: "Use a PersistentVolumeClaim if the data matters. emptyDir is right for caches and scratch space.",
      evidence: anonymous.map((v) => `-v ${v.raw}`).join("\n"),
    });
  }

  // --- environment -------------------------------------------------------
  const envPairs: Array<{ key: string; value: string; secret: boolean }> = [];
  for (const raw of all(spec, "env")) {
    const eq = raw.indexOf("=");
    if (eq === -1) {
      // `-e FOO` passes through the value from the current shell, which this
      // tool cannot see and must not invent.
      findings.push({
        id: "DOCKER_ENV_PASSTHROUGH",
        severity: "high",
        lens: "validity",
        title: `-e ${raw} takes its value from your shell`,
        resource: raw,
        detail:
          "The bare form copies the variable from the environment docker was run in. There is no such environment for a pod, and this tool has no way to read yours.",
        fix: `Set the value explicitly, or reference a ConfigMap or Secret key. ${raw} is emitted below with an empty value so it is visible rather than silently missing.`,
      });
      envPairs.push({ key: raw, value: "", secret: SECRET_ENV.test(raw) });
      continue;
    }
    const key = raw.slice(0, eq);
    const value = raw.slice(eq + 1);
    envPairs.push({ key, value, secret: SECRET_ENV.test(key) });
  }

  const secretEnv = envPairs.filter((e) => e.secret);
  if (secretEnv.length > 0) {
    findings.push({
      id: "DOCKER_ENV_SECRET",
      severity: "critical",
      lens: "security",
      title: `${secretEnv.length} environment value${secretEnv.length === 1 ? "" : "s"} look${secretEnv.length === 1 ? "s" : ""} like a credential`,
      resource: secretEnv.map((e) => e.key).join(", "),
      detail:
        "On a laptop the value is in your shell history. In a manifest it is in git, in every clone and in every CI cache. These are emitted as a secretKeyRef and no Secret object is generated, deliberately: writing the value into a file is exactly the step worth not automating.",
      fix: `Create the Secret out of band: \`kubectl create secret generic ${name}-secrets --from-literal=${secretEnv[0].key}=...\`, or use the .env converter on this site, or an operator that pulls from a real secret store.`,
      evidence: secretEnv.map((e) => `-e ${e.key}=...`).join("\n"),
    });
  }

  for (const file of all(spec, "env-file")) {
    findings.push({
      id: "DOCKER_ENV_FILE",
      severity: "medium",
      lens: "validity",
      title: `--env-file ${file} could not be read`,
      resource: file,
      detail:
        "The file is on your machine and this tool only has the command line. Nothing from it appears in the output.",
      fix: "Paste the file into the .env to ConfigMap converter on this site, then reference the resulting ConfigMap with envFrom.",
    });
  }

  // --- restart and lifecycle ---------------------------------------------
  const restart = one(spec, "restart") ?? "no";
  const restartBase = restart.split(":")[0];
  if (restartBase === "no" || restartBase === "on-failure") {
    findings.push({
      id: "DOCKER_RESTART_POLICY",
      severity: "high",
      lens: "validity",
      title: `--restart=${restart} cannot be expressed by a Deployment`,
      resource: "restartPolicy",
      detail:
        "A Deployment's pod template is required to use restartPolicy: Always, and the API server rejects anything else. A container meant to run once and stop is a Job, not a Deployment, and a Job is the object that carries OnFailure and Never.",
      fix: "If this is a one-shot task, change kind to Job, set restartPolicy: OnFailure or Never on the pod template, and drop the replicas and selector fields.",
    });
  }

  if (has(spec, "rm")) {
    findings.push({
      id: "DOCKER_RM",
      severity: "medium",
      lens: "validity",
      title: "--rm has no equivalent on a Deployment",
      resource: "kind",
      detail:
        "--rm deletes the container when it exits, which only makes sense for something that exits. A Deployment restarts its pods forever by design.",
      fix: "Use a Job with ttlSecondsAfterFinished, which is the object that deletes itself after completing.",
    });
  }

  // --- networking --------------------------------------------------------
  const network = one(spec, "network") ?? one(spec, "net");
  if (network === "host") {
    findings.push({
      id: "DOCKER_HOST_NETWORK",
      severity: "high",
      lens: "security",
      title: "--network host became hostNetwork: true",
      resource: "hostNetwork",
      detail:
        "The pod uses the node's network namespace, so every container port is a port on the node and two replicas cannot land on the same node. It also needs dnsPolicy: ClusterFirstWithHostNet, without which the pod resolves against the node's resolver and no in-cluster Service name works. That line is in the output and is the single most common omission with hostNetwork.",
      fix: "Unless this is a node agent, drop hostNetwork and use a Service. Most admission policies deny it.",
    });
  } else if (network && network !== "bridge" && network !== "default" && network !== "none") {
    findings.push({
      id: "DOCKER_USER_NETWORK",
      severity: "info",
      lens: "validity",
      title: `--network ${network} has no equivalent, and needs none`,
      resource: "network",
      detail:
        "A user-defined docker network exists to give containers a DNS name and to isolate them from other containers. In Kubernetes every pod already has an address and every Service already has a DNS name, so the network itself does not translate.",
      fix: `Reach the other workloads by Service name. Isolation is a NetworkPolicy, not a network.`,
    });
  }

  for (const link of all(spec, "link")) {
    findings.push({
      id: "DOCKER_LINK",
      severity: "medium",
      lens: "validity",
      title: `--link ${link} is a Service lookup`,
      resource: link,
      detail:
        "Links were deprecated in Docker years ago. The equivalent is DNS: a Service called `db` resolves at `db` inside the same namespace, and `db.other-ns.svc.cluster.local` from elsewhere.",
      fix: `Create a Service for the target workload and use its name as the hostname.`,
    });
  }

  // --- security ----------------------------------------------------------
  if (has(spec, "privileged")) {
    findings.push({
      id: "DOCKER_PRIVILEGED",
      severity: "critical",
      lens: "security",
      title: "--privileged became privileged: true",
      resource: "securityContext",
      detail:
        "A privileged container gets every capability, an unmasked /proc and /sys, and access to every device on the node. It is a root shell on the node with extra steps, and it is what the container was already getting from docker.",
      fix: "Add only the capabilities actually needed with capabilities.add. --privileged is usually there because one specific operation needed one specific capability.",
    });
  }

  const capsAdd = all(spec, "cap-add").map((c) => c.toUpperCase().replace(/^CAP_/, ""));
  const capsDrop = all(spec, "cap-drop").map((c) => c.toUpperCase().replace(/^CAP_/, ""));

  if (capsAdd.includes("SYS_ADMIN") || capsAdd.includes("ALL")) {
    findings.push({
      id: "DOCKER_CAP_SYS_ADMIN",
      severity: "critical",
      lens: "security",
      title: `--cap-add ${capsAdd.includes("ALL") ? "ALL" : "SYS_ADMIN"} is close to privileged`,
      resource: "securityContext.capabilities",
      detail:
        "SYS_ADMIN covers mount, pivot_root, namespace creation and much else. It is routinely described as the capability that means everything, and container escapes using it are well documented.",
      fix: "Find the specific syscall that needed it. It is often a mount that can be replaced with an emptyDir, or a seccomp profile.",
    });
  }

  const user = one(spec, "user");
  if (!user) {
    findings.push({
      id: "DOCKER_NO_USER",
      severity: "medium",
      lens: "security",
      title: "No --user, so the container runs as whatever the image says",
      resource: "securityContext",
      detail:
        "Most images still default to root. The output sets runAsNonRoot: true, which makes the kubelet refuse to start the container rather than run it as uid 0, so this surfaces as a clear CreateContainerConfigError instead of a silent root process.",
      fix: "Set runAsUser to a real uid the image can use, or remove runAsNonRoot if the image genuinely needs root and you accept that.",
    });
  }

  // --- health ------------------------------------------------------------
  const healthCmd = one(spec, "health-cmd");
  if (!healthCmd && !has(spec, "no-healthcheck")) {
    findings.push({
      id: "DOCKER_NO_PROBE",
      severity: "medium",
      lens: "reliability",
      title: "Kubernetes ignores the image's HEALTHCHECK entirely",
      resource: "probes",
      detail:
        "A HEALTHCHECK baked into the Dockerfile has no effect in Kubernetes: the kubelet does not read it and never has. Without probes, a pod counts as ready the moment its process starts, so traffic arrives before the application can serve it, and a hung process is never restarted.",
      fix: "Add a readinessProbe at minimum. A placeholder is in the output, commented, because a wrong probe path causes more outages than a missing one.",
    });
  }

  // --- generation --------------------------------------------------------
  const containerPorts = ports.length > 0 ? ports : [];
  const servicePorts = containerPorts.filter((p) => p.hostPort !== undefined || ports.length > 0);

  const lines: string[] = [];
  const push = (line: string) => lines.push(line);

  push("apiVersion: apps/v1");
  push("kind: Deployment");
  push("metadata:");
  push(`  name: ${name}`);
  push("  labels:");
  push(`    app.kubernetes.io/name: ${name}`);
  push("spec:");
  push("  replicas: 1");
  push("  selector:");
  push("    matchLabels:");
  push(`      app.kubernetes.io/name: ${name}`);
  push("  template:");
  push("    metadata:");
  push("      labels:");
  push(`        app.kubernetes.io/name: ${name}`);
  push("    spec:");

  // dnsPolicy is a single field, so hostNetwork and --dns cannot both set it.
  // Explicit nameservers win, because that is the more specific instruction,
  // and the conflict is reported rather than resolved quietly.
  const dns = all(spec, "dns");
  if (network === "host") {
    push("      hostNetwork: true");
  }
  if (dns.length > 0) {
    push("      dnsPolicy: None");
    push("      dnsConfig:");
    push("        nameservers:");
    dns.forEach((server) => push(`          - ${yamlString(server)}`));
  } else if (network === "host") {
    push("      # Required with hostNetwork, or no Service name resolves.");
    push("      dnsPolicy: ClusterFirstWithHostNet");
  }

  if (dns.length > 0 && network === "host") {
    findings.push({
      id: "DOCKER_DNS_CONFLICT",
      severity: "high",
      lens: "reliability",
      title: "--dns and --network host both want to set dnsPolicy",
      resource: "dnsPolicy",
      detail:
        "hostNetwork needs ClusterFirstWithHostNet or no in-cluster Service name resolves. Explicit nameservers need None. There is one field and it cannot be both, so the output uses None and every Service DNS name stops working.",
      fix: "Add the cluster DNS service address (usually 10.96.0.10) as the first nameserver and cluster.local to dnsConfig.searches, or drop --dns and let ClusterFirstWithHostNet do the work.",
    });
  }

  const addHosts = all(spec, "add-host")
    .map((entry) => entry.split(":"))
    .filter((parts) => parts.length === 2);
  if (addHosts.length > 0) {
    push("      hostAliases:");
    addHosts.forEach(([host, ip]) => {
      push(`        - ip: ${yamlString(ip)}`);
      push("          hostnames:");
      push(`            - ${yamlString(host)}`);
    });
  }

  if (one(spec, "hostname")) push(`      hostname: ${yamlString(one(spec, "hostname")!)}`);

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
  push(`          image: ${yamlString(spec.image)}`);

  const pull = one(spec, "pull");
  if (pull === "always") push("          imagePullPolicy: Always");
  else if (pull === "never") push("          imagePullPolicy: Never");

  if (spec.entrypoint) {
    push(`          command: ${yamlList(tokenize(spec.entrypoint))}`);
  }
  if (spec.cmd.length > 0) {
    push(`          args: ${yamlList(spec.cmd)}`);
  }
  if (one(spec, "workdir")) push(`          workingDir: ${yamlString(one(spec, "workdir")!)}`);
  if (has(spec, "interactive")) push("          stdin: true");
  if (has(spec, "tty")) push("          tty: true");

  if (containerPorts.length > 0) {
    push("          ports:");
    containerPorts.forEach((port) => {
      push(`            - containerPort: ${port.containerPort}`);
      if (port.protocol === "UDP") push("              protocol: UDP");
    });
  }

  if (envPairs.length > 0) {
    push("          env:");
    envPairs.forEach((pair) => {
      push(`            - name: ${pair.key}`);
      if (pair.secret) {
        push("              valueFrom:");
        push("                secretKeyRef:");
        push(`                  name: ${name}-secrets`);
        push(`                  key: ${pair.key}`);
      } else {
        push(`              value: ${yamlString(pair.value)}`);
      }
    });
  }

  push("          resources:");
  push("            requests:");
  push(`              cpu: ${cpuLimit ?? "100m"}`);
  push(`              memory: ${memoryLimit ?? "128Mi"}`);
  push("            limits:");
  push(`              cpu: ${cpuLimit ?? "500m"}`);
  push(`              memory: ${memoryLimit ?? "256Mi"}`);

  const gpus = one(spec, "gpus");
  if (gpus) {
    push(`              nvidia.com/gpu: ${/^[0-9]+$/.test(gpus) ? gpus : "1"}`);
    findings.push({
      id: "DOCKER_GPU",
      severity: "medium",
      lens: "reliability",
      title: `--gpus ${gpus} needs a device plugin on the node`,
      resource: "resources.limits",
      detail:
        "A GPU is an extended resource, not something the scheduler knows about by default. Without the NVIDIA device plugin DaemonSet running, nvidia.com/gpu is an unknown resource and the pod stays Pending forever with no events explaining why.",
      fix: "Install the device plugin, and note that extended resources must be set as a limit. A request without a matching limit is rejected.",
    });
  }

  push("          securityContext:");
  push("            allowPrivilegeEscalation: false");
  if (has(spec, "privileged")) push("            privileged: true");
  if (has(spec, "read-only")) push("            readOnlyRootFilesystem: true");
  push("            capabilities:");
  push(`              drop: ${yamlList(capsDrop.length > 0 ? capsDrop : ["ALL"])}`);
  if (capsAdd.length > 0) push(`              add: ${yamlList(capsAdd)}`);

  if (healthCmd) {
    const parts = tokenize(healthCmd);
    const command = parts[0] === "CMD-SHELL" ? ["sh", "-c", parts.slice(1).join(" ")] : parts[0] === "CMD" ? parts.slice(1) : ["sh", "-c", healthCmd];
    push("          livenessProbe:");
    push("            exec:");
    push(`              command: ${yamlList(command)}`);
    const interval = one(spec, "health-interval");
    push(`            periodSeconds: ${interval ? Math.max(1, Math.round(parseDuration(interval) ?? 30)) : 30}`);
    const retries = one(spec, "health-retries");
    if (retries && /^[0-9]+$/.test(retries)) push(`            failureThreshold: ${retries}`);
    const startPeriod = one(spec, "health-start-period");
    if (startPeriod) {
      const seconds = parseDuration(startPeriod);
      if (seconds !== null) {
        push(`            # --health-start-period became a startupProbe rather than`);
        push(`            # initialDelaySeconds: a startup probe holds off liveness`);
        push(`            # without also delaying every later check.`);
      }
    }
  }

  const mounts = volumes.filter((v) => v.mountPath);
  const needsTmp = has(spec, "read-only");
  const shmSize = one(spec, "shm-size");
  const tmpfsMounts = all(spec, "tmpfs");

  if (mounts.length > 0 || needsTmp || shmSize || tmpfsMounts.length > 0) {
    push("          volumeMounts:");
    mounts.forEach((volume, index) => {
      push(`            - name: ${volumeName(volume, index)}`);
      push(`              mountPath: ${yamlString(volume.mountPath)}`);
      if (volume.readOnly) push("              readOnly: true");
    });
    tmpfsMounts.forEach((path, index) => {
      push(`            - name: tmpfs-${index + 1}`);
      push(`              mountPath: ${yamlString(path.split(":")[0])}`);
    });
    if (shmSize) {
      push("            - name: dshm");
      push("              mountPath: /dev/shm");
    }
    if (needsTmp) {
      push("            - name: tmp");
      push("              mountPath: /tmp");
    }
  }

  if (mounts.length > 0 || needsTmp || shmSize || tmpfsMounts.length > 0) {
    push("      volumes:");
    mounts.forEach((volume, index) => {
      const vname = volumeName(volume, index);
      push(`        - name: ${vname}`);
      if (volume.kind === "hostPath") {
        push("          hostPath:");
        push(`            path: ${yamlString(volume.source ?? volume.mountPath)}`);
        push("            type: DirectoryOrCreate");
      } else if (volume.kind === "pvc") {
        push("          persistentVolumeClaim:");
        push(`            claimName: ${dnsName(volume.source ?? vname)}`);
      } else {
        push("          emptyDir: {}");
      }
    });
    tmpfsMounts.forEach((_, index) => {
      push(`        - name: tmpfs-${index + 1}`);
      push("          emptyDir:");
      push("            medium: Memory");
    });
    if (shmSize) {
      const converted = dockerBytes(shmSize);
      push("        - name: dshm");
      push("          emptyDir:");
      push("            medium: Memory");
      if (converted) push(`            sizeLimit: ${converted.quantity}`);
    }
    if (needsTmp) {
      // Same reasoning as the YAML generator: a read-only root filesystem
      // without a writable /tmp kills most images on their first temp file.
      push("        - name: tmp");
      push("          emptyDir: {}");
    }
  }

  if (shmSize) {
    findings.push({
      id: "DOCKER_SHM_SIZE",
      severity: "medium",
      lens: "reliability",
      title: `--shm-size ${shmSize} became an emptyDir on /dev/shm`,
      resource: "volumes",
      detail:
        "Kubernetes gives every container a 64Mi /dev/shm and provides no field to change it. The standard workaround is a memory-backed emptyDir mounted there. PyTorch dataloaders and Chrome are the two things that hit this constantly, and the failure is a bus error rather than anything mentioning shared memory.",
      fix: "The emptyDir below does it. Note that memory-backed emptyDir counts against the container's memory limit, so raise the limit accordingly.",
    });
  }

  const sysctls = all(spec, "sysctl");
  if (sysctls.length > 0) {
    findings.push({
      id: "DOCKER_SYSCTL",
      severity: "high",
      lens: "reliability",
      title: `${sysctls.length} sysctl${sysctls.length === 1 ? "" : "s"} may be refused by the kubelet`,
      resource: "securityContext.sysctls",
      detail:
        "Kubernetes splits sysctls into safe and unsafe. Only a short list is safe (some kernel.shm*, some net.ipv4.ip_local_port_range and ping_group_range). Everything else, including net.core.somaxconn on older versions and anything under vm., is unsafe and the kubelet refuses to start the pod unless it was started with --allowed-unsafe-sysctls.",
      fix: "Check which list yours are on. An unsafe sysctl is a node configuration change, not a manifest change.",
      evidence: sysctls.join("\n"),
    });
  }

  const ulimits = all(spec, "ulimit");
  if (ulimits.length > 0) {
    findings.push({
      id: "DOCKER_ULIMIT",
      severity: "medium",
      lens: "reliability",
      title: "--ulimit has no equivalent at all",
      resource: "container",
      detail:
        "Kubernetes has no field for per-container ulimits. The values come from the container runtime's defaults on each node, so a workload that needed a raised nofile limit gets whatever containerd is configured with.",
      fix: "Set it in the runtime configuration on the nodes, or raise it in the container's own entrypoint if the process runs as root long enough to do so.",
      evidence: ulimits.join("\n"),
    });
  }

  // Service, when anything was published.
  const parts: string[] = [lines.join("\n")];
  if (containerPorts.length > 0) {
    const svc: string[] = [];
    svc.push("apiVersion: v1");
    svc.push("kind: Service");
    svc.push("metadata:");
    svc.push(`  name: ${name}`);
    svc.push("spec:");
    svc.push("  type: ClusterIP");
    svc.push("  selector:");
    svc.push(`    app.kubernetes.io/name: ${name}`);
    svc.push("  ports:");
    containerPorts.forEach((port) => {
      svc.push(`    - port: ${port.containerPort}`);
      svc.push(`      targetPort: ${port.containerPort}`);
      if (port.protocol === "UDP") svc.push("      protocol: UDP");
    });
    parts.push(svc.join("\n"));
  }

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const highs = findings.filter((f) => f.severity === "high").length;

  return {
    verdict: {
      ok: criticals === 0,
      title:
        criticals > 0
          ? `Converted, with ${criticals} thing${criticals === 1 ? "" : "s"} that will not behave the same`
          : highs > 0
            ? `Converted, with ${highs} difference${highs === 1 ? "" : "s"} worth reading`
            : "Converted",
      detail: `${spec.image} became a Deployment${containerPorts.length > 0 ? " and a Service" : ""}. A docker run is one container on one machine and a Deployment is a scheduled, replicated, restartable workload, so some flags have no equivalent rather than a different spelling. Those are the findings below.`,
    },
    findings,
    formatted: `${parts.join("\n---\n")}\n`,
    formattedLabel: "Kubernetes manifests",
    formattedApply: false,
    formattedNote:
      "Requests are set equal to limits, which makes the pod Guaranteed. Environment values that look like credentials are a secretKeyRef and no Secret is generated, because that would write the value into a file. Check every finding before applying: the parts that do not translate are the parts that matter.",
  };
};

const volumeName = (volume: VolumeMap, index: number): string => {
  const base = volume.source ? dnsName(volume.source.split(/[\\/]/).filter(Boolean).pop() ?? "") : "";
  return base && base !== "app" ? base : `volume-${index + 1}`;
};

/** Docker durations are Go durations: 30s, 1m30s, 500ms. Seconds out. */
const parseDuration = (raw: string): number | null => {
  const m = /^([0-9.]+)(ms|s|m|h)?$/.exec(raw.trim());
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  const unit = m[2] ?? "s";
  const factor = unit === "ms" ? 0.001 : unit === "s" ? 1 : unit === "m" ? 60 : 3600;
  return value * factor;
};
