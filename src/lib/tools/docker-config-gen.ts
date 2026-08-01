// Three generators for configuration that Docker's defaults get wrong or leave
// out entirely.
//
//   generateLoggingConfig - the json-file driver has NO rotation by default, so
//                           container logs grow until the disk is full. That is
//                           the single commonest way a Docker host dies.
//   generateNonRootUser   - a USER directive, with the ownership and placement
//                           that make it work rather than break the build.
//   generateOciLabels     - org.opencontainers.image.*, including the one label
//                           that actually does something: source, which is what
//                           links a GHCR package to its repository.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import type { SpecSection } from "./spec-form";
import { formGeneratorFor } from "./spec-form";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const kv = (src: string, name: string): string | undefined =>
  new RegExp(`^\\s*${name}\\s*[:=]\\s*(.+?)\\s*$`, "im").exec(src)?.[1];

// ---------------------------------------------------------------------------
// 1. Logging driver
// ---------------------------------------------------------------------------

interface DriverNote {
  what: string;
  detail: string;
  fix: string;
  severity: Finding["severity"];
}

const DRIVERS: Record<string, DriverNote> = {
  "json-file": {
    what: "the default, and it does not rotate unless you tell it to",
    detail:
      "Every line a container writes to stdout or stderr is appended to a JSON file under /var/lib/docker/containers, forever. A chatty container fills the disk, and because it is the Docker data root that fills, the daemon itself stops working and so does every other container on the host. The logs also survive the container until it is removed.",
    fix: "Set max-size and max-file. Anything else is a disk waiting to fill.",
    severity: "critical",
  },
  local: {
    what: "the same idea with sane defaults and a compact format",
    detail:
      "The local driver rotates by default at 20 MiB across five files, and stores logs more efficiently than json-file. docker logs works exactly the same. The only real cost is that the on-disk format is not JSON, so anything scraping the files directly has to change.",
    fix: "A good default for a standalone host. Set the sizes anyway so they are written down.",
    severity: "info",
  },
  journald: {
    what: "hands logs to systemd, which already has rotation and retention",
    detail:
      "Logs go to the host's journal, so journalctl and any existing retention policy apply. docker logs still works. The catch is that the journal has its own rate limiting, and a container that bursts past it has lines dropped silently, which is a very confusing gap to debug.",
    fix: "Check RateLimitBurst and RateLimitIntervalSec in journald.conf against how much your containers actually log.",
    severity: "medium",
  },
  syslog: {
    what: "ships to a syslog endpoint",
    detail:
      "docker logs stops working entirely: the daemon keeps no local copy, so if the endpoint is unreachable the logs are simply gone. That trade is fine when the collector is reliable and painful during an incident where the collector is what broke.",
    fix: "Keep a local driver and ship separately with a log agent, rather than making the daemon the shipper.",
    severity: "high",
  },
  none: {
    what: "discards everything",
    detail:
      "docker logs returns nothing and there is no file to read. Occasionally right for a container that logs enormously and is monitored some other way, and a disaster on anything you might have to debug.",
    fix: "Prefer local with a small max-size over none. A little history is worth a lot at three in the morning.",
    severity: "high",
  },
  fluentd: {
    what: "ships to a Fluentd or Fluent Bit collector",
    detail:
      "By default the daemon BLOCKS when the collector is unreachable, which means a container's writes to stdout block, which means the application stops. fluentd-async=true buffers instead, and that is nearly always what you want.",
    fix: "Set fluentd-async=true and a buffer limit, so a collector outage does not take the applications with it.",
    severity: "critical",
  },
  awslogs: {
    what: "ships to CloudWatch Logs",
    detail:
      "The daemon needs credentials and network reach to CloudWatch. docker logs works only if awslogs-create-group and the region are set correctly, and a throttled PutLogEvents shows up as missing lines rather than as an error anybody sees.",
    fix: "Watch the CloudWatch throttling metrics, and keep a local driver if you need reliable local debugging.",
    severity: "medium",
  },
};

export const generateLoggingConfig = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "Name a driver, e.g. json-file, and optionally max-size: 10m and max-file: 3.",
    );
  }

  const named = Object.keys(DRIVERS).find((d) => new RegExp(`\\b${d}\\b`, "i").test(src));
  const driver = named ?? "json-file";
  const maxSize = kv(src, "max-size") ?? kv(src, "max_size") ?? "10m";
  const maxFile = kv(src, "max-file") ?? kv(src, "max_file") ?? "3";

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const note = DRIVERS[driver]!;

  add({
    id: `DOCKER_LOG_DRIVER_${driver.toUpperCase().replace(/-/g, "_")}`,
    severity: note.severity,
    lens: driver === "none" ? "reliability" : "cost",
    title: `${driver} is ${note.what}`,
    resource: driver,
    detail: note.detail,
    fix: note.fix,
  });

  const rotates = driver === "json-file" || driver === "local";
  const hasRotation = kv(src, "max-size") !== undefined || kv(src, "max_size") !== undefined;

  if (driver === "json-file" && !hasRotation) {
    add({
      id: "DOCKER_LOG_NO_ROTATION",
      severity: "critical",
      lens: "reliability",
      title: "No max-size, so this container's logs grow without limit",
      resource: "max-size",
      detail:
        "This is the failure that takes hosts down. The file lives under the Docker data root, so when it fills the disk the daemon cannot write its own state either: containers stop, new ones will not start, and docker commands begin failing. Truncating the file while the container holds it open does not free the space.",
      fix: `Set max-size and max-file, on the daemon so it applies to everything rather than per container. ${maxSize} across ${maxFile} files caps each container at roughly ${
        parseFloat(maxSize) * Number(maxFile)
      }${maxSize.replace(/[\d.]/g, "")}.`,
    });
  }

  if (rotates) {
    const per = parseFloat(maxSize) * Number(maxFile);
    add({
      id: "DOCKER_LOG_CAP_IS_PER_CONTAINER",
      severity: "high",
      lens: "cost",
      title: `${maxSize} x ${maxFile} is per CONTAINER, not per host`,
      resource: "max-size",
      detail: `Each container gets its own budget, so a host running fifty containers at these settings can hold about ${
        per * 50
      }${maxSize.replace(/[\d.]/g, "")} of logs before anything rotates away. That is the number to compare against the disk, and it is the one people work out after the disk is full.`,
      fix: "Multiply by the container count you actually expect and check it against the partition.",
    });
  }

  add({
    id: "DOCKER_LOG_DAEMON_IS_NOT_RETROACTIVE",
    severity: "high",
    lens: "validity",
    title: "Changing daemon.json only affects containers created afterwards",
    resource: "daemon.json",
    detail:
      "The logging configuration is fixed when a container is created, so restarting the daemon does not change existing containers and neither does restarting the containers. They keep the driver and options they were made with, which is why the setting appears to have done nothing.",
    fix:
      "Recreate the containers: docker compose up -d --force-recreate, or docker rm and run again. Check with docker inspect --format '{{.HostConfig.LogConfig}}'.",
  });

  add({
    id: "DOCKER_LOG_STDOUT_ONLY",
    severity: "info",
    lens: "validity",
    title: "Only stdout and stderr are captured",
    resource: "logging",
    detail:
      "An application writing to a file inside the container is invisible to every logging driver, and that file grows inside the container's writable layer where nothing rotates it at all. Nginx and many Java frameworks default to files.",
    fix:
      "Configure the application to log to stdout, or symlink its log file to /dev/stdout, which is what the official nginx image does.",
  });

  const daemonJson = JSON.stringify(
    {
      "log-driver": driver,
      ...(rotates ? { "log-opts": { "max-size": maxSize, "max-file": maxFile } } : {}),
      ...(driver === "fluentd" ? { "log-opts": { "fluentd-async": "true" } } : {}),
    },
    null,
    2,
  );

  const compose = [
    "services:",
    "  app:",
    "    logging:",
    `      driver: ${driver}`,
    ...(rotates
      ? ["      options:", `        max-size: "${maxSize}"`, `        max-file: "${maxFile}"`]
      : []),
  ].join("\n");

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${driver}${rotates ? `, capped at ${maxSize} x ${maxFile}` : ""}`,
      detail:
        "Put this in /etc/docker/daemon.json so it applies to every container, and recreate anything already running.",
    },
    findings,
    formatted: `// /etc/docker/daemon.json\n${daemonJson}\n\n# --- or per service ---\n\n${compose}`,
    formattedLabel: "Configuration",
    formattedNote: "Existing containers keep the settings they were created with.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Non-root user
// ---------------------------------------------------------------------------

export const generateNonRootUser = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("generate", "Paste a Dockerfile, or give a base image and an app directory.");
  }

  const from = /^\s*FROM\s+(\S+)/im.exec(src)?.[1] ?? kv(src, "base") ?? "debian:12";
  const workdir = /^\s*WORKDIR\s+(\S+)/im.exec(src)?.[1] ?? kv(src, "workdir") ?? "/app";
  const uid = kv(src, "uid") ?? "10001";
  const name = kv(src, "user") ?? "appuser";

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const alpine = /alpine|wolfi|chainguard/i.test(from);
  const distroless = /distroless/i.test(from);
  const hasUser = /^\s*USER\s+/im.test(src);

  if (hasUser) {
    add({
      id: "DOCKER_USER_ALREADY_PRESENT",
      severity: "info",
      lens: "validity",
      title: "There is already a USER instruction here",
      resource: "USER",
      detail:
        "Worth checking it is the LAST one and that it comes after everything needing write access to system paths. A USER earlier in the file applies to every instruction below it, including the package installs, which is the usual reason a build starts failing on permissions.",
      fix: "Keep USER near the end, after the installs and the COPY steps.",
    });
  }

  let block: string[];
  if (distroless) {
    block = [
      `# ${from} already ships a nonroot user with UID 65532.`,
      `USER 65532:65532`,
      `WORKDIR ${workdir}`,
    ];
    add({
      id: "DOCKER_USER_DISTROLESS_NONROOT",
      severity: "info",
      lens: "validity",
      title: "distroless already has a nonroot user, and its UID is 65532",
      resource: "65532",
      detail:
        "There is no shell, no adduser and no /etc/passwd to edit, so creating a user is not possible and is not needed. The :nonroot image tag sets it for you; on the plain tag, USER 65532:65532 does the same.",
      fix: "Use the :nonroot tag, or set the numeric UID directly. Anything the app writes has to be chowned to 65532 at COPY time.",
    });
  } else if (alpine) {
    block = [
      `RUN addgroup -g ${uid} -S ${name} \\`,
      `  && adduser -u ${uid} -S ${name} -G ${name}`,
      ``,
      `WORKDIR ${workdir}`,
      `COPY --chown=${uid}:${uid} . ${workdir}`,
      ``,
      `USER ${uid}:${uid}`,
    ];
  } else {
    block = [
      `RUN groupadd --gid ${uid} ${name} \\`,
      `  && useradd --uid ${uid} --gid ${uid} --create-home --shell /sbin/nologin ${name}`,
      ``,
      `WORKDIR ${workdir}`,
      `COPY --chown=${uid}:${uid} . ${workdir}`,
      ``,
      `USER ${uid}:${uid}`,
    ];
  }

  add({
    id: "DOCKER_USER_NUMERIC_UID",
    severity: "high",
    lens: "reliability",
    title: `USER ${uid}:${uid} rather than USER ${name}`,
    resource: "USER",
    detail:
      "A numeric UID works everywhere. A name has to be resolved from /etc/passwd inside the image, so it fails on a scratch or distroless base, and Kubernetes cannot enforce runAsNonRoot against a name at all: it has to see a number to know the user is not root, and rejects the pod when it cannot.",
    fix: `Write the numeric form. Keep the named user for the humans reading the file.`,
  });

  add({
    id: "DOCKER_USER_OWNERSHIP",
    severity: "high",
    lens: "reliability",
    title: "Files copied before the USER line are owned by root",
    resource: "COPY --chown",
    detail:
      "COPY writes as root by default, so switching user afterwards leaves the application unable to write anywhere it needs to: a cache directory, a socket path, a lock file. The failure is a permission error at run time in a container that built perfectly.",
    fix: `Use COPY --chown=${uid}:${uid}, which costs nothing, rather than a RUN chown afterwards, which duplicates every copied file into a new layer.`,
  });

  add({
    id: "DOCKER_USER_PORTS_BELOW_1024",
    severity: "medium",
    lens: "validity",
    title: "A non-root process cannot bind a port below 1024",
    resource: "ports",
    detail:
      "So an image that listened on 80 as root fails to start as a normal user. Publishing still works: -p 80:8080 maps the privileged host port to an unprivileged container port, and the host side is bound by the daemon, which is root.",
    fix: "Change the application to listen on 8080 and publish it as 80 on the host.",
  });

  add({
    id: "DOCKER_USER_UID_ON_VOLUMES",
    severity: "medium",
    lens: "reliability",
    title: "The UID has to match the ownership on any bind-mounted host directory",
    resource: "volumes",
    detail:
      "A bind mount keeps the host's ownership, so a container running as 10001 writing to a directory owned by 1000 on the host gets permission denied. A named volume is different: Docker copies the image's ownership into it when it is first created, which is why the same setup works with a volume and not with a bind mount.",
    fix:
      "chown the host directory to the same UID, or use a named volume where you can. Pick a UID unlikely to collide, which is why 10001 rather than 1000.",
  });

  return {
    verdict: {
      ok: false,
      title: `Runs as ${distroless ? "65532" : uid}`,
      detail:
        "Put the USER line after everything that needs to write to system paths, which usually means near the end.",
    },
    findings,
    formatted: block.join("\n"),
    formattedLabel: "Dockerfile",
    formattedNote: "Numeric, so Kubernetes can enforce runAsNonRoot against it.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. OCI labels
// ---------------------------------------------------------------------------

export const generateOciLabels = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "Give what you know: source, title, description, licenses. A repository URL is enough to start.",
    );
  }

  const url = /(https?:\/\/[^\s"']+)/.exec(src)?.[1];
  const source = kv(src, "source") ?? url;
  const title = kv(src, "title") ?? source?.split("/").pop()?.replace(/\.git$/, "");
  const description = kv(src, "description");
  const licenses = kv(src, "licenses") ?? kv(src, "license");
  const vendor = kv(src, "vendor");

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  if (source === undefined) {
    add({
      id: "DOCKER_OCI_NO_SOURCE",
      severity: "critical",
      lens: "reliability",
      title: "org.opencontainers.image.source is the one label that does something",
      resource: "source",
      detail:
        "On GitHub Container Registry it is what links a published package to its repository: without it the package page has no README, no link back to the code, and it does not inherit the repository's visibility settings. Every other label in the set is documentation; this one changes behaviour.",
      fix: "Set it to the repository URL, exactly: https://github.com/org/repo.",
    });
  }

  const labels: [string, string][] = [
    ["org.opencontainers.image.source", source ?? "https://github.com/ORG/REPO"],
    ["org.opencontainers.image.title", title ?? "TODO"],
    ["org.opencontainers.image.description", description ?? "TODO: one sentence."],
    ["org.opencontainers.image.licenses", licenses ?? "TODO: an SPDX identifier"],
    ...(vendor === undefined ? [] : ([["org.opencontainers.image.vendor", vendor]] as [string, string][])),
  ];

  const buildArgs: [string, string][] = [
    ["org.opencontainers.image.revision", "${VCS_REF}"],
    ["org.opencontainers.image.created", "${BUILD_DATE}"],
    ["org.opencontainers.image.version", "${VERSION}"],
  ];

  add({
    id: "DOCKER_OCI_BUILD_TIME_LABELS",
    severity: "high",
    lens: "reliability",
    title: "revision, created and version have to come from the build, not from the Dockerfile",
    resource: "revision",
    detail:
      "They change on every build, so hard-coding them means they are wrong from the second build onwards, and a wrong revision label is worse than none: it points an investigation at the wrong commit. They also invalidate the build cache for every layer below them, so they belong as late in the file as possible.",
    fix:
      "Pass them as build args and set the labels from those, at the very end of the Dockerfile: docker build --build-arg VCS_REF=$(git rev-parse HEAD) ...",
  });

  add({
    id: "DOCKER_OCI_LABELS_ARE_IN_THE_CONFIG",
    severity: "info",
    lens: "security",
    title: "Labels are readable by anybody who can pull the image",
    resource: "LABEL",
    detail:
      "They are part of the image config, so docker inspect shows them without running anything. That is the point for documentation, and it means an internal ticket URL or an internal hostname in a label is published along with the image.",
    fix: "Keep them to things you would put in a public README.",
  });

  add({
    id: "DOCKER_OCI_ONE_LABEL_INSTRUCTION",
    severity: "medium",
    lens: "cost",
    title: "Write them as one LABEL instruction, not several",
    resource: "LABEL",
    detail:
      "Each LABEL is a separate history entry and a separate cache boundary. They add no layer, so the size cost is nil, and the cache cost is real: a change to the first of ten LABEL lines invalidates the nine below it.",
    fix: "One LABEL with continuations, which the output below already uses.",
  });

  if (licenses !== undefined && !/^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$/.test(licenses)) {
    add({
      id: "DOCKER_OCI_LICENSE_NOT_SPDX",
      severity: "medium",
      lens: "validity",
      title: `"${licenses}" is not an SPDX expression`,
      resource: "licenses",
      detail:
        "The specification says this label holds an SPDX identifier, so scanners and compliance tooling parse it as one. A free-text value is silently ignored by anything that reads it, which defeats the reason for having a standard label.",
      fix: 'Use an identifier such as Apache-2.0, MIT, or "MIT OR Apache-2.0".',
    });
  }

  const out = [
    "# Everything static, as one instruction.",
    "LABEL " +
      labels.map(([k, v]) => `${k}="${v}"`).join(" \\\n      "),
    "",
    "# Everything that changes per build, at the END so the cache survives.",
    "ARG VCS_REF",
    "ARG BUILD_DATE",
    "ARG VERSION",
    "LABEL " + buildArgs.map(([k, v]) => `${k}="${v}"`).join(" \\\n      "),
    "",
    "# Build with:",
    "#   docker build \\",
    "#     --build-arg VCS_REF=$(git rev-parse HEAD) \\",
    "#     --build-arg BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ) \\",
    "#     --build-arg VERSION=$(git describe --tags --always) .",
  ].join("\n");

  return {
    verdict: {
      ok: source !== undefined,
      title: `${labels.length + buildArgs.length} labels`,
      detail:
        "source is the only one that changes behaviour. The rest are documentation, which is worth having and is not worth arguing about.",
    },
    findings,
    formatted: out,
    formattedLabel: "LABEL instructions",
    formattedNote: "The build-arg labels go last, because they invalidate everything below them.",
    formattedApply: false,
  };
};

// --- form schema ------------------------------------------------------------
//
// Converted from a textarea on 2026-08-01. See the note in redis-generate.ts.
//
// The engine keeps its free-text URL fallback, so `source` left empty can still
// be filled from a URL found elsewhere in the input. That is the old behaviour and
// is harmless here: every field this form has is one whose value belongs in a
// label anyway.

export const OCI_LABELS_SECTIONS: SpecSection[] = [
  {
    legend: "The one that does something",
    hint: "Every other label in the set is documentation. This one changes behaviour: on GitHub Container Registry it links a published package to its repository, and without it the package page has no README, no link back to the code, and does not inherit the repository's visibility.",
    fields: [
      {
        name: "source",
        label: "Repository URL",
        value: "https://github.com/acme/widget",
        wide: true,
        hint: "Exactly the repository URL. Not the homepage, and not the clone URL with .git on the end.",
      },
    ],
  },
  {
    legend: "Documentation",
    fields: [
      {
        name: "title",
        label: "Title",
        value: "",
        placeholder: "widget",
        hint: "Defaults to the last path segment of the repository URL when left empty.",
      },
      {
        name: "vendor",
        label: "Vendor",
        value: "",
        placeholder: "Acme Inc",
      },
      {
        name: "description",
        label: "Description",
        type: "textarea",
        rows: 2,
        value: "",
        placeholder: "What the image contains and what it is for",
      },
    ],
  },
  {
    legend: "Licensing",
    fields: [
      {
        name: "licenses",
        label: "Licences",
        value: "",
        wide: true,
        placeholder: "Apache-2.0",
        hint: "An SPDX identifier, not prose. Free text here is accepted by the registry and silently ignored by every tool that reads the label, so it looks set and does nothing.",
      },
    ],
  },
];

export const ociLabelsForm = formGeneratorFor(OCI_LABELS_SECTIONS, generateOciLabels);
