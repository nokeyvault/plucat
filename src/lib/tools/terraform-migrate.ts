// Two migration tools.
//
//   checkOpenTofuMigration - what actually has to change to move to OpenTofu.
//                            The load-bearing fact: the fork happened at
//                            Terraform 1.5.x, so state written by 1.6 or later
//                            is the thing that may not come back, and the
//                            version numbers of the two projects overlap while
//                            meaning different feature sets.
//   convertTfvarsToJson    - .tfvars to .tfvars.json. Comments are lost, which
//                            matters because a tfvars comment is usually the
//                            only note about why a value is what it is, and the
//                            JSON form is loaded AFTER the HCL form, so leaving
//                            both in place silently changes which one wins.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseHcl, attr, child, children, descendants } from "./hcl";
import { readTfvars } from "./terraform-files";
import { satisfiesConstraint } from "./terraform-refs";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const SECRET_NAME =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

// ---------------------------------------------------------------------------
// 1. OpenTofu migration checker
// ---------------------------------------------------------------------------

/** Things only OpenTofu has, so using them is a one-way door. */
const TOFU_ONLY: { pattern: RegExp; what: string; note: string }[] = [
  {
    pattern: /^\s*encryption\s*\{/m,
    what: "the encryption block",
    note: "State and plan encryption is an OpenTofu feature with no Terraform equivalent, so a configuration using it cannot go back.",
  },
  {
    pattern: /provider\s+"[^"]+"\s*\{[^}]*\bfor_each\s*=/s,
    what: "for_each on a provider block",
    note: "OpenTofu can generate provider configurations dynamically. Terraform cannot, and the workaround there is a written-out alias per region.",
  },
  {
    pattern: /^\s*(?:removed)\s*\{[^}]*\blifecycle\s*\{/ms,
    what: "a removed block with lifecycle",
    note: "Both projects have removed blocks, and the details of what may go inside them have diverged.",
  },
];

export const checkOpenTofuMigration = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "check",
      "Paste your terraform block, and any provider or backend configuration alongside it.",
    );
  }

  const blocks = parseHcl(src);
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  let requiredVersion: string | undefined;
  let hasCloud = false;
  let backendType: string | undefined;
  const explicitHosts: string[] = [];

  for (const top of blocks) {
    const tfBlocks = top.type === "terraform" ? [top] : descendants(top, "terraform");
    for (const tf of tfBlocks) {
      const rv = attr(tf, "required_version");
      if (rv !== undefined && typeof rv.value === "string") requiredVersion = rv.value;
      if (child(tf, "cloud") !== undefined) hasCloud = true;
      const be = child(tf, "backend");
      if (be !== undefined) backendType = be.labels[0];
      for (const rp of children(tf, "required_providers")) {
        for (const a of Object.values(rp.attrs)) {
          for (const m of a.raw.matchAll(/"((?:[\w.-]+\/){2}[\w-]+)"/g)) {
            explicitHosts.push(m[1]!);
          }
        }
      }
    }
  }

  if (blocks.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No blocks found",
        detail:
          "Paste at least the terraform block. Most of what has to change for OpenTofu is in there.",
      },
      findings: [],
    };
  }

  // --- the version fact that decides whether this is reversible ------------

  if (requiredVersion !== undefined) {
    const allowsPost15 = satisfiesConstraint("1.6.0", requiredVersion) === true;
    add({
      id: allowsPost15 ? "TOFU_STATE_MAY_NOT_RETURN" : "TOFU_STATE_COMPATIBLE",
      severity: allowsPost15 ? "high" : "info",
      lens: "reliability",
      title: allowsPost15
        ? `required_version "${requiredVersion}" allows Terraform 1.6 and later, so the state may not come back`
        : `required_version "${requiredVersion}" keeps you at the fork point, so state moves both ways`,
      resource: "required_version",
      detail: allowsPost15
        ? "OpenTofu forked from Terraform 1.5.x. State written by Terraform 1.6 or later can use format details OpenTofu does not know, and once OpenTofu has written the state, Terraform may refuse it in turn. The migration itself usually works; the return journey is the part with no guarantee."
        : "State at the 1.5 format is understood by both projects, so this is the version to be on while you decide. Applying with either one keeps the option open.",
      fix: allowsPost15
        ? "Take a copy of state before the first tofu apply: terraform state pull > before-tofu.tfstate. That file is the only route back."
        : "Nothing to change. Take a state copy before the first apply anyway.",
    });

    add({
      id: "TOFU_VERSION_NUMBERS_OVERLAP",
      severity: "medium",
      lens: "validity",
      title: "The two projects use overlapping version numbers for different feature sets",
      resource: "required_version",
      detail:
        "OpenTofu 1.6, 1.7 and 1.8 are not Terraform 1.6, 1.7 and 1.8. A constraint like >= 1.6.0 is satisfied by both, and each has features the other does not, so the constraint no longer tells a reader which tool the configuration needs or what it may use.",
      fix:
        "Say which tool the repository targets in its README and enforce it in CI, because required_version cannot express it.",
    });
  } else {
    add({
      id: "TOFU_NO_REQUIRED_VERSION",
      severity: "medium",
      lens: "reliability",
      title: "No required_version, so nothing records which tool or version this needs",
      resource: "required_version",
      detail:
        "Whatever binary is on the path runs. During a migration that is worse than usual, because the two tools write state that the other may not accept, and the difference between them is invisible at the command line.",
      fix: "Add a required_version, and pin the binary in CI as well.",
    });
  }

  // --- the lock file and the registry host ---------------------------------

  add({
    id: "TOFU_LOCK_FILE_REGENERATE",
    severity: "high",
    lens: "reliability",
    title: ".terraform.lock.hcl records the registry host, so it has to be regenerated",
    resource: ".terraform.lock.hcl",
    detail:
      "Every entry is keyed by a full address such as registry.terraform.io/hashicorp/aws. OpenTofu resolves unqualified providers against registry.opentofu.org instead, so the existing entries do not match what it wants to install and init rewrites the file.",
    fix:
      "Delete .terraform.lock.hcl, run tofu init, and commit the result. Then run tofu providers lock with a -platform flag for every platform you use, because a fresh init only records the one it ran on.",
  });

  if (explicitHosts.length > 0) {
    const terraformHosted = explicitHosts.filter((h) => h.startsWith("registry.terraform.io/"));
    if (terraformHosted.length > 0) {
      add({
        id: "TOFU_EXPLICIT_TERRAFORM_REGISTRY",
        severity: "medium",
        lens: "reliability",
        title: `${terraformHosted.length} provider source${
          terraformHosted.length === 1 ? "" : "s"
        } name registry.terraform.io explicitly`,
        resource: terraformHosted.join(", "),
        detail:
          "OpenTofu honours an explicit host, so these keep working and keep pulling from HashiCorp's registry. That is either exactly what you want, or it quietly means the migration did not move your provider supply chain at all.",
        fix:
          "Decide deliberately. Drop the host prefix to use the OpenTofu registry, or keep it and write down why.",
      });
    }
  }

  // --- the one thing that does not port ------------------------------------

  if (hasCloud) {
    add({
      id: "TOFU_CLOUD_BLOCK",
      severity: "critical",
      lens: "validity",
      title: "A cloud block targets HCP Terraform, which is the part that does not come across",
      resource: "cloud",
      detail:
        "The cloud block is the HCP Terraform integration: state, runs and policy all live there. OpenTofu can talk to a TFE-compatible endpoint, and HCP's own newer features are not that. This is usually the decision the whole migration turns on, not a detail to fix afterwards.",
      fix:
        "Work out where state and runs will live before anything else. Moving to an S3 or GCS backend is a separate migration with its own state move, and it is worth doing first.",
    });
  }

  if (backendType !== undefined) {
    add({
      id: "TOFU_BACKEND_PORTS",
      severity: "info",
      lens: "validity",
      title: `backend "${backendType}" works unchanged`,
      resource: `backend ${backendType}`,
      detail:
        "The standard backends are the same in both projects, with the same arguments, so the block itself needs no edit. The state inside it is the thing to be careful with, per the version finding above.",
      fix: "Nothing to change in the block.",
    });
  }

  // --- OpenTofu-only features ---------------------------------------------

  for (const f of TOFU_ONLY) {
    if (!f.pattern.test(src)) continue;
    add({
      id: "TOFU_ONE_WAY_FEATURE",
      severity: "medium",
      lens: "reliability",
      title: `${f.what} is OpenTofu-only, so using it closes the door back`,
      resource: f.what,
      detail: f.note,
      fix:
        "Fine if the decision is made. Worth keeping out of the configuration while the migration is still a trial.",
    });
  }

  // --- the mechanical bits ------------------------------------------------

  add({
    id: "TOFU_CLI_RENAMES",
    severity: "info",
    lens: "validity",
    title: "The binary and two config files are renamed, and the environment variables are not",
    resource: "tofu",
    detail:
      "The command is tofu. .terraformrc becomes .tofurc and terraform.d becomes tofu.d, though OpenTofu still reads the old names as a fallback. TF_VAR_, TF_LOG and the other TF_ environment variables are unchanged, which is why a half-migrated pipeline can look like it is working.",
    fix:
      "Search the pipeline for the terraform command rather than for the word terraform, and check any wrapper script, pre-commit hook or Makefile target that invokes it.",
  });

  add({
    id: "TOFU_LICENCE_CONTEXT",
    severity: "info",
    lens: "reliability",
    title: "Terraform 1.6 onwards is BUSL, and OpenTofu is MPL 2.0",
    resource: "licence",
    detail:
      "This is the reason the fork exists. For most people running Terraform on their own infrastructure the BUSL terms are not a problem; for anyone building a product that competes with HashiCorp's, they are. Which one applies to you is a question for whoever owns that decision, not a technical one.",
    fix: "Nothing to check here. It belongs in the decision record rather than in the configuration.",
  });

  const blocking = findings.filter((f) => f.severity === "critical");
  return {
    verdict: {
      ok: blocking.length === 0,
      title: blocking.length > 0
        ? "One thing here has to be decided before anything else"
        : `${findings.length} thing${findings.length === 1 ? "" : "s"} to work through`,
      detail:
        "The configuration itself rarely needs editing. The lock file, the state and where runs happen are what the migration actually consists of.",
    },
    findings,
  };
};

// ---------------------------------------------------------------------------
// 2. .tfvars to .tfvars.json
// ---------------------------------------------------------------------------

/**
 * A small parser for HCL literal values: strings, numbers, booleans, null,
 * lists and objects. Deliberately NOT an expression parser: anything it does not
 * recognise is refused rather than guessed at, because a tfvars file that holds
 * an expression is already invalid and converting it would hide that.
 */
const parseLiteral = (
  text: string,
): { value: unknown; rest: string } | undefined => {
  const s = text.replace(/^[\s,]+/, "");

  if (s.startsWith('"')) {
    let out = "";
    let i = 1;
    while (i < s.length) {
      const ch = s[i]!;
      if (ch === "\\") {
        const next = s[i + 1];
        out +=
          next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next ?? "";
        i += 2;
        continue;
      }
      if (ch === '"') return { value: out, rest: s.slice(i + 1) };
      out += ch;
      i++;
    }
    return undefined; // Unterminated.
  }

  if (s.startsWith("[")) {
    const items: unknown[] = [];
    let rest = s.slice(1).replace(/^[\s,]+/, "");
    while (!rest.startsWith("]")) {
      if (rest === "") return undefined;
      const item = parseLiteral(rest);
      if (item === undefined) return undefined;
      items.push(item.value);
      rest = item.rest.replace(/^[\s,]+/, "");
    }
    return { value: items, rest: rest.slice(1) };
  }

  if (s.startsWith("{")) {
    const obj: Record<string, unknown> = {};
    let rest = s.slice(1).replace(/^[\s,]+/, "");
    while (!rest.startsWith("}")) {
      if (rest === "") return undefined;
      const key = /^(?:"([^"]*)"|([A-Za-z_][\w-]*))\s*[:=]\s*/.exec(rest);
      if (!key) return undefined;
      rest = rest.slice(key[0].length);
      const val = parseLiteral(rest);
      if (val === undefined) return undefined;
      obj[key[1] ?? key[2]!] = val.value;
      rest = val.rest.replace(/^[\s,]+/, "");
    }
    return { value: obj, rest: rest.slice(1) };
  }

  const word = /^(true|false|null)\b/.exec(s);
  if (word) {
    return {
      value: word[1] === "true" ? true : word[1] === "false" ? false : null,
      rest: s.slice(word[0].length),
    };
  }

  const num = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(s);
  if (num) return { value: Number(num[0]), rest: s.slice(num[0].length) };

  return undefined;
};

export const convertTfvarsToJson = (src: string): AnalysisResult => {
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
          "A .tfvars file is a list of name = value lines. Variable blocks are declarations, which belong in variables.tf.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const obj: Record<string, unknown> = {};
  let refused = 0;

  for (const a of attrs) {
    if (a.shape === "heredoc") {
      obj[a.name] = a.raw;
      add({
        id: "TFVARS_JSON_HEREDOC",
        severity: "medium",
        lens: "validity",
        title: `${a.name} is a heredoc, which becomes one escaped string`,
        resource: a.name,
        line: a.line,
        detail:
          "The value is correct and unreadable: every newline becomes \\n on a single line. For an IAM policy or a startup script that is the end of reviewing it in a diff. An indented heredoc had its indentation stripped during parsing, and that is not recoverable either.",
        fix:
          "Consider leaving this one in HCL, or moving the document to its own file and reading it with file() from the configuration.",
      });
      continue;
    }

    // Try to parse first, and only classify the failure afterwards. Deciding
    // from the shape label instead would mean `null` counted as an expression,
    // because the shape classifier in terraform-files.ts only names true and
    // false, and `x = null` is a perfectly ordinary nullable-variable value.
    const parsed = parseLiteral(a.raw);
    if (parsed !== undefined && parsed.rest.trim() === "") {
      obj[a.name] = parsed.value;
    } else {
      refused++;
      // A reference or a function call is a different problem from a malformed
      // literal: the first is invalid in a tfvars file at all, the second is
      // something this page merely declines to convert.
      const looksLikeExpression =
        /^[a-z_][\w.]*\s*(\(|$)/i.test(a.raw.trim()) || a.raw.includes("${");
      add(
        looksLikeExpression
          ? {
              id: "TFVARS_JSON_EXPRESSION",
              severity: "high",
              lens: "validity",
              title: `${a.name} is an expression, which a tfvars file of either kind cannot hold`,
              resource: a.name,
              line: a.line,
              detail:
                "There are no variables, locals or functions available while a tfvars file is read, in HCL or in JSON. So this is already invalid rather than something the conversion loses.",
              fix: "Replace it with a literal, or move the logic into a local in the configuration.",
              evidence: buildExcerpt(src, a.line),
            }
          : {
              id: "TFVARS_JSON_UNPARSEABLE",
              severity: "high",
              lens: "validity",
              title: `${a.name} is not a literal this page can convert`,
              resource: a.name,
              line: a.line,
              detail:
                "Only strings, numbers, booleans, null, lists and objects of those convert cleanly. Rather than guess, this leaves the value out, because a JSON tfvars file with a wrong value is worse than one with a missing value: the missing one fails loudly.",
              fix: "Convert this line by hand and check it against the variable's declared type.",
              evidence: buildExcerpt(src, a.line),
            },
      );
      continue;
    }

    if (SECRET_NAME.test(a.name)) {
      add({
        id: "TFVARS_JSON_SECRET",
        severity: "high",
        lens: "security",
        title: `${a.name} looks like a credential, and this file is as committable as the last one`,
        resource: a.name,
        line: a.line,
        detail:
          "Changing the format does not change the exposure. It does change the filename, so a .gitignore listing *.tfvars will not match *.tfvars.json and the new file is not ignored.",
        fix:
          "Check that .gitignore covers *.tfvars.json as well, and prefer passing this one as TF_VAR_" +
          a.name +
          " from a secret store.",
      });
    }
  }

  // --- what the format change costs and changes ---------------------------

  const comments = src
    .split("\n")
    .map((l, i) => ({ text: l.trim(), line: i + 1 }))
    .filter((l) => l.text.startsWith("#") || l.text.startsWith("//"));

  if (comments.length > 0) {
    add({
      id: "TFVARS_JSON_COMMENTS_LOST",
      severity: "medium",
      lens: "reliability",
      title: `${comments.length} comment${comments.length === 1 ? "" : "s"} cannot come across, because JSON has none`,
      resource: "comments",
      line: comments[0]!.line,
      detail:
        "A comment in a tfvars file is almost always the only record of why a value is what it is: which ticket raised the limit, which account the id belongs to, what breaks if it changes. JSON has no syntax for any of it.",
      fix:
        "Move the reasoning into the variable descriptions in variables.tf before converting, so it survives somewhere. That is a better home for it anyway.",
      evidence: comments
        .slice(0, 5)
        .map((c) => `line ${c.line}: ${c.text}`)
        .join("\n"),
    });
  }

  add({
    id: "TFVARS_JSON_PRECEDENCE",
    severity: "high",
    lens: "reliability",
    title: "terraform.tfvars.json is loaded AFTER terraform.tfvars, so the JSON wins",
    resource: "precedence",
    detail:
      "Leaving both files in place during a migration means the JSON silently overrides the HCL for every name it defines, and leaves the HCL in force for every name it does not. Half the values come from each file and nothing says so.",
    fix:
      "Delete the .tfvars file in the same commit that adds the .tfvars.json. Do not run with both.",
  });

  add({
    id: "TFVARS_JSON_AUTO_LOADING",
    severity: "info",
    lens: "validity",
    title: "Only terraform.tfvars.json and *.auto.tfvars.json are loaded without being asked for",
    resource: "filename",
    detail:
      "Any other name, prod.tfvars.json included, needs -var-file on every command. That is a feature for per-environment files and a surprise for anybody who renamed terraform.tfvars to something tidier.",
    fix:
      "Name it terraform.tfvars.json for the default values, or something.auto.tfvars.json to have it picked up automatically.",
  });

  return {
    verdict: {
      ok: refused === 0,
      title:
        refused === 0
          ? `${Object.keys(obj).length} value${Object.keys(obj).length === 1 ? "" : "s"} converted`
          : `${Object.keys(obj).length} converted, ${refused} left out`,
      detail:
        refused === 0
          ? "Save this as terraform.tfvars.json and delete the .tfvars file in the same commit."
          : "The values left out are listed below. A missing value fails loudly, which is why they are not guessed at.",
    },
    findings,
    formatted: JSON.stringify(obj, null, 2),
    formattedLabel: "terraform.tfvars.json",
    formattedNote:
      "Check .gitignore covers *.tfvars.json: a rule for *.tfvars does not match it.",
    formattedApply: false,
  };
};
