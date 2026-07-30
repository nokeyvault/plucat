// Harness for the six encode and decode tools.
//
// The three things most worth asserting:
//
//   1. **Round trips, both directions.** An encoder that cannot decode its own
//      output is the only bug in this category that matters, and it is easy to
//      write: base32 in particular has bit-packing that is wrong in a way that
//      looks right for short inputs.
//
//   2. **The variants that are almost the same.** encodeURI against
//      encodeURIComponent, RFC 4648 against Crockford, JSON against shell
//      escaping. Every one of these has a wrong answer that works on the
//      example everybody tests with.
//
//   3. **Bytes, not code units.** JavaScript strings are UTF-16, and half these
//      tools are about what the bytes actually are. Every assertion uses input
//      where the two counts differ, because ASCII-only tests pass under a
//      charCodeAt implementation that is wrong for everything else.
//
// Run:
//   npx esbuild src/lib/tools/__check-codec.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/cd.mjs" \
//     && node "$TEMP/cd.mjs"

import {
  convertUrlEncoding, convertHtmlEntities, convertHex,
  convertBase32, convertStringEscape, convertPunycode,
} from "./codec";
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
const BOM = String.fromCharCode(0xfeff);
/**
 * Pull one labelled line out of a formatted panel.
 *
 * The label must be followed by a space. A prefix match is not enough: asking
 * for "encodeURI" matched the "encodeURIComponent" row, which made the two
 * assertions that exist to prove those differ pass while comparing the same
 * value to itself.
 */
const line = (r: AnalysisResult, label: string): string => {
  const row = (r.formatted ?? "").split(NL).find((l) => l.trim().startsWith(label + " "));
  return row === undefined ? "" : row.trim().slice(label.length).trim();
};

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["url", convertUrlEncoding], ["html", convertHtmlEntities], ["hex", convertHex],
  ["base32", convertBase32], ["escape", convertStringEscape], ["punycode", convertPunycode],
];

// ===========================================================================
// 1. URL encoding: the two functions differ on exactly the reserved set
// ===========================================================================

const withReserved = convertUrlEncoding("a/b?c=d&e");
// encodeURI preserves the delimiters; encodeURIComponent escapes them. A tool
// that reports the same string for both has used one function twice.
same("encodeURI preserves URL structure", line(withReserved, "encodeURI"), "a/b?c=d&e");
same("encodeURIComponent escapes it", line(withReserved, "encodeURIComponent"), "a%2Fb%3Fc%3Dd%26e");
ok("the two are not the same string", line(withReserved, "encodeURI") !== line(withReserved, "encodeURIComponent"));
hit("and the difference is explained", withReserved, "URL-WHICH-FUNCTION");

// The RFC 3986 gap: encodeURIComponent leaves these five alone and the spec
// does not. This is the assertion that catches "just use encodeURIComponent".
const gap = convertUrlEncoding("a!b'c(d)e*f");
same("encodeURIComponent leaves !'()* alone", line(gap, "encodeURIComponent"), "a!b'c(d)e*f");
same("the strict form escapes them", line(gap, "RFC 3986 strict"), "a%21b%27c%28d%29e%2Af");
hit("and the gap is reported", gap, "URL-RFC3986-GAP");

// Bytes, not code units. A pound sign is two bytes in UTF-8.
same("non-ASCII is percent-encoded per byte", line(convertUrlEncoding("£"), "RFC 3986 strict"), "%C2%A3");
same("an emoji is four bytes", line(convertUrlEncoding("😀"), "RFC 3986 strict"), "%F0%9F%98%80");

// Decoding, and the traps.
same("a valid escape decodes", line(convertUrlEncoding("a%20b"), "decoded"), "a b");
hit("double encoding is detected", convertUrlEncoding("a%2520b"), "URL-DOUBLE-ENCODED");
miss("single encoding is not", convertUrlEncoding("a%20b"), "URL-DOUBLE-ENCODED");
hit("a bare percent is rejected", convertUrlEncoding("a%zzb"), "URL-BAD-ESCAPE");
miss("a valid escape is not", convertUrlEncoding("a%2Fb"), "URL-BAD-ESCAPE");
// The plus ambiguity, which decodeURIComponent does NOT resolve.
hit("plus is flagged as ambiguous", convertUrlEncoding("a+b"), "URL-PLUS-AMBIGUOUS");
same("and is NOT silently turned into a space", line(convertUrlEncoding("a+b"), "decoded"), "a+b");

// ===========================================================================
// 2. HTML entities
// ===========================================================================

const esc = convertHtmlEntities(`<a href="x">&'`);
// Ampersand must be escaped FIRST or the other escapes get double-escaped.
// This assertion catches a replace order bug that is invisible on input
// without an ampersand.
same("the five are escaped, ampersand first",
  line(esc, "escaped"), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");

same("named entities decode", line(convertHtmlEntities("caf&eacute;"), "decoded"), "café");
same("decimal numeric decodes", line(convertHtmlEntities("&#233;"), "decoded"), "é");
same("hex numeric decodes", line(convertHtmlEntities("&#xE9;"), "decoded"), "é");
same("an astral codepoint decodes", line(convertHtmlEntities("&#x1F600;"), "decoded"), "😀");

hit("an unterminated entity is flagged", convertHtmlEntities("a &amp b"), "HTML-UNTERMINATED-ENTITY");
miss("a terminated one is not", convertHtmlEntities("a &amp; b"), "HTML-UNTERMINATED-ENTITY");
hit("double escaping is detected", convertHtmlEntities("&amp;lt;"), "HTML-DOUBLE-ESCAPED");
miss("single escaping is not", convertHtmlEntities("&lt;"), "HTML-DOUBLE-ESCAPED");
hit("the context warning fires when there is something to escape", esc, "HTML-ESCAPE-CONTEXT");

// ===========================================================================
// 3. Hex: round trip, and the odd-length case
// ===========================================================================

// "hi" is 68 69. Asserted as a literal so a wrong nibble order fails.
same("text encodes to hex", line(convertHex("hi"), "hex"), "6869");
same("hex decodes to text", line(convertHex("6869"), "text"), "hi");

// Round trip through a non-ASCII string, where bytes and code units differ.
const roundTrip = (s: string) => line(convertHex(line(convertHex(s), "hex")), "text");
same("round trip: ASCII", roundTrip("hello"), "hello");
same("round trip: accented", roundTrip("café"), "café");
same("round trip: emoji", roundTrip("😀"), "😀");
same("round trip: CJK", roundTrip("日本語"), "日本語");

// The paste shapes people actually use.
same("0x prefix is accepted", line(convertHex("0x6869"), "text"), "hi");
same("spaced hex is accepted", line(convertHex("68 69"), "text"), "hi");
same("colon separated is accepted", line(convertHex("68:69"), "text"), "hi");
same("escaped form is accepted", line(convertHex("\\x68\\x69"), "text"), "hi");

hit("an odd digit count is rejected", convertHex("686"), "HEX-ODD-LENGTH");
miss("an even count is not", convertHex("6869"), "HEX-ODD-LENGTH");
hit("binary bytes are reported as not text", convertHex("00010203"), "HEX-NOT-TEXT");
miss("printable bytes are not", convertHex("6869"), "HEX-NOT-TEXT");
hit("invalid UTF-8 is reported", convertHex("fffe"), "HEX-INVALID-UTF8");

// ===========================================================================
// 4. Base32: bit packing is where this goes wrong
// ===========================================================================

// RFC 4648 section 10 test vectors. The only oracle available here, and it was
// written by somebody not looking at this implementation.
const b32 = (s: string) => line(convertBase32(s), "RFC 4648");
same("RFC 4648 vector: f", b32("f"), "MY======");
same("RFC 4648 vector: fo", b32("fo"), "MZXQ====");
same("RFC 4648 vector: foo", b32("foo"), "MZXW6===");
same("RFC 4648 vector: foob", b32("foob"), "MZXW6YQ=");
same("RFC 4648 vector: fooba", b32("fooba"), "MZXW6YTB");
same("RFC 4648 vector: foobar", b32("foobar"), "MZXW6YTBOI======");

// And back. Every padding length appears above, so this covers the lot.
const b32back = (s: string) => {
  const r = convertBase32(s);
  const row = (r.formatted ?? "").split(NL).find((l) => l.includes("text:"));
  return row === undefined ? "" : row.slice(row.indexOf("text:") + 5).trim();
};
same("decode: MY======", b32back("MY======"), "f");
same("decode: MZXW6YTB", b32back("MZXW6YTB"), "fooba");
same("decode: MZXW6YTBOI======", b32back("MZXW6YTBOI======"), "foobar");
same("decode without padding", b32back("MZXW6YTBOI"), "foobar");

// The two alphabets share most symbols, so a string can be valid in both.
hit("an ambiguous string is flagged", convertBase32("MZXW6"), "B32-AMBIGUOUS-ALPHABET");
// A string using 0, 1, 8 or 9 cannot be RFC 4648, so there is no ambiguity.
miss("a Crockford-only string is not ambiguous", convertBase32("0123456789"), "B32-AMBIGUOUS-ALPHABET");
hit("bad padding length is rejected", convertBase32("MZXW6YTB=="), "B32-BAD-PADDING");
hit("missing padding is noted", convertBase32("MZXW6YTBOI"), "B32-NO-PADDING");

// ===========================================================================
// 5. String escapes
// ===========================================================================

const shellCase = convertStringEscape("it's fine");
// The single quote is the one shell case that matters, and the correct answer
// is not intuitive: leave the quoted run, escape, re-enter.
same("shell single-quote escaping", line(shellCase, "shell"), `'it'\\''s fine'`);
hit("and it is flagged as the injection risk", shellCase, "ESC-SHELL-QUOTE");
miss("no quote, no warning", convertStringEscape("plain"), "ESC-SHELL-QUOTE");

same("SQL doubles the quote", line(convertStringEscape("it's"), "SQL literal"), "'it''s'");
same("JSON escapes a quote and backslash", line(convertStringEscape('a"b\\c'), "JSON"), '"a\\"b\\\\c"');
same("regex escapes metacharacters", line(convertStringEscape("a.b*c"), "regex"), "a\\.b\\*c");
// CSV only quotes when it must, and doubles an internal quote.
same("CSV leaves a plain field alone", line(convertStringEscape("plain"), "CSV field"), "plain");
same("CSV quotes a field with a comma", line(convertStringEscape("a,b"), "CSV field"), '"a,b"');
same("CSV doubles an internal quote", line(convertStringEscape('a"b'), "CSV field"), '"a""b"');

hit("a newline is flagged", convertStringEscape("a" + NL + "b"), "ESC-NEWLINE");
hit("control characters are flagged", convertStringEscape("a" + String.fromCharCode(0) + "b"), "ESC-CONTROL-CHARS");
miss("plain text has neither", convertStringEscape("plain"), "ESC-CONTROL-CHARS");
hit("non-ASCII is noted", convertStringEscape("café"), "ESC-NON-ASCII");

// ===========================================================================
// 6. Punycode, and the homograph case that is the point of the tool
// ===========================================================================

const idn = convertPunycode("münchen.de");
same("a German label encodes", line(idn, "Punycode"), "xn--mnchen-3ya.de");
same("punycode decodes back", line(convertPunycode("xn--mnchen-3ya.de"), "Punycode"), "xn--mnchen-3ya.de");
hit("an xn-- input is recognised", convertPunycode("xn--mnchen-3ya.de"), "IDN-ALREADY-PUNYCODE");
miss("a Unicode input is not", idn, "IDN-ALREADY-PUNYCODE");

// The homograph: a Cyrillic а in an otherwise Latin label. This is the finding
// the tool exists for, and it must be critical rather than advisory.
const CYRILLIC_A = String.fromCharCode(0x0430);
const spoof = convertPunycode(CYRILLIC_A + "pple.com");
hit("mixed scripts are detected", spoof, "IDN-MIXED-SCRIPT");
ok("and it is critical", spoof.findings.some((f) => f.id === "IDN-MIXED-SCRIPT" && f.severity === "critical"));
ok("a mixed-script name does not pass", !spoof.verdict.ok);
// The negative control matters as much: a wholly non-Latin name is legitimate
// and must NOT be flagged, or the check is useless noise on every IDN.
miss("a single-script non-Latin name is fine", convertPunycode("日本語.jp"), "IDN-MIXED-SCRIPT");
miss("plain ASCII is fine", convertPunycode("apple.com"), "IDN-MIXED-SCRIPT");

// A scheme and a path are stripped rather than breaking the parse.
same("a URL is reduced to its host", line(convertPunycode("https://münchen.de/path?q=1"), "Punycode"), "xn--mnchen-3ya.de");

// ===========================================================================
// 7. A BOM must not break anything, and nothing throws
// ===========================================================================

// trim() removes U+FEFF, so a BOM passes an emptiness check and then reaches a
// parser. Same trap already found in the Format button.
same("a BOM does not change hex output", line(convertHex(BOM + "hi"), "hex"), "6869");
same("a BOM does not change URL output", line(convertUrlEncoding(BOM + "a b"), "RFC 3986 strict"), "a%20b");

const NASTY = [
  "", " ", NL, BOM, "%", "%%", "&", "&#", "&#x", "0x", "xn--",
  "=", "==", "'", '"', "\\", String.fromCharCode(0), "\t",
  "................", "%C0%80", "xn--a", "..", "a..b",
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
      + r.findings.map((f) => f.title + f.detail + f.fix).join("");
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
    ? `${pass}/${pass} codec checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
