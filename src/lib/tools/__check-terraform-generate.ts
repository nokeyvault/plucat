// Harness for terraform-generate.ts.
//
// The four things pinned hardest:
//
//   1. An output is NOT sensitive by default. A resource taking a password must
//      produce a critical finding, and one that does not must stay silent.
//   2. `terraform_remote_state` ALWAYS warns that it grants read of the whole
//      state. That finding is the reason the page exists, so it is asserted on
//      every backend type, including the healthy ones.
//   3. `docker`, `kubectl` and `mysql` are NOT hashicorp providers. The table is
//      asserted directly, both that they are flagged and that `aws` is not.
//   4. `.terraform*` swallows `.terraform.lock.hcl`. That is critical, and
//      `.terraform/` with the slash must be silent, because inverting this pair
//      would tell people to break their own repository.

import {
  generateTerraformOutputs,
  generateRemoteStateSource,
  generateProviderBlocks,
  checkTerraformGitignore,
} from "./terraform-generate";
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
// 1. outputs.tf
// ===========================================================================

ok("empty is not ok", !generateTerraformOutputs("").verdict.ok);
ok("empty has no findings", generateTerraformOutputs("").findings.length === 0);
ok(
  "a variable block is not an output source",
  generateTerraformOutputs('variable "x" {\n  type = string\n}').verdict.title ===
    "No resource or module blocks found",
);

const bucket = generateTerraformOutputs(`resource "aws_s3_bucket" "logs" {
  bucket = "my-logs"
}
`);
ok("a plain bucket is ok", bucket.verdict.ok);
ok("an output is generated", (bucket.formatted ?? "").includes('output "logs_id"'));
ok("the known attributes are used", (bucket.formatted ?? "").includes('output "logs_arn"'));
ok(
  "the value references the resource",
  (bucket.formatted ?? "").includes("value       = aws_s3_bucket.logs.id"),
);
silent("a plain bucket", bucket, "TF_OUT_SENSITIVE_SOURCE");
silent("a plain bucket", bucket, "TF_OUT_EXPANDED_RESOURCE");
silent("a plain bucket", bucket, "TF_OUT_MODULE_REEXPORT");
fires("a plain bucket still wants descriptions", bucket, "TF_OUT_DESCRIPTION_TODO");
ok(
  "the description advice is about purpose, not restating the name",
  find(bucket, "TF_OUT_DESCRIPTION_TODO")?.fix.includes("what the value is for") === true,
);
ok(
  "the note says nothing is marked sensitive",
  (bucket.formattedNote ?? "").includes("Nothing here is marked sensitive"),
);

// --- the sensitive case, which is the point -------------------------------

const db = generateTerraformOutputs(`resource "aws_db_instance" "main" {
  identifier = "main"
  password   = var.db_password
}
`);
fires("a resource taking a password", db, "TF_OUT_SENSITIVE_SOURCE");
ok("it is critical", find(db, "TF_OUT_SENSITIVE_SOURCE")?.severity === "critical");
ok("it is not ok", !db.verdict.ok);
ok(
  "it names the argument",
  find(db, "TF_OUT_SENSITIVE_SOURCE")?.title.includes("password") === true,
);
ok(
  "it says outputs are not sensitive by default",
  find(db, "TF_OUT_SENSITIVE_SOURCE")?.detail.includes("not sensitive by default") === true,
);
ok(
  "it says CI logs keep it",
  find(db, "TF_OUT_SENSITIVE_SOURCE")?.detail.includes("CI logs") === true,
);
// The value itself must never appear, even though it is only a reference here.
ok(
  "a master_password argument is caught too",
  has(
    generateTerraformOutputs('resource "aws_rds_cluster" "c" {\n  master_password = "x"\n}'),
    "TF_OUT_SENSITIVE_SOURCE",
  ),
);

// --- expanded resources ---------------------------------------------------

const forEach = generateTerraformOutputs(`resource "aws_subnet" "private" {
  for_each = var.subnets
  vpc_id   = var.vpc_id
}
`);
fires("for_each", forEach, "TF_OUT_EXPANDED_RESOURCE");
ok(
  "the output is a for expression preserving keys",
  (forEach.formatted ?? "").includes("{ for k, v in aws_subnet.private : k => v.id }"),
);
ok(
  "the detail says a bare reference does not exist",
  find(forEach, "TF_OUT_EXPANDED_RESOURCE")?.detail.includes("map") === true,
);

const counted = generateTerraformOutputs(`resource "aws_instance" "web" {
  count = 3
}
`);
fires("count", counted, "TF_OUT_EXPANDED_RESOURCE");
ok("the output uses a splat", (counted.formatted ?? "").includes("aws_instance.web[*].id"));
ok(
  "the count detail warns about order",
  find(counted, "TF_OUT_EXPANDED_RESOURCE")?.detail.includes("shifts") === true,
);

const mod = generateTerraformOutputs(`module "vpc" {
  source = "./vpc"
}
`);
fires("a module call", mod, "TF_OUT_MODULE_REEXPORT");
ok(
  "a re-export stub is generated",
  (mod.formatted ?? "").includes("value       = module.vpc.TODO"),
);
ok(
  "it warns that outputs are a contract",
  find(mod, "TF_OUT_MODULE_REEXPORT")?.fix.includes("breaking change") === true,
);

// An unknown resource type falls back to id only.
const unknownType = generateTerraformOutputs('resource "acme_widget" "w" {}');
ok("an unknown type gets an id output", (unknownType.formatted ?? "").includes('output "w_id"'));
ok(
  "and only one output",
  (unknownType.formatted ?? "").split("output ").length === 2,
);

// ===========================================================================
// 2. terraform_remote_state
// ===========================================================================

ok("empty is not ok", !generateRemoteStateSource("").verdict.ok);
ok(
  "no backend is reported",
  generateRemoteStateSource('resource "aws_s3_bucket" "a" {}').verdict.title ===
    "No backend or cloud block found",
);

const s3 = generateRemoteStateSource(`terraform {
  backend "s3" {
    bucket = "my-state"
    key    = "prod/terraform.tfstate"
    region = "eu-west-1"
  }
}
`);
fires("an s3 backend", s3, "TF_REMOTE_STATE_READS_EVERYTHING");
ok("it is critical", find(s3, "TF_REMOTE_STATE_READS_EVERYTHING")?.severity === "critical");
ok("it is never ok", !s3.verdict.ok);
ok(
  "it says there is no way to expose only some outputs",
  find(s3, "TF_REMOTE_STATE_READS_EVERYTHING")?.detail.includes("no way to expose only some") === true,
);
ok(
  "the fix names a parameter store",
  find(s3, "TF_REMOTE_STATE_READS_EVERYTHING")?.fix.includes("Parameter Store") === true,
);
ok('the backend type is copied', (s3.formatted ?? "").includes('backend = "s3"'));
ok("the config is copied", (s3.formatted ?? "").includes('bucket = "my-state"'));
ok("the verdict names the backend", s3.verdict.title === 'backend "s3" mirrored');
fires("outputs-only note", s3, "TF_REMOTE_STATE_ONLY_OUTPUTS");
fires("plan-time coupling", s3, "TF_REMOTE_STATE_PLAN_TIME_COUPLING");
ok(
  "the coupling note says nothing enforces the order",
  find(s3, "TF_REMOTE_STATE_PLAN_TIME_COUPLING")?.detail.includes("Nothing enforces") === true,
);
fires("the workspace warning", s3, "TF_REMOTE_STATE_WORKSPACE");
ok(
  "it says the wrong environment is returned silently",
  find(s3, "TF_REMOTE_STATE_WORKSPACE")?.detail.includes("wrong environment") === true,
);
silent("an s3 backend is not local", s3, "TF_REMOTE_STATE_LOCAL");
silent("an s3 backend is not cloud", s3, "TF_REMOTE_STATE_CLOUD");

// A credential in the backend must not be copied into the output.
const withKey = generateRemoteStateSource(`terraform {
  backend "s3" {
    bucket     = "my-state"
    key        = "prod/terraform.tfstate"
    secret_key = "AKIA-DO-NOT-COPY-THIS"
  }
}
`);
ok(
  "a credential in the backend is not copied",
  !JSON.stringify(withKey).includes("AKIA-DO-NOT-COPY-THIS"),
);
ok(
  "a placeholder is left instead",
  (withKey.formatted ?? "").includes("set this yourself"),
);

const local = generateRemoteStateSource(`terraform {
  backend "local" {
    path = "terraform.tfstate"
  }
}
`);
fires("a local backend", local, "TF_REMOTE_STATE_LOCAL");
ok(
  "it says CI cannot find the file",
  find(local, "TF_REMOTE_STATE_LOCAL")?.detail.includes("In CI the file does not exist") === true,
);

const cloud = generateRemoteStateSource(`terraform {
  cloud {
    organization = "acme"
    workspaces {
      name = "prod"
    }
  }
}
`);
fires("a cloud block", cloud, "TF_REMOTE_STATE_CLOUD");
fires("a cloud block still warns about whole-state access", cloud, "TF_REMOTE_STATE_READS_EVERYTHING");
ok('the data source uses backend = "remote"', (cloud.formatted ?? "").includes('backend = "remote"'));
ok(
  "it points at tfe_outputs",
  find(cloud, "TF_REMOTE_STATE_CLOUD")?.fix.includes("tfe_outputs") === true,
);

// A key with an interpolation implies workspace handling already.
silent(
  "a key containing an interpolation",
  generateRemoteStateSource(`terraform {
  backend "s3" {
    bucket = "my-state"
    key    = "\${terraform.workspace}/terraform.tfstate"
  }
}
`),
  "TF_REMOTE_STATE_WORKSPACE",
);

// ===========================================================================
// 3. provider blocks
// ===========================================================================

ok("empty is not ok", !generateProviderBlocks("").verdict.ok);
ok(
  "no resources is reported",
  generateProviderBlocks('variable "x" {}').verdict.title ===
    "No resources or data sources found",
);

const awsOnly = generateProviderBlocks(`resource "aws_s3_bucket" "logs" {
  bucket = "my-logs"
}

data "aws_caller_identity" "current" {}
`);
ok("aws only is ok", awsOnly.verdict.ok);
ok("the verdict counts one provider", awsOnly.verdict.title === "1 provider in use");
ok(
  "the source is spelled out even for hashicorp",
  (awsOnly.formatted ?? "").includes('source  = "hashicorp/aws"'),
);
ok("a provider block is generated", (awsOnly.formatted ?? "").includes('provider "aws" {'));
ok(
  "a region reminder is left for a regional provider",
  (awsOnly.formatted ?? "").includes("# region or project goes here"),
);
ok(
  "the version placeholder is marked TODO",
  (awsOnly.formatted ?? "").includes("# TODO: check the current major"),
);
silent("aws", awsOnly, "TF_PROVIDER_NOT_HASHICORP");
silent("aws", awsOnly, "TF_PROVIDER_UNKNOWN_PREFIX");
silent("aws", awsOnly, "TF_PROVIDER_ALIAS_REQUIRED");
silent("aws", awsOnly, "TF_PROVIDER_BLOCK_PRESENT");

// --- the non-HashiCorp table, both directions ----------------------------

const dockerRes = generateProviderBlocks('resource "docker_container" "app" {}');
fires("docker", dockerRes, "TF_PROVIDER_NOT_HASHICORP");
ok("it is critical", find(dockerRes, "TF_PROVIDER_NOT_HASHICORP")?.severity === "critical");
ok("it is not ok", !dockerRes.verdict.ok);
ok(
  "the real source is named",
  find(dockerRes, "TF_PROVIDER_NOT_HASHICORP")?.fix.includes("kreuzwerker/docker") === true,
);
ok(
  "the generated source is the real one",
  (dockerRes.formatted ?? "").includes('source  = "kreuzwerker/docker"'),
);
ok(
  "it explains the implicit hashicorp/ assumption",
  find(dockerRes, "TF_PROVIDER_NOT_HASHICORP")?.detail.includes("hashicorp/NAME") === true,
);
fires("kubectl", generateProviderBlocks('resource "kubectl_manifest" "m" {}'), "TF_PROVIDER_NOT_HASHICORP");
fires("mysql", generateProviderBlocks('resource "mysql_database" "d" {}'), "TF_PROVIDER_NOT_HASHICORP");
fires("cloudflare", generateProviderBlocks('resource "cloudflare_record" "r" {}'), "TF_PROVIDER_NOT_HASHICORP");
// kubernetes IS hashicorp and must not be flagged, despite looking similar to kubectl.
silent(
  "kubernetes is hashicorp",
  generateProviderBlocks('resource "kubernetes_namespace" "n" {}'),
  "TF_PROVIDER_NOT_HASHICORP",
);

const unknownProvider = generateProviderBlocks('resource "acme_widget" "w" {}');
fires("an unknown prefix", unknownProvider, "TF_PROVIDER_UNKNOWN_PREFIX");
ok(
  "the verdict counts it separately",
  unknownProvider.verdict.title.includes("1 unrecognised"),
);
ok(
  "it says the init error is misleading",
  find(unknownProvider, "TF_PROVIDER_UNKNOWN_PREFIX")?.detail.includes("missing provider") === true,
);

// --- aliases ------------------------------------------------------------

const aliased = generateProviderBlocks(`resource "aws_s3_bucket" "eu" {
  provider = aws.eu_west
  bucket   = "eu"
}
`);
fires("an aliased provider reference", aliased, "TF_PROVIDER_ALIAS_REQUIRED");
ok("it is high", find(aliased, "TF_PROVIDER_ALIAS_REQUIRED")?.severity === "high");
ok(
  "an aliased provider block is generated",
  (aliased.formatted ?? "").includes('alias = "eu_west"'),
);
ok(
  "the default block is generated too",
  (aliased.formatted ?? "").split('provider "aws" {').length === 3,
);
ok(
  "the fix mentions passing it into a module",
  find(aliased, "TF_PROVIDER_ALIAS_REQUIRED")?.fix.includes("providers = {") === true,
);

const withProviderBlock = generateProviderBlocks(`provider "aws" {
  region = "eu-west-1"
}

resource "aws_s3_bucket" "a" {}
`);
fires("an existing provider block", withProviderBlock, "TF_PROVIDER_BLOCK_PRESENT");
ok(
  "it warns about provider blocks inside modules",
  find(withProviderBlock, "TF_PROVIDER_BLOCK_PRESENT")?.detail.includes("anti-pattern") === true,
);

// ===========================================================================
// 4. .gitignore
// ===========================================================================

ok("empty is not ok", !checkTerraformGitignore("").verdict.ok);
ok(
  "comments only is reported",
  checkTerraformGitignore("# nothing\n").verdict.title === "No patterns",
);

// --- the pair that must never be inverted -------------------------------

const swallowed = checkTerraformGitignore(`.terraform*
*.tfstate
*.tfstate.*
*.tfplan
crash.log
crash.*.log
*.tfvars
!terraform.tfvars.example
override.tf
`);
fires(".terraform*", swallowed, "TF_GITIGNORE_LOCK_EXCLUDED");
ok("it is critical", find(swallowed, "TF_GITIGNORE_LOCK_EXCLUDED")?.severity === "critical");
ok("it is not ok", !swallowed.verdict.ok);
ok(
  "the fix is the trailing slash",
  find(swallowed, "TF_GITIGNORE_LOCK_EXCLUDED")?.fix.includes(".terraform/") === true,
);
ok(
  "it says nothing warns you",
  find(swallowed, "TF_GITIGNORE_LOCK_EXCLUDED")?.detail.includes("Nothing warns you") === true,
);
// A file that names the lock file directly is the same problem.
fires(
  "the lock file named directly",
  checkTerraformGitignore(".terraform/\n.terraform.lock.hcl\n*.tfstate\n"),
  "TF_GITIGNORE_LOCK_EXCLUDED",
);
// And a negation rescuing it must silence the finding.
silent(
  ".terraform* with the lock file re-included",
  checkTerraformGitignore(".terraform*\n!.terraform.lock.hcl\n*.tfstate\n"),
  "TF_GITIGNORE_LOCK_EXCLUDED",
);

const healthy = checkTerraformGitignore(`.terraform/
*.tfstate
*.tfstate.*
*.tfplan
crash.log
crash.*.log
*.tfvars
!terraform.tfvars.example
override.tf
override.tf.json
*_override.tf
*_override.tf.json
.terraformrc
terraform.rc
`);
ok("a good file is ok", healthy.verdict.ok);
silent("healthy", healthy, "TF_GITIGNORE_LOCK_EXCLUDED");
silent("healthy", healthy, "TF_GITIGNORE_NO_TERRAFORM_DIR");
silent("healthy", healthy, "TF_GITIGNORE_NO_TFSTATE");
silent("healthy", healthy, "TF_GITIGNORE_NO_TFSTATE_BACKUP");
silent("healthy", healthy, "TF_GITIGNORE_NO_TFPLAN");
silent("healthy", healthy, "TF_GITIGNORE_NO_CRASH_LOG");
silent("healthy", healthy, "TF_GITIGNORE_NO_TFVARS");
silent("healthy", healthy, "TF_GITIGNORE_TFVARS_BLANKET");
silent("healthy", healthy, "TF_GITIGNORE_NO_OVERRIDE");
fires("healthy still praises the example pattern", healthy, "TF_GITIGNORE_TFVARS_BLANKET_OK");
ok(
  "the blanket-plus-example case is only informational",
  find(healthy, "TF_GITIGNORE_TFVARS_BLANKET_OK")?.severity === "info",
);
ok(
  "the recommended file says the lock file is deliberately absent",
  (healthy.formatted ?? "").includes("deliberately: .terraform.lock.hcl is committed"),
);
ok("the recommended file can be applied", healthy.formattedApply === true);

// --- the individual gaps ------------------------------------------------

fires("no .terraform/", checkTerraformGitignore("*.tfstate\n*.tfstate.*\n*.tfvars\n"), "TF_GITIGNORE_NO_TERRAFORM_DIR");
fires("no state", checkTerraformGitignore(".terraform/\n*.tfvars\n"), "TF_GITIGNORE_NO_TFSTATE");
ok(
  "no state is critical",
  find(checkTerraformGitignore(".terraform/\n*.tfvars\n"), "TF_GITIGNORE_NO_TFSTATE")?.severity ===
    "critical",
);
const noBackup = checkTerraformGitignore(".terraform/\n*.tfstate\n*.tfvars\n*.tfplan\n");
fires("state but not its backup", noBackup, "TF_GITIGNORE_NO_TFSTATE_BACKUP");
silent("state but not its backup", noBackup, "TF_GITIGNORE_NO_TFSTATE");
ok(
  "it names terraform.tfstate.backup",
  find(noBackup, "TF_GITIGNORE_NO_TFSTATE_BACKUP")?.detail.includes("terraform.tfstate.backup") === true,
);
// The combined *.tfstate* pattern covers both and must silence both.
const combined = checkTerraformGitignore(".terraform/\n*.tfstate*\n*.tfvars\n*.tfplan\n");
silent("*.tfstate* covers state", combined, "TF_GITIGNORE_NO_TFSTATE");
silent("*.tfstate* covers backups", combined, "TF_GITIGNORE_NO_TFSTATE_BACKUP");

fires("no plan files", checkTerraformGitignore(".terraform/\n*.tfstate*\n*.tfvars\n"), "TF_GITIGNORE_NO_TFPLAN");
fires("no crash logs", checkTerraformGitignore(".terraform/\n*.tfstate*\n*.tfplan\n*.tfvars\n"), "TF_GITIGNORE_NO_CRASH_LOG");
fires("no tfvars at all", checkTerraformGitignore(".terraform/\n*.tfstate*\n*.tfplan\n"), "TF_GITIGNORE_NO_TFVARS");
ok(
  "no tfvars is high",
  find(checkTerraformGitignore(".terraform/\n*.tfstate*\n"), "TF_GITIGNORE_NO_TFVARS")?.severity ===
    "high",
);

const blanketOnly = checkTerraformGitignore(`.terraform/
*.tfstate
*.tfstate.*
*.tfplan
crash.log
crash.*.log
*.tfvars
override.tf
`);
fires("a blanket tfvars with no example", blanketOnly, "TF_GITIGNORE_TFVARS_BLANKET");
silent("a blanket tfvars with no example", blanketOnly, "TF_GITIGNORE_TFVARS_BLANKET_OK");
ok(
  "the fix suggests the example negation",
  find(blanketOnly, "TF_GITIGNORE_TFVARS_BLANKET")?.fix.includes("!terraform.tfvars.example") === true,
);

fires(
  "no override pattern",
  checkTerraformGitignore(".terraform/\n*.tfstate*\n*.tfplan\ncrash.log\ncrash.*.log\n*.tfvars\n!terraform.tfvars.example\n"),
  "TF_GITIGNORE_NO_OVERRIDE",
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform generate checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
