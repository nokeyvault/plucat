// Four Terraform tools that read a whole file rather than a reference:
//
//   viewLockFile       - .terraform.lock.hcl. The finding that matters is the
//                        absence of `zh:` hashes, because that is what makes an
//                        init fail on a different OS than the one that wrote it.
//   checkVariables     - variables.tf against .tfvars. A required variable with
//                        no value does not error, it PROMPTS, which hangs a
//                        pipeline with no output until the job times out.
//   convertTfvarsToEnv - .tfvars to TF_VAR_ exports. Complex types have to be
//                        JSON, and env vars are the lowest-precedence source,
//                        which is why setting one often appears to do nothing.
//   checkTerraformDeprecations  - syntax that a modern Terraform rejects or warns on.
//
// `hcl.ts` handles blocks. It returns nothing for a file of bare `name = value`
// assignments, which is exactly what .tfvars is, so there is a small top-level
// attribute reader here for that case.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseHcl, attr, str, descendants, type HclBlock } from "./hcl";
import { satisfiesConstraint } from "./terraform-refs";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

/** Names that suggest a credential. Values are never echoed for these. */
const SECRET_NAME =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

// ---------------------------------------------------------------------------
// Top-level attribute reader, for .tfvars
// ---------------------------------------------------------------------------

export interface TopAttr {
  name: string;
  /** Source text of the value, trimmed. */
  raw: string;
  line: number;
  /** "string" | "number" | "bool" | "list" | "object" | "heredoc" | "expression" */
  shape: string;
}

export const readTopLevelAttrs = (src: string): TopAttr[] => {
  const out: TopAttr[] = [];
  const lines = src.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;

    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const name = m[1]!;
    let rest = m[2]!;

    // A heredoc runs to its terminator, which may be indented for <<- forms.
    const here = /^<<-?\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(rest);
    if (here) {
      const term = here[1]!;
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim() !== term) {
        body.push(lines[j]!);
        j++;
      }
      out.push({ name, raw: body.join("\n"), line: i + 1, shape: "heredoc" });
      i = j;
      continue;
    }

    // Otherwise consume lines until the brackets balance.
    const depth = (text: string) => {
      let d = 0;
      let quoted = false;
      for (let k = 0; k < text.length; k++) {
        const ch = text[k]!;
        if (ch === '"' && text[k - 1] !== "\\") quoted = !quoted;
        if (quoted) continue;
        if (ch === "[" || ch === "{" || ch === "(") d++;
        if (ch === "]" || ch === "}" || ch === ")") d--;
      }
      return d;
    };
    let d = depth(rest);
    let j = i;
    while (d > 0 && j + 1 < lines.length) {
      j++;
      rest += `\n${lines[j]}`;
      d += depth(lines[j]!);
    }
    i = j;

    const value = rest.trim().replace(/\s*(#|\/\/).*$/, "").trim();
    const shape = /^".*"$/s.test(value)
      ? "string"
      : /^-?\d+(\.\d+)?$/.test(value)
        ? "number"
        : value === "true" || value === "false"
          ? "bool"
          : value.startsWith("[")
            ? "list"
            : value.startsWith("{")
              ? "object"
              : "expression";
    out.push({ name, raw: value, line: i + 1, shape });
  }

  return out;
};

/**
 * The tfvars assignments only: every top-level attribute that is NOT inside a
 * block body. Without this, pasting a variables.tf reads `type = string` as a
 * variable called `type`, which is both wrong and confusing, because it is the
 * shape of input somebody will paste by mistake on both of these tools.
 */
export const readTfvars = (src: string): TopAttr[] => {
  const spans = parseHcl(src).map((b) => ({
    start: b.line,
    end: b.line + b.raw.split("\n").length - 1,
  }));
  return readTopLevelAttrs(src).filter(
    (a) => !spans.some((s) => a.line >= s.start && a.line <= s.end),
  );
};

// ---------------------------------------------------------------------------
// 1. Lock file viewer
// ---------------------------------------------------------------------------

export const viewLockFile = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("read", "Paste the contents of .terraform.lock.hcl.");
  }

  const blocks = parseHcl(src);
  const providers = blocks.filter((b) => b.type === "provider");

  if (providers.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No provider blocks found",
        detail:
          "A lock file is a list of provider blocks. If you pasted a terraform block with required_providers, that is the constraint side rather than the lock side.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  for (const p of providers) {
    const source = p.labels[0] ?? "(unnamed)";
    const short = source.split("/").slice(-2).join("/");
    const version = str(p, "version");
    const constraints = str(p, "constraints");

    // hashes is a list of strings; read them out of the raw text so a trailing
    // comma or an odd layout cannot lose one.
    const hashesAttr = attr(p, "hashes");
    const hashes = [...(hashesAttr?.raw ?? "").matchAll(/"([a-z0-9]+):([^"]*)"/g)].map(
      (m) => ({ scheme: m[1]!, value: m[2]! }),
    );
    const zh = hashes.filter((h) => h.scheme === "zh").length;
    const h1 = hashes.filter((h) => h.scheme === "h1").length;

    rows.push(
      `${short.padEnd(28)} ${(version ?? "?").padEnd(10)} ${(constraints ?? "(none)").padEnd(16)} ${zh} zh, ${h1} h1`,
    );

    if (version === undefined) {
      add({
        id: "TF_LOCK_NO_VERSION",
        severity: "critical",
        lens: "validity",
        title: `${short} has no version`,
        resource: short,
        line: p.line,
        detail:
          "Every provider block in a lock file records the exact selected version. A block without one has been hand-edited or badly merged, and Terraform will reject the file.",
        fix: "Delete .terraform.lock.hcl and run terraform init to regenerate it, rather than repairing it by hand.",
        evidence: buildExcerpt(src, p.line),
      });
      continue;
    }

    if (hashes.length === 0) {
      add({
        id: "TF_LOCK_NO_HASHES",
        severity: "high",
        lens: "security",
        title: `${short} is locked to ${version} with no checksums`,
        resource: short,
        line: p.line,
        detail:
          "The version is pinned and nothing verifies the bytes. A compromised or corrupted download of that same version number is accepted silently, which is the thing the lock file exists to prevent.",
        fix: `Run terraform providers lock to fill the hashes in, or delete the entry and re-init.`,
        evidence: buildExcerpt(src, p.line),
      });
    } else if (zh === 0) {
      add({
        id: "TF_LOCK_NO_ZH",
        severity: "high",
        lens: "reliability",
        title: `${short} has only locally computed hashes, so it is tied to one platform`,
        resource: short,
        line: p.line,
        detail:
          "An h1 hash is computed from the extracted package on the machine that ran init, so it exists only for the platforms that machine downloaded. A zh hash comes from the registry's signed checksum list and covers every platform. With no zh hashes, an init on a different OS or architecture fails with a checksum mismatch, which reads like tampering rather than a missing entry.",
        fix:
          "Run terraform providers lock -platform=linux_amd64 -platform=darwin_arm64 -platform=windows_amd64, adding whatever your CI and your laptops actually use, then commit the result.",
      });
    } else if (h1 === 0) {
      add({
        id: "TF_LOCK_NO_H1",
        severity: "low",
        lens: "reliability",
        title: `${short} has registry hashes but none computed locally`,
        resource: short,
        line: p.line,
        detail:
          "This is what a lock file written by terraform providers lock looks like before anyone has installed the provider. It is complete and portable. Terraform adds an h1 entry the first time it extracts the package on a machine.",
        fix: "Nothing to change.",
      });
    }

    if (constraints === undefined) {
      add({
        id: "TF_LOCK_NO_CONSTRAINTS",
        severity: "medium",
        lens: "reliability",
        title: `${short} is locked but not declared in required_providers`,
        resource: short,
        line: p.line,
        detail:
          "A lock entry with no constraints line means Terraform inferred the provider from resource names rather than being told about it. It works, and it means nothing in the configuration states which versions are acceptable, so the next init can select any of them.",
        fix: `Add ${short.split("/")[1] ?? short} to required_providers with a source and a version constraint.`,
      });
    } else {
      const holds = satisfiesConstraint(version, constraints);
      if (holds === false) {
        add({
          id: "TF_LOCK_OUTSIDE_CONSTRAINT",
          severity: "high",
          lens: "validity",
          title: `${short} is locked to ${version}, which its own constraint "${constraints}" excludes`,
          resource: short,
          line: p.line,
          detail:
            "The constraint in the configuration was tightened or changed without re-running init, so the lock and the configuration disagree. Terraform refuses to plan until they are reconciled.",
          fix: "Run terraform init -upgrade to select a version inside the new constraint and rewrite the lock entry.",
          evidence: buildExcerpt(src, p.line),
        });
      }
    }

    if (!source.startsWith("registry.terraform.io/")) {
      add({
        id: "TF_LOCK_NON_DEFAULT_REGISTRY",
        severity: "info",
        lens: "security",
        title: `${short} comes from ${source.split("/")[0]}, not the public registry`,
        resource: source,
        line: p.line,
        detail:
          "A mirror or a private registry is a normal setup. It is worth knowing about because whoever controls that host controls what this configuration installs, and because a machine without access to it cannot init at all.",
        fix: "Nothing to change if that host is intended.",
      });
    }
  }

  add({
    id: "TF_LOCK_COMMIT_IT",
    severity: "info",
    lens: "reliability",
    title: "This file belongs in version control",
    resource: ".terraform.lock.hcl",
    detail:
      "It is the only record of which provider versions were actually used, and the only thing that stops two people getting different providers from the same configuration. Gitignoring it is the single commonest Terraform repository mistake, usually because .terraform/ is correctly ignored and the pattern catches this too.",
    fix:
      "Commit it, and check that .gitignore has .terraform/ with a trailing slash rather than .terraform*, which would swallow this file.",
  });

  const bad = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  return {
    verdict: {
      ok: bad.length === 0,
      title: `${providers.length} provider${providers.length === 1 ? "" : "s"} locked`,
      detail:
        bad.length === 0
          ? "Every entry has a version and portable checksums."
          : `${bad.length} entr${bad.length === 1 ? "y" : "ies"} would fail or would fail on another platform.`,
    },
    findings,
    formatted: `provider                     version    constraint       hashes\n${rows.join("\n")}`,
    formattedLabel: "Locked providers",
    formattedNote:
      "zh hashes come from the registry and cover every platform. h1 hashes are computed locally and cover only the platforms installed here.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. variables.tf against .tfvars
// ---------------------------------------------------------------------------

const declaredType = (v: HclBlock): string | undefined => {
  const a = attr(v, "type");
  if (a === undefined) return undefined;
  // `type = string` is an expression, not a string literal, so read the raw.
  return a.raw.trim();
};

/** Does a tfvars value plausibly match a declared type? Conservative. */
const shapeFitsType = (shape: string, type: string): boolean | undefined => {
  // Anything not matched below falls through to `undefined`, which means "no
  // opinion" rather than "fits". That covers `any`, `optional(...)` and every
  // nested object type, and it is why there is no early return for them: a
  // guard that only repeats the fallback is dead code, and dead code here would
  // hide a type this function silently stops checking.
  const t = type.replace(/\s/g, "");
  if (t === "string") return shape === "string" || shape === "heredoc";
  if (t === "number") return shape === "number";
  if (t === "bool") return shape === "bool";
  if (t.startsWith("list(") || t.startsWith("set(") || t === "list" || t === "set") {
    return shape === "list";
  }
  if (t.startsWith("map(") || t.startsWith("object(") || t === "map") {
    return shape === "object";
  }
  return undefined;
};

export const checkVariables = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "check",
      "Paste your variables.tf and your .tfvars together, one after the other.",
    );
  }

  const blocks = parseHcl(src);
  const declared: HclBlock[] = [];
  for (const top of blocks) {
    if (top.type === "variable") declared.push(top);
    declared.push(...descendants(top, "variable").filter((v) => v !== top));
  }

  // Only the assignments outside any block are tfvars entries.
  const assigned = readTfvars(src);

  if (declared.length === 0 && assigned.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No variables and no assignments found",
        detail:
          "This tool compares variable blocks against tfvars assignments. Paste both halves so it has something to compare.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const byName = new Map(assigned.map((a) => [a.name, a]));
  const rows: string[] = [];

  for (const v of declared) {
    const name = v.labels[0] ?? "(unnamed)";
    const type = declaredType(v);
    const hasDefault = attr(v, "default") !== undefined;
    const sensitive = attr(v, "sensitive")?.raw.trim() === "true";
    const given = byName.get(name);

    rows.push(
      `${name.padEnd(26)} ${(type ?? "any").padEnd(18)} ${
        given !== undefined ? "set in tfvars" : hasDefault ? "default" : "MISSING"
      }${sensitive ? "  (sensitive)" : ""}`,
    );

    if (given === undefined && !hasDefault) {
      add({
        id: "TF_VAR_REQUIRED_MISSING",
        severity: "critical",
        lens: "reliability",
        title: `${name} has no default and no value, so Terraform will prompt for it`,
        resource: `var.${name}`,
        line: v.line,
        detail:
          "This is not an error. Terraform asks for the value on stdin, so an interactive run works and a pipeline hangs producing no output until the job times out. The log shows the prompt text and nothing after it.",
        fix: `Set ${name} in a tfvars file, pass -var, export TF_VAR_${name}, or give the variable a default. In CI, add -input=false so a missing value fails immediately instead of waiting.`,
        evidence: buildExcerpt(src, v.line),
      });
    }

    if (type === undefined) {
      add({
        id: "TF_VAR_NO_TYPE",
        severity: "medium",
        lens: "reliability",
        title: `${name} has no type, so it accepts anything`,
        resource: `var.${name}`,
        line: v.line,
        detail:
          "Without a type the variable defaults to any, and a wrong value is not caught where it is set. It surfaces wherever the value is finally used, often several modules deep, as an error about a type nobody wrote down.",
        fix: `Add a type, e.g. type = string.`,
      });
    }

    if (attr(v, "description") === undefined) {
      add({
        id: "TF_VAR_NO_DESCRIPTION",
        severity: "low",
        lens: "reliability",
        title: `${name} has no description`,
        resource: `var.${name}`,
        line: v.line,
        detail:
          "The description is what terraform-docs publishes and what the interactive prompt shows when the value is missing, so it is the text somebody reads at the worst possible moment.",
        fix: "Add a one-line description saying what the value is for and what shape it takes.",
      });
    }

    if (sensitive && given !== undefined) {
      add({
        id: "TF_VAR_SENSITIVE_IN_TFVARS",
        severity: "high",
        lens: "security",
        title: `${name} is marked sensitive and has a literal value here`,
        resource: `var.${name}`,
        line: given.line,
        detail:
          "sensitive only stops Terraform printing the value. It does nothing about the file it is written in, and tfvars files are committed more often than not. The value also lands in state in plaintext regardless.",
        fix: `Move it to a secret store and read it with a data source, or pass it as TF_VAR_${name} from your CI secret mechanism. Check whether this file is in .gitignore.`,
      });
    }

    if (given !== undefined && type !== undefined) {
      const fits = shapeFitsType(given.shape, type);
      if (fits === false) {
        add({
          id: "TF_VAR_TYPE_MISMATCH",
          severity: "high",
          lens: "validity",
          title: `${name} is declared ${type} and given a ${given.shape}`,
          resource: `var.${name}`,
          line: given.line,
          detail:
            "Terraform converts what it can, so a number given as a string is fine and a list given as a string is not. The error names the variable and the expected type, and it appears at plan time rather than where the value is used.",
          fix:
            given.shape === "string" && type.replace(/\s/g, "").startsWith("list")
              ? `Write ${name} = ["value"] rather than a single string.`
              : `Change the value to match ${type}, or widen the type.`,
          evidence: buildExcerpt(src, given.line),
        });
      }
    }
  }

  const names = new Set(declared.map((v) => v.labels[0] ?? ""));
  for (const a of assigned) {
    if (names.has(a.name)) continue;
    // Find the closest declared name, since this is nearly always a typo.
    const near = [...names].find(
      (n) =>
        n.length > 3 &&
        (n.replace(/_/g, "") === a.name.replace(/_/g, "") ||
          n.startsWith(a.name.slice(0, Math.max(4, a.name.length - 2)))),
    );
    add({
      id: "TF_VAR_UNDECLARED",
      severity: "high",
      lens: "reliability",
      title: `${a.name} is set here and declared nowhere`,
      resource: a.name,
      line: a.line,
      detail:
        "Terraform reports this as a warning, not an error, so the run succeeds. The value is discarded and whatever the intended variable was keeps its default, which means a typo in a tfvars key silently applies the wrong configuration.",
      fix:
        near !== undefined
          ? `Did you mean ${near}? Otherwise remove the line.`
          : `Declare a variable "${a.name}" block, or remove the line.`,
      evidence: buildExcerpt(src, a.line),
    });
  }

  const missing = findings.filter((f) => f.id === "TF_VAR_REQUIRED_MISSING").length;
  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title:
        missing > 0
          ? `${missing} required variable${missing === 1 ? "" : "s"} with no value`
          : `${declared.length} variable${declared.length === 1 ? "" : "s"}, ${assigned.length} assignment${assigned.length === 1 ? "" : "s"}`,
      detail:
        missing > 0
          ? "A missing required variable prompts rather than failing, so this is the shape of a pipeline that hangs."
          : "Every declared variable has a value or a default, and every assignment matches a declaration.",
    },
    findings,
    formatted:
      declared.length === 0
        ? undefined
        : `variable                   type               source\n${rows.join("\n")}`,
    formattedLabel: "Variables",
    formattedNote: "MISSING means Terraform will prompt for it on stdin.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. .tfvars to TF_VAR_ environment variables
// ---------------------------------------------------------------------------

export const convertTfvarsToEnv = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("convert", 'Paste a .tfvars file, e.g. region = "eu-west-1".');
  }

  const attrs = readTfvars(src);
  if (attrs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No assignments found",
        detail:
          "A .tfvars file is a list of name = value lines. If you pasted variable blocks instead, those are declarations rather than values.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];

  /** HCL object and list syntax to JSON, well enough for tfvars literals. */
  const toJsonish = (raw: string): string =>
    raw
      // `key = value` inside an object becomes `"key": value`.
      .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_-]*)\s*=/g, '$1"$2":')
      .replace(/,(\s*[}\]])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();

  let complex = 0;
  for (const a of attrs) {
    const secret = SECRET_NAME.test(a.name);

    if (a.shape === "expression") {
      add({
        id: "TF_ENV_EXPRESSION",
        severity: "high",
        lens: "validity",
        title: `${a.name} is an expression, which a tfvars file cannot contain`,
        resource: a.name,
        line: a.line,
        detail:
          "A tfvars file holds literal values only. There are no variables, no locals and no functions available while it is read, so a reference here is a parse error rather than something to convert.",
        fix: "Replace it with the literal value, or move the logic into a local in the configuration.",
      });
      continue;
    }

    if (a.shape === "list" || a.shape === "object") {
      complex++;
      const json = toJsonish(a.raw);
      out.push(`export TF_VAR_${a.name}='${json}'`);
      continue;
    }

    if (secret) {
      out.push(`export TF_VAR_${a.name}='<value withheld, set it yourself>'`);
      add({
        id: "TF_ENV_SECRET",
        severity: "high",
        lens: "security",
        title: `${a.name} looks like a credential, so it is not written out here`,
        resource: a.name,
        line: a.line,
        detail:
          "An exported environment variable is visible to every process the shell starts and is written to shell history when typed. It is also readable from /proc on Linux for the lifetime of the process.",
        fix: `Read it from your secret store at the point of use, e.g. export TF_VAR_${a.name}="$(your-secret-tool get ${a.name})", so the value never appears in a file or in history.`,
      });
      continue;
    }

    const value =
      a.shape === "string"
        ? a.raw.slice(1, -1)
        : a.shape === "heredoc"
          ? a.raw
          : a.raw;
    out.push(
      a.shape === "heredoc"
        ? `export TF_VAR_${a.name}=$'${value.replace(/\n/g, "\\n").replace(/'/g, "\\'")}'`
        : `export TF_VAR_${a.name}='${value.replace(/'/g, `'\\''`)}'`,
    );
  }

  if (complex > 0) {
    add({
      id: "TF_ENV_COMPLEX_JSON",
      severity: "medium",
      lens: "validity",
      title: `${complex} value${complex === 1 ? " is" : "s are"} a list or an object, so the environment variable must hold JSON`,
      resource: "TF_VAR_",
      detail:
        "Terraform parses an environment variable's contents as an HCL expression only for primitives. A list or a map has to be valid JSON, so the HCL form with = between keys does not work and the error is a type mismatch rather than a syntax complaint.",
      fix: 'Use JSON: TF_VAR_tags=\'{"env":"prod"}\' and TF_VAR_zones=\'["a","b"]\'. The conversion above has already done this, so check the quoting rather than the shape.',
    });
  }

  add({
    id: "TF_ENV_PRECEDENCE",
    severity: "info",
    lens: "reliability",
    title: "TF_VAR_ is the lowest-precedence source, below every tfvars file",
    resource: "TF_VAR_",
    detail:
      "The order is environment variables, then terraform.tfvars, then terraform.tfvars.json, then any *.auto.tfvars in alphabetical order, then -var-file and -var on the command line, with later winning. So exporting TF_VAR_region while terraform.tfvars also sets region does nothing at all, and looks like the export was ignored.",
    fix:
      "If the export appears to have no effect, check for a terraform.tfvars or an *.auto.tfvars in the working directory that sets the same name.",
  });

  add({
    id: "TF_ENV_NAME_EXACT",
    severity: "info",
    lens: "validity",
    title: "The name after TF_VAR_ must match the variable exactly, including case",
    resource: "TF_VAR_",
    detail:
      "TF_VAR_REGION does not set var.region. This bites most often on Windows, where the shell treats environment variable names as case-insensitive but Terraform does not, so the same script behaves differently there.",
    fix: "Keep the suffix character for character identical to the variable name.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high"),
      title: `${out.length} of ${attrs.length} value${attrs.length === 1 ? "" : "s"} converted`,
      detail:
        "Paste these into your shell, or into the environment section of your pipeline. Nothing here is uploaded anywhere.",
    },
    findings,
    formatted: out.join("\n"),
    formattedLabel: "Exports",
    formattedNote:
      "Single quotes stop the shell touching the value. Anything that looked like a credential is left for you to fill in.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. Deprecated syntax checker
// ---------------------------------------------------------------------------

interface Rule {
  id: string;
  severity: Finding["severity"];
  test: RegExp;
  title: string;
  detail: string;
  fix: string;
}

const RULES: Rule[] = [
  {
    id: "TF_DEP_INTERPOLATION_ONLY",
    severity: "medium",
    // A whole string that is nothing but one interpolation.
    test: /=\s*"\$\{[^"}]*\}"\s*(?:$|[,\n#])/m,
    title: "A value wrapped in quotes and ${ } when the expression alone would do",
    detail:
      "Since 0.12 an expression can be written bare. The quoted form still works, and it converts the result to a string, so a number or a list silently becomes text and a type error appears somewhere else.",
    fix: "Drop the quotes and the ${ }: write region = var.region rather than region = \"${var.region}\".",
  },
  {
    id: "TF_DEP_QUOTED_TYPE",
    severity: "high",
    test: /\btype\s*=\s*"(string|number|bool|list|map|any)"/,
    title: "A quoted primitive type name",
    detail:
      "0.11 wrote type = \"string\". From 0.12 the type is a keyword rather than a string, and the quoted form has been an error for several major versions. It survives in old modules that nobody has had to touch.",
    fix: "Remove the quotes: type = string. For a collection, say what it holds: type = list(string).",
  },
  {
    id: "TF_DEP_LIST_MAP_FUNCTION",
    severity: "high",
    test: /=\s*(list|map)\s*\(/,
    title: "The list() or map() function",
    detail:
      "Both were removed in 0.12. They are still in a lot of copied snippets, and the error names an unknown function, which sends people looking for a provider that supplies it.",
    fix: 'Use the literal syntax: ["a", "b"] instead of list("a", "b"), and { a = "b" } instead of map("a", "b").',
  },
  {
    id: "TF_DEP_LOOKUP_TWO_ARG",
    severity: "low",
    test: /\blookup\s*\(\s*[^,()]+,\s*[^,()]+\)/,
    title: "lookup() with two arguments",
    detail:
      "The two-argument form is deprecated. It errors when the key is absent, where the intent is nearly always a fallback, so it turns a missing key into a failed plan rather than a default.",
    fix: 'Pass a default as the third argument, or use map["key"] when the key must exist.',
  },
  {
    id: "TF_DEP_PROVIDER_VERSION",
    severity: "medium",
    test: /provider\s+"[^"]+"\s*\{[^}]*\bversion\s*=/s,
    title: "version inside a provider block",
    detail:
      "Deprecated since 0.13. It still works and it is ignored when the same provider appears in required_providers, so two places can disagree and the one you are reading is not necessarily the one in force.",
    fix: "Move the constraint to required_providers inside the terraform block, alongside the source.",
  },
  {
    id: "TF_DEP_TEMPLATE_FILE",
    severity: "high",
    test: /data\s+"template_file"/,
    title: "The template_file data source",
    detail:
      "The template provider is deprecated and has no darwin_arm64 build, so a configuration using it cannot init on an Apple Silicon machine at all. That is usually how a team discovers it.",
    fix: "Use the built-in templatefile(path, vars) function, which needs no provider.",
  },
  {
    id: "TF_DEP_NULL_RESOURCE",
    severity: "low",
    test: /resource\s+"null_resource"/,
    title: "null_resource",
    detail:
      "Superseded by terraform_data in 1.4, which is built into Terraform and needs no provider. null_resource still works, and it is one more provider to download and lock for no benefit.",
    fix: "Replace with resource \"terraform_data\", moving triggers to its input argument.",
  },
  {
    id: "TF_DEP_TERRAFORM_ENV",
    severity: "high",
    test: /\bterraform\.env\b/,
    title: "terraform.env",
    detail:
      "Renamed to terraform.workspace in 0.10 and removed since. The error is about an unsupported attribute of terraform, which does not point at the rename.",
    fix: "Use terraform.workspace.",
  },
  {
    id: "TF_DEP_HAS_DYNAMIC_ATTR",
    severity: "medium",
    test: /^\s*"[A-Za-z_][A-Za-z0-9_]*"\s*=/m,
    title: "A quoted attribute name",
    detail:
      "0.11 allowed quoted keys on the left of an assignment. From 0.12 an argument name is an identifier, and the quoted form is a warning that has been promised removal for several releases.",
    fix: "Remove the quotes from the argument name. Keys inside a map literal are a different case and may stay quoted.",
  },
];

export const checkTerraformDeprecations = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("check", "Paste Terraform configuration.");
  }

  const findings: Finding[] = [];
  const lines = src.split("\n");

  for (const rule of RULES) {
    // Match per line where the rule is line-scoped, and against the whole file
    // where it spans a block, so a line number can still be attributed.
    const spanning = rule.test.flags.includes("s");
    if (spanning) {
      if (!rule.test.test(src)) continue;
      const hint = lines.findIndex((l) => /^\s*provider\s+"/.test(l));
      findings.push({
        id: rule.id,
        severity: rule.severity,
        lens: "validity",
        title: rule.title,
        resource: "configuration",
        line: hint >= 0 ? hint + 1 : undefined,
        detail: rule.detail,
        fix: rule.fix,
        evidence: hint >= 0 ? buildExcerpt(src, hint + 1) : undefined,
      });
      continue;
    }

    const perLine = new RegExp(rule.test.source, rule.test.flags.replace("m", ""));
    let hits = 0;
    for (const [i, text] of lines.entries()) {
      if (!perLine.test(text)) continue;
      hits++;
      if (hits > 3) continue; // Three examples is enough to make the point.
      findings.push({
        id: rule.id,
        severity: rule.severity,
        lens: "validity",
        title: rule.title,
        resource: text.trim().slice(0, 60),
        line: i + 1,
        detail: rule.detail,
        fix: rule.fix,
        evidence: buildExcerpt(src, i + 1),
      });
    }
    if (hits > 3) {
      findings.push({
        id: `${rule.id}_MORE`,
        severity: "info",
        lens: "validity",
        title: `${hits - 3} more occurrence${hits - 3 === 1 ? "" : "s"} of the same thing`,
        resource: rule.title,
        detail:
          "Only the first three are listed individually, because the fix is the same everywhere and a wall of identical findings hides the rest of the output.",
        fix: rule.fix,
      });
    }
  }

  const blocking = findings.filter((f) => f.severity === "high");
  return {
    verdict: {
      ok: findings.length === 0,
      title:
        findings.length === 0
          ? "No deprecated syntax found"
          : `${findings.length} thing${findings.length === 1 ? "" : "s"} to modernise, ${blocking.length} that a current Terraform rejects`,
      detail:
        findings.length === 0
          ? "Nothing here matches the syntax that changed in 0.12, 0.13 or since. This checks syntax rather than provider arguments, which deprecate on their own schedule."
          : "The high severity items fail on a current Terraform. The rest still work and will not forever.",
    },
    findings,
  };
};
