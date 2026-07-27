// Harness for the kubectl JSONPath tester.
//
// The risk this file exists to remove: implementing generic JSONPath, asserting
// it against itself, and shipping a page whose whole claim is that it is not
// generic JSONPath. So the first block asserts the worked examples published on
// kubernetes.io, against the exact document that page uses, with the outputs
// that page states. Those expectations were not written by reading this
// implementation.
//
// The second block covers the dialect traps the page is built around, and the
// third feeds the analyzer malformed expressions on purpose: unbalanced braces,
// an unterminated quote, a filter that never closes, a range with no end, a
// document nested past any sane depth. Every one of those must produce a
// verdict rather than an exception, and must return rather than hang.
//
// Run:
//   npx esbuild src/lib/tools/__check-jsonpath.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/jsonpath.mjs" \
//     && node "$TEMP/jsonpath.mjs"

import {
  analyzeJsonPath,
  evaluateJsonPath,
  goFormat,
  parseJsonPath,
} from "./jsonpath";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail ? `${label}\n       ${detail}` : label);
  }
};

const show = (text: string) =>
  JSON.stringify(text).replace(/\\\\/g, "\\");

// --- block 1: the worked examples published on kubernetes.io ----------------
//
// This is the document from the "JSONPath Support" reference page, verbatim.

const DOCS_JSON = `{
    "kind": "List",
    "items":[
        {
            "kind":"None",
            "metadata":{"name":"127.0.0.1"},
            "status":{
                "capacity":{"cpu":"4"},
                "addresses":[{"type": "LegacyHostIP", "address":"127.0.0.1"}]
            }
        },
        {
            "kind":"None",
            "metadata":{"name":"127.0.0.2"},
            "status":{
                "capacity":{"cpu":"8"},
                "addresses":[
                    {"type": "LegacyHostIP", "address":"127.0.0.2"},
                    {"type": "another", "address":"127.0.0.3"}
                ]
            }
        }
    ],
    "users":[
        {
            "name": "myself",
            "user": {}
        },
        {
            "name": "e2e",
            "user": {"username": "admin", "password": "secret"}
        }
    ]
}`;

const DOCS_DATA: unknown = JSON.parse(DOCS_JSON);

/** Run an expression against a parsed object and return exactly what kubectl prints. */
const run = (expression: string, data: unknown = DOCS_DATA): string => {
  const parsed = parseJsonPath(expression);
  if (parsed.error) return `PARSE ERROR: ${parsed.error.message}`;
  const result = evaluateJsonPath(parsed.nodes, data);
  if (result.error) return `EVAL ERROR: ${result.error}`;
  return result.output;
};

const printsAs = (expression: string, expected: string, note = "") => {
  const actual = run(expression);
  check(
    `docs    ${expression}${note ? `  (${note})` : ""}`,
    actual === expected,
    `expected ${show(expected)}\n       got      ${show(actual)}`,
  );
};

console.log("\nblock 1: the examples and outputs documented on kubernetes.io");

printsAs("{.kind}", "List");
printsAs("{['kind']}", "List", "bracket form of a plain key");
printsAs("{.users[0].name}", "myself", "subscript operator");
printsAs("{.items[*].metadata.name}", "127.0.0.1 127.0.0.2", "wildcard, space separated");
printsAs("{..name}", "127.0.0.1 127.0.0.2 myself e2e", "recursive descent");
printsAs(
  "{.users[?(@.name==\"e2e\")].user.password}",
  "secret",
  "filter",
);
printsAs(
  "{.items[*]['metadata.name', 'status.capacity']}",
  "127.0.0.1 127.0.0.2 map[cpu:4] map[cpu:8]",
  "union, and Go map printing",
);
printsAs(
  "{range .items[*]}[{.metadata.name}, {.status.capacity}] {end}",
  "[127.0.0.1, map[cpu:4]] [127.0.0.2, map[cpu:8]] ",
  "range with literal text outside the braces",
);
printsAs(
  String.raw`{range .items[*]}{.metadata.name}{'\t'}{end}`,
  "127.0.0.1\t127.0.0.2\t",
  "single-quoted tab literal",
);
printsAs("kind is {.kind}", "kind is List", "text outside braces is literal");
printsAs("{@}", goFormat(DOCS_DATA), "@ is the whole input");

// --- block 2: kubectl get pods -o json, and the dialect traps ---------------

const PODS = {
  apiVersion: "v1",
  kind: "List",
  items: [
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name: "api-7d9f5c8b64-lm2xq",
        namespace: "prod",
        deletionTimestamp: null,
        labels: {
          "app.kubernetes.io/name": "api",
          tier: "web",
        },
        annotations: {
          "kubernetes.io/change-cause": "kubectl set image deployment/api app=nginx:1.27",
          "checksum/config": "9f2b",
        },
      },
      spec: {
        nodeName: "ip-10-0-1-23",
        containers: [
          { name: "app", image: "nginx:1.27", ports: [{ containerPort: 8080 }] },
        ],
      },
      status: { phase: "Running", podIP: "10.0.1.23" },
    },
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name: "web-5f6c9d",
        namespace: "prod",
        labels: { "app.kubernetes.io/name": "web", tier: "web" },
        annotations: {},
      },
      spec: {
        containers: [
          { name: "app", image: "nginx:1.25", ports: [{ containerPort: 80 }] },
        ],
      },
      status: { phase: "Pending" },
    },
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name: "db-0",
        namespace: "prod",
        labels: { "app.kubernetes.io/name": "db", tier: "data" },
        annotations: {},
      },
      spec: {
        nodeName: "ip-10-0-2-11",
        containers: [
          { name: "postgres", image: "postgres:16", ports: [{ containerPort: 5432 }] },
        ],
      },
      status: { phase: "Running", podIP: "10.0.2.11" },
    },
  ],
};

const PODS_JSON = JSON.stringify(PODS, null, 2);

const pods = (expression: string, expected: string, note = "") => {
  const actual = run(expression, PODS);
  check(
    `pods    ${expression}${note ? `  (${note})` : ""}`,
    actual === expected,
    `expected ${show(expected)}\n       got      ${show(actual)}`,
  );
};

console.log("\nblock 2: kubectl get pods -o json, and the dialect differences");

pods("{.items[0].metadata.name}", "api-7d9f5c8b64-lm2xq", "plain path");
pods(
  "{.items[*].metadata.name}",
  "api-7d9f5c8b64-lm2xq web-5f6c9d db-0",
  "wildcard over items",
);
pods(
  String.raw`{range .items[*]}{.metadata.name}{"\t"}{.status.phase}{"\n"}{end}`,
  "api-7d9f5c8b64-lm2xq\tRunning\nweb-5f6c9d\tPending\ndb-0\tRunning\n",
  "the expression everybody copies",
);
pods(
  "{range .items[*]}{.metadata.name}{end}",
  "api-7d9f5c8b64-lm2xqweb-5f6c9ddb-0",
  "a range with no literal concatenates, it does not space separate",
);
pods(
  String.raw`{.items[0].metadata.annotations.kubernetes\.io/change-cause}`,
  "kubectl set image deployment/api app=nginx:1.27",
  "escaped dot in an annotation key",
);
pods(
  String.raw`{.items[0].metadata.labels['app\.kubernetes\.io/name']}`,
  "api",
  "bracket form with the dots escaped",
);
pods(
  "{.items[0].metadata.labels['app.kubernetes.io/name']}",
  "",
  "bracket form WITHOUT the escapes matches nothing, unlike standard JSONPath",
);
pods(
  "{.items[0].metadata.annotations.kubernetes.io/change-cause}",
  "",
  "unescaped dot outside brackets also matches nothing",
);
pods(
  '{.items[?(@.status.phase=="Running")].metadata.name}',
  "api-7d9f5c8b64-lm2xq db-0",
  "filter on a string field",
);
pods(
  '{.items[?(@.status.phase!="Running")].metadata.name}',
  "web-5f6c9d",
  "!= filter",
);
pods(
  "{.items[?(@.spec.nodeName)].metadata.name}",
  "api-7d9f5c8b64-lm2xq db-0",
  "existence filter, no comparison",
);
pods(
  "{.items[?(@.spec.containers[0].ports[0].containerPort==8080)].metadata.name}",
  "api-7d9f5c8b64-lm2xq",
  "integer comparison against a whole JSON number",
);
pods("{.items[0:2].metadata.name}", "api-7d9f5c8b64-lm2xq web-5f6c9d", "slice");
pods("{.items[-1].metadata.name}", "db-0", "negative index is the last element");
pods("{.items[0].metadata.namez}", "", "a typo prints nothing");
pods(
  "{.items[0].metadata.labels}",
  "map[app.kubernetes.io/name:api tier:web]",
  "stopping at an object gives Go's map syntax",
);
pods(
  "{.items[0].metadata.deletionTimestamp}",
  "<nil>",
  "a present-but-null key prints <nil>",
);
pods("{..podIP}", "10.0.1.23 10.0.2.11", "recursive descent finds both");
pods("{.items.metadata.name}", "", "a field on a list matches nothing");

// kubectl errors on these rather than printing nothing, and the distinction is
// the whole point of separating a silent miss from a hard failure.
check(
  "pods    an index past the end of the list is an error, not an empty result",
  run("{.items[9].metadata.name}", PODS) ===
    "EVAL ERROR: array index out of bounds: index 9, length 3",
  run("{.items[9].metadata.name}", PODS),
);
check(
  "pods    a slice past the end of the list is an error too",
  run("{.items[0:5].metadata.name}", PODS).startsWith(
    "EVAL ERROR: array index out of bounds",
  ),
  run("{.items[0:5].metadata.name}", PODS),
);
check(
  "pods    comparing a string field to a number is refused",
  run('{.items[?(@.status.phase==0)].metadata.name}', PODS) ===
    "EVAL ERROR: incompatible types for comparison",
  run('{.items[?(@.status.phase==0)].metadata.name}', PODS),
);
check(
  "pods    a single = is parsed and then rejected by the evaluator",
  run('{.items[?(@.status.phase="Running")].metadata.name}', PODS) ===
    "EVAL ERROR: unrecognized filter operator =",
  run('{.items[?(@.status.phase="Running")].metadata.name}', PODS),
);
check(
  "pods    a double-quoted bracket key is an invalid array index",
  run('{.items[0].metadata.labels["tier"]}', PODS) ===
    'PARSE ERROR: invalid array index "tier"',
  run('{.items[0].metadata.labels["tier"]}', PODS),
);
check(
  "pods    && inside a filter is a parse error",
  run('{.items[?(@.status.phase=="Running" && @.metadata.name=="db-0")]}', PODS).startsWith(
    "PARSE ERROR",
  ),
  run('{.items[?(@.status.phase=="Running" && @.metadata.name=="db-0")]}', PODS),
);

// --- block 3: the analyzer contract ----------------------------------------

const doc = (expression: string, body = PODS_JSON) => `${expression}\n${body}`;

const analyzed = (label: string, input: string) => {
  const started = Date.now();
  try {
    const result = analyzeJsonPath(input);
    const elapsed = Date.now() - started;
    const usable =
      !!result.verdict &&
      typeof result.verdict.ok === "boolean" &&
      typeof result.verdict.title === "string" &&
      result.verdict.title !== "" &&
      Array.isArray(result.findings);
    check(`verdict ${label}`, usable, "returned without a usable verdict");
    check(
      `fast    ${label}`,
      elapsed < 4000,
      `took ${elapsed}ms, which is long enough to read as a hang`,
    );
    return result;
  } catch (err) {
    check(
      `verdict ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
    check(`fast    ${label}`, false, "threw before it could finish");
    return null;
  }
};

const hasFinding = (
  label: string,
  input: string,
  id: string,
  expectOk?: boolean,
) => {
  const result = analyzed(label, input);
  if (!result) return;
  check(
    `rule    ${label} -> ${id}`,
    result.findings.some((f) => f.id === id),
    `findings were: ${result.findings.map((f) => f.id).join(", ") || "(none)"}`,
  );
  if (expectOk !== undefined) {
    check(
      `${expectOk ? "pass" : "fail"}    ${label} verdict`,
      result.verdict.ok === expectOk,
      `verdict was ${result.verdict.ok ? "ok" : "not ok"}: ${result.verdict.title}`,
    );
  }
};

console.log("\nblock 3: every malformed expression returns a verdict, none throw");

analyzed("empty input", "");
analyzed("whitespace only", "   \n\n  ");
analyzed("expression only, no document", "{.items[*].metadata.name}");
analyzed("document only, no expression", PODS_JSON);
analyzed("unbalanced open brace", doc("{.items[*].metadata.name"));
analyzed("unbalanced close brace", doc(".items[*].metadata.name}"));
analyzed("brace opened twice", doc("{{.items[*]}}"));
analyzed("unterminated quoted string", doc(String.raw`{range .items[*]}{"\n{end}`));
analyzed("unterminated filter", doc('{.items[?(@.status.phase=="Running"].metadata.name}'));
analyzed("unterminated array", doc("{.items[0.metadata.name}"));
analyzed("empty action", doc("{}"));
analyzed("bare dollar", doc("{$}"));
analyzed("unknown identifier", doc("{foreach .items[*]}{.metadata.name}{end}"));
analyzed("filter on a mapping", doc("{.items[0].metadata[?(@.name)]}"));
analyzed("step of zero", doc("{.items[0:3:0].metadata.name}"));
analyzed("negative step", doc("{.items[0:3:-1].metadata.name}"));
analyzed("triple recursive descent", doc("{...name}"));
analyzed("nothing but braces", doc("{{{{{{"));
analyzed("expression is one very long path", doc(`{${".a".repeat(900)}}`));
analyzed("expression past the length cap", doc(`{${".a".repeat(3000)}}`));
analyzed("wildcard over everything", doc("{..*}"));
analyzed("recursive descent then wildcard then recursive descent", doc("{..*..*}"));
analyzed("document is a JSON scalar", doc("{.metadata.name}", '"just a string"'));
analyzed("document is JSON null", doc("{.metadata.name}", "null"));
analyzed("document is invalid JSON", doc("{.metadata.name}", '{"a": 1,}'));
analyzed("document is invalid YAML", doc("{.metadata.name}", "a:\n\t- b"));

// A bare `- ` is legal YAML and parses to null. Guarding a list with
// Array.isArray and then trusting its elements is the recurring bug in this
// codebase, so the null element has to survive a walk over it.
const NULL_ELEMENT_YAML = `apiVersion: v1
kind: List
items:
  -
  - metadata:
      name: real
    status:
      phase: Running
`;
analyzed("YAML list holding a null element", doc("{.items[*].metadata.name}", NULL_ELEMENT_YAML));
check(
  "null    a null list element is skipped rather than crashing the walk",
  run("{.items[*].metadata.name}", {
    items: [null, { metadata: { name: "real" } }],
  }) === "real",
  run("{.items[*].metadata.name}", {
    items: [null, { metadata: { name: "real" } }],
  }),
);
check(
  "null    a null element does not become an empty match either",
  run("{.items[*].metadata}", { items: [null, { metadata: { a: 1 } }] }) ===
    "map[a:1]",
  run("{.items[*].metadata}", { items: [null, { metadata: { a: 1 } }] }),
);

// A document nested far deeper than anything real, to prove the recursive
// evaluator is bounded rather than trusting the input's shape. Built as text,
// because JSON.stringify would recurse on it before the analyzer ever saw it.
const deepJson = (levels: number) =>
  `${'{"nested":'.repeat(levels)}{"name":"bottom"}${"}".repeat(levels)}`;

analyzed("recursive descent over a 300 level document", doc("{..name}", deepJson(300)));

// Past the depth cap the evaluator has to report rather than overflow. The
// object is built with a loop so nothing recurses on the way in.
let deep: Record<string, unknown> = { name: "bottom" };
for (let i = 0; i < 5000; i++) deep = { nested: deep };
let deepOutcome = "threw";
try {
  const parsed = parseJsonPath("{..name}");
  const result = evaluateJsonPath(parsed.nodes, deep);
  deepOutcome = result.error ?? "no error";
} catch (err) {
  deepOutcome = `threw ${err instanceof Error ? err.message : String(err)}`;
}
check(
  "deep    a document past the depth cap is reported rather than overflowing",
  /nests deeper than/.test(deepOutcome),
  `outcome was: ${deepOutcome}`,
);

console.log("\nblock 4: each rule the page promises actually fires");

hasFinding(
  "no braces at all",
  doc(".items[0].metadata.name"),
  "JSONPATH_NO_BRACES",
  false,
);
hasFinding(
  "unescaped dot in an annotation key",
  doc("{.items[0].metadata.annotations.kubernetes.io/change-cause}"),
  "JSONPATH_UNESCAPED_DOT",
  false,
);
hasFinding(
  "unescaped dot inside a bracket key",
  doc("{.items[0].metadata.labels['app.kubernetes.io/name']}"),
  "JSONPATH_BRACKET_UNESCAPED_DOT",
  false,
);
hasFinding(
  "double-quoted bracket key",
  doc('{.items[0].metadata.labels["tier"]}'),
  "JSONPATH_BRACKET_DOUBLE_QUOTE",
  false,
);
hasFinding(
  "range with no end",
  doc(String.raw`{range .items[*]}{.metadata.name}{"\n"}`),
  "JSONPATH_RANGE_NO_END",
  false,
);
hasFinding("end with no range", doc("{end}"), "JSONPATH_END_NO_RANGE", false);
hasFinding(
  "single = in a filter",
  doc('{.items[?(@.status.phase="Running")].metadata.name}'),
  "JSONPATH_FILTER_OPERATOR",
  false,
);
hasFinding(
  "regex operator in a filter",
  doc("{.items[?(@.metadata.name=~/^web/)].metadata.name}"),
  "JSONPATH_FILTER_REGEX",
  false,
);
hasFinding(
  "&& in a filter",
  doc('{.items[?(@.status.phase=="Running" && @.spec.nodeName)]}'),
  "JSONPATH_FILTER_LOGIC",
  false,
);
hasFinding(
  "path matching nothing",
  doc("{.items[0].metadata.namez}"),
  "JSONPATH_NO_MATCH",
  false,
);
hasFinding(
  "field asked for on a list",
  doc("{.items.metadata.name}"),
  "JSONPATH_LIST_NEEDS_INDEX",
  false,
);
hasFinding(
  "range with no separator between iterations",
  doc("{range .items[*]}{.metadata.name}{end}"),
  "JSONPATH_RANGE_NO_SEPARATOR",
  true,
);
hasFinding(
  "path stopping at an object",
  doc("{.items[0].metadata.labels}"),
  "JSONPATH_GO_MAP_PRINTED",
  true,
);
hasFinding(
  "wildcard over a mapping",
  doc("{.items[0].metadata.labels.*}"),
  "JSONPATH_MAP_ORDER",
  true,
);
hasFinding(
  "several values in one group",
  doc("{.items[*].metadata.name}"),
  "JSONPATH_OUTPUT_NOT_JSON",
  true,
);
hasFinding(
  "a matched value is JSON null",
  doc("{.items[0].metadata.deletionTimestamp}"),
  "JSONPATH_NIL_PRINTED",
  true,
);
hasFinding(
  "backslash-n written outside the braces",
  doc(String.raw`{.items[0].metadata.name}\n`),
  "JSONPATH_LITERAL_ESCAPE",
  true,
);
hasFinding(
  "template containing a space",
  doc(String.raw`{range .items[*]}{.metadata.name}{"\n"}{end}`),
  "JSONPATH_SHELL_QUOTING",
  true,
);
hasFinding(
  "out of bounds subscript",
  doc("{.items[9].metadata.name}"),
  "JSONPATH_EVALUATION_ERROR",
  false,
);

console.log("\nblock 5: the false-positive gate and the wiring details");

const clean = analyzed(
  "a correct range expression",
  doc(String.raw`{range .items[*]}{.metadata.name}{"\t"}{.status.phase}{"\n"}{end}`),
);
if (clean) {
  check(
    "clean   a correct expression passes",
    clean.verdict.ok,
    `verdict was ${clean.verdict.title}`,
  );
  check(
    "clean   a correct expression reports no validity problem above info",
    clean.findings.every((f) => f.severity === "info"),
    `findings were: ${clean.findings.map((f) => `${f.id}/${f.severity}`).join(", ")}`,
  );
  check(
    "clean   the printed output is offered as the formatted panel, not as a fix",
    clean.formatted === "api-7d9f5c8b64-lm2xq\tRunning\nweb-5f6c9d\tPending\ndb-0\tRunning\n" &&
      clean.formattedApply === false,
    `formatted was ${show(clean.formatted ?? "")}`,
  );
}

const noSuggestion = analyzed(
  "a near miss names the key that does exist",
  doc("{.items[0].metadata.namez}"),
);
if (noSuggestion) {
  const miss = noSuggestion.findings.find((f) => f.id === "JSONPATH_NO_MATCH");
  check(
    "near    the nearest existing key is named",
    !!miss && /"name"/.test(miss.detail),
    `detail was: ${miss?.detail ?? "(no finding)"}`,
  );
  check(
    "near    the keys present at that point are shown as evidence",
    !!miss && (miss.evidence ?? "").includes("namespace"),
    `evidence was: ${miss?.evidence ?? "(none)"}`,
  );
}

const dotted = analyzed(
  "an unescaped annotation key names the escaped form",
  doc("{.items[0].metadata.annotations.kubernetes.io/change-cause}"),
);
if (dotted) {
  const rule = dotted.findings.find((f) => f.id === "JSONPATH_UNESCAPED_DOT");
  check(
    "fix     the unescaped-dot fix is the corrected expression",
    !!rule && rule.fix.includes(String.raw`kubernetes\.io/change-cause`),
    `fix was: ${rule?.fix ?? "(no finding)"}`,
  );
}

// The expression can arrive exactly as it is typed at a shell.
for (const [label, first] of [
  ["bare braces", "{.items[*].metadata.name}"],
  ["jsonpath= prefix", "jsonpath={.items[*].metadata.name}"],
  ["single quoted", "-o jsonpath='{.items[*].metadata.name}'"],
  ["whole kubectl line", `kubectl get pods -n prod -o jsonpath='{.items[*].metadata.name}'`],
  ["equals form", "-o=jsonpath=\"{.items[*].metadata.name}\""],
] as const) {
  const result = analyzed(`expression written as: ${label}`, doc(first));
  check(
    `input   ${label} produces the same output`,
    !!result && result.formatted === "api-7d9f5c8b64-lm2xq web-5f6c9d db-0",
    `formatted was ${show(result?.formatted ?? "")}`,
  );
}

// A document with no expression must say so rather than trying to evaluate the
// first line of JSON as a template.
for (const [label, body] of [
  ["minified JSON", JSON.stringify(PODS)],
  ["pretty JSON", PODS_JSON],
  ["YAML", "apiVersion: v1\nkind: Pod\nmetadata:\n  name: api\n"],
  ["YAML with a leading separator", "---\napiVersion: v1\nkind: Pod\n"],
] as const) {
  const result = analyzed(`document with no expression: ${label}`, body);
  check(
    `input   ${label} with no expression is reported as such`,
    !!result && result.verdict.title === "No JSONPath expression found",
    `verdict was ${result?.verdict.title ?? "(none)"}`,
  );
}

// A parse failure has to carry a line and a column, like every other tool here.
const badParse = analyzed("parse error carries a position", doc("{.items[*"));
check(
  "posn    a parse failure reports a line and a column",
  !!badParse &&
    badParse.verdict.line === 1 &&
    typeof badParse.verdict.column === "number" &&
    typeof badParse.verdict.excerpt === "string",
  `verdict was ${JSON.stringify(badParse?.verdict)}`,
);

// A document parse failure has to point at the line in the pasted text, which
// is one further down than the document parser's own numbering.
const badDoc = analyzed(
  "document parse error is offset by the expression line",
  "{.items[*].metadata.name}\n{\n  \"a\": 1,\n}\n",
);
check(
  "posn    a document error is reported at its line in the pasted text",
  !!badDoc && badDoc.verdict.line === 4,
  `verdict line was ${badDoc?.verdict.line}, expected 4`,
);

// Multi-document YAML becomes a List, because that is what kubectl hands the
// template when a get returns more than one object.
const multi = analyzed(
  "multi-document YAML",
  doc(
    "{.items[*].metadata.name}",
    "apiVersion: v1\nkind: Pod\nmetadata:\n  name: one\n---\napiVersion: v1\nkind: Pod\nmetadata:\n  name: two\n",
  ),
);
check(
  "multi   two YAML documents are wrapped as List items",
  !!multi && multi.formatted === "one two",
  `formatted was ${show(multi?.formatted ?? "")}`,
);

// One mistake gets one finding. A bracket key with unescaped dots trips both
// the bracket rule and the field-chain rule, and reporting both reads as two
// separate problems with the expression.
const oneMistake = analyzed(
  "a bracket key with unescaped dots",
  doc("{.items[0].metadata.labels['app.kubernetes.io/name']}"),
);
check(
  "dedupe  the bracket rule suppresses the field-chain rule for the same key",
  !!oneMistake &&
    oneMistake.findings.filter((f) =>
      ["JSONPATH_BRACKET_UNESCAPED_DOT", "JSONPATH_UNESCAPED_DOT"].includes(f.id),
    ).length === 1,
  `findings were: ${oneMistake?.findings.map((f) => f.id).join(", ")}`,
);

const oneOperator = analyzed(
  "a single = in a filter",
  doc('{.items[?(@.status.phase="Running")].metadata.name}'),
);
check(
  "dedupe  the operator rule suppresses the generic evaluation-error rule",
  !!oneOperator &&
    !oneOperator.findings.some((f) => f.id === "JSONPATH_EVALUATION_ERROR"),
  `findings were: ${oneOperator?.findings.map((f) => f.id).join(", ")}`,
);
check(
  "dedupe  an error with no specific rule still reports the generic one",
  (() => {
    const r = analyzeJsonPath(doc("{.items[9].metadata.name}"));
    return r.findings.some((f) => f.id === "JSONPATH_EVALUATION_ERROR");
  })(),
  "the out-of-bounds error lost its finding",
);

// A separator is not a match. A three-row range emits three names and three
// newlines, and calling that six results would misreport the answer as well as
// firing the space-separation rule on output that has no space in it.
const ranged = analyzed(
  "a range reports its rows, not its separators",
  doc(String.raw`{range .items[*]}{.metadata.name}{"\n"}{end}`),
);
if (ranged) {
  check(
    "count   the three separators are not counted as matches",
    /^3 values matched, plus 3 literal separators/.test(ranged.verdict.detail),
    `detail was: ${ranged.verdict.detail}`,
  );
  const shape = ranged.findings.find((f) => f.id === "JSONPATH_OUTPUT_NOT_JSON");
  check(
    "count   one value per group is not reported as space separated",
    !!shape && shape.severity === "info",
    `severity was ${shape?.severity ?? "(no finding)"}`,
  );
}

const crowded = analyzed(
  "a wildcard crowds one group",
  doc("{.items[*].metadata.name}"),
);
if (crowded) {
  const shape = crowded.findings.find((f) => f.id === "JSONPATH_OUTPUT_NOT_JSON");
  check(
    "count   three values in one group is reported as space separated",
    !!shape && shape.severity === "medium" && /^3 values come out of one/.test(shape.title),
    `finding was ${shape?.severity ?? "(none)"} ${shape?.title ?? ""}`,
  );
}

// A range whose body matches nothing still prints its separators, so the
// verdict has to say that rather than claiming the output is empty.
const separatorsOnly = analyzed(
  "a range whose body matches nothing",
  doc(String.raw`{range .items[*]}{.metadata.namez}{"\n"}{end}`),
);
check(
  "count   separators printed with no values is reported as such",
  !!separatorsOnly &&
    !separatorsOnly.verdict.ok &&
    separatorsOnly.formatted === "\n\n\n" &&
    /only the separators/.test(separatorsOnly.verdict.title),
  `verdict was ${separatorsOnly?.verdict.title}, formatted ${show(separatorsOnly?.formatted ?? "")}`,
);

// goFormat is the printer, and its map ordering is fmt's, not the object's.
check(
  "print   map keys are sorted the way fmt sorts them",
  goFormat({ tier: "web", app: "api" }) === "map[app:api tier:web]",
  goFormat({ tier: "web", app: "api" }),
);
check(
  "print   a list prints as space-separated items in brackets",
  goFormat([1, "two", true, null]) === "[1 two true <nil>]",
  goFormat([1, "two", true, null]),
);
check(
  "print   a whole number has no exponent and no decimal point",
  goFormat(1000000) === "1000000" && goFormat(3) === "3",
  `${goFormat(1000000)} / ${goFormat(3)}`,
);
check(
  "print   a fraction below 1e-4 uses Go's exponent form",
  goFormat(0.000001) === "1e-06",
  goFormat(0.000001),
);

// --- result -----------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} jsonpath checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
