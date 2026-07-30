// Harness for hcl-expr.ts, the HCL expression evaluator.
//
// This is the largest engine in the repo and the one where a plausible wrong
// answer does the most damage, because a calculator is believed. So:
//
//   1. Every expected value below is worked out by hand from Terraform's
//      documented behaviour. Nothing is compared against a second call of the
//      same function, and nothing is compared against JavaScript's own
//      semantics where Terraform differs.
//   2. The differences from JavaScript are the point of several checks:
//      `+` is arithmetic ONLY, `keys()` and map iteration are SORTED, a set is
//      sorted and deduplicated, and `substr` errors rather than truncating.
//   3. Every refused function must refuse BY NAME with a reason. A silent wrong
//      answer from `timestamp()` or `sha256()` would be worse than an error.

import {
  evaluateExpression,
  renderTemplate,
  FUNCTIONS,
  REFUSED,
  type Scope,
  type Value,
} from "./hcl-expr";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};

/** Assert an expression evaluates to exactly this value. */
const is = (expr: string, expected: Value, scope: Scope = {}) => {
  const r = evaluateExpression(expr, scope);
  if (r.error !== undefined) {
    failures.push(`${expr} ERRORED: ${r.error}`);
    return;
  }
  const got = JSON.stringify(r.value);
  const want = JSON.stringify(expected);
  if (got === want) passed++;
  else failures.push(`${expr} gave ${got}, expected ${want}`);
};

/** Assert an expression fails, and that the message mentions `contains`. */
const fails = (expr: string, contains: string, scope: Scope = {}) => {
  const r = evaluateExpression(expr, scope);
  if (r.error === undefined) {
    failures.push(`${expr} should have failed, gave ${JSON.stringify(r.value)}`);
    return;
  }
  if (r.error.includes(contains)) passed++;
  else failures.push(`${expr} failed with "${r.error}", expected it to mention "${contains}"`);
};

const warns = (expr: string, contains: string, scope: Scope = {}) => {
  const r = evaluateExpression(expr, scope);
  if (r.warnings.some((w) => w.includes(contains))) passed++;
  else
    failures.push(
      `${expr} should warn about "${contains}", warnings were ${JSON.stringify(r.warnings)}`,
    );
};

const noWarn = (expr: string, scope: Scope = {}) => {
  const r = evaluateExpression(expr, scope);
  if (r.warnings.length === 0) passed++;
  else failures.push(`${expr} warned unexpectedly: ${JSON.stringify(r.warnings)}`);
};

// ===========================================================================
// Literals and parsing
// ===========================================================================

is("1", 1);
is("1.5", 1.5);
is("1e3", 1000);
is("true", true);
is("false", false);
is("null", null);
is('"hello"', "hello");
is('""', "");
is('"a\\nb"', "a\nb");
is('"tab\\there"', "tab\there");
is("[]", []);
is("[1, 2, 3]", [1, 2, 3]);
is("[1, 2, 3,]", [1, 2, 3]);
is("{}", {});
is('{ a = 1, b = 2 }', { a: 1, b: 2 });
is('{ a = 1\n  b = 2 }', { a: 1, b: 2 });
is('{ "with-dash" = 1 }', { "with-dash": 1 });
is('{ a : 1 }', { a: 1 });
is("[[1, 2], [3]]", [[1, 2], [3]]);
is('{ a = { b = [1] } }', { a: { b: [1] } });
is("(1 + 2) * 3", 9);

fails("[1, 2", 'Expected "]"');
fails("{ a = ", "ends before it is complete");
fails('"unterminated', "Unterminated string");
fails("1 +", "ends before it is complete");
fails("1 2", "unexpected text after the expression");
fails("@", "Unexpected character");
fails("/* unclosed", "Unterminated block comment");
ok("a comment is skipped", evaluateExpression("1 # a comment").value === 1);
ok("a slash comment is skipped", evaluateExpression("1 // a comment").value === 1);
ok("a block comment is skipped", evaluateExpression("1 /* c */ + 1").value === 2);

// ===========================================================================
// Operators
// ===========================================================================

is("1 + 2", 3);
is("5 - 2", 3);
is("3 * 4", 12);
is("10 / 4", 2.5);
is("10 % 3", 1);
is("-5", -5);
is("!true", false);
is("2 + 3 * 4", 14); // precedence
is("(2 + 3) * 4", 20);
is("2 * 3 + 4", 10);
is("10 - 2 - 3", 5); // left associative
is("1 < 2", true);
is("2 <= 2", true);
is("3 > 4", false);
is("3 >= 3", true);
is('"a" == "a"', true);
is('"a" != "b"', true);
is("[1, 2] == [1, 2]", true); // structural equality
is("{ a = 1 } == { a = 1 }", true);
is("[1, 2] == [2, 1]", false);
is("true && false", false);
is("true || false", true);
is("false && x", false, {}); // short-circuit: x is never looked up
is("true || x", true, {});
is("1 > 2 ? \"yes\" : \"no\"", "no");
is("true ? 1 : 2", 1);
is("true ? true ? 1 : 2 : 3", 1); // nested conditional

fails("1 / 0", "Division by zero");
fails("1 % 0", "Division by zero");
fails('"a" < "b"', "cannot use a string as a number");
fails("1 && true", "needs a bool");
fails('"maybe" ? 1 : 2', "needs a bool");

// --- the one that matters most: + is not concatenation --------------------

fails('"a" + "b"', "no string concatenation operator");
fails('"a" + "b"', "${a}${b}");
fails('"prefix-" + var.name', "no string concatenation", { var: { name: "x" } });
// A numeric string still converts, because Terraform does convert those.
is('"2" + 3', 5);
is('"2" * "3"', 6);

// ===========================================================================
// String templates
// ===========================================================================

is('"${1 + 1}"', "2");
is('"a${1}b"', "a1b");
is('"${var.name}"', "web", { var: { name: "web" } });
is('"${var.a}-${var.b}"', "x-y", { var: { a: "x", b: "y" } });
is('"$${literal}"', "${literal}");
is('"%%{literal}"', "%{literal}");
is('"${true}"', "true");
is('"${null}"', ""); // null renders as empty
is('"nested ${upper("a")}"', "nested A");
fails('"${[1, 2]}"', "Cannot put a list into a string");
fails('"${[1, 2]}"', "jsonencode");

// ===========================================================================
// References, attributes, indexing, splats
// ===========================================================================

const scope: Scope = {
  var: {
    name: "web",
    zones: ["eu-west-1a", "eu-west-1b", "eu-west-1c"],
    tags: { env: "prod", owner: "team" },
    count: 3,
  },
  local: { prefix: "app" },
  each: { key: "a", value: { size: "t3.small" } },
};

is("var.name", "web", scope);
is("var.tags.env", "prod", scope);
is("var.zones[0]", "eu-west-1a", scope);
is("var.zones[2]", "eu-west-1c", scope);
is('var.tags["owner"]', "team", scope);
is("each.value.size", "t3.small", scope);
is("var.zones.1", "eu-west-1b", scope); // legacy numeric attribute form

fails("var.missing", "has no attribute", scope);
fails("nope.x", "no \"nope\" in scope", scope);
fails("var.zones[9]", "out of range for a list of 3", scope);
fails('var.tags["nope"]', "not in this map", scope);
fails("var.name.x", "Cannot read an attribute from a string", scope);
fails("var.zones.env", "A list needs an index", scope);
fails("var.zones.env", "[*] splat", scope);

// Splats.
const objs: Scope = {
  list: [
    { id: "a", tags: { n: 1 } },
    { id: "b", tags: { n: 2 } },
  ],
  single: { id: "only" },
};
is("list[*].id", ["a", "b"], objs);
is("list.*.id", ["a", "b"], objs);
is("list[*].tags.n", [1, 2], objs);
is("single[*].id", ["only"], objs);
warns("single[*].id", "wraps it in a single-element list", objs);
noWarn("list[*].id", objs);
fails("list[*].nope", "has no attribute", objs);

// ===========================================================================
// for expressions
// ===========================================================================

is("[for z in var.zones : upper(z)]", ["EU-WEST-1A", "EU-WEST-1B", "EU-WEST-1C"], scope);
is("[for i, z in var.zones : i]", [0, 1, 2], scope);
is("[for z in var.zones : z if z != \"eu-west-1b\"]", ["eu-west-1a", "eu-west-1c"], scope);
// Map iteration is by SORTED key, not by insertion order. This literal is
// written out of order deliberately, because that is the only way to tell.
is("[for k, v in { b = 1, a = 2 } : k]", ["a", "b"]);
is("[for k, v in { b = 1, a = 2 } : v]", [2, 1]);
is("[for k, v in var.tags : k]", ["env", "owner"], scope);
is("[for k, v in var.tags : v]", ["prod", "team"], scope);
is('{ for z in var.zones : z => upper(z) }', {
  "eu-west-1a": "EU-WEST-1A",
  "eu-west-1b": "EU-WEST-1B",
  "eu-west-1c": "EU-WEST-1C",
}, scope);
is('{ for k, v in var.tags : upper(k) => v }', { ENV: "prod", OWNER: "team" }, scope);
is("[for x in [1, 2, 3] : x * 2]", [2, 4, 6]);
is("[for x in [] : x]", []);
is("length([for x in [1,2,3] : x if x > 1])", 2);

// The duplicate-key error, and the grouping symbol that fixes it.
fails(
  '{ for x in ["a", "b"] : "same" => x }',
  "Two elements produced the key",
);
fails('{ for x in ["a", "b"] : "same" => x }', "... grouping symbol");
is('{ for x in ["a", "b"] : "same" => x... }', { same: ["a", "b"] });
is(
  '{ for s in ["a1", "b1", "a2"] : substr(s, 0, 1) => s... }',
  { a: ["a1", "a2"], b: ["b1"] },
);

fails("[for x in 5 : x]", "needs a list, set or map to iterate");
// A number key converts to a string, which is Terraform's behaviour.
is('{ for x in [1] : x => x }', { "1": 1 });
fails('{ for x in [[1]] : x => x }', "cannot use a list as a string");
// Nested for expressions.
is("[for l in [[1,2],[3]] : [for n in l : n * 10]]", [[10, 20], [30]]);

// ===========================================================================
// Functions: exact values, worked out by hand
// ===========================================================================

// --- collections ---------------------------------------------------------
is("length([1, 2, 3])", 3);
is('length("abc")', 3);
is('length({ a = 1 })', 1);
is('concat([1], [2, 3])', [1, 2, 3]);
is('contains([1, 2], 2)', true);
is('contains([1, 2], 3)', false);
is('distinct([1, 2, 1, 3])', [1, 2, 3]);
is('element(["a", "b", "c"], 1)', "b");
is('element(["a", "b"], 3)', "b"); // wraps
is('index(["a", "b"], "b")', 1);
is("flatten([[1, [2]], [3]])", [1, 2, 3]);
is('keys({ b = 1, a = 2 })', ["a", "b"]); // sorted
is('values({ b = 1, a = 2 })', [2, 1]); // by sorted key
is('lookup({ a = 1 }, "a", 0)', 1);
is('lookup({ a = 1 }, "z", 99)', 99);
is('merge({ a = 1 }, { b = 2 })', { a: 1, b: 2 });
is('merge({ a = 1 }, { a = 2 })', { a: 2 }); // later wins
is("one([])", null);
is("one([5])", 5);
is("range(3)", [0, 1, 2]);
is("range(1, 4)", [1, 2, 3]);
is("range(0, 10, 3)", [0, 3, 6, 9]);
is("range(3, 0)", [3, 2, 1]);
is("reverse([1, 2, 3])", [3, 2, 1]);
is('slice(["a", "b", "c"], 1, 3)', ["b", "c"]);
is('sort(["c", "a", "b"])', ["a", "b", "c"]);
is("sum([1, 2, 3])", 6);
is('zipmap(["a", "b"], [1, 2])', { a: 1, b: 2 });
is("chunklist([1, 2, 3, 4, 5], 2)", [[1, 2], [3, 4], [5]]);
is('compact(["a", "", "b"])', ["a", "b"]);
is('coalesce("", "a", "b")', "a");
is("alltrue([true, true])", true);
is("alltrue([true, false])", false);
is("alltrue([])", true);
is("anytrue([false, true])", true);
is("anytrue([])", false);
is("setunion([1, 2], [2, 3])", [1, 2, 3]);
is("setintersection([1, 2, 3], [2, 3, 4])", [2, 3]);
is("setsubtract([1, 2, 3], [2])", [1, 3]);

fails("length(true)", "cannot take the length of a bool");
fails('lookup({ a = 1 }, "z")', "no default was given");
warns('lookup({ a = 1 }, "z")', "two arguments is deprecated");
fails("element([], 0)", "empty list");
fails("element([1], -1)", "cannot be negative");
fails('index(["a"], "z")', "not in the list");
fails('slice([1, 2], 0, 5)', "outside a list of 2");
fails("one([1, 2])", "accepts zero or one");
fails('zipmap(["a"], [1, 2])', "1 keys and 2 values");
fails("chunklist([1], 0)", "at least 1");
fails('coalesce("", null)', "every argument was null or empty");
fails("range(0, 5, 0)", "step cannot be zero");
fails('keys([1])', "expected an object, got a list");

// --- conversion, where a set is sorted and deduplicated -------------------
is('toset(["b", "a", "b"])', ["a", "b"]);
warns('toset(["b", "a", "b"])', "duplicate element");
noWarn('toset(["a", "b"])');
is("tolist([1, 2])", [1, 2]);
is('tostring(5)', "5");
is('tonumber("5")', 5);
is('tobool("true")', true);
is('tomap({ a = 1 })', { a: 1 });
is("tostring(null)", null);
fails('tobool("yes")', "cannot convert");
fails("tomap([1])", "expected an object, got a list");
fails('tonumber("abc")', "cannot use a string as a number");

// --- strings -------------------------------------------------------------
is('upper("abc")', "ABC");
is('lower("ABC")', "abc");
is('title("hello world")', "Hello World");
is('trim("xxhelloxx", "x")', "hello");
is('trimspace("  hi  ")', "hi");
is('trimprefix("hello-world", "hello-")', "world");
is('trimprefix("hello", "nope")', "hello");
is('trimsuffix("hello.tf", ".tf")', "hello");
// An empty suffix must strip nothing. String.endsWith("") is true, so a naive
// implementation returns the empty string here.
is('trimsuffix("hello", "")', "hello");
is('chomp("hi\\n")', "hi");
is('strrev("abc")', "cba");
is('join("-", ["a", "b"])', "a-b");
is('join(",", ["a"], ["b"])', "a,b");
is('split(",", "a,b,c")', ["a", "b", "c"]);
is('split("", "ab")', ["a", "b"]);
is('replace("hello", "l", "L")', "heLLo");
is('replace("a1b2", "/[0-9]/", "#")', "a#b#");
warns('replace("a1", "/[0-9]/", "#")', "RE2");
noWarn('replace("a1", "1", "#")');
is('substr("hello", 1, 3)', "ell");
is('substr("hello", 1, -1)', "ello");
is('substr("hello", -3, 3)', "llo");
is('startswith("hello", "he")', true);
is('endswith("hello", "lo")', true);
is('strcontains("hello", "ell")', true);
is('indent(2, "a\\nb")', "a\n  b");
fails('substr("hi", 0, 5)', "runs past the end");

// --- format --------------------------------------------------------------
is('format("Hello, %s!", "world")', "Hello, world!");
is('format("%d items", 5)', "5 items");
is('format("%05d", 42)', "00042");
is('format("%.2f", 1.005)', "1.00"); // JS toFixed on 1.005
is('format("%s-%s", "a", "b")', "a-b");
is('format("%2$s %1$s", "a", "b")', "b a");
is('format("%q", "a")', '"a"');
is('format("%t", true)', "true");
is('format("%x", 255)', "ff");
is('format("%X", 255)', "FF");
is('format("100%%")', "100%");
is('format("%-5s|", "a")', "a    |");
is('formatlist("%s-%s", "pre", ["a", "b"])', ["pre-a", "pre-b"]);
fails('format("%s %s", "a")', "not enough arguments");
fails('formatlist("%s%s", ["a", "b"], ["c"])', "same length, and these are 2, 1");

// --- regex, with the RE2 caveat -----------------------------------------
is('regex("[a-z]+", "abc123")', "abc");
is('regex("([a-z]+)([0-9]+)", "abc123")', ["abc", "123"]);
is('regex("(?<word>[a-z]+)", "abc")', { word: "abc" });
is('regexall("[0-9]", "a1b2")', ["1", "2"]);
is('regexall("[0-9]", "abc")', []);
fails('regex("[0-9]", "abc")', "did not match");
warns('regex("a(?=b)", "ab")', "does not support lookahead");
warns('regexall("(a)\\\\1", "aa")', "does not support backreferences");
noWarn('regex("[a-z]+", "abc")');

// --- numbers -----------------------------------------------------------
is("abs(-5)", 5);
is("ceil(1.1)", 2);
is("floor(1.9)", 1);
is("max(1, 5, 3)", 5);
is("min(1, 5, 3)", 1);
is("pow(2, 10)", 1024);
is("signum(-3)", -1);
is("signum(0)", 0);
is("log(8, 2)", 3);
is('parseint("ff", 16)', 255);
is('parseint("10", 2)', 2);
fails('parseint("zz", 10)', "cannot read");

// --- encoding ----------------------------------------------------------
is('jsonencode({ a = 1 })', '{"a":1}');
is('jsonencode([1, "a"])', '[1,"a"]');
is('jsondecode("{\\"a\\": 1}")', { a: 1 });
is('jsondecode("[1,2]")', [1, 2]);
is('base64encode("hello")', "aGVsbG8=");
is('base64decode("aGVsbG8=")', "hello");
is('base64encode("héllo")', "aMOpbGxv"); // UTF-8, not latin-1
is('base64decode(base64encode("héllo"))', "héllo");
is('urlencode("a b&c")', "a+b%26c");
fails('jsondecode("{oops}")', "jsondecode:");
fails('base64decode("!!!")', "not valid base64");

// --- network, checked against hand-worked values -----------------------
is('cidrsubnet("10.0.0.0/16", 8, 3)', "10.0.3.0/24");
is('cidrsubnet("10.0.0.0/16", 4, 2)', "10.0.32.0/20");
is('cidrsubnet("172.16.32.0/20", 4, 5)', "172.16.37.0/24");
is('cidrsubnet("10.0.0.0/16", 8, -1)', "10.0.255.0/24");
is('cidrhost("10.0.1.0/24", 5)', "10.0.1.5");
is('cidrhost("10.0.1.0/24", -1)', "10.0.1.255");
is('cidrnetmask("10.0.0.0/22")', "255.255.252.0");
fails('cidrsubnet("10.0.0.0/16", 24, 1)', "newbits is ADDED");
fails('cidrsubnet("10.0.0.0/16", 24, 1)', "newbits is 8");
fails('cidrsubnet("10.0.0.0/16", 2, 4)', "numbered 0 to 3");
fails('cidrhost("10.0.1.0/24", 300)', "outside a /24");
fails('cidrsubnet("2001:db8::/56", 8, 1)', "IPv4 only");
// Bits below the prefix boundary are ignored, so the arithmetic runs against
// the aligned network rather than the address as typed.
is('cidrsubnet("10.0.5.0/16", 8, 1)', "10.0.1.0/24");
is('cidrhost("10.0.1.5/24", 1)', "10.0.1.1");
fails('cidrhost("nope", 1)', "not a valid IPv4 prefix");

// ===========================================================================
// try, can, and the ... expansion
// ===========================================================================

is('try(var.missing, "fallback")', "fallback", scope);
is('try(var.name, "fallback")', "web", scope);
is("try(1 / 0, 2 / 0, 3)", 3);
is("can(var.name)", true, scope);
is("can(var.missing)", false, scope);
// try must work at any depth, not only at the top level.
is('[try(var.missing, "a"), try(var.name, "b")]', ["a", "web"], scope);
is('{ x = try(var.missing, 1) }', { x: 1 }, scope);
is('[for z in var.zones : try(z.nope, "flat")]', ["flat", "flat", "flat"], scope);
fails("try(1 / 0)", "every expression failed");
is("max([3, 1, 2]...)", 3);
is('join("-", ["a", "b"])', "a-b");

// ===========================================================================
// Refused functions: by name, with a reason, never approximated
// ===========================================================================

for (const name of Object.keys(REFUSED)) {
  const r = evaluateExpression(`${name}("x")`);
  ok(`${name} is refused`, r.error !== undefined && r.value === undefined);
  ok(`${name} is refused by name`, r.error?.startsWith(`${name} `) === true);
}
fails("timestamp()", "changes every run");
fails("uuid()", "random value every call");
fails("sha256(\"a\")", "hash implementation this page does not carry");
fails('file("x")', "no access to");
fails('templatefile("x", {})', "templatefile tester");
ok("the refused list is not empty", Object.keys(REFUSED).length > 15);
ok("no refused name is also implemented", Object.keys(REFUSED).every((n) => FUNCTIONS[n] === undefined));

fails("nosuchfunction(1)", "no function called");
fails("nosuchfunction(1)", "Check the spelling");

// ===========================================================================
// Template rendering
// ===========================================================================

const tpl = (t: string, v: Scope = {}) => renderTemplate(t, v);
const renders = (label: string, t: string, expected: string, v: Scope = {}) => {
  const r = tpl(t, v);
  if (r.error !== undefined) {
    failures.push(`template ${label} ERRORED: ${r.error}`);
    return;
  }
  if (r.output === expected) passed++;
  else failures.push(`template ${label} gave ${JSON.stringify(r.output)}, expected ${JSON.stringify(expected)}`);
};
const templateFails = (label: string, t: string, contains: string, v: Scope = {}) => {
  const r = tpl(t, v);
  if (r.error === undefined) {
    failures.push(`template ${label} should have failed, gave ${JSON.stringify(r.output)}`);
    return;
  }
  if (r.error.includes(contains)) passed++;
  else failures.push(`template ${label} failed with "${r.error}", expected "${contains}"`);
};

renders("plain text", "hello", "hello");
renders("interpolation", "hello ${name}", "hello world", { name: "world" });
renders("two interpolations", "${a}-${b}", "x-y", { a: "x", b: "y" });
renders("expression", "${1 + 1}", "2");
renders("escaped dollar", "$${notavar}", "${notavar}");
renders("escaped percent", "%%{notadirective}", "%{notadirective}");
renders("function call", "${upper(name)}", "WEB", { name: "web" });

renders("if true", "%{ if x }yes%{ endif }", "yes", { x: true });
renders("if false", "%{ if x }yes%{ endif }", "", { x: false });
renders("if else", "%{ if x }yes%{ else }no%{ endif }", "no", { x: false });
renders("else if", "%{ if a }A%{ else if b }B%{ else }C%{ endif }", "B", { a: false, b: true });
renders("else if not taken", "%{ if a }A%{ else if b }B%{ else }C%{ endif }", "C", { a: false, b: false });
renders("nested if", "%{ if a }%{ if b }AB%{ endif }%{ endif }", "AB", { a: true, b: true });
renders("nested if outer false", "%{ if a }%{ if b }AB%{ endif }%{ endif }", "", { a: false, b: true });
// An inner if inside a false outer if must not have its condition evaluated at
// all. If it were, this would fail on the undefined variable rather than render
// nothing, which is how a template with a guarded branch breaks.
renders("an inner if is not evaluated when the outer is false", "%{ if false }%{ if nope }x%{ endif }%{ endif }", "");

renders("for over a list", "%{ for x in xs }${x},%{ endfor }", "a,b,c,", { xs: ["a", "b", "c"] });
renders("for over an empty list", "%{ for x in xs }${x}%{ endfor }", "", { xs: [] });
renders("for with an index", "%{ for i, x in xs }${i}:${x} %{ endfor }", "0:a 1:b ", { xs: ["a", "b"] });
renders("for over a map", "%{ for k, v in m }${k}=${v};%{ endfor }", "a=1;b=2;", { m: { b: 2, a: 1 } });
renders("for with an if inside", "%{ for x in xs }%{ if x != \"b\" }${x}%{ endif }%{ endfor }", "ac", { xs: ["a", "b", "c"] });

// A realistic case: the shape people actually write.
renders(
  "an env file",
  "%{ for k, v in env }${k}=${v}\n%{ endfor }",
  "A=1\nB=2\n",
  { env: { A: "1", B: "2" } },
);

// The ~ trimming markers, which exist so a directive on its own line does not
// leave a blank line behind.
renders(
  // The shape from Terraform's own documentation: a right-side ~ only, so the
  // directive's own line vanishes and the body keeps its newline. Getting this
  // wrong collapses every generated file onto a single line.
  "the documented for form",
  "%{ for ip in ips ~}\nserver ${ip}\n%{ endfor ~}\n",
  "server a\nserver b\n",
  { ips: ["a", "b"] },
);
renders(
  // Trimming BOTH sides of both directives eats every adjacent newline. This is
  // correct and it is the behaviour people are surprised by, so it is pinned
  // rather than left to be discovered.
  "trimming both sides eats the newlines",
  "start\n%{~ for x in xs ~}\n${x}\n%{~ endfor ~}\nend",
  "startabend",
  { xs: ["a", "b"] },
);
renders("trim left only", "a  \n%{~ if true }b%{ endif }", "ab");

templateFails("unclosed if", "%{ if true }x", "never closed");
templateFails("unclosed if", "%{ if true }x", "%{ endif }");
templateFails("unclosed for", "%{ for x in [1] }x", "never closed");
templateFails("stray endif", "x%{ endif }", "endif with no matching if");
templateFails("stray else", "x%{ else }y", "else with no matching if");
templateFails("stray endfor", "x%{ endfor }", "endfor with no matching for");
templateFails("unknown directive", "%{ while true }x", "not a template directive");
templateFails("unknown directive", "%{ while true }x", "if, else, else if, endif, for and endfor");
templateFails("unterminated interpolation", "${ 1 + ", "Unterminated");
templateFails("for over a number", "%{ for x in 5 }x%{ endfor }", "needs a list or map");
templateFails("a list in a string", "${xs}", "Cannot put a list into a string", { xs: [1] });
templateFails("an undefined variable", "${nope}", "no \"nope\" in scope");

// Warnings propagate out of a template.
ok(
  "a template surfaces the evaluator's warnings",
  tpl("${toset([\"a\", \"a\"])[0]}").warnings.some((w) => w.includes("duplicate element")),
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} hcl expr checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
