// Four tools that write Terraform for you, or check what you wrote.
//
//   generateTerraformOutputs  - outputs.tf from resource blocks. The finding
//                               that matters: an output is NOT sensitive by
//                               default, so an output of a password prints it.
//   generateRemoteStateSource - terraform_remote_state from a backend block,
//                               with the reason to prefer almost anything else:
//                               reading remote state means read access to the
//                               whole state file, secrets included.
//   generateProviderBlocks    - required_providers and provider blocks from the
//                               resource types in use. The trap is that omitting
//                               `source` makes Terraform assume hashicorp/, and
//                               docker, kubectl, mysql and several others are
//                               not HashiCorp providers.
//   checkTerraformGitignore   - the one file where a well-meaning pattern does
//                               real damage: .terraform* swallows
//                               .terraform.lock.hcl, which must be committed.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseHcl, attr, str, child, descendants, type HclBlock } from "./hcl";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const SENSITIVE_ATTR =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

// ---------------------------------------------------------------------------
// 1. outputs.tf
// ---------------------------------------------------------------------------

/** Attributes worth exporting, by resource type prefix. `id` is universal. */
const USEFUL_ATTRS: Record<string, string[]> = {
  aws_s3_bucket: ["id", "arn", "bucket_regional_domain_name"],
  aws_instance: ["id", "private_ip", "public_ip"],
  aws_vpc: ["id", "cidr_block"],
  aws_subnet: ["id", "cidr_block", "availability_zone"],
  aws_security_group: ["id", "arn"],
  aws_iam_role: ["name", "arn"],
  aws_db_instance: ["id", "endpoint", "port"],
  aws_lambda_function: ["arn", "function_name", "invoke_arn"],
  aws_lb: ["arn", "dns_name", "zone_id"],
  aws_eks_cluster: ["name", "endpoint", "certificate_authority"],
  aws_ecr_repository: ["repository_url", "arn"],
  aws_sqs_queue: ["id", "arn"],
  aws_sns_topic: ["arn"],
  aws_dynamodb_table: ["name", "arn", "stream_arn"],
  aws_kms_key: ["key_id", "arn"],
  aws_route53_zone: ["zone_id", "name_servers"],
  google_storage_bucket: ["name", "url"],
  google_compute_instance: ["id", "network_interface"],
  azurerm_resource_group: ["id", "name", "location"],
  azurerm_storage_account: ["id", "primary_blob_endpoint"],
  kubernetes_namespace: ["id"],
};

export const generateTerraformOutputs = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("generate", "Paste the resource blocks you want outputs for.");
  }

  const blocks = parseHcl(src);
  const resources: HclBlock[] = [];
  const modules: HclBlock[] = [];
  for (const top of blocks) {
    if (top.type === "resource") resources.push(top);
    if (top.type === "module") modules.push(top);
    resources.push(...descendants(top, "resource").filter((b) => b !== top));
    modules.push(...descendants(top, "module").filter((b) => b !== top));
  }

  if (resources.length === 0 && modules.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No resource or module blocks found",
        detail:
          "Outputs are generated from what a module creates. A variable block is an input, not an output.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];

  for (const r of resources) {
    const type = r.labels[0] ?? "";
    const name = r.labels[1] ?? "";
    const address = `${type}.${name}`;
    const expanded = attr(r, "count") !== undefined || attr(r, "for_each") !== undefined;
    const forEach = attr(r, "for_each") !== undefined;

    // A sensitive-looking argument means the resource is likely to expose one.
    const sensitiveArgs = Object.keys(r.attrs).filter((k) => SENSITIVE_ATTR.test(k));

    const attrs = USEFUL_ATTRS[type] ?? ["id"];
    for (const a of attrs) {
      const outName = `${name}_${a}`;
      const value = expanded
        ? forEach
          ? `{ for k, v in ${address} : k => v.${a} }`
          : `${address}[*].${a}`
        : `${address}.${a}`;
      out.push(
        `output "${outName}" {`,
        `  description = "TODO: what this is for."`,
        `  value       = ${value}`,
        `}`,
        ``,
      );
    }

    if (sensitiveArgs.length > 0) {
      add({
        id: "TF_OUT_SENSITIVE_SOURCE",
        severity: "critical",
        lens: "security",
        title: `${address} takes ${sensitiveArgs.join(", ")}, so any output derived from it needs sensitive = true`,
        resource: address,
        line: r.line,
        detail:
          "An output is not sensitive by default. Terraform prints its value at the end of every apply, terraform output shows it, and CI logs keep it. Where the value came from something already marked sensitive, Terraform refuses the output entirely rather than printing it, which is the good case; where it did not, it just prints.",
        fix:
          "Add sensitive = true to any output carrying one of these, and do not output them at all if a consumer can read the value from the source instead.",
        evidence: buildExcerpt(src, r.line),
      });
    }

    if (expanded) {
      add({
        id: "TF_OUT_EXPANDED_RESOURCE",
        severity: "medium",
        lens: "validity",
        title: `${address} is expanded by ${forEach ? "for_each" : "count"}, so a bare reference is not a single value`,
        resource: address,
        line: r.line,
        detail: forEach
          ? "With for_each the resource is a map, so ${address}.id does not exist. A for expression over it keeps the keys, which is almost always what a consumer wants."
          : "With count the resource is a list, so a splat is needed. The list order follows the count index, which shifts when the collection changes in the middle.",
        fix: forEach
          ? `The generated output uses { for k, v in ${address} : k => v.id }, which preserves the keys.`
          : `The generated output uses ${address}[*].id. Prefer for_each if these values are used as identifiers anywhere.`,
      });
    }
  }

  for (const m of modules) {
    const name = m.labels[0] ?? "";
    out.push(
      `# A module's outputs are not visible above it automatically.`,
      `output "${name}_TODO" {`,
      `  description = "TODO: re-export whichever module.${name} output is needed here."`,
      `  value       = module.${name}.TODO`,
      `}`,
      ``,
    );
  }

  if (modules.length > 0) {
    add({
      id: "TF_OUT_MODULE_REEXPORT",
      severity: "medium",
      lens: "reliability",
      title: `${modules.length} module call${
        modules.length === 1 ? "" : "s"
      }: outputs do not travel upwards on their own`,
      resource: modules.map((m) => `module.${m.labels[0]}`).join(", "),
      detail:
        "A module's output is visible to whatever called it and no further. Three levels of nesting means the same value declared as an output three times, which is tedious and is the design: a module boundary is meant to be deliberate.",
      fix:
        "Re-export what the caller actually needs at each level. Resist exporting everything, because every output is part of the module's contract and cannot be removed without a breaking change.",
    });
  }

  const undocumented = out.filter((l) => l.includes("TODO: what this is for")).length;
  if (undocumented > 0) {
    add({
      id: "TF_OUT_DESCRIPTION_TODO",
      severity: "low",
      lens: "reliability",
      title: `${undocumented} description${undocumented === 1 ? "" : "s"} to fill in`,
      resource: "outputs",
      detail:
        "The description is what terraform-docs publishes, so it is the module's documentation whether or not anybody writes it. An empty one produces a table of names with a blank column.",
      fix: "Say what the value is for, not what it is. \"Pass to the app's DATABASE_URL\" beats \"the endpoint\".",
    });
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${resources.length} resource${resources.length === 1 ? "" : "s"}, ${
        out.filter((l) => l.startsWith("output ")).length
      } output${out.filter((l) => l.startsWith("output ")).length === 1 ? "" : "s"}`,
      detail:
        "Delete what nobody needs. Every output is part of the module's public contract, so a short list is a feature.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "outputs.tf",
    formattedNote:
      "Nothing here is marked sensitive. Add sensitive = true wherever the value is one.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. terraform_remote_state
// ---------------------------------------------------------------------------

export const generateRemoteStateSource = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "Paste the producing configuration's terraform block, including its backend.",
    );
  }

  const blocks = parseHcl(src);
  let backend: HclBlock | undefined;
  let cloud = false;
  for (const top of blocks) {
    const tfBlocks = top.type === "terraform" ? [top] : descendants(top, "terraform");
    for (const tf of tfBlocks) {
      backend ??= child(tf, "backend");
      if (child(tf, "cloud") !== undefined) cloud = true;
    }
    if (top.type === "backend") backend ??= top;
  }

  if (backend === undefined && !cloud) {
    return {
      verdict: {
        ok: false,
        title: "No backend or cloud block found",
        detail:
          "A terraform_remote_state data source mirrors the producing configuration's backend, so it needs that block to copy from.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  add({
    id: "TF_REMOTE_STATE_READS_EVERYTHING",
    severity: "critical",
    lens: "security",
    title: "Reading remote state grants read access to the whole state file, not to its outputs",
    resource: "terraform_remote_state",
    detail:
      "There is no way to expose only some outputs. The consumer downloads and parses the entire state, which holds the resolved value of every attribute in the producing configuration: generated passwords, private keys, tokens. So every configuration that reads this state can read all of its secrets, whether or not it uses them.",
    fix:
      "Publish the specific values instead: write them to SSM Parameter Store, Secrets Manager or an equivalent and read them with a normal data source. The consumer then gets exactly what it needs and the state stays private.",
  });

  if (cloud && backend === undefined) {
    add({
      id: "TF_REMOTE_STATE_CLOUD",
      severity: "info",
      lens: "validity",
      title: "The producer uses a cloud block, so the data source needs backend = \"remote\"",
      resource: "cloud",
      detail:
        "The cloud block is the HCP Terraform integration, and the matching data source backend name is remote, with an organization and a workspace rather than a bucket and a key.",
      fix:
        "Prefer the tfe_outputs data source with HCP Terraform: it reads only the outputs, which avoids the whole-state problem above.",
    });

    return {
      verdict: {
        ok: false,
        title: "HCP Terraform workspace",
        detail: "Use tfe_outputs rather than terraform_remote_state where you can.",
      },
      findings,
      formatted: `data "terraform_remote_state" "producer" {
  backend = "remote"

  config = {
    organization = "YOUR_ORG"
    workspaces = {
      name = "YOUR_WORKSPACE"
    }
  }
}

# Then reference an output:
#   data.terraform_remote_state.producer.outputs.vpc_id`,
      formattedLabel: "Data source",
      formattedNote: "tfe_outputs reads only the outputs and is the better choice here.",
      formattedApply: false,
    };
  }

  const type = backend!.labels[0] ?? "local";
  const config: string[] = [];
  for (const [k, v] of Object.entries(backend!.attrs)) {
    if (SENSITIVE_ATTR.test(k)) {
      config.push(`    ${k} = "(set this yourself, not copied here)"`);
      continue;
    }
    config.push(`    ${k} = ${v.raw}`);
  }

  if (type === "local") {
    add({
      id: "TF_REMOTE_STATE_LOCAL",
      severity: "high",
      lens: "reliability",
      title: "A local backend can be read this way and only on the same machine",
      resource: "backend local",
      detail:
        "The path is resolved relative to wherever the consumer runs, so it works on the laptop that has both directories and nowhere else. In CI the file does not exist and the data source fails with a path error.",
      fix: "Move the producer to a shared backend before anything depends on its outputs.",
    });
  }

  // `str()` returns undefined for an interpolated value, so the raw text is
  // what has to be inspected here: a key already containing an interpolation
  // means workspaces are being handled and the warning would be noise.
  const keyIsTemplated = attr(backend!, "key")?.raw.includes("${") === true;
  if (type === "s3" && backend!.attrs.workspace_key_prefix === undefined && !keyIsTemplated) {
    add({
      id: "TF_REMOTE_STATE_WORKSPACE",
      severity: "medium",
      lens: "reliability",
      title: "Nothing here selects a workspace, so the default workspace is read",
      resource: "workspace",
      detail:
        "If the producer uses workspaces, its non-default state lives under env:/NAME/ in the bucket. A data source without a workspace argument reads the default one, succeeds, and returns the wrong environment's outputs. Nothing reports a mismatch.",
      fix:
        'Add workspace = terraform.workspace to the data source when the producer and consumer share a workspace naming scheme.',
    });
  }

  add({
    id: "TF_REMOTE_STATE_ONLY_OUTPUTS",
    severity: "info",
    lens: "validity",
    title: "Only declared outputs are readable, not resource attributes",
    resource: "outputs",
    detail:
      "The data source exposes state.outputs and nothing else, so the producer has to declare an output for every value a consumer needs. Referencing something that was never output gives an error about an unsupported attribute, which does not say the producer is missing a declaration.",
    fix: "Add the output to the producing configuration and apply it there first.",
  });

  add({
    id: "TF_REMOTE_STATE_PLAN_TIME_COUPLING",
    severity: "medium",
    lens: "reliability",
    title: "This is read at plan time, so the producer must have been applied first",
    resource: "ordering",
    detail:
      "Nothing enforces the order. A consumer planned before the producer's first apply reads an empty or missing state and fails, and a consumer planned after the producer removed an output fails too. The dependency is real and invisible to both configurations.",
    fix:
      "Write the ordering down where the pipelines live, and treat any output another configuration reads as a public interface that needs a deprecation period.",
  });

  return {
    verdict: {
      ok: false,
      title: `backend "${type}" mirrored`,
      detail:
        "Read the first finding before using this. There is usually a better way to pass a handful of values between configurations.",
    },
    findings,
    formatted: `data "terraform_remote_state" "producer" {
  backend = "${type}"

  config = {
${config.join("\n")}
  }
}

# Then reference an output:
#   data.terraform_remote_state.producer.outputs.YOUR_OUTPUT`,
    formattedLabel: "Data source",
    formattedNote:
      "Any credential-looking value in the backend was not copied. Supply it the same way the producer does.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. provider blocks
// ---------------------------------------------------------------------------

/**
 * Resource type prefix to registry source. The entries that matter are the ones
 * that are NOT hashicorp/, because omitting `source` makes Terraform look for
 * hashicorp/<prefix>, and for several of these that either does not exist or is
 * an abandoned namesake.
 */
const PROVIDER_SOURCE: Record<string, string> = {
  aws: "hashicorp/aws",
  azurerm: "hashicorp/azurerm",
  azuread: "hashicorp/azuread",
  google: "hashicorp/google",
  "google-beta": "hashicorp/google-beta",
  kubernetes: "hashicorp/kubernetes",
  helm: "hashicorp/helm",
  random: "hashicorp/random",
  null: "hashicorp/null",
  tls: "hashicorp/tls",
  local: "hashicorp/local",
  time: "hashicorp/time",
  external: "hashicorp/external",
  archive: "hashicorp/archive",
  vault: "hashicorp/vault",
  consul: "hashicorp/consul",
  nomad: "hashicorp/nomad",
  dns: "hashicorp/dns",
  http: "hashicorp/http",
  tfe: "hashicorp/tfe",
  // Not HashiCorp. These are the ones that break without an explicit source.
  docker: "kreuzwerker/docker",
  kubectl: "gavinbunney/kubectl",
  cloudflare: "cloudflare/cloudflare",
  datadog: "DataDog/datadog",
  github: "integrations/github",
  gitlab: "gitlabhq/gitlab",
  oci: "oracle/oci",
  postgresql: "cyrilgdn/postgresql",
  mysql: "petoju/mysql",
  mongodbatlas: "mongodb/mongodbatlas",
  snowflake: "snowflakedb/snowflake",
  grafana: "grafana/grafana",
  newrelic: "newrelic/newrelic",
  pagerduty: "PagerDuty/pagerduty",
  auth0: "auth0/auth0",
  okta: "okta/okta",
  sops: "carlpett/sops",
  minio: "aminueza/minio",
};

const REGIONAL = new Set(["aws", "google", "azurerm", "oci"]);

export const generateProviderBlocks = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("generate", "Paste configuration that uses resources or data sources.");
  }

  const blocks = parseHcl(src);
  const used = new Set<string>();
  const unknown = new Set<string>();
  const aliases = new Map<string, Set<string>>();
  const providerBlocksInside: HclBlock[] = [];

  const visit = (b: HclBlock) => {
    if (b.type === "resource" || b.type === "data") {
      const type = b.labels[0] ?? "";
      const prefix = type.split("_")[0] ?? "";
      if (prefix !== "" && type.includes("_")) {
        if (PROVIDER_SOURCE[prefix] !== undefined) used.add(prefix);
        else unknown.add(prefix);
      }
      // `provider = aws.eu_west` names an alias.
      const p = attr(b, "provider")?.raw.trim();
      const m = /^([a-z0-9_-]+)\.([a-z0-9_-]+)$/.exec(p ?? "");
      if (m) {
        used.add(m[1]!);
        (aliases.get(m[1]!) ?? aliases.set(m[1]!, new Set()).get(m[1]!)!).add(m[2]!);
      }
    }
    if (b.type === "provider") providerBlocksInside.push(b);
    for (const c of b.blocks) visit(c);
  };
  for (const top of blocks) visit(top);

  if (used.size === 0 && unknown.size === 0) {
    return {
      verdict: {
        ok: false,
        title: "No resources or data sources found",
        detail:
          "The providers are worked out from the resource type prefixes, so there needs to be at least one resource or data block.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const nonHashi = [...used].filter((p) => !PROVIDER_SOURCE[p]!.startsWith("hashicorp/"));
  if (nonHashi.length > 0) {
    add({
      id: "TF_PROVIDER_NOT_HASHICORP",
      severity: "critical",
      lens: "validity",
      title: `${nonHashi.join(", ")} ${nonHashi.length === 1 ? "is" : "are"} not published by HashiCorp, so the source is not optional`,
      resource: nonHashi.join(", "),
      detail:
        "With no source, Terraform assumes registry.terraform.io/hashicorp/NAME. For these that address either does not exist, giving a confusing registry 404, or resolves to an abandoned provider of the same name, which then fails on arguments the real one supports. The docker provider is the usual casualty.",
      fix: `Declare the source explicitly: ${nonHashi
        .map((p) => `${p} = { source = "${PROVIDER_SOURCE[p]}" }`)
        .join(", ")}.`,
    });
  }

  for (const u of unknown) {
    add({
      id: "TF_PROVIDER_UNKNOWN_PREFIX",
      severity: "medium",
      lens: "validity",
      title: `The provider for ${u}_* resources is not one this page recognises`,
      resource: u,
      detail:
        "The prefix does not match a known registry provider. It may be a provider this page has not heard of, or a resource type with a typo, in which case the error at init time is about a missing provider rather than a missing resource type.",
      fix: `Search the registry for ${u} and copy the source line from its documentation.`,
    });
  }

  for (const [p, set] of aliases) {
    add({
      id: "TF_PROVIDER_ALIAS_REQUIRED",
      severity: "high",
      lens: "validity",
      title: `${[...set].map((a) => `${p}.${a}`).join(", ")} referenced, so ${
        set.size === 1 ? "an aliased provider block is" : "aliased provider blocks are"
      } required`,
      resource: p,
      detail:
        "An aliased provider is not implicit. Referencing one that has no matching provider block with that alias fails at validate, and the message names the alias without saying that the block is what is missing.",
      fix: `Add ${[...set]
        .map((a) => `provider "${p}" { alias = "${a}" ... }`)
        .join(" and ")}, and remember that a module using an aliased provider needs it passed explicitly with providers = { ${p} = ${p}.${[...set][0]} }.`,
    });
  }

  if (providerBlocksInside.length > 0) {
    add({
      id: "TF_PROVIDER_BLOCK_PRESENT",
      severity: "info",
      lens: "reliability",
      title: `${providerBlocksInside.length} provider block${
        providerBlocksInside.length === 1 ? " is" : "s are"
      } already here`,
      resource: "provider",
      line: providerBlocksInside[0]!.line,
      detail:
        "If this file is a reusable module, a provider block inside it is an anti-pattern: it stops the caller controlling the region or the credentials, and a module with its own provider cannot be used twice against two accounts.",
      fix:
        "In a module, declare required_providers and let the caller pass the provider. Keep provider blocks in root modules only.",
    });
  }

  const all = [...used].sort();
  const required = all
    .map((p) => `    ${p} = {\n      source  = "${PROVIDER_SOURCE[p]}"\n      version = "~> 1.0"  # TODO: check the current major\n    }`)
    .join("\n");
  const providerBlocks = all
    .map((p) => {
      const extra = REGIONAL.has(p) ? `\n  # region or project goes here` : "";
      const base = `provider "${p}" {${extra}\n}`;
      const alias = [...(aliases.get(p) ?? [])]
        .map((a) => `provider "${p}" {\n  alias = "${a}"${extra}\n}`)
        .join("\n\n");
      return alias === "" ? base : `${base}\n\n${alias}`;
    })
    .join("\n\n");

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${all.length} provider${all.length === 1 ? "" : "s"} in use${
        unknown.size > 0 ? `, ${unknown.size} unrecognised` : ""
      }`,
      detail:
        "Set a real version constraint on each. The placeholder is deliberately wrong so it cannot be committed by accident.",
    },
    findings,
    formatted: `terraform {
  required_version = ">= 1.5.0"

  required_providers {
${required}
  }
}

${providerBlocks}`,
    formattedLabel: "Provider configuration",
    formattedNote:
      "Every source is spelled out, including the HashiCorp ones, so nothing depends on the implicit default.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. .gitignore
// ---------------------------------------------------------------------------

const RECOMMENDED = [
  ".terraform/",
  "*.tfstate",
  "*.tfstate.*",
  "*.tfplan",
  "crash.log",
  "crash.*.log",
  "override.tf",
  "override.tf.json",
  "*_override.tf",
  "*_override.tf.json",
  ".terraformrc",
  "terraform.rc",
];

export const checkTerraformGitignore = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("check", "Paste your .gitignore, or a few lines of it.");
  }

  const lines = src
    .split("\n")
    .map((raw, i) => ({ text: raw.trim(), line: i + 1 }))
    .filter((l) => l.text !== "" && !l.text.startsWith("#"));

  if (lines.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No patterns",
        detail: "Every line is blank or a comment, so nothing is ignored.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const patterns = lines.map((l) => l.text);
  const negations = new Set(
    patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1)),
  );
  const has = (p: string) => patterns.includes(p);

  // --- the one that does real damage ---------------------------------------

  const swallowsLock = lines.find(
    (l) =>
      l.text === ".terraform*" ||
      l.text === ".terraform.lock.hcl" ||
      l.text === "**/.terraform*" ||
      l.text === "*.hcl",
  );
  if (swallowsLock !== undefined && !negations.has(".terraform.lock.hcl")) {
    add({
      id: "TF_GITIGNORE_LOCK_EXCLUDED",
      severity: "critical",
      lens: "reliability",
      title: `${swallowsLock.text} excludes .terraform.lock.hcl, which must be committed`,
      resource: swallowsLock.text,
      line: swallowsLock.line,
      detail:
        "The lock file is the only record of which provider versions were used, and the only thing stopping two people getting different providers from identical configuration. .terraform* is the usual culprit: somebody meant the .terraform directory and the pattern took the lock file with it. Nothing warns you, because a missing lock file just means the next init picks whatever is newest.",
      fix:
        "Use .terraform/ with a trailing slash, which matches the directory and nothing else. Then commit .terraform.lock.hcl.",
    });
  }

  if (!has(".terraform/") && !has("**/.terraform/") && swallowsLock === undefined) {
    add({
      id: "TF_GITIGNORE_NO_TERRAFORM_DIR",
      severity: "medium",
      lens: "cost",
      title: ".terraform/ is not ignored",
      resource: ".terraform/",
      detail:
        "It holds the downloaded provider binaries, which are tens or hundreds of megabytes per provider and per platform. Committing them makes the repository enormous and the binaries are wrong for anybody on a different platform.",
      fix: "Add .terraform/ with the trailing slash.",
    });
  }

  if (!has("*.tfstate") && !has("*.tfstate*")) {
    add({
      id: "TF_GITIGNORE_NO_TFSTATE",
      severity: "critical",
      lens: "security",
      title: "State files are not ignored",
      resource: "*.tfstate",
      detail:
        "A state file holds the resolved value of every attribute, so committing one commits every generated password and private key, permanently, in the history. Even with a remote backend, a terraform state pull or a failed init can leave one in the working directory.",
      fix: "Add *.tfstate and *.tfstate.* .",
    });
  } else if (!has("*.tfstate.*") && !has("*.tfstate*")) {
    add({
      id: "TF_GITIGNORE_NO_TFSTATE_BACKUP",
      severity: "high",
      lens: "security",
      title: "*.tfstate is ignored and the backups are not",
      resource: "*.tfstate.*",
      detail:
        "Terraform writes terraform.tfstate.backup alongside the state, and *.tfstate does not match it. The backup contains the same secrets as the state it copied.",
      fix: "Add *.tfstate.* as well.",
    });
  }

  if (!has("*.tfplan") && !has("*.tfplan*") && !has("plan.out")) {
    add({
      id: "TF_GITIGNORE_NO_TFPLAN",
      severity: "high",
      lens: "security",
      title: "Saved plan files are not ignored",
      resource: "*.tfplan",
      detail:
        "A saved plan carries the values it is about to write, unredacted, which is the same exposure as a state file. It is also how the JSON form gets committed, since people convert a plan to JSON in the same directory.",
      fix: "Add *.tfplan .",
    });
  }

  if (!has("crash.log") && !has("crash.*.log")) {
    add({
      id: "TF_GITIGNORE_NO_CRASH_LOG",
      severity: "medium",
      lens: "security",
      title: "Crash logs are not ignored",
      resource: "crash.log",
      detail:
        "When Terraform panics it writes a crash log containing a stack trace and fragments of whatever it was working on, which can include attribute values. HashiCorp's own recommended ignore file lists these for that reason.",
      fix: "Add crash.log and crash.*.log .",
    });
  }

  // --- the blanket tfvars pattern, which is a real trade-off ---------------

  const blanket = lines.find((l) => l.text === "*.tfvars" || l.text === "*.tfvars.json");
  if (blanket !== undefined) {
    const keepsExample = [...negations].some((n) => n.includes("example") || n.includes("sample"));
    add({
      id: keepsExample ? "TF_GITIGNORE_TFVARS_BLANKET_OK" : "TF_GITIGNORE_TFVARS_BLANKET",
      severity: keepsExample ? "info" : "medium",
      lens: "reliability",
      title: keepsExample
        ? `${blanket.text} with an example kept back is the right shape`
        : `${blanket.text} also hides the example file and any non-secret environment config`,
      resource: blanket.text,
      line: blanket.line,
      detail: keepsExample
        ? "Ignoring every tfvars file and re-including an example is the pattern that works: secrets cannot be committed by accident, and a new contributor still has something to copy."
        : "Ignoring all of them is safe and leaves nobody a starting point, so every new contributor works out the variable list from variables.tf. It also hides prod.tfvars files that contain only region and instance size, which are worth reviewing in a pull request.",
      fix: keepsExample
        ? "Nothing to change."
        : "Keep the blanket ignore and add !terraform.tfvars.example, so there is a committed template with no real values in it.",
    });
  } else if (!patterns.some((p) => p.includes("tfvars"))) {
    add({
      id: "TF_GITIGNORE_NO_TFVARS",
      severity: "high",
      lens: "security",
      title: "No tfvars pattern at all",
      resource: "*.tfvars",
      detail:
        "A tfvars file is where people put the values they do not want in the configuration, which in practice means credentials. With nothing ignored, the first one committed is committed forever.",
      fix:
        "Add *.tfvars and *.tfvars.json, then !terraform.tfvars.example so there is still a template.",
    });
  }

  if (!patterns.some((p) => p.includes("override.tf"))) {
    add({
      id: "TF_GITIGNORE_NO_OVERRIDE",
      severity: "low",
      lens: "reliability",
      title: "override.tf files are not ignored",
      resource: "override.tf",
      detail:
        "Terraform merges override.tf and *_override.tf over the rest of the configuration, which makes them a local experimentation mechanism. Committed, they silently change the configuration for everybody and are easy to miss when reading a diff.",
      fix: "Add override.tf, override.tf.json, *_override.tf and *_override.tf.json .",
    });
  }

  const missing = RECOMMENDED.filter((p) => !patterns.includes(p));
  const suggested = [
    "# Provider binaries and working directory",
    ".terraform/",
    "",
    "# State, and its backups. Both hold every secret in plaintext.",
    "*.tfstate",
    "*.tfstate.*",
    "",
    "# Saved plans. Also unredacted.",
    "*.tfplan",
    "",
    "# Crash logs can contain attribute values.",
    "crash.log",
    "crash.*.log",
    "",
    "# Variable files, with a committed template kept back.",
    "*.tfvars",
    "*.tfvars.json",
    "!terraform.tfvars.example",
    "",
    "# Local overrides, which silently change the configuration.",
    "override.tf",
    "override.tf.json",
    "*_override.tf",
    "*_override.tf.json",
    "",
    "# CLI configuration, which can hold credentials.",
    ".terraformrc",
    "terraform.rc",
    "",
    "# NOT ignored, deliberately: .terraform.lock.hcl is committed.",
  ].join("\n");

  const bad = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  return {
    verdict: {
      ok: bad.length === 0,
      title:
        bad.length === 0
          ? `${patterns.length} pattern${patterns.length === 1 ? "" : "s"}, nothing dangerous`
          : `${bad.length} problem${bad.length === 1 ? "" : "s"} worth fixing before the next commit`,
      detail:
        missing.length === 0
          ? "Every recommended pattern is present."
          : `${missing.length} recommended pattern${missing.length === 1 ? " is" : "s are"} absent. The replacement below is a complete file.`,
    },
    findings,
    formatted: suggested,
    formattedLabel: "Recommended .gitignore",
    formattedNote:
      "The last line is the point: .terraform.lock.hcl is deliberately absent from this file.",
    formattedApply: true,
  };
};
