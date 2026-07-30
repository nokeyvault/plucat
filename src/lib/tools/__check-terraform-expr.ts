// Harness for terraform-expr.ts, the five pages over the evaluator.
//
// The engine is checked exhaustively in __check-hcl-expr.ts. What is checked
// here is the layer people actually touch:
//
//   1. The input model: assignments build a scope in order, a multi-line list
//      is ONE statement, and the last bare line is the target. Getting the
//      statement split wrong silently drops half of somebody's input.
//   2. The findings that turn a raw evaluator error into an explanation, in
//      particular `+` on strings and a template variable that is not in scope.
//   3. `calculateExpansion` counting INSTANCES rather than blocks, and refusing
//      a list for `for_each`, which Terraform also refuses.

import {
  evaluateHclExpression,
  testForExpression,
  testInterpolation,
  testTemplateFile,
  calculateExpansion,
  readStatements,
} from "./terraform-expr";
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
// 0. The statement reader
// ===========================================================================

const st = readStatements(`# a comment
name = "web"
zones = [
  "a",
  "b",
]

upper(name)
`);
ok("three statements", st.length === 3);
ok("the first is a binding", st[0]?.name === "name");
ok("a multi-line list is one statement", st[1]?.name === "zones");
ok("the whole list is captured", st[1]?.expr.includes('"b"') === true);
ok("the last is a bare expression", st[2]?.name === undefined);
ok("the bare expression is intact", st[2]?.expr === "upper(name)");
ok("line numbers survive", st[0]?.line === 2);

// `==` must not read as an assignment.
const eq = readStatements("a == b\n");
ok("a comparison is not a binding", eq[0]?.name === undefined);
ok("and keeps its text", eq[0]?.expr === "a == b");

// ===========================================================================
// 1. The function playground
// ===========================================================================

ok("empty is not ok", !evaluateHclExpression("").verdict.ok);
ok("empty has no findings", evaluateHclExpression("").findings.length === 0);

const simple = evaluateHclExpression('join("-", ["a", "b"])');
ok("a simple call is ok", simple.verdict.ok);
ok("the verdict names the type", simple.verdict.title === "string");
ok("the result is shown", out(simple) === "a-b");
ok("nothing is uploaded, and it says so", simple.verdict.detail.includes("your browser"));

const bound = evaluateHclExpression(`name = "web"
env  = "prod"
"${"${name}-${env}"}"
`);
ok("bindings are used", out(bound).includes("web-prod"));
ok("the workings are shown", out(bound).includes('name = web'));
ok("a separator divides them", out(bound).includes("----"));

// A binding can use an earlier one.
const chained = evaluateHclExpression(`a = 2
b = a * 3
b + 1
`);
ok("bindings chain", out(chained).endsWith("7"));

const typed = evaluateHclExpression('[1, 2, 3]');
ok("a list reports its length in the type", typed.verdict.title === "list(3)");
ok("an object reports its size", evaluateHclExpression("{ a = 1 }").verdict.title === "object(1)");
ok("a number is a number", evaluateHclExpression("1 + 1").verdict.title === "number");

const noTarget = evaluateHclExpression('name = "web"\n');
ok("bindings with no target is not ok", !noTarget.verdict.ok);
ok("and says what is missing", noTarget.verdict.detail.includes("just the expression"));
ok("but still shows the bindings", out(noTarget).includes("name = web"));

const badBinding = evaluateHclExpression(`a = 1 / 0
a + 1
`);
fires("a failed binding", badBinding, "TF_EXPR_BINDING_FAILED");
ok(
  "it says to fix that line first",
  find(badBinding, "TF_EXPR_BINDING_FAILED")?.fix.includes("Fix this line first") === true,
);

const twoTargets = evaluateHclExpression(`1 + 1
2 + 2
`);
fires("two bare expressions", twoTargets, "TF_EXPR_MULTIPLE_TARGETS");
ok("the last one wins", out(twoTargets) === "4");

const refused = evaluateHclExpression('timestamp()');
fires("a refused function", refused, "TF_EXPR_REFUSED_FUNCTION");
ok("it is only informational", find(refused, "TF_EXPR_REFUSED_FUNCTION")?.severity === "info");
ok(
  "it explains the browser has no clock",
  find(refused, "TF_EXPR_REFUSED_FUNCTION")?.fix.includes("no clock") === true,
);
ok("the verdict names the function", refused.verdict.title === "timestamp is not available here");

const failed = evaluateHclExpression("nosuchfn(1)");
fires("an unknown function", failed, "TF_EXPR_FAILED");
ok("it is high", find(failed, "TF_EXPR_FAILED")?.severity === "high");
silent("an unknown function is not a refusal", failed, "TF_EXPR_REFUSED_FUNCTION");

// Evaluator warnings become findings with stable ids.
fires("a set collapse", evaluateHclExpression('toset(["a", "a"])'), "TF_EXPR_SET_COLLAPSE");
fires("a lookahead pattern", evaluateHclExpression('regex("a(?=b)", "ab")'), "TF_EXPR_RE2_DIALECT");
fires('a two-argument lookup', evaluateHclExpression('try(lookup({}, "k"), "x")'), "TF_EXPR_LOOKUP_DEPRECATED");
silent("a clean expression", simple, "TF_EXPR_SET_COLLAPSE");
silent("a clean expression", simple, "TF_EXPR_RE2_DIALECT");

// ===========================================================================
// 2. for expressions
// ===========================================================================

ok("empty is not ok", !testForExpression("").verdict.ok);

const forList = testForExpression(`items = ["a", "b"]
[for i in items : upper(i)]
`);
ok("a list for expression is ok", forList.verdict.ok);
ok("the verdict says list", forList.verdict.title === "A list of 2");
ok("the result is right", out(forList).includes('"A"'));
silent("a list for expression", forList, "TF_FOR_NOT_A_FOR");
silent("a list for expression", forList, "TF_FOR_MAP_KEYS_ARE_ADDRESSES");
silent("a list for expression", forList, "TF_FOR_SHRANK");

const forMap = testForExpression(`items = ["a", "b"]
{ for i in items : i => upper(i) }
`);
ok("the verdict says map", forMap.verdict.title === "A map with 2 keys");
fires("a map result", forMap, "TF_FOR_MAP_KEYS_ARE_ADDRESSES");
ok(
  "it warns the keys become addresses",
  find(forMap, "TF_FOR_MAP_KEYS_ARE_ADDRESSES")?.detail.includes("state as resource") === true,
);

const dupKey = testForExpression(`items = ["a1", "a2"]
{ for i in items : substr(i, 0, 1) => i }
`);
fires("a duplicate key", dupKey, "TF_FOR_DUPLICATE_KEY");
ok("it is not ok", !dupKey.verdict.ok);
ok(
  "it says the collision only appears with the right data",
  find(dupKey, "TF_FOR_DUPLICATE_KEY")?.detail.includes("survives testing on a small sample") === true,
);
ok(
  "the fix names the grouping symbol",
  find(dupKey, "TF_FOR_DUPLICATE_KEY")?.fix.includes("...") === true,
);

// A silent shrink: toset collapsing duplicates with no if filter.
const shrank = testForExpression(`items = ["a", "b", "c"]
[for i in toset(["x", "x", "y"]) : i]
`);
fires("a shrink with no filter", shrank, "TF_EXPR_SET_COLLAPSE");

const shrankMap = testForExpression(`items = ["a1", "a2", "b1"]
{ for i in items : substr(i, 0, 1) => i... }
`);
ok("grouping produces a map", shrankMap.verdict.title === "A map with 2 keys");
fires("grouping still shrinks the count", shrankMap, "TF_FOR_SHRANK");
ok(
  "the shrink finding names both numbers",
  find(shrankMap, "TF_FOR_SHRANK")?.title === "3 in, 2 out, with no if filter",
);
// An `if` filter explains the shrink, so it must stay silent.
silent(
  "a shrink explained by an if",
  testForExpression(`items = ["a", "b", "c"]\n[for i in items : i if i != "b"]\n`),
  "TF_FOR_SHRANK",
);

const notFor = testForExpression(`x = 1
x + 1
`);
fires("not a for expression", notFor, "TF_FOR_NOT_A_FOR");
ok("it still evaluates", out(notFor).endsWith("2"));
ok(
  "it points at the playground",
  find(notFor, "TF_FOR_NOT_A_FOR")?.fix.includes("function playground") === true,
);

fires(
  "a for over a number",
  testForExpression("[for x in 5 : x]"),
  "TF_FOR_FAILED",
);

// ===========================================================================
// 3. Interpolation
// ===========================================================================

ok("empty is not ok", !testInterpolation("").verdict.ok);

const interp = testInterpolation(`name = "web"
env = "prod"
"${"${name}-${env}"}"
`);
ok("a two-part string is ok", interp.verdict.ok);
ok("the verdict counts them", interp.verdict.title === "2 interpolations");
ok("the result is right", out(interp).includes("web-prod"));
ok("each piece reports its type", out(interp).includes("is a string"));
silent("a two-part string", interp, "TF_INTERP_REDUNDANT");
silent("a two-part string", interp, "TF_INTERP_NOT_A_STRING");
// A string with literal text around the interpolation is NOT redundant, so
// flagging every quoted string would give the wrong advice on the common case.
silent(
  "a string with text around the interpolation",
  testInterpolation(`name = "web"\n"prefix-${"${name}"}"\n`),
  "TF_INTERP_REDUNDANT",
);

const redundant = testInterpolation(`name = "web"
"${"${name}"}"
`);
fires("a whole-string interpolation", redundant, "TF_INTERP_REDUNDANT");
ok(
  "it says the quotes convert",
  find(redundant, "TF_INTERP_REDUNDANT")?.detail.includes("converts the result to a string") === true,
);

const concat = testInterpolation(`a = "x"
b = "y"
a + b
`);
fires("string concatenation with +", concat, "TF_INTERP_NO_CONCAT");
ok("it is not ok", !concat.verdict.ok);
ok(
  "it says it is the commonest mistake",
  find(concat, "TF_INTERP_NO_CONCAT")?.detail.includes("commonest expression mistake") === true,
);
ok(
  "the fix shows the interpolation form",
  find(concat, "TF_INTERP_NO_CONCAT")?.fix.includes("join") === true,
);

const nullPiece = testInterpolation(`name = null
"${"prefix-${name}"}"
`);
fires("a null interpolation", nullPiece, "TF_INTERP_NULL_IS_EMPTY");
ok(
  "it explains the silent shortening",
  find(nullPiece, "TF_INTERP_NULL_IS_EMPTY")?.detail.includes("silently shorter") === true,
);
ok("the rendered result shows it", out(nullPiece).includes("prefix-"));

const notString = testInterpolation("1 + 1");
fires("a bare expression", notString, "TF_INTERP_NOT_A_STRING");
ok("it still evaluates", out(notString).endsWith("2"));

// ===========================================================================
// 4. templatefile
// ===========================================================================

ok("empty is not ok", !testTemplateFile("").verdict.ok);

const tpl = testTemplateFile(`name = "web"
---
Hello ${"${name}"}!
`);
ok("a template renders", out(tpl).includes("Hello web!"));
ok("it is ok", tpl.verdict.ok);
silent("a template with vars", tpl, "TF_TPL_NO_VARS");
silent("a template with vars", tpl, "TF_TPL_MISSING_VAR");

const noVars = testTemplateFile("just text\n");
fires("no separator", noVars, "TF_TPL_NO_VARS");
ok("the whole input is the template", out(noVars).includes("just text"));
ok(
  "it says the configuration's variables are not visible",
  find(noVars, "TF_TPL_NO_VARS")?.detail.includes("not visible inside a template") === true,
);

const missing = testTemplateFile(`name = "web"
---
Hello ${"${nope}"}!
`);
fires("a variable not in the map", missing, "TF_TPL_MISSING_VAR");
ok("it is not ok", !missing.verdict.ok);
ok(
  "it names the variable",
  find(missing, "TF_TPL_MISSING_VAR")?.title.includes("nope") === true,
);
// A lowercase missing name is a forgotten map entry, not shell syntax, so the
// shell finding must not attach itself to every missing variable.
silent("a lowercase missing variable", missing, "TF_TPL_SHELL_COLLISION");
ok(
  "it explains the scope boundary",
  find(missing, "TF_TPL_MISSING_VAR")?.detail.includes("sees only what templatefile is given") === true,
);

const loop = testTemplateFile(`ips = ["10.0.0.1", "10.0.0.2"]
---
%{ for ip in ips ~}
server ${"${ip}"}
%{ endfor ~}
`);
ok("a for loop renders", out(loop) === "server 10.0.0.1\nserver 10.0.0.2\n");
silent("a trimmed loop", loop, "TF_TPL_NO_TRIM");

const untrimmed = testTemplateFile(`ips = ["a", "b"]
---
%{ for ip in ips }
server ${"${ip}"}
%{ endfor }
`);
fires("a loop with no trim markers", untrimmed, "TF_TPL_NO_TRIM");
ok(
  "it explains the blank lines",
  find(untrimmed, "TF_TPL_NO_TRIM")?.detail.includes("blank line between every entry") === true,
);

const shellish = testTemplateFile(`name = "web"
---
export HOME=${"${HOME}"}
`);
fires("shell syntax in a template", shellish, "TF_TPL_SHELL_COLLISION");
ok(
  "the fix shows the escape",
  find(shellish, "TF_TPL_SHELL_COLLISION")?.fix.includes("$$") === true,
);

const badDirective = testTemplateFile(`x = 1
---
%{ while true }a%{ endwhile }
`);
fires("an unknown directive", badDirective, "TF_TPL_FAILED");
ok(
  "the fix lists the real directives",
  find(badDirective, "TF_TPL_FAILED")?.fix.includes("endfor") === true,
);

// ===========================================================================
// 5. count and for_each expansion
// ===========================================================================

ok("empty is not ok", !calculateExpansion("").verdict.ok);
ok(
  "no blocks is reported",
  calculateExpansion("some text").verdict.title === "No blocks found",
);
ok(
  "blocks with no expansion are reported",
  calculateExpansion('resource "aws_s3_bucket" "a" {\n  bucket = "x"\n}').verdict.detail.includes(
    "none is expanded",
  ),
);

const expansion = calculateExpansion(`zones = ["a", "b", "c"]

resource "aws_subnet" "private" {
  for_each = toset(zones)
}

resource "aws_instance" "web" {
  count = 2
}
`);
ok("the total counts instances, not blocks", expansion.verdict.title === "5 instances from 2 blocks");
ok("it is ok", expansion.verdict.ok);
ok("each block is listed", out(expansion).includes("aws_subnet.private"));
ok("with its count", out(expansion).includes("for_each") && out(expansion).includes("3"));
ok("the bindings are shown", out(expansion).includes("zones ="));

// for_each over a LIST is rejected by Terraform, so it must be here too.
const listForEach = calculateExpansion(`zones = ["a", "b"]

resource "aws_subnet" "private" {
  for_each = zones
}
`);
ok("a list for_each still counts", listForEach.verdict.title.includes("2 instances"));

const badForEach = calculateExpansion(`resource "aws_subnet" "private" {
  for_each = "a-string"
}
`);
fires("for_each on a string", badForEach, "TF_EXPANSION_FOREACH_TYPE");
ok("a bad for_each contributes no instances", badForEach.verdict.title.includes("0 instances"));
ok("and is counted as unknown", badForEach.verdict.title.includes("1 unknown"));
ok(
  "it says a list has positions rather than keys",
  find(badForEach, "TF_EXPANSION_FOREACH_TYPE")?.detail.includes("positions") === true,
);

const boolCount = calculateExpansion(`resource "aws_instance" "web" {
  count = true
}
`);
fires("count as a bool", boolCount, "TF_EXPANSION_COUNT_TYPE");
ok(
  "the fix shows the conditional form",
  find(boolCount, "TF_EXPANSION_COUNT_TYPE")?.fix.includes("? 1 : 0") === true,
);

const zero = calculateExpansion(`enabled = false

resource "aws_instance" "bastion" {
  count = enabled ? 1 : 0
}
`);
fires("a zero expansion", zero, "TF_EXPANSION_ZERO");
ok(
  "it warns about an accidental teardown",
  find(zero, "TF_EXPANSION_ZERO")?.detail.includes("accidental teardown") === true,
);
ok("the total is zero", zero.verdict.title === "0 instances from 1 block");

const unknown = calculateExpansion(`resource "aws_subnet" "private" {
  for_each = var.subnets
}
`);
fires("an unbound reference", unknown, "TF_EXPANSION_UNKNOWN");
ok(
  "it connects this to known after apply",
  find(unknown, "TF_EXPANSION_UNKNOWN")?.detail.includes("known after apply") === true,
);
ok("the row shows a question mark", out(unknown).includes("?"));

const big = calculateExpansion(`items = range(150)

resource "aws_instance" "fleet" {
  for_each = { for i in items : tostring(i) => i }
}
`);
fires("more than 100 instances", big, "TF_EXPANSION_LARGE");
ok(
  "it names the default parallelism",
  find(big, "TF_EXPANSION_LARGE")?.detail.includes("ten resources at a time") === true,
);
ok(
  "the advice warns about throttling",
  find(big, "TF_EXPANSION_LARGE")?.fix.includes("throttling") === true,
);
silent("five instances", expansion, "TF_EXPANSION_LARGE");

// ===========================================================================

console.log(`${passed}/${passed + failures.length} terraform expr checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
