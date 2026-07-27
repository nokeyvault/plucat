// Harness for the shared `.properties` parser.
//
// This is the foundation seven Kafka tools read their input through, so a bug
// here is a wrong answer on every one of them at once. The cases below are the
// ones a `split("=")` implementation gets wrong, which is the whole reason the
// parser exists.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-properties.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kprops.mjs" && node "$TEMP/kprops.mjs"

import {
  parseProperties,
  valueOf,
  numberOf,
  intOf,
  booleanOf,
  formatProperties,
} from "./kafka-properties";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(`${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};

const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

// --- the separators Java accepts ---------------------------------------------

const seps = parseProperties(`a=1\nb:2\nc 3\nd  =  4\ne\t5`);
eq("`=` separates", valueOf(seps, "a"), "1");
eq("`:` separates", valueOf(seps, "b"), "2");
eq("bare whitespace separates", valueOf(seps, "c"), "3");
eq("whitespace around `=` is dropped", valueOf(seps, "d"), "4");
eq("a tab separates", valueOf(seps, "e"), "5");

// --- the multi-line JAAS case, which is the reason this file exists ----------
//
// One logical property, value contains `=` twice, continuation joined, leading
// whitespace on the continuation stripped.

const jaas = parseProperties(
  `sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required \\\n  username="alice" \\\n  password="s3cret";`,
);
eq(
  "a continued JAAS value is one property, credentials intact",
  valueOf(jaas, "sasl.jaas.config"),
  'org.apache.kafka.common.security.plain.PlainLoginModule required username="alice" password="s3cret";',
);
eq("the continued entry reports the line it started on", jaas.entries[0]?.line, 1);
eq("and it is a single entry, not three", jaas.entries.length, 1);

// An EVEN number of trailing backslashes is a literal backslash, not a
// continuation. Getting this wrong merges two unrelated properties.
const evenSlash = parseProperties(`a=C:\\\\\nb=2`);
eq("an even backslash run does not continue the line", evenSlash.entries.length, 2);
eq("and the value keeps one literal backslash", valueOf(evenSlash, "a"), "C:\\");
eq("so the next property is still its own", valueOf(evenSlash, "b"), "2");

// --- comments ----------------------------------------------------------------

const comments = parseProperties(`# a comment\n! also a comment\n  # indented comment\nacks=all\nkey=a#b`);
eq("only one property survives the comments", comments.entries.length, 2);
eq("a `#` inside a value is data, not a comment", valueOf(comments, "key"), "a#b");
eq("comment and blank lines are recorded", comments.commentLines, [1, 2, 3]);

// --- escapes -----------------------------------------------------------------

const escapes = parseProperties(
  `tab=a\\tb\nnl=a\\nb\nuni=caf\\u00e9\nliteral=a\\qb\nkey\\=with\\=equals=v\nbad=a\\uZZZZ`,
);
eq("\\t resolves", valueOf(escapes, "tab"), "a\tb");
eq("\\n resolves", valueOf(escapes, "nl"), "a\nb");
eq("\\uXXXX resolves", valueOf(escapes, "uni"), "café");
eq("an unknown escape drops the backslash", valueOf(escapes, "literal"), "aqb");
eq("an escaped `=` stays inside the key", valueOf(escapes, "key=with=equals"), "v");
eq("a malformed \\u does not throw and is not lost", valueOf(escapes, "bad"), "auZZZZ");

// --- whitespace, and the stray-space bug ------------------------------------
//
// Java keeps trailing whitespace on a value. This is a real cause of a
// bootstrap server that will not resolve, so the parser must not tidy it away:
// the linter's job is to see it.

const trailing = parseProperties(`bootstrap.servers=broker:9092   `);
eq(
  "trailing whitespace on a value is preserved, not trimmed",
  valueOf(trailing, "bootstrap.servers"),
  "broker:9092   ",
);

// --- duplicates: last wins, and the loser is still visible -------------------

const dupes = parseProperties(`acks=1\nlinger.ms=5\nacks=all`);
eq("last value wins, as Properties.load does", valueOf(dupes, "acks"), "all");
eq("the duplicate key is reported", dupes.duplicates, ["acks"]);
eq("both occurrences are retained in file order", dupes.entries.length, 3);
eq(
  "the overridden entry is marked",
  dupes.entries.filter((e) => e.overridden).map((e) => e.line),
  [1],
);

// --- typed readers -----------------------------------------------------------

const typed = parseProperties(
  `n=42\nneg=-1\nfloat=1.5\nunit=10ms\nempty=\nt=true\nT=TRUE\nf=false\nyes=yes`,
);
eq("numberOf reads an integer", numberOf(typed, "n"), 42);
eq("numberOf reads a negative", numberOf(typed, "neg"), -1);
eq("numberOf reads a decimal", numberOf(typed, "float"), 1.5);
check("numberOf refuses `10ms`, which Kafka also refuses", numberOf(typed, "unit") === undefined);
check("numberOf on an empty value is undefined", numberOf(typed, "empty") === undefined);
check("numberOf on a missing key is undefined", numberOf(typed, "nope") === undefined);
eq("booleanOf reads true", booleanOf(typed, "t"), true);
eq("booleanOf is case-insensitive, as Java is", booleanOf(typed, "T"), true);
eq("booleanOf reads false", booleanOf(typed, "f"), false);
check(
  "booleanOf refuses `yes`, which Kafka's ConfigDef rejects outright",
  booleanOf(typed, "yes") === undefined,
);

// --- intOf, and the reason it is not numberOf --------------------------------
//
// `Number("3.0")` is 3, so `numberOf` reports a valid 3 for a value that
// `Integer.parseInt` refuses and the broker rejects. Every tool reading an int
// setting was otherwise going to re-derive this guard locally. The pair of
// assertions below is the whole point: the two functions must disagree on `3.0`.

const ints = parseProperties(
  `rf=3\nrfDecimal=3.0\nrfNeg=-1\nrfPlus=+2\nrfSpace= 4 \nrfUnit=3x\nrfEmpty=\nrfBig=2147483647`,
);
eq("intOf reads an integer", intOf(ints, "rf"), 3);
check("intOf refuses `3.0`, which Integer.parseInt also refuses", intOf(ints, "rfDecimal") === undefined);
eq("numberOf still accepts `3.0`, so the two genuinely differ", numberOf(ints, "rfDecimal"), 3);
eq("intOf reads a negative", intOf(ints, "rfNeg"), -1);
eq("intOf accepts a leading plus, as Java does", intOf(ints, "rfPlus"), 2);
eq("intOf tolerates surrounding whitespace", intOf(ints, "rfSpace"), 4);
check("intOf refuses a unit suffix", intOf(ints, "rfUnit") === undefined);
check("intOf on an empty value is undefined", intOf(ints, "rfEmpty") === undefined);
check("intOf on a missing key is undefined", intOf(ints, "nope") === undefined);
eq("intOf reads Integer.MAX_VALUE", intOf(ints, "rfBig"), 2147483647);

// --- the BOM, which silently costs you your first setting --------------------
//
// Java loads a .properties file as ISO-8859-1, so a UTF-8 BOM becomes characters
// glued to the front of the first key and `bootstrap.servers` on line 1 is not
// the setting the client reads. Nothing reports it. Stripped here so no tool
// reading this module loses its first line, and flagged so tools can say so.

const bom = parseProperties("﻿bootstrap.servers=broker:9092\nacks=all");
eq("a BOM does not corrupt the first key", valueOf(bom, "bootstrap.servers"), "broker:9092");
check("and the BOM is reported to the caller", bom.hadBom === true);
check(
  "the mangled key does not appear",
  valueOf(bom, "﻿bootstrap.servers") === undefined,
  [...bom.effective.keys()],
);
eq("a BOM does not shift the line numbers", bom.entries[0]?.line, 1);
check("a file with no BOM reports none", parseProperties("acks=all").hadBom === false);
eq("a BOM on its own parses to nothing", parseProperties("﻿").entries.length, 0);

// --- position, so a caret can point at the value -----------------------------

const positioned = parseProperties(`acks=all\n  linger.ms  =  5`);
eq("valueColumn points at the value on a simple line", positioned.entries[0]?.valueColumn, 6);
check(
  "valueColumn accounts for indentation and padding",
  positioned.entries[1]!.raw[positioned.entries[1]!.valueColumn - 1] === "5",
  { column: positioned.entries[1]?.valueColumn, raw: positioned.entries[1]?.raw },
);

// --- canonical output for diffing -------------------------------------------

eq(
  "formatProperties sorts and resolves to the effective config",
  formatProperties(parseProperties(`b=2\na=1\nb=3`)),
  "a=1\nb=3",
);

// --- hostile input: it must never throw --------------------------------------

const hostile = [
  "",
  "   ",
  "\n\n\n",
  "=novalue",
  "=",
  ":",
  "\\",
  "a=\\",
  "key",
  "key ",
  "\\u",
  "a=b\r\nc=d",
  "a=b\rc=d",
  "#",
  "!",
  "\t\t\t",
  "a".repeat(50000),
  "a=" + "b".repeat(50000),
  "\\\n\\\n\\\n",
  "\u0000=\u0000",
];
for (const [n, src] of hostile.entries()) {
  try {
    const r = parseProperties(src);
    check(
      `hostile ${n}: returns a result rather than throwing`,
      Array.isArray(r.entries) && r.effective instanceof Map,
    );
  } catch (err) {
    check(
      `hostile ${n}: returns a result rather than throwing`,
      false,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// A key with no value is a real property with an empty value in Java, not a
// skipped line. A linter that dropped it would miss `acks=` entirely, which is
// a broker-rejected config.
eq("a key with an empty value is kept", valueOf(parseProperties("acks="), "acks"), "");
eq("a bare key with no separator is kept", valueOf(parseProperties("acks"), "acks"), "");
// A line that is only a separator has no key, so there is nothing to record.
eq("a line with no key produces no entry", parseProperties("=orphan").entries.length, 0);

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka-properties checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
