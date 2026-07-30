// Dockerfile parsing and linting.
//
// The rules here are our own rather than a port of Hadolint, which is Haskell
// and not portable to a browser. They are chosen on one criterion: does getting
// this wrong cost somebody real time or real money later. That rules out most
// style opinions and keeps the things that produce a container which cannot be
// stopped cleanly, an image with a credential baked into it, or a build that is
// not reproducible.
//
// A Dockerfile is line-oriented with continuations, so the parser is small. The
// judgement is all in which findings are worth making.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";

export interface Instruction {
  /** Upper-cased keyword: FROM, RUN, COPY... */
  name: string;
  /** Everything after the keyword, with continuations joined. */
  args: string;
  /** 1-based line of the first physical line. */
  line: number;
  /** The source text, for evidence. */
  raw: string;
}

export interface Stage {
  /** Stage alias from `AS name`, or the index as a string. */
  name: string;
  from: string;
  line: number;
  instructions: Instruction[];
}

const KNOWN = new Set([
  "FROM", "RUN", "CMD", "LABEL", "MAINTAINER", "EXPOSE", "ENV", "ADD", "COPY",
  "ENTRYPOINT", "VOLUME", "USER", "WORKDIR", "ARG", "ONBUILD", "STOPSIGNAL",
  "HEALTHCHECK", "SHELL",
]);

/**
 * Split into instructions, joining backslash continuations so a multi-line RUN
 * is one instruction. Comments and parser directives are dropped, but the line
 * numbers stay physical so findings point where the author is looking.
 */
export const parseDockerfile = (src: string): { instructions: Instruction[]; error?: string } => {
  const lines = src.split("\n");
  const instructions: Instruction[] = [];

  let buffer = "";
  let start = 0;
  let rawLines: string[] = [];

  const flush = () => {
    if (buffer.trim() === "") {
      buffer = "";
      rawLines = [];
      return;
    }
    const match = /^\s*(\S+)\s*([\s\S]*)$/.exec(buffer);
    if (match) {
      instructions.push({
        name: match[1]!.toUpperCase(),
        args: match[2]!.trim(),
        line: start,
        raw: rawLines.join("\n"),
      });
    }
    buffer = "";
    rawLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!;
    const trimmed = text.trim();

    if (buffer === "") {
      // A comment outside a continuation is not part of any instruction.
      if (trimmed === "" || trimmed.startsWith("#")) continue;
      start = i + 1;
    }

    rawLines.push(text);

    if (trimmed.endsWith("\\")) {
      buffer += `${trimmed.slice(0, -1)} `;
      continue;
    }

    buffer += trimmed;
    flush();
  }

  flush();

  if (instructions.length === 0) {
    return { instructions, error: "No instructions found." };
  }
  return { instructions };
};

/** Group into build stages so a rule can tell the final image from an earlier one. */
export const toStages = (instructions: Instruction[]): Stage[] => {
  const stages: Stage[] = [];

  for (const instruction of instructions) {
    if (instruction.name === "FROM") {
      const alias = /\s+AS\s+(\S+)\s*$/i.exec(instruction.args);
      const image = instruction.args.replace(/\s+AS\s+\S+\s*$/i, "").trim();
      stages.push({
        name: alias?.[1] ?? String(stages.length),
        from: image,
        line: instruction.line,
        instructions: [],
      });
      continue;
    }
    stages[stages.length - 1]?.instructions.push(instruction);
  }

  return stages;
};

/** Does this argument list use JSON array (exec) form? */
const isExecForm = (args: string): boolean => args.trim().startsWith("[");

const SECRET_NAME =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

/** Values that are obviously not a secret even under a secret-ish name. */
const PLACEHOLDER = /^(""|''|\$\{?\w+\}?|<[^>]*>|changeme|xxx+|\*+|)$/i;

export const analyzeDockerfile = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste a Dockerfile. Every rule runs in this tab.",
      },
      findings: [],
    };
  }

  const { instructions, error } = parseDockerfile(src);

  if (error) {
    return {
      verdict: {
        ok: false,
        title: "No instructions found",
        detail:
          "Every line is blank or a comment. A Dockerfile needs at least a FROM.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  // --- structural validity -------------------------------------------------

  const firstReal = instructions.find((i) => i.name !== "ARG");
  if (!firstReal || firstReal.name !== "FROM") {
    add({
      id: "DOCKER_NO_FROM_FIRST",
      severity: "critical",
      lens: "validity",
      title:
        firstReal === undefined
          ? "No FROM instruction"
          : `The first instruction is ${firstReal.name}, not FROM`,
      resource: "Dockerfile",
      line: firstReal?.line,
      detail:
        "Every build stage starts with FROM. Only ARG may appear before it, and only to parameterise the FROM line itself. Docker refuses the build outright.",
      fix: "Move FROM to the top, keeping any ARG that the FROM line uses above it.",
    });
  }

  for (const instruction of instructions) {
    if (!KNOWN.has(instruction.name)) {
      add({
        id: "DOCKER_UNKNOWN_INSTRUCTION",
        severity: "high",
        lens: "validity",
        title: `Unknown instruction ${instruction.name}`,
        resource: instruction.name,
        line: instruction.line,
        detail:
          "Docker does not recognise this keyword and will fail the build. A misspelling, or a continuation backslash missing from the line above so this line was read as a new instruction.",
        fix: "Check the spelling, and check whether the previous line should end with a backslash.",
        evidence: buildExcerpt(src, instruction.line),
      });
    }

    if (instruction.name === "MAINTAINER") {
      add({
        id: "DOCKER_MAINTAINER_DEPRECATED",
        severity: "low",
        lens: "validity",
        title: "MAINTAINER is deprecated",
        resource: "MAINTAINER",
        line: instruction.line,
        detail:
          "It has been superseded by a label. Labels are queryable with docker inspect and can carry more than one field.",
        fix: 'Replace with LABEL org.opencontainers.image.authors="you@example.com".',
      });
    }
  }

  const stages = toStages(instructions);
  const finalStage = stages[stages.length - 1];

  // --- base images ---------------------------------------------------------

  for (const stage of stages) {
    const image = stage.from;
    if (image === "" || /^\$/.test(image)) continue;

    const isScratch = image === "scratch";
    const referencesStage = stages.some(
      (s) => s !== stage && s.name === image.trim(),
    );
    if (isScratch || referencesStage) continue;

    const digest = image.includes("@sha256:");
    const tagMatch = /:([^/:]+)$/.exec(image);
    const tag = tagMatch?.[1];

    if (!digest && (tag === undefined || tag === "latest")) {
      add({
        id: "DOCKER_UNPINNED_BASE",
        severity: "high",
        lens: "reliability",
        title:
          tag === undefined
            ? `Base image ${image} has no tag, so it means :latest`
            : `Base image ${image} is pinned to :latest`,
        resource: image,
        line: stage.line,
        detail:
          "Two builds of this file a week apart can produce different images, and the one that broke is not the one you tested. It also means a rollback of your code does not roll back the base image underneath it.",
        fix: "Pin a real version tag, and a digest as well for anything that ships to production: FROM node:22.11-slim@sha256:...",
        evidence: buildExcerpt(src, stage.line),
      });
    }
  }

  // --- the final image -----------------------------------------------------

  if (finalStage) {
    const runsAsRoot = !finalStage.instructions.some((i) => i.name === "USER");
    if (runsAsRoot && finalStage.from !== "scratch") {
      add({
        id: "DOCKER_NO_USER",
        severity: "high",
        lens: "security",
        title: "No USER instruction: the container runs as root",
        resource: "Dockerfile",
        line: finalStage.line,
        detail:
          "Without USER the process is root inside the container, and root inside is uid 0 outside. Combined with a host path mount or a container escape that is a straight path to the host, and most workloads never need it.",
        fix: "Create an unprivileged user and switch to it before CMD: RUN adduser -D app && USER app. In Kubernetes, set runAsNonRoot: true so the cluster refuses an image that ignores this.",
      });
    }

    const userInstructions = finalStage.instructions.filter((i) => i.name === "USER");
    const lastUser = userInstructions[userInstructions.length - 1];
    if (lastUser && /^(root|0)\b/.test(lastUser.args)) {
      add({
        id: "DOCKER_USER_ROOT",
        severity: "high",
        lens: "security",
        title: "The last USER in the final stage is root",
        resource: "USER",
        line: lastUser.line,
        detail:
          "Switching to root to install something is normal. Leaving it there means the container runs as root, which is the thing USER exists to avoid.",
        fix: "Switch back to the unprivileged user after the step that needed root.",
        evidence: buildExcerpt(src, lastUser.line),
      });
    }

    // Shell form is the single most under-appreciated Dockerfile mistake.
    for (const name of ["CMD", "ENTRYPOINT"] as const) {
      const matches = finalStage.instructions.filter((i) => i.name === name);
      const last = matches[matches.length - 1];

      if (last && !isExecForm(last.args)) {
        add({
          id: "DOCKER_SHELL_FORM",
          severity: "medium",
          lens: "reliability",
          title: `${name} uses shell form, so your process is not PID 1`,
          resource: name,
          line: last.line,
          detail:
            "Shell form wraps the command in /bin/sh -c, and sh becomes PID 1. It does not forward SIGTERM, so your process never receives the shutdown signal: docker stop and Kubernetes both wait the full grace period and then kill it. In-flight requests are dropped and cleanup never runs.",
          fix: `Use the JSON array form: ${name} ["executable", "arg"]. If you genuinely need a shell, use an init such as tini as the entrypoint.`,
          evidence: buildExcerpt(src, last.line),
        });
      }

      if (matches.length > 1) {
        add({
          id: "DOCKER_MULTIPLE_CMD",
          severity: "medium",
          lens: "validity",
          title: `${matches.length} ${name} instructions, and only the last one applies`,
          resource: name,
          line: matches[0]!.line,
          detail:
            "Docker does not merge or warn about these. The earlier ones are silently discarded, which usually means the build does something other than what the file appears to say.",
          fix: `Keep one ${name}. If two behaviours are needed, choose between them at runtime inside the entrypoint.`,
        });
      }
    }

    if (!finalStage.instructions.some((i) => i.name === "HEALTHCHECK")) {
      add({
        id: "DOCKER_NO_HEALTHCHECK",
        severity: "info",
        lens: "reliability",
        title: "No HEALTHCHECK",
        resource: "Dockerfile",
        detail:
          "Without one, Docker considers the container healthy the moment the process starts, even if it is deadlocked or failing every request. Kubernetes ignores HEALTHCHECK entirely and uses its own probes, so this only matters if the image also runs under Docker or Compose.",
        fix: "Add a HEALTHCHECK that exercises the thing the container is for, or rely on readiness and liveness probes if this only ever runs on Kubernetes.",
      });
    }
  }

  // --- credentials ---------------------------------------------------------

  for (const instruction of instructions) {
    if (instruction.name !== "ENV" && instruction.name !== "ARG") continue;

    // ENV KEY=value or ENV KEY value; several pairs may share one instruction.
    for (const pair of instruction.args.split(/\s+(?=[A-Za-z_][A-Za-z0-9_]*=)/)) {
      const eq = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(pair.trim());
      const space = /^([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/.exec(pair.trim());
      const key = eq?.[1] ?? space?.[1];
      const value = (eq?.[2] ?? space?.[2] ?? "").trim().replace(/^["']|["']$/g, "");

      if (!key || !SECRET_NAME.test(key)) continue;
      if (PLACEHOLDER.test(value)) continue;

      add({
        id: "DOCKER_SECRET_IN_IMAGE",
        severity: "critical",
        lens: "security",
        title: `${instruction.name} ${key} looks like a credential baked into the image`,
        resource: key,
        line: instruction.line,
        detail:
          "Every layer is kept, so a value set here is readable with docker history by anyone who can pull the image, and deleting it in a later layer does not remove it. ARG is no safer than ENV for this: it is recorded in the image metadata.",
        fix: "Pass it at runtime, or use RUN --mount=type=secret for a build-time credential so it never enters a layer. Treat any value already pushed as leaked and rotate it.",
        evidence: `${instruction.name} ${key}=<redacted>`,
      });
    }
  }

  // --- RUN contents --------------------------------------------------------

  for (const instruction of instructions) {
    if (instruction.name !== "RUN") continue;
    const body = instruction.args;

    if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|k)?sh\b/.test(body)) {
      add({
        id: "DOCKER_CURL_PIPE_SHELL",
        severity: "high",
        lens: "security",
        title: "Downloading a script and piping it straight into a shell",
        resource: "RUN",
        line: instruction.line,
        detail:
          "Whatever that URL serves at build time is executed with no signature check, no checksum and no chance to read it. A compromise of that host, or of anything between you and it, is a compromise of your image. It also makes the build unreproducible, since the script can change.",
        fix: "Download to a file, verify a checksum or signature you have pinned, then run it. Or install from a package manager that verifies signatures for you.",
        evidence: buildExcerpt(src, instruction.line),
      });
    }

    if (/\bapt-get\s+(-\S+\s+)*(upgrade|dist-upgrade)\b/.test(body)) {
      add({
        id: "DOCKER_APT_UPGRADE",
        severity: "medium",
        lens: "reliability",
        title: "apt-get upgrade in a build makes the image unreproducible",
        resource: "RUN",
        line: instruction.line,
        detail:
          "It pulls whatever is current at build time, so two builds of the same Dockerfile produce different images. Patching belongs in the base image you pin to, where the change is visible as a version bump in this file.",
        fix: "Remove it and move to a newer base image tag when you want the patches.",
      });
    }

    if (/\bapt-get\s+install\b/.test(body) && !/--no-install-recommends/.test(body)) {
      add({
        id: "DOCKER_APT_RECOMMENDS",
        severity: "low",
        lens: "cost",
        title: "apt-get install without --no-install-recommends",
        resource: "RUN",
        line: instruction.line,
        detail:
          "Recommended packages are pulled in as well, which routinely adds tens or hundreds of megabytes of things the container never runs. Every one of them is also code that has to be patched and scanned.",
        fix: "Add --no-install-recommends, and install anything genuinely needed by name.",
      });
    }

    if (
      /\bapt-get\s+install\b/.test(body) &&
      !/rm\s+-rf\s+\/var\/lib\/apt\/lists/.test(body)
    ) {
      add({
        id: "DOCKER_APT_LISTS",
        severity: "medium",
        lens: "cost",
        title: "The apt package lists are left in the layer",
        resource: "RUN",
        line: instruction.line,
        detail:
          "The lists are around 40 MB and are useless at runtime. They have to be removed in the same RUN that created them: a later RUN adds a new layer, and the files remain in the earlier one, so the image is no smaller.",
        fix: "End the same RUN with && rm -rf /var/lib/apt/lists/*.",
      });
    }

    if (/\bapk\s+add\b/.test(body) && !/--no-cache/.test(body) && !/rm\s+-rf\s+\/var\/cache\/apk/.test(body)) {
      add({
        id: "DOCKER_APK_CACHE",
        severity: "low",
        lens: "cost",
        title: "apk add without --no-cache",
        resource: "RUN",
        line: instruction.line,
        detail:
          "The index is written to /var/cache/apk and kept in the layer. Alpine images are chosen for size, and this quietly gives some of it back.",
        fix: "Use apk add --no-cache.",
      });
    }

    if (/\bpip3?\s+install\b/.test(body) && !/--no-cache-dir/.test(body)) {
      add({
        id: "DOCKER_PIP_CACHE",
        severity: "low",
        lens: "cost",
        title: "pip install without --no-cache-dir",
        resource: "RUN",
        line: instruction.line,
        detail:
          "pip keeps downloaded wheels in ~/.cache/pip, which is dead weight in an image that will never install anything again.",
        fix: "Use pip install --no-cache-dir.",
      });
    }

    if (/\bsudo\b/.test(body)) {
      add({
        id: "DOCKER_SUDO",
        severity: "medium",
        lens: "security",
        title: "sudo inside a Dockerfile",
        resource: "RUN",
        line: instruction.line,
        detail:
          "Build steps already run as root unless a USER has been set, so sudo achieves nothing and installing it leaves a privilege escalation path in the final image for anything that gets code execution.",
        fix: "Drop sudo. If a step needs root after a USER switch, use USER root, then switch back.",
      });
    }
  }

  // --- ADD, COPY and cache ordering ---------------------------------------

  for (const instruction of instructions) {
    if (instruction.name !== "ADD") continue;

    const remote = /^\s*(https?:\/\/|git@|github\.com)/.test(instruction.args);
    add({
      id: remote ? "DOCKER_ADD_REMOTE" : "DOCKER_ADD_LOCAL",
      severity: remote ? "medium" : "low",
      lens: remote ? "security" : "reliability",
      title: remote
        ? "ADD with a URL fetches without verifying anything"
        : "ADD used where COPY would do",
      resource: "ADD",
      line: instruction.line,
      detail: remote
        ? "ADD will fetch a URL with no checksum and no signature check, and it does not use the build cache the way you would expect. Whatever that URL serves at build time ends up in your image."
        : "ADD also auto-extracts local tar archives, which means a file named something.tar.gz behaves differently from every other file. COPY does one predictable thing.",
      fix: remote
        ? "Use RUN with curl and a pinned checksum, or COPY the artefact in from a build stage."
        : "Use COPY unless you specifically want tar extraction.",
    });
  }

  // COPY . . before a dependency install throws away the layer cache on every
  // source edit, which is the difference between a 5-second and a 5-minute build.
  for (const stage of stages) {
    const wholeContext = stage.instructions.findIndex(
      (i) => i.name === "COPY" && /^(--\S+\s+)*\.\s+\.?\/?\S*\s*$/.test(i.args),
    );
    if (wholeContext === -1) continue;

    const installAfter = stage.instructions
      .slice(wholeContext + 1)
      .find(
        (i) =>
          i.name === "RUN" &&
          /\b(npm|yarn|pnpm)\s+(ci|install)\b|\bpip3?\s+install\b|\bbundle\s+install\b|\bgo\s+mod\s+download\b|\bcomposer\s+install\b/.test(
            i.args,
          ),
      );

    if (installAfter) {
      add({
        id: "DOCKER_COPY_BEFORE_INSTALL",
        severity: "medium",
        lens: "cost",
        title: "Dependencies are installed after copying the whole context",
        resource: "COPY",
        line: stage.instructions[wholeContext]!.line,
        detail:
          "Any change to any source file invalidates the COPY layer and everything after it, so the dependency install re-runs on every build even when the dependency file has not changed. On a large project that is minutes of CI time per commit, repeated forever.",
        fix: "Copy the manifest first, install, then copy the rest: COPY package*.json ./ then RUN npm ci then COPY . .",
        evidence: buildExcerpt(src, stage.instructions[wholeContext]!.line),
      });
    }
  }

  // --- verdict -------------------------------------------------------------

  const blocking = findings.filter(
    (f) => f.lens === "validity" && (f.severity === "critical" || f.severity === "high"),
  ).length;

  const stageNote =
    stages.length > 1
      ? ` ${stages.length} build stages, and the rules that concern the shipped image were applied to the last one.`
      : "";

  const verdict = blocking
    ? {
        ok: false,
        title: `This Dockerfile will not build`,
        detail: `${blocking} structural problem${blocking === 1 ? "" : "s"} that Docker rejects outright. Those are listed first.${stageNote}`,
      }
    : {
        ok: true,
        title: `Valid Dockerfile, ${instructions.length} instruction${instructions.length === 1 ? "" : "s"}`,
        detail: `It parses and Docker will accept it.${stageNote} Everything below is about what the resulting image does, not whether it builds.`,
      };

  return { verdict, findings };
};
