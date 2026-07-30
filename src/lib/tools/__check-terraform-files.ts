// Harness for terraform-files.ts.
//
// The load-bearing assertions:
//
//   1. `zh:` versus `h1:` hashes. A lock file with only h1 entries is the one
//      that fails on another OS, and getting these two the wrong way round
//      would give exactly inverted advice, so both directions are pinned.
//   2. A required variable with no value is CRITICAL, because it prompts rather
//      than failing. A variable with a default in the same file must be silent.
//   3. `readTopLevelAttrs` must not pick up assignments inside blocks. That is
//      what separates a tfvars entry from an argument, and if it leaked, every
//      argument in variables.tf would be reported as an undeclared variable.
//   4. No credential value is ever echoed, in any of the four tools.

import {
  viewLockFile,
  checkVariables,
  convertTfvarsToEnv,
  checkTerraformDeprecations,
  readTopLevelAttrs,
} from "./terraform-files";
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
// 0. The top-level attribute reader
// ===========================================================================

const simple = readTopLevelAttrs(`# a comment
region = "eu-west-1"
instance_count = 3
enabled = true
`);
ok("three assignments read", simple.length === 3);
ok("a string is a string", simple[0]?.shape === "string");
ok("a number is a number", simple[1]?.shape === "number");
ok("a bool is a bool", simple[2]?.shape === "bool");
ok("line numbers are right", simple[0]?.line === 2);

const multiline = readTopLevelAttrs(`tags = {
  env   = "prod"
  owner = "team"
}
zones = [
  "eu-west-1a",
  "eu-west-1b",
]
`);
ok("a multi-line object is one attribute", multiline.length === 2);
ok("the object is an object", multiline[0]?.shape === "object");
ok("the list is a list", multiline[1]?.shape === "list");
ok("the object body is captured", multiline[0]?.raw.includes('owner = "team"') === true);

const heredoc = readTopLevelAttrs(`policy = <<EOT
{"Version": "2012-10-17"}
EOT
region = "eu-west-1"
`);
ok("a heredoc is one attribute", heredoc.length === 2);
ok("the heredoc is labelled", heredoc[0]?.shape === "heredoc");
ok("the heredoc body is captured", heredoc[0]?.raw.includes("2012-10-17") === true);
ok("parsing resumes after the terminator", heredoc[1]?.name === "region");

// A brace inside a string must not throw the depth count off.
const braceInString = readTopLevelAttrs(`template = "a { b"
region = "eu-west-1"
`);
ok("a brace inside a string does not swallow the next line", braceInString.length === 2);

// ===========================================================================
// 1. Lock file viewer
// ===========================================================================

ok("empty is not ok", !viewLockFile("").verdict.ok);
ok(
  "a terraform block is not a lock file",
  viewLockFile("terraform {\n  required_version = \">= 1.0\"\n}").verdict.title ===
    "No provider blocks found",
);

const healthyLock = `provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.31.0"
  constraints = "~> 5.0"
  hashes = [
    "h1:aaaa",
    "zh:bbbb",
    "zh:cccc",
  ]
}
`;
const healthy = viewLockFile(healthyLock);
ok("a healthy lock is ok", healthy.verdict.ok);
ok("it counts the provider", healthy.verdict.title === "1 provider locked");
silent("healthy", healthy, "TF_LOCK_NO_ZH");
silent("healthy", healthy, "TF_LOCK_NO_H1");
silent("healthy", healthy, "TF_LOCK_NO_HASHES");
silent("healthy", healthy, "TF_LOCK_NO_CONSTRAINTS");
silent("healthy", healthy, "TF_LOCK_OUTSIDE_CONSTRAINT");
silent("healthy", healthy, "TF_LOCK_NON_DEFAULT_REGISTRY");
fires("healthy still says commit it", healthy, "TF_LOCK_COMMIT_IT");
ok(
  "the commit advice warns about the .terraform* pattern",
  find(healthy, "TF_LOCK_COMMIT_IT")?.fix.includes(".terraform*") === true,
);
ok(
  "the table shows the hash counts",
  (healthy.formatted ?? "").includes("2 zh, 1 h1"),
);

// --- the h1 / zh distinction, both directions ------------------------------

const onlyH1 = viewLockFile(`provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.31.0"
  constraints = "~> 5.0"
  hashes      = ["h1:aaaa"]
}
`);
fires("only h1 hashes", onlyH1, "TF_LOCK_NO_ZH");
silent("only h1 hashes", onlyH1, "TF_LOCK_NO_H1");
ok("only h1 is high", find(onlyH1, "TF_LOCK_NO_ZH")?.severity === "high");
ok("only h1 is not ok", !onlyH1.verdict.ok);
ok(
  "the fix names providers lock with platforms",
  find(onlyH1, "TF_LOCK_NO_ZH")?.fix.includes("-platform=linux_amd64") === true,
);
ok(
  "the detail explains h1 is computed locally",
  find(onlyH1, "TF_LOCK_NO_ZH")?.detail.includes("machine that ran init") === true,
);

const onlyZh = viewLockFile(`provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.31.0"
  constraints = "~> 5.0"
  hashes      = ["zh:aaaa", "zh:bbbb"]
}
`);
fires("only zh hashes", onlyZh, "TF_LOCK_NO_H1");
silent("only zh hashes", onlyZh, "TF_LOCK_NO_ZH");
ok("only zh is low, not high", find(onlyZh, "TF_LOCK_NO_H1")?.severity === "low");
ok("only zh is still ok", onlyZh.verdict.ok);
ok(
  "only zh says there is nothing to change",
  find(onlyZh, "TF_LOCK_NO_H1")?.fix === "Nothing to change.",
);

const noHashes = viewLockFile(`provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.31.0"
  constraints = "~> 5.0"
}
`);
fires("no hashes at all", noHashes, "TF_LOCK_NO_HASHES");
silent("no hashes is not also a zh complaint", noHashes, "TF_LOCK_NO_ZH");
ok(
  "no hashes is a security finding",
  find(noHashes, "TF_LOCK_NO_HASHES")?.lens === "security",
);

// --- version against its own constraint ------------------------------------

const drifted = viewLockFile(`provider "registry.terraform.io/hashicorp/aws" {
  version     = "4.67.0"
  constraints = "~> 5.0"
  hashes      = ["zh:a", "h1:b"]
}
`);
fires("version outside its constraint", drifted, "TF_LOCK_OUTSIDE_CONSTRAINT");
ok(
  "the fix names init -upgrade",
  find(drifted, "TF_LOCK_OUTSIDE_CONSTRAINT")?.fix.includes("init -upgrade") === true,
);
silent("version inside its constraint", healthy, "TF_LOCK_OUTSIDE_CONSTRAINT");
// 5.31.0 satisfies ~> 5.0 and not ~> 5.30.0, which exercises the shared helper.
fires(
  "a patch-pinned constraint the version exceeds",
  viewLockFile(`provider "registry.terraform.io/hashicorp/aws" {
  version     = "5.31.0"
  constraints = "~> 5.30.0"
  hashes      = ["zh:a", "h1:b"]
}
`),
  "TF_LOCK_OUTSIDE_CONSTRAINT",
);

const noConstraint = viewLockFile(`provider "registry.terraform.io/hashicorp/random" {
  version = "3.6.0"
  hashes  = ["zh:a", "h1:b"]
}
`);
fires("no constraints line", noConstraint, "TF_LOCK_NO_CONSTRAINTS");
ok(
  "the fix names required_providers",
  find(noConstraint, "TF_LOCK_NO_CONSTRAINTS")?.fix.includes("required_providers") === true,
);

const noVersion = viewLockFile(`provider "registry.terraform.io/hashicorp/aws" {
  constraints = "~> 5.0"
}
`);
fires("no version", noVersion, "TF_LOCK_NO_VERSION");
ok("no version is critical", find(noVersion, "TF_LOCK_NO_VERSION")?.severity === "critical");
silent("no version skips the rest of the checks", noVersion, "TF_LOCK_NO_HASHES");

const mirror = viewLockFile(`provider "terraform.example.com/platform/aws" {
  version     = "5.31.0"
  constraints = "~> 5.0"
  hashes      = ["zh:a", "h1:b"]
}
`);
fires("a private registry", mirror, "TF_LOCK_NON_DEFAULT_REGISTRY");
ok(
  "the host is named",
  find(mirror, "TF_LOCK_NON_DEFAULT_REGISTRY")?.title.includes("terraform.example.com") === true,
);
silent("the public registry", healthy, "TF_LOCK_NON_DEFAULT_REGISTRY");

// ===========================================================================
// 2. variables.tf against .tfvars
// ===========================================================================

ok("empty is not ok", !checkVariables("").verdict.ok);

const complete = checkVariables(`variable "region" {
  type        = string
  description = "Where to deploy."
  default     = "eu-west-1"
}

variable "instance_count" {
  type        = number
  description = "How many."
}

instance_count = 3
`);
ok("a complete pair is ok", complete.verdict.ok);
silent("complete", complete, "TF_VAR_REQUIRED_MISSING");
silent("complete", complete, "TF_VAR_UNDECLARED");
silent("complete", complete, "TF_VAR_NO_TYPE");
silent("complete", complete, "TF_VAR_NO_DESCRIPTION");
silent("complete", complete, "TF_VAR_TYPE_MISMATCH");
ok(
  "the table marks the defaulted one",
  (complete.formatted ?? "").includes("default"),
);
ok(
  "the table marks the tfvars one",
  (complete.formatted ?? "").includes("set in tfvars"),
);

// This is the assertion that proves block bodies are excluded: `type` and
// `description` inside a variable block must not read as tfvars assignments.
silent("arguments inside blocks are not tfvars entries", complete, "TF_VAR_UNDECLARED");

const missing = checkVariables(`variable "region" {
  type        = string
  description = "Where to deploy."
}
`);
fires("a required variable with no value", missing, "TF_VAR_REQUIRED_MISSING");
ok("it is critical", find(missing, "TF_VAR_REQUIRED_MISSING")?.severity === "critical");
ok("it is not ok", !missing.verdict.ok);
ok(
  "it says Terraform prompts rather than fails",
  find(missing, "TF_VAR_REQUIRED_MISSING")?.detail.includes("stdin") === true,
);
ok(
  "the fix names -input=false for CI",
  find(missing, "TF_VAR_REQUIRED_MISSING")?.fix.includes("-input=false") === true,
);
ok(
  "the fix names the env var form",
  find(missing, "TF_VAR_REQUIRED_MISSING")?.fix.includes("TF_VAR_region") === true,
);
ok("the verdict counts them", missing.verdict.title === "1 required variable with no value");

const typo = checkVariables(`variable "instance_count" {
  type        = number
  description = "How many."
  default     = 1
}

instance_cout = 3
`);
fires("a typo'd tfvars key", typo, "TF_VAR_UNDECLARED");
ok(
  "it says Terraform only warns",
  find(typo, "TF_VAR_UNDECLARED")?.detail.includes("warning, not an error") === true,
);
ok(
  "it suggests the near match",
  find(typo, "TF_VAR_UNDECLARED")?.fix.includes("instance_count") === true,
);

const mismatch = checkVariables(`variable "zones" {
  type        = list(string)
  description = "AZs."
}

zones = "eu-west-1a"
`);
fires("a string where a list is declared", mismatch, "TF_VAR_TYPE_MISMATCH");
ok(
  "the fix shows the list form",
  find(mismatch, "TF_VAR_TYPE_MISMATCH")?.fix.includes('["value"]') === true,
);
silent(
  "a list where a list is declared",
  checkVariables(`variable "zones" {
  type        = list(string)
  description = "AZs."
}

zones = ["eu-west-1a"]
`),
  "TF_VAR_TYPE_MISMATCH",
);
// The other direction: a list given where a string is declared.
fires(
  "a list where a string is declared",
  checkVariables(`variable "region" {
  type        = string
  description = "Where."
}

region = ["eu-west-1"]
`),
  "TF_VAR_TYPE_MISMATCH",
);
// A heredoc is a string, so it must not be reported against type = string.
silent(
  "a heredoc where a string is declared",
  checkVariables(`variable "policy" {
  type        = string
  description = "A policy."
}

policy = <<EOT
{"Version": "2012-10-17"}
EOT
`),
  "TF_VAR_TYPE_MISMATCH",
);
// type = any must never be reported as a mismatch.
silent(
  "any accepts anything",
  checkVariables(`variable "x" {
  type        = any
  description = "Anything."
}

x = "a string"
`),
  "TF_VAR_TYPE_MISMATCH",
);

const untyped = checkVariables(`variable "region" {
  description = "Where."
  default     = "eu-west-1"
}
`);
fires("no type", untyped, "TF_VAR_NO_TYPE");
silent("a typed variable", complete, "TF_VAR_NO_TYPE");

const undescribed = checkVariables(`variable "region" {
  type    = string
  default = "eu-west-1"
}
`);
fires("no description", undescribed, "TF_VAR_NO_DESCRIPTION");
ok(
  "the description finding is low",
  find(undescribed, "TF_VAR_NO_DESCRIPTION")?.severity === "low",
);

const sensitiveSet = checkVariables(`variable "db_password" {
  type        = string
  description = "The password."
  sensitive   = true
}

db_password = "hunter2-do-not-echo"
`);
fires("a sensitive variable set in tfvars", sensitiveSet, "TF_VAR_SENSITIVE_IN_TFVARS");
ok(
  "it says sensitive only affects printing",
  find(sensitiveSet, "TF_VAR_SENSITIVE_IN_TFVARS")?.detail.includes("stops Terraform printing") === true,
);
ok(
  "the value is never echoed",
  !JSON.stringify(sensitiveSet).includes("hunter2-do-not-echo"),
);
silent(
  "a sensitive variable not set here",
  checkVariables(`variable "db_password" {
  type        = string
  description = "The password."
  sensitive   = true
  default     = null
}
`),
  "TF_VAR_SENSITIVE_IN_TFVARS",
);

// ===========================================================================
// 3. tfvars to TF_VAR_
// ===========================================================================

ok("empty is not ok", !convertTfvarsToEnv("").verdict.ok);
ok(
  "variable blocks are not values",
  convertTfvarsToEnv('variable "x" {\n  type = string\n}').verdict.title ===
    "No assignments found",
);

const conv = convertTfvarsToEnv(`region = "eu-west-1"
instance_count = 3
enabled = true
`);
ok("a string is quoted", (conv.formatted ?? "").includes("export TF_VAR_region='eu-west-1'"));
ok("a number keeps its form", (conv.formatted ?? "").includes("export TF_VAR_instance_count='3'"));
ok("a bool keeps its form", (conv.formatted ?? "").includes("export TF_VAR_enabled='true'"));
fires("the precedence note always appears", conv, "TF_ENV_PRECEDENCE");
ok(
  "precedence says env is lowest",
  find(conv, "TF_ENV_PRECEDENCE")?.detail.includes("does nothing at all") === true,
);
fires("the exact-name note always appears", conv, "TF_ENV_NAME_EXACT");
ok(
  "the exact-name note mentions Windows",
  find(conv, "TF_ENV_NAME_EXACT")?.detail.includes("Windows") === true,
);
silent("simple values are not complex", conv, "TF_ENV_COMPLEX_JSON");
ok("a simple conversion is ok", conv.verdict.ok);

const complex = convertTfvarsToEnv(`tags = {
  env   = "prod"
  owner = "team"
}
zones = ["a", "b"]
`);
fires("a map and a list", complex, "TF_ENV_COMPLEX_JSON");
ok(
  "the object becomes JSON with colons",
  (complex.formatted ?? "").includes('"env": "prod"'),
);
ok(
  "the object no longer uses HCL equals",
  !(complex.formatted ?? "").includes('env = "prod"'),
);
ok("the list is JSON", (complex.formatted ?? "").includes(`TF_VAR_zones='["a", "b"]'`));
ok(
  "the JSON note explains why HCL does not work",
  find(complex, "TF_ENV_COMPLEX_JSON")?.detail.includes("valid JSON") === true,
);

const withSecret = convertTfvarsToEnv(`db_password = "hunter2-do-not-echo"
region = "eu-west-1"
`);
fires("a credential", withSecret, "TF_ENV_SECRET");
ok(
  "the credential value is not written out",
  !JSON.stringify(withSecret).includes("hunter2-do-not-echo"),
);
ok(
  "a placeholder is written instead",
  (withSecret.formatted ?? "").includes("TF_VAR_db_password='<value withheld"),
);
ok(
  "the other value is still converted",
  (withSecret.formatted ?? "").includes("TF_VAR_region='eu-west-1'"),
);
ok("a credential makes the verdict not ok", !withSecret.verdict.ok);
silent("no credential", conv, "TF_ENV_SECRET");

const expr = convertTfvarsToEnv(`region = var.region
`);
fires("an expression", expr, "TF_ENV_EXPRESSION");
ok(
  "it says tfvars holds literals only",
  find(expr, "TF_ENV_EXPRESSION")?.detail.includes("literal values only") === true,
);
ok("nothing is exported for it", !(expr.formatted ?? "").includes("TF_VAR_region"));

// A single quote in a value must be escaped for the shell.
const quoted = convertTfvarsToEnv(`message = "it's fine"
`);
ok(
  "a single quote is escaped for the shell",
  (quoted.formatted ?? "").includes(`'it'\\''s fine'`),
);

// ===========================================================================
// 4. Deprecations
// ===========================================================================

ok("empty is not ok", !checkTerraformDeprecations("").verdict.ok);

const modern = checkTerraformDeprecations(`terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

resource "aws_s3_bucket" "logs" {
  bucket = var.bucket_name
  tags   = { env = "prod" }
}
`);
ok("modern configuration is clean", modern.verdict.ok);
ok("and says so", modern.verdict.title === "No deprecated syntax found");
ok("with no findings", modern.findings.length === 0);

const interp = checkTerraformDeprecations('bucket = "${var.bucket_name}"\n');
fires("interpolation-only", interp, "TF_DEP_INTERPOLATION_ONLY");
ok(
  "it warns about string conversion",
  find(interp, "TF_DEP_INTERPOLATION_ONLY")?.detail.includes("converts the result to a string") === true,
);
// A string with text around the interpolation is correct and must stay silent.
silent(
  "interpolation inside a longer string",
  checkTerraformDeprecations('name = "prefix-${var.env}-suffix"\n'),
  "TF_DEP_INTERPOLATION_ONLY",
);
silent("no interpolation", modern, "TF_DEP_INTERPOLATION_ONLY");

const quotedType = checkTerraformDeprecations('variable "x" {\n  type = "string"\n}\n');
fires("a quoted type", quotedType, "TF_DEP_QUOTED_TYPE");
ok("a quoted type is high", find(quotedType, "TF_DEP_QUOTED_TYPE")?.severity === "high");
silent(
  "an unquoted type",
  checkTerraformDeprecations('variable "x" {\n  type = string\n}\n'),
  "TF_DEP_QUOTED_TYPE",
);

fires("list()", checkTerraformDeprecations('zones = list("a", "b")\n'), "TF_DEP_LIST_MAP_FUNCTION");
fires("map()", checkTerraformDeprecations('tags = map("env", "prod")\n'), "TF_DEP_LIST_MAP_FUNCTION");
silent(
  "a list literal",
  checkTerraformDeprecations('zones = ["a", "b"]\n'),
  "TF_DEP_LIST_MAP_FUNCTION",
);
// tolist() and tomap() are current and must not match.
silent(
  "tolist is not list",
  checkTerraformDeprecations("zones = tolist(var.z)\n"),
  "TF_DEP_LIST_MAP_FUNCTION",
);

const lookup2 = checkTerraformDeprecations("value = lookup(var.m, \"key\")\n");
fires("two-arg lookup", lookup2, "TF_DEP_LOOKUP_TWO_ARG");
silent(
  "three-arg lookup",
  checkTerraformDeprecations('value = lookup(var.m, "key", "fallback")\n'),
  "TF_DEP_LOOKUP_TWO_ARG",
);

const provVersion = checkTerraformDeprecations(`provider "aws" {
  region  = "eu-west-1"
  version = "~> 5.0"
}
`);
fires("version in a provider block", provVersion, "TF_DEP_PROVIDER_VERSION");
ok(
  "it warns the two places can disagree",
  find(provVersion, "TF_DEP_PROVIDER_VERSION")?.detail.includes("disagree") === true,
);
silent(
  "a provider block with no version",
  checkTerraformDeprecations('provider "aws" {\n  region = "eu-west-1"\n}\n'),
  "TF_DEP_PROVIDER_VERSION",
);

const tmpl = checkTerraformDeprecations(`data "template_file" "init" {
  template = file("init.sh")
}
`);
fires("template_file", tmpl, "TF_DEP_TEMPLATE_FILE");
ok(
  "it names the Apple Silicon problem",
  find(tmpl, "TF_DEP_TEMPLATE_FILE")?.detail.includes("darwin_arm64") === true,
);
ok("template_file is high", find(tmpl, "TF_DEP_TEMPLATE_FILE")?.severity === "high");

const nullRes = checkTerraformDeprecations('resource "null_resource" "x" {}\n');
fires("null_resource", nullRes, "TF_DEP_NULL_RESOURCE");
ok(
  "it names terraform_data",
  find(nullRes, "TF_DEP_NULL_RESOURCE")?.fix.includes("terraform_data") === true,
);

const env = checkTerraformDeprecations("name = terraform.env\n");
fires("terraform.env", env, "TF_DEP_TERRAFORM_ENV");
silent(
  "terraform.workspace",
  checkTerraformDeprecations("name = terraform.workspace\n"),
  "TF_DEP_TERRAFORM_ENV",
);

const quotedAttr = checkTerraformDeprecations('resource "aws_s3_bucket" "b" {\n  "bucket" = "x"\n}\n');
fires("a quoted attribute name", quotedAttr, "TF_DEP_HAS_DYNAMIC_ATTR");

// More than three of the same thing collapses into a count.
const many = checkTerraformDeprecations(`a = "${"${var.a}"}"
b = "${"${var.b}"}"
c = "${"${var.c}"}"
d = "${"${var.d}"}"
e = "${"${var.e}"}"
`);
ok(
  "only three individual findings are listed",
  many.findings.filter((f) => f.id === "TF_DEP_INTERPOLATION_ONLY").length === 3,
);
fires("the overflow note", many, "TF_DEP_INTERPOLATION_ONLY_MORE");
ok(
  "the overflow note counts the rest",
  find(many, "TF_DEP_INTERPOLATION_ONLY_MORE")?.title.includes("2 more") === true,
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform files checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
