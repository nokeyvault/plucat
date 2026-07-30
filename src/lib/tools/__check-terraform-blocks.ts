// Harness for terraform-blocks.ts.
//
// The three claims that would be actively harmful to get wrong:
//
//   1. Inside `dynamic "ingress"` the iterator is `ingress.value`, NOT
//      `each.value`. Emitting `each.value` would produce code that does not
//      work, from a generator, which is worse than producing nothing.
//   2. A failed `check` block is a WARNING and the apply SUCCEEDS. Everyone
//      assumes the opposite, so this finding is critical and is asserted on
//      every input.
//   3. Atlantis `when_modified` is relative to `dir`, so shared modules need
//      naming explicitly or the pull request that changes them shows no plan.

import {
  generateDynamicBlocks,
  generateCheckBlocks,
  generateVariablesFile,
  lintUnusedDeclarations,
  generateAtlantisConfig,
} from "./terraform-blocks";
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
const out = (r: AnalysisResult) => r.formatted ?? "";

// ===========================================================================
// 1. dynamic blocks
// ===========================================================================

ok("empty is not ok", !generateDynamicBlocks("").verdict.ok);
ok("empty has no findings", generateDynamicBlocks("").findings.length === 0);
ok(
  "no resources is reported",
  generateDynamicBlocks('variable "x" {}').verdict.title === "No resource blocks found",
);

const repeated = generateDynamicBlocks(`resource "aws_security_group" "web" {
  name = "web"

  ingress {
    from_port = 80
    to_port   = 80
    protocol  = "tcp"
  }

  ingress {
    from_port = 443
    to_port   = 443
    protocol  = "tcp"
  }
}
`);
ok("a repeated block converts", repeated.verdict.title === "1 block group worth converting");
ok("a locals block is generated", out(repeated).includes("locals {"));
ok("both entries are captured", out(repeated).includes("from_port = 80") && out(repeated).includes("from_port = 443"));
ok("the dynamic block is generated", out(repeated).includes('dynamic "ingress" {'));
ok("it has a for_each", out(repeated).includes("for_each = local.web_ingress"));
ok("it has a content wrapper", out(repeated).includes("content {"));

// The iterator name, which is the whole point.
ok(
  "the iterator is named after the block",
  out(repeated).includes("from_port = ingress.value.from_port"),
);
ok("and is never each.value", !out(repeated).includes("each.value"));
fires("a conversion", repeated, "TF_DYN_ITERATOR_NAME");
ok("the iterator finding is high", find(repeated, "TF_DYN_ITERATOR_NAME")?.severity === "high");
ok(
  "it explains the misleading error",
  find(repeated, "TF_DYN_ITERATOR_NAME")?.detail.includes("has no for_each") === true,
);
ok(
  "the fix offers the iterator argument",
  find(repeated, "TF_DYN_ITERATOR_NAME")?.fix.includes("iterator =") === true,
);
fires("a conversion", repeated, "TF_DYN_CONTENT_REQUIRED");
fires("a conversion", repeated, "TF_DYN_READABILITY");
ok(
  "the readability note says to convert only when the count varies",
  find(repeated, "TF_DYN_READABILITY")?.fix.includes("depends on a variable") === true,
);
silent("even attributes", repeated, "TF_DYN_UNEVEN_ATTRIBUTES");

// A block that appears once is not worth converting.
const single = generateDynamicBlocks(`resource "aws_security_group" "web" {
  ingress {
    from_port = 80
  }
}
`);
ok("a single block is not converted", single.verdict.title === "No repeated nested blocks");
ok(
  "and it says why",
  single.verdict.detail.includes("add indirection and remove nothing"),
);
silent("a single block", single, "TF_DYN_ITERATOR_NAME");

const uneven = generateDynamicBlocks(`resource "aws_security_group" "web" {
  ingress {
    from_port   = 80
    description = "http"
  }

  ingress {
    from_port = 443
  }
}
`);
fires("uneven attributes", uneven, "TF_DYN_UNEVEN_ATTRIBUTES");
ok(
  "it names the missing one",
  find(uneven, "TF_DYN_UNEVEN_ATTRIBUTES")?.title.includes("description") === true,
);
ok(
  "the fix says to add null",
  find(uneven, "TF_DYN_UNEVEN_ATTRIBUTES")?.fix.includes("= null") === true,
);

// lifecycle cannot be dynamic, however much somebody wants it to be.
const meta = generateDynamicBlocks(`resource "aws_instance" "web" {
  lifecycle {
    ignore_changes = [tags]
  }

  lifecycle {
    ignore_changes = [ami]
  }
}
`);
fires("a repeated lifecycle block", meta, "TF_DYN_NOT_ALLOWED");
ok("it is high", find(meta, "TF_DYN_NOT_ALLOWED")?.severity === "high");
ok(
  "it names the other meta-arguments",
  find(meta, "TF_DYN_NOT_ALLOWED")?.detail.includes("depends_on") === true,
);
silent("a repeated lifecycle is not converted", meta, "TF_DYN_ITERATOR_NAME");

// ===========================================================================
// 2. check, precondition, postcondition
// ===========================================================================

ok("empty is not ok", !generateCheckBlocks("").verdict.ok);
ok(
  "no resources is reported",
  generateCheckBlocks('variable "x" {}').verdict.title ===
    "No resource or data blocks found",
);

const checks = generateCheckBlocks('resource "aws_instance" "web" {\n  ami = "ami-1"\n}');
ok("skeletons are generated", out(checks).includes("precondition {"));
ok("with a postcondition too", out(checks).includes("postcondition {"));
ok("and a standalone check", out(checks).includes('check "health" {'));
ok("the resource is named", out(checks).includes("# Inside aws_instance.web:"));
ok("conditions are left as TODO", out(checks).includes("condition     = TODO"));
ok("it is never marked ok", !checks.verdict.ok);

// The claim everyone gets backwards.
fires("any input", checks, "TF_CHECK_IS_A_WARNING");
ok("it is critical", find(checks, "TF_CHECK_IS_A_WARNING")?.severity === "critical");
ok(
  "it says the apply succeeds",
  find(checks, "TF_CHECK_IS_A_WARNING")?.title.includes("apply still succeeds") === true,
);
ok(
  "it says a check is a monitor, not a gate",
  find(checks, "TF_CHECK_IS_A_WARNING")?.detail.includes("monitor, not a gate") === true,
);
ok(
  "the fix points at preconditions for gating",
  find(checks, "TF_CHECK_IS_A_WARNING")?.fix.includes("precondition") === true,
);

fires("any input", checks, "TF_CHECK_WHEN_EACH_RUNS");
ok(
  "it says self is not available in a precondition",
  find(checks, "TF_CHECK_WHEN_EACH_RUNS")?.title.includes("self is not available") === true,
);
ok(
  "the skeleton says so too",
  out(checks).includes("self is available here, not above"),
);
fires("any input", checks, "TF_CHECK_ERROR_MESSAGE");
ok(
  "it asks for the value in the message",
  find(checks, "TF_CHECK_ERROR_MESSAGE")?.fix.includes("${length(var.subnets)}") === true,
);
fires("any input", checks, "TF_CHECK_VERSIONS");
ok(
  "it names both versions",
  find(checks, "TF_CHECK_VERSIONS")?.title.includes("1.2") === true &&
    find(checks, "TF_CHECK_VERSIONS")?.title.includes("1.5") === true,
);
fires("any input", checks, "TF_CHECK_SCOPED_DATA");
ok(
  "it explains why a data source belongs inside a check",
  find(checks, "TF_CHECK_SCOPED_DATA")?.detail.includes("warning and the plan continues") === true,
);

// A data block counts as something to attach conditions to.
const dataChecks = generateCheckBlocks('data "aws_ami" "ubuntu" {\n  most_recent = true\n}');
ok("a data source gets skeletons", out(dataChecks).includes("# Inside data.aws_ami.ubuntu:"));

// ===========================================================================
// 3. variables.tf
// ===========================================================================

ok("empty is not ok", !generateVariablesFile("").verdict.ok);
ok(
  "no references is reported",
  generateVariablesFile('resource "aws_s3_bucket" "a" {\n  bucket = "x"\n}').verdict.title ===
    "No variable references",
);

const vars = generateVariablesFile(`resource "aws_instance" "web" {
  ami           = var.ami_id
  instance_type = var.instance_type
  count         = var.instance_count
}
`);
ok("blocks are generated", out(vars).includes('variable "ami_id" {'));
ok("with a description TODO", out(vars).includes("TODO: what this is for"));
ok("the verdict counts them", vars.verdict.title === "3 variables to declare");
ok("a count reference guesses number", out(vars).includes("type        = number"));
ok("an ordinary reference guesses string", out(vars).includes("type        = string"));
fires("a generated variable", vars, "TF_VARGEN_TYPE_GUESSED");
ok(
  "the guess is labelled a guess",
  find(vars, "TF_VARGEN_TYPE_GUESSED")?.detail.includes("a guess and not an analysis") === true,
);
fires("generated variables", vars, "TF_VARGEN_NO_DEFAULTS");
ok(
  "it warns that a required variable prompts",
  find(vars, "TF_VARGEN_NO_DEFAULTS")?.detail.includes("-input=false") === true,
);
fires("generated variables", vars, "TF_VARGEN_ADD_VALIDATION");
silent("no credentials here", vars, "TF_VARGEN_SENSITIVE");

// Type inference, each rule with its own case.
const iterated = generateVariablesFile("locals {\n  x = [for z in var.zones : z]\n}");
ok("an iterated variable guesses a list", out(iterated).includes("type        = list(string)"));
const indexed = generateVariablesFile('locals {\n  x = var.subnets[0]\n}');
ok("an indexed variable guesses a list", out(indexed).includes("type        = list(string)"));
const mapped = generateVariablesFile('locals {\n  x = lookup(var.tags, "env", "")\n}');
ok("a map function guesses a map", out(mapped).includes("type        = map(string)"));
const conditional = generateVariablesFile("locals {\n  x = var.enabled ? 1 : 0\n}");
ok("a condition guesses bool", out(conditional).includes("type        = bool"));

const secret = generateVariablesFile('resource "aws_db_instance" "m" {\n  password = var.db_password\n}');
ok("a credential is marked sensitive", out(secret).includes("sensitive   = true"));
fires("a credential", secret, "TF_VARGEN_SENSITIVE");
ok(
  "it says sensitive does not protect state",
  find(secret, "TF_VARGEN_SENSITIVE")?.detail.includes("nothing about state") === true,
);

const partly = generateVariablesFile(`variable "ami_id" {
  type = string
}

resource "aws_instance" "web" {
  ami           = var.ami_id
  instance_type = var.instance_type
}
`);
fires("some already declared", partly, "TF_VARGEN_ALREADY_DECLARED");
ok("only the missing one is generated", partly.verdict.title === "1 variable to declare");
ok("and the declared one is not", !out(partly).includes('variable "ami_id" {'));

const allDeclared = generateVariablesFile(`variable "ami_id" {
  type = string
}

resource "aws_instance" "web" {
  ami = var.ami_id
}
`);
ok("nothing to generate is ok", allDeclared.verdict.ok);
ok("and says so", allDeclared.verdict.title === "Every variable used here is declared");

// ===========================================================================
// 4. Unused declarations
// ===========================================================================

ok("empty is not ok", !lintUnusedDeclarations("").verdict.ok);
ok(
  "nothing declared is reported",
  lintUnusedDeclarations('resource "aws_s3_bucket" "a" {}').verdict.title === "Nothing to check",
);

const clean = lintUnusedDeclarations(`variable "name" {
  type = string
}

locals {
  full = "prefix-${"${var.name}"}"
}

resource "aws_s3_bucket" "a" {
  bucket = local.full
}
`);
ok("a clean module is ok", clean.verdict.ok);
ok("and says so", clean.verdict.title.startsWith("Nothing declared is unused"));
silent("clean", clean, "TF_LINT_UNUSED_VARIABLE");
silent("clean", clean, "TF_LINT_UNUSED_LOCAL");
silent("clean", clean, "TF_LINT_UNDECLARED_VARIABLE");
fires("clean still carries the scope caveat", clean, "TF_LINT_ONE_FILE_ONLY");
ok(
  "the caveat explains a module is a directory",
  find(clean, "TF_LINT_ONE_FILE_ONLY")?.detail.includes("every .tf file in its directory") === true,
);

const unusedVar = lintUnusedDeclarations(`variable "unused" {
  type = string
}

resource "aws_s3_bucket" "a" {
  bucket = "x"
}
`);
fires("an unused variable", unusedVar, "TF_LINT_UNUSED_VARIABLE");
ok(
  "the advice differs for a shared module",
  find(unusedVar, "TF_LINT_UNUSED_VARIABLE")?.detail.includes("published interface") === true,
);
ok(
  "the fix mentions a major version",
  find(unusedVar, "TF_LINT_UNUSED_VARIABLE")?.fix.includes("major version") === true,
);

const unusedLocal = lintUnusedDeclarations(`locals {
  used   = "a"
  unused = "b"
}

output "o" {
  value = local.used
}
`);
fires("an unused local", unusedLocal, "TF_LINT_UNUSED_LOCAL");
ok("only the unused one", unusedLocal.findings.filter((f) => f.id === "TF_LINT_UNUSED_LOCAL").length === 1);
ok("it names it", find(unusedLocal, "TF_LINT_UNUSED_LOCAL")?.resource === "local.unused");
ok("an unused local is low", find(unusedLocal, "TF_LINT_UNUSED_LOCAL")?.severity === "low");

const unusedData = lintUnusedDeclarations(`data "aws_ami" "ubuntu" {
  most_recent = true
}

resource "aws_s3_bucket" "a" {
  bucket = "x"
}
`);
fires("an unused data source", unusedData, "TF_LINT_UNUSED_DATA");
ok("it is a cost finding", find(unusedData, "TF_LINT_UNUSED_DATA")?.lens === "cost");
ok(
  "it says a data source costs an API call per plan",
  find(unusedData, "TF_LINT_UNUSED_DATA")?.detail.includes("rate limit") === true,
);
silent(
  "a used data source",
  lintUnusedDeclarations(`data "aws_ami" "ubuntu" {
  most_recent = true
}

resource "aws_instance" "a" {
  ami = data.aws_ami.ubuntu.id
}
`),
  "TF_LINT_UNUSED_DATA",
);

const undeclared = lintUnusedDeclarations(`variable "declared" {
  type = string
}

resource "aws_s3_bucket" "a" {
  bucket = var.declared
  tags   = var.missing
}
`);
fires("an undeclared variable", undeclared, "TF_LINT_UNDECLARED_VARIABLE");
ok("it is high", find(undeclared, "TF_LINT_UNDECLARED_VARIABLE")?.severity === "high");
ok("it names the right one", find(undeclared, "TF_LINT_UNDECLARED_VARIABLE")?.resource === "var.missing");

const undeclaredLocal = lintUnusedDeclarations(`variable "a" {
  type = string
}

resource "aws_s3_bucket" "b" {
  bucket = local.nope
  tags   = var.a
}
`);
fires("an undeclared local", undeclaredLocal, "TF_LINT_UNDECLARED_LOCAL");

// ===========================================================================
// 5. atlantis.yaml
// ===========================================================================

ok("empty is not ok", !generateAtlantisConfig("").verdict.ok);
ok(
  "only comments is reported",
  generateAtlantisConfig("# nothing\n").verdict.title === "No directories",
);

const atlantis = generateAtlantisConfig(`environments/prod
environments/staging
`);
ok("the verdict counts projects", atlantis.verdict.title === "2 projects");
ok("version 3 is emitted", out(atlantis).startsWith("version: 3"));
ok("both directories appear", out(atlantis).includes("dir: environments/prod"));
ok("names are derived", out(atlantis).includes("name: environments-prod"));
ok("a version pin is included", out(atlantis).includes("terraform_version:"));
ok("apply requirements are included", out(atlantis).includes("apply_requirements: [approved, mergeable]"));
ok("it is never marked ok", !atlantis.verdict.ok);

// The trap.
fires("any config", atlantis, "TF_ATLANTIS_WHEN_MODIFIED_RELATIVE");
ok("it is critical", find(atlantis, "TF_ATLANTIS_WHEN_MODIFIED_RELATIVE")?.severity === "critical");
ok(
  "it says the pull request shows no plan",
  find(atlantis, "TF_ATLANTIS_WHEN_MODIFIED_RELATIVE")?.detail.includes("looks safe to merge") === true,
);
ok(
  "the generated file names the module path",
  out(atlantis).includes("../../modules/**/*.tf"),
);
ok(
  "and the note admits the path is a guess",
  (atlantis.formattedNote ?? "").includes("guess at your layout"),
);

fires("any config", atlantis, "TF_ATLANTIS_REPO_ROOT");
ok(
  "it says a copy in a subdirectory is ignored silently",
  find(atlantis, "TF_ATLANTIS_REPO_ROOT")?.detail.includes("ignored silently") === true,
);
fires("any config", atlantis, "TF_ATLANTIS_SERVER_SIDE_GATES");
ok(
  "it says one bad key stops every project",
  find(atlantis, "TF_ATLANTIS_SERVER_SIDE_GATES")?.detail.includes("stops every project") === true,
);
fires("any config", atlantis, "TF_ATLANTIS_PIN_VERSION");
ok(
  "the version note explains the one-way state upgrade",
  find(atlantis, "TF_ATLANTIS_PIN_VERSION")?.detail.includes("cannot be read by an older one") === true,
);
silent("no workspaces", atlantis, "TF_ATLANTIS_WORKSPACE_STATE");
silent("distinct directories", atlantis, "TF_ATLANTIS_DUPLICATE_PROJECT");

const workspaces = generateAtlantisConfig(`infra prod
infra staging
`);
ok("a workspace is emitted", out(workspaces).includes("workspace: prod"));
ok("names include the workspace", out(workspaces).includes("name: infra-prod"));
fires("workspaces", workspaces, "TF_ATLANTIS_WORKSPACE_STATE");
ok(
  "it says the workspace must already exist",
  find(workspaces, "TF_ATLANTIS_WORKSPACE_STATE")?.detail.includes("workspace select") === true,
);
ok("two projects from one directory", workspaces.verdict.title === "2 projects");

const dupes = generateAtlantisConfig(`environments/prod
environments/prod
`);
fires("a duplicate project", dupes, "TF_ATLANTIS_DUPLICATE_PROJECT");
ok(
  "it explains the lock",
  find(dupes, "TF_ATLANTIS_DUPLICATE_PROJECT")?.detail.includes("lock") === true,
);
ok("only one project is emitted", dupes.verdict.title === "1 project");

// Leading and trailing slashes are normalised, so ./a/ and a are one project.
const slashes = generateAtlantisConfig(`./environments/prod/
environments/prod
`);
fires("a duplicate written differently", slashes, "TF_ATLANTIS_DUPLICATE_PROJECT");

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform blocks checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
