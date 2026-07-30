// Four Terraform tools, all views over the existing `hcl.ts` parser.
//
// **No new parser was written for these.** `hcl.ts` already handles nested
// blocks, labels, all three comment forms, heredocs, lists, objects and
// interpolated strings, and `terraform.ts` has been reading Terraform through it
// since the site launched. The expansion plan assumed a parser would need
// building; it did not, which makes the whole Terraform batch cheaper than
// estimated.
//
// The shared theme: each tool answers a question about a Terraform file that
// `terraform validate` does not, because these are not syntax errors. A module
// source that pins nothing, a backend that looks configured and is not, a naming
// scheme that will not survive a `for_each` refactor. All valid HCL.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseHcl, str, attr, children, address } from "./hcl";
import type { HclBlock } from "./hcl";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, line?: number, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, line, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to inspect", what),
  findings: [],
});

/** Walk every block, at any depth. */
const walk = (blocks: HclBlock[], visit: (b: HclBlock, depth: number) => void, depth = 0): void => {
  for (const b of blocks) {
    visit(b, depth);
    walk(b.blocks, visit, depth + 1);
  }
};

const parse = (src: string): { blocks: HclBlock[] } | { error: string } => {
  try {
    return { blocks: parseHcl(src) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
};

// --- 1. HCL to JSON ---------------------------------------------------------

/**
 * Terraform accepts a JSON syntax as well as HCL, and they are equivalent.
 * The conversion is mechanical and the interesting part is what is LOST: an
 * expression is a string in JSON, so `${}` interpolation stays as text and a
 * bare reference becomes unquotable. That is stated rather than hidden.
 */
export function convertHclToJson(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste Terraform HCL to convert to its JSON syntax.");

  const parsed = parse(input);
  if ("error" in parsed) {
    return { verdict: bad("Could not parse", parsed.error), findings: [] };
  }

  const findings: Finding[] = [];
  let expressions = 0;
  let heredocs = 0;

  // Build the JSON representation. Terraform's JSON syntax nests by type then
  // by label, and repeated labels become an array.
  const toJson = (blocks: HclBlock[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};

    for (const b of blocks) {
      const body: Record<string, unknown> = {};

      for (const [name, a] of Object.entries(b.attrs)) {
        if (a.value === undefined) {
          expressions++;
          // An expression has to survive as a string in JSON syntax, and
          // Terraform evaluates it there. A bare reference needs wrapping.
          body[name] = /^\$\{[\s\S]*\}$/.test(a.raw) || /^"/.test(a.raw)
            ? a.raw.replace(/^"|"$/g, "")
            : `\${${a.raw}}`;
        } else {
          body[name] = a.value;
        }
        if (/<<[-~]?[A-Za-z]/.test(a.raw)) heredocs++;
      }

      const nested = toJson(b.blocks);
      for (const [k, v] of Object.entries(nested)) body[k] = v;

      // Descend the labels: resource -> type -> name -> body.
      let cursor = out;
      const path = [b.type, ...b.labels];
      for (let i = 0; i < path.length - 1; i++) {
        const key = path[i];
        if (typeof cursor[key] !== "object" || cursor[key] === null) cursor[key] = {};
        cursor = cursor[key] as Record<string, unknown>;
      }
      const last = path[path.length - 1];
      const existing = cursor[last];
      if (existing === undefined) cursor[last] = body;
      else if (Array.isArray(existing)) existing.push(body);
      else cursor[last] = [existing, body];
    }

    return out;
  };

  const json = toJson(parsed.blocks);

  if (expressions > 0) {
    findings.push(f(
      "TF-JSON-EXPRESSIONS", "high", "validity",
      `${expressions} expression${expressions === 1 ? "" : "s"} became a string, which is how JSON syntax carries them`,
      "expressions",
      "JSON has no expression type, so Terraform evaluates any string value for interpolation. A bare reference like `var.name` therefore has to be written as `\"${var.name}\"` in JSON, and it is no longer distinguishable from a literal string containing that text. Round-tripping back to HCL cannot recover which it was.",
      "Check each converted expression by hand. This is the main reason JSON syntax is recommended for machine-generated files and not for hand-written ones.",
    ));
  }

  if (heredocs > 0) {
    findings.push(f(
      "TF-JSON-HEREDOC", "medium", "validity",
      `${heredocs} heredoc${heredocs === 1 ? "" : "s"} lost their formatting`,
      "heredoc",
      "A heredoc is HCL syntax. In JSON the same value is a single string with escaped newlines, which is correct and unreadable. An indented heredoc using <<- or <<~ also had its indentation stripped by the parser, and that stripping is not reversible.",
      "Verify any multi-line value, particularly user_data and policy documents, before using the JSON form.",
    ));
  }

  findings.push(f(
    "TF-JSON-EQUIVALENT", "info", "validity",
    "Terraform reads both syntaxes, and .tf.json is the file extension",
    "naming",
    "The JSON form goes in a file ending .tf.json, not .tf. Terraform decides which parser to use from the extension, so JSON in a .tf file is a syntax error and HCL in a .tf.json file is too.",
    "Name the file correctly. Both syntaxes may be used in the same module.",
  ));

  const blockCount = parsed.blocks.length;

  return {
    verdict: ok(
      `${blockCount} top-level block${blockCount === 1 ? "" : "s"} converted`,
      expressions > 0
        ? `${expressions} expression${expressions === 1 ? "" : "s"} became strings. Read the notes.`
        : "No expressions, so the conversion is lossless.",
    ),
    findings,
    formatted: JSON.stringify(json, null, 2) + "\n",
    formattedLabel: "main.tf.json",
    formattedApply: false,
  };
}

// --- 2. Module source validator ---------------------------------------------

/** The source address forms, and how each one fails. */
type SourceKind =
  | "registry" | "git" | "github" | "bitbucket" | "http" | "s3" | "gcs" | "local" | "unknown";

const classifySource = (src: string): SourceKind => {
  if (src.startsWith("./") || src.startsWith("../")) return "local";
  if (/^git::/.test(src) || /\.git($|\/|\?)/.test(src)) return "git";
  if (/^github\.com\//.test(src)) return "github";
  if (/^bitbucket\.org\//.test(src)) return "bitbucket";
  if (/^s3::/.test(src)) return "s3";
  if (/^gcs::/.test(src)) return "gcs";
  if (/^https?:\/\//.test(src)) return "http";
  // Registry: [<HOST>/]<NAMESPACE>/<NAME>/<PROVIDER>[//<SUBDIR>]
  if (/^([A-Za-z0-9.-]+\/)?[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+(\/\/.*)?$/.test(src)) {
    return "registry";
  }
  return "unknown";
};

export function validateModuleSources(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste Terraform containing module blocks, or a whole .tf file.");

  const parsed = parse(input);
  if ("error" in parsed) {
    return { verdict: bad("Could not parse", parsed.error), findings: [] };
  }

  const findings: Finding[] = [];
  const modules: HclBlock[] = [];
  walk(parsed.blocks, (b) => { if (b.type === "module") modules.push(b); });

  if (modules.length === 0) {
    return {
      verdict: bad("No module blocks found", "This checks the source address on each module block."),
      findings: [f(
        "TF-MOD-NONE", "info", "validity",
        "Nothing to check",
        "module",
        "A module block looks like `module \"name\" { source = \"...\" }`. If you pasted a file that only declares resources, there is nothing here for this tool.",
        "Paste a file containing module calls.",
      )],
    };
  }

  const rows: string[] = [];

  for (const m of modules) {
    const name = m.labels[0] ?? "(unnamed)";
    const source = str(m, "source");
    const version = str(m, "version");

    if (source === undefined) {
      const raw = attr(m, "source");
      findings.push(f(
        "TF-MOD-NO-SOURCE", "critical", "validity",
        raw === undefined
          ? `module "${name}" has no source`
          : `module "${name}" has a source that is not a literal string`,
        `module.${name}`,
        raw === undefined
          ? "source is the only required argument on a module block. Without it there is nothing to fetch."
          : "Terraform requires source to be a literal string: it is read before any variable is evaluated, so an interpolated source cannot work. The error Terraform gives names variables rather than the source line.",
        raw === undefined
          ? "Add a source address."
          : "Use a literal string. If you need to switch modules by environment, use separate module blocks with count or for_each on each.",
        m.line,
        raw?.raw,
      ));
      rows.push(`module.${name.padEnd(24)} NO SOURCE`);
      continue;
    }

    const kind = classifySource(source);
    rows.push(`module.${name.padEnd(24)} ${kind.padEnd(10)} ${source}${version === undefined ? "" : `  (version ${version})`}`);

    // The version argument is registry-only, and this is the most common
    // misunderstanding in the whole area.
    if (version !== undefined && kind !== "registry") {
      findings.push(f(
        "TF-MOD-VERSION-IGNORED", "critical", "validity",
        `module "${name}" sets version, and version only works for registry sources`,
        `module.${name}`,
        `The version argument is meaningful ONLY when source is a registry address. For a ${kind} source Terraform reports an error rather than ignoring it, but the reason people write it is the belief that it pins the module, and the fix is not to remove it and leave the module unpinned.`,
        kind === "git" || kind === "github"
          ? "Pin in the source address instead: append ?ref=v1.2.3 for a tag, or ?ref=<full commit sha> for something immutable. A branch name is not a pin."
          : "Pin by using an immutable source address. For an archive, that means a URL that cannot change under you.",
        m.line,
        source,
      ));
    }

    if (kind === "registry" && version === undefined) {
      findings.push(f(
        "TF-MOD-REGISTRY-UNPINNED", "high", "reliability",
        `module "${name}" is a registry source with no version constraint`,
        `module.${name}`,
        "Terraform will take the newest matching version at init time, so two runs weeks apart can use different module code with no change in your configuration. The lock file does NOT cover modules, only providers, which is the detail that makes this bite.",
        "Add a version constraint. `~> 4.0` allows patch and minor updates; an exact `= 4.16.0` is right when you need reproducibility more than fixes.",
        m.line,
      ));
    }

    if ((kind === "git" || kind === "github") && !/[?&]ref=/.test(source)) {
      findings.push(f(
        "TF-MOD-GIT-UNPINNED", "high", "reliability",
        `module "${name}" is a git source with no ref`,
        `module.${name}`,
        "Without a ref Terraform clones the default branch, so the module changes whenever somebody merges. This is the least reproducible way to consume a module and it produces plan diffs nobody made.",
        "Append ?ref=v1.2.3 for a tag. A full commit sha is the only genuinely immutable option, because a tag can be moved.",
        m.line,
        source,
      ));
    }

    if (/[?&]ref=(main|master|develop|HEAD)$/i.test(source)) {
      findings.push(f(
        "TF-MOD-GIT-BRANCH-REF", "high", "reliability",
        `module "${name}" pins to a branch, which is not a pin`,
        `module.${name}`,
        "A branch ref moves. It looks like a version because it is in the ref position, and it gives you whatever was merged most recently.",
        "Use a tag or a commit sha.",
        m.line,
        source,
      ));
    }

    if (kind === "local") {
      findings.push(f(
        "TF-MOD-LOCAL", "info", "validity",
        `module "${name}" is a local path`,
        `module.${name}`,
        "Local modules are not downloaded and not versioned: they are read from disk relative to the calling module. That is correct for splitting one configuration into files and wrong for sharing between configurations, because there is no version boundary.",
        "Nothing to change if this is one configuration. If two repositories need it, publish it.",
        m.line,
      ));
    }

    if (kind === "http" && !/\.zip($|\?)/.test(source)) {
      findings.push(f(
        "TF-MOD-HTTP-NOT-ARCHIVE", "medium", "validity",
        `module "${name}" is an HTTP source that does not look like an archive`,
        `module.${name}`,
        "An http source must return an archive Terraform can unpack, and it detects the type from the extension or the content type. A URL pointing at a page rather than a file fails at init with a message about the format.",
        "Point at a .zip, or use an explicit prefix such as git:: if it is a repository.",
        m.line,
        source,
      ));
    }

    if (kind === "unknown") {
      findings.push(f(
        "TF-MOD-SOURCE-UNRECOGNISED", "high", "validity",
        `module "${name}" has a source address in no recognised form`,
        `module.${name}`,
        "Terraform recognises registry addresses, local paths beginning ./ or ../, git, http, S3 and GCS. A registry address needs exactly three or four slash-separated parts, so a two-part address is the usual mistake here.",
        "A registry source is NAMESPACE/NAME/PROVIDER, for example terraform-aws-modules/vpc/aws. A local path must begin ./ or ../ or it is read as a registry address.",
        m.line,
        source,
      ));
    }

    if (source.includes("//") && kind !== "http" && kind !== "unknown" && !source.startsWith("git::")) {
      findings.push(f(
        "TF-MOD-SUBDIR", "info", "validity",
        `module "${name}" uses a double slash to select a subdirectory`,
        `module.${name}`,
        "The double slash separates the repository or package from a path inside it. A single slash there makes it part of the address instead, which is a different and usually non-existent module.",
        "Nothing to change. Worth knowing because the two look almost identical in review.",
        m.line,
      ));
    }
  }

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  return {
    verdict: blocking === 0
      ? ok(`${modules.length} module${modules.length === 1 ? "" : "s"}, all pinned`, "Every source is a recognised form with a version or ref.")
      : bad(`${blocking} problem${blocking === 1 ? "" : "s"} across ${modules.length} module${modules.length === 1 ? "" : "s"}`, "Unpinned or unresolvable module sources."),
    findings,
    formatted: rows.join("\n") + "\n",
    formattedLabel: "Sources",
    formattedApply: false,
  };
}

// --- 3. Backend configuration decoder ---------------------------------------

export function decodeBackendConfig(input: string): AnalysisResult {
  if (input.trim() === "")
    return empty("Paste a terraform block containing a backend, or a whole .tf file.");

  const parsed = parse(input);
  if ("error" in parsed) {
    return { verdict: bad("Could not parse", parsed.error), findings: [] };
  }

  const findings: Finding[] = [];
  const tfBlocks = parsed.blocks.filter((b) => b.type === "terraform");
  const backends: HclBlock[] = [];
  const clouds: HclBlock[] = [];
  for (const t of tfBlocks) {
    backends.push(...children(t, "backend"));
    clouds.push(...children(t, "cloud"));
  }

  if (backends.length === 0 && clouds.length === 0) {
    findings.push(f(
      "TF-BACKEND-NONE", "high", "reliability",
      "No backend configured, so state is a local file",
      "terraform",
      "With no backend block Terraform writes terraform.tfstate next to the configuration. That file contains every attribute of every resource, including values marked sensitive, and it is not encrypted. It is also on one machine, so a second person running apply works from different state.",
      "Configure a remote backend before more than one person or more than one machine touches this configuration. Any of them is better than local.",
    ));
    return {
      verdict: bad("No backend", "State is local, unencrypted and unshared."),
      findings,
    };
  }

  if (backends.length > 1) {
    findings.push(f(
      "TF-BACKEND-MULTIPLE", "critical", "validity",
      `${backends.length} backend blocks, and a configuration may have one`,
      "terraform",
      "Terraform rejects more than one backend. This usually happens when two files each declare a terraform block, which is legal for other settings and not for the backend.",
      "Keep exactly one backend block, in one file.",
    ));
  }

  if (clouds.length > 0 && backends.length > 0) {
    findings.push(f(
      "TF-BACKEND-CLOUD-CONFLICT", "critical", "validity",
      "Both a cloud block and a backend block are present",
      "terraform",
      "The cloud block is the HCP Terraform integration and it replaces the backend. Declaring both is an error rather than a preference order.",
      "Keep one. The cloud block if you are using HCP Terraform or Terraform Enterprise, the backend block otherwise.",
    ));
  }

  const rows: string[] = [];

  for (const b of backends) {
    const kind = b.labels[0] ?? "(unnamed)";
    rows.push(`backend "${kind}"`);

    const keys = Object.keys(b.attrs);
    for (const k of keys) {
      const a = b.attrs[k];
      // Never echo a value that could be a credential.
      const secretish = /token|secret|password|access_key|secret_key|credential/i.test(k);
      rows.push(`  ${k.padEnd(24)} ${secretish ? "(hidden)" : a.value === undefined ? a.raw : String(a.value)}`);
    }

    if (keys.length === 0) {
      findings.push(f(
        "TF-BACKEND-PARTIAL", "high", "reliability",
        `backend "${kind}" is empty, which is a partial configuration`,
        `backend.${kind}`,
        "An empty backend block is legal and means the settings come from elsewhere: a -backend-config file, repeated -backend-config flags, or environment variables. That is a deliberate pattern for keeping environment differences out of the repository, and it also means reading this file tells you nothing about where state lives.",
        "If it is deliberate, make sure the backend config file is documented and required. If not, the settings are missing and init will prompt.",
        b.line,
      ));
    }

    // Interpolation in a backend, which is the trap that catches everyone once.
    for (const [k, a] of Object.entries(b.attrs)) {
      if (a.value === undefined && /\$\{|\bvar\.|\blocal\.|\bdata\./.test(a.raw)) {
        findings.push(f(
          "TF-BACKEND-INTERPOLATION", "critical", "validity",
          `backend "${kind}" interpolates ${k}, and a backend cannot use variables`,
          `backend.${kind}.${k}`,
          "The backend is initialised before Terraform evaluates anything, so variables, locals and data sources do not exist yet. There is no ordering fix for this: it is not that the variable is undefined, it is that the whole expression language is unavailable at that point.",
          "Use a partial configuration: leave the value out and supply it with -backend-config=key=value or a backend config file per environment. That is the intended solution rather than a workaround.",
          a.line,
          a.raw,
        ));
      }
    }

    // Per-backend specifics worth naming.
    if (kind === "s3") {
      const encrypt = attr(b, "encrypt");
      if (encrypt === undefined || encrypt.value === false) {
        findings.push(f(
          "TF-BACKEND-S3-NO-ENCRYPT", "high", "security",
          "encrypt is not set on the S3 backend",
          "backend.s3.encrypt",
          "State contains every resource attribute, including passwords and generated keys that were marked sensitive in the configuration. Without encrypt the object is written unencrypted unless the bucket enforces it by policy.",
          "Set encrypt = true, and enforce it with a bucket policy as well so a misconfigured caller cannot skip it.",
          b.line,
        ));
      }
      const hasLockTable = attr(b, "dynamodb_table") !== undefined;
      const hasLockFile = attr(b, "use_lockfile") !== undefined;
      if (!hasLockTable && !hasLockFile) {
        findings.push(f(
          "TF-BACKEND-S3-NO-LOCK", "critical", "reliability",
          "No state locking configured on the S3 backend",
          "backend.s3",
          "Without a lock, two concurrent applies both read the same state and the second overwrites the first. The result is state that does not describe reality, with resources Terraform no longer knows about. This is the single most damaging backend misconfiguration because it is silent until it is not.",
          "Set use_lockfile = true for S3-native locking, which is the current approach, or dynamodb_table for the older lock table. One of them is not optional on a shared configuration.",
          b.line,
        ));
      }
      if (attr(b, "key") === undefined && keys.length > 0) {
        findings.push(f(
          "TF-BACKEND-S3-NO-KEY", "high", "validity",
          "No key set, so every workspace would share one state path",
          "backend.s3.key",
          "The key is the object path within the bucket. It is required, and a configuration reusing one key across environments is how a staging apply destroys production.",
          "Include the environment in the key, or use workspace_key_prefix with workspaces.",
          b.line,
        ));
      }
    }

    if (kind === "local") {
      findings.push(f(
        "TF-BACKEND-LOCAL", "high", "reliability",
        "The local backend is explicitly configured",
        "backend.local",
        "State is a file on one machine, unencrypted, containing every sensitive attribute. Explicitly choosing it is legitimate for a scratch configuration and is worth being sure about.",
        "For anything shared, use a remote backend.",
        b.line,
      ));
    }
  }

  for (const c of clouds) {
    rows.push(`cloud`);
    for (const [k, a] of Object.entries(c.attrs)) {
      rows.push(`  ${k.padEnd(24)} ${a.value === undefined ? a.raw : String(a.value)}`);
    }
    findings.push(f(
      "TF-BACKEND-CLOUD", "info", "validity",
      "The cloud block replaces a backend entirely",
      "cloud",
      "It configures HCP Terraform or Terraform Enterprise, which holds state and can also run the plan and apply remotely. That is a different execution model, not just different state storage.",
      "Nothing to change. Note that a cloud block and a backend block cannot coexist.",
      c.line,
    ));
  }

  findings.push(f(
    "TF-BACKEND-STATE-IS-SENSITIVE", "info", "security",
    "State contains every attribute, including the sensitive ones",
    "state",
    "Marking a variable or output sensitive controls whether Terraform PRINTS it. It has no effect on what is written to state, where the plaintext value is stored. Anybody who can read the state file can read every generated password and private key in the configuration.",
    "Treat read access to state as equivalent to read access to every secret the configuration touches, and restrict it accordingly.",
  ));

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  // The label is optional in the grammar even though Terraform requires it, so
  // it has to be defaulted rather than interpolated: an unlabelled backend
  // rendered `backend "undefined"` in the verdict.
  const label = backends.length > 0
    ? `backend "${backends[0].labels[0] ?? "(no type given)"}"`
    : "cloud";

  return {
    verdict: blocking === 0
      ? ok(label, "Configured, locked and encrypted as far as this file shows.")
      : bad(`${blocking} problem${blocking === 1 ? "" : "s"} with the backend`, label),
    findings,
    formatted: rows.join("\n") + "\n",
    formattedLabel: "Backend",
    formattedApply: false,
  };
}

// --- 4. Naming convention validator -----------------------------------------

/** Block types whose first label is a name the author chose. */
const NAMED_BY_AUTHOR = new Set(["module", "variable", "output", "locals"]);
/** Block types where the SECOND label is the author's name. */
const TYPE_THEN_NAME = new Set(["resource", "data"]);

export function validateNaming(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste Terraform to check its resource, variable and output names.");

  const parsed = parse(input);
  if ("error" in parsed) {
    return { verdict: bad("Could not parse", parsed.error), findings: [] };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  let checked = 0;
  const seen = new Map<string, number>();

  walk(parsed.blocks, (b, depth) => {
    if (depth > 0) return;

    let name: string | undefined;
    let resourceType: string | undefined;

    if (TYPE_THEN_NAME.has(b.type)) {
      resourceType = b.labels[0];
      name = b.labels[1];
    } else if (NAMED_BY_AUTHOR.has(b.type)) {
      name = b.labels[0];
    } else {
      return;
    }

    if (name === undefined) return;
    checked++;
    rows.push(`${b.type.padEnd(10)} ${(resourceType ?? "").padEnd(30)} ${name}`);

    const addr = address(b);

    // Terraform's own rule: an identifier must start with a letter or
    // underscore. A leading digit is a hard error rather than a style point.
    if (!/^[A-Za-z_]/.test(name)) {
      findings.push(f(
        "TF-NAME-INVALID-START", "critical", "validity",
        `"${name}" does not start with a letter or underscore`,
        addr,
        "Terraform identifiers must begin with a letter or an underscore. A name starting with a digit is a parse error, not a convention violation.",
        "Rename it. Note that renaming a resource means Terraform sees a destroy and a create unless you add a moved block.",
        b.line,
      ));
    }

    if (/-/.test(name)) {
      findings.push(f(
        "TF-NAME-HYPHEN", "high", "validity",
        `"${name}" contains a hyphen, which cannot be referenced`,
        addr,
        "A hyphen is legal in the label and unusable in a reference: `aws_instance.my-server.id` parses as a subtraction. So the resource can be declared and never referred to, and the error appears in a different file from the cause.",
        "Use underscores. This is the one naming rule on this page that is a correctness issue rather than a preference.",
        b.line,
      ));
    }

    if (/[A-Z]/.test(name)) {
      findings.push(f(
        "TF-NAME-UPPERCASE", "medium", "validity",
        `"${name}" contains uppercase characters`,
        addr,
        "Terraform is case-sensitive, so MyBucket and mybucket are different resources. The community convention is lower snake case throughout, and mixing cases means every reference has to be spelled exactly and inconsistently.",
        "Use lower_snake_case.",
        b.line,
      ));
    }

    // The redundancy that makes every reference read badly.
    if (resourceType !== undefined) {
      const typeWords = resourceType.split("_").slice(1);
      const nameWords = name.split("_");
      const overlap = nameWords.filter((w) => typeWords.includes(w) && w.length > 2);
      if (overlap.length > 0) {
        findings.push(f(
          "TF-NAME-REDUNDANT", "low", "validity",
          `"${name}" repeats "${overlap.join(", ")}" from the resource type`,
          addr,
          `The reference reads ${resourceType}.${name}, so the repeated word appears twice. The type is already in every reference and every error message.`,
          `Drop the repetition. ${resourceType}.main or .${nameWords.filter((w) => !overlap.includes(w)).join("_") || "main"} reads better at the call site.`,
          b.line,
        ));
      }
    }

    // `this` and numeric suffixes, both of which break under for_each.
    if (/_\d+$/.test(name)) {
      findings.push(f(
        "TF-NAME-NUMBERED", "medium", "reliability",
        `"${name}" ends in a number, which suggests copies that should be one resource`,
        addr,
        "Hand-numbered resources are the shape that becomes a count or for_each refactor later, and that refactor moves every resource in state. Doing it at three is cheap; doing it at thirty is a migration.",
        "Use for_each with a map keyed by something meaningful. for_each keys survive additions and removals in a way count indices do not.",
        b.line,
      ));
    }

    const key = `${b.type}.${resourceType ?? ""}.${name}`;
    const prev = seen.get(key);
    if (prev !== undefined) {
      findings.push(f(
        "TF-NAME-DUPLICATE", "critical", "validity",
        `Duplicate: ${addr} is declared twice`,
        addr,
        `Also at line ${prev}. Terraform rejects duplicate addresses, and when the two are in different files the error names both and neither looks wrong on its own.`,
        "Rename one, or remove it if it is a copy-paste leftover.",
        b.line,
      ));
    }
    seen.set(key, b.line);
  });

  if (checked === 0) {
    return {
      verdict: bad("Nothing named to check", "No resource, data, module, variable or output blocks found."),
      findings: [],
    };
  }

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  return {
    verdict: blocking === 0
      ? ok(`${checked} name${checked === 1 ? "" : "s"} checked`, findings.length === 0 ? "All consistent." : "Nothing that breaks a reference.")
      : bad(`${blocking} name${blocking === 1 ? "" : "s"} that will not work`, `${checked} checked.`),
    findings,
    formatted: rows.join("\n") + "\n",
    formattedLabel: "Names",
    formattedApply: false,
  };
}
