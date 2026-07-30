// Five tools about what a container actually does at runtime, as opposed to
// what its Dockerfile says.
//
// Four of the five exist because Docker's defaults are reasonable and their
// consequences are not obvious:
//
//   testCmdEntrypoint   - shell form makes PID 1 `/bin/sh -c`, which does not
//                         forward SIGTERM, so the container ignores `docker
//                         stop` for ten seconds and is then killed.
//   testPortMapping     - `-p` inserts a rule in the DOCKER iptables chain,
//                         which is consulted BEFORE the host firewall, so a
//                         published port is reachable even when ufw says no.
//   convertVolumeMounts - `-v` silently creates a missing host path as a
//                         root-owned empty directory; `--mount` errors instead.
//   simulateRestartPolicy - the backoff doubles from 100ms and the counter only
//                         resets after the container has stayed up ten seconds.
//   explainExitCode     - 137 is the one everybody arrives with, and it is two
//                         different problems wearing the same number.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const codeLines = (src: string): { text: string; line: number }[] =>
  src.split("\n").flatMap((raw, i) => {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) return [];
    return [{ text, line: i + 1 }];
  });

/** Read a JSON array if the text is one, otherwise undefined. */
const execForm = (text: string): string[] | undefined => {
  if (!text.trim().startsWith("[")) return undefined;
  try {
    const v: unknown = JSON.parse(text.trim());
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------
// 1. CMD and ENTRYPOINT
// ---------------------------------------------------------------------------

export const testCmdEntrypoint = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      'Paste an ENTRYPOINT and a CMD, and optionally a "docker run" line with arguments.',
    );
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  let entrypoint: { raw: string; exec?: string[]; line: number } | undefined;
  let cmd: { raw: string; exec?: string[]; line: number } | undefined;
  let runArgs: string[] | undefined;

  for (const { text, line } of codeLines(src)) {
    const m = /^(ENTRYPOINT|CMD)\s+([\s\S]+)$/i.exec(text);
    if (m) {
      const entry = { raw: m[2]!.trim(), exec: execForm(m[2]!), line };
      if (m[1]!.toUpperCase() === "ENTRYPOINT") entrypoint = entry;
      else cmd = entry;
      continue;
    }
    const run = /^docker\s+run\b(.*)$/i.exec(text);
    if (run) {
      // Everything after the image name is the argument list.
      const parts = run[1]!.trim().split(/\s+/).filter((p) => p !== "");
      const imageAt = parts.findIndex((p, i) => !p.startsWith("-") && !isFlagValue(parts, i));
      runArgs = imageAt === -1 ? [] : parts.slice(imageAt + 1);
    }
  }

  if (entrypoint === undefined && cmd === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No ENTRYPOINT or CMD found",
        detail:
          "Paste at least one of them. A line starting docker run is used for the arguments, if you want to see what they override.",
      },
      findings,
    };
  }

  // --- what actually runs ---------------------------------------------------

  const effectiveCmd =
    runArgs !== undefined && runArgs.length > 0
      ? runArgs
      : cmd?.exec ?? (cmd === undefined ? undefined : ["/bin/sh", "-c", cmd.raw]);

  let final: string[];
  if (entrypoint === undefined) {
    final = effectiveCmd ?? [];
  } else if (entrypoint.exec !== undefined) {
    final = [...entrypoint.exec, ...(effectiveCmd ?? [])];
  } else {
    // A shell-form ENTRYPOINT discards CMD entirely. This is the combination
    // that quietly stops your CMD ever being used.
    final = ["/bin/sh", "-c", entrypoint.raw];
  }

  const pid1 = final[0] ?? "(nothing)";
  const shellPid1 = pid1 === "/bin/sh" || pid1 === "/bin/bash" || pid1 === "sh" || pid1 === "bash";

  // --- the signal problem ---------------------------------------------------

  if (shellPid1) {
    add({
      id: "DOCKER_SHELL_FORM_PID1",
      severity: "critical",
      lens: "reliability",
      title: "PID 1 is a shell, which does not forward SIGTERM to your process",
      resource: pid1,
      line: (entrypoint ?? cmd)!.line,
      detail:
        "Shell form wraps the command in /bin/sh -c, so the shell is PID 1 and your program is its child. docker stop sends SIGTERM to PID 1, the shell does not pass it on, and after the grace period, ten seconds by default, Docker sends SIGKILL. So every stop takes ten seconds, no shutdown handler ever runs, and in-flight requests are dropped rather than drained.",
      fix:
        'Use exec form: ENTRYPOINT ["/app/server"]. If you genuinely need a shell, exec the real process so it replaces the shell: ENTRYPOINT ["/bin/sh", "-c", "exec /app/server"].',
      evidence: buildExcerpt(src, (entrypoint ?? cmd)!.line),
    });
  }

  if (entrypoint !== undefined && entrypoint.exec === undefined && cmd !== undefined) {
    add({
      id: "DOCKER_SHELL_ENTRYPOINT_DISCARDS_CMD",
      severity: "high",
      lens: "validity",
      title: "A shell-form ENTRYPOINT throws the CMD away entirely",
      resource: "CMD",
      line: cmd.line,
      detail:
        "CMD is appended to ENTRYPOINT only when ENTRYPOINT is in exec form. With shell form the whole thing becomes one /bin/sh -c string and the CMD is never used, so default arguments written in the CMD silently do nothing and arguments passed to docker run do nothing either.",
      fix: "Put the ENTRYPOINT in exec form. Then CMD becomes its default arguments, which is what the pairing is for.",
      evidence: buildExcerpt(src, cmd.line),
    });
  }

  if (entrypoint !== undefined && cmd !== undefined && entrypoint.exec !== undefined) {
    add({
      id: "DOCKER_CMD_IS_DEFAULT_ARGS",
      severity: "info",
      lens: "validity",
      title: "With an exec-form ENTRYPOINT, CMD is the default arguments",
      resource: "CMD",
      detail:
        "Anything after the image name on docker run replaces the CMD and is appended to the ENTRYPOINT. That is the intended design: ENTRYPOINT is what the image is, CMD is how it runs by default.",
      fix: "Nothing to change. Override the arguments at run time; use --entrypoint to override the other half.",
    });
  }

  if (runArgs !== undefined && runArgs.length > 0 && cmd !== undefined) {
    add({
      id: "DOCKER_RUN_ARGS_REPLACE_CMD",
      severity: "info",
      lens: "validity",
      title: `The arguments on the run line replace the CMD entirely`,
      resource: runArgs.join(" "),
      detail:
        "They do not merge with it. So a CMD carrying three default flags loses all three the moment somebody passes one argument, which is how a container ends up running without the flags nobody realised were defaults.",
      fix: "Keep defaults that must always apply in the ENTRYPOINT, not the CMD.",
    });
  }

  if (entrypoint === undefined && cmd !== undefined) {
    add({
      id: "DOCKER_NO_ENTRYPOINT",
      severity: "info",
      lens: "validity",
      title: "With no ENTRYPOINT, the CMD is the whole command",
      resource: "CMD",
      detail:
        "Which means anything passed to docker run replaces it completely, and --entrypoint is not needed to change what runs. Fine for a tool image; less good for a service, where you usually want the program fixed and only its arguments variable.",
      fix: "Add an exec-form ENTRYPOINT if the image is one program rather than a toolbox.",
    });
  }

  const table = [
    `ENTRYPOINT  ${entrypoint === undefined ? "(none)" : `${entrypoint.exec === undefined ? "shell form" : "exec form "}  ${entrypoint.raw}`}`,
    `CMD         ${cmd === undefined ? "(none)" : `${cmd.exec === undefined ? "shell form" : "exec form "}  ${cmd.raw}`}`,
    ...(runArgs === undefined ? [] : [`run args    ${runArgs.length === 0 ? "(none)" : runArgs.join(" ")}`]),
    "",
    `PID 1 is    ${pid1}`,
    `runs        ${final.map((a) => (a.includes(" ") ? JSON.stringify(a) : a)).join(" ")}`,
  ].join("\n");

  return {
    verdict: {
      ok: !shellPid1,
      title: shellPid1 ? "PID 1 is a shell" : `PID 1 is ${pid1}`,
      detail: shellPid1
        ? "Every docker stop on this container will take the full grace period and end in a SIGKILL."
        : "Signals reach the process directly, so a shutdown handler gets the chance to run.",
    },
    findings,
    formatted: table,
    formattedLabel: "What runs",
    formattedNote:
      "Shell form becomes /bin/sh -c. Exec form is the argument list, run directly with no shell.",
    formattedApply: false,
  };
};

/** Is parts[i] the value of the flag before it? Crude but enough for run lines. */
const isFlagValue = (parts: string[], i: number): boolean => {
  const prev = parts[i - 1];
  if (prev === undefined || !prev.startsWith("-")) return false;
  if (prev.includes("=")) return false;
  return !["-d", "--rm", "-it", "-i", "-t", "--detach", "--init", "--privileged"].includes(prev);
};

// ---------------------------------------------------------------------------
// 2. Port publishing
// ---------------------------------------------------------------------------

export const testPortMapping = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("test", "One -p value per line, e.g. 8080:80 or 127.0.0.1:5432:5432.");
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  let anyPublic = false;

  for (const { text, line } of codeLines(src)) {
    const spec = text.replace(/^(-p|--publish)[=\s]+/, "").replace(/^["']|["']$/g, "");
    const [body, proto = "tcp"] = spec.split("/");
    const parts = (body ?? "").split(":");

    let host: string | undefined;
    let hostPort: string | undefined;
    let containerPort: string | undefined;

    if (parts.length === 1) {
      containerPort = parts[0];
    } else if (parts.length === 2) {
      [hostPort, containerPort] = parts as [string, string];
    } else if (parts.length === 3) {
      [host, hostPort, containerPort] = parts as [string, string, string];
    } else {
      add({
        id: "DOCKER_PORT_UNREADABLE",
        severity: "high",
        lens: "validity",
        title: `Cannot read "${text}" as a port mapping`,
        resource: text,
        line,
        detail:
          "The forms are containerPort, hostPort:containerPort, and hostIp:hostPort:containerPort, each optionally followed by /tcp or /udp. An IPv6 host address has to be in square brackets.",
        fix: "Write it as 8080:80, or 127.0.0.1:8080:80.",
      });
      continue;
    }

    if (proto !== "tcp" && proto !== "udp" && proto !== "sctp") {
      add({
        id: "DOCKER_PORT_BAD_PROTOCOL",
        severity: "high",
        lens: "validity",
        title: `${proto} is not a protocol Docker publishes`,
        resource: text,
        line,
        detail: "The choices are tcp, udp and sctp. Anything else is rejected at run time.",
        fix: "Use /tcp or /udp, or leave it off for the tcp default.",
      });
      continue;
    }

    const bind = host ?? "0.0.0.0";
    rows.push(
      `${text.padEnd(28)} ${bind}:${hostPort ?? "(random)"} -> container ${containerPort}/${proto}`,
    );

    if (hostPort === undefined) {
      add({
        id: "DOCKER_PORT_RANDOM_HOST",
        severity: "medium",
        lens: "reliability",
        title: `-p ${containerPort} publishes to a RANDOM host port, not to ${containerPort}`,
        resource: text,
        line,
        detail:
          "A single number is the container port. Docker picks an unused ephemeral port on the host, so the mapping changes on every run and docker port is the only way to find it. This is almost never what somebody typing one number meant.",
        fix: `Write ${containerPort}:${containerPort} if you wanted the same port on both sides.`,
      });
    }

    if (host === undefined || host === "0.0.0.0" || host === "::") {
      anyPublic = true;
    }

    if (host === "localhost") {
      add({
        id: "DOCKER_PORT_LOCALHOST_LITERAL",
        severity: "medium",
        lens: "validity",
        title: "Use 127.0.0.1 rather than the name localhost",
        resource: text,
        line,
        detail:
          "Docker resolves the name at container start, and on a host where localhost resolves to ::1 first the published socket ends up on IPv6 only, so a client connecting over IPv4 gets connection refused with nothing obviously wrong.",
        fix: "Write 127.0.0.1 explicitly.",
      });
    }

    const cp = Number(containerPort);
    if (!Number.isInteger(cp) || cp < 1 || cp > 65535) {
      add({
        id: "DOCKER_PORT_OUT_OF_RANGE",
        severity: "high",
        lens: "validity",
        title: `${containerPort} is not a port number`,
        resource: text,
        line,
        detail: "A port is 1 to 65535. A range is written low-high on both sides and must be the same size.",
        fix: "Correct the number.",
      });
    }
  }

  if (rows.length === 0) {
    return {
      verdict: { ok: false, title: "No mappings read", detail: "One -p value per line." },
      findings,
    };
  }

  if (anyPublic) {
    add({
      id: "DOCKER_PORT_BYPASSES_FIREWALL",
      severity: "critical",
      lens: "security",
      title: "A published port is reachable from the network even when the host firewall says no",
      resource: "0.0.0.0",
      detail:
        "Docker writes its forwarding rules into the DOCKER chain of iptables nat and filter, and that chain is consulted before the rules ufw or firewalld manage. So a host with a default-deny firewall still answers on every published port, and the machine is exposed in a way the firewall status output does not show.",
      fix:
        "Bind explicitly: -p 127.0.0.1:8080:80 publishes to the loopback only and is the right default for anything that sits behind a reverse proxy. Where the port must be public, put the rules in the DOCKER-USER chain, which Docker leaves alone.",
    });
  }

  add({
    id: "DOCKER_PORT_EXPOSE_IS_DOCUMENTATION",
    severity: "info",
    lens: "validity",
    title: "EXPOSE publishes nothing",
    resource: "EXPOSE",
    detail:
      "It records which ports the image listens on, for a human and for -P. It opens nothing by itself, so an image with EXPOSE 80 and a container run without -p is not reachable, and an image with no EXPOSE at all publishes perfectly well with -p.",
    fix: "Keep EXPOSE as documentation. Publish with -p or with a compose ports entry.",
  });

  return {
    verdict: {
      ok: !anyPublic,
      title: `${rows.length} mapping${rows.length === 1 ? "" : "s"}${anyPublic ? ", at least one on every interface" : ", all bound to a specific address"}`,
      detail: anyPublic
        ? "A mapping with no host address binds 0.0.0.0, which reaches past the host firewall."
        : "Every mapping names a host address, so nothing is published more widely than intended.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Resolved mappings",
    formattedNote: "The left of the colon is the HOST, the right is the container.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. -v to --mount
// ---------------------------------------------------------------------------

export const convertVolumeMounts = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("convert", "One -v value per line, e.g. ./data:/var/lib/data:ro.");
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];
  let anonymous = 0;

  for (const { text, line } of codeLines(src)) {
    const spec = text.replace(/^(-v|--volume)[=\s]+/, "").replace(/^["']|["']$/g, "");
    const parts = spec.split(":");

    if (parts.length === 1) {
      anonymous++;
      out.push(`--mount type=volume,dst=${parts[0]}`);
      add({
        id: "DOCKER_MOUNT_ANONYMOUS",
        severity: "high",
        lens: "cost",
        title: `-v ${parts[0]} creates an ANONYMOUS volume`,
        resource: text,
        line,
        detail:
          "A single path with no source makes a volume with a random 64-character name. It survives the container, nothing refers to it, and it is invisible unless you go looking, so these accumulate until docker system df shows tens of gigabytes of reclaimable local volumes.",
        fix: `Name it: -v myapp-data:${parts[0]}, so it can be found, backed up and deliberately removed.`,
      });
      continue;
    }

    const [source, target, ...opts] = parts as [string, string, ...string[]];
    const isBind = source.startsWith("/") || source.startsWith(".") || source.startsWith("~");
    const readOnly = opts.includes("ro");

    out.push(
      isBind
        ? `--mount type=bind,src=${source},dst=${target}${readOnly ? ",readonly" : ""}`
        : `--mount type=volume,src=${source},dst=${target}${readOnly ? ",readonly" : ""}`,
    );

    if (isBind) {
      add({
        id: "DOCKER_MOUNT_BIND_CREATES_PATH",
        severity: "high",
        lens: "reliability",
        title: `-v creates ${source} as a root-owned empty directory if it does not exist`,
        resource: text,
        line,
        detail:
          "That is the single behavioural difference that matters between the two syntaxes. A typo in the host path gives you a new empty directory owned by root instead of an error, so the container starts, finds no data, and initialises an empty database. --mount fails to start the container instead, which is what you want.",
        fix: `Use the --mount form below. It errors on a missing source path rather than inventing one.`,
      });

      if (!source.startsWith("/")) {
        add({
          id: "DOCKER_MOUNT_RELATIVE_PATH",
          severity: "medium",
          lens: "validity",
          title: `${source} is relative, which --mount does not accept`,
          resource: text,
          line,
          detail:
            "docker run -v resolves a relative path against the current directory. --mount requires an absolute one. Compose is different again: it resolves relative paths against the compose file's directory, not against where you ran the command.",
          fix: "Use an absolute path, or ${PWD}/ in front of it.",
        });
      }
    }

    for (const opt of opts) {
      if (["ro", "rw", "z", "Z", "cached", "delegated", "consistent", "nocopy"].includes(opt)) continue;
      add({
        id: "DOCKER_MOUNT_UNKNOWN_OPTION",
        severity: "medium",
        lens: "validity",
        title: `${opt} is not an option this page recognises`,
        resource: text,
        line,
        detail:
          "The common ones are ro, rw, the SELinux labels z and Z, and the macOS consistency hints. An unrecognised option is passed through and rejected at run time.",
        fix: "Check it against docker run --help, and note that --mount spells several of these differently.",
      });
    }
  }

  if (out.length === 0) {
    return {
      verdict: { ok: false, title: "No mounts read", detail: "One -v value per line." },
      findings,
    };
  }

  add({
    id: "DOCKER_MOUNT_SYNTAX_DIFFERENCE",
    severity: "info",
    lens: "validity",
    title: "The two syntaxes differ in exactly one behaviour and a lot of spelling",
    resource: "--mount",
    detail:
      "--mount is explicit key=value, so it is longer and self-documenting, and it is the only form that supports tmpfs options and some volume driver options. -v is shorter and creates missing host paths. Everything else is the same, which is why the choice is usually about that one behaviour.",
    fix: "Prefer --mount in anything scripted, where a typo creating a directory is worse than an error.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high"),
      title: `${out.length} mount${out.length === 1 ? "" : "s"}${anonymous > 0 ? `, ${anonymous} anonymous` : ""}`,
      detail:
        "The --mount form errors on a missing host path rather than creating one, which is the reason to convert.",
    },
    findings,
    formatted: out.join("\n"),
    formattedLabel: "--mount form",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. Restart policy
// ---------------------------------------------------------------------------

export const simulateRestartPolicy = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "simulate",
      "Give a policy, e.g. on-failure:5, and optionally how long the container survives each time, e.g. 2s.",
    );
  }

  const text = src.trim().split("\n")[0]!.trim();
  const m = /^(?:--restart[=\s]+)?(no|always|unless-stopped|on-failure)(?::(\d+))?/i.exec(text);
  const uptime = /(\d+(?:\.\d+)?)\s*s\b/i.exec(src.split("\n").slice(1).join("\n"));

  if (m === null) {
    return {
      verdict: {
        ok: false,
        title: "Not a restart policy",
        detail:
          "The policies are no, always, unless-stopped and on-failure, with an optional :N maximum on on-failure.",
      },
      findings: [],
    };
  }

  const policy = m[1]!.toLowerCase();
  const maxRetries = m[2] === undefined ? undefined : Number(m[2]);
  const survives = uptime === null ? 0 : Number(uptime[1]);

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  // Docker's backoff: 100ms, doubling, capped at 1 minute. The counter resets
  // once the container has been up for 10 seconds.
  let delay = 0.1;
  let elapsed = 0;
  const resets = survives >= 10;

  if (policy === "no") {
    add({
      id: "DOCKER_RESTART_NONE",
      severity: "info",
      lens: "reliability",
      title: "This container will not be restarted, by anything",
      resource: "no",
      detail:
        "Which is the default, and it is why a container that exited overnight is simply gone in the morning. Nothing retries it and nothing reports it unless something else is watching.",
      fix: "Use unless-stopped for a long-running service on a single host.",
    });
  } else {
    const attempts = maxRetries ?? 8;
    for (let i = 1; i <= Math.min(attempts, 12); i++) {
      elapsed += survives + delay;
      rows.push(
        `attempt ${String(i).padStart(2)}  waits ${delay < 1 ? `${Math.round(delay * 1000)}ms` : `${delay}s`}  ` +
          `restart at about ${elapsed.toFixed(1)}s`,
      );
      delay = Math.min(delay * 2, 60);
      if (resets) delay = 0.1;
    }
    if (maxRetries !== undefined && attempts > 12) {
      rows.push(`... and ${attempts - 12} more, capped at 60s between attempts`);
    }
  }

  if (resets && policy !== "no") {
    add({
      id: "DOCKER_RESTART_COUNTER_RESET",
      severity: "medium",
      lens: "reliability",
      title: `Staying up ${survives}s resets the backoff, so the delay never grows`,
      resource: "backoff",
      detail:
        "Docker resets the restart delay once a container has run for ten seconds. A process that starts, works for twelve seconds and then dies restarts every twelve seconds forever, at full speed, without the backoff ever engaging. That is a crash loop that looks healthy in uptime terms and burns the API quota or the log budget of whatever it talks to.",
      fix:
        "Fix the crash. If you need the retry bounded, use on-failure:N, which counts regardless, or move to an orchestrator with proper backoff.",
    });
  }

  if (policy === "on-failure" && maxRetries === undefined) {
    add({
      id: "DOCKER_RESTART_ON_FAILURE_UNBOUNDED",
      severity: "medium",
      lens: "reliability",
      title: "on-failure with no maximum retries forever",
      resource: "on-failure",
      detail:
        "The number after the colon is the only thing that bounds it. Without one this behaves like always, except that a clean exit stops the cycle.",
      fix: "Write on-failure:5, and decide what should happen when the fifth attempt fails.",
    });
  }

  if (policy === "always") {
    add({
      id: "DOCKER_RESTART_ALWAYS_IGNORES_STOP",
      severity: "high",
      lens: "reliability",
      title: "always restarts the container when the daemon starts, even if you stopped it",
      resource: "always",
      detail:
        "This is the difference from unless-stopped, and it is exactly backwards from what most people want. Stop a container by hand, reboot the host, and an always container comes back. An unless-stopped one stays stopped, because Docker remembers that the stop was deliberate.",
      fix: "Use unless-stopped unless you specifically want a manual stop undone by a reboot.",
    });
  }

  if (policy !== "no") {
    add({
      id: "DOCKER_RESTART_NEEDS_A_HEALTHCHECK",
      severity: "medium",
      lens: "reliability",
      title: "A restart policy only reacts to the process EXITING",
      resource: "restart",
      detail:
        "A container whose process is alive and wedged, deadlocked, out of file descriptors or hung on a socket, is never restarted, because from Docker's point of view nothing has happened. A HEALTHCHECK marks it unhealthy and still does not restart it: plain Docker has no action attached to health.",
      fix:
        "Add a HEALTHCHECK so the state is visible, and accept that acting on it needs Swarm, Compose with a watcher, or an orchestrator.",
    });
  }

  return {
    verdict: {
      ok: policy !== "always",
      title:
        policy === "no"
          ? "No restarts"
          : `${policy}${maxRetries === undefined ? "" : `, up to ${maxRetries} times`}`,
      detail:
        policy === "no"
          ? "The container exits and stays exited."
          : `Backoff starts at 100ms and doubles to a 60s cap${resets ? ", but resets here because the container survives ten seconds" : ""}.`,
    },
    findings,
    formatted: rows.length === 0 ? undefined : rows.join("\n"),
    formattedLabel: "Restart timeline",
    formattedNote:
      "Times assume the container survives the same length each attempt. Docker resets the delay after ten seconds of uptime.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 5. Exit codes
// ---------------------------------------------------------------------------

interface ExitMeaning {
  what: string;
  detail: string;
  fix: string;
  severity: Finding["severity"];
}

const EXIT_CODES: Record<number, ExitMeaning> = {
  0: {
    what: "Success",
    detail: "The main process finished and returned zero. With a restart policy of on-failure this stops the cycle.",
    fix: "Nothing to investigate, unless a long-running service exiting zero is itself the surprise.",
    severity: "info",
  },
  1: {
    what: "The application itself failed",
    detail:
      "A generic non-zero exit chosen by the program, not by Docker. Docker knows nothing about why. The logs are the only source.",
    fix: "docker logs the container. This code carries no information beyond the fact that it was not zero.",
    severity: "medium",
  },
  125: {
    what: "The docker command itself failed",
    detail:
      "The container never started. The daemon rejected the run: a flag it did not understand, a conflicting name, a port already bound, an invalid mount. The error is on the command line's output rather than in the container's logs, because there are none.",
    fix: "Read the output of the run command itself. Nothing was created, so there is nothing to inspect.",
    severity: "high",
  },
  126: {
    what: "The command was found and could not be executed",
    detail:
      "Almost always one of three things: the file is not executable, it has CRLF line endings so the kernel looks for an interpreter called `/bin/sh\\r`, or it is a script whose shebang points at something not in the image.",
    fix:
      "chmod +x it in the Dockerfile, check the file was not committed with Windows line endings, and confirm the shebang's interpreter exists in the image.",
    severity: "high",
  },
  127: {
    what: "The command was not found",
    detail:
      "The binary is not at that path in the image. On a distroless or scratch base this is usually a shell that is not there at all, which is why RUN works in the build stage and the entrypoint fails in the final one.",
    fix:
      "docker run --entrypoint sh the image and look, or check that the final stage copies the binary and that the path in ENTRYPOINT matches where it landed.",
    severity: "high",
  },
  128: {
    what: "An invalid argument to exit",
    detail: "The program called exit with something outside 0 to 255, or with a non-integer.",
    fix: "Look at what the program passes to exit.",
    severity: "medium",
  },
  130: {
    what: "Terminated by SIGINT, which is Ctrl-C",
    detail: "128 + 2. A person interrupted it, or something forwarded an interrupt.",
    fix: "Expected when you pressed Ctrl-C. Unexpected in a detached container.",
    severity: "info",
  },
  137: {
    what: "Killed by SIGKILL, which is usually the OOM killer",
    detail:
      "128 + 9, and it means two different things wearing the same number. Either the kernel's OOM killer ended the process because the container hit its memory limit, or docker stop timed out after the grace period and Docker escalated from SIGTERM to SIGKILL. docker inspect tells you which: State.OOMKilled is the deciding field.",
    fix:
      "Check docker inspect --format '{{.State.OOMKilled}}'. If true, raise the limit or fix the leak, and remember a JVM or Node process needs to be told the limit or it sizes its heap from the host's memory. If false, your process is ignoring SIGTERM, which is usually a shell as PID 1.",
    severity: "critical",
  },
  139: {
    what: "Segmentation fault",
    detail:
      "128 + 11. The process tried to access memory it did not own. In a container this is often an architecture mismatch: an amd64 binary on arm64 under emulation, or a library built against a different libc than the base image provides.",
    fix:
      "Check the image architecture against the host, and check for a glibc binary on an Alpine base, which uses musl.",
    severity: "critical",
  },
  143: {
    what: "Terminated by SIGTERM, cleanly",
    detail:
      "128 + 15. docker stop asked the process to stop and it did, within the grace period. This is what a correct shutdown looks like.",
    fix: "Nothing to investigate. This is the code you want to see when a container is stopped deliberately.",
    severity: "info",
  },
};

export const explainExitCode = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("explain", "Paste an exit code, e.g. 137. One per line for several.");
  }

  const codes = [...new Set([...src.matchAll(/\b(\d{1,3})\b/g)].map((m) => Number(m[1])))];
  if (codes.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No exit code found",
        detail: "Paste the number. docker ps -a shows it in the STATUS column as Exited (N).",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];

  for (const code of codes) {
    const known = EXIT_CODES[code];
    if (known !== undefined) {
      rows.push(`${String(code).padStart(3)}  ${known.what}`);
      findings.push({
        id: `DOCKER_EXIT_${code}`,
        severity: known.severity,
        lens: code === 137 || code === 139 ? "reliability" : "validity",
        title: `Exit ${code}: ${known.what}`,
        resource: String(code),
        detail: known.detail,
        fix: known.fix,
      });
      continue;
    }

    if (code > 128 && code < 192) {
      const signal = code - 128;
      const NAMES: Record<number, string> = {
        1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 4: "SIGILL", 6: "SIGABRT",
        8: "SIGFPE", 9: "SIGKILL", 11: "SIGSEGV", 13: "SIGPIPE", 14: "SIGALRM", 15: "SIGTERM",
      };
      const name = NAMES[signal] ?? `signal ${signal}`;
      rows.push(`${String(code).padStart(3)}  Killed by ${name}`);
      findings.push({
        id: "DOCKER_EXIT_SIGNAL",
        severity: "high",
        lens: "reliability",
        title: `Exit ${code}: killed by ${name}`,
        resource: String(code),
        detail: `Anything above 128 is 128 plus the signal number, so ${code} is 128 + ${signal}. The process did not choose to exit; something ended it.`,
        fix: `Work out what sent ${name}. For a container that is usually the daemon, the OOM killer, or an init system on the host.`,
      });
      continue;
    }

    rows.push(`${String(code).padStart(3)}  Chosen by the application`);
    findings.push({
      id: "DOCKER_EXIT_APPLICATION",
      severity: "medium",
      lens: "validity",
      title: `Exit ${code} came from the program, not from Docker`,
      resource: String(code),
      detail:
        "Docker reserves 125, 126, 127 and anything above 128. Everything else is whatever the program returned, and its meaning is documented by the program rather than by Docker.",
      fix: "Check the application's own documentation for that code, and read its logs.",
    });
  }

  const worst = findings.some((f) => f.severity === "critical");
  return {
    verdict: {
      ok: codes.every((c) => c === 0 || c === 143 || c === 130),
      title: codes.length === 1 ? `Exit ${codes[0]}` : `${codes.length} exit codes`,
      detail: worst
        ? "At least one of these is the container being killed rather than exiting, which is a different investigation."
        : "Docker owns 125, 126, 127 and everything above 128. The rest belongs to the program.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Codes",
    formattedNote: "Above 128, subtract 128 to get the signal number.",
    formattedApply: false,
  };
};
