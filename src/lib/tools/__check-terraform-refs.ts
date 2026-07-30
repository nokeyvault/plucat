// Harness for terraform-refs.ts.
//
// The three things pinned hardest, because all three are places where the
// obvious reading is the wrong one:
//
//   1. `~> 1.2` and `~> 1.2.0` allow DIFFERENT things. Two components lets the
//      minor move; three components lets only the patch move. Every assertion
//      about the pessimistic operator is really about that pair.
//   2. `newbits` in cidrsubnet is ADDED to the prefix. The arithmetic is checked
//      against hand-worked values rather than against a second call of the
//      same function, which would prove nothing.
//   3. An import id is not the resource name. aws_sqs_queue imports by queue
//      URL and aws_iam_role by name while aws_iam_policy takes an ARN, so the
//      table is asserted directly.

import {
  parseVersionConstraints,
  parseResourceAddresses,
  calculateCidrFunctions,
  generateImportBlocks,
} from "./terraform-refs";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};
const ids = (r: AnalysisResult) => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string) => ids(r).includes(id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));

// ===========================================================================
// 1. Version constraints
// ===========================================================================

ok("empty is not ok", !parseVersionConstraints("").verdict.ok);
ok("empty has no findings", parseVersionConstraints("").findings.length === 0);
ok(
  "no constraints in a block is reported",
  parseVersionConstraints('terraform {\n  backend "s3" {}\n}').verdict.title ===
    "No version constraints found",
);

// --- the pessimistic operator ----------------------------------------------

const twoPart = parseVersionConstraints('"~> 5.0"');
fires("~> 5.0", twoPart, "TF_VER_PESSIMISTIC_MINOR");
silent("~> 5.0", twoPart, "TF_VER_PESSIMISTIC_PATCH");
ok(
  "~> 5.0 excludes 6.0.0",
  find(twoPart, "TF_VER_PESSIMISTIC_MINOR")?.title.includes("not including 6.0.0") === true,
);
ok(
  "~> 5.0 renders its window",
  (twoPart.formatted ?? "").includes("allows >= 5.0.0 and < 6.0.0"),
);
silent("~> 5.0 is bounded", twoPart, "TF_VER_NO_UPPER");

const threePart = parseVersionConstraints('"~> 5.2.0"');
fires("~> 5.2.0", threePart, "TF_VER_PESSIMISTIC_PATCH");
silent("~> 5.2.0", threePart, "TF_VER_PESSIMISTIC_MINOR");
ok(
  "~> 5.2.0 excludes 5.3.0",
  find(threePart, "TF_VER_PESSIMISTIC_PATCH")?.title.includes("not including 5.3.0") === true,
);
ok(
  "~> 5.2.0 renders its window",
  (threePart.formatted ?? "").includes("allows >= 5.2.0 and < 5.3.0"),
);
ok(
  "~> 5.2.0 suggests the two-part form",
  find(threePart, "TF_VER_PESSIMISTIC_PATCH")?.fix.includes('"~> 5.2"') === true,
);

const onePart = parseVersionConstraints('"~> 5"');
fires("~> 5", onePart, "TF_VER_PESSIMISTIC_ONE_PART");
silent("~> 5", onePart, "TF_VER_PESSIMISTIC_MINOR");
silent("~> 5", onePart, "TF_VER_PESSIMISTIC_PATCH");

// --- unbounded and exact ---------------------------------------------------

const open = parseVersionConstraints('">= 1.5.0"');
fires(">= 1.5.0", open, "TF_VER_NO_UPPER");
ok(
  "an unbounded bare constraint is medium",
  find(open, "TF_VER_NO_UPPER")?.severity === "medium",
);
ok(
  "the fix suggests the next major",
  find(open, "TF_VER_NO_UPPER")?.fix.includes("< 2.0.0") === true,
);

const bounded = parseVersionConstraints('">= 1.5.0, < 2.0.0"');
silent(">= 1.5.0, < 2.0.0", bounded, "TF_VER_NO_UPPER");
silent(">= 1.5.0, < 2.0.0", bounded, "TF_VER_IMPOSSIBLE");
ok("a bounded range is ok", bounded.verdict.ok);

const exact = parseVersionConstraints('"= 1.5.7"');
fires("= 1.5.7", exact, "TF_VER_EXACT");
silent("= 1.5.7 is bounded", exact, "TF_VER_NO_UPPER");

const bare = parseVersionConstraints('"1.5.7"');
fires("a bare version means =", bare, "TF_VER_EXACT");

// --- contradictions, prereleases, junk -------------------------------------

const impossible = parseVersionConstraints('">= 2.0.0, < 1.0.0"');
fires("contradiction", impossible, "TF_VER_IMPOSSIBLE");
ok("a contradiction is not ok", !impossible.verdict.ok);
ok(
  "a contradiction is critical",
  find(impossible, "TF_VER_IMPOSSIBLE")?.severity === "critical",
);
// Touching bounds are also impossible: >= 2.0.0 with < 2.0.0 admits nothing.
fires("touching bounds", parseVersionConstraints('">= 2.0.0, < 2.0.0"'), "TF_VER_IMPOSSIBLE");
// Differing only in the patch component, so the comparison must look at all
// three. Comparing majors and minors alone would call this range satisfiable.
fires("a patch-only contradiction", parseVersionConstraints('">= 1.0.5, < 1.0.3"'), "TF_VER_IMPOSSIBLE");
silent("a patch-only real range", parseVersionConstraints('">= 1.0.3, < 1.0.5"'), "TF_VER_IMPOSSIBLE");
silent("a real range", bounded, "TF_VER_IMPOSSIBLE");

const pre = parseVersionConstraints('">= 1.0.0-beta1"');
fires("prerelease", pre, "TF_VER_PRERELEASE");
silent("released version", bounded, "TF_VER_PRERELEASE");

const junk = parseVersionConstraints('"v1.5"');
fires("a leading v", junk, "TF_VER_INVALID");
ok("invalid is not ok", !junk.verdict.ok);
silent("valid", bounded, "TF_VER_INVALID");
fires("a wildcard", parseVersionConstraints('"1.5.*"'), "TF_VER_INVALID");

// --- reading a real terraform block ----------------------------------------

const block = parseVersionConstraints(`terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    random = "~> 3.6"
  }
}
`);
fires("core unbounded", block, "TF_VER_CORE_NO_UPPER");
ok(
  "the core advice differs from the provider advice",
  find(block, "TF_VER_CORE_NO_UPPER")?.detail.includes("colleague") === true,
);
ok(
  "the aws provider constraint is read out of the nested object",
  (block.formatted ?? "").includes("provider aws: ~> 5.0"),
);
ok(
  "a provider written as a bare string is read too",
  (block.formatted ?? "").includes("provider random: ~> 3.6"),
);
ok(
  "both providers are bounded so neither is flagged",
  !has(block, "TF_VER_NO_UPPER"),
);

const moduleVersion = parseVersionConstraints(`module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = ">= 5.0"
}
`);
fires("unbounded module", moduleVersion, "TF_VER_NO_UPPER");
ok(
  "the module is named",
  find(moduleVersion, "TF_VER_NO_UPPER")?.resource === "module vpc",
);

// ===========================================================================
// 2. Resource addresses
// ===========================================================================

ok("empty is not ok", !parseResourceAddresses("").verdict.ok);

const plain = parseResourceAddresses("aws_s3_bucket.logs");
ok("a plain address is ok", plain.verdict.ok);
ok("a plain address has one step", (plain.formatted ?? "").includes("1. resource"));
silent("a plain address", plain, "TF_ADDR_SHELL_QUOTING");
silent("a plain address", plain, "TF_ADDR_INVALID");
silent("a plain address", plain, "TF_ADDR_ATTRIBUTE_SUFFIX");

const nested = parseResourceAddresses('module.vpc.aws_subnet.private["eu-west-1a"]');
ok("a module address is ok", nested.verdict.ok);
fires("a for_each key", nested, "TF_ADDR_FOREACH_KEY");
silent("a for_each key is not a count index", nested, "TF_ADDR_COUNT_INDEX");
fires("brackets need quoting", nested, "TF_ADDR_SHELL_QUOTING");
ok(
  "the quoting fix uses single quotes",
  find(nested, "TF_ADDR_SHELL_QUOTING")?.fix.includes(
    "'module.vpc.aws_subnet.private[\"eu-west-1a\"]'",
  ) === true,
);
ok(
  "the quoting detail mentions the quotes as well as the brackets",
  find(nested, "TF_ADDR_SHELL_QUOTING")?.detail.includes("double quotes") === true,
);
ok(
  "both steps are broken out",
  (nested.formatted ?? "").includes("module.vpc") &&
    (nested.formatted ?? "").includes('aws_subnet.private["eu-west-1a"]'),
);

const counted = parseResourceAddresses("aws_instance.web[0]");
fires("a numeric key", counted, "TF_ADDR_COUNT_INDEX");
silent("a numeric key is not a for_each key", counted, "TF_ADDR_FOREACH_KEY");
ok(
  "the count index warns about renumbering",
  find(counted, "TF_ADDR_COUNT_INDEX")?.detail.includes("renumbers") === true,
);
fires("brackets alone still need quoting", counted, "TF_ADDR_SHELL_QUOTING");
ok(
  "without quotes the detail talks about globbing",
  find(counted, "TF_ADDR_SHELL_QUOTING")?.detail.includes("glob") === true,
);

// An attribute suffix is the mistake behind "terraform state show X.id".
const withAttr = parseResourceAddresses("aws_instance.web.id");
fires("attribute suffix", withAttr, "TF_ADDR_ATTRIBUTE_SUFFIX");
ok("an attribute suffix is not ok", !withAttr.verdict.ok);
ok(
  "the fix gives the address without the attribute",
  find(withAttr, "TF_ADDR_ATTRIBUTE_SUFFIX")?.fix.includes("aws_instance.web for CLI") === true,
);

const dataAddr = parseResourceAddresses("data.aws_ami.ubuntu");
fires("a data source", dataAddr, "TF_ADDR_DATA_SOURCE");
silent("a data source is a valid address", dataAddr, "TF_ADDR_INVALID");
silent("data.aws_ami.ubuntu has no trailing attribute", dataAddr, "TF_ADDR_ATTRIBUTE_SUFFIX");
silent("a resource is not a data source", plain, "TF_ADDR_DATA_SOURCE");
fires("a data attribute suffix", parseResourceAddresses("data.aws_ami.ubuntu.id"), "TF_ADDR_ATTRIBUTE_SUFFIX");

const moduleOnly = parseResourceAddresses("module.vpc");
fires("a module-only address", moduleOnly, "TF_ADDR_MODULE_ONLY");
ok(
  "it says state show will not take it",
  find(moduleOnly, "TF_ADDR_MODULE_ONLY")?.detail.includes("state show") === true,
);
silent("a resource address", plain, "TF_ADDR_MODULE_ONLY");

const badAddr = parseResourceAddresses("aws_s3_bucket");
fires("a type with no name", badAddr, "TF_ADDR_INVALID");
fires("two dots together", parseResourceAddresses("aws_s3_bucket..logs"), "TF_ADDR_INVALID");
fires("unbalanced brackets", parseResourceAddresses("aws_instance.web[0"), "TF_ADDR_INVALID");
fires("module with no name", parseResourceAddresses("module"), "TF_ADDR_INVALID");
fires("a non-numeric bare key", parseResourceAddresses("aws_instance.web[abc]"), "TF_ADDR_INVALID");

// Several addresses at once, and the count in the verdict.
const many = parseResourceAddresses(`# a comment
aws_s3_bucket.logs
module.vpc.aws_subnet.private["a"]

aws_s3_bucket
`);
ok("the verdict counts only the valid ones", many.verdict.title === "2 of 3 lines are addresses");

// ===========================================================================
// 3. cidrsubnet / cidrhost
// ===========================================================================

ok("empty is not ok", !calculateCidrFunctions("").verdict.ok);
ok(
  "no calls is reported",
  calculateCidrFunctions("just some text").verdict.title ===
    "No cidr function calls found",
);

// Hand-worked values. 10.0.0.0/16 with 8 newbits gives /24s stepping by 256.
const s0 = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 8, 0)');
ok("netnum 0 is 10.0.0.0/24", (s0.formatted ?? "").includes("=>  10.0.0.0/24"));
const s3 = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 8, 3)');
ok("netnum 3 is 10.0.3.0/24", (s3.formatted ?? "").includes("=>  10.0.3.0/24"));
const s255 = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 8, 255)');
ok("netnum 255 is 10.0.255.0/24", (s255.formatted ?? "").includes("=>  10.0.255.0/24"));
ok("a /24 reports 256 addresses", (s3.formatted ?? "").includes("256 addresses"));
ok("a /24 reports 251 usable on AWS", (s3.formatted ?? "").includes("usable 251"));

// 4 newbits from /16 gives /20s stepping by 4096, so netnum 2 is 10.0.32.0/20.
const s20 = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 4, 2)');
ok("4 newbits from /16 gives a /20", (s20.formatted ?? "").includes("=>  10.0.32.0/20"));

// A non-zero base must be respected: 172.16.32.0/20 with 4 newbits gives /24s.
const based = calculateCidrFunctions('cidrsubnet("172.16.32.0/20", 4, 5)');
ok(
  "the base network is respected",
  (based.formatted ?? "").includes("=>  172.16.37.0/24"),
);

// A negative netnum counts back from the end.
const neg = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 8, -1)');
ok("netnum -1 is the last subnet", (neg.formatted ?? "").includes("=>  10.0.255.0/24"));

// --- the newbits trap ------------------------------------------------------

const relative = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 24, 1)');
fires("newbits 24 from /16", relative, "TF_CIDR_NEWBITS_RELATIVE");
ok("it is critical", find(relative, "TF_CIDR_NEWBITS_RELATIVE")?.severity === "critical");
ok(
  "it names the correct newbits",
  find(relative, "TF_CIDR_NEWBITS_RELATIVE")?.fix.includes("newbits 8") === true,
);
ok("it is not ok", !relative.verdict.ok);
silent("a valid call", s3, "TF_CIDR_NEWBITS_RELATIVE");

// Exactly 32 is legal: a /32 is a single address.
const exact32 = calculateCidrFunctions('cidrsubnet("10.0.0.0/24", 8, 5)');
silent("prefix plus newbits of exactly 32", exact32, "TF_CIDR_NEWBITS_RELATIVE");
ok("a /32 resolves", (exact32.formatted ?? "").includes("=>  10.0.0.5/32"));

// --- netnum range ----------------------------------------------------------

const overflow = calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 2, 4)');
fires("netnum 4 with 2 newbits", overflow, "TF_CIDR_NETNUM_RANGE");
ok(
  "it says how many subnets exist",
  find(overflow, "TF_CIDR_NETNUM_RANGE")?.title.includes("4 subnets, numbered 0 to 3") === true,
);
silent("netnum 3 with 2 newbits", calculateCidrFunctions('cidrsubnet("10.0.0.0/16", 2, 3)'), "TF_CIDR_NETNUM_RANGE");

// --- host bits set below the boundary --------------------------------------

const hostBits = calculateCidrFunctions('cidrsubnet("10.0.5.0/16", 8, 1)');
fires("bits below the boundary", hostBits, "TF_CIDR_HOST_BITS_SET");
ok(
  "it names the network it behaves as",
  find(hostBits, "TF_CIDR_HOST_BITS_SET")?.detail.includes("10.0.0.0/16") === true,
);
ok(
  "and it still computes against the aligned network",
  (hostBits.formatted ?? "").includes("=>  10.0.1.0/24"),
);
silent("an aligned prefix", s3, "TF_CIDR_HOST_BITS_SET");

// --- cidrhost --------------------------------------------------------------

const host = calculateCidrFunctions('cidrhost("10.0.1.0/24", 5)');
ok("cidrhost resolves", (host.formatted ?? "").includes("=>  10.0.1.5"));
const hostNeg = calculateCidrFunctions('cidrhost("10.0.1.0/24", -1)');
ok("a negative hostnum counts back", (hostNeg.formatted ?? "").includes("=>  10.0.1.255"));
const hostBad = calculateCidrFunctions('cidrhost("10.0.1.0/24", 300)');
fires("hostnum past the end", hostBad, "TF_CIDR_HOSTNUM_RANGE");
ok(
  "it says how many addresses there are",
  find(hostBad, "TF_CIDR_HOSTNUM_RANGE")?.title.includes("256 addresses") === true,
);
silent("a valid hostnum", host, "TF_CIDR_HOSTNUM_RANGE");

// --- cidrnetmask -----------------------------------------------------------

ok(
  "cidrnetmask resolves",
  (calculateCidrFunctions('cidrnetmask("10.0.0.0/22")').formatted ?? "").includes(
    "=>  255.255.252.0",
  ),
);

// --- AWS minimums and overlaps ---------------------------------------------

const tiny = calculateCidrFunctions('cidrsubnet("10.0.0.0/24", 6, 1)');
fires("a /30", tiny, "TF_CIDR_TOO_SMALL_FOR_AWS");
silent("a /24", s3, "TF_CIDR_TOO_SMALL_FOR_AWS");
// The boundary either side of the AWS minimum. /28 is the smallest it accepts,
// so /28 must be silent and /29 must fire.
silent("a /28 exactly", calculateCidrFunctions('cidrsubnet("10.0.0.0/24", 4, 1)'), "TF_CIDR_TOO_SMALL_FOR_AWS");
fires("a /29", calculateCidrFunctions('cidrsubnet("10.0.0.0/24", 5, 1)'), "TF_CIDR_TOO_SMALL_FOR_AWS");

// Mixed newbits against the same prefix is the classic overlap.
const overlap = calculateCidrFunctions(`cidrsubnet("10.0.0.0/16", 8, 1)
cidrsubnet("10.0.0.0/16", 4, 0)
`);
fires("mixed newbits", overlap, "TF_CIDR_OVERLAP");
silent("distinct subnets", calculateCidrFunctions(`cidrsubnet("10.0.0.0/16", 8, 1)
cidrsubnet("10.0.0.0/16", 8, 2)
`), "TF_CIDR_OVERLAP");

// --- bad input -------------------------------------------------------------

fires("a bad prefix", calculateCidrFunctions('cidrsubnet("10.0.0.0", 8, 1)'), "TF_CIDR_BAD_PREFIX");
fires("an octet over 255", calculateCidrFunctions('cidrsubnet("10.0.300.0/16", 8, 1)'), "TF_CIDR_BAD_PREFIX");
fires("a length over 32", calculateCidrFunctions('cidrsubnet("10.0.0.0/40", 4, 1)'), "TF_CIDR_BAD_PREFIX");
const v6 = calculateCidrFunctions('cidrsubnet("2001:db8::/56", 8, 1)');
fires("IPv6", v6, "TF_CIDR_IPV6");
ok("IPv6 is low, not an error", find(v6, "TF_CIDR_IPV6")?.severity === "low");
ok(
  "IPv6 says the rules still apply",
  find(v6, "TF_CIDR_IPV6")?.detail.includes("128 bits") === true,
);

// Calls inside real configuration are found.
const inLocals = calculateCidrFunctions(`locals {
  private = cidrsubnet("10.0.0.0/16", 8, 1)
  public  = cidrsubnet("10.0.0.0/16", 8, 101)
}
`);
ok("both calls in a locals block resolve", (inLocals.formatted ?? "").split("\n").length === 2);
ok("the second is 10.0.101.0/24", (inLocals.formatted ?? "").includes("=>  10.0.101.0/24"));

// ===========================================================================
// 4. Import blocks
// ===========================================================================

ok("empty is not ok", !generateImportBlocks("").verdict.ok);
ok(
  "no resources is reported",
  generateImportBlocks('data "aws_ami" "x" {}').verdict.title === "No resource blocks found",
);

const oneImport = generateImportBlocks(`resource "aws_s3_bucket" "logs" {
  bucket = "my-logs"
}
`);
ok("one resource is ok", oneImport.verdict.ok);
ok(
  "the import block is generated",
  (oneImport.formatted ?? "").includes("to = aws_s3_bucket.logs"),
);
ok("the id is a placeholder", (oneImport.formatted ?? "").includes('id = "ID"'));
fires("a known id format", oneImport, "TF_IMPORT_ID_KNOWN");
ok(
  "the bucket format is stated",
  find(oneImport, "TF_IMPORT_ID_KNOWN")?.title.includes("the bucket name") === true,
);
fires("the workflow note", oneImport, "TF_IMPORT_WORKFLOW");
ok(
  "the workflow note names generate-config-out",
  find(oneImport, "TF_IMPORT_WORKFLOW")?.fix.includes("-generate-config-out") === true,
);
silent("a single resource", oneImport, "TF_IMPORT_KEEP_OR_REMOVE");

// The id table entries that surprise people.
const sqs = generateImportBlocks('resource "aws_sqs_queue" "jobs" {}');
ok(
  "sqs imports by URL",
  find(sqs, "TF_IMPORT_ID_KNOWN")?.title.includes("the queue URL") === true,
);
const role = generateImportBlocks('resource "aws_iam_role" "app" {}');
ok(
  "an iam role imports by name",
  find(role, "TF_IMPORT_ID_KNOWN")?.title.includes("the role NAME") === true,
);
const policy = generateImportBlocks('resource "aws_iam_policy" "app" {}');
ok(
  "an iam policy imports by ARN",
  find(policy, "TF_IMPORT_ID_KNOWN")?.title.includes("the policy ARN") === true,
);
const sg = generateImportBlocks('resource "aws_security_group" "web" {}');
ok(
  "a security group imports by id, not name",
  find(sg, "TF_IMPORT_ID_KNOWN")?.title.includes("not the group name") === true,
);

const unknown = generateImportBlocks('resource "acme_widget" "w" {}');
fires("an unknown type", unknown, "TF_IMPORT_ID_UNKNOWN");
silent("an unknown type has no known format", unknown, "TF_IMPORT_ID_KNOWN");
ok(
  "the unknown fix points at the provider docs",
  find(unknown, "TF_IMPORT_ID_UNKNOWN")?.fix.includes("acme_widget") === true,
);

const forEachRes = generateImportBlocks(`resource "aws_subnet" "private" {
  for_each = var.subnets
  vpc_id   = var.vpc_id
}
`);
fires("for_each", forEachRes, "TF_IMPORT_EXPANDED");
ok("an expanded resource is not ok", !forEachRes.verdict.ok);
ok(
  "the to address is keyed",
  (forEachRes.formatted ?? "").includes('to = aws_subnet.private["KEY"]'),
);
ok(
  "the fix says one block per key",
  find(forEachRes, "TF_IMPORT_EXPANDED")?.fix.includes("that-key") === true,
);

const countRes = generateImportBlocks(`resource "aws_instance" "web" {
  count = 3
}
`);
fires("count", countRes, "TF_IMPORT_EXPANDED");
ok("the to address is indexed", (countRes.formatted ?? "").includes("to = aws_instance.web[0]"));
ok(
  "the count fix says one block per index",
  find(countRes, "TF_IMPORT_EXPANDED")?.fix.includes("[0], [1]") === true,
);
silent("a plain resource", oneImport, "TF_IMPORT_EXPANDED");

const two = generateImportBlocks(`resource "aws_s3_bucket" "a" {}
resource "aws_s3_bucket" "b" {}
`);
fires("more than one resource", two, "TF_IMPORT_KEEP_OR_REMOVE");
ok("two import blocks are generated", (two.formatted ?? "").split("import {").length === 3);
ok("the verdict counts them", two.verdict.title === "2 resources, 2 straightforward");

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform refs checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
