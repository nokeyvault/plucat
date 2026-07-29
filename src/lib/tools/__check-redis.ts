// Harness for the Redis engine: slots, RESP, glob, units, URLs and stream IDs.
//
// What is asserted, in rough order of how bad the bug would be:
//
//   1. **The hash slot is exactly Redis's.** This routes commands. A wrong slot
//      sends a key to the wrong node, and the failure is a CROSSSLOT error or,
//      worse, a silent belief that two keys are co-located when they are not.
//      Verified three ways: the XMODEM check value, the pair the Redis cluster
//      spec publishes, and a differential sweep against `cluster-key-slot`.
//   2. **The hash tag rules, all three of them.** Empty braces are not a tag,
//      an unclosed brace is not a tag, and it is the FIRST brace of each kind.
//      `cluster-key-slot` gets the first of these wrong, which is documented in
//      the oracle script rather than papered over.
//   3. **RESP rejects what a real client rejects.** A bare LF, a truncated bulk
//      string, and a length prefix that disagrees with the data. A decoder that
//      accepts these is worse than none, because the whole point is diagnosing
//      a protocol error.
//   4. **Byte counts, not character counts.** A bulk string length counts bytes,
//      so any non-ASCII paste breaks a decoder that used `.length`.
//   5. **Glob matches Redis's stringmatchlen**, including the parts that differ
//      from shell glob: no `**`, no braces, unterminated `[` is not an error,
//      reversed ranges swap.
//   6. **The k-versus-kb rule**, which is the whole reason the memory page
//      exists and is the most common redis.conf mistake.
//
// Run:
//   npx esbuild src/lib/tools/__check-redis.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/rd.mjs" \
//     && node "$TEMP/rd.mjs"

import { crc16, hashSlot, hashTag, crossSlotCheck, evenSplitOwner } from "./redis-slot";
import { decodeResp, encodeCommand, splitCommand, normalizeEscapes } from "./resp";
import { redisGlob, explainPattern } from "./redis-glob";
import { parseMemory, parseTtl, parseDuration, humanizeMs, formatBytes } from "./redis-units";
import { parseRedisUrl, parseStreamId } from "./redis-connection";
import {
  analyzeHashSlot,
  analyzeHashTag,
  analyzeResp,
  analyzeResp3,
  analyzeCommandToResp,
  analyzeGlob,
  analyzeRedisUrl,
  analyzeMemoryUnit,
  analyzeTtl,
  analyzeStreamId,
} from "./redis-analyze";

const failures: string[] = [];
let pass = 0;

function same(label: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass += 1;
  else failures.push(`${label}\n       expected ${e}\n       got      ${a}`);
}
function ok(label: string, condition: boolean): void {
  if (condition) pass += 1;
  else failures.push(label);
}

const enc = new TextEncoder();

// Built, never typed. A raw control byte in a source file makes it binary to
// grep, which npm run check flags and which has bitten this repo repeatedly.
const SOH = String.fromCharCode(1);
const SEP = String.fromCharCode(1);

// --- 1. CRC16 and slots -----------------------------------------------------

same("XMODEM check value", crc16(enc.encode("123456789")), 0x31c3);
same("empty input", crc16(enc.encode("")), 0);

// The pair the Redis cluster specification publishes as co-located.
same(
  "{user1000}.following and .followers share a slot",
  hashSlot("{user1000}.following").slot,
  hashSlot("{user1000}.followers").slot,
);
// Known slots, cross-checked against cluster-key-slot in the oracle script.
same("foo", hashSlot("foo").slot, 12182);
same("bar", hashSlot("bar").slot, 5061);
same("empty key", hashSlot("").slot, 0);

// The three hash tag rules.
same("a tag is used", hashTag("{user}:x").hashed, "user");
same("empty braces are NOT a tag", hashTag("{}foo").hashed, "{}foo");
same("empty braces are not tagged", hashTag("{}foo").tagged, false);
same("unclosed brace is NOT a tag", hashTag("{foo").hashed, "{foo");
same("closing with no opening is not a tag", hashTag("foo}").hashed, "foo}");
same("first { and first following }", hashTag("{a}{b}").hashed, "a");
same("nested braces take the inner-first close", hashTag("{{a}}").hashed, "{a");
same("a tag may contain spaces", hashTag("{ }").hashed, " ");
// The case cluster-key-slot gets wrong: an empty tag followed by a later }.
same("{}x}y hashes the WHOLE key", hashTag("{}x}y").hashed, "{}x}y");
same("{}x}y is untagged", hashTag("{}x}y").tagged, false);

// Tag rules operate on bytes, so a multi-byte key must still work.
// A key is hashed as UTF-8 BYTES. Hashing UTF-16 code units instead gives a
// different slot, so this pins the real value rather than comparing a call to
// itself, which is what the first version of this line did and asserted nothing.
same("utf-8 key hashes its bytes, not its code units", hashSlot("café").slot, 5735);
same("a two-byte char alone", hashSlot("é").slot, 10180);
ok("utf-8 differs from its ascii prefix", hashSlot("café").slot !== hashSlot("caf").slot);
same("tag inside a utf-8 key", hashTag("naïve:{café}").hashed, "café");

// Co-location is a slot check.
same("tagged keys are one slot", crossSlotCheck(["{u}:a", "{u}:b", "{u}:c"]).ok, true);
same("untagged siblings are not", crossSlotCheck(["u:a", "u:b"]).ok, false);
same("single key is trivially ok", crossSlotCheck(["anything"]).ok, true);
same("no keys is ok", crossSlotCheck([]).ok, true);

same("even split owner, first slot", evenSplitOwner(0, 3), 0);
same("even split owner, last slot", evenSplitOwner(16383, 3), 2);
same("even split rejects zero nodes", evenSplitOwner(5, 0), null);

// Every slot must be in range, over a wide sweep.
let outOfRange = 0;
for (let i = 0; i < 5000; i += 1) {
  const s = hashSlot(`key:${i}:${"x".repeat(i % 30)}`).slot;
  if (s < 0 || s > 16383) outOfRange += 1;
}
same("every slot is within 0..16383", outOfRange, 0);

// --- 2. RESP ----------------------------------------------------------------

const d = (s: string) => decodeResp(s);

same("simple string", d("+OK\r\n").nodes[0].value, { kind: "simple", value: "OK" });
same("error", d("-ERR unknown\r\n").nodes[0].value, { kind: "error", value: "ERR unknown" });
same("integer", String((d(":42\r\n").nodes[0].value as { value: bigint }).value), "42");
same("negative integer", String((d(":-1\r\n").nodes[0].value as { value: bigint }).value), "-1");
same("bulk", d("$5\r\nhello\r\n").nodes[0].value, { kind: "bulk", value: "hello", bytes: 5 });
same("empty bulk", d("$0\r\n\r\n").nodes[0].value, { kind: "bulk", value: "", bytes: 0 });
same("null bulk is null", d("$-1\r\n").nodes[0].value, { kind: "null" });
same("null array is null", d("*-1\r\n").nodes[0].value, { kind: "null" });
same("empty array", d("*0\r\n").nodes[0].value, { kind: "array", items: [] });
same("array of two bulks", (d("*2\r\n$3\r\nfoo\r\n$3\r\nbar\r\n").nodes[0].value as { items: unknown[] }).items.length, 2);
same("nested array", (d("*1\r\n*1\r\n:1\r\n").nodes[0].value as { items: unknown[] }).items.length, 1);
same("two replies back to back", d("+A\r\n+B\r\n").nodes.length, 2);

// RESP3
same("null", d("_\r\n").nodes[0].value, { kind: "null" });
same("true", d("#t\r\n").nodes[0].value, { kind: "boolean", value: true });
same("false", d("#f\r\n").nodes[0].value, { kind: "boolean", value: false });
same("double", (d(",3.15\r\n").nodes[0].value as { value: number }).value, 3.15);
same("inf", (d(",inf\r\n").nodes[0].value as { value: number }).value, Infinity);
same("map has one pair", (d("%1\r\n+k\r\n+v\r\n").nodes[0].value as { entries: unknown[] }).entries.length, 1);
same("set", (d("~2\r\n:1\r\n:2\r\n").nodes[0].value as { items: unknown[] }).items.length, 2);
same("push", (d(">1\r\n+m\r\n").nodes[0].value as { items: unknown[] }).items.length, 1);
same("verbatim strips the format", d("=9\r\ntxt:hello\r\n").nodes[0].value, { kind: "verbatim", value: "hello", format: "txt" });
same("big number", d("(12345678901234567890\r\n").nodes[0].value, { kind: "bignum", value: "12345678901234567890" });
same("blob error", d("!8\r\nERR oops\r\n").nodes[0].value, { kind: "blobError", value: "ERR oops" });
same("resp3 is flagged", d("#t\r\n").usesResp3, true);
same("resp2 is not flagged", d("+OK\r\n").usesResp3, false);

// The rejections that matter.
ok("a bare LF is rejected", d("+OK\n").error !== undefined);
ok("bare LF names the offset", d("+OK\n").error?.offset === 3);
ok("truncated bulk is rejected", d("$10\r\nhi\r\n").error !== undefined);
ok("bulk length mismatch is rejected", d("$2\r\nhello\r\n").error !== undefined);
ok("unknown type byte is rejected", d("?1\r\n").error !== undefined);
ok("non-numeric length is rejected", d("$abc\r\n").error !== undefined);
ok("negative count is rejected", d("*-5\r\n").error !== undefined);
ok("negative bulk length is rejected", d("$-5\r\n").error !== undefined);
ok("-2 bulk length is rejected", d("$-2\r\n").error !== undefined);
ok("a boolean other than t or f is rejected", d("#x\r\n").error !== undefined);
ok("an empty boolean is rejected", d("#\r\n").error !== undefined);
ok("a non-empty null is rejected", d("_x\r\n").error !== undefined);
// The MESSAGE is the product on a decoder page. "unexpected end of input" is
// useless next to "declared 10 bytes but only 4 remain", so the wording that
// makes the error actionable is pinned rather than merely the fact of an error.
ok(
  "truncation says how much is missing",
  (d("$10\r\nhi\r\n").error?.message ?? "").includes("only"),
);
ok(
  "an unknown type byte is named as such",
  (d("?1\r\n").error?.message ?? "").includes("not a RESP type byte"),
);
ok("unterminated input is rejected", d("+OK").error !== undefined);
ok("a partial reply keeps what parsed", d("+A\r\n+B").nodes.length === 1);

// BYTES, not characters. This is the assertion that catches `.length`.
same("multi-byte bulk counts bytes", d("$2\r\né\r\n").nodes[0].value, { kind: "bulk", value: "é", bytes: 2 });
ok("a byte count of 1 for é is rejected", d("$1\r\né\r\n").error !== undefined);
same("emoji is four bytes", d("$4\r\n🔑\r\n").nodes[0].value, { kind: "bulk", value: "🔑", bytes: 4 });

// A bulk string may contain CRLF, because it is length-prefixed.
same("bulk may contain CRLF", d("$4\r\na\r\nb\r\n").nodes[0].value, { kind: "bulk", value: "a\r\nb", bytes: 4 });

// Pasted escapes.
same("literal backslash-r-n is normalized", normalizeEscapes("+OK\\r\\n"), "+OK\r\n");
same("real CRLF is left alone", normalizeEscapes("+OK\r\n"), "+OK\r\n");
ok("a paste with escaped CRLF decodes", d("+OK\\r\\n").error === undefined);

// Encoding.
same("encode SET", encodeCommand(["SET", "k", "v"]), "*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$1\r\nv\r\n");
same("encode counts bytes not chars", encodeCommand(["é"]), "*1\r\n$2\r\né\r\n");
same("split on spaces", splitCommand("SET foo bar").args, ["SET", "foo", "bar"]);
same("split honours double quotes", splitCommand('SET k "a b"').args, ["SET", "k", "a b"]);
same("split honours single quotes", splitCommand("SET k 'a b'").args, ["SET", "k", "a b"]);
same("split handles escapes", splitCommand('SET k "a\\"b"').args, ["SET", "k", 'a"b']);
ok("unclosed quote is reported", splitCommand('SET k "a').error !== undefined);
same("collapses repeated spaces", splitCommand("SET   k   v").args, ["SET", "k", "v"]);

// Round trip.
let roundTripBad = 0;
for (const args of [["GET", "k"], ["SET", "a", "b c"], ["PING"], ["SET", "k", "é🔑"]]) {
  const decoded = decodeResp(encodeCommand(args));
  const items = (decoded.nodes[0]?.value as { items?: Array<{ value: string }> }).items ?? [];
  if (items.map((i) => i.value).join(SEP) !== args.join(SEP)) roundTripBad += 1;
}
same("encode then decode round trips", roundTripBad, 0);

// --- 3. glob ----------------------------------------------------------------

const g = (p: string, k: string) => redisGlob(p, k).matched;

same("literal", g("foo", "foo"), true);
same("literal mismatch", g("foo", "bar"), false);
same("star matches all", g("*", "anything"), true);
// VERIFIED against redis/src/util.c: the matcher loop is while(patternLen &&
// stringLen), so an empty string never enters it, and the tail check requires
// patternLen to be 0 as well. A pattern of "*" therefore does NOT match the
// empty key. Surprising, and true: KEYS * does not return a key named "".
same("star does NOT match the empty key", g("*", ""), false);
same("the empty pattern matches the empty key", g("", ""), true);
same("prefix star", g("user:*", "user:1"), true);
same("prefix star needs the prefix", g("user:*", "admin:1"), false);
// A trailing star must match the EMPTY remainder, which is a separate code path
// from a star with characters after it.
same("trailing star matches an exact prefix", g("user:*", "user:"), true);
same("trailing star after one char", g("a*", "a"), true);
same("two trailing stars", g("a**", "a"), true);
same("star in the middle", g("a*c", "abc"), true);
same("star matches nothing", g("a*c", "ac"), true);
same("question is exactly one", g("a?c", "abc"), true);
same("question is not zero", g("a?c", "ac"), false);
same("class", g("[abc]", "b"), true);
same("class miss", g("[abc]", "d"), false);
same("negated class", g("[^a]", "b"), true);
same("negated class miss", g("[^a]", "a"), false);
same("range", g("[a-z]", "m"), true);
same("range miss", g("[a-z]", "Z"), false);
same("escape a star", g("a\\*b", "a*b"), true);
same("escaped star is not a wildcard", g("a\\*b", "axb"), false);

// The differences from shell glob, which are the reason for the page.
same("** is the same as *", g("a**b", "axxxb"), g("a*b", "axxxb"));
same("** does not gain power", g("**", "a/b"), true);
same("braces are literal", g("{a,b}", "a"), false);
same("braces match themselves", g("{a,b}", "{a,b}"), true);
same("reversed range is swapped", g("[z-a]", "m"), true);
// An unterminated class is not an error and is not a non-match: Redis walks to
// the end of the pattern, steps back one, and the class still matched.
same("unterminated class still matches its members", g("[abc", "a"), true);
same("unterminated class rejects a non-member", g("[abc", "z"), false);
same("a one-member unterminated class matches", g("[a", "a"), true);

// Bytes, not characters: ? matches one byte.
same("? does not match a two-byte char", g("?", "é"), false);
same("?? matches a two-byte char", g("??", "é"), true);

// Pathological patterns must terminate.
// Without the skipLongerMatches memo this is exponential and blows the step
// limit, so asserting it finishes WITHOUT aborting is what pins the memo.
const pathological = redisGlob("a*a*a*a*a*a*a*a*b", "a".repeat(90));
ok("a pathological pattern terminates", pathological.matched === false);
ok("and terminates by matching, not by hitting the step limit", pathological.aborted !== true);
// A non-ASCII pattern must be encoded the same way as the key.
same("a non-ascii pattern matches its own key", g("é", "é"), true);
same("a non-ascii class", g("[é]", "é"), false);

same("** is explained", explainPattern("a**b").some((n) => n.title.includes("`**`")), true);
same("braces are explained", explainPattern("{a,b}").some((n) => n.title.includes("alternation")), true);
same("KEYS * is warned about", explainPattern("*").some((n) => n.title.includes("KEYS")), true);
same("a plain pattern has no notes", explainPattern("user:*").length, 0);

// --- 4. units ---------------------------------------------------------------

same("bare number is bytes", parseMemory("1024").bytes, 1024);
same("1k is decimal", parseMemory("1k").bytes, 1000);
same("1kb is binary", parseMemory("1kb").bytes, 1024);
same("1m is decimal", parseMemory("1m").bytes, 1_000_000);
same("1mb is binary", parseMemory("1mb").bytes, 1_048_576);
same("1g is decimal", parseMemory("1g").bytes, 1_000_000_000);
same("1gb is binary", parseMemory("1gb").bytes, 1_073_741_824);
same("case insensitive", parseMemory("1GB").bytes, 1_073_741_824);
same("decimal values", parseMemory("1.5gb").bytes, 1_610_612_736);
ok("the k/kb gap is quantified", (parseMemory("1g").ambiguity?.differenceBytes ?? 0) === 73_741_824);
ok("kb has no ambiguity note", parseMemory("1kb").ambiguity === undefined);
ok("a bad suffix is rejected", parseMemory("1tb").bytes === null);
ok("junk is rejected", parseMemory("abc").bytes === null);
ok("negative is rejected", parseMemory("-1gb").bytes === null);
same("formatBytes labels GiB", formatBytes(1_073_741_824).gb, "1.000 GiB");

same("ttl seconds to ms", parseTtl("60", "seconds").ms, 60_000);
same("ttl ms stays ms", parseTtl("60", "milliseconds").ms, 60);
same("-1 is the no-expiry sentinel", parseTtl("-1", "seconds").sentinel, "no-expiry");
same("-2 is the no-key sentinel", parseTtl("-2", "seconds").sentinel, "no-key");
ok("sentinels carry no duration", parseTtl("-1", "seconds").ms === null);
same("duration 3d", parseDuration("3d"), 259_200_000);
same("duration 90m", parseDuration("90m"), 5_400_000);
same("duration 12 hours", parseDuration("12 hours"), 43_200_000);
same("duration 500ms", parseDuration("500ms"), 500);
same("not a duration", parseDuration("banana"), null);
same("humanize", humanizeMs(90_061_000), "1d 1h 1m 1s");
same("humanize zero", humanizeMs(0), "0");

// --- 5. URLs and stream IDs -------------------------------------------------

const u = parseRedisUrl("redis://user:pass@localhost:6380/2");
same("scheme", u.parts?.scheme, "redis");
same("host", u.parts?.host, "localhost");
same("port", u.parts?.port, 6380);
same("db from the path", u.parts?.db, 2);
same("username", u.parts?.username, "user");
same("password", u.parts?.password, "pass");
same("default port", parseRedisUrl("redis://h").parts?.port, 6379);
same("default db", parseRedisUrl("redis://h").parts?.db, 0);
same("rediss is tls", parseRedisUrl("rediss://h").parts?.tls, true);
same("redis is not tls", parseRedisUrl("redis://h").parts?.tls, false);
ok("plaintext is warned about", parseRedisUrl("redis://h").warnings.some((w) => w.includes("plaintext")));
ok("tls is not warned about as plaintext", !parseRedisUrl("rediss://h").warnings.some((w) => w.includes("plaintext")));
ok("password in url is warned about", parseRedisUrl("rediss://:p@h").warnings.some((w) => w.includes("password is in the URL")));
ok("a non-numeric path is an error", parseRedisUrl("redis://h/some/path").error !== undefined);
ok("a bad scheme is an error", parseRedisUrl("http://h").error !== undefined);
ok("no scheme is an error", parseRedisUrl("localhost:6379").error !== undefined);
same("percent-encoded password is decoded", parseRedisUrl("redis://:p%40ss@h").parts?.password, "p@ss");
same("unix socket", parseRedisUrl("unix:///var/run/redis.sock").parts?.socketPath, "/var/run/redis.sock");
ok("db above 15 is warned about", parseRedisUrl("redis://h/42").warnings.some((w) => w.includes("16 databases")));

same("stream id ms", parseStreamId("1700000000000-5").ms, 1_700_000_000_000);
same("stream id seq", parseStreamId("1700000000000-5").seq, 5);
same("bare ms implies seq 0 at start", parseStreamId("1700000000000", "start").seq, 0);
ok("bare ms implies max seq at end", parseStreamId("1700000000000", "end").seq === Number.MAX_SAFE_INTEGER);
same("dash is min", parseStreamId("-").special, "min");
same("plus is max", parseStreamId("+").special, "max");
same("dollar is last", parseStreamId("$").special, "last");
same("gt is new", parseStreamId(">").special, "new");
same("star is auto", parseStreamId("*").special, "auto");
ok("a non-numeric ms is an error", parseStreamId("abc-1").error !== undefined);
ok("two dashes is an error", parseStreamId("1-2-3").error !== undefined);

// --- 6. the analyzers all survive hostile input -----------------------------

const HOSTILE = [
  "", "   ", "\n\n\n", "#comment", "\0", SOH,
  "x".repeat(50_000), "{".repeat(2000), "*".repeat(500),
  "$-999999999\r\n", "*99999999\r\n", "%99999999\r\n",
  "<script>alert(1)</script>", "'; DROP TABLE keys; --",
  "💰".repeat(500), "\r\n\r\n\r\n", "-".repeat(300),
  "redis://" + "a".repeat(5000), "999999999999999999999999",
];

let survived = 0;
for (const input of HOSTILE) {
  try {
    analyzeHashSlot(input);
    analyzeHashTag(input);
    analyzeResp(input);
    analyzeResp3(input);
    analyzeCommandToResp(input);
    analyzeGlob(input, "*");
    analyzeGlob("key", input);
    analyzeRedisUrl(input);
    analyzeMemoryUnit(input);
    analyzeTtl(input, "seconds");
    analyzeStreamId(input);
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw on ${JSON.stringify(input).slice(0, 40)}\n       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// Every analyzer must return a well-formed verdict on real input.
const REAL: Array<[string, () => { verdict: { title: string }; findings: unknown[] }]> = [
  ["hashSlot", () => analyzeHashSlot("{user}:a\n{user}:b")],
  ["hashTag", () => analyzeHashTag("a\nb")],
  ["resp", () => analyzeResp("*2\r\n$3\r\nfoo\r\n:1\r\n")],
  ["resp3", () => analyzeResp3("%1\r\n+a\r\n#t\r\n")],
  ["commandToResp", () => analyzeCommandToResp("SET k v")],
  ["glob", () => analyzeGlob("user:1\nadmin:2", "user:*")],
  ["url", () => analyzeRedisUrl("rediss://h:6380/1")],
  ["memory", () => analyzeMemoryUnit("1gb\n1g")],
  ["ttl", () => analyzeTtl("3600\n-1", "seconds")],
  ["streamId", () => analyzeStreamId("1700000000000-0")],
];
for (const [name, run] of REAL) {
  const r = run();
  ok(`${name} produces a non-empty verdict title`, typeof r.verdict.title === "string" && r.verdict.title.length > 0);
  ok(`${name} produces an array of findings`, Array.isArray(r.findings));
}

// The findings that carry the actual teaching must actually fire.
ok(
  "an inert hash tag is reported",
  analyzeHashTag("{}a\n{}b").findings.some((f) => f.id === "REDIS-TAG-INERT"),
);
ok(
  "a cross-slot set is reported",
  analyzeHashTag("a\nb").findings.some((f) => f.id === "REDIS-CROSSSLOT"),
);
ok(
  "co-located keys are NOT reported as cross-slot",
  !analyzeHashTag("{u}:a\n{u}:b").findings.some((f) => f.id === "REDIS-CROSSSLOT"),
);
ok(
  "the decimal-suffix trap is reported",
  analyzeMemoryUnit("1g").findings.some((f) => f.id === "REDIS-MEM-DECIMAL"),
);
ok(
  "the binary suffix is not reported as a trap",
  !analyzeMemoryUnit("1gb").findings.some((f) => f.id === "REDIS-MEM-DECIMAL"),
);
ok(
  "a seconds-shaped stream id is caught",
  analyzeStreamId("1700000000-0").findings.some((f) => f.id === "REDIS-STREAMID-SECONDS"),
);
ok(
  "a real ms stream id is not",
  !analyzeStreamId("1700000000000-0").findings.some((f) => f.id === "REDIS-STREAMID-SECONDS"),
);
ok(
  "a WRONGTYPE reply is explained",
  analyzeResp("-WRONGTYPE Operation against a key\r\n").findings.some((f) => f.id === "REDIS-REPLY-WRONGTYPE"),
);
ok(
  "a MOVED reply is explained",
  analyzeResp("-MOVED 3999 127.0.0.1:6381\r\n").findings.some((f) => f.id === "REDIS-REPLY-MOVED"),
);
ok("a valid stream produces an ok verdict", analyzeResp("+PONG\r\n").verdict.ok);
ok("a broken stream produces a failing verdict", !analyzeResp("+PONG\n").verdict.ok);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} redis checks passed`
    : `${pass}/${pass + failures.length} redis checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
