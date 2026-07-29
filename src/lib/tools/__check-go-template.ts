// Harness for the Go template subset.
//
// ## Why this one matters most of the five
//
// A template engine's failure mode is not throwing: it is rendering something
// plausible and wrong. Every other tool on this site either produces a verdict
// or fails visibly, and this one produces YAML that looks like YAML. So the
// assertions here are weighted towards the cases where a wrong answer looks
// right:
//
//   1. **Go's truthiness**, which is not JavaScript's. An empty map and an
//      empty slice are FALSE in Go and truthy in JavaScript, and a chart
//      guarding `{{ if .Values.resources }}` depends on the Go rule. Getting
//      this wrong renders a block that should have been skipped, which is valid
//      YAML describing the wrong object.
//   2. **`indent` against `nindent`**, one newline apart, and the cause of
//      almost every chart that renders and produces invalid YAML.
//   3. **Pipeline argument order**, where the carried value becomes the LAST
//      argument: `.x | default "y"` is `default "y" .x`. Reversing it makes
//      `default` return the wrong side of the pair.
//   4. **Unimplemented constructs are REPORTED**, never silently skipped. This
//      is the load-bearing promise of the whole module and it has its own
//      section.
//   5. `range` over a map is ordered, because Go orders map keys and a template
//      that renders in a different order every time produces a spurious diff.
//
// Run:
//   npx esbuild src/lib/tools/__check-go-template.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/gotpl.mjs" \
//     && node "$TEMP/gotpl.mjs"

import {
  SPRIG,
  UNIMPLEMENTABLE,
  isTruthy,
  renderTemplate,
  unsupportedFindings,
  type TemplateValue,
} from "./go-template";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

/** Render, and fail loudly if the template errored when it should not have. */
const render = (template: string, values: TemplateValue = {}): string => {
  const result = renderTemplate({ template, values });
  if (result.error) return `ERROR: ${result.error.message}`;
  return result.output;
};

const unsupportedOf = (template: string, values: TemplateValue = {}): string[] =>
  renderTemplate({ template, values }).unsupported.map((u) => u.what);

// ---------------------------------------------------------------------------
// 1. Go's truthiness, which is not JavaScript's
// ---------------------------------------------------------------------------

const IF = "{{ if .Values.x }}YES{{ else }}NO{{ end }}";

same("an empty MAP is false in Go", render(IF, { x: {} }), "NO");
same("an empty LIST is false in Go", render(IF, { x: [] }), "NO");
same("an empty string is false", render(IF, { x: "" }), "NO");
same("zero is false", render(IF, { x: 0 }), "NO");
same("false is false", render(IF, { x: false }), "NO");
same("null is false", render(IF, { x: null }), "NO");
same("an absent key is false", render(IF, {}), "NO");

same("a non-empty map is true", render(IF, { x: { a: 1 } }), "YES");
same("a non-empty list is true", render(IF, { x: [1] }), "YES");
same("a non-empty string is true", render(IF, { x: "a" }), "YES");
same("a non-zero number is true", render(IF, { x: 1 }), "YES");
same("true is true", render(IF, { x: true }), "YES");
// The one JavaScript gets right by accident and is worth pinning anyway.
same("a whitespace string is true, because it has length", render(IF, { x: " " }), "YES");

// The direct check, because the rule above is what every guard in every chart
// rests on and a mutation to it would change many assertions at once.
check("isTruthy agrees on the empty collections", !isTruthy({}) && !isTruthy([]));
check("and on the non-empty ones", isTruthy({ a: 1 }) && isTruthy([0]));

// ---------------------------------------------------------------------------
// 2. indent against nindent
// ---------------------------------------------------------------------------

same("indent does NOT add a leading newline", SPRIG.indent!([2, "a\nb"]), "  a\n  b");
same("nindent DOES add one", SPRIG.nindent!([2, "a\nb"]), "\n  a\n  b");
same("indent on a single line", SPRIG.indent!([4, "x"]), "    x");
same("nindent on a single line", SPRIG.nindent!([4, "x"]), "\n    x");

{
  // The real shape: a block scalar whose body comes from toYaml. Getting the
  // wrong one here is the commonest chart bug there is.
  const template = "data:\n  config: |\n    {{- toYaml .Values.c | nindent 4 }}";
  const output = render(template, { c: { a: 1, b: "two" } });
  check("toYaml piped through nindent indents every line", output.includes("\n    a: 1"), JSON.stringify(output));
  check("and does not leave the first line unindented", !/\|\n\s*a: 1/.test(output.replace(/\n {4}a/, "\nXa")), JSON.stringify(output));
}

// ---------------------------------------------------------------------------
// 3. Pipeline argument order
// ---------------------------------------------------------------------------

// The carried value becomes the LAST argument, so `default` reads correctly.
same("a pipeline puts the carried value last", render('{{ .Values.missing | default "fallback" }}', {}), "fallback");
same("and keeps a present value", render('{{ .Values.x | default "fallback" }}', { x: "real" }), "real");
same("default respects Go truthiness, so an empty map falls back", render('{{ .Values.x | default "fallback" }}', { x: {} }), "fallback");
same("a two-stage pipeline chains left to right", render('{{ .Values.x | default "a" | upper }}', {}), "A");
same("quote wraps in double quotes", render("{{ .Values.x | quote }}", { x: "v" }), '"v"');
same("trunc with a negative count takes from the END", SPRIG.trunc!([-3, "abcdef"]), "def");
same("and a positive count from the start", SPRIG.trunc!([3, "abcdef"]), "abc");

{
  // The 63-character name helper every chart has.
  const template = '{{ .Values.name | trunc 63 | trimSuffix "-" }}';
  same("the name helper trims a trailing hyphen", render(template, { name: "a".repeat(62) + "-" }), "a".repeat(62));
}

// ---------------------------------------------------------------------------
// 4. Unimplemented constructs are REPORTED, never silently skipped
// ---------------------------------------------------------------------------
//
// This is the load-bearing promise of the module. An engine that quietly drops
// a construct produces output that looks complete and is wrong, which is the
// worst outcome available here.

{
  const reported = unsupportedOf('{{ lookup "v1" "Pod" "" "" }}');
  check("lookup is reported", reported.includes("lookup"), reported.join(","));
  check("and it is classed as unimplementable rather than merely missing", UNIMPLEMENTABLE.lookup !== undefined);
}
{
  const reported = unsupportedOf('{{ tpl .Values.s . }}', { s: "x" });
  check("tpl is reported", reported.includes("tpl"), reported.join(","));
}
{
  const reported = unsupportedOf("{{ notAFunction .Values.x }}", { x: 1 });
  check("an unknown function is reported by name", reported.includes("notAFunction"), reported.join(","));
}
{
  const reported = unsupportedOf('{{ include "missing" . }}');
  check("an include with no matching define is reported", reported.some((r) => r.includes("missing")), reported.join(","));
}
{
  // A template using only implemented features must report NOTHING, or the
  // rule above is noise rather than signal.
  const clean = unsupportedOf(
    '{{ .Values.a | default "x" | quote }}{{ if .Values.b }}{{ range .Values.c }}{{ . }}{{ end }}{{ end }}',
    { a: "v", b: true, c: [1, 2] },
  );
  same("a fully implemented template reports nothing", clean.length, 0);
}
{
  // Every reported item must become a finding, or the page never shows it.
  const result = renderTemplate({ template: '{{ lookup "v1" "Pod" "" "" }}{{ mystery 1 }}', values: {} });
  const findings = unsupportedFindings(result);
  same("every unsupported construct becomes a finding", findings.length, result.unsupported.length);
  check("with a line number", findings.every((f) => typeof f.line === "number"));
  check("and lookup is rated higher than an unknown function", findings.find((f) => f.title.includes("lookup"))!.severity === "high");
}

// ---------------------------------------------------------------------------
// 5. range, with, and the control structures
// ---------------------------------------------------------------------------

same("range over a list", render("{{ range .Values.l }}[{{ . }}]{{ end }}", { l: ["a", "b"] }), "[a][b]");
same("range over an empty list renders nothing", render("{{ range .Values.l }}x{{ end }}", { l: [] }), "");
same("range else fires on an empty list", render("{{ range .Values.l }}x{{ else }}EMPTY{{ end }}", { l: [] }), "EMPTY");
same(
  "range over a map is ordered by key, so the output is stable",
  render("{{ range $k, $v := .Values.m }}{{$k}}={{$v}};{{ end }}", { m: { c: 3, a: 1, b: 2 } }),
  "a=1;b=2;c=3;",
);
same("range with one variable binds the VALUE", render("{{ range $v := .Values.l }}{{$v}}{{ end }}", { l: ["x"] }), "x");
same("with rebinds dot", render("{{ with .Values.o }}{{ .x }}{{ end }}", { o: { x: "deep" } }), "deep");
same("with skips on an empty value", render("{{ with .Values.o }}X{{ end }}", { o: {} }), "");
same("with else fires when skipped", render("{{ with .Values.o }}X{{ else }}NONE{{ end }}", { o: {} }), "NONE");
same("else if picks the second arm", render("{{ if .Values.a }}A{{ else if .Values.b }}B{{ else }}C{{ end }}", { b: true }), "B");
same("else if falls through to else", render("{{ if .Values.a }}A{{ else if .Values.b }}B{{ else }}C{{ end }}", {}), "C");
same("nested blocks", render("{{ if .Values.a }}{{ range .Values.l }}{{ . }}{{ end }}{{ end }}", { a: true, l: [1, 2] }), "12");

// ---------------------------------------------------------------------------
// 6. Whitespace trimming, which charts depend on constantly
// ---------------------------------------------------------------------------

same("{{- eats preceding whitespace", render("a\n{{- if true }}\nb\n{{- end }}\nc"), "a\nb\nc");
same("-}} eats following whitespace", render("a{{ if true -}}\n  b{{ end }}"), "ab");
same("no trim marker leaves the whitespace", render("a\n{{ if true }}\nb\n{{ end }}\nc"), "a\n\nb\n\nc");

// ---------------------------------------------------------------------------
// 7. define, include and the two-pass registration
// ---------------------------------------------------------------------------

same(
  "include resolves a define written ABOVE it",
  render('{{- define "n" -}}NAME{{- end -}}{{ include "n" . }}'),
  "NAME",
);
same(
  "and one written BELOW it, because defines are registered in a first pass",
  render('{{ include "n" . }}{{- define "n" -}}NAME{{- end -}}'),
  "NAME",
);
same(
  "include passes its second argument as dot",
  render('{{- define "n" -}}{{ .x }}{{- end -}}{{ include "n" .Values.o }}', { o: { x: "ctx" } }),
  "ctx",
);

// ---------------------------------------------------------------------------
// 8. Comparison, logic and printf
// ---------------------------------------------------------------------------

same("eq", render('{{ if eq .Values.a "x" }}Y{{ end }}', { a: "x" }), "Y");

// `eq` compares by STRING value rather than by identity, deliberately.
//
// Go's own `eq` requires comparable types and errors on a mismatch. This engine
// is lenient instead, because YAML makes `port: 8080` and `port: "8080"` easy to
// confuse and a chart preview that errors on the difference is less useful than
// one that treats them as equal. That is a divergence from Go and it is a
// choice, so it is asserted rather than left to be discovered.
//
// A mutation switching to identity comparison survived until this was added:
// every earlier case compared two strings, where the two agree.
same("eq treats a number and its string form as equal", render('{{ if eq .Values.n "8080" }}Y{{ end }}', { n: 8080 }), "Y");
same("and the other way round", render("{{ if eq .Values.s 8080 }}Y{{ end }}", { s: "8080" }), "Y");
same("while genuinely different values are not equal", render('{{ if eq .Values.n "80" }}Y{{ else }}N{{ end }}', { n: 8080 }), "N");
same("ne", render('{{ if ne .Values.a "x" }}Y{{ end }}', { a: "z" }), "Y");
same("gt on numbers", render("{{ if gt .Values.a 3 }}Y{{ end }}", { a: 5 }), "Y");
same("le on numbers", render("{{ if le .Values.a 3 }}Y{{ end }}", { a: 3 }), "Y");
same("not", render("{{ if not .Values.a }}Y{{ end }}", { a: false }), "Y");
same("and, both true", render("{{ if and .Values.a .Values.b }}Y{{ end }}", { a: true, b: true }), "Y");
same("and, one false", render("{{ if and .Values.a .Values.b }}Y{{ end }}", { a: true, b: false }), "");
same("or", render("{{ if or .Values.a .Values.b }}Y{{ end }}", { a: false, b: true }), "Y");
same("printf %s and %d", render('{{ printf "%s-%d" .Values.a 3 }}', { a: "n" }), "n-3");
same("printf %q quotes", render('{{ printf "%q" .Values.a }}', { a: "n" }), '"n"');

// ---------------------------------------------------------------------------
// 9. required, which throws by design
// ---------------------------------------------------------------------------

{
  const result = renderTemplate({ template: '{{ required "need a value" .Values.missing }}', values: {} });
  check("required fails the render", result.error !== undefined);
  same("with the chart author's own message", result.error?.message, "need a value");
  check("and a real line number rather than zero", (result.error?.line ?? 0) >= 1, String(result.error?.line));
}
{
  const result = renderTemplate({ template: '{{ required "need it" .Values.present }}', values: { present: "v" } });
  check("required passes a present value through", result.error === undefined && result.output === "v", result.output);
}

// ---------------------------------------------------------------------------
// 10. Hostile input: nothing throws out of renderTemplate
// ---------------------------------------------------------------------------

const HOSTILE = [
  "", "{{", "}}", "{{ }}", "{{ . }}", "{{ if }}", "{{ end }}", "{{ else }}",
  "{{ if .Values.a }}", "{{ range }}{{ end }}", "{{ define }}{{ end }}",
  "{{ .Values", "{{ .Values.a.b.c.d.e }}", '{{ "unterminated }}',
  "{{ if .Values.a }}{{ if .Values.b }}{{ end }}",
  "{{ range .Values.l }}{{ range .Values.l }}{{ . }}{{ end }}{{ end }}",
  "{{/* a comment */}}",
  "{{ toYaml .Values }}",
  "{{ .Values | toJson | b64enc | b64dec }}",
  "{{ template \"nope\" }}",
  "{{ " + "not ".repeat(200) + "true }}",
  "{{ if true }}".repeat(200) + "{{ end }}".repeat(200),
];

let survived = 0;
for (const template of HOSTILE) {
  try {
    const result = renderTemplate({ template, values: { a: 1, l: [1, 2] } });
    void result.output;
    survived += 1;
  } catch (error) {
    failures.push(`hostile template threw: ${JSON.stringify(template.slice(0, 40))}\n       ${String(error)}`);
  }
}
same("every hostile template returns rather than throwing", survived, HOSTILE.length);

// A template that cannot be parsed must report a POSITION, or the page has
// nothing to show the user.
{
  const result = renderTemplate({ template: "{{ if .Values.a }}no end", values: {} });
  check("an unclosed block reports an error", result.error !== undefined);
  check("with a line number", (result.error?.line ?? 0) >= 1);
  check("and names the construct", (result.error?.message ?? "").includes("if"), result.error?.message);
}

// Values that are not objects at all must not break the walk.
let oddValues = 0;
for (const values of [null, undefined, "string", 42, true, [], [1, 2]] as TemplateValue[]) {
  try {
    renderTemplate({ template: "{{ .Values.a.b }}{{ range .Values }}{{ . }}{{ end }}", values });
    oddValues += 1;
  } catch (error) {
    failures.push(`odd values threw: ${JSON.stringify(values)}\n       ${String(error)}`);
  }
}
same("every odd values tree renders without throwing", oddValues, 7);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} go template checks passed`
    : `${pass}/${pass + failures.length} go template checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
