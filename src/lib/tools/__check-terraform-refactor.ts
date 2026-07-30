// Harness for terraform-refactor.ts.
//
// What this file exists to pin:
//
//   1. `count = var.enabled ? 1 : 0` must NOT be offered for conversion. That
//      is the one count that is better than for_each, and a tool that converts
//      it makes configurations worse while looking helpful.
//   2. Every count-to-for_each conversion MUST emit the moved blocks and MUST
//      say the addresses change. Without that the tool is a recipe for
//      destroying production.
//   3. A moved block between two different resource TYPES is rejected by
//      Terraform, and a cycle is too, while a CHAIN is legal. Three outcomes
//      that look alike, so all three have assertions.
//   4. Addresses containing brackets are single-quoted in every generated
//      command, in all three command-building tools.

import {
  convertCountToForEach,
  generateMovedBlocks,
  buildStateMvCommands,
  buildTargetFlags,
  readAddressPairs,
} from "./terraform-refactor";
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
// 0. The pair reader
// ===========================================================================

const arrows = readAddressPairs(`aws_instance.old -> aws_instance.new
aws_instance.a => aws_instance.b
aws_instance.c, aws_instance.d
aws_instance.e aws_instance.f
`);
ok("all four separators are read", arrows.pairs.length === 4);
ok("nothing is rejected", arrows.bad.length === 0);
ok("the arrow form is split correctly", arrows.pairs[0]?.from === "aws_instance.old");
ok("and the right-hand side too", arrows.pairs[0]?.to === "aws_instance.new");
ok("line numbers are kept", arrows.pairs[0]?.line === 1);

const keyed = readAddressPairs('aws_instance.web[0] -> aws_instance.web["a"]\n');
ok("an index and a key are both addresses", keyed.pairs.length === 1);
ok("the key survives", keyed.pairs[0]?.to === 'aws_instance.web["a"]');

const junk = readAddressPairs(`# a comment
not an address at all
aws_instance.ok -> aws_instance.fine
`);
ok("junk is rejected", junk.bad.length === 1);
ok("and the good line is still read", junk.pairs.length === 1);
ok("a comment is skipped entirely", junk.bad[0]?.line === 2);

// ===========================================================================
// 1. count to for_each
// ===========================================================================

ok("empty is not ok", !convertCountToForEach("").verdict.ok);
ok("empty has no findings", convertCountToForEach("").findings.length === 0);
ok(
  "no blocks at all is reported",
  convertCountToForEach("some text").verdict.detail.includes("No resource, data or module"),
);
ok(
  "blocks without count are reported",
  convertCountToForEach('resource "aws_s3_bucket" "a" {\n  bucket = "x"\n}').verdict.detail.includes(
    "none uses count",
  ),
);

// --- the conditional count, which must be left alone -----------------------

const conditional = convertCountToForEach(`resource "aws_instance" "bastion" {
  count         = var.enable_bastion ? 1 : 0
  instance_type = "t3.micro"
}
`);
fires("a conditional count", conditional, "TF_REFACTOR_CONDITIONAL_COUNT");
silent("a conditional count is not converted", conditional, "TF_REFACTOR_STATE_MOVES");
silent("a conditional count is not a bare number", conditional, "TF_REFACTOR_NO_COLLECTION");
ok(
  "it says to leave it",
  find(conditional, "TF_REFACTOR_CONDITIONAL_COUNT")?.fix.startsWith("Leave it") === true,
);
ok(
  "it mentions the index needed to reference it",
  find(conditional, "TF_REFACTOR_CONDITIONAL_COUNT")?.fix.includes("one(") === true,
);
ok("nothing is offered for conversion", conditional.verdict.title.includes("0 worth converting"));
// The reversed form is the same idiom.
fires(
  "the reversed conditional",
  convertCountToForEach('resource "aws_instance" "b" {\n  count = var.disabled ? 0 : 1\n}'),
  "TF_REFACTOR_CONDITIONAL_COUNT",
);
// A ternary that is NOT zero-or-one is an ordinary count and should convert.
// Matching any ternary at all would wrongly protect this from conversion.
const otherTernary = convertCountToForEach(
  'resource "aws_instance" "b" {\n  count = var.big ? 5 : 2\n}',
);
silent("a non-boolean ternary", otherTernary, "TF_REFACTOR_CONDITIONAL_COUNT");
fires("a non-boolean ternary", otherTernary, "TF_REFACTOR_STATE_MOVES");

// --- a bare number has nothing to key by ----------------------------------

const bare = convertCountToForEach(`resource "aws_instance" "web" {
  count         = 3
  instance_type = "t3.small"
}
`);
fires("count = 3", bare, "TF_REFACTOR_NO_COLLECTION");
silent("count = 3 is not converted", bare, "TF_REFACTOR_STATE_MOVES");
ok(
  "it says inventing keys is only worth it if they mean something",
  find(bare, "TF_REFACTOR_NO_COLLECTION")?.detail.includes("no better off") === true,
);

// --- the real conversion --------------------------------------------------

const real = convertCountToForEach(`resource "aws_subnet" "private" {
  count             = length(var.availability_zones)
  availability_zone = var.availability_zones[count.index]
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index)
}
`);
fires("a length-based count", real, "TF_REFACTOR_STATE_MOVES");
ok("the state move finding is critical", find(real, "TF_REFACTOR_STATE_MOVES")?.severity === "critical");
ok("a conversion is never marked ok", !real.verdict.ok);
ok("one block is converted", real.verdict.title.includes("1 worth converting"));
ok(
  "count becomes for_each over the collection",
  (real.formatted ?? "").includes("for_each = toset(var.availability_zones)"),
);
ok(
  "an indexed lookup becomes each.value",
  (real.formatted ?? "").includes("availability_zone = each.value"),
);
ok(
  "a bare count.index becomes each.key",
  (real.formatted ?? "").includes("cidrsubnet(var.vpc_cidr, 8, each.key)"),
);
ok("no count.index survives", !(real.formatted ?? "").includes("count.index"));
ok("moved blocks are emitted", (real.formatted ?? "").includes("moved {"));
ok(
  "the moved block moves from the index",
  (real.formatted ?? "").includes("from = aws_subnet.private[0]"),
);
ok(
  "and to a key",
  (real.formatted ?? "").includes('to   = aws_subnet.private["FIRST_ELEMENT"]'),
);
ok(
  "the advice is to stop if the plan shows destroys",
  find(real, "TF_REFACTOR_STATE_MOVES")?.fix.includes("stop") === true,
);
fires("toset caveats", real, "TF_REFACTOR_TOSET_ORDER");
ok(
  "the toset caveat names the object case",
  find(real, "TF_REFACTOR_TOSET_ORDER")?.fix.includes("for item in") === true,
);
fires("the version note", real, "TF_REFACTOR_MOVED_VERSION");
ok(
  "the version note says 1.1",
  find(real, "TF_REFACTOR_MOVED_VERSION")?.title.includes("1.1") === true,
);

// A count that is neither a length() nor a literal still converts, with a flag.
const other = convertCountToForEach(`resource "aws_instance" "web" {
  count = var.instance_count
}
`);
fires("an opaque count", other, "TF_REFACTOR_STATE_MOVES");
ok(
  "the for_each is marked as needing a check",
  (other.formatted ?? "").includes("# check this: count was var.instance_count"),
);
silent("an opaque count has no known collection", other, "TF_REFACTOR_TOSET_ORDER");

// --- index references elsewhere -------------------------------------------

const referenced = convertCountToForEach(`resource "aws_subnet" "private" {
  count = length(var.zones)
}

resource "aws_instance" "web" {
  subnet_id = aws_subnet.private[0].id
}
`);
fires("an index reference", referenced, "TF_REFACTOR_INDEX_REFERENCE");
ok(
  "the fix names values()",
  find(referenced, "TF_REFACTOR_INDEX_REFERENCE")?.fix.includes("values(") === true,
);
// A reference to a resource that is NOT being converted must stay silent.
silent(
  "an index reference to an unconverted resource",
  convertCountToForEach(`resource "aws_subnet" "private" {
  count = length(var.zones)
}

resource "aws_instance" "web" {
  subnet_id = aws_subnet.other[0].id
}
`),
  "TF_REFACTOR_INDEX_REFERENCE",
);
// Nor should a conditional count's own [0] reference be flagged.
silent(
  "an index reference to a conditional count",
  convertCountToForEach(`resource "aws_instance" "bastion" {
  count = var.enabled ? 1 : 0
}

output "ip" {
  value = aws_instance.bastion[0].private_ip
}
`),
  "TF_REFACTOR_INDEX_REFERENCE",
);

// ===========================================================================
// 2. moved blocks
// ===========================================================================

ok("empty is not ok", !generateMovedBlocks("").verdict.ok);
ok(
  "unreadable input is reported",
  generateMovedBlocks("hello").verdict.title === "No moves found",
);
fires("unreadable input", generateMovedBlocks("hello"), "TF_MOVED_UNREADABLE");

const rename = generateMovedBlocks("aws_instance.old -> aws_instance.new\n");
ok("a simple rename is ok", rename.verdict.ok);
ok(
  "the block is generated",
  (rename.formatted ?? "") === "moved {\n  from = aws_instance.old\n  to   = aws_instance.new\n}",
);
silent("a simple rename", rename, "TF_MOVED_TYPE_CHANGE");
silent("a simple rename", rename, "TF_MOVED_CYCLE");
silent("a simple rename", rename, "TF_MOVED_CHAIN");
silent("a simple rename", rename, "TF_MOVED_SAME_ADDRESS");
fires("a simple rename still warns about deletion", rename, "TF_MOVED_KEEP_UNTIL_APPLIED");
ok(
  "the keep-it warning is high",
  find(rename, "TF_MOVED_KEEP_UNTIL_APPLIED")?.severity === "high",
);
ok(
  "it explains what deleting early does",
  find(rename, "TF_MOVED_KEEP_UNTIL_APPLIED")?.detail.includes("destroys the object") === true,
);

// --- the three outcomes that look alike -----------------------------------

const typeChange = generateMovedBlocks("aws_instance.a -> aws_db_instance.a\n");
fires("a type change", typeChange, "TF_MOVED_TYPE_CHANGE");
ok("a type change is critical", find(typeChange, "TF_MOVED_TYPE_CHANGE")?.severity === "critical");
ok("a type change is not ok", !typeChange.verdict.ok);
ok(
  "it says a move renames rather than converts",
  find(typeChange, "TF_MOVED_TYPE_CHANGE")?.detail.includes("does not convert") === true,
);
// Same type, different name: must be silent.
silent("same type", rename, "TF_MOVED_TYPE_CHANGE");
// Same type inside different modules: still same type, still silent.
silent(
  "same type across modules",
  generateMovedBlocks("module.a.aws_instance.x -> module.b.aws_instance.x\n"),
  "TF_MOVED_TYPE_CHANGE",
);

const cycle = generateMovedBlocks(`aws_instance.a -> aws_instance.b
aws_instance.b -> aws_instance.a
`);
fires("a cycle", cycle, "TF_MOVED_CYCLE");
ok("a cycle is critical", find(cycle, "TF_MOVED_CYCLE")?.severity === "critical");
ok(
  "the fix is a two-step move via a temporary name",
  find(cycle, "TF_MOVED_CYCLE")?.fix.includes("temporary address") === true,
);

const chain = generateMovedBlocks(`aws_instance.a -> aws_instance.b
aws_instance.b -> aws_instance.c
`);
fires("a chain", chain, "TF_MOVED_CHAIN");
silent("a chain is not a cycle", chain, "TF_MOVED_CYCLE");
ok("a chain is only informational", find(chain, "TF_MOVED_CHAIN")?.severity === "info");
ok("a chain is still ok", chain.verdict.ok);
ok(
  "it says Terraform follows the chain",
  find(chain, "TF_MOVED_CHAIN")?.detail.includes("one apply") === true,
);

const same = generateMovedBlocks("aws_instance.a -> aws_instance.a\n");
fires("from equals to", same, "TF_MOVED_SAME_ADDRESS");
ok("nothing is generated for it", (same.formatted ?? "") === "");

// --- module moves ---------------------------------------------------------

const moduleMismatch = generateMovedBlocks("module.old -> module.new.aws_instance.web\n");
fires("a module to a resource", moduleMismatch, "TF_MOVED_MODULE_MISMATCH");
ok(
  "it says to move the module as a whole",
  find(moduleMismatch, "TF_MOVED_MODULE_MISMATCH")?.fix.includes("module.old -> module.new") === true,
);
silent(
  "module to module",
  generateMovedBlocks("module.old -> module.new\n"),
  "TF_MOVED_MODULE_MISMATCH",
);

const redundant = generateMovedBlocks(`module.old -> module.new
module.old.aws_instance.web -> module.new.aws_instance.web
`);
fires("redundant inner moves", redundant, "TF_MOVED_REDUNDANT_INSIDE_MODULE");
ok(
  "it says to delete the inner ones",
  find(redundant, "TF_MOVED_REDUNDANT_INSIDE_MODULE")?.fix.includes("delete the ones inside") === true,
);
silent(
  "an inner move with no module move",
  generateMovedBlocks("module.old.aws_instance.web -> module.old.aws_instance.api\n"),
  "TF_MOVED_REDUNDANT_INSIDE_MODULE",
);

// ===========================================================================
// 3. state mv
// ===========================================================================

ok("empty is not ok", !buildStateMvCommands("").verdict.ok);
ok(
  "unreadable input is reported",
  buildStateMvCommands("hello").verdict.title === "No moves found",
);

const mv = buildStateMvCommands("aws_instance.old -> aws_instance.new\n");
ok("a command is built", (mv.formatted ?? "").includes("terraform state mv 'aws_instance.old' 'aws_instance.new'"));
ok("the backup comes first", (mv.formatted ?? "").startsWith("terraform state pull > backup.tfstate"));
ok("state mv is never marked ok", !mv.verdict.ok);
fires("the no-plan warning", mv, "TF_STATEMV_NO_PLAN");
ok("it is critical", find(mv, "TF_STATEMV_NO_PLAN")?.severity === "critical");
ok(
  "it says a remote backend writes no backup",
  find(mv, "TF_STATEMV_NO_PLAN")?.detail.includes("does not for a remote one") === true,
);
ok(
  "the recovery command is named",
  find(mv, "TF_STATEMV_NO_PLAN")?.fix.includes("state push backup.tfstate") === true,
);
fires("the prefer-moved advice", mv, "TF_STATEMV_PREFER_MOVED");
ok(
  "it names the two cases state mv still wins",
  find(mv, "TF_STATEMV_PREFER_MOVED")?.detail.includes("two different state files") === true,
);
fires("the lock note", mv, "TF_STATEMV_LOCK");
ok(
  "the lock note warns against force-unlock",
  find(mv, "TF_STATEMV_LOCK")?.fix.includes("force-unlock") === true,
);
silent("a single move", mv, "TF_STATEMV_ORDER_MATTERS");
silent("an address with no brackets", mv, "TF_STATEMV_QUOTING");

const mvKeyed = buildStateMvCommands('aws_instance.web[0] -> aws_instance.web["a"]\n');
fires("brackets", mvKeyed, "TF_STATEMV_QUOTING");
ok(
  "the command is single-quoted",
  (mvKeyed.formatted ?? "").includes(`'aws_instance.web[0]' 'aws_instance.web["a"]'`),
);

const mvMany = buildStateMvCommands(`aws_instance.a -> aws_instance.b
aws_instance.c -> aws_instance.d
`);
fires("more than one move", mvMany, "TF_STATEMV_ORDER_MATTERS");
ok(
  "it warns that each runs against the last result",
  find(mvMany, "TF_STATEMV_ORDER_MATTERS")?.detail.includes("no transaction") === true,
);
ok("both commands are built", (mvMany.formatted ?? "").split("state mv").length === 3);

// ===========================================================================
// 4. -target and -replace
// ===========================================================================

ok("empty is not ok", !buildTargetFlags("").verdict.ok);
ok(
  "no addresses is reported",
  buildTargetFlags("not an address").verdict.title === "No addresses found",
);
fires("junk", buildTargetFlags("not an address"), "TF_TARGET_NOT_AN_ADDRESS");
ok(
  "it says -target takes an address",
  find(buildTargetFlags("*.tf"), "TF_TARGET_NOT_AN_ADDRESS")?.detail.includes("not a type") === true,
);

const one = buildTargetFlags("aws_instance.web\n");
ok("the plan command is built", (one.formatted ?? "").includes("terraform plan -target='aws_instance.web'"));
ok("the apply command is built", (one.formatted ?? "").includes("terraform apply -target='aws_instance.web'"));
ok("the replace command is built", (one.formatted ?? "").includes("terraform apply -replace='aws_instance.web'"));
ok(
  "the untargeted plan is the last line",
  (one.formatted ?? "").trimEnd().endsWith("terraform plan"),
);
ok("targeting is never marked ok", !one.verdict.ok);
fires("the escape hatch warning", one, "TF_TARGET_ESCAPE_HATCH");
ok("it is high", find(one, "TF_TARGET_ESCAPE_HATCH")?.severity === "high");
ok(
  "it says regular use hides drift",
  find(one, "TF_TARGET_ESCAPE_HATCH")?.detail.includes("hides drift") === true,
);
fires("the -replace pointer", one, "TF_TARGET_REPLACE_INSTEAD");
ok(
  "it says -replace superseded taint",
  find(one, "TF_TARGET_REPLACE_INSTEAD")?.detail.includes("taint") === true,
);
silent("one address", one, "TF_TARGET_TOO_MANY");
silent("a resource address", one, "TF_TARGET_WHOLE_MODULE");
silent("no brackets", one, "TF_TARGET_QUOTING");

const module = buildTargetFlags("module.vpc\n");
fires("a whole module", module, "TF_TARGET_WHOLE_MODULE");
ok(
  "it says it pulls in everything",
  find(module, "TF_TARGET_WHOLE_MODULE")?.detail.includes("every resource inside") === true,
);
silent(
  "a resource inside a module",
  buildTargetFlags("module.vpc.aws_subnet.private\n"),
  "TF_TARGET_WHOLE_MODULE",
);

const manyTargets = buildTargetFlags(`aws_instance.a
aws_instance.b
aws_instance.c
aws_instance.d
aws_instance.e
aws_instance.f
`);
fires("six targets", manyTargets, "TF_TARGET_TOO_MANY");
ok(
  "the advice is to split the root module",
  find(manyTargets, "TF_TARGET_TOO_MANY")?.fix.includes("own root module") === true,
);
// Five exactly must stay silent.
silent(
  "five targets",
  buildTargetFlags(`aws_instance.a
aws_instance.b
aws_instance.c
aws_instance.d
aws_instance.e
`),
  "TF_TARGET_TOO_MANY",
);

const keyedTarget = buildTargetFlags('aws_subnet.private["eu-west-1a"]\n');
fires("brackets", keyedTarget, "TF_TARGET_QUOTING");
ok(
  "the address is single-quoted",
  (keyedTarget.formatted ?? "").includes(`-target='aws_subnet.private["eu-west-1a"]'`),
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform refactor checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
