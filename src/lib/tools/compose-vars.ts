// Three tools about where a Compose value actually comes from.
//
//   testComposeInterpolation - ${VAR}, ${VAR:-default} and friends. An UNSET
//                              variable becomes an empty string and Compose
//                              only warns, so `image: app:${TAG}` becomes
//                              `app:` and the failure is about the image name.
//   testEnvPrecedence        - which source wins. The one that catches people
//                              is that a variable in your SHELL does not reach
//                              the container at all, and the .env file next to
//                              the compose file is for interpolation rather
//                              than for the container's environment.
//   previewComposeMerge      - what `-f a.yml -f b.yml` produces. Some lists
//                              are APPENDED, which means an override can add a
//                              port and can never remove one.

import { type AnalysisResult, type Finding } from "./findings";
import { parseYaml } from "./yaml-lint";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

/** Split on the first line that is exactly three dashes. */
const splitOnSeparator = (src: string): [string, string, boolean] => {
  const lines = src.split("\n");
  const at = lines.findIndex((l) => l.trim() === "---");
  if (at === -1) return ["", src, false];
  return [lines.slice(0, at).join("\n"), lines.slice(at + 1).join("\n"), true];
};

/** `NAME=value` lines, the .env format. */
const readEnvLines = (src: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const raw of src.split("\n")) {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)$/.exec(text);
    if (m) out.set(m[1]!, m[2]!.replace(/^["']|["']$/g, ""));
  }
  return out;
};

// ---------------------------------------------------------------------------
// 1. Interpolation
// ---------------------------------------------------------------------------

interface Interp {
  raw: string;
  name: string;
  op?: string;
  arg?: string;
}

const findInterpolations = (text: string): Interp[] => {
  const out: Interp[] = [];
  // ${NAME}, ${NAME:-x}, ${NAME-x}, ${NAME:?x}, ${NAME?x}, ${NAME:+x}, ${NAME+x}
  for (const m of text.matchAll(/\$\{([A-Za-z_][\w.]*)(:?[-?+])?([^}]*)\}/g)) {
    out.push({ raw: m[0], name: m[1]!, op: m[2], arg: m[3] });
  }
  // Bare $NAME, but not $$NAME, which is an escape.
  for (const m of text.matchAll(/(^|[^$])\$([A-Za-z_][\w]*)/g)) {
    out.push({ raw: `$${m[2]}`, name: m[2]! });
  }
  return out;
};

export const testComposeInterpolation = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      'Put the .env values above a line of three dashes and the compose text below it.',
    );
  }

  const [envText, body, hasSeparator] = splitOnSeparator(src);
  const env = readEnvLines(envText);
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const interps = findInterpolations(body);
  if (interps.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No interpolation found",
        detail:
          hasSeparator
            ? "Nothing below the separator uses ${ } or $NAME."
            : "Put the .env values above a line of three dashes, and the compose text below it.",
      },
      findings,
    };
  }

  const rows: string[] = [];
  let output = body;
  let failed = false;

  for (const i of interps) {
    const set = env.has(i.name);
    const value = env.get(i.name) ?? "";
    const emptyValue = set && value === "";
    let resolved: string;
    let why: string;

    if (i.op === ":-") {
      resolved = set && !emptyValue ? value : i.arg ?? "";
      why = set && !emptyValue ? "set and not empty" : "unset or empty, so the default is used";
    } else if (i.op === "-") {
      resolved = set ? value : i.arg ?? "";
      why = set ? (emptyValue ? "SET BUT EMPTY, so the default is NOT used" : "set") : "unset, so the default is used";
    } else if (i.op === ":+") {
      resolved = set && !emptyValue ? i.arg ?? "" : "";
      why = set && !emptyValue ? "set, so the alternative is used" : "unset or empty";
    } else if (i.op === "+") {
      resolved = set ? i.arg ?? "" : "";
      why = set ? "set, so the alternative is used" : "unset";
    } else if (i.op === ":?" || i.op === "?") {
      const missing = i.op === ":?" ? !set || emptyValue : !set;
      resolved = missing ? "(compose exits)" : value;
      why = missing ? "REQUIRED and missing, so the command fails" : "set";
      if (missing) {
        failed = true;
        add({
          id: "COMPOSE_INTERP_REQUIRED_MISSING",
          severity: "high",
          lens: "validity",
          title: `${i.name} is required and is not set`,
          resource: i.raw,
          detail: `The ${i.op} form makes Compose exit with the message after it rather than carrying on with an empty value. That is the correct way to make a variable mandatory, and here it means the command stops: ${i.arg ?? "(no message given)"}`,
          fix: `Set ${i.name} in the .env file or in your shell before running compose.`,
        });
      }
    } else {
      resolved = value;
      why = set ? (emptyValue ? "set but empty" : "set") : "UNSET, so it becomes an empty string";
    }

    rows.push(`${i.raw.padEnd(30)} ${resolved === "" ? "(empty)" : resolved}    ${why}`);
    output = output.split(i.raw).join(resolved);

    // Only the bare form. Every other form states what should happen when the
    // variable is missing, so warning about it would be telling somebody off
    // for handling the case.
    if (!set && i.op === undefined) {
      add({
        id: "COMPOSE_INTERP_UNSET_IS_EMPTY",
        severity: "critical",
        lens: "reliability",
        title: `${i.name} is not set, so ${i.raw} becomes an empty string`,
        resource: i.raw,
        detail:
          "Compose prints a warning and carries on. So image: app:${TAG} becomes app: and fails with an error about the image reference, ports: \"${PORT}:80\" becomes :80 and binds a random port, and an environment value silently becomes empty. The warning scrolls past above whatever went wrong.",
        fix: `Use \${${i.name}:-default} for a fallback, or \${${i.name}:?${i.name} must be set} to stop rather than continue with nothing.`,
      });
    }

    if (i.op === "-" && emptyValue) {
      add({
        id: "COMPOSE_INTERP_DASH_VS_COLON_DASH",
        severity: "high",
        lens: "validity",
        title: `${i.name} is set to an empty value, and the - form does not replace it`,
        resource: i.raw,
        detail:
          "Without the colon, the default applies only when the variable is UNSET. A variable that exists and is empty, which is what an .env line like NAME= gives you, is considered set, so the default is skipped and the empty string is used.",
        fix: `Write \${${i.name}:-${i.arg ?? "default"}} with the colon, which treats empty the same as unset.`,
      });
    }
  }

  if (/\$\$/.test(body)) {
    add({
      id: "COMPOSE_INTERP_ESCAPED_DOLLAR",
      severity: "info",
      lens: "validity",
      title: "$$ passes a literal $ through to the container",
      resource: "$$",
      detail:
        "Which is how a shell variable, a cron entry or an awk script survives being written in a compose file. Compose consumes single dollars and leaves $$ as one dollar, so a command that works in a terminal and fails in compose is usually missing these.",
      fix: "Nothing to change. Remember it whenever a command in the compose file uses shell variables.",
    });
  }

  add({
    id: "COMPOSE_INTERP_DOTENV_IS_NOT_CONTAINER_ENV",
    severity: "high",
    lens: "validity",
    title: "The .env file feeds the compose file, not the container",
    resource: ".env",
    detail:
      "Compose reads .env from the project directory and uses it to fill in ${ } while parsing the YAML. Nothing in it reaches the container's environment unless the compose file also passes it in through environment: or env_file:. This is the commonest confusion in Compose, because both files look like lists of environment variables.",
    fix:
      "To give the container a variable, list it under environment: or point env_file: at the file. To fill in a value in the compose file itself, .env is the right place.",
  });

  return {
    verdict: {
      ok: !failed && findings.every((f) => f.severity !== "critical"),
      title: failed
        ? "Compose would exit before starting anything"
        : `${interps.length} interpolation${interps.length === 1 ? "" : "s"}`,
      detail:
        "The resolved text is below. Anything unset resolves to an empty string unless a default or a required marker says otherwise.",
    },
    findings,
    formatted: `${rows.join("\n")}\n\n${"-".repeat(40)}\n\n${output}`,
    formattedLabel: "Resolution and result",
    formattedNote: "Compose warns about an unset variable and carries on regardless.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Environment precedence
// ---------------------------------------------------------------------------

/** Highest first, which is the order Compose resolves them in. */
const SOURCES = [
  { key: "run", label: "docker run -e / compose run -e", rank: 1 },
  { key: "environment", label: "environment: in the compose file", rank: 2 },
  { key: "env_file", label: "env_file:", rank: 3 },
  { key: "dockerfile", label: "Dockerfile ENV", rank: 4 },
  { key: "shell", label: "your shell", rank: 99 },
];

export const testEnvPrecedence = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      "One line per source, e.g. dockerfile: PORT=8080 then environment: PORT=3000.",
    );
  }

  const byVar = new Map<string, Map<string, string>>();
  const seen = new Set<string>();

  for (const raw of src.split("\n")) {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) continue;
    const m = /^(run|environment|env_file|dockerfile|shell)\s*:\s*(?:-e\s+|ENV\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)$/i.exec(
      text,
    );
    if (m === null) continue;
    const source = m[1]!.toLowerCase();
    const name = m[2]!;
    seen.add(source);
    const entry = byVar.get(name) ?? new Map<string, string>();
    entry.set(source, m[3]!.replace(/^["']|["']$/g, ""));
    byVar.set(name, entry);
  }

  if (byVar.size === 0) {
    return {
      verdict: {
        ok: false,
        title: "No sources found",
        detail:
          "Prefix each line with its source: run, environment, env_file, dockerfile or shell. For example, dockerfile: PORT=8080.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  for (const [name, sources] of byVar) {
    const ranked = SOURCES.filter((s) => sources.has(s.key)).sort((a, b) => a.rank - b.rank);
    const winner = ranked.find((s) => s.key !== "shell");

    rows.push(
      `${name}`,
      ...ranked.map(
        (s) =>
          `  ${s === winner ? "->" : "  "} ${s.label.padEnd(32)} ${sources.get(s.key)}${
            s.key === "shell" ? "   (does not reach the container)" : ""
          }`,
      ),
      `  = ${winner === undefined ? "(nothing reaches the container)" : sources.get(winner.key)}`,
      "",
    );

    if (sources.has("shell")) {
      add({
        id: "COMPOSE_ENV_SHELL_DOES_NOT_PASS_THROUGH",
        severity: "critical",
        lens: "validity",
        title: `${name} being set in your shell does not put it in the container`,
        resource: name,
        detail:
          "A container does not inherit your shell's environment. Compose reads the shell only to fill in ${ } while parsing the compose file. So exporting a variable and running compose up gives the container nothing, and the same command in a terminal works, which is why this one takes so long to spot.",
        fix: `Pass it through explicitly with a bare key: environment: [${name}]. With no value, Compose takes it from the shell at parse time, which is the only route from your shell into the container.`,
      });
    }

    if (sources.has("env_file") && sources.has("environment")) {
      add({
        id: "COMPOSE_ENV_FILE_LOSES_TO_ENVIRONMENT",
        severity: "high",
        lens: "validity",
        title: `${name} is in both env_file and environment, and environment wins`,
        resource: name,
        detail:
          "environment: is more specific than env_file:, so a value in the compose file always beats one in the file it points at. That is the right way round and it means a shared env_file cannot override a per-service value, which is usually discovered when somebody tries exactly that.",
        fix: "Remove the duplicate from whichever file should not own it, so there is one place to look.",
      });
    }

    if (sources.has("dockerfile") && ranked.some((s) => s.rank < 4)) {
      add({
        id: "COMPOSE_ENV_DOCKERFILE_IS_THE_FLOOR",
        severity: "info",
        lens: "validity",
        title: `The Dockerfile's ENV ${name} is a default that everything else overrides`,
        resource: name,
        detail:
          "ENV is baked into the image, so it is the value when nothing else supplies one. It is also recorded in the image metadata, which is why a credential in an ENV is readable with docker history by anybody who can pull the image.",
        fix: "Keep ENV for genuine defaults, and never for anything secret.",
      });
    }
  }

  add({
    id: "COMPOSE_ENV_DOTENV_IS_SEPARATE",
    severity: "high",
    lens: "validity",
    title: "The .env file is not one of these sources",
    resource: ".env",
    detail:
      "Compose reads .env from the project directory to fill in ${ } in the compose file itself. It is not env_file:, it does not reach the container, and a variable that appears in both places can easily hold two different values without anything saying so.",
    fix:
      "Use .env for values the compose file interpolates. Use env_file: for values the container needs.",
  });

  return {
    verdict: {
      ok: !seen.has("shell"),
      title: `${byVar.size} variable${byVar.size === 1 ? "" : "s"} across ${seen.size} source${seen.size === 1 ? "" : "s"}`,
      detail:
        "Highest to lowest: -e on the command, then environment:, then env_file:, then the Dockerfile's ENV. Your shell is not on that list.",
    },
    findings,
    formatted: rows.join("\n").trimEnd(),
    formattedLabel: "Resolution",
    formattedNote: "The arrow marks the source that wins.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Override merge
// ---------------------------------------------------------------------------

/** Keys whose sequences are APPENDED rather than replaced. */
const APPENDED = new Set([
  "ports", "expose", "volumes", "dns", "dns_search", "tmpfs", "cap_add", "cap_drop",
  "security_opt", "devices", "external_links", "extra_hosts", "env_file",
]);

/** Sequences that are REPLACED even though they look like lists. */
const REPLACED_LIST = new Set(["command", "entrypoint", "healthcheck"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Turn `A=1` list form into a map so environment merges by key. */
const asMap = (v: unknown): Obj | undefined => {
  if (isObj(v)) return v;
  if (Array.isArray(v)) {
    const out: Obj = {};
    for (const item of v) {
      if (typeof item !== "string") return undefined;
      const at = item.indexOf("=");
      if (at === -1) out[item] = null;
      else out[item.slice(0, at)] = item.slice(at + 1);
    }
    return out;
  }
  return undefined;
};

const mergeService = (
  base: Obj,
  over: Obj,
  note: (key: string, how: string) => void,
): Obj => {
  const out: Obj = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const existing = out[key];
    if (existing === undefined) {
      out[key] = value;
      continue;
    }
    if (APPENDED.has(key) && Array.isArray(existing) && Array.isArray(value)) {
      out[key] = [...existing, ...value];
      note(key, "appended");
      continue;
    }
    if (REPLACED_LIST.has(key)) {
      out[key] = value;
      note(key, "replaced");
      continue;
    }
    if (key === "environment" || key === "labels") {
      const a = asMap(existing);
      const b = asMap(value);
      if (a !== undefined && b !== undefined) {
        out[key] = { ...a, ...b };
        note(key, "merged by key");
        continue;
      }
    }
    if (isObj(existing) && isObj(value)) {
      out[key] = { ...existing, ...value };
      note(key, "merged by key");
      continue;
    }
    out[key] = value;
    note(key, "replaced");
  }
  return out;
};

export const previewComposeMerge = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "merge",
      "Paste the base compose file, then a line of three dashes, then the override.",
    );
  }

  const [baseText, overText, hasSeparator] = splitOnSeparator(src);
  if (!hasSeparator) {
    return {
      verdict: {
        ok: false,
        title: "No separator",
        detail:
          "Put a line containing only three dashes between the base file and the override, in the order you pass them to -f.",
      },
      findings: [],
    };
  }

  const a = parseYaml(baseText);
  const b = parseYaml(overText);
  if (!a.verdict.ok || !b.verdict.ok) {
    const bad = a.verdict.ok ? b : a;
    return {
      verdict: {
        ok: false,
        title: `The ${a.verdict.ok ? "override" : "base"} file is not valid YAML`,
        detail: bad.verdict.detail,
      },
      findings: [],
    };
  }

  const baseDoc = (a.documents[0] ?? {}) as Obj;
  const overDoc = (b.documents[0] ?? {}) as Obj;
  const baseServices = isObj(baseDoc.services) ? baseDoc.services : {};
  const overServices = isObj(overDoc.services) ? overDoc.services : {};

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const merged: Obj = {};
  const appendedKeys = new Set<string>();
  const replacedLists = new Set<string>();

  for (const name of new Set([...Object.keys(baseServices), ...Object.keys(overServices)])) {
    const base = isObj(baseServices[name]) ? (baseServices[name] as Obj) : {};
    const over = isObj(overServices[name]) ? (overServices[name] as Obj) : {};
    merged[name] = mergeService(base, over, (key, how) => {
      if (how === "appended") appendedKeys.add(`${name}.${key}`);
      if (how === "replaced" && REPLACED_LIST.has(key)) replacedLists.add(`${name}.${key}`);
    });
  }

  if (Object.keys(merged).length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No services found",
        detail: "Both documents need a services: mapping for there to be anything to merge.",
      },
      findings,
    };
  }

  if (appendedKeys.size > 0) {
    add({
      id: "COMPOSE_MERGE_LISTS_ARE_APPENDED",
      severity: "critical",
      lens: "reliability",
      title: `${[...appendedKeys].join(", ")} ${appendedKeys.size === 1 ? "is" : "are"} APPENDED, so an override can add and can never remove`,
      resource: [...appendedKeys].join(", "),
      detail:
        "For these keys the override's entries are added to the base's rather than replacing them. So an override that exists to stop publishing a port publishes both, and a base with a bind mount for development cannot be undone in a production override. There is no syntax for removing an entry: the only way is to restructure so the base does not have it.",
      fix:
        "Keep the shared file minimal and put anything environment-specific in the override, rather than putting a default in the base and trying to take it back.",
    });
  }

  if (replacedLists.size > 0) {
    add({
      id: "COMPOSE_MERGE_COMMAND_IS_REPLACED",
      severity: "high",
      lens: "validity",
      title: `${[...replacedLists].join(", ")} ${replacedLists.size === 1 ? "is" : "are"} replaced wholesale, despite being a list`,
      resource: [...replacedLists].join(", "),
      detail:
        "command, entrypoint and healthcheck are single values that happen to be written as lists, so the override's version replaces the base's entirely rather than appending to it. That is the opposite of how ports behaves, in the same file, which is why the merge rules are so hard to hold in your head.",
      fix: "Write the whole command in the override. Nothing from the base survives.",
    });
  }

  // A duplicated host port is a real failure at up time.
  for (const [name, svc] of Object.entries(merged)) {
    const ports = isObj(svc) ? (svc as Obj).ports : undefined;
    if (!Array.isArray(ports)) continue;
    const hosts = ports
      .map((p) => (typeof p === "string" ? p.split(":").slice(0, -1).pop() : undefined))
      .filter((p): p is string => p !== undefined);
    const dupes = hosts.filter((p, i) => hosts.indexOf(p) !== i);
    if (dupes.length > 0) {
      add({
        id: "COMPOSE_MERGE_DUPLICATE_PORT",
        severity: "high",
        lens: "validity",
        title: `${name} ends up publishing host port ${[...new Set(dupes)].join(", ")} twice`,
        resource: name,
        detail:
          "Appending produced two entries binding the same host port. Compose accepts the file and the container fails to start with an address already in use, which reads like something else on the host is holding the port.",
        fix: "Remove the entry from the base file, since an override cannot.",
      });
    }
  }

  add({
    id: "COMPOSE_MERGE_RELATIVE_PATHS",
    severity: "high",
    lens: "validity",
    title: "Relative paths in the override resolve against the FIRST file's directory",
    resource: "paths",
    detail:
      "The project directory is set by the first -f, so a build context or a bind mount written relative to the override file itself resolves somewhere else entirely. An override kept in a subdirectory is where this bites, and the error is a missing path that plainly exists.",
    fix:
      "Keep override files beside the base file, or use absolute paths, or set the project directory explicitly with --project-directory.",
  });

  add({
    id: "COMPOSE_MERGE_ORDER_MATTERS",
    severity: "info",
    lens: "validity",
    title: "The last -f wins for everything that is replaced rather than appended",
    resource: "-f",
    detail:
      "Files are merged left to right, so the rightmost is the most specific. docker compose config prints the result, which is the only reliable way to see what a stack of overrides produced.",
    fix: "Run docker compose config before an apply you care about, and read the ports section in particular.",
  });

  const render = (v: unknown, indent = 0): string => {
    const pad = " ".repeat(indent);
    if (Array.isArray(v)) {
      return v.map((item) => `${pad}- ${typeof item === "object" && item !== null ? "\n" + render(item, indent + 4) : String(item)}`).join("\n");
    }
    if (isObj(v)) {
      return Object.entries(v)
        .map(([k, val]) =>
          typeof val === "object" && val !== null
            ? `${pad}${k}:\n${render(val, indent + 2)}`
            : `${pad}${k}: ${val === null ? "" : String(val)}`,
        )
        .join("\n");
    }
    return `${pad}${String(v)}`;
  };

  return {
    verdict: {
      ok: appendedKeys.size === 0 && findings.every((f) => f.severity !== "critical"),
      title: `${Object.keys(merged).length} service${Object.keys(merged).length === 1 ? "" : "s"} merged`,
      detail:
        appendedKeys.size > 0
          ? "At least one list was appended rather than replaced, which is the merge rule that surprises people."
          : "Nothing here was appended, so every override replaced what it named.",
    },
    findings,
    formatted: `services:\n${render(merged, 2)}`,
    formattedLabel: "Merged result",
    formattedNote:
      "Compare against docker compose config, which is authoritative and prints the same thing.",
    formattedApply: false,
  };
};
