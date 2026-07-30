// Four operational tools.
//
//   generateHealthcheck     - a HEALTHCHECK, with the time-to-unhealthy worked
//                             out, and the fact that plain Docker does NOTHING
//                             when a container becomes unhealthy.
//   calculateNetworkSubnets - Docker's default address pools give 31 networks
//                             before "could not find an available,
//                             non-overlapping IPv4 address pool", and they
//                             overlap the ranges most corporate VPNs use.
//   analyzeDockerHistory    - which layer added the size, and why deleting the
//                             file in a later layer did not help.
//   convertRunToCompose     - a docker run command as a compose service, with
//                             the flags that have no equivalent named.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseDockerRun, type DockerRunSpec } from "./docker-run";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const SECRET_KEY =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

/** `30s`, `1m30s`, `500ms` to seconds. */
export const parseDuration = (text: string): number | undefined => {
  const m = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  if (m.length === 0) return undefined;
  return m.reduce((n, p) => {
    const v = Number(p[1]);
    const unit = p[2];
    return n + (unit === "ms" ? v / 1000 : unit === "s" ? v : unit === "m" ? v * 60 : v * 3600);
  }, 0);
};

const seconds = (n: number): string =>
  n >= 60 ? `${Math.floor(n / 60)}m${n % 60 === 0 ? "" : `${n % 60}s`}` : `${n}s`;

// ---------------------------------------------------------------------------
// 1. HEALTHCHECK
// ---------------------------------------------------------------------------

const SLIM_BASES = /(distroless|scratch|alpine|-slim\b|chainguard|wolfi)/i;

export const generateHealthcheck = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "Paste a Dockerfile, or give the details: port: 8080, path: /healthz, interval: 30s.",
    );
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const kv = (name: string): string | undefined =>
    new RegExp(`^\\s*${name}\\s*[:=]\\s*(\\S+)`, "im").exec(src)?.[1];

  const exposed = /^\s*EXPOSE\s+(\d+)/im.exec(src)?.[1];
  const port = kv("port") ?? exposed ?? "8080";
  const path = kv("path") ?? "/healthz";
  const interval = parseDuration(kv("interval") ?? "30s") ?? 30;
  const timeout = parseDuration(kv("timeout") ?? "3s") ?? 3;
  const retries = Number(kv("retries") ?? "3");
  const startPeriod = parseDuration(kv("start_period") ?? kv("start-period") ?? "0s") ?? 0;

  const fromLine = /^\s*FROM\s+(\S+)/im.exec(src)?.[1] ?? "";
  const slim = SLIM_BASES.test(fromLine);

  const timeToUnhealthy = startPeriod + retries * interval;

  add({
    id: "DOCKER_HC_TIME_TO_UNHEALTHY",
    severity: "info",
    lens: "reliability",
    title: `A container that stops responding is marked unhealthy after about ${seconds(timeToUnhealthy)}`,
    resource: "timing",
    detail: `That is the start period plus retries times the interval: ${seconds(startPeriod)} + ${retries} x ${seconds(interval)}. Until then it is reported as healthy, so anything reading the health state to decide whether to send traffic keeps sending it for that long.`,
    fix:
      "Shorten the interval or the retry count if that window is too long, and remember every check costs a process inside the container.",
  });

  if (startPeriod === 0) {
    add({
      id: "DOCKER_HC_NO_START_PERIOD",
      severity: "high",
      lens: "reliability",
      title: "With no start period, failures while the app is still booting count against the retries",
      resource: "start-period",
      detail:
        "A container that takes forty seconds to open its port and has a thirty second interval with three retries is marked unhealthy before it has finished starting. In Compose, anything waiting on service_healthy then gives up, so a slow dependency fails a stack that would have worked.",
      fix:
        "Set --start-period to comfortably longer than the slowest cold start. Failures during it do not count, and a success ends it early.",
    });
  }

  if (slim) {
    add({
      id: "DOCKER_HC_NO_CURL_IN_IMAGE",
      severity: "critical",
      lens: "validity",
      title: `The base image ${fromLine} probably has no curl and no wget`,
      resource: fromLine,
      detail:
        "distroless and scratch have no shell at all, so both the CMD-SHELL form and the curl are absent. Alpine has a shell and no curl by default. A HEALTHCHECK whose command is missing exits 127, which counts as a failure, so the container is permanently unhealthy and the reason looks like the application.",
      fix:
        "Use a health endpoint the application itself can serve on request, a tiny static binary copied in for the purpose, or the language runtime you already have: node -e, python -c, or wget if the base has busybox.",
    });
  }

  add({
    id: "DOCKER_HC_DOES_NOT_RESTART",
    severity: "critical",
    lens: "reliability",
    title: "Plain Docker does nothing at all when a container becomes unhealthy",
    resource: "HEALTHCHECK",
    detail:
      "It records the state and stops there. A restart policy reacts to the process exiting, and an unhealthy container has not exited. So the container sits there marked unhealthy, still published, still receiving traffic, indefinitely. Swarm replaces an unhealthy task and Kubernetes has a liveness probe; Docker on its own has neither.",
    fix:
      "Use the state for visibility and for Compose's depends_on condition. If something must act on it, that something has to be Swarm, an orchestrator, or a watcher you run yourself.",
  });

  add({
    id: "DOCKER_HC_EXIT_CODES",
    severity: "medium",
    lens: "validity",
    title: "Only exit 0 and exit 1 mean anything; 2 is reserved",
    resource: "exit code",
    detail:
      "0 is healthy and 1 is unhealthy. Docker reserves 2 and says not to use it, and any other code is treated as unhealthy. A check that pipes through something returning 2 on a partial success therefore reports unhealthy for a reason that is not in the output.",
    fix: "End the check with an explicit exit 0 or exit 1 rather than relying on the last command's code.",
  });

  add({
    id: "DOCKER_HC_COSTS_RESOURCES",
    severity: "info",
    lens: "cost",
    title: "The check runs inside the container and counts against its limits",
    resource: "resources",
    detail:
      "Every interval starts a process in the container's cgroup, so it uses the container's CPU quota and memory limit. On a tightly limited container a heavyweight check competes with the application, and on hundreds of containers a one-second interval is a meaningful amount of the host.",
    fix: "Keep the check cheap and the interval as long as the detection window allows.",
  });

  const cmd = slim
    ? `CMD ["/healthcheck"]  # a static binary, since this base has no shell`
    : `CMD curl -fsS --max-time ${Math.max(1, Math.floor(timeout))} http://localhost:${port}${path} || exit 1`;

  const dockerfile = [
    `HEALTHCHECK --interval=${seconds(interval)} --timeout=${seconds(timeout)} \\`,
    `            --start-period=${seconds(startPeriod === 0 ? 30 : startPeriod)} --retries=${retries} \\`,
    `  ${cmd}`,
  ].join("\n");

  const compose = [
    "healthcheck:",
    `  test: ["CMD-SHELL", "curl -fsS http://localhost:${port}${path} || exit 1"]`,
    `  interval: ${seconds(interval)}`,
    `  timeout: ${seconds(timeout)}`,
    `  retries: ${retries}`,
    `  start_period: ${seconds(startPeriod === 0 ? 30 : startPeriod)}`,
    "",
    "# The reason to have one in Compose:",
    "# depends_on:",
    "#   db:",
    "#     condition: service_healthy",
  ].join("\n");

  return {
    verdict: {
      ok: false,
      title: `Unhealthy after about ${seconds(timeToUnhealthy)}`,
      detail:
        "Read the finding about what Docker does with the result before relying on this. The answer is nothing.",
    },
    findings,
    formatted: `${dockerfile}\n\n# --- or, in compose ---\n\n${compose}`,
    formattedLabel: "HEALTHCHECK",
    formattedNote:
      "The start period is set to 30s where none was given, because zero is almost never right.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Network address pools
// ---------------------------------------------------------------------------

const ipToInt = (ip: string): number | undefined => {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return undefined;
    n = n * 256 + Number(p);
  }
  return n;
};

const intToIp = (n: number): string => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");

interface Range {
  low: number;
  high: number;
  label: string;
}

const rangeOf = (cidr: string): Range | undefined => {
  const [ip, lenText] = cidr.split("/");
  const base = ipToInt(ip ?? "");
  const len = Number(lenText);
  if (base === undefined || !/^\d{1,2}$/.test(lenText ?? "") || len > 32) return undefined;
  const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
  const low = (base & mask) >>> 0;
  return { low, high: low + 2 ** (32 - len) - 1, label: cidr };
};

/** Docker's built-in pools, in the order it allocates from them. */
const DEFAULT_POOLS: { base: string; size: number }[] = [
  ...Array.from({ length: 15 }, (_, i) => ({ base: `172.${17 + i}.0.0/16`, size: 16 })),
  { base: "192.168.0.0/16", size: 20 },
];

export const calculateNetworkSubnets = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      "Give the number of networks you need, and any ranges Docker must avoid, one CIDR per line.",
    );
  }

  const wanted = Number(/(\d+)\s*networks?/i.exec(src)?.[1] ?? /^\s*(\d+)\s*$/m.exec(src)?.[1] ?? "0");
  const avoid = [...src.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2})\b/g)]
    .map((m) => rangeOf(m[1]!))
    .filter((r): r is Range => r !== undefined);

  if (wanted === 0 && avoid.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to work out",
        detail:
          "Give a number of networks, e.g. 40 networks, or the CIDRs Docker must stay out of, one per line.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  // How many /16s and /20s the defaults actually provide.
  const fromSlash16 = 15;
  const fromSlash20 = 16;
  const capacity = fromSlash16 + fromSlash20;

  rows.push("Docker's built-in pools, in allocation order:");
  rows.push(`  172.17.0.0/16 through 172.31.0.0/16   ${fromSlash16} networks, one /16 each`);
  rows.push(`  192.168.0.0/16 carved into /20s        ${fromSlash20} networks`);
  rows.push(`  total                                  ${capacity} networks`);
  rows.push("");

  if (wanted > 0) {
    rows.push(`You asked for ${wanted}, which ${wanted > capacity ? "EXCEEDS" : "fits within"} that.`);
    if (wanted > capacity) {
      add({
        id: "DOCKER_NET_POOL_EXHAUSTED",
        severity: "critical",
        lens: "reliability",
        title: `${wanted} networks is more than the ${capacity} the defaults provide`,
        resource: "default-address-pools",
        detail:
          "Past the last pool, docker network create and docker compose up fail with \"could not find an available, non-overlapping IPv4 address pool among the defaults to assign to the network\". It reads like a bug and it is a capacity limit. Every compose project creates a network, so a machine running many stacks reaches it sooner than the number of applications suggests.",
        fix:
          "Set default-address-pools in /etc/docker/daemon.json with a larger base and a smaller size, then restart the daemon. A base of 10.100.0.0/16 with size 24 gives 256 networks in a range nothing else usually claims.",
      });
    }
  }

  // Overlap between the defaults and whatever must be avoided.
  const overlaps: string[] = [];
  for (const pool of DEFAULT_POOLS) {
    const r = rangeOf(pool.base)!;
    for (const a of avoid) {
      if (r.low <= a.high && a.low <= r.high) {
        overlaps.push(`${pool.base} overlaps ${a.label}`);
      }
    }
  }

  if (overlaps.length > 0) {
    rows.push("", "Overlaps with what you asked Docker to avoid:", ...overlaps.map((o) => `  ${o}`));
    add({
      id: "DOCKER_NET_OVERLAPS_ROUTED_RANGE",
      severity: "critical",
      lens: "reliability",
      title: `${overlaps.length} default pool${overlaps.length === 1 ? "" : "s"} overlap a range you need routed`,
      resource: overlaps[0]!,
      detail:
        "When a Docker network takes a range the host also routes elsewhere, the host's route to the container network wins. The symptom is that one internal service, or one VPN subnet, becomes unreachable from that machine while everything else works, and nothing in the application changed. 172.17.0.0/16 is the commonest casualty because it is the default bridge and a very popular corporate range.",
      fix:
        "Set default-address-pools in daemon.json to a base that does not overlap, and recreate the existing networks: the pools only apply to networks created afterwards.",
    });
  } else if (avoid.length > 0) {
    rows.push("", `No overlap with the ${avoid.length} range${avoid.length === 1 ? "" : "s"} given.`);
  }

  add({
    id: "DOCKER_NET_COMPOSE_LEAKS_NETWORKS",
    severity: "medium",
    lens: "cost",
    title: "Every compose project holds a network until it is brought down properly",
    resource: "docker compose",
    detail:
      "docker compose up creates one, and only docker compose down removes it. Deleting the project directory, or stopping the containers by hand, leaves the network allocated and counting against the pool. docker network ls on a busy build machine usually shows a long list of networks nothing is using.",
    fix: "docker network prune, and use docker compose down rather than stopping containers individually.",
  });

  add({
    id: "DOCKER_NET_POOLS_ARE_NOT_RETROACTIVE",
    severity: "high",
    lens: "validity",
    title: "Changing default-address-pools does not move networks that already exist",
    resource: "daemon.json",
    detail:
      "The setting is consulted when a network is created. Existing networks keep their subnets across a daemon restart, so editing the file and restarting appears to do nothing at all, which is where most of the time on this goes.",
    fix:
      "After changing it, remove and recreate the affected networks. For the default bridge specifically, set bip in daemon.json instead, because that one is not created from the pools.",
  });

  return {
    verdict: {
      ok: overlaps.length === 0 && wanted <= capacity,
      title:
        wanted > capacity
          ? `${wanted} networks needed, ${capacity} available`
          : overlaps.length > 0
            ? `${overlaps.length} overlap${overlaps.length === 1 ? "" : "s"} with a routed range`
            : `${capacity} networks available by default`,
      detail:
        "The defaults are fine for a laptop and run out on anything running many stacks or sitting on a corporate network.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Address pools",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. docker history
// ---------------------------------------------------------------------------

const parseHistorySize = (text: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)\s*([kKmMgG]?)B$/.exec(text.trim());
  if (m === null) return undefined;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  return n * (unit === "g" ? 1024 ** 3 : unit === "m" ? 1024 ** 2 : unit === "k" ? 1024 : 1);
};

const humanSize = (bytes: number): string =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : bytes === 0
        ? "0 B"
        : `${(bytes / 1024).toFixed(0)} kB`;

export const analyzeDockerHistory = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("analyze", "Paste the output of docker history, ideally with --no-trunc.");
  }

  interface Row {
    command: string;
    size: number;
    line: number;
  }

  const rows: Row[] = [];
  let truncated = false;
  let missingIds = 0;

  for (const [i, raw] of src.split("\n").entries()) {
    const text = raw.trimEnd();
    if (text.trim() === "" || /^IMAGE\s+CREATED/i.test(text)) continue;
    // The size is the last size-shaped token on the line.
    const sizes = [...text.matchAll(/(\d+(?:\.\d+)?\s*[kKmMgG]?B)\b/g)];
    if (sizes.length === 0) continue;
    const last = sizes[sizes.length - 1]!;
    const size = parseHistorySize(last[1]!);
    if (size === undefined) continue;
    if (/^<missing>/.test(text.trim())) missingIds++;
    if (text.includes("…") || text.includes("...")) truncated = true;
    // Everything between the created column and the size is the command.
    const command = text.slice(0, last.index).replace(/^\S+\s+\S+.*?ago\s*/, "").trim();
    rows.push({ command, size, line: i + 1 });
  }

  if (rows.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No layers found",
        detail:
          "Looking for lines from docker history, each ending in a size such as 126MB or 0B. The default output includes a header row, which is fine to paste.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const total = rows.reduce((n, r) => n + r.size, 0);
  const sorted = [...rows].sort((a, b) => b.size - a.size);
  const biggest = sorted[0]!;

  // The command text is rendered back to the reader, so a credential inside it
  // has to be removed here rather than only kept out of the findings. This is
  // the one place a history analyzer could leak the thing it warns about.
  const redact = (command: string): string =>
    command.replace(
      /\b([A-Za-z_][\w.-]*)=(\S+)/g,
      (all, key: string) => (SECRET_KEY.test(key) ? `${key}=<redacted>` : all),
    );

  const table = sorted
    .slice(0, 12)
    .map((r) => `${humanSize(r.size).padStart(9)}  ${redact(r.command).slice(0, 70)}`)
    .join("\n");

  add({
    id: "DOCKER_HISTORY_BIGGEST_LAYER",
    severity: "info",
    lens: "cost",
    title: `The largest layer is ${humanSize(biggest.size)}, ${
      total === 0 ? "" : `${Math.round((biggest.size / total) * 100)}% of the image`
    }`,
    resource: redact(biggest.command).slice(0, 60),
    detail: `Total across ${rows.length} layers is ${humanSize(total)}. That is the extracted size, which is what fills the disk; the compressed download is smaller and is what the manifest reports.`,
    fix: "Attack the largest layer first. Everything else is noise until that one is dealt with.",
  });

  // A delete AFTER an add: the classic non-saving.
  const addIndex = rows.findIndex((r) => /\b(apt-get install|yum install|apk add|curl|wget|COPY|ADD)\b/.test(r.command));
  const rmIndex = rows.findIndex((r) => /\brm\s+-rf?\b/.test(r.command));
  if (addIndex !== -1 && rmIndex !== -1 && rmIndex > addIndex) {
    add({
      id: "DOCKER_HISTORY_DELETE_DOES_NOT_SHRINK",
      severity: "high",
      lens: "cost",
      title: "A later layer deletes files an earlier layer added, which saves nothing",
      resource: redact(rows[rmIndex]!.command).slice(0, 60),
      line: rows[rmIndex]!.line,
      detail:
        "Every layer is kept. A file added in one layer and removed in a later one is still in the image and still downloaded on every pull; the removal only hides it from the filesystem view. This is why a RUN that installs, builds and cleans up in three separate instructions produces a much larger image than the same commands joined with &&.",
      fix:
        "Do the install, the build and the cleanup in ONE RUN, joined with &&. Better still, use a multi-stage build and copy only the artefact into the final stage.",
      evidence: buildExcerpt(src, rows[rmIndex]!.line),
    });
  }

  const leaky = rows.filter((r) => SECRET_KEY.test(r.command) && /=/.test(r.command));
  if (leaky.length > 0) {
    add({
      id: "DOCKER_HISTORY_SECRET",
      severity: "critical",
      lens: "security",
      title: `${leaky.length} layer${leaky.length === 1 ? "" : "s"} record a credential-shaped assignment`,
      resource: "history",
      detail:
        "You are reading it from docker history, and so can anybody who can pull the image. A build argument is the usual source: its value is recorded here whether or not the file it wrote survived.",
      fix:
        "Rotate the credential, then rebuild with RUN --mount=type=secret. The published image cannot be repaired.",
      evidence: `${leaky.length} layer(s) matched. The values are deliberately not shown.`,
    });
  }

  if (truncated) {
    add({
      id: "DOCKER_HISTORY_TRUNCATED",
      severity: "medium",
      lens: "validity",
      title: "This output is truncated, so the commands are cut off",
      resource: "--no-trunc",
      detail:
        "docker history shortens the CREATED BY column to fit the terminal, which usually removes the part of the command that explains the size. It also means a credential further along the line is hidden here and still in the image.",
      fix: "Re-run with docker history --no-trunc and paste that.",
    });
  }

  if (missingIds > 0) {
    add({
      id: "DOCKER_HISTORY_MISSING_IS_NORMAL",
      severity: "info",
      lens: "validity",
      title: `${missingIds} layer${missingIds === 1 ? " shows" : "s show"} <missing> as the image id, which is normal`,
      resource: "<missing>",
      detail:
        "Intermediate image ids are only kept for images built locally. For anything pulled from a registry the parent ids are not transferred, so every layer below the top shows <missing>. It does not mean anything is absent or corrupt.",
      fix: "Nothing to change.",
    });
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title: `${rows.length} layers, ${humanSize(total)}`,
      detail:
        "Sizes here are the extracted layers. The compressed download is smaller, which is why this never matches what the registry reports.",
    },
    findings,
    formatted: table,
    formattedLabel: "Largest layers",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. docker run to compose
// ---------------------------------------------------------------------------

const yamlList = (name: string, items: string[], indent = "    "): string[] =>
  items.length === 0 ? [] : [`${indent}${name}:`, ...items.map((i) => `${indent}  - ${JSON.stringify(i)}`)];

export const convertRunToCompose = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("convert", "Paste a docker run command.");
  }

  const parsed = parseDockerRun(src);
  if ("error" in parsed) {
    return {
      verdict: { ok: false, title: "Could not read the command", detail: parsed.error },
      findings: [],
    };
  }
  const spec = parsed as DockerRunSpec;

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const flag = (n: string) => spec.flags.get(n) ?? [];
  const name = flag("name")[0] ?? "app";

  const lines: string[] = ["services:", `  ${name}:`, `    image: ${spec.image}`];

  if (spec.entrypoint !== undefined) lines.push(`    entrypoint: ${JSON.stringify(spec.entrypoint)}`);
  if (spec.cmd.length > 0) lines.push(`    command: ${JSON.stringify(spec.cmd)}`);
  lines.push(...yamlList("ports", flag("publish").concat(flag("p"))));
  lines.push(...yamlList("volumes", flag("volume").concat(flag("v"))));
  lines.push(...yamlList("environment", flag("env").concat(flag("e"))));
  if (flag("env-file").length > 0) lines.push(...yamlList("env_file", flag("env-file")));
  if (flag("network").length > 0) lines.push(`    network_mode: ${flag("network")[0]}`);
  if (flag("user").length > 0) lines.push(`    user: ${JSON.stringify(flag("user")[0])}`);
  if (flag("workdir").length > 0) lines.push(`    working_dir: ${JSON.stringify(flag("workdir")[0])}`);
  if (flag("memory").length > 0) lines.push(`    mem_limit: ${flag("memory")[0]}`);
  if (flag("cpus").length > 0) lines.push(`    cpus: ${JSON.stringify(flag("cpus")[0])}`);

  const restart = flag("restart")[0];
  lines.push(`    restart: ${restart ?? "unless-stopped"}`);
  if (restart === undefined) {
    add({
      id: "DOCKER_RUN2COMPOSE_RESTART_ADDED",
      severity: "info",
      lens: "reliability",
      title: "A restart policy has been added, because a compose service is meant to stay up",
      resource: "restart",
      detail:
        "docker run defaults to no restart, which is right for a one-off command and wrong for a service defined in a file that somebody will bring up and walk away from. unless-stopped is the usual choice: it survives a reboot and respects a deliberate stop.",
      fix: "Change it or remove it if this really is a one-off.",
    });
  }

  const invocationOnly = ["rm", "detach", "d", "interactive", "i", "tty", "t"].filter(
    (b) => spec.booleans.has(b),
  );
  if (invocationOnly.length > 0) {
    add({
      id: "DOCKER_RUN2COMPOSE_INVOCATION_FLAGS",
      severity: "medium",
      lens: "validity",
      title: `${invocationOnly.map((f) => `-${f.length === 1 ? "" : "-"}${f}`).join(", ")} ${invocationOnly.length === 1 ? "has" : "have"} no place in a compose file`,
      resource: invocationOnly.join(", "),
      detail:
        "These describe how you are invoking the command, not what the service is. --rm has no equivalent at all; -d is docker compose up -d; -it maps to stdin_open and tty, which are only meaningful for a service you attach to deliberately.",
      fix:
        "Drop them. Use docker compose up -d for detaching, and add stdin_open: true and tty: true only if the service genuinely needs a terminal.",
    });
  }

  if (spec.booleans.has("privileged")) {
    add({
      id: "DOCKER_RUN2COMPOSE_PRIVILEGED",
      severity: "critical",
      lens: "security",
      title: "--privileged carries across, and is worth removing while you are here",
      resource: "privileged",
      detail:
        "It disables essentially every isolation feature at once: all capabilities, device access, and the seccomp and AppArmor profiles. It is almost always a blunt fix for one missing capability or one device, and moving to compose is a good moment to find out which.",
      fix:
        "Replace it with the specific cap_add entries or devices the container actually needs, and test with those alone.",
    });
    lines.push("    privileged: true");
  }

  if (flag("link").length > 0) {
    add({
      id: "DOCKER_RUN2COMPOSE_LINK_DEPRECATED",
      severity: "high",
      lens: "validity",
      title: "--link is deprecated and compose does not need it",
      resource: "--link",
      detail:
        "Services on the same compose network resolve each other by service name through Docker's embedded DNS, which is what --link was approximating. The links key still exists in the compose spec and is deprecated there too.",
      fix: "Delete it. Put both services in the same compose file and refer to the other by its service name.",
    });
  }

  if (flag("network").length > 0 && flag("network")[0] !== "host" && flag("network")[0] !== "none") {
    add({
      id: "DOCKER_RUN2COMPOSE_NETWORK_MODE",
      severity: "medium",
      lens: "validity",
      title: "network_mode is not the same as a compose network",
      resource: "network_mode",
      detail:
        "network_mode attaches to something that already exists and is incompatible with the networks key and with links. Compose creates its own network per project and puts every service on it, which is usually what you want and is why most compose files have no network configuration at all.",
      fix:
        "Remove network_mode unless the container genuinely needs an external or host network, and let compose's default network do the work.",
    });
  }

  const secretEnv = flag("env")
    .concat(flag("e"))
    .map((e) => e.split("=")[0] ?? "")
    .filter((k) => SECRET_KEY.test(k));
  if (secretEnv.length > 0) {
    add({
      id: "DOCKER_RUN2COMPOSE_SECRET_IN_FILE",
      severity: "high",
      lens: "security",
      title: `${secretEnv.join(", ")} would be written into the compose file`,
      resource: secretEnv.join(", "),
      detail:
        "A value that was on a command line is now in a file that gets committed. Compose files are shared and versioned in a way shell history is not, so this converts a transient exposure into a permanent one.",
      fix:
        "Reference it instead: environment: [ 'API_KEY=${API_KEY}' ] with the value in a gitignored .env, or use env_file.",
    });
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title: `Service ${name} from ${spec.image}`,
      detail:
        "Flags that describe how you ran the command rather than what the service is have been dropped, and named in the findings.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "compose.yaml",
    formattedNote: "Compose resolves relative volume paths against the compose file, not your shell.",
    formattedApply: false,
  };
};
