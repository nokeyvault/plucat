// Four tools for reading and converting definitions that already exist.
//
//   convertComposeToRun   - a compose service as docker run commands, with the
//                           things that have NO equivalent named: depends_on
//                           ordering, health conditions, and DNS by name.
//   migrateComposeVersion - the top-level `version:` key is obsolete and now
//                           produces a warning on every command.
//   viewComposeNetworks   - who can reach whom. Every service on the default
//                           network reaches every other by name, on any port,
//                           whether or not it is published or exposed.
//   explainDockerCommand  - every flag in a pasted command, with the ones that
//                           hand out the host flagged.

import { type AnalysisResult, type Finding } from "./findings";
import { parseYaml } from "./yaml-lint";
import { parseDockerRun, type DockerRunSpec } from "./docker-run";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const readCompose = (
  src: string,
): { services: Obj; doc: Obj } | { error: string } => {
  const parsed = parseYaml(src);
  if (!parsed.verdict.ok) return { error: parsed.verdict.detail };
  const doc = (parsed.documents[0] ?? {}) as Obj;
  const services = isObj(doc.services) ? doc.services : {};
  if (Object.keys(services).length === 0) {
    return { error: "No services found. A compose file needs a services mapping." };
  }
  return { services, doc };
};

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x)) : v === undefined ? [] : [String(v)];

// ---------------------------------------------------------------------------
// 1. Compose to docker run
// ---------------------------------------------------------------------------

export const convertComposeToRun = (src: string): AnalysisResult => {
  if (src.trim() === "") return empty("convert", "Paste a compose file.");

  const read = readCompose(src);
  if ("error" in read) {
    return { verdict: { ok: false, title: "Could not read the compose file", detail: read.error }, findings: [] };
  }
  const { services } = read;

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const names = Object.keys(services);
  const out: string[] = [
    "# Compose creates a network per project and puts every service on it.",
    "# docker run does not, so this has to come first or nothing resolves by name.",
    "docker network create myproject_default",
    "",
  ];

  let anyDependsOn = false;
  let anyHealthCondition = false;
  let anyInterpolation = /\$\{/.test(src);
  let anyRelative = false;

  for (const name of names) {
    const svc = isObj(services[name]) ? (services[name] as Obj) : {};
    const parts = ["docker run -d", `--name ${name}`, "--network myproject_default"];

    if (typeof svc.restart === "string") parts.push(`--restart ${svc.restart}`);
    if (typeof svc.user === "string") parts.push(`--user ${svc.user}`);
    if (typeof svc.working_dir === "string") parts.push(`--workdir ${svc.working_dir}`);
    if (typeof svc.mem_limit === "string") parts.push(`--memory ${svc.mem_limit}`);
    for (const p of asList(svc.ports)) parts.push(`-p ${p}`);
    for (const v of asList(svc.volumes)) {
      if (v.startsWith(".")) anyRelative = true;
      parts.push(`-v ${v}`);
    }
    const env = svc.environment;
    if (Array.isArray(env)) for (const e of env) parts.push(`-e ${e}`);
    else if (isObj(env)) for (const [k, v] of Object.entries(env)) parts.push(`-e ${k}=${String(v)}`);
    for (const f of asList(svc.env_file)) parts.push(`--env-file ${f}`);

    if (svc.depends_on !== undefined) {
      anyDependsOn = true;
      if (isObj(svc.depends_on)) {
        for (const dep of Object.values(svc.depends_on)) {
          if (isObj(dep) && dep.condition === "service_healthy") anyHealthCondition = true;
        }
      }
    }

    if (typeof svc.image === "string") parts.push(svc.image);
    else parts.push(`# no image: this service is BUILT, so build it first and tag it`);

    if (Array.isArray(svc.command)) parts.push(svc.command.map((c) => String(c)).join(" "));
    else if (typeof svc.command === "string") parts.push(svc.command);

    out.push(parts.join(" \\\n  "), "");
  }

  add({
    id: "COMPOSE2RUN_NETWORK_IS_NOT_AUTOMATIC",
    severity: "critical",
    lens: "validity",
    title: "Compose creates the network and the name resolution; docker run does neither",
    resource: "network",
    detail:
      "Every service in a compose project joins one network and reaches every other by its service name through Docker's embedded DNS. With docker run there is no project and no network, so a container referring to another by name gets a DNS failure. The default bridge network does not provide name resolution at all, which is why the containers have to share a user-defined one.",
    fix:
      "Create the network first and pass --network to every container, which the output above does. Names then resolve exactly as they did.",
  });

  if (anyDependsOn) {
    add({
      id: "COMPOSE2RUN_NO_DEPENDS_ON",
      severity: "high",
      lens: "reliability",
      title: "depends_on has no equivalent, so the ordering is now yours to enforce",
      resource: "depends_on",
      detail: anyHealthCondition
        ? "The short form only waits for the container to START, which these commands reproduce by running in order. The long form with condition: service_healthy waits for the healthcheck to pass, and there is no docker run flag for that at all: you have to poll docker inspect yourself, or let the application retry its connection."
        : "The short form only waits for the container to start, not to be ready, so running these in order is a faithful reproduction of what compose was doing. It was never a readiness guarantee.",
      fix:
        "Run them in the order above. For a real readiness wait, make the application retry its connections, which is the answer in compose too.",
    });
  }

  if (anyRelative) {
    add({
      id: "COMPOSE2RUN_RELATIVE_PATHS_MOVE",
      severity: "high",
      lens: "validity",
      title: "A relative volume path means something different to docker run",
      resource: "volumes",
      detail:
        "Compose resolves it against the compose file's directory. docker run resolves it against whatever directory you are in when you type the command, and -v creates a missing host path as an empty root-owned directory rather than failing. So the same string silently mounts nothing.",
      fix: "Make the paths absolute before running these, or run them from the compose file's directory.",
    });
  }

  if (anyInterpolation) {
    add({
      id: "COMPOSE2RUN_INTERPOLATION_IS_COMPOSE",
      severity: "high",
      lens: "validity",
      title: "${ } in a compose file is resolved by Compose, not by your shell",
      resource: "interpolation",
      detail:
        "Compose reads .env from the project directory and substitutes before parsing. Your shell reads only its own environment and knows nothing about that file, so the same expression expands to something else, or to nothing, once it is on a command line.",
      fix: "Substitute the values yourself before running these, and check nothing came out empty.",
    });
  }

  add({
    id: "COMPOSE2RUN_ONE_WAY",
    severity: "info",
    lens: "reliability",
    title: "This direction loses things the other does not",
    resource: "conversion",
    detail:
      "A compose file describes a set of services and their relationships. A list of docker run commands describes a sequence of invocations, and the relationships have to live in somebody's head or in a shell script. Converting the other way adds structure; this way removes it.",
    fix: "Worth doing to understand what compose was doing, or for a host with no compose. Not worth doing as a migration.",
  });

  return {
    verdict: {
      ok: false,
      title: `${names.length} service${names.length === 1 ? "" : "s"}`,
      detail: "Run them in the order shown, after creating the network.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "docker run commands",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Compose version migration
// ---------------------------------------------------------------------------

export const migrateComposeVersion = (src: string): AnalysisResult => {
  if (src.trim() === "") return empty("migrate", "Paste a compose file with a version key.");

  const read = readCompose(src);
  if ("error" in read) {
    return { verdict: { ok: false, title: "Could not read the compose file", detail: read.error }, findings: [] };
  }
  const { services, doc } = read;

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const version = doc.version === undefined ? undefined : String(doc.version);

  if (version !== undefined) {
    add({
      id: "COMPOSE_VERSION_KEY_OBSOLETE",
      severity: "high",
      lens: "validity",
      title: `version: "${version}" is obsolete and warns on every command`,
      resource: "version",
      detail:
        "The Compose Specification dropped the top-level version key. Compose v2 prints a warning about it on every up, down and config, which is noise that trains people to ignore warnings. It also no longer selects a schema: v2 reads every file the same way regardless of what the key says.",
      fix: "Delete the line. Nothing else changes.",
    });
  }

  let anyLinks = false;
  let anyShortDependsOn = false;
  let anyContainerName = false;
  let anyDeploy = false;

  for (const [name, raw] of Object.entries(services)) {
    const svc = isObj(raw) ? raw : {};
    if (svc.links !== undefined) anyLinks = true;
    if (Array.isArray(svc.depends_on)) anyShortDependsOn = true;
    if (typeof svc.container_name === "string") anyContainerName = true;
    if (isObj(svc.deploy)) {
      const keys = Object.keys(svc.deploy);
      if (keys.some((k) => k !== "resources")) anyDeploy = true;
    }
    void name;
  }

  if (anyLinks) {
    add({
      id: "COMPOSE_LINKS_DEPRECATED",
      severity: "high",
      lens: "validity",
      title: "links is deprecated and has done nothing useful for years",
      resource: "links",
      detail:
        "Services on the same network already resolve each other by service name, which is what links was approximating in the days of the legacy bridge. It also forces a startup order as a side effect, which is the only behaviour anybody still relies on and is better expressed with depends_on.",
      fix: "Delete it. Add depends_on if the implied ordering mattered.",
    });
  }

  if (anyShortDependsOn) {
    add({
      id: "COMPOSE_DEPENDS_ON_SHORT_FORM",
      severity: "high",
      lens: "reliability",
      title: "The short depends_on waits for the container to start, not to be ready",
      resource: "depends_on",
      detail:
        "A database container is started within a second and accepts connections some time later. The short form is satisfied by the first, so the application starts, fails to connect, and exits. Everybody meets this once and concludes depends_on is broken; it is doing exactly what it says.",
      fix:
        "Use the long form with condition: service_healthy and give the dependency a healthcheck. Have the application retry as well, because nothing guarantees the dependency stays up.",
    });
  }

  if (anyContainerName) {
    add({
      id: "COMPOSE_CONTAINER_NAME_BLOCKS_SCALE",
      severity: "medium",
      lens: "reliability",
      title: "container_name prevents ever scaling that service",
      resource: "container_name",
      detail:
        "Docker container names are unique per host, so a fixed name means exactly one replica: docker compose up --scale fails outright. It also collides with any other project on the same host using the same name, which is how two unrelated stacks refuse to run together.",
      fix:
        "Remove it and let Compose name the containers project-service-N. Refer to the service by its service name, which works regardless.",
    });
  }

  if (anyDeploy) {
    add({
      id: "COMPOSE_DEPLOY_IS_MOSTLY_SWARM",
      severity: "medium",
      lens: "validity",
      title: "Most of the deploy key is ignored outside Swarm",
      resource: "deploy",
      detail:
        "replicas, placement, update_config and restart_policy under deploy are Swarm concepts and are silently ignored by docker compose up. deploy.resources IS honoured, which is the confusing part: one subkey works and the rest are decoration.",
      fix:
        "Keep deploy.resources for limits. Use the top-level restart: for restart behaviour, and delete the rest unless the file is genuinely deployed to Swarm.",
    });
  }

  const cleaned = src
    .split("\n")
    .filter((l) => !/^\s*version\s*:/.test(l))
    .join("\n")
    .replace(/^\n+/, "");

  add({
    id: "COMPOSE_SPEC_IS_THE_TARGET",
    severity: "info",
    lens: "validity",
    title: "There is one specification now, and no more 2.x versus 3.x",
    resource: "compose-spec",
    detail:
      "The split existed because 3.x was written for Swarm and dropped keys 2.x had, such as mem_limit. The Compose Specification merged them, so those keys work again and the version key that used to select between them means nothing.",
    fix: "Target the specification. mem_limit, cpus and the rest are fine at the service level again.",
  });

  const problems = findings.filter((f) => f.severity === "high");
  return {
    verdict: {
      ok: problems.length === 0,
      title:
        version === undefined
          ? "No version key, which is correct"
          : `version: "${version}" and ${problems.length} other thing${problems.length === 1 ? "" : "s"} to change`,
      detail: "Deleting the version key is the whole migration for most files.",
    },
    findings,
    formatted: version === undefined ? undefined : cleaned,
    formattedLabel: "Without the version key",
    formattedApply: true,
  };
};

// ---------------------------------------------------------------------------
// 3. Compose networks and ports
// ---------------------------------------------------------------------------

export const viewComposeNetworks = (src: string): AnalysisResult => {
  if (src.trim() === "") return empty("view", "Paste a compose file.");

  const read = readCompose(src);
  if ("error" in read) {
    return { verdict: { ok: false, title: "Could not read the compose file", detail: read.error }, findings: [] };
  }
  const { services, doc } = read;

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  const onDefault: string[] = [];
  const publishedWide: string[] = [];

  for (const [name, raw] of Object.entries(services)) {
    const svc = isObj(raw) ? raw : {};
    const nets = isObj(svc.networks)
      ? Object.keys(svc.networks)
      : Array.isArray(svc.networks)
        ? svc.networks.map((n) => String(n))
        : ["default"];
    if (nets.includes("default")) onDefault.push(name);

    const ports = asList(svc.ports);
    for (const p of ports) {
      const parts = p.split(":");
      if (parts.length < 3) publishedWide.push(`${name} ${p}`);
    }

    rows.push(
      `${name.padEnd(18)} networks: ${nets.join(", ").padEnd(22)} published: ${
        ports.length === 0 ? "(none)" : ports.join(", ")
      }`,
    );
    const exposed = asList(svc.expose);
    if (exposed.length > 0) {
      rows.push(`${" ".repeat(18)} expose:   ${exposed.join(", ")}  (documentation only)`);
    }
  }

  if (onDefault.length > 1) {
    add({
      id: "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING",
      severity: "high",
      lens: "security",
      title: `${onDefault.length} services share the default network, so each can reach every other on ANY port`,
      resource: onDefault.join(", "),
      detail:
        "Compose puts every service on one network unless told otherwise, and there is no filtering on it. So the frontend can open a connection to the database's port directly, whether or not it is published and whether or not it is listed under expose. Publishing and exposing are about the HOST; between containers on a shared network everything is reachable.",
      fix:
        "Give the services separate networks and attach each only to what it needs. A frontend network and a backend network, with the database only on the backend one, is the usual shape.",
    });
  }

  if (publishedWide.length > 0) {
    add({
      id: "COMPOSE_NET_PUBLISHED_ON_EVERY_INTERFACE",
      severity: "critical",
      lens: "security",
      title: `${publishedWide.length} published port${publishedWide.length === 1 ? "" : "s"} bind every interface`,
      resource: publishedWide.join(", "),
      detail:
        "A ports entry with no host address binds 0.0.0.0, and Docker's forwarding rules sit in front of the host firewall, so the port answers from the network even with a default-deny policy. On a host with a public address that is the service published to the internet.",
      fix:
        'Write the host address: "127.0.0.1:5432:5432". For anything behind a reverse proxy on the same host that is the correct form, and it needs no firewall rule at all.',
    });
  }

  add({
    id: "COMPOSE_NET_EXPOSE_DOES_NOTHING",
    severity: "info",
    lens: "validity",
    title: "expose publishes nothing and blocks nothing",
    resource: "expose",
    detail:
      "It is documentation, inherited from the Dockerfile's EXPOSE. It does not open a port on the host and it does not restrict access between containers, both of which people assume at different times.",
    fix: "Use ports for the host. Use separate networks to restrict what containers can reach.",
  });

  const declared = isObj(doc.networks) ? doc.networks : {};
  const internal = Object.entries(declared).filter(([, v]) => isObj(v) && v.internal === true);
  if (internal.length > 0) {
    add({
      id: "COMPOSE_NET_INTERNAL_BLOCKS_EGRESS",
      severity: "info",
      lens: "security",
      title: `${internal.map(([n]) => n).join(", ")} ${internal.length === 1 ? "is" : "are"} internal, so containers on ${internal.length === 1 ? "it" : "them"} have no outbound route`,
      resource: internal.map(([n]) => n).join(", "),
      detail:
        "An internal network has no gateway to the outside, so a container on it alone cannot reach the internet at all. That is a genuinely useful control for a database, and it also breaks anything that expected to fetch updates or call an external API, usually at the least convenient moment.",
      fix: "Attach anything needing egress to a second, non-internal network as well.",
    });
  } else if (Object.keys(services).length > 1) {
    add({
      id: "COMPOSE_NET_NO_INTERNAL_NETWORK",
      severity: "medium",
      lens: "security",
      title: "Nothing here is on an internal network, so every container can reach the internet",
      resource: "internal",
      detail:
        "A database container with outbound access is a database container that can exfiltrate. It rarely needs any egress at all, and internal: true on its network removes the route entirely rather than relying on rules somebody has to maintain.",
      fix: "Put the data services on a network marked internal: true.",
    });
  }

  return {
    verdict: {
      ok: publishedWide.length === 0 && onDefault.length <= 1,
      title: `${Object.keys(services).length} service${Object.keys(services).length === 1 ? "" : "s"}, ${publishedWide.length} published on every interface`,
      detail:
        "Published ports are about the host. What containers can reach is decided entirely by which networks they share.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Services, networks and ports",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. Command explainer
// ---------------------------------------------------------------------------

interface FlagNote {
  what: string;
  danger?: { title: string; detail: string; fix: string; severity: Finding["severity"] };
}

const FLAGS: Record<string, FlagNote> = {
  d: { what: "detach: run in the background and print the container id" },
  detach: { what: "detach: run in the background" },
  rm: { what: "remove the container when it exits, so nothing is left to inspect afterwards" },
  it: { what: "interactive with a TTY, which is what makes a shell usable" },
  name: { what: "a fixed container name, which must be unique on the host" },
  p: { what: "publish a container port on the host" },
  publish: { what: "publish a container port on the host" },
  v: { what: "mount a volume or a host path" },
  volume: { what: "mount a volume or a host path" },
  e: { what: "set an environment variable" },
  env: { what: "set an environment variable" },
  "env-file": { what: "read environment variables from a file" },
  restart: { what: "the restart policy" },
  user: { what: "the user to run as, ideally a numeric UID" },
  workdir: { what: "the working directory inside the container" },
  entrypoint: { what: "override the image's ENTRYPOINT" },
  memory: { what: "a memory limit. Without --memory-swap it allows twice this in memory plus swap" },
  cpus: { what: "a CPU ceiling, which is a quota over a period rather than a share" },
  init: { what: "insert a minimal init as PID 1, which reaps zombies and forwards signals" },
  privileged: {
    what: "disable essentially all isolation",
    danger: {
      severity: "critical",
      title: "--privileged gives the container the host",
      detail:
        "It grants every capability, access to every device, and turns off the seccomp and AppArmor profiles at once. A process inside can load kernel modules and mount the host filesystem, so it is equivalent to root on the host with extra steps.",
      fix: "Work out which single capability or device is actually needed and grant that instead, with --cap-add or --device.",
    },
  },
  "cap-add": {
    what: "grant a Linux capability",
    danger: {
      severity: "high",
      title: "--cap-add widens what the container can do to the kernel",
      detail:
        "SYS_ADMIN in particular is close to privileged on its own: it permits mount, and mount permits reaching the host filesystem. NET_ADMIN and SYS_PTRACE are also far broader than they sound.",
      fix: "Check whether the specific capability is really needed, and drop everything else with --cap-drop=ALL first.",
    },
  },
  network: {
    what: "which network the container joins",
  },
  net: { what: "which network the container joins" },
  pid: {
    what: "the PID namespace to use",
    danger: {
      severity: "critical",
      title: "--pid=host puts the container in the host's process namespace",
      detail:
        "It can see and signal every process on the machine, and read anything those processes have in /proc, which includes environment variables and therefore other services' credentials.",
      fix: "Remove it. If this is a monitoring agent that genuinely needs it, make sure nothing else runs in that container.",
    },
  },
  "security-opt": {
    what: "adjust the security profiles",
    danger: {
      severity: "high",
      title: "--security-opt is usually used to turn a protection off",
      detail:
        "seccomp=unconfined removes the syscall filter that blocks around forty dangerous calls by default, and apparmor=unconfined removes the mandatory access control profile. Both are occasionally necessary and are usually a workaround for something not yet diagnosed.",
      fix: "Find which syscall is being blocked, with a seccomp audit profile, and write a profile that allows just that.",
    },
  },
};

export const explainDockerCommand = (src: string): AnalysisResult => {
  if (src.trim() === "") return empty("explain", "Paste a docker run command.");

  const parsed = parseDockerRun(src);
  if ("error" in parsed) {
    return { verdict: { ok: false, title: "Could not read the command", detail: parsed.error }, findings: [] };
  }
  const spec = parsed as DockerRunSpec;

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  const seen = new Set<string>();

  const explain = (name: string, value?: string) => {
    const note = FLAGS[name];
    const dash = name.length === 1 ? "-" : "--";
    rows.push(
      `${dash}${name}${value === undefined ? "" : ` ${value}`}`.padEnd(38) +
        (note?.what ?? "not a flag this page has a note for"),
    );
    if (note?.danger !== undefined && !seen.has(name)) {
      seen.add(name);
      add({
        id: `DOCKER_EXPLAIN_${name.toUpperCase().replace(/-/g, "_")}`,
        severity: note.danger.severity,
        lens: "security",
        title: note.danger.title,
        resource: `${dash}${name}${value === undefined ? "" : `=${value}`}`,
        detail: note.danger.detail,
        fix: note.danger.fix,
      });
    }
  };

  for (const b of spec.booleans) explain(b);
  for (const [name, values] of spec.flags) for (const v of values) explain(name, v);

  // The socket mount, which is not a flag but a value.
  const mounts = [...(spec.flags.get("volume") ?? []), ...(spec.flags.get("v") ?? [])];
  if (mounts.some((m) => m.includes("/var/run/docker.sock"))) {
    add({
      id: "DOCKER_EXPLAIN_SOCKET_MOUNT",
      severity: "critical",
      lens: "security",
      title: "Mounting the Docker socket is equivalent to giving away root on the host",
      resource: "/var/run/docker.sock",
      detail:
        "Anything that can talk to the socket can start a container with --privileged and the host's root filesystem mounted, so the isolation is decorative. This is true whether the mount is read-only, because the API is a socket rather than a file and read-only does not stop a write to it.",
      fix:
        "Use a socket proxy that allows only the specific API calls needed, or a rootless alternative. Read-only on this mount buys nothing.",
    });
  }

  const netHost = [...(spec.flags.get("network") ?? []), ...(spec.flags.get("net") ?? [])].includes("host");
  if (netHost) {
    add({
      id: "DOCKER_EXPLAIN_NETWORK_HOST",
      severity: "high",
      lens: "security",
      title: "--network host removes network isolation entirely",
      resource: "--network host",
      detail:
        "The container shares the host's network namespace, so -p does nothing, every port the process opens is open on the host directly, and it can reach anything the host can, including services bound to 127.0.0.1 that were meant to be local only.",
      fix:
        "Use a normal bridge network and publish the ports you need. Host networking is for cases where the port set is genuinely dynamic.",
    });
  }

  if (rows.length === 0) {
    return {
      verdict: { ok: false, title: "No flags found", detail: "Paste a command with some flags on it." },
      findings,
    };
  }

  rows.push("", `image${" ".repeat(33)}${spec.image}`);
  if (spec.cmd.length > 0) rows.push(`arguments${" ".repeat(29)}${spec.cmd.join(" ")}`);

  const dangerous = findings.filter((f) => f.severity === "critical" || f.severity === "high").length;
  return {
    verdict: {
      ok: dangerous === 0,
      title:
        dangerous === 0
          ? `${rows.length - 1} flag${rows.length - 1 === 1 ? "" : "s"}, nothing that hands over the host`
          : `${dangerous} flag${dangerous === 1 ? "" : "s"} worth arguing about`,
      detail:
        "Everything after the image name is arguments to the container, not to Docker, which is the commonest reason a flag appears to be ignored.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Flags",
    formattedApply: false,
  };
};
