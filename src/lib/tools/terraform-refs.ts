// Four Terraform tools that operate on references rather than on whole files:
// version constraints, resource addresses, the cidr* functions, and import
// blocks. None of them needs a provider, a network call or a state file, which
// is why all four can be honest about their answer being exact.
//
// The one place a tool here has to admit it cannot know something is the import
// id: it comes from the cloud account, not from the configuration. Guessing it
// would be worse than saying so, so `generateImportBlocks` emits a placeholder
// and names the format where the format is documented.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseHcl, attr, children, descendants, type HclBlock } from "./hcl";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

/** Non-empty, non-comment lines with their 1-based numbers. */
const codeLines = (src: string): { text: string; line: number }[] =>
  src.split("\n").flatMap((raw, i) => {
    const text = raw.trim();
    if (text === "" || text.startsWith("#") || text.startsWith("//")) return [];
    return [{ text, line: i + 1 }];
  });

// ---------------------------------------------------------------------------
// 1. Version constraint parser
// ---------------------------------------------------------------------------

type Op = "=" | "!=" | ">" | ">=" | "<" | "<=" | "~>";

interface Term {
  op: Op;
  version: string;
  parts: number[];
  prerelease?: string;
  raw: string;
}

const OPS: Op[] = ["~>", ">=", "<=", "!=", ">", "<", "="];

const parseTerm = (raw: string): Term | undefined => {
  const text = raw.trim();
  if (text === "") return undefined;
  const op = OPS.find((o) => text.startsWith(o)) ?? "=";
  const rest = (text.startsWith(op) ? text.slice(op.length) : text).trim();
  const m = /^(\d+(?:\.\d+){0,2})(?:-([0-9A-Za-z.-]+))?$/.exec(rest);
  if (!m) return undefined;
  return {
    op,
    version: m[1]!,
    parts: m[1]!.split(".").map(Number),
    prerelease: m[2],
    raw: text,
  };
};

/** The window a `~>` term allows, spelled out. Only defined for `~>`. */
const pessimisticWindow = (t: Term): { low: string; high: string } | undefined => {
  const [a = 0, b, c] = t.parts;
  if (t.parts.length === 3) {
    return { low: `${a}.${b}.${c}`, high: `${a}.${(b ?? 0) + 1}.0` };
  }
  if (t.parts.length === 2) return { low: `${a}.${b}.0`, high: `${a + 1}.0.0` };
  return undefined;
};

const cmp = (a: number[], b: number[]): number => {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
};

/**
 * Does a concrete version satisfy a constraint set? Exported because the lock
 * file viewer needs the same answer, and reimplementing it there would let the
 * two disagree about `~>`, which is the part that is easy to get wrong.
 *
 * Returns `undefined` when either side does not parse, so a caller can stay
 * quiet rather than guess.
 */
export const satisfiesConstraint = (
  version: string,
  constraint: string,
): boolean | undefined => {
  const v = parseTerm(version);
  if (v === undefined) return undefined;
  const terms = constraint
    .split(",")
    .map((piece) => parseTerm(piece))
    .filter((t): t is Term => t !== undefined);
  if (terms.length === 0) return undefined;

  for (const t of terms) {
    const c = cmp(v.parts, t.parts);
    if (t.op === "=" && c !== 0) return false;
    if (t.op === "!=" && c === 0) return false;
    if (t.op === ">" && c <= 0) return false;
    if (t.op === ">=" && c < 0) return false;
    if (t.op === "<" && c >= 0) return false;
    if (t.op === "<=" && c > 0) return false;
    if (t.op === "~>") {
      const w = pessimisticWindow(t);
      if (w === undefined) continue;
      if (c < 0) return false;
      if (cmp(v.parts, w.high.split(".").map(Number)) >= 0) return false;
    }
  }
  return true;
};

/**
 * Where the constraints came from. A bare list of strings and a `terraform`
 * block get the same analysis, but the advice differs: an unbounded
 * `required_version` and an unbounded provider version fail differently.
 */
interface Source {
  label: string;
  kind: "core" | "provider" | "module" | "bare";
  text: string;
  line?: number;
}

const collectConstraints = (src: string): Source[] => {
  const out: Source[] = [];

  // A `{` anywhere means this is configuration rather than a list of strings.
  if (src.includes("{")) {
    const blocks = parseHcl(src);
    for (const top of blocks) {
      for (const tf of top.type === "terraform" ? [top] : descendants(top, "terraform")) {
        const rv = attr(tf, "required_version");
        if (rv !== undefined && typeof rv.value === "string") {
          out.push({ label: "required_version", kind: "core", text: rv.value, line: rv.line });
        }
        for (const rp of children(tf, "required_providers")) {
          for (const [name, a] of Object.entries(rp.attrs)) {
            // `aws = "~> 5.0"` and `aws = { version = "~> 5.0" }` both occur.
            const inline = /version\s*=\s*"([^"]*)"/.exec(a.raw);
            const text = inline?.[1] ?? (typeof a.value === "string" ? a.value : undefined);
            if (text !== undefined) {
              out.push({ label: `provider ${name}`, kind: "provider", text, line: a.line });
            }
          }
        }
      }
      for (const mod of top.type === "module" ? [top] : descendants(top, "module")) {
        const v = attr(mod, "version");
        if (v !== undefined && typeof v.value === "string") {
          out.push({
            label: `module ${mod.labels[0] ?? "(unnamed)"}`,
            kind: "module",
            text: v.value,
            line: v.line,
          });
        }
      }
    }
    return out;
  }

  for (const { text, line } of codeLines(src)) {
    out.push({ label: text, kind: "bare", text: text.replace(/^"|"$/g, ""), line });
  }
  return out;
};

export const parseVersionConstraints = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "parse",
      'Paste a constraint like "~> 5.0", or a whole terraform block with required_version and required_providers.',
    );
  }

  const sources = collectConstraints(src);
  if (sources.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No version constraints found",
        detail:
          "There is no required_version, no required_providers version and no module version here. Paste the constraint strings on their own if that is easier.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rendered: string[] = [];

  for (const source of sources) {
    const terms = source.text
      .split(",")
      .map((piece) => ({ piece: piece.trim(), term: parseTerm(piece) }))
      .filter((t) => t.piece !== "");

    const bad = terms.filter((t) => t.term === undefined);
    for (const b of bad) {
      add({
        id: "TF_VER_INVALID",
        severity: "critical",
        lens: "validity",
        title: `${source.label}: "${b.piece}" is not a valid constraint`,
        resource: source.label,
        line: source.line,
        detail:
          "Terraform accepts an optional operator followed by up to three numeric components. A leading v, a wildcard, or a range written with a hyphen are all rejected, and the message names the whole string rather than the part at fault.",
        fix: 'Write it as an operator plus a version, e.g. ">= 1.5.0", and separate several with commas.',
      });
    }

    const good = terms.flatMap((t) => (t.term ? [t.term] : []));
    if (good.length === 0) continue;

    // --- the pessimistic operator, which is the whole reason for this page ---

    for (const t of good) {
      if (t.op !== "~>") continue;
      const w = pessimisticWindow(t);
      if (w === undefined) {
        add({
          id: "TF_VER_PESSIMISTIC_ONE_PART",
          severity: "medium",
          lens: "reliability",
          title: `${source.label}: "~> ${t.version}" gives the operator only one component to work with`,
          resource: source.label,
          line: source.line,
          detail:
            "The operator allows the rightmost component you wrote to increment. With a single component there is nothing to the right of it, so what it permits is not obvious from reading it and almost nobody means what it does.",
          fix: `Write "~> ${t.version}.0" to allow minor releases, or "~> ${t.version}.0.0" to allow only patches.`,
        });
        continue;
      }
      rendered.push(
        `${source.label}: ~> ${t.version}  allows >= ${w.low} and < ${w.high}`,
      );
      add({
        id: t.parts.length === 3 ? "TF_VER_PESSIMISTIC_PATCH" : "TF_VER_PESSIMISTIC_MINOR",
        severity: "info",
        lens: "reliability",
        title:
          t.parts.length === 3
            ? `${source.label}: "~> ${t.version}" allows patches only, up to but not including ${w.high}`
            : `${source.label}: "~> ${t.version}" allows minor releases, up to but not including ${w.high}`,
        resource: source.label,
        line: source.line,
        detail:
          t.parts.length === 3
            ? `Three components means the patch may move. ${t.parts[0]}.${(t.parts[1] ?? 0) + 1}.0 is excluded, so a minor release with a bug fix you want will not be picked up without editing this line.`
            : `Two components means the minor may move. ${t.parts[0]! + 1}.0.0 is excluded, so a major release cannot arrive by surprise, which is usually the intent.`,
        fix:
          t.parts.length === 3
            ? `If you meant to allow minor releases, write "~> ${t.parts[0]}.${t.parts[1]}".`
            : `If you meant to allow patches only, write "~> ${t.version}.0".`,
      });
    }

    // --- no upper bound ------------------------------------------------------

    const hasUpper = good.some(
      (t) => t.op === "<" || t.op === "<=" || t.op === "~>" || t.op === "=",
    );
    if (!hasUpper) {
      add({
        id: source.kind === "core" ? "TF_VER_CORE_NO_UPPER" : "TF_VER_NO_UPPER",
        severity: source.kind === "bare" ? "medium" : "high",
        lens: "reliability",
        title: `${source.label}: no upper bound, so a major release is allowed in`,
        resource: source.label,
        line: source.line,
        detail:
          source.kind === "core"
            ? "Whoever runs Terraform next gets whatever version they have installed, including a major one. Core majors have removed syntax before, so the failure lands on a colleague who changed nothing."
            : "A provider major release is allowed to remove arguments and change resource behaviour. With no upper bound the next init after the release picks it up and the failure is not attributable to any change of yours.",
        fix: `Add a bound: "${source.text.trim()}, < ${
          (good[0]?.parts[0] ?? 1) + 1
        }.0.0", or replace the whole thing with a ~> constraint.`,
      });
    }

    // --- an exact pin --------------------------------------------------------

    const exact = good.find((t) => t.op === "=" && t.parts.length === 3);
    if (exact !== undefined && good.length === 1) {
      add({
        id: source.kind === "core" ? "TF_VER_CORE_EXACT" : "TF_VER_EXACT",
        severity: source.kind === "core" ? "medium" : "low",
        lens: "reliability",
        title: `${source.label}: pinned exactly to ${exact.version}`,
        resource: source.label,
        line: source.line,
        detail:
          source.kind === "core"
            ? "Every person and every pipeline must have exactly this version or Terraform refuses to run. That is defensible when a tfenv file or a container image guarantees it, and a support burden otherwise."
            : "Patch releases are usually provider bug fixes, and this excludes them. For a provider the lock file already pins the exact version, so the constraint does not need to.",
        fix:
          source.kind === "core"
            ? `Prefer "~> ${exact.parts[0]}.${exact.parts[1]}" unless something enforces the exact version for everyone.`
            : `Prefer "~> ${exact.parts[0]}.${exact.parts[1]}.0" and let .terraform.lock.hcl hold the exact version.`,
      });
    }

    // --- contradictions ------------------------------------------------------

    const lows = good.filter((t) => t.op === ">=" || t.op === ">");
    const highs = good.filter((t) => t.op === "<" || t.op === "<=");
    for (const lo of lows) {
      for (const hi of highs) {
        if (cmp(lo.parts, hi.parts) >= 0) {
          add({
            id: "TF_VER_IMPOSSIBLE",
            severity: "critical",
            lens: "validity",
            title: `${source.label}: "${lo.raw}" and "${hi.raw}" cannot both hold`,
            resource: source.label,
            line: source.line,
            detail:
              "No version satisfies the set, so init fails on every run. Terraform reports that it could not find a matching version, which reads like a registry problem rather than a contradiction you wrote.",
            fix: "Remove or widen one of the two bounds.",
          });
        }
      }
    }

    // --- prereleases ---------------------------------------------------------

    for (const t of good) {
      if (t.prerelease === undefined) continue;
      add({
        id: "TF_VER_PRERELEASE",
        severity: "medium",
        lens: "reliability",
        title: `${source.label}: ${t.version}-${t.prerelease} is a prerelease`,
        resource: source.label,
        line: source.line,
        detail:
          "A prerelease is never selected by a range constraint, only by an exact match. So a bound like >= 1.0.0-beta1 will not pick up 1.0.0-beta2, and once the final release exists the prerelease is not what you get.",
        fix: "Move to the released version once there is one, and pin exactly while you need the prerelease.",
      });
    }

    if (!good.some((t) => t.op === "~>")) {
      const parts = good
        .map((t) => `${t.op === "=" ? "=" : t.op} ${t.version}`)
        .join(", ");
      rendered.push(`${source.label}: ${parts}`);
    }
  }

  const worst = findings.some((f) => f.severity === "critical");
  return {
    verdict: {
      ok: !worst,
      title: worst
        ? "At least one constraint cannot be satisfied"
        : `${sources.length} constraint${sources.length === 1 ? "" : " set"}${
            sources.length === 1 ? "" : "s"
          } read`,
      detail: worst
        ? "Init will fail on every run until the contradiction or the invalid string is fixed."
        : "Each constraint is spelled out as the range it allows. The pessimistic operator is the one worth reading twice.",
    },
    findings,
    formatted: rendered.join("\n"),
    formattedLabel: "What each constraint allows",
    formattedNote: "A version must satisfy every term in its set, not just one.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Resource address parser
// ---------------------------------------------------------------------------

interface Step {
  kind: "module" | "resource" | "data";
  type?: string;
  name: string;
  key?: string;
  keyKind?: "index" | "string";
}

const parseAddress = (
  text: string,
): { steps: Step[]; error?: string; trailing?: string } => {
  const steps: Step[] = [];
  // Split on dots that are not inside brackets or quotes.
  const parts: string[] = [];
  let buf = "";
  let depth = 0;
  let inQuote = false;
  for (const ch of text) {
    if (ch === '"') inQuote = !inQuote;
    if (!inQuote && ch === "[") depth++;
    if (!inQuote && ch === "]") depth--;
    if (ch === "." && depth === 0 && !inQuote) {
      parts.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  parts.push(buf);
  if (depth !== 0 || inQuote) return { steps, error: "Unbalanced brackets or quotes." };

  const takeKey = (piece: string) => {
    const m = /^([^[\]]+)(?:\[(.+)\])?$/.exec(piece);
    if (!m) return undefined;
    const key = m[2];
    if (key === undefined) return { name: m[1]!.trim() };
    const quoted = /^"(.*)"$/.exec(key);
    if (quoted) return { name: m[1]!.trim(), key: quoted[1]!, keyKind: "string" as const };
    if (/^\d+$/.test(key)) return { name: m[1]!.trim(), key, keyKind: "index" as const };
    return undefined;
  };

  let i = 0;
  while (i < parts.length) {
    const head = parts[i]!.trim();
    if (head === "") return { steps, error: "Empty component, so there are two dots together." };

    if (head === "module") {
      const next = parts[i + 1];
      if (next === undefined) return { steps, error: "module needs a name after it." };
      const k = takeKey(next.trim());
      if (k === undefined) return { steps, error: `Cannot read the module key in ${next}.` };
      steps.push({ kind: "module", ...k });
      i += 2;
      continue;
    }

    if (head === "data") {
      const type = parts[i + 1]?.trim();
      const name = parts[i + 2]?.trim();
      if (type === undefined || name === undefined) {
        return { steps, error: "A data address needs data.TYPE.NAME." };
      }
      const k = takeKey(name);
      if (k === undefined) return { steps, error: `Cannot read the key in ${name}.` };
      steps.push({ kind: "data", type, ...k });
      i += 3;
      // Anything after a data source is an attribute, not an address step.
      return i < parts.length
        ? { steps, trailing: parts.slice(i).join(".") }
        : { steps };
    }

    const name = parts[i + 1]?.trim();
    if (name === undefined) {
      return { steps, error: `"${head}" has no resource name after it.` };
    }
    const k = takeKey(name);
    if (k === undefined) return { steps, error: `Cannot read the key in ${name}.` };
    steps.push({ kind: "resource", type: head, ...k });
    i += 2;
    return i < parts.length ? { steps, trailing: parts.slice(i).join(".") } : { steps };
  }

  return { steps };
};

const renderStep = (s: Step): string => {
  const key = s.key === undefined ? "" : s.keyKind === "string" ? `["${s.key}"]` : `[${s.key}]`;
  if (s.kind === "module") return `module.${s.name}${key}`;
  if (s.kind === "data") return `data.${s.type}.${s.name}${key}`;
  return `${s.type}.${s.name}${key}`;
};

export const parseResourceAddresses = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "parse",
      'Paste one address per line, e.g. module.vpc.aws_subnet.private["eu-west-1a"].',
    );
  }

  const lines = codeLines(src);
  if (lines.length === 0) {
    return empty("parse", "Every line is blank or a comment.");
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rendered: string[] = [];
  let valid = 0;

  for (const { text, line } of lines) {
    const { steps, error, trailing } = parseAddress(text);

    if (error !== undefined || steps.length === 0) {
      add({
        id: "TF_ADDR_INVALID",
        severity: "high",
        lens: "validity",
        title: `Not a resource address: ${text}`,
        resource: text,
        line,
        detail: error ?? "Nothing in this line reads as an address.",
        fix: "An address is TYPE.NAME, data.TYPE.NAME, or either of those behind one or more module.NAME steps.",
      });
      continue;
    }

    valid++;
    const last = steps[steps.length - 1]!;
    rendered.push(
      `${steps.map(renderStep).join(".")}\n${steps
        .map((s, i) => `      ${i + 1}. ${s.kind.padEnd(9)} ${renderStep(s)}`)
        .join("\n")}`,
    );

    // --- an attribute is not part of an address -----------------------------

    if (trailing !== undefined && trailing !== "") {
      add({
        id: "TF_ADDR_ATTRIBUTE_SUFFIX",
        severity: "high",
        lens: "validity",
        title: `"${trailing}" is an attribute, not part of the address`,
        resource: text,
        line,
        detail:
          "An address identifies a resource. Attributes belong in expressions, so terraform state show and -target reject the longer form, and the error is about a resource that does not exist rather than about the extra component.",
        fix: `Use ${steps.map(renderStep).join(".")} for CLI commands, and keep the .${trailing} only inside expressions.`,
        evidence: buildExcerpt(src, line),
      });
    }

    // --- shell quoting, which is where most of the pain actually is ----------

    if (text.includes("[")) {
      const quoted = text.includes('"');
      add({
        id: "TF_ADDR_SHELL_QUOTING",
        severity: "medium",
        lens: "reliability",
        title: `This address needs quoting on the command line`,
        resource: text,
        line,
        detail: quoted
          ? "Square brackets and double quotes are both shell metacharacters. Unquoted, bash and zsh eat the quotes and may glob the brackets, so Terraform receives an address that is not the one you typed."
          : "Square brackets are glob characters. In zsh an unquoted address with brackets fails before Terraform runs at all, and in bash it silently passes through only while no file happens to match.",
        fix: `Wrap the whole address in single quotes: terraform state show '${text}'`,
      });
    }

    // --- count and for_each are visible in the key --------------------------

    const keyed = steps.filter((s) => s.key !== undefined);
    for (const s of keyed) {
      add({
        id: s.keyKind === "index" ? "TF_ADDR_COUNT_INDEX" : "TF_ADDR_FOREACH_KEY",
        severity: "info",
        lens: "reliability",
        title:
          s.keyKind === "index"
            ? `${renderStep(s)} is a count index, so it is positional`
            : `${renderStep(s)} is a for_each key`,
        resource: renderStep(s),
        line,
        detail:
          s.keyKind === "index"
            ? "A numeric key means count. Removing an earlier element renumbers every element after it, so this address refers to a different object after that change and Terraform destroys and recreates the tail of the list."
            : "A string key means for_each. The key is stable, so adding and removing entries leaves the others alone. This is the reason to prefer for_each over count.",
        fix:
          s.keyKind === "index"
            ? "If the collection ever changes in the middle, move the resource to for_each keyed by something meaningful."
            : "Nothing to change.",
      });
    }

    // --- module addresses on the CLI ----------------------------------------

    if (last.kind === "module") {
      add({
        id: "TF_ADDR_MODULE_ONLY",
        severity: "info",
        lens: "validity",
        title: `${text} addresses a whole module, not a resource`,
        resource: text,
        line,
        detail:
          "This is valid for -target and for terraform state list, and it is not valid for terraform state show, which needs a single object. -target on a module pulls in everything inside it.",
        fix: "Append the resource address inside the module if you meant one resource.",
      });
    }

    // --- data sources cannot be targeted or moved ---------------------------

    if (steps.some((s) => s.kind === "data")) {
      add({
        id: "TF_ADDR_DATA_SOURCE",
        severity: "info",
        lens: "reliability",
        title: `${text} is a data source`,
        resource: text,
        line,
        detail:
          "Data sources are read every plan and are not managed, so terraform state rm on one is harmless and terraform destroy ignores it. They do appear in state, which is why they show up in state list and confuse the count.",
        fix: "Nothing to change. Refresh it by running plan rather than by touching state.",
      });
    }
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high" && f.severity !== "critical"),
      title:
        valid === lines.length
          ? `${valid} address${valid === 1 ? "" : "es"} read`
          : `${valid} of ${lines.length} lines are addresses`,
      detail:
        "Each address is broken into its steps. The module path, if any, comes first and the resource is always last.",
    },
    findings,
    formatted: rendered.join("\n\n"),
    formattedLabel: "Address breakdown",
    formattedNote: "Quote the whole address in single quotes when passing it to a shell.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. cidrsubnet / cidrhost calculator
// ---------------------------------------------------------------------------

/** Exported so hcl-expr.ts can share the arithmetic rather than repeat it. */
export const ipv4ToInt = (ip: string): number | undefined => {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let out = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const n = Number(p);
    if (n > 255) return undefined;
    out = out * 256 + n;
  }
  return out;
};

export const intToIpv4 = (n: number): string =>
  [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");

interface Call {
  fn: "cidrsubnet" | "cidrhost" | "cidrnetmask";
  prefix: string;
  args: number[];
  line: number;
  raw: string;
}

/** Pull every cidr* call out of whatever was pasted, config or bare calls. */
const findCidrCalls = (src: string): Call[] => {
  const out: Call[] = [];
  const re =
    /\b(cidrsubnet|cidrhost|cidrnetmask)\s*\(\s*"([^"]*)"\s*((?:,\s*-?\d+\s*)*)\)/g;
  src.split("\n").forEach((text, i) => {
    for (const m of text.matchAll(re)) {
      const args = (m[3] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "")
        .map(Number);
      out.push({
        fn: m[1] as Call["fn"],
        prefix: m[2]!,
        args,
        line: i + 1,
        raw: m[0]!,
      });
    }
  });
  return out;
};

export const calculateCidrFunctions = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      'Paste calls like cidrsubnet("10.0.0.0/16", 8, 3), or the locals block they live in.',
    );
  }

  const calls = findCidrCalls(src);
  if (calls.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No cidr function calls found",
        detail:
          'Nothing here matches cidrsubnet, cidrhost or cidrnetmask with a quoted prefix. A prefix built from a variable cannot be resolved without the variable, so write the literal to work it out.',
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  const produced: { cidr: string; low: number; high: number; raw: string }[] = [];

  for (const call of calls) {
    const [network, lenText] = call.prefix.split("/");
    const base = ipv4ToInt(network ?? "");
    const prefixLen = Number(lenText);

    if (base === undefined || !/^\d{1,2}$/.test(lenText ?? "") || prefixLen > 32) {
      add({
        id: call.prefix.includes(":") ? "TF_CIDR_IPV6" : "TF_CIDR_BAD_PREFIX",
        severity: call.prefix.includes(":") ? "low" : "high",
        lens: "validity",
        title: call.prefix.includes(":")
          ? `${call.prefix} is IPv6, which this calculator does not resolve`
          : `${call.prefix} is not a valid IPv4 prefix`,
        resource: call.raw,
        line: call.line,
        detail: call.prefix.includes(":")
          ? "The functions work identically on IPv6 with 128 bits instead of 32, so the newbits and netnum rules below still apply. This page does the arithmetic for IPv4 only, and saying so is better than printing a number you would trust."
          : "Terraform needs dotted-quad slash length. A missing length, a length above 32, or an octet above 255 all fail at plan time.",
        fix: call.prefix.includes(":")
          ? "Work IPv6 out against the /56 or /64 you were delegated, remembering that AWS gives you a fixed /56."
          : 'Write it as "10.0.0.0/16".',
      });
      continue;
    }

    // Terraform does not require the prefix to be on its own boundary, and a
    // host bit set in the network address is a real and very confusing source
    // of wrong subnets, so it is worth its own finding.
    const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
    if ((base & mask) >>> 0 !== base) {
      add({
        id: "TF_CIDR_HOST_BITS_SET",
        severity: "high",
        lens: "validity",
        title: `${call.prefix} has bits set below its /${prefixLen} boundary`,
        resource: call.raw,
        line: call.line,
        detail: `Everything below the prefix length is ignored, so this behaves as ${intToIpv4(
          (base & mask) >>> 0,
        )}/${prefixLen}. The result is a correct calculation on a network that is not the one written down.`,
        fix: `Write ${intToIpv4((base & mask) >>> 0)}/${prefixLen}.`,
        evidence: buildExcerpt(src, call.line),
      });
    }

    const aligned = (base & mask) >>> 0;

    if (call.fn === "cidrnetmask") {
      rows.push(`${call.raw}  =>  ${intToIpv4(mask)}`);
      continue;
    }

    if (call.fn === "cidrhost") {
      const [hostnum] = call.args;
      if (hostnum === undefined) {
        add({
          id: "TF_CIDR_ARITY",
          severity: "high",
          lens: "validity",
          title: `cidrhost needs two arguments`,
          resource: call.raw,
          line: call.line,
          detail: "cidrhost(prefix, hostnum). With one argument the call does not compile.",
          fix: 'Write cidrhost("10.0.0.0/24", 5).',
        });
        continue;
      }
      const size = prefixLen === 32 ? 1 : 2 ** (32 - prefixLen);
      const index = hostnum < 0 ? size + hostnum : hostnum;
      if (index < 0 || index >= size) {
        add({
          id: "TF_CIDR_HOSTNUM_RANGE",
          severity: "high",
          lens: "validity",
          title: `cidrhost: ${hostnum} is outside /${prefixLen}, which holds ${size} address${
            size === 1 ? "" : "es"
          }`,
          resource: call.raw,
          line: call.line,
          detail:
            "The function errors rather than wrapping. A negative hostnum counts back from the end, which is how people write the broadcast address, and it is still bounded by the same size.",
          fix: `Use a hostnum between ${-size} and ${size - 1}.`,
        });
        continue;
      }
      rows.push(`${call.raw}  =>  ${intToIpv4((aligned + index) >>> 0)}`);
      continue;
    }

    // --- cidrsubnet ---------------------------------------------------------

    const [newbits, netnum] = call.args;
    if (newbits === undefined || netnum === undefined) {
      add({
        id: "TF_CIDR_ARITY",
        severity: "high",
        lens: "validity",
        title: "cidrsubnet needs three arguments",
        resource: call.raw,
        line: call.line,
        detail:
          "cidrsubnet(prefix, newbits, netnum). All three are required, and newbits is the number of bits to ADD rather than the prefix length you want.",
        fix: 'Write cidrsubnet("10.0.0.0/16", 8, 3) for the fourth /24.',
      });
      continue;
    }

    const resultLen = prefixLen + newbits;

    if (resultLen > 32) {
      add({
        id: "TF_CIDR_NEWBITS_RELATIVE",
        severity: "critical",
        lens: "validity",
        title: `newbits is added to /${prefixLen}, and ${prefixLen} + ${newbits} is ${resultLen}`,
        resource: call.raw,
        line: call.line,
        detail:
          "This is the mistake the second argument invites: it is not the prefix length you want, it is how many bits to add to the one you have. Asking for a /24 out of a /16 means newbits 8, not newbits 24.",
        fix: `For a /${Math.min(newbits, 32)} out of /${prefixLen}, write newbits ${
          Math.min(newbits, 32) - prefixLen
        }.`,
        evidence: buildExcerpt(src, call.line),
      });
      continue;
    }

    const count = 2 ** newbits;
    if (netnum >= count || netnum < -count) {
      add({
        id: "TF_CIDR_NETNUM_RANGE",
        severity: "high",
        lens: "validity",
        title: `netnum ${netnum} does not exist: ${newbits} newbits gives ${count} subnet${
          count === 1 ? "" : "s"
        }, numbered 0 to ${count - 1}`,
        resource: call.raw,
        line: call.line,
        detail:
          "Terraform errors at plan time. This shows up when a count or a list of availability zones grows past what the newbits allow, so the configuration worked until somebody added a region.",
        fix: `Either use netnum 0 to ${count - 1}, or raise newbits to ${
          Math.max(1, Math.ceil(Math.log2(Math.abs(netnum) + 1)))
        } for at least ${netnum + 1} subnets.`,
        evidence: buildExcerpt(src, call.line),
      });
      continue;
    }

    const index = netnum < 0 ? count + netnum : netnum;
    const subnet = (aligned + index * 2 ** (32 - resultLen)) >>> 0;
    const cidr = `${intToIpv4(subnet)}/${resultLen}`;
    const size = 2 ** (32 - resultLen);
    rows.push(
      `${call.raw}  =>  ${cidr}   ${size} addresses, usable ${Math.max(0, size - 5)} on AWS`,
    );
    produced.push({ cidr, low: subnet, high: subnet + size - 1, raw: call.raw });

    if (resultLen > 28) {
      add({
        id: "TF_CIDR_TOO_SMALL_FOR_AWS",
        severity: "medium",
        lens: "reliability",
        title: `${cidr} is smaller than the /28 AWS accepts for a subnet`,
        resource: call.raw,
        line: call.line,
        detail:
          "AWS rejects a subnet smaller than /28, and reserves five addresses in every subnet regardless of size, so a /28 gives eleven usable addresses rather than sixteen.",
        fix: `Reduce newbits so the result is /28 or larger, which from /${prefixLen} means newbits ${
          28 - prefixLen
        } or fewer.`,
      });
    }
  }

  // --- overlaps between the calls in this file ------------------------------

  for (let i = 0; i < produced.length; i++) {
    for (let j = i + 1; j < produced.length; j++) {
      const a = produced[i]!;
      const b = produced[j]!;
      if (a.low <= b.high && b.low <= a.high) {
        add({
          id: "TF_CIDR_OVERLAP",
          severity: "high",
          lens: "reliability",
          title: `${a.cidr} and ${b.cidr} overlap`,
          resource: `${a.cidr}, ${b.cidr}`,
          detail:
            "Two subnets covering the same addresses cannot both be created in one VPC. This happens when two cidrsubnet calls use different newbits against the same prefix, because the netnum then means a different sized step in each.",
          fix: "Use the same newbits for every subnet carved out of one prefix, and give each a distinct netnum.",
        });
      }
    }
  }

  const bad = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  return {
    verdict: {
      ok: bad.length === 0,
      title:
        bad.length === 0
          ? `${rows.length} call${rows.length === 1 ? "" : "s"} resolved`
          : `${bad.length} call${bad.length === 1 ? "" : "s"} would fail at plan time`,
      detail:
        "The arithmetic is exact and matches what Terraform computes. Remember that newbits is added to the prefix you gave, not the prefix you want.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Resolved",
    formattedNote:
      "AWS reserves five addresses in every subnet: the network address, the VPC router, DNS, one reserved, and the broadcast address.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. Import block generator
// ---------------------------------------------------------------------------

/**
 * What the import id is for the resource types people actually import. This is
 * the whole value of the tool, because the id is almost never the name and the
 * provider docs put it in a footnote at the bottom of a long page.
 */
const IMPORT_IDS: Record<string, string> = {
  aws_s3_bucket: "the bucket name, with no s3:// and no ARN",
  aws_instance: "the instance id, i-0123456789abcdef0",
  aws_vpc: "the VPC id, vpc-0123456789abcdef0",
  aws_subnet: "the subnet id, subnet-0123456789abcdef0",
  aws_security_group: "the group id, sg-0123456789abcdef0, not the group name",
  aws_iam_role: "the role NAME, not the ARN",
  aws_iam_user: "the user name",
  aws_iam_policy: "the policy ARN, not the name",
  aws_iam_role_policy_attachment: "role-name/policy-arn, joined with a slash",
  aws_sqs_queue: "the queue URL, not the name and not the ARN",
  aws_sns_topic: "the topic ARN",
  aws_dynamodb_table: "the table name",
  aws_lambda_function: "the function name",
  aws_cloudwatch_log_group: "the log group name, including the leading slash",
  aws_ecr_repository: "the repository name",
  aws_ecs_cluster: "the cluster name",
  aws_eks_cluster: "the cluster name",
  aws_db_instance: "the DB identifier, not the endpoint",
  aws_kms_key: "the key id, not the alias and not the ARN",
  aws_route53_zone: "the hosted zone id",
  aws_route53_record: "zoneid_name_type, joined with underscores",
  aws_lb: "the load balancer ARN",
  aws_lb_target_group: "the target group ARN",
  aws_secretsmanager_secret: "the secret ARN or name",
  aws_ssm_parameter: "the parameter name, including the leading slash",
  aws_cloudfront_distribution: "the distribution id",
  aws_acm_certificate: "the certificate ARN",
  aws_key_pair: "the key pair name",
  aws_autoscaling_group: "the group name",
  aws_launch_template: "the template id, not the name",
  google_storage_bucket: "the bucket name",
  google_compute_instance: "project/zone/name",
  azurerm_resource_group: "the full resource id, /subscriptions/.../resourceGroups/name",
  azurerm_storage_account: "the full resource id",
  kubernetes_namespace: "the namespace name",
  helm_release: "namespace/release-name",
};

export const generateImportBlocks = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("convert", "Paste the resource blocks you want import blocks for.");
  }

  const blocks = parseHcl(src);
  const resources: HclBlock[] = [];
  for (const top of blocks) {
    if (top.type === "resource") resources.push(top);
    resources.push(...descendants(top, "resource").filter((r) => r !== top));
  }

  if (resources.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No resource blocks found",
        detail:
          "Import blocks are generated from resource blocks. A data source cannot be imported, and a module block needs the resource addresses inside it.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];
  let expanded = 0;

  for (const r of resources) {
    const type = r.labels[0] ?? "";
    const name = r.labels[1] ?? "";
    const addr = `${type}.${name}`;
    const known = IMPORT_IDS[type];

    const countAttr = attr(r, "count");
    const forEach = attr(r, "for_each");

    if (countAttr !== undefined || forEach !== undefined) {
      expanded++;
      out.push(
        `# ${addr} uses ${countAttr !== undefined ? "count" : "for_each"}: one import block per instance.`,
        `import {`,
        `  to = ${addr}[${forEach !== undefined ? '"KEY"' : "0"}]`,
        `  id = "${known === undefined ? "ID" : "ID"}"`,
        `}`,
        ``,
      );
      add({
        id: "TF_IMPORT_EXPANDED",
        severity: "high",
        lens: "validity",
        title: `${addr} is expanded by ${countAttr !== undefined ? "count" : "for_each"}, so one import block is not enough`,
        resource: addr,
        line: r.line,
        detail:
          "An import block targets one instance. An address with no index refers to a resource that does not exist when the resource is expanded, and the error names the address rather than the missing index.",
        fix:
          forEach !== undefined
            ? `Write one block per key, with to = ${addr}["that-key"].`
            : `Write one block per index, with to = ${addr}[0], [1] and so on.`,
        evidence: buildExcerpt(src, r.line),
      });
      continue;
    }

    out.push(`import {`, `  to = ${addr}`, `  id = "ID"`, `}`, ``);

    if (known === undefined) {
      add({
        id: "TF_IMPORT_ID_UNKNOWN",
        severity: "medium",
        lens: "validity",
        title: `The import id format for ${type} is not something this page knows`,
        resource: addr,
        line: r.line,
        detail:
          "The id is whatever the provider's import documentation says, and it is frequently a composite joined by slashes or colons rather than the name. Nothing in your configuration contains it, because it identifies the object in the account rather than in the code.",
        fix: `Look up the Import section at the bottom of the ${type} provider documentation page.`,
      });
    } else {
      add({
        id: "TF_IMPORT_ID_KNOWN",
        severity: "info",
        lens: "validity",
        title: `${type} imports by ${known}`,
        resource: addr,
        line: r.line,
        detail:
          "The id is the provider's identifier for the object, not the Terraform name. Getting this wrong produces a not-found error against the cloud API rather than a Terraform error.",
        fix: `Replace ID with ${known}.`,
      });
    }
  }

  add({
    id: "TF_IMPORT_WORKFLOW",
    severity: "info",
    lens: "reliability",
    title: "Import blocks need Terraform 1.5 or later, and they are applied rather than run",
    resource: "import",
    detail:
      "Before 1.5 the only option is the terraform import command, which mutates state immediately with no plan to review. Import blocks are the opposite: plan shows what would be imported and nothing changes until apply, which is why they are worth the upgrade.",
    fix:
      "Run terraform plan -generate-config-out=generated.tf to have Terraform write the resource configuration for you, then reconcile it with what you wrote.",
  });

  if (resources.length > 1) {
    add({
      id: "TF_IMPORT_KEEP_OR_REMOVE",
      severity: "low",
      lens: "reliability",
      title: "Import blocks are safe to leave in place after the apply",
      resource: "import",
      detail:
        "A second apply sees the resource already in state and does nothing, so leaving them is harmless and gives the next reader the history. Some teams remove them to keep the configuration about the desired state only. Either is defensible; drifting between the two is what causes confusion.",
      fix: "Pick one convention and write it down next to the blocks.",
    });
  }

  return {
    verdict: {
      ok: expanded === 0,
      title: `${resources.length} resource${resources.length === 1 ? "" : "s"}, ${
        resources.length - expanded
      } straightforward`,
      detail:
        expanded === 0
          ? "Fill in each id from the provider's import documentation. Nothing here can be derived from the configuration."
          : `${expanded} resource${expanded === 1 ? " is" : "s are"} expanded by count or for_each and need one block per instance.`,
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "Import blocks",
    formattedNote:
      "Every id says ID because the value lives in your cloud account, not in your configuration.",
    formattedApply: false,
  };
};
