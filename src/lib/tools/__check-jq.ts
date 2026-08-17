// Harness for jq.ts.
//
// **Every expectation here was verified against REAL jq**, not recorded from
// this implementation. node-jq was installed in a scratch directory and a
// differential sweep of 82 filters over one document reached 82/82 agreement,
// which is where these values come from. node-jq is NOT a dependency of the
// site, per the rule in src/lib/tools/README.md: the oracle stays outside the
// repository and its verdicts come inside it.
//
// The sweep earned its keep immediately. `.items[-1]`, a negative index from
// the end of an array, failed to parse: the tokenizer emits `-` as punctuation
// and the parser had no case for a negative number literal. 81 of 82 cases
// agreed and that one did not, which is precisely the kind of gap hand-picked
// assertions do not find.
//
// Two more traps the sweep hit in the COMPARISON rather than the code, recorded
// because both looked correct: jq prints a stream of values rather than one
// value, so parsing its output needs depth tracking, and "a top level value
// starts at column 0" is wrong because a closing bracket is at column 0 too.

import { parseJq, evalJq, tokenizeJq, runJq, JqError, SUPPORTED } from "./jq";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const DOC = {
  items: [
    { name: "alpha", qty: 3, tags: ["red", "blue"], active: true },
    { name: "beta", qty: 10, tags: [] as string[], active: false },
    { name: "gamma", qty: 7, tags: ["blue"], active: true },
  ],
  total: 20,
  meta: { region: "eu-west-1", nested: { deep: "value" } },
  mixed: [1, "two", null, true, [5], { k: "v" }],
  empty: [] as unknown[],
};

/** Run a filter and compare the whole result STREAM, serialised. */
const gives = (filter: string, expected: unknown) => {
  checks += 1;
  let actual: unknown;
  try {
    actual = evalJq(parseJq(filter), DOC as never);
  } catch (e) {
    failures.push(`${filter} threw: ${(e as Error).message}`);
    return;
  }
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    failures.push(`${filter} gave ${JSON.stringify(actual)} not ${JSON.stringify(expected)}`);
  }
};

const throws = (filter: string, because: string) => {
  checks += 1;
  try {
    evalJq(parseJq(filter), DOC as never);
    failures.push(`${filter} should have thrown (${because})`);
  } catch { /* expected */ }
};

// --- verified against real jq: paths -----------------------------------------

gives(".total", [20]);
gives(".missing", [null]);
gives(".meta.region", ["eu-west-1"]);
gives(".meta.nested.deep", ["value"]);
// A path through a missing key stays null all the way down rather than erroring.
gives(".missing.alsomissing", [null]);
gives('.meta."region"', ["eu-west-1"]);
gives(".items[0].name", ["alpha"]);
// The case the differential sweep found. A negative index counts from the end.
gives(".items[-1]", [DOC.items[2]]);
gives(".mixed[-1]", [{ k: "v" }]);
gives(".missing?", [null]);

// --- streams -----------------------------------------------------------------

gives(".items[] | .name", ["alpha", "beta", "gamma"]);
gives("[.items[] | .name]", [["alpha", "beta", "gamma"]]);
gives(".total, .meta.region", [20, "eu-west-1"]);
gives("empty", []);
gives("[empty]", [[]]);
gives("[.empty[]]", [[]]);
gives("[.items[] | .tags[]]", [["red", "blue", "blue"]]);

// --- select emits nothing rather than false ----------------------------------

gives("[.items[] | select(.active) | .name]", [["alpha", "gamma"]]);
gives("[.items[] | select(.qty > 5) | .name]", [["beta", "gamma"]]);
gives("[.items[] | select(.qty > 1000)]", [[]]);
gives("[.items[] | select(.tags | length > 0) | .name]", [["alpha", "gamma"]]);

// --- length, keys, type ------------------------------------------------------

gives(".items | length", [3]);
gives(".meta | length", [2]);
// length on a number is its absolute value, which is jq and is not obvious.
gives(".total | length", [20]);
gives(".empty | length", [0]);
gives(".items | keys", [[0, 1, 2]]);
gives(".meta | keys", [["nested", "region"]]);
gives(".items[0] | keys", [["active", "name", "qty", "tags"]]);
gives(".mixed[] | type", ["number", "string", "null", "boolean", "array", "object"]);

// --- type filters ------------------------------------------------------------

gives("[.mixed[] | numbers]", [[1]]);
gives("[.mixed[] | strings]", [["two"]]);
gives("[.mixed[] | nulls]", [[null]]);
gives("[.mixed[] | booleans]", [[true]]);
gives("[.mixed[] | arrays]", [[[5]]]);
gives("[.mixed[] | objects]", [[{ k: "v" }]]);

// --- collection functions ----------------------------------------------------

gives(".items | map(.qty)", [[3, 10, 7]]);
gives(".items | map(.qty) | add", [20]);
gives(".empty | add", [null]);
gives('.items | map(.name) | join(", ")', ["alpha, beta, gamma"]);
gives(".items | map(.qty) | sort", [[3, 7, 10]]);
gives(".items | sort_by(.qty) | map(.name)", [["alpha", "gamma", "beta"]]);
gives(".items | map(.qty) | max", [10]);
gives(".items | map(.qty) | min", [3]);
gives(".items | map(.qty) | reverse", [[7, 10, 3]]);
gives("[.items[] | .tags[]] | unique", [["blue", "red"]]);
gives("[.items[].tags] | flatten", [["red", "blue", "blue"]]);
gives(".items | first", [DOC.items[0]]);
gives(".items | last", [DOC.items[2]]);
gives(".items | map(.qty) | add / length", [20 / 3]);

// --- entries -----------------------------------------------------------------

gives(".meta | to_entries", [[{ key: "region", value: "eu-west-1" }, { key: "nested", value: { deep: "value" } }]]);
gives(".meta | to_entries | from_entries", [DOC.meta]);

// --- has, strings, numbers ---------------------------------------------------

gives('.items[0] | has("name")', [true]);
gives('.items[0] | has("nope")', [false]);
gives('.items[0].tags | contains(["red"])', [true]);
gives(".meta.region | ascii_upcase", ["EU-WEST-1"]);
gives('.meta.region | split("-")', [["eu", "west", "1"]]);
gives('.meta.region | startswith("eu")', [true]);
gives('.meta.region | endswith("1")', [true]);
gives(".total | tostring", ["20"]);
gives('"42" | tonumber', [42]);
gives(".total | tostring | length", [2]);

// --- object construction is a cartesian product over streams -----------------

gives(".items[0] | {name, qty}", [{ name: "alpha", qty: 3 }]);
gives(".items[] | {n: .name}", [{ n: "alpha" }, { n: "beta" }, { n: "gamma" }]);
gives("[.items[] | {n: .name, q: .qty}]", [[
  { n: "alpha", q: 3 }, { n: "beta", q: 10 }, { n: "gamma", q: 7 },
]]);

// --- operators ---------------------------------------------------------------

gives(".total + 1", [21]);
gives(".total - 5", [15]);
gives(".total * 2", [40]);
gives(".total / 4", [5]);
gives(".total % 7", [6]);
gives("-.total", [-20]);
gives(".total == 20", [true]);
gives(".total != 20", [false]);
gives(".total > 5 and .total < 30", [true]);
gives(".total > 100 or .total < 30", [true]);
gives(".items[0].active | not", [false]);

// --- slices ------------------------------------------------------------------

gives(".items[0:2] | length", [2]);
gives(".items[1:] | length", [2]);
gives(".items[:1] | length", [1]);

// --- errors, in the right places ---------------------------------------------

// A field access on null is fine; on a number it is fatal. Same filter, and the
// difference is the data, which is why a filter that works in testing fails on
// real input.
gives(".missing.deeper", [null]);
throws(".total.field", "a number cannot be indexed by a field name");
throws(".total[]", "a number cannot be iterated");
throws(".total | keys", "a number has no keys");
throws(".total | map(.x)", "a number cannot be mapped over");
throws(".meta.region | tonumber", "a non-numeric string is not a number");
throws(".total / 0", "division by zero");
// The optional form turns the fatal case into an empty stream.
gives("[.total | .field?]", [[]]);
gives("[.total | .[]?]", [[]]);

// --- the subset boundary is REPORTED, never guessed at -----------------------

for (const unsupported of ["reduce .[] as $x (0; . + $x)", "if . then 1 else 2 end", "def f: .; f", ".a as $x | $x", "try .a catch 1"]) {
  checks += 1;
  try {
    parseJq(unsupported);
    failures.push(`${unsupported} should be reported as unsupported`);
  } catch (e) {
    if (!(e instanceof JqError)) failures.push(`${unsupported} threw the wrong error type`);
  }
}
ok("the supported list is published and non-trivial", SUPPORTED.length > 40);
ok("and it names select", SUPPORTED.includes("select(f)"));

// --- the tokenizer -----------------------------------------------------------

ok("a string is one token", tokenizeJq('"a b c"').length === 1);
ok("and keeps its contents", tokenizeJq('"a b c"')[0].v === "a b c");
ok("an unterminated string is reported", (() => { try { tokenizeJq('"abc'); return false; } catch { return true; } })());
ok("a pipe is punctuation", tokenizeJq("|")[0].k === "punct");
ok("two-character operators lex as one token", tokenizeJq("==").length === 1);

// --- the text layer ----------------------------------------------------------

const run = (filter: string, json: string): AnalysisResult => runJq(`filter: ${filter}\n${json}`);
const ids = (r: AnalysisResult): string[] => r.findings.map((x) => x.id);

ok("empty input is not an error", runJq("").findings.length === 0);
ok("a missing filter line is explained", runJq('{"a":1}').verdict.title === "No filter line found");
ok("an empty filter is explained", runJq("filter:\n{}").verdict.title === "The filter is empty");
ok("no JSON is explained", runJq("filter: .").verdict.title === "There is no JSON to run against");
ok("bad JSON is reported", run(".", "{oops").verdict.title === "The JSON does not parse");
ok("a bad filter is reported", run("reduce", "{}").verdict.title === "The filter does not parse");
ok("and it says the subset is a subset", ids(run("reduce", "{}")).includes("JQ-SUBSET"));
ok("a runtime failure is reported", run(".a.b", '{"a": 5}').verdict.title === "The filter failed on this input");
ok("and names the reason", ids(run(".a.b", '{"a": 5}')).includes("JQ-RUNTIME-ERROR"));

{
  const r = run(".items[] | .name", JSON.stringify(DOC));
  ok("a multi-result filter reports the stream", ids(r).includes("JQ-STREAM"));
  ok("and the verdict counts them", r.verdict.title === "3 results");
  ok("and the output has one value per line group", (r.formatted ?? "").split("\n").length >= 3);
}
{
  const r = run("[.items[] | .name]", JSON.stringify(DOC));
  ok("a collected filter is one result", r.verdict.title === "1 result");
  ok("and does not report a stream", !ids(r).includes("JQ-STREAM"));
}
{
  const r = run(".items[] | select(.qty > 1000)", JSON.stringify(DOC));
  ok("an empty stream is reported", ids(r).includes("JQ-EMPTY-STREAM"));
  ok("and the verdict explains it is not an error", r.verdict.title.includes("empty stream"));
}
{
  const r = run(".missing", '{"a":1}');
  ok("an all-null result is raised to high", r.findings.find((x) => x.id === "JQ-NULL-RESULT")?.severity === "high");
  // A genuinely MIXED result: beta has an empty tags array, so its .tags[0] is
  // null while the other two are strings. The first version of this used
  // `[.items[] | .nope] | .[]`, which is null for every item, so it exercised
  // the all-null branch and asserted the mixed one.
  const partial = run(".items[] | .tags[0]", JSON.stringify(DOC));
  ok("the mixed case really is mixed", partial.verdict.title === "3 results");
  ok("a partly null result is informational", partial.findings.find((x) => x.id === "JQ-NULL-RESULT")?.severity === "info");
}

{
  const r = run(".items[0]", JSON.stringify(DOC));
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  ok("no em or en dashes anywhere in the output", !dashes.test(
    [r.formatted ?? "", r.verdict.title, r.verdict.detail,
      ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""])].join("\n"),
  ));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} jq checks pass`);
