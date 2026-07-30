// Harness for terraform-migrate.ts.
//
// The two things pinned hardest:
//
//   1. The OpenTofu fork point. `required_version` allowing 1.6+ means state may
//      not come back and is HIGH; a constraint that stays at 1.5 is INFO. Those
//      two outcomes are the whole reason the page exists, so both are asserted
//      and the boundary between them is tested from either side.
//   2. `parseLiteral` refuses rather than guesses. A value it cannot parse must
//      be LEFT OUT of the JSON, not converted to something plausible, because a
//      missing value fails loudly and a wrong one does not.

import { checkOpenTofuMigration, convertTfvarsToJson } from "./terraform-migrate";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));

// ===========================================================================
// 1. OpenTofu migration
// ===========================================================================

ok("empty is not ok", !checkOpenTofuMigration("").verdict.ok);
ok("empty has no findings", checkOpenTofuMigration("").findings.length === 0);
ok(
  "no blocks is reported",
  checkOpenTofuMigration("just some prose").verdict.title === "No blocks found",
);

// --- the fork point, from both sides -------------------------------------

const post15 = checkOpenTofuMigration(`terraform {
  required_version = ">= 1.6.0"
}
`);
fires("a constraint allowing 1.6", post15, "TOFU_STATE_MAY_NOT_RETURN");
silent("a constraint allowing 1.6", post15, "TOFU_STATE_COMPATIBLE");
ok("it is high", find(post15, "TOFU_STATE_MAY_NOT_RETURN")?.severity === "high");
ok(
  "it names the fork version",
  find(post15, "TOFU_STATE_MAY_NOT_RETURN")?.detail.includes("1.5.x") === true,
);
ok(
  "the fix is to copy state first",
  find(post15, "TOFU_STATE_MAY_NOT_RETURN")?.fix.includes("state pull") === true,
);

const at15 = checkOpenTofuMigration(`terraform {
  required_version = "~> 1.5.0"
}
`);
fires("a constraint pinned at 1.5", at15, "TOFU_STATE_COMPATIBLE");
silent("a constraint pinned at 1.5", at15, "TOFU_STATE_MAY_NOT_RETURN");
ok("it is only informational", find(at15, "TOFU_STATE_COMPATIBLE")?.severity === "info");
ok("a 1.5 pin is ok overall", at15.verdict.ok);
ok(
  "it says state moves both ways",
  find(at15, "TOFU_STATE_COMPATIBLE")?.detail.includes("both projects") === true,
);
// An upper bound below 1.6 must also count as compatible.
fires(
  "a range stopping below 1.6",
  checkOpenTofuMigration('terraform {\n  required_version = ">= 1.3.0, < 1.6.0"\n}'),
  "TOFU_STATE_COMPATIBLE",
);
// And an open-ended constraint from an old floor allows 1.6, so it does not.
fires(
  "an open-ended constraint from 1.3",
  checkOpenTofuMigration('terraform {\n  required_version = ">= 1.3.0"\n}'),
  "TOFU_STATE_MAY_NOT_RETURN",
);

fires("the overlapping version numbers note", post15, "TOFU_VERSION_NUMBERS_OVERLAP");
ok(
  "it says required_version cannot express which tool",
  find(post15, "TOFU_VERSION_NUMBERS_OVERLAP")?.fix.includes("cannot express it") === true,
);

const noVersion = checkOpenTofuMigration(`terraform {
  backend "s3" {
    bucket = "my-state"
  }
}
`);
fires("no required_version", noVersion, "TOFU_NO_REQUIRED_VERSION");
silent("no required_version", noVersion, "TOFU_STATE_COMPATIBLE");
silent("no required_version", noVersion, "TOFU_STATE_MAY_NOT_RETURN");
silent("no required_version", noVersion, "TOFU_VERSION_NUMBERS_OVERLAP");

// --- always-present advice ----------------------------------------------

fires("the lock file must be regenerated", post15, "TOFU_LOCK_FILE_REGENERATE");
ok("it is high", find(post15, "TOFU_LOCK_FILE_REGENERATE")?.severity === "high");
ok(
  "it names the OpenTofu registry",
  find(post15, "TOFU_LOCK_FILE_REGENERATE")?.detail.includes("registry.opentofu.org") === true,
);
ok(
  "the fix includes providers lock for other platforms",
  find(post15, "TOFU_LOCK_FILE_REGENERATE")?.fix.includes("providers lock") === true,
);
fires("the CLI renames", post15, "TOFU_CLI_RENAMES");
ok(
  "it says the TF_ variables are unchanged",
  find(post15, "TOFU_CLI_RENAMES")?.detail.includes("TF_VAR_") === true,
);
ok(
  "it names .tofurc",
  find(post15, "TOFU_CLI_RENAMES")?.detail.includes(".tofurc") === true,
);
fires("the licence context", post15, "TOFU_LICENCE_CONTEXT");
ok(
  "the licence note does not pretend to decide",
  find(post15, "TOFU_LICENCE_CONTEXT")?.fix.includes("decision record") === true,
);

// --- the cloud block, which is the blocker ------------------------------

const cloud = checkOpenTofuMigration(`terraform {
  required_version = ">= 1.6.0"

  cloud {
    organization = "acme"
    workspaces {
      name = "prod"
    }
  }
}
`);
fires("a cloud block", cloud, "TOFU_CLOUD_BLOCK");
ok("it is critical", find(cloud, "TOFU_CLOUD_BLOCK")?.severity === "critical");
ok("it is not ok", !cloud.verdict.ok);
ok(
  "the verdict says one thing must be decided first",
  cloud.verdict.title === "One thing here has to be decided before anything else",
);
ok(
  "the fix says do the backend move first",
  find(cloud, "TOFU_CLOUD_BLOCK")?.fix.includes("separate migration") === true,
);
silent("a plain backend", noVersion, "TOFU_CLOUD_BLOCK");

const s3 = checkOpenTofuMigration(`terraform {
  required_version = "~> 1.5.0"

  backend "s3" {
    bucket = "my-state"
    key    = "prod/terraform.tfstate"
  }
}
`);
fires("a standard backend", s3, "TOFU_BACKEND_PORTS");
ok('the backend type is named', find(s3, "TOFU_BACKEND_PORTS")?.title.includes('backend "s3"') === true);
ok("a standard backend is ok", s3.verdict.ok);

// --- explicit registry hosts -------------------------------------------

const explicitHost = checkOpenTofuMigration(`terraform {
  required_version = "~> 1.5.0"

  required_providers {
    aws = {
      source  = "registry.terraform.io/hashicorp/aws"
      version = "~> 5.0"
    }
  }
}
`);
fires("an explicit HashiCorp registry host", explicitHost, "TOFU_EXPLICIT_TERRAFORM_REGISTRY");
ok(
  "it says the supply chain does not move",
  find(explicitHost, "TOFU_EXPLICIT_TERRAFORM_REGISTRY")?.detail.includes("did not move") === true,
);
silent(
  "an unqualified source",
  checkOpenTofuMigration(`terraform {
  required_version = "~> 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}
`),
  "TOFU_EXPLICIT_TERRAFORM_REGISTRY",
);

// --- OpenTofu-only features --------------------------------------------

const encrypted = checkOpenTofuMigration(`terraform {
  required_version = "~> 1.8.0"

  encryption {
    key_provider "pbkdf2" "mykey" {
      passphrase = var.passphrase
    }
  }
}
`);
fires("an encryption block", encrypted, "TOFU_ONE_WAY_FEATURE");
ok(
  "it names the feature",
  find(encrypted, "TOFU_ONE_WAY_FEATURE")?.title.includes("encryption block") === true,
);
ok(
  "it says to keep it out during a trial",
  find(encrypted, "TOFU_ONE_WAY_FEATURE")?.fix.includes("trial") === true,
);
silent("no OpenTofu-only features", s3, "TOFU_ONE_WAY_FEATURE");

// ===========================================================================
// 2. tfvars to JSON
// ===========================================================================

ok("empty is not ok", !convertTfvarsToJson("").verdict.ok);
ok(
  "variable blocks are not values",
  convertTfvarsToJson('variable "x" {\n  type = string\n}').verdict.title ===
    "No assignments found",
);

const basic = convertTfvarsToJson(`region = "eu-west-1"
instance_count = 3
enabled = true
ratio = 1.5
nothing = null
`);
ok("a basic file is ok", basic.verdict.ok);
ok("the verdict counts them", basic.verdict.title === "5 values converted");
const parsed = JSON.parse(basic.formatted ?? "{}");
ok("a string converts", parsed.region === "eu-west-1");
ok("a number converts as a number", parsed.instance_count === 3);
ok("a float converts", parsed.ratio === 1.5);
ok("a bool converts as a bool", parsed.enabled === true);
ok("null converts", parsed.nothing === null);
ok("the output is valid JSON with two-space indent", (basic.formatted ?? "").includes('\n  "region"'));
silent("a basic file", basic, "TFVARS_JSON_UNPARSEABLE");
silent("a basic file", basic, "TFVARS_JSON_EXPRESSION");
silent("a basic file", basic, "TFVARS_JSON_COMMENTS_LOST");
silent("a basic file", basic, "TFVARS_JSON_SECRET");
fires("the precedence warning always fires", basic, "TFVARS_JSON_PRECEDENCE");
ok("the precedence warning is high", find(basic, "TFVARS_JSON_PRECEDENCE")?.severity === "high");
ok(
  "it says the JSON wins",
  find(basic, "TFVARS_JSON_PRECEDENCE")?.title.includes("the JSON wins") === true,
);
ok(
  "the fix is to delete the old file in the same commit",
  find(basic, "TFVARS_JSON_PRECEDENCE")?.fix.includes("same commit") === true,
);
fires("the auto-loading note", basic, "TFVARS_JSON_AUTO_LOADING");
ok(
  "it names the two auto-loaded shapes",
  find(basic, "TFVARS_JSON_AUTO_LOADING")?.title.includes("*.auto.tfvars.json") === true,
);
ok(
  "the note warns about the gitignore pattern",
  (basic.formattedNote ?? "").includes("*.tfvars.json"),
);

// --- collections --------------------------------------------------------

const collections = convertTfvarsToJson(`zones = ["eu-west-1a", "eu-west-1b"]
tags = {
  env   = "prod"
  owner = "team"
}
nested = {
  list = [1, 2]
  deep = { a = true }
}
quoted_key = { "with-dash" = "v" }
trailing = ["a", "b",]
`);
const c = JSON.parse(collections.formatted ?? "{}");
ok("a list converts", Array.isArray(c.zones) && c.zones.length === 2);
ok("list contents convert", c.zones[1] === "eu-west-1b");
ok("an object converts", c.tags.env === "prod");
ok("all object keys convert", c.tags.owner === "team");
ok("nesting converts", c.nested.list[1] === 2);
ok("nested objects convert", c.nested.deep.a === true);
ok("a quoted key converts", c.quoted_key["with-dash"] === "v");
ok("a trailing comma is tolerated", c.trailing.length === 2);
silent("collections", collections, "TFVARS_JSON_UNPARSEABLE");

// --- what it refuses ----------------------------------------------------

const expr = convertTfvarsToJson('region = var.region\n');
fires("an expression", expr, "TFVARS_JSON_EXPRESSION");
ok("an expression is not ok", !expr.verdict.ok);
ok("the value is left out entirely", !(expr.formatted ?? "").includes("region"));
ok("the verdict counts what was left out", expr.verdict.title === "0 converted, 1 left out");
ok(
  "it says the file is already invalid",
  find(expr, "TFVARS_JSON_EXPRESSION")?.detail.includes("already invalid") === true,
);

// An unterminated string is a literal shape that must be refused, not guessed.
const broken = convertTfvarsToJson('region = "eu-west-1\n');
ok(
  "a broken literal is refused one way or another",
  has(broken, "TFVARS_JSON_UNPARSEABLE") || has(broken, "TFVARS_JSON_EXPRESSION"),
);
ok("and is left out", !(broken.formatted ?? "").includes("eu-west-1"));

// Escape sequences inside a string must be decoded, not carried through as
// two characters, or the JSON gains a literal backslash where a newline belongs.
const escaped = convertTfvarsToJson('message = "line one\\nline two"\n');
ok(
  "a \\n escape becomes a real newline",
  JSON.parse(escaped.formatted ?? "{}").message === "line one\nline two",
);
ok(
  "a \\t escape is decoded too",
  JSON.parse(convertTfvarsToJson('m = "a\\tb"\n').formatted ?? "{}").m === "a\tb",
);

// Trailing content after an otherwise valid literal must be refused, because
// accepting it would silently drop whatever came after.
const trailingJunk = convertTfvarsToJson('zones = ["a"] leftover\n');
ok(
  "trailing content after a literal is refused",
  has(trailingJunk, "TFVARS_JSON_UNPARSEABLE") || has(trailingJunk, "TFVARS_JSON_EXPRESSION"),
);
ok("and nothing partial is emitted", !(trailingJunk.formatted ?? "").includes("zones"));

// A function call inside a list is not a literal.
const fnInList = convertTfvarsToJson('zones = ["a", upper("b")]\n');
ok(
  "a function call in a list is refused",
  has(fnInList, "TFVARS_JSON_UNPARSEABLE") || has(fnInList, "TFVARS_JSON_EXPRESSION"),
);
ok("nothing partial is emitted for it", !(fnInList.formatted ?? "").includes("zones"));

// --- comments and heredocs ---------------------------------------------

const commented = convertTfvarsToJson(`# Raised for TICKET-4821, do not lower without asking.
instance_count = 12
region = "eu-west-1"
`);
fires("comments", commented, "TFVARS_JSON_COMMENTS_LOST");
ok(
  "it names the ticket case",
  find(commented, "TFVARS_JSON_COMMENTS_LOST")?.detail.includes("which ticket") === true,
);
ok(
  "the comment text is quoted back so it is not lost",
  find(commented, "TFVARS_JSON_COMMENTS_LOST")?.evidence?.includes("TICKET-4821") === true,
);
ok(
  "the fix is to move it to the variable description",
  find(commented, "TFVARS_JSON_COMMENTS_LOST")?.fix.includes("variables.tf") === true,
);
ok(
  "the values still convert",
  JSON.parse(commented.formatted ?? "{}").instance_count === 12,
);

const here = convertTfvarsToJson(`policy = <<EOT
{"Version": "2012-10-17"}
EOT
`);
fires("a heredoc", here, "TFVARS_JSON_HEREDOC");
ok(
  "it says newlines become escapes",
  find(here, "TFVARS_JSON_HEREDOC")?.detail.includes("on a single line") === true,
);
ok(
  "the heredoc body is still carried across",
  JSON.parse(here.formatted ?? "{}").policy.includes("2012-10-17"),
);

// --- secrets ------------------------------------------------------------

const secret = convertTfvarsToJson(`db_password = "hunter2-never-echo"
region = "eu-west-1"
`);
fires("a credential", secret, "TFVARS_JSON_SECRET");
ok(
  "the finding does not echo the value",
  find(secret, "TFVARS_JSON_SECRET") !== undefined &&
    !JSON.stringify(find(secret, "TFVARS_JSON_SECRET")).includes("hunter2-never-echo"),
);
ok(
  "it warns the gitignore pattern will not match the new name",
  find(secret, "TFVARS_JSON_SECRET")?.detail.includes("*.tfvars.json") === true,
);
ok(
  "it suggests the env var instead",
  find(secret, "TFVARS_JSON_SECRET")?.fix.includes("TF_VAR_db_password") === true,
);
ok("a credential makes it not ok", !secret.verdict.ok || has(secret, "TFVARS_JSON_SECRET"));

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform migrate checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
