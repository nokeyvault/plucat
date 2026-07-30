// Five tools about the blocks a configuration is made of.
//
//   generateDynamicBlocks    - repeated nested blocks to a `dynamic` block. The
//                              trap is the iterator name: inside
//                              `dynamic "ingress"` the variable is
//                              `ingress.value`, NOT `each.value`.
//   generateCheckBlocks      - preconditions, postconditions and `check`. The
//                              trap is that a `check` failure is a WARNING and
//                              the apply succeeds, which is the opposite of
//                              what most people assume when they add one.
//   generateVariablesFile    - variable blocks for every `var.` a file uses but
//                              does not declare, with the type marked as the
//                              guess it is.
//   lintUnusedDeclarations   - variables, locals and data sources declared and
//                              never used, and references with no declaration.
//   generateAtlantisConfig   - atlantis.yaml. The trap is `when_modified`,
//                              which is relative to the project directory, so a
//                              change to a shared module triggers nothing.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseHcl, attr, descendants, type HclBlock } from "./hcl";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const SECRETISH =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

/** Every resource, data and module block, including nested ones. */
const topBlocks = (src: string, types: string[]): HclBlock[] => {
  const out: HclBlock[] = [];
  for (const top of parseHcl(src)) {
    for (const type of types) {
      if (top.type === type) out.push(top);
      out.push(...descendants(top, type).filter((b) => b !== top));
    }
  }
  return out;
};

const addressOf = (b: HclBlock): string =>
  b.type === "module"
    ? `module.${b.labels[0] ?? "?"}`
    : b.type === "data"
      ? `data.${b.labels[0] ?? "?"}.${b.labels[1] ?? "?"}`
      : `${b.labels[0] ?? "?"}.${b.labels[1] ?? "?"}`;

// ---------------------------------------------------------------------------
// 1. dynamic blocks
// ---------------------------------------------------------------------------

/** Meta-argument blocks that cannot be made dynamic, whatever the temptation. */
const NOT_DYNAMIC = new Set(["lifecycle", "provider", "provisioner", "connection"]);

export const generateDynamicBlocks = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "convert",
      "Paste a resource with the same nested block repeated, e.g. several ingress blocks.",
    );
  }

  const parents = topBlocks(src, ["resource", "data", "module"]);
  if (parents.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No resource blocks found",
        detail:
          "A dynamic block replaces repeated nested blocks inside a resource, so there needs to be a resource to look inside.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];
  let converted = 0;

  for (const parent of parents) {
    const groups = new Map<string, HclBlock[]>();
    for (const nested of parent.blocks) {
      groups.set(nested.type, [...(groups.get(nested.type) ?? []), nested]);
    }

    for (const [type, blocks] of groups) {
      if (NOT_DYNAMIC.has(type)) {
        if (blocks.length > 1) {
          add({
            id: "TF_DYN_NOT_ALLOWED",
            severity: "high",
            lens: "validity",
            title: `A ${type} block cannot be made dynamic`,
            resource: `${addressOf(parent)} ${type}`,
            line: blocks[0]!.line,
            detail:
              "Terraform builds the resource's own structure before any expression is evaluated, so the meta-argument blocks are fixed. lifecycle, provider, provisioner and connection are all in that group, along with count, for_each and depends_on.",
            fix: "Write them out. A lifecycle block in particular has to be literal, including its ignore_changes list.",
            evidence: buildExcerpt(src, blocks[0]!.line),
          });
        }
        continue;
      }

      if (blocks.length < 2) continue;

      converted++;
      const keys = [...new Set(blocks.flatMap((b) => Object.keys(b.attrs)))];
      const values = blocks.map((b) => {
        const inner = keys
          .map((k) => (b.attrs[k] === undefined ? undefined : `    ${k} = ${b.attrs[k]!.raw}`))
          .filter((line): line is string => line !== undefined);
        return `  {\n${inner.join("\n")}\n  }`;
      });

      out.push(
        `locals {`,
        `  ${parent.labels[1] ?? "this"}_${type} = [`,
        values.join(",\n"),
        `  ]`,
        `}`,
        ``,
        `# Inside the resource, replacing the ${blocks.length} ${type} blocks:`,
        `dynamic "${type}" {`,
        `  for_each = local.${parent.labels[1] ?? "this"}_${type}`,
        ``,
        `  content {`,
        ...keys.map((k) => `    ${k} = ${type}.value.${k}`),
        `  }`,
        `}`,
        ``,
      );

      add({
        id: "TF_DYN_ITERATOR_NAME",
        severity: "high",
        lens: "validity",
        title: `Inside dynamic "${type}" the variable is ${type}.value, not each.value`,
        resource: `${addressOf(parent)} ${type}`,
        line: blocks[0]!.line,
        detail:
          "The iterator is named after the block by default, so a dynamic block borrows neither each.key nor each.value from for_each on the resource. Writing each.value inside gives an error about each being unavailable, which reads like the resource has no for_each rather than like the wrong variable name.",
        fix: `Use ${type}.key and ${type}.value, or set iterator = "x" on the dynamic block and use x.value.`,
      });

      const missing = keys.filter((k) => blocks.some((b) => b.attrs[k] === undefined));
      if (missing.length > 0) {
        add({
          id: "TF_DYN_UNEVEN_ATTRIBUTES",
          severity: "medium",
          lens: "validity",
          title: `Not every ${type} block sets ${missing.join(", ")}`,
          resource: `${addressOf(parent)} ${type}`,
          line: blocks[0]!.line,
          detail:
            "A dynamic block produces the same shape every iteration, so an attribute only some of the originals had has to be present in all of them, usually as null. A missing key in the map is an error rather than an omission.",
          fix: `Add ${missing.join(", ")} = null to the entries that do not set it, and check the provider treats null as absent for that argument.`,
        });
      }
    }
  }

  if (converted === 0) {
    return {
      verdict: {
        ok: false,
        title: "No repeated nested blocks",
        detail:
          "A dynamic block earns its place when the same nested block appears several times and the number varies. Nothing here repeats, so converting would add indirection and remove nothing.",
      },
      findings,
    };
  }

  add({
    id: "TF_DYN_READABILITY",
    severity: "info",
    lens: "reliability",
    title: "Use these sparingly: HashiCorp's own guidance says so",
    resource: "dynamic",
    detail:
      "A dynamic block hides the resource's shape behind a data structure, so what a plan will produce is no longer readable from the resource. That is a fair trade when the number of blocks genuinely varies, and a bad one when it is three fixed rules that somebody found repetitive.",
    fix:
      "Convert when the count depends on a variable. Leave literal repetition literal, especially in a module other people read.",
  });

  add({
    id: "TF_DYN_CONTENT_REQUIRED",
    severity: "info",
    lens: "validity",
    title: "The content block is required and is easy to leave out",
    resource: "dynamic",
    detail:
      "A dynamic block has exactly two parts: for_each, and a content block holding what each iteration produces. Attributes written directly inside the dynamic block rather than inside content are reported as unsupported arguments, which does not point at the missing wrapper.",
    fix: "Keep the content wrapper, which the output below already has.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high"),
      title: `${converted} block group${converted === 1 ? "" : "s"} worth converting`,
      detail:
        "The locals block holds the data and the dynamic block consumes it. Check the iterator name before applying: it is the thing that catches everybody once.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "locals and dynamic block",
    formattedNote:
      "The iterator is named after the block, so it is ingress.value rather than each.value.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. check, precondition and postcondition
// ---------------------------------------------------------------------------

export const generateCheckBlocks = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("generate", "Paste the resource or data blocks you want assertions for.");
  }

  const blocks = topBlocks(src, ["resource", "data"]);
  if (blocks.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No resource or data blocks found",
        detail:
          "Preconditions and postconditions live inside a resource's lifecycle block, so there needs to be one to attach them to.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];

  for (const b of blocks) {
    const address = addressOf(b);
    out.push(
      `# Inside ${address}:`,
      `lifecycle {`,
      `  precondition {`,
      `    condition     = TODO  # checked BEFORE this is created or changed`,
      `    error_message = "Say what was expected and what was found."`,
      `  }`,
      ``,
      `  postcondition {`,
      `    condition     = self.TODO != null  # self is available here, not above`,
      `    error_message = "Say what was expected and what was found."`,
      `  }`,
      `}`,
      ``,
    );
  }

  out.push(
    `# A standalone check, for something that is true of the system rather than`,
    `# of one resource. Needs Terraform 1.5 or later.`,
    `check "health" {`,
    `  data "http" "endpoint" {`,
    `    url = "https://example.com/healthz"`,
    `  }`,
    ``,
    `  assert {`,
    `    condition     = data.http.endpoint.status_code == 200`,
    `    error_message = "The health endpoint returned $\{data.http.endpoint.status_code\}."`,
    `  }`,
    `}`,
  );

  add({
    id: "TF_CHECK_IS_A_WARNING",
    severity: "critical",
    lens: "reliability",
    title: "A failed check block is a WARNING, and the apply still succeeds",
    resource: "check",
    detail:
      "This is the opposite of what almost everybody assumes when they add one. A check block's assert produces a warning in the output and does not stop anything. Preconditions and postconditions are the ones that fail the operation. So a check is a monitor, not a gate, and using it as a gate means the guard is there and does nothing.",
    fix:
      "If the run must stop, use a precondition or a postcondition on the resource. Keep check blocks for things you want reported and are willing to proceed past.",
  });

  add({
    id: "TF_CHECK_WHEN_EACH_RUNS",
    severity: "high",
    lens: "validity",
    title: "A precondition runs before the resource exists, so self is not available there",
    resource: "lifecycle",
    detail:
      "A precondition is evaluated before Terraform creates or changes the object, which is why it can stop the work and why it cannot look at the result. A postcondition runs afterwards and can use self.attribute. Referring to self in a precondition is an error, and referring to the resource by its own address is a cycle.",
    fix:
      "Check inputs and other resources in a precondition. Check the created object in a postcondition, through self.",
  });

  add({
    id: "TF_CHECK_ERROR_MESSAGE",
    severity: "medium",
    lens: "reliability",
    title: "error_message is required, and it is the only thing the reader gets",
    resource: "error_message",
    detail:
      "Terraform prints the message and the address, and nothing about the values involved unless you interpolate them yourself. \"Invalid configuration\" tells somebody at 3am nothing at all.",
    fix:
      'Say what was expected and what was found, with the value in it: "Expected at least two subnets, got ${length(var.subnets)}."',
  });

  add({
    id: "TF_CHECK_VERSIONS",
    severity: "info",
    lens: "validity",
    title: "Preconditions arrived in 1.2, check blocks in 1.5",
    resource: "required_version",
    detail:
      "On an older Terraform a precondition is an unsupported block inside lifecycle, and a check block is an unsupported top-level block. Both errors name the block rather than the version.",
    fix: "Set required_version so the failure names the version instead.",
  });

  add({
    id: "TF_CHECK_SCOPED_DATA",
    severity: "info",
    lens: "reliability",
    title: "A data block inside a check is scoped to it, and its failure does not stop the run",
    resource: "check",
    detail:
      "That is the reason to put it there rather than at the top level. An ordinary data source that cannot be read fails the plan; the same data source inside a check block produces a warning and the plan continues, which is what you want for something that is probing the outside world.",
    fix: "Put any probing data source inside the check block that uses it.",
  });

  return {
    verdict: {
      ok: false,
      title: `${blocks.length} resource${blocks.length === 1 ? "" : "s"}, plus one standalone check`,
      detail:
        "Read the first finding before choosing between them. The difference between a check and a precondition is whether anything stops.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "Skeletons",
    formattedNote:
      "Every condition is TODO on purpose: an assertion nobody thought about is worse than none.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. variables.tf
// ---------------------------------------------------------------------------

/** Guess a type from how the variable is used. Always reported as a guess. */
const guessType = (name: string, src: string): { type: string; why: string } => {
  const ref = `var\\.${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
  if (new RegExp(`for\\s+\\w+(\\s*,\\s*\\w+)?\\s+in\\s+${ref}\\b`).test(src)) {
    return { type: "list(string)", why: "it is iterated by a for expression" };
  }
  if (new RegExp(`${ref}\\s*\\[`).test(src)) {
    return { type: "list(string)", why: "it is indexed" };
  }
  if (new RegExp(`(toset|tolist|length|join|concat|element|flatten)\\s*\\(\\s*${ref}\\b`).test(src)) {
    return { type: "list(string)", why: "it is passed to a collection function" };
  }
  if (new RegExp(`(lookup|merge|keys|values|tomap)\\s*\\(\\s*${ref}\\b`).test(src)) {
    return { type: "map(string)", why: "it is passed to a map function" };
  }
  if (new RegExp(`${ref}\\s*\\?`).test(src) || new RegExp(`(!|&&|\\|\\|)\\s*${ref}\\b`).test(src)) {
    return { type: "bool", why: "it is used as a condition" };
  }
  if (new RegExp(`${ref}\\s*[+\\-*/%]`).test(src) || new RegExp(`count\\s*=\\s*${ref}\\b`).test(src)) {
    return { type: "number", why: "it is used in arithmetic or as a count" };
  }
  return { type: "string", why: "nothing here narrows it, so this is the default guess" };
};

export const generateVariablesFile = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("generate", "Paste configuration that refers to var.something.");
  }

  const referenced = [...new Set([...src.matchAll(/\bvar\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]!))];
  const declared = new Set(
    topBlocks(src, ["variable"]).map((b) => b.labels[0] ?? ""),
  );

  if (referenced.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No variable references",
        detail:
          "The variable blocks are generated from the var. references in what you paste, so there needs to be at least one.",
      },
      findings: [],
    };
  }

  const missing = referenced.filter((n) => !declared.has(n));
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];

  if (declared.size > 0) {
    add({
      id: "TF_VARGEN_ALREADY_DECLARED",
      severity: "info",
      lens: "validity",
      title: `${declared.size} variable${declared.size === 1 ? " is" : "s are"} already declared, and ${
        missing.length === 0 ? "nothing is missing" : `${missing.length} ${missing.length === 1 ? "is" : "are"} not`
      }`,
      resource: [...declared].join(", ").slice(0, 120),
      detail:
        "Only the undeclared ones are generated below, so this can be run against a file that is partly done without producing duplicates.",
      fix: "Nothing to change.",
    });
  }

  for (const name of missing) {
    const { type, why } = guessType(name, src);
    const secret = SECRETISH.test(name);
    out.push(
      `variable "${name}" {`,
      `  description = "TODO: what this is for and what shape it takes."`,
      `  type        = ${type}`,
      ...(secret ? [`  sensitive   = true`] : []),
      `}`,
      ``,
    );

    add({
      id: "TF_VARGEN_TYPE_GUESSED",
      severity: "medium",
      lens: "validity",
      title: `${name}: guessed ${type} because ${why}`,
      resource: `var.${name}`,
      detail:
        "The type is inferred from how the variable is used in this file, which is a guess and not an analysis. list(string) in particular could be list(any), a set, or a list of objects, and the wrong one fails at the point the value is used rather than here.",
      fix: `Check ${name} against what callers actually pass, and narrow the type: a specific type is the cheapest validation there is.`,
    });

    if (secret) {
      add({
        id: "TF_VARGEN_SENSITIVE",
        severity: "high",
        lens: "security",
        title: `${name} looks like a credential, so it is marked sensitive`,
        resource: `var.${name}`,
        detail:
          "sensitive stops Terraform printing the value in plan and apply output. It does nothing about state, where the resolved value is written in plaintext, and nothing about the tfvars file it might be set in.",
        fix:
          "Read it from a secret manager with a data source where you can, so the value never passes through a variable at all.",
      });
    }
  }

  if (missing.length === 0) {
    return {
      verdict: {
        ok: true,
        title: "Every variable used here is declared",
        detail: "Nothing to generate.",
      },
      findings,
    };
  }

  add({
    id: "TF_VARGEN_NO_DEFAULTS",
    severity: "info",
    lens: "reliability",
    title: "None of these has a default, which makes them all required",
    resource: "default",
    detail:
      "That is deliberate. A default is a decision about what happens when nobody chooses, and the right default is often that there is no default. Remember that a required variable with no value PROMPTS rather than failing, so automation needs -input=false.",
    fix: "Add a default only where one value is genuinely right for every caller.",
  });

  add({
    id: "TF_VARGEN_ADD_VALIDATION",
    severity: "info",
    lens: "reliability",
    title: "A validation block catches a bad value at the variable rather than deep in a module",
    resource: "validation",
    detail:
      "Without one, an out-of-range value surfaces wherever it is finally used, which in a module chain can be several files away from where it was set, with an error naming a resource the person setting it has never seen.",
    fix:
      'Add validation { condition = ... error_message = "..." } wherever the set of acceptable values is narrower than the type.',
  });

  return {
    verdict: {
      ok: false,
      title: `${missing.length} variable${missing.length === 1 ? "" : "s"} to declare`,
      detail:
        "Every type below is a guess from usage. Fill in the descriptions before committing: they are what terraform-docs publishes.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "variables.tf",
    formattedNote: "Types are inferred from usage in this file, which is a guess.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. Unused and undeclared declarations
// ---------------------------------------------------------------------------

export const lintUnusedDeclarations = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("check", "Paste a whole module, or as much of it as you can.");
  }

  const variables = topBlocks(src, ["variable"]);
  const dataBlocks = topBlocks(src, ["data"]);
  const localsBlocks = parseHcl(src).filter((b) => b.type === "locals");
  const outputs = topBlocks(src, ["output"]);
  const locals = localsBlocks.flatMap((b) =>
    Object.entries(b.attrs).map(([name, a]) => ({ name, line: a.line })),
  );

  if (
    variables.length === 0 &&
    locals.length === 0 &&
    dataBlocks.length === 0 &&
    outputs.length === 0
  ) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "This looks for variables, locals and data sources that are declared and never used, so it needs some declarations.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  /** Count references, ignoring the declaration itself. */
  const uses = (pattern: RegExp): number => [...src.matchAll(pattern)].length;

  for (const v of variables) {
    const name = v.labels[0] ?? "";
    if (name === "") continue;
    const n = uses(new RegExp(`\\bvar\\.${name}\\b`, "g"));
    if (n > 0) continue;
    add({
      id: "TF_LINT_UNUSED_VARIABLE",
      severity: "medium",
      lens: "reliability",
      title: `variable "${name}" is declared and never used`,
      resource: `var.${name}`,
      line: v.line,
      detail:
        "In a root module this is dead configuration that everyone setting values still has to think about. In a module other people call it is different: the variable is part of the published interface, and removing it breaks every caller that sets it, so it is a version bump rather than a tidy-up.",
      fix:
        "In a root module, delete it. In a shared module, deprecate it in the description first and remove it on a major version.",
      evidence: buildExcerpt(src, v.line),
    });
  }

  for (const l of locals) {
    const n = uses(new RegExp(`\\blocal\\.${l.name}\\b`, "g"));
    if (n > 0) continue;
    add({
      id: "TF_LINT_UNUSED_LOCAL",
      severity: "low",
      lens: "reliability",
      title: `local.${l.name} is declared and never used`,
      resource: `local.${l.name}`,
      line: l.line,
      detail:
        "A local has no interface to preserve, so an unused one is simply dead. They accumulate when an expression is refactored out of one place and the original is left behind.",
      fix: "Delete it.",
      evidence: buildExcerpt(src, l.line),
    });
  }

  for (const d of dataBlocks) {
    const address = addressOf(d);
    // The declaration is written `data "aws_ami" "ubuntu"`, with quotes rather
    // than dots, so it does NOT match the reference form and the count here is
    // uses only. Treating it as one self-match would hide every unused one.
    const n = uses(new RegExp(`\\b${address.replace(/\./g, "\\.")}\\b`, "g"));
    if (n > 0) continue;
    add({
      id: "TF_LINT_UNUSED_DATA",
      severity: "medium",
      lens: "cost",
      title: `${address} is read on every plan and used nowhere`,
      resource: address,
      line: d.line,
      detail:
        "A data source is not free. It is an API call on every plan and every apply, it counts against the provider's rate limit, and if it cannot be read the plan fails. An unused one has all of the cost and none of the benefit.",
      fix: "Delete it, or move it inside the check block that needs it if it is there to probe something.",
      evidence: buildExcerpt(src, d.line),
    });
  }

  // --- references with no declaration --------------------------------------

  const declaredVars = new Set(variables.map((v) => v.labels[0] ?? ""));
  const declaredLocals = new Set(locals.map((l) => l.name));
  const referencedVars = new Set(
    [...src.matchAll(/\bvar\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]!),
  );
  const referencedLocals = new Set(
    [...src.matchAll(/\blocal\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]!),
  );

  for (const name of referencedVars) {
    if (declaredVars.has(name)) continue;
    add({
      id: "TF_LINT_UNDECLARED_VARIABLE",
      severity: "high",
      lens: "validity",
      title: `var.${name} is used and never declared`,
      resource: `var.${name}`,
      detail:
        "Terraform reports a reference to an undeclared input variable, which is clear enough. It is listed here because in a module split across files the declaration may simply be in a file you did not paste.",
      fix: `Add a variable "${name}" block, or check the spelling against the ones that are declared.`,
    });
  }

  for (const name of referencedLocals) {
    if (declaredLocals.has(name)) continue;
    add({
      id: "TF_LINT_UNDECLARED_LOCAL",
      severity: "high",
      lens: "validity",
      title: `local.${name} is used and never declared`,
      resource: `local.${name}`,
      detail:
        "Locals can be declared in any file and in any number of locals blocks, so this is worth checking against the whole module before acting on it.",
      fix: `Add ${name} to a locals block, or check the spelling.`,
    });
  }

  add({
    id: "TF_LINT_ONE_FILE_ONLY",
    severity: "info",
    lens: "validity",
    title: "This only sees what you pasted",
    resource: "scope",
    detail:
      "A module is every .tf file in its directory, and Terraform does not care which file anything is in. So a variable used in a file you did not paste looks unused here, and a local declared elsewhere looks undeclared. Paste the whole directory to make the answer trustworthy.",
    fix: "Concatenate the module's .tf files before pasting if any finding here looks wrong.",
  });

  const real = findings.filter((f) => f.severity !== "info");
  return {
    verdict: {
      ok: real.length === 0,
      title:
        real.length === 0
          ? "Nothing declared is unused, and nothing used is undeclared"
          : `${real.length} declaration${real.length === 1 ? "" : "s"} to look at`,
      detail: `Checked ${variables.length} variable${variables.length === 1 ? "" : "s"}, ${
        locals.length
      } local${locals.length === 1 ? "" : "s"} and ${dataBlocks.length} data source${
        dataBlocks.length === 1 ? "" : "s"
      }.`,
    },
    findings,
  };
};

// ---------------------------------------------------------------------------
// 5. atlantis.yaml
// ---------------------------------------------------------------------------

export const generateAtlantisConfig = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "One project directory per line, e.g. environments/prod. Add a workspace after it if you use them.",
    );
  }

  const rows = src
    .split("\n")
    .map((raw, i) => ({ text: raw.trim(), line: i + 1 }))
    .filter((l) => l.text !== "" && !l.text.startsWith("#"))
    .map((l) => {
      const [dir, workspace] = l.text.split(/[\s,]+/);
      return { dir: dir!.replace(/^\.?\//, "").replace(/\/$/, ""), workspace, line: l.line };
    });

  if (rows.length === 0) {
    return {
      verdict: { ok: false, title: "No directories", detail: "One project directory per line." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const seen = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.dir}|${r.workspace ?? "default"}`;
    if (seen.has(key)) {
      add({
        id: "TF_ATLANTIS_DUPLICATE_PROJECT",
        severity: "high",
        lens: "validity",
        title: `${r.dir}${r.workspace === undefined ? "" : ` (${r.workspace})`} appears twice`,
        resource: r.dir,
        line: r.line,
        detail:
          "Atlantis identifies a project by its directory and workspace together. Two entries with both the same means two plans for the same state, run concurrently, and the second one waits on the first one's lock.",
        fix: "Give each project a distinct workspace, or remove the duplicate.",
      });
      continue;
    }
    seen.set(key, r.line);
  }

  const projects = [...seen.keys()].map((key) => {
    const [dir, workspace] = key.split("|");
    return { dir: dir!, workspace: workspace! };
  });

  const yaml = [
    "version: 3",
    "",
    "projects:",
    ...projects.flatMap((p) => [
      `  - name: ${p.dir.replace(/\//g, "-")}${p.workspace === "default" ? "" : `-${p.workspace}`}`,
      `    dir: ${p.dir}`,
      ...(p.workspace === "default" ? [] : [`    workspace: ${p.workspace}`]),
      `    terraform_version: v1.9.5  # TODO: match what you actually run`,
      `    autoplan:`,
      `      enabled: true`,
      `      when_modified:`,
      `        - "**/*.tf"`,
      `        - "**/*.tfvars"`,
      `        # Shared modules live outside dir, so they need naming explicitly:`,
      `        - "../../modules/**/*.tf"`,
      `    apply_requirements: [approved, mergeable]`,
    ]),
  ].join("\n");

  add({
    id: "TF_ATLANTIS_WHEN_MODIFIED_RELATIVE",
    severity: "critical",
    lens: "reliability",
    title: "when_modified is relative to dir, so a change to a shared module triggers nothing",
    resource: "autoplan",
    detail:
      "The default is **/*.tf beneath the project directory. A repository with environments/prod and a shared modules/ directory gets no plan at all when the module changes, so the pull request that alters the module shows no Terraform output and looks safe to merge. The change then applies on whatever runs next.",
    fix:
      "Add the module paths explicitly, with the right number of ../ for your layout. Check it by changing a module and confirming a plan appears.",
  });

  add({
    id: "TF_ATLANTIS_REPO_ROOT",
    severity: "high",
    lens: "validity",
    title: "This file goes at the repository root, not in each project directory",
    resource: "atlantis.yaml",
    detail:
      "Atlantis reads exactly one repo-level configuration, from the root of the default branch of the pull request's repository. A copy inside a project directory is ignored silently, which reads as Atlantis not picking up the configuration at all.",
    fix: "Put it at the root as atlantis.yaml.",
  });

  add({
    id: "TF_ATLANTIS_SERVER_SIDE_GATES",
    severity: "high",
    lens: "validity",
    title: "apply_requirements and custom workflows are refused unless the server allows them",
    resource: "apply_requirements",
    detail:
      "The server decides what a repository may override. apply_requirements needs allowed_overrides to include it, and a custom workflow needs allow_custom_workflows: true. Without them Atlantis errors on the whole file, so one unpermitted key stops every project rather than just that setting.",
    fix:
      "Confirm the server-side repos.yaml permits these before merging, or drop them and set the requirements server-side instead.",
  });

  if (projects.some((p) => p.workspace !== "default")) {
    add({
      id: "TF_ATLANTIS_WORKSPACE_STATE",
      severity: "medium",
      lens: "reliability",
      title: "A workspace here has to match a real Terraform workspace",
      resource: "workspace",
      detail:
        "Atlantis runs terraform workspace select with this name, so a name that does not exist fails the plan. It is also how Atlantis separates the locks, which is why two projects in the same directory need different workspaces.",
      fix: "Create the workspace first, or use separate directories with separate backends instead of workspaces.",
    });
  }

  add({
    id: "TF_ATLANTIS_PIN_VERSION",
    severity: "medium",
    lens: "reliability",
    title: "Pin terraform_version per project",
    resource: "terraform_version",
    detail:
      "Without it, Atlantis uses whatever its default is, and that default changes when the server is upgraded. Since state written by a newer Terraform cannot be read by an older one, an unpinned project can be upgraded by somebody else's server upgrade and then refuse to run locally.",
    fix: "Set it to the version your team runs, and change it deliberately.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title: `${projects.length} project${projects.length === 1 ? "" : "s"}`,
      detail:
        "Read the first finding before using this. The module-path default is the one that silently stops planning the thing you changed.",
    },
    findings,
    formatted: yaml,
    formattedLabel: "atlantis.yaml",
    formattedNote:
      "The ../../modules path is a guess at your layout. Count the directory levels yourself.",
    formattedApply: false,
  };
};
