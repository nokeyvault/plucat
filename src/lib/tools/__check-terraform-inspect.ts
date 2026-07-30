// Harness for the four Terraform inspectors.
//
// The three things most worth asserting:
//
//   1. **The version-only-works-for-registry rule.** `version` on a git source
//      is the most common Terraform module mistake and it is invisible in
//      review, because the line looks exactly like a correct pin. Both halves
//      are asserted: it fires on git and does NOT fire on registry.
//
//   2. **A backend cannot interpolate.** Not "the variable is undefined" but
//      "the expression language does not exist yet". A checker that only looks
//      for `${` misses `var.x` written bare, so both forms are asserted.
//
//   3. **Every finding has a negative control.** A naming checker that warns on
//      every name, or an unpinned-module check that fires on a correctly pinned
//      one, gets ignored. Each positive below is paired.
//
// Run:
//   npx esbuild src/lib/tools/__check-terraform-inspect.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ti.mjs" \
//     && node "$TEMP/ti.mjs"

import {
  convertHclToJson, validateModuleSources, decodeBackendConfig, validateNaming,
} from "./terraform-inspect";
import type { AnalysisResult } from "./findings";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const hit = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} fires`, has(r, id));
const miss = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} does NOT fire`, !has(r, id));
const NL = String.fromCharCode(10);
const tf = (...lines: string[]) => lines.join(NL);

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["hcl-json", convertHclToJson], ["module-source", validateModuleSources],
  ["backend", decodeBackendConfig], ["naming", validateNaming],
];

// ===========================================================================
// 1. Module sources: the version rule, and every pinning shape
// ===========================================================================

const mod = (body: string[]) => tf('module "vpc" {', ...body.map((l) => "  " + l), "}");

// A correctly pinned registry module. The control for everything below.
const registryPinned = validateModuleSources(mod([
  'source  = "terraform-aws-modules/vpc/aws"',
  'version = "~> 5.0"',
]));
ok("a pinned registry module passes", registryPinned.verdict.ok);
miss("pinned registry: no unpinned warning", registryPinned, "TF-MOD-REGISTRY-UNPINNED");
miss("pinned registry: version is not reported as ignored", registryPinned, "TF-MOD-VERSION-IGNORED");
ok("and the source is classified as registry", (registryPinned.formatted ?? "").includes("registry"));

// The headline mistake: version on a git source.
const gitWithVersion = validateModuleSources(mod([
  'source  = "git::https://github.com/org/repo.git"',
  'version = "1.2.3"',
]));
hit("version on a git source", gitWithVersion, "TF-MOD-VERSION-IGNORED");
ok("and it is critical, not advisory", gitWithVersion.findings.some(
  (f) => f.id === "TF-MOD-VERSION-IGNORED" && f.severity === "critical"));
ok("and the fix names ?ref= rather than just removing version",
  gitWithVersion.findings.some((f) => f.id === "TF-MOD-VERSION-IGNORED" && f.fix.includes("?ref=")));

// Registry with no version.
hit("registry with no version", validateModuleSources(mod(['source = "terraform-aws-modules/vpc/aws"'])), "TF-MOD-REGISTRY-UNPINNED");

// Git pinning, all three shapes.
hit("git with no ref", validateModuleSources(mod(['source = "git::https://github.com/org/repo.git"'])), "TF-MOD-GIT-UNPINNED");
miss("git with a tag ref", validateModuleSources(mod(['source = "git::https://github.com/org/repo.git?ref=v1.2.3"'])), "TF-MOD-GIT-UNPINNED");
// A branch ref is in the ref position and is not a pin. This is the subtle one.
hit("git pinned to main", validateModuleSources(mod(['source = "git::https://github.com/org/repo.git?ref=main"'])), "TF-MOD-GIT-BRANCH-REF");
miss("git pinned to a tag is not a branch", validateModuleSources(mod(['source = "git::https://github.com/org/repo.git?ref=v1.2.3"'])), "TF-MOD-GIT-BRANCH-REF");

// A source that is not a literal cannot work, because it is read before
// evaluation. Distinct from a missing source.
hit("an interpolated source", validateModuleSources(mod(['source = "${var.registry}/vpc/aws"'])), "TF-MOD-NO-SOURCE");
hit("no source at all", validateModuleSources(mod(['version = "1.0"'])), "TF-MOD-NO-SOURCE");

// Classification.
miss("a local path is not unrecognised", validateModuleSources(mod(['source = "./modules/vpc"'])), "TF-MOD-SOURCE-UNRECOGNISED");
hit("a local path is reported as local", validateModuleSources(mod(['source = "./modules/vpc"'])), "TF-MOD-LOCAL");
// A two-part address is not a valid registry address, and is the usual typo.
hit("a two-part address is unrecognised", validateModuleSources(mod(['source = "org/repo"'])), "TF-MOD-SOURCE-UNRECOGNISED");
// A path without ./ is read as a registry address, not a local one.
hit("a bare relative path is not local", validateModuleSources(mod(['source = "modules/vpc"'])), "TF-MOD-SOURCE-UNRECOGNISED");

same("no module blocks is reported, not crashed",
  validateModuleSources('resource "aws_s3_bucket" "b" {}').findings.some((f) => f.id === "TF-MOD-NONE"), true);

// Several modules in one file are all checked.
const twoModules = validateModuleSources(tf(
  'module "a" {', '  source = "terraform-aws-modules/vpc/aws"', '}',
  'module "b" {', '  source = "git::https://github.com/org/r.git"', '}',
));
hit("the registry one is flagged", twoModules, "TF-MOD-REGISTRY-UNPINNED");
hit("and the git one is too", twoModules, "TF-MOD-GIT-UNPINNED");

// ===========================================================================
// 2. Backend: interpolation, locking, encryption
// ===========================================================================

const backend = (kind: string, body: string[]) => tf(
  "terraform {", `  backend "${kind}" {`, ...body.map((l) => "    " + l), "  }", "}",
);

const s3Good = decodeBackendConfig(backend("s3", [
  'bucket       = "my-state"',
  'key          = "prod/terraform.tfstate"',
  'region       = "eu-west-1"',
  "encrypt      = true",
  "use_lockfile = true",
]));
ok("a well-configured S3 backend passes", s3Good.verdict.ok);
miss("good S3: no locking warning", s3Good, "TF-BACKEND-S3-NO-LOCK");
miss("good S3: no encryption warning", s3Good, "TF-BACKEND-S3-NO-ENCRYPT");
miss("good S3: key is present", s3Good, "TF-BACKEND-S3-NO-KEY");

// Locking is the most damaging omission, so it must be critical.
const noLock = decodeBackendConfig(backend("s3", [
  'bucket  = "my-state"', 'key = "p/t.tfstate"', "encrypt = true",
]));
hit("no locking is flagged", noLock, "TF-BACKEND-S3-NO-LOCK");
ok("and it is critical", noLock.findings.some((f) => f.id === "TF-BACKEND-S3-NO-LOCK" && f.severity === "critical"));
// The older dynamodb_table also counts as locking.
miss("dynamodb_table satisfies locking", decodeBackendConfig(backend("s3", [
  'bucket = "b"', 'key = "k"', "encrypt = true", 'dynamodb_table = "locks"',
])), "TF-BACKEND-S3-NO-LOCK");

hit("encrypt absent is flagged", noLock === undefined ? s3Good : decodeBackendConfig(backend("s3", [
  'bucket = "b"', 'key = "k"', "use_lockfile = true",
])), "TF-BACKEND-S3-NO-ENCRYPT");
hit("encrypt false is flagged", decodeBackendConfig(backend("s3", [
  'bucket = "b"', 'key = "k"', "encrypt = false", "use_lockfile = true",
])), "TF-BACKEND-S3-NO-ENCRYPT");

// Interpolation in a backend, in BOTH forms. A checker looking only for ${
// misses the bare reference, which is the form people actually write.
hit("interpolated backend value", decodeBackendConfig(backend("s3", [
  'bucket = "${var.state_bucket}"', 'key = "k"', "encrypt = true", "use_lockfile = true",
])), "TF-BACKEND-INTERPOLATION");
hit("bare var reference in a backend", decodeBackendConfig(backend("s3", [
  "bucket = var.state_bucket", 'key = "k"', "encrypt = true", "use_lockfile = true",
])), "TF-BACKEND-INTERPOLATION");
hit("a local reference too", decodeBackendConfig(backend("s3", [
  "bucket = local.bucket", 'key = "k"', "encrypt = true", "use_lockfile = true",
])), "TF-BACKEND-INTERPOLATION");
miss("literal values do not trigger it", s3Good, "TF-BACKEND-INTERPOLATION");

// An empty backend is a partial configuration, which is deliberate.
hit("an empty backend is a partial config", decodeBackendConfig(backend("s3", [])), "TF-BACKEND-PARTIAL");
miss("a populated backend is not", s3Good, "TF-BACKEND-PARTIAL");

hit("no backend at all", decodeBackendConfig('resource "aws_s3_bucket" "b" {}'), "TF-BACKEND-NONE");
hit("an explicit local backend", decodeBackendConfig(backend("local", ['path = "t.tfstate"'])), "TF-BACKEND-LOCAL");

// cloud and backend cannot coexist.
hit("cloud plus backend", decodeBackendConfig(tf(
  "terraform {", '  cloud {', '    organization = "org"', "  }",
  '  backend "s3" {', '    bucket = "b"', "  }", "}",
)), "TF-BACKEND-CLOUD-CONFLICT");
miss("cloud alone is fine", decodeBackendConfig(tf(
  "terraform {", "  cloud {", '    organization = "org"', "  }", "}",
)), "TF-BACKEND-CLOUD-CONFLICT");

// A credential in a backend must never be echoed into the output.
const withToken = decodeBackendConfig(backend("http", [
  'address = "https://example.com/state"',
  'password = "s3cr3t-do-not-print-this"',
]));
ok("a backend password is not echoed", !JSON.stringify(withToken).includes("s3cr3t-do-not-print-this"));
ok("and is shown as hidden", (withToken.formatted ?? "").includes("(hidden)"));

// State sensitivity is always stated, because sensitive() does not cover it.
hit("state sensitivity is always noted", s3Good, "TF-BACKEND-STATE-IS-SENSITIVE");

// ===========================================================================
// 3. Naming
// ===========================================================================

const clean = validateNaming(tf(
  'resource "aws_s3_bucket" "logs" {}',
  'variable "region" {}',
  'output "bucket_arn" {}',
));
ok("clean names pass", clean.verdict.ok);
miss("clean: no hyphen warning", clean, "TF-NAME-HYPHEN");
miss("clean: no uppercase warning", clean, "TF-NAME-UPPERCASE");
miss("clean: no redundancy warning", clean, "TF-NAME-REDUNDANT");

// A hyphen is a correctness problem, not a style one: the reference does not
// parse. That is why it is high rather than low.
const hyphen = validateNaming('resource "aws_s3_bucket" "my-logs" {}');
hit("a hyphenated name", hyphen, "TF-NAME-HYPHEN");
ok("and it is high, because the reference cannot parse",
  hyphen.findings.some((f) => f.id === "TF-NAME-HYPHEN" && f.severity === "high"));

hit("an uppercase name", validateNaming('resource "aws_s3_bucket" "MyLogs" {}'), "TF-NAME-UPPERCASE");
hit("a leading digit is a parse error", validateNaming('resource "aws_s3_bucket" "2nd_bucket" {}'), "TF-NAME-INVALID-START");
miss("a leading underscore is legal", validateNaming('resource "aws_s3_bucket" "_internal" {}'), "TF-NAME-INVALID-START");

// Redundancy: aws_s3_bucket.bucket repeats "bucket".
hit("a name repeating the resource type", validateNaming('resource "aws_s3_bucket" "bucket" {}'), "TF-NAME-REDUNDANT");
miss("a name that does not", validateNaming('resource "aws_s3_bucket" "logs" {}'), "TF-NAME-REDUNDANT");

hit("a numbered name", validateNaming('resource "aws_instance" "web_1" {}'), "TF-NAME-NUMBERED");
miss("an unnumbered name", clean, "TF-NAME-NUMBERED");

// Duplicates across the file, which Terraform rejects and which look fine
// individually.
const dupe = validateNaming(tf(
  'resource "aws_s3_bucket" "logs" {}',
  'resource "aws_s3_bucket" "logs" {}',
));
hit("a duplicate address", dupe, "TF-NAME-DUPLICATE");
// Same name, different type, is NOT a duplicate.
miss("same name on a different type is fine", validateNaming(tf(
  'resource "aws_s3_bucket" "logs" {}',
  'resource "aws_cloudwatch_log_group" "logs" {}',
)), "TF-NAME-DUPLICATE");

// Nested blocks must not be treated as named declarations.
miss("a nested block is not checked as a name", validateNaming(tf(
  'resource "aws_security_group" "web" {',
  "  ingress {", "    from_port = 80", "  }",
  "}",
)), "TF-NAME-INVALID-START");

// ===========================================================================
// 4. HCL to JSON
// ===========================================================================

const j = convertHclToJson(tf(
  'resource "aws_s3_bucket" "logs" {',
  '  bucket = "my-logs"',
  "  versioning = true",
  "}",
));
ok("the JSON parses", (() => { try { JSON.parse(j.formatted ?? ""); return true; } catch { return false; } })());
const parsedJson = JSON.parse(j.formatted ?? "{}");
ok("nesting is type then label", parsedJson.resource?.aws_s3_bucket?.logs !== undefined);
same("a literal string survives", parsedJson.resource.aws_s3_bucket.logs.bucket, "my-logs");
same("a boolean survives as a boolean", parsedJson.resource.aws_s3_bucket.logs.versioning, true);
miss("no expressions means no warning", j, "TF-JSON-EXPRESSIONS");

// An expression has to become a string, and that is lossy.
const withExpr = convertHclToJson(tf(
  'resource "aws_s3_bucket" "logs" {', "  bucket = var.name", "}",
));
hit("an expression is reported as lossy", withExpr, "TF-JSON-EXPRESSIONS");
ok("and it is wrapped for JSON syntax",
  JSON.parse(withExpr.formatted ?? "{}").resource.aws_s3_bucket.logs.bucket === "${var.name}");

hit("the .tf.json extension is always mentioned", j, "TF-JSON-EQUIVALENT");

// ===========================================================================
// 5. Nothing throws, nothing renders junk
// ===========================================================================

const NASTY = [
  "", " ", NL, "{", "}", "resource", 'resource "a"', 'resource "a" "b"',
  'resource "a" "b" {', "terraform {", "terraform { backend {} }",
  "# comment only", "/* unterminated", 'x = "', "module {}", "= =",
  String.fromCharCode(0xfeff) + 'resource "a" "b" {}',
];

let threw = 0;
let junk = 0;
for (const [name, fn] of ALL) {
  for (const input of NASTY) {
    let r: AnalysisResult;
    try {
      r = fn(input);
    } catch (e) {
      failures.push(`${name} threw on ${JSON.stringify(input)}: ${String(e)}`);
      threw += 1;
      continue;
    }
    const text = r.verdict.title + r.verdict.detail + (r.formatted ?? "")
      + r.findings.map((x) => x.title + x.detail + x.fix).join("");
    if (/NaN|Infinity|\[object Object\]|undefined/.test(text)) {
      failures.push(`${name} rendered junk for ${JSON.stringify(input)}`);
      junk += 1;
    }
    if (typeof r.verdict.title !== "string" || r.verdict.title.trim() === "") {
      failures.push(`${name} returned a blank verdict for ${JSON.stringify(input)}`);
    }
  }
}
same("nothing throws on hostile input", threw, 0);
same("no NaN, Infinity, undefined or [object Object] reaches the reader", junk, 0);

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} terraform inspect checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
