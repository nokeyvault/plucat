// Harness for the Format button's text handling.
//
// It exists because of a shipped bug that no other check here could have
// caught. The first version guarded on `source.trim()` and then parsed the
// UNTRIMMED `source`. `trim` removes U+FEFF, so a file with a byte order mark
// passed the empty check and then failed the parse, and the button reported
// "not valid" on JSON that was correct. On Windows that arrives by a very
// ordinary route: an editor saving as "UTF-8 with BOM", or a dropped file.
//
// The three things asserted:
//
//   1. **A BOM does not make correct input invalid**, in either language, and
//      is not carried through into the formatted output.
//   2. **Genuinely broken input is still rejected**, and the input is NOT
//      rewritten, because a formatter that silently repairs a document
//      destroys the position the validator is about to report.
//   3. **A multi-document YAML file survives the round trip**, separators and
//      all, because that is the normal shape of a Kubernetes manifest.
//
// Run:
//   npx esbuild src/lib/tools/__check-text-format.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/tf.mjs" \
//     && node "$TEMP/tf.mjs"

import { stripBom, formatJson, formatYaml } from "./text-format";
import { loadAll, dump } from "js-yaml";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };

const BOM = String.fromCharCode(0xfeff);
const NL = String.fromCharCode(10);

// --- 1. the BOM, which is the bug this file exists for ----------------------

const compact = '{"type":"object","properties":{"path":{"type":"string"}}}';

const plain = formatJson(compact);
ok("plain JSON formats", plain.ok);
ok("plain JSON is indented", (plain.text ?? "").includes(`${NL}  "type"`));

const withBom = formatJson(BOM + compact);
ok("a BOM does NOT make correct JSON invalid", withBom.ok);
same("a BOM produces the same output as without one", withBom.text, plain.text);
ok("no BOM survives into the output", !(withBom.text ?? "").includes(BOM));

// The guard that made the bug invisible: trim() removes U+FEFF, so the empty
// check passed on input the parser then choked on. Asserted directly so nobody
// re-introduces the mismatch by "simplifying" the guard.
ok("trim() really does strip a BOM, which is why the bug hid", (BOM + "  ").trim() === "");
same("stripBom removes exactly one leading BOM", stripBom(BOM + "x"), "x");
same("stripBom leaves a BOM that is not leading", stripBom("x" + BOM), "x" + BOM);
same("stripBom leaves clean text alone", stripBom("x"), "x");

// Other shapes that are valid JSON and could plausibly be mishandled.
ok("leading newlines are fine", formatJson(NL + NL + compact).ok);
ok("trailing whitespace is fine", formatJson(compact + NL + "   ").ok);
ok("CRLF line endings are fine", formatJson(compact.split(NL).join("\r" + NL)).ok);
ok("a top-level array is fine", formatJson("[1,2,3]").ok);

// --- 2. broken input is still broken, and is not rewritten ------------------

const trailingComma = formatJson('{"a":1,}');
ok("a trailing comma is rejected", !trailingComma.ok);
ok("the rejection names a line", /line \d+/.test(trailingComma.reason ?? ""));
ok("no text is returned for broken input", trailingComma.text === undefined);

ok("single quotes are rejected", !formatJson("{'a':1}").ok);
ok("a bare word is rejected", !formatJson("hello").ok);
ok("empty input is rejected", !formatJson("").ok);
ok("whitespace-only input is rejected", !formatJson("   " + NL).ok);
ok("a lone BOM counts as empty", !formatJson(BOM).ok);

// The line number must point at the real line, not at a character offset.
const multiline = ['{', '  "a": 1,', '  "b": 2,', '}'].join(NL);
const broken = formatJson(multiline);
ok("a trailing comma on line 3 is rejected", !broken.ok);
ok("and the reported line is 4, where the parser stops", /line 4/.test(broken.reason ?? ""));

// --- 3. YAML, including the multi-document case -----------------------------

const yamlDoc = ["apiVersion: v1", "kind: Service", "metadata:", "  name: api"].join(NL);

const y = formatYaml(yamlDoc, loadAll, dump);
ok("plain YAML formats", y.ok);
ok("the content survives", (y.text ?? "").includes("kind: Service"));

const yBom = formatYaml(BOM + yamlDoc, loadAll, dump);
ok("a BOM does NOT make correct YAML invalid", yBom.ok);
same("a BOM produces the same YAML output", yBom.text, y.text);

// A Kubernetes manifest is routinely several documents in one file. Losing the
// separator would silently merge them into one object.
const multi = [yamlDoc, "---", "apiVersion: v1", "kind: ConfigMap", "metadata:", "  name: cfg"].join(NL);
const yMulti = formatYaml(multi, loadAll, dump);
ok("a multi-document file formats", yMulti.ok);
ok("both documents survive", (yMulti.text ?? "").includes("Service") && (yMulti.text ?? "").includes("ConfigMap"));
ok("the separator survives", (yMulti.text ?? "").includes("---"));
same("two documents in, two documents out",
  (yMulti.text ?? "").split("---").length, 2);

ok("broken YAML is rejected", !formatYaml("a:" + NL + "  - b" + NL + " c: d", loadAll, dump).ok);
ok("no text is returned for broken YAML", formatYaml("\t- a", loadAll, dump).text === undefined);
ok("empty YAML is rejected", !formatYaml("   ", loadAll, dump).ok);

// A file of only comments parses to [null], and dumping that would replace the
// comments with the literal text `null`. Formatting must never lose content,
// so this is refused rather than "successfully" emptied.
const commentsOnly = formatYaml("# just a note" + NL + "# and another", loadAll, dump);
ok("a comment-only file is NOT silently emptied", !commentsOnly.ok);
ok("and no text is returned for it", commentsOnly.text === undefined);
ok("a bare document separator is refused too", !formatYaml("---", loadAll, dump).ok);
// The negative control: real content alongside comments still formats, and the
// content survives. Only the comments are lost, which is inherent to a parse
// and reserialise and is why the all-null case has to be refused outright.
const withComment = formatYaml("# a note" + NL + "kind: Service", loadAll, dump);
ok("content alongside comments still formats", withComment.ok);
ok("and the content survives", (withComment.text ?? "").includes("kind: Service"));

// --- 4. nothing throws ------------------------------------------------------

const NASTY = ["", " ", NL, BOM, "{", "}", "[", "null", "0", "\t\t", "%%%", '"', "---", "a: [", BOM + BOM];
let threw = 0;
for (const input of NASTY) {
  try { formatJson(input); } catch (e) { failures.push(`formatJson threw on ${JSON.stringify(input)}: ${String(e)}`); threw++; }
  try { formatYaml(input, loadAll, dump); } catch (e) { failures.push(`formatYaml threw on ${JSON.stringify(input)}: ${String(e)}`); threw++; }
}
same("nothing throws on hostile input", threw, 0);

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} text format checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
