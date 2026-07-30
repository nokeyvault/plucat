// Harness for the five analyzers and the five command builders.
//
// The three things most worth asserting here, in order:
//
//   1. **The parsers survive real redis-cli decoration.** Every one of these
//      takes output pasted from a terminal, which means numbered `1)` markers,
//      quoted names, `(integer)` prefixes, and NESTED markers putting two on one
//      line. That last shape has already produced a shipped bug in this repo:
//      the SLOWLOG parser read `1) 1) (integer) 14` as a single value.
//
//   2. **The counter-intuitive readings are the right way round.** A
//      fragmentation ratio BELOW 1.0 means swapping, which is worse than
//      fragmentation and reads like a better number. ZRANGE with REV takes its
//      bounds in the opposite order. Getting either backwards produces advice
//      that is confidently wrong.
//
//   3. **A finding fires on the shape that has it and not otherwise.** A
//      warning on every input teaches nothing.
//
// Run:
//   npx esbuild src/lib/tools/__check-redis-inspect.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ri.mjs" \
//     && node "$TEMP/ri.mjs"

import {
  parseMemoryStats, analyzeMemoryStats, parseBigkeys, analyzeBigkeys,
  parseClientList, analyzeClientList, parseLatency, analyzeLatency,
  breakdownByPrefix, analyzeKeyspace,
} from "./redis-inspect";
import {
  buildSetCommand, buildZrange, planScan, validateKeyNames, checkClusterCompatibility,
} from "./redis-command-build";
import type { AnalysisResult } from "./findings";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const NL = String.fromCharCode(10);

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["memory-stats", analyzeMemoryStats], ["bigkeys", analyzeBigkeys],
  ["client-list", analyzeClientList], ["latency", analyzeLatency],
  ["keyspace", analyzeKeyspace], ["set", buildSetCommand], ["zrange", buildZrange],
  ["scan", planScan], ["key-names", validateKeyNames], ["cluster", checkClusterCompatibility],
];

// --- 1. the parsers against real redis-cli decoration -----------------------

// MEMORY STATS as redis-cli actually prints it: numbered, quoted, typed.
const RAW_STATS = [
  ' 1) "peak.allocated"',
  " 2) (integer) 1073741824",
  ' 3) "total.allocated"',
  " 4) (integer) 536870912",
  ' 5) "fragmentation"',
  " 6) (double) 1.25",
].join(NL);
{
  const stats = parseMemoryStats(RAW_STATS);
  same("peak.allocated is read through the marker and quotes", stats.get("peak.allocated"), 1073741824);
  same("total.allocated is read", stats.get("total.allocated"), 536870912);
  same("a (double) is read", stats.get("fragmentation"), 1.25);
  same("nothing else is invented", stats.size, 3);
}
// The same content undecorated must parse identically. A parser that only works
// on one of the two shapes fails whenever somebody tidies their paste.
same(
  "an undecorated paste parses the same",
  [...parseMemoryStats("peak.allocated\n1073741824\ntotal.allocated\n536870912")].sort(),
  [["peak.allocated", 1073741824], ["total.allocated", 536870912]].sort(),
);
same(
  "a name: value paste parses the same",
  parseMemoryStats("total.allocated: 536870912").get("total.allocated"),
  536870912,
);

// LATENCY LATEST is a list of 4-element replies, so redis-cli puts TWO markers
// on the first line of each entry. This is the exact shape that broke SLOWLOG.
const RAW_LATENCY = [
  '1) 1) "command"',
  "   2) (integer) 1699000000",
  "   3) (integer) 250",
  "   4) (integer) 1500",
  '2) 1) "fork"',
  "   2) (integer) 1699000100",
  "   3) (integer) 80",
  "   4) (integer) 120",
].join(NL);
{
  const events = parseLatency(RAW_LATENCY);
  same("both nested events are found", events.length, 2);
  same("the doubled marker does not swallow the name", events[0].event, "command");
  same("latest is read, not the timestamp", events[0].latest, 250);
  same("max is read", events[0].max, 1500);
  same("the second event is read too", events[1].event, "fork");
  same("and its max", events[1].max, 120);
}

// CLIENT LIST is one line of key=value pairs per client.
{
  const rows = parseClientList([
    "id=3 addr=10.0.0.5:59234 laddr=10.0.0.1:6379 fd=8 name= age=100 idle=0 flags=N db=0 omem=0 cmd=get user=default",
    "id=4 addr=10.0.0.6:1 age=5 idle=9000 flags=O db=0 omem=41943040 cmd=monitor",
    "",
    "not a client row at all",
  ].join(NL));
  same("only real client rows are taken", rows.length, 2);
  same("an empty value does not end the parse", rows[0].fields.get("name"), "");
  same("fields after an empty one are still read", rows[0].fields.get("cmd"), "get");
  same("flags are read", rows[1].fields.get("flags"), "O");
  same("omem is read", rows[1].fields.get("omem"), "41943040");
}

// --bigkeys summary lines.
{
  const { biggest } = parseBigkeys([
    "-------- summary -------",
    `Biggest   string found '"session:abc"' has 1048576 bytes`,
    `Biggest     list found '"queue:jobs"' has 2000000 items`,
  ].join(NL));
  same("both summary lines are found", biggest.length, 2);
  same("the key name is unquoted", biggest[0].key, "session:abc");
  same("the size is read", biggest[0].size, 1048576);
  same("the unit is kept, because it decides the meaning", biggest[1].unit, "items");
}

// --- 2. the counter-intuitive readings --------------------------------------

// A ratio BELOW 1.0 is swapping, not fragmentation, and it is the more urgent
// of the two. Reporting it as fragmentation sends the reader to activedefrag,
// which cannot help and wastes the outage.
{
  const swapping = analyzeMemoryStats("total.allocated\n1000000\nfragmentation\n0.85");
  ok("a ratio below 1.0 is reported as SWAPPING", has(swapping, "REDIS-MEM-SWAP"));
  ok("and NOT as fragmentation", !has(swapping, "REDIS-MEM-FRAG"));
  ok("and it is critical", swapping.findings.some((f) => f.id === "REDIS-MEM-SWAP" && f.severity === "critical"));

  const fragmented = analyzeMemoryStats("total.allocated\n1000000\nfragmentation\n2.10");
  ok("a ratio above 1.5 is reported as fragmentation", has(fragmented, "REDIS-MEM-FRAG"));
  ok("and NOT as swapping", !has(fragmented, "REDIS-MEM-SWAP"));

  const healthy = analyzeMemoryStats("total.allocated\n1000000\nfragmentation\n1.10");
  ok("a healthy ratio raises neither", !has(healthy, "REDIS-MEM-SWAP") && !has(healthy, "REDIS-MEM-FRAG"));
}

// REV reverses which bound comes first. Emitting them in written order returns
// an empty set with no error.
{
  const forward = (buildZrange("key: lb\nby: score\nmin: 10\nmax: 100").formatted ?? "").trim();
  same("without REV the low bound is first", forward, "ZRANGE lb 10 100 BYSCORE WITHSCORES");

  const reversed = (buildZrange("key: lb\nby: score\nmin: 10\nmax: 100\nreverse: yes").formatted ?? "").trim();
  same("with REV the HIGH bound is first", reversed, "ZRANGE lb 100 10 BYSCORE REV WITHSCORES");
  ok("and the swap is explained", has(buildZrange("key: lb\nby: score\nreverse: yes"), "REDIS-ZRANGE-REV"));
}

// --- 3. findings fire on the right shape and not otherwise ------------------

ok("a plain SET is warned about clearing the TTL", has(buildSetCommand("key: k\nvalue: v"), "REDIS-SET-TTL-LOST"));
ok("a SET with EX is not", !has(buildSetCommand("key: k\nvalue: v\nexpiry: seconds\nttl-seconds: 60"), "REDIS-SET-TTL-LOST"));
ok("a SET with KEEPTTL is not", !has(buildSetCommand("key: k\nvalue: v\nexpiry: keep"), "REDIS-SET-TTL-LOST"));
ok("NX with GET raises the version note", has(buildSetCommand("key: k\nmode: only-if-new\nget-old-value: yes"), "REDIS-SET-NX-GET"));
ok("NX alone does not", !has(buildSetCommand("key: k\nmode: only-if-new"), "REDIS-SET-NX-GET"));
ok("NX raises the lock-release warning", has(buildSetCommand("key: k\nmode: only-if-new"), "REDIS-SET-NX-LOCK"));
ok("XX does not", !has(buildSetCommand("key: k\nmode: only-if-exists"), "REDIS-SET-NX-LOCK"));
// The emitted command must actually contain what the findings talk about.
ok("EX reaches the command", (buildSetCommand("key: k\nexpiry: seconds\nttl-seconds: 60").formatted ?? "").includes("EX 60"));
ok("KEEPTTL reaches the command", (buildSetCommand("key: k\nexpiry: keep").formatted ?? "").includes("KEEPTTL"));
ok("NX reaches the command", (buildSetCommand("key: k\nmode: only-if-new").formatted ?? "").includes("NX"));

ok("LIMIT on an index range is critical", buildZrange("key: k\nby: index\nlimit: 0 10").findings.some((f) => f.id === "REDIS-ZRANGE-LIMIT" && f.severity === "critical"));
ok("LIMIT on a score range is fine", !has(buildZrange("key: k\nby: score\nlimit: 0 10"), "REDIS-ZRANGE-LIMIT"));
ok("BYLEX carries the same-score caveat", has(buildZrange("key: k\nby: lex"), "REDIS-ZRANGE-LEX"));
ok("BYSCORE does not", !has(buildZrange("key: k\nby: score"), "REDIS-ZRANGE-LEX"));
ok("WITHSCORES is not emitted for BYLEX", !(buildZrange("key: k\nby: lex\nmin: -\nmax: +").formatted ?? "").includes("WITHSCORES"));
// Even when explicitly asked for. BYLEX members all share a score, so WITHSCORES
// returns the same number for every element and Redis rejects the combination.
// Testing only the default missed this, because the default is already off.
ok("WITHSCORES is refused for BYLEX even when requested",
  !(buildZrange("key: k\nby: lex\nmin: -\nmax: +\nwith-scores: yes").formatted ?? "").includes("WITHSCORES"));
ok("and IS emitted for a score range when requested",
  (buildZrange("key: k\nby: score\nwith-scores: yes").formatted ?? "").includes("WITHSCORES"));

ok("SCAN always warns about duplicates", has(planScan("keyspace-size: 100"), "REDIS-SCAN-DUPES"));
ok("a huge COUNT is flagged", planScan("count: 50000").findings.some((f) => f.id === "REDIS-SCAN-COUNT" && f.severity === "high"));
ok("a sane COUNT is not", !planScan("count: 100").findings.some((f) => f.id === "REDIS-SCAN-COUNT" && f.severity === "high"));
ok("MATCH raises the post-filter note", has(planScan("match: user:*"), "REDIS-SCAN-MATCH"));
ok("no MATCH does not", !has(planScan("count: 10"), "REDIS-SCAN-MATCH"));
ok("cluster raises the per-node warning", has(planScan("cluster: yes"), "REDIS-SCAN-CLUSTER"));
ok("non-cluster does not", !has(planScan("cluster: no"), "REDIS-SCAN-CLUSTER"));

ok("a MONITOR client is critical", analyzeClientList("id=1 addr=1.2.3.4:1 flags=O omem=0 cmd=monitor").findings.some((f) => f.id === "REDIS-CLIENT-MONITOR" && f.severity === "critical"));
ok("a normal client is not", !has(analyzeClientList("id=1 addr=1.2.3.4:1 flags=N omem=0 cmd=get"), "REDIS-CLIENT-MONITOR"));
ok("a large omem is flagged", has(analyzeClientList("id=1 addr=1.2.3.4:1 flags=N omem=41943040 cmd=subscribe"), "REDIS-CLIENT-OMEM"));
ok("a small one is not", !has(analyzeClientList("id=1 addr=1.2.3.4:1 flags=N omem=1024 cmd=get"), "REDIS-CLIENT-OMEM"));

// An EMPTY latency report is the trap: it means either no spikes or a monitor
// nobody enabled, and those look identical.
{
  const emptyReport = analyzeLatency("(empty array)");
  ok("an empty report is escalated to critical", emptyReport.findings.some((f) => f.id === "REDIS-LAT-THRESHOLD" && f.severity === "critical"));
  ok("and the verdict does not claim health", !emptyReport.verdict.ok);
  const withEvents = analyzeLatency(RAW_LATENCY);
  ok("a report with events keeps the note as info", withEvents.findings.some((f) => f.id === "REDIS-LAT-THRESHOLD" && f.severity === "info"));
  ok("a 1500 ms event is critical", withEvents.findings.some((f) => f.id === "REDIS-LAT-COMMAND" && f.severity === "critical"));
}

// --bigkeys reports element counts; --memkeys reports bytes. Confusing them is
// the entire reason people chase the wrong key.
{
  const items = analyzeBigkeys(`Biggest list found '"q"' has 2000000 items`);
  ok("element counts are called out as NOT memory", items.findings.some((f) => f.id === "REDIS-BIG-UNITS" && f.title.includes("ELEMENTS")));
  const memory = analyzeBigkeys(`Biggest string found '"s"' has 2000000 bytes`);
  ok("byte output is recognised as answering the memory question", memory.findings.some((f) => f.id === "REDIS-BIG-UNITS" && !f.title.includes("ELEMENTS")));
  // A --bigkeys run reports BOTH: bytes for strings and items for collections.
  // So the word "bytes" appearing anywhere is not enough to call it --memkeys,
  // and every entry has to be checked. Testing only the pure cases missed this.
  const mixed = analyzeBigkeys([
    `Biggest   string found '"s"' has 2000000 bytes`,
    `Biggest     list found '"q"' has 500 items`,
  ].join(NL));
  ok("mixed bytes and items is NOT treated as --memkeys",
    mixed.findings.some((f) => f.id === "REDIS-BIG-UNITS" && f.title.includes("ELEMENTS")));
  ok("a huge collection is critical", analyzeBigkeys(`Biggest list found '"q"' has 2000000 items`).findings.some((f) => f.id === "REDIS-BIG-COLLECTION" && f.severity === "critical"));
  ok("a small one is not flagged", !has(analyzeBigkeys(`Biggest list found '"q"' has 12 items`), "REDIS-BIG-COLLECTION"));
}

// --- 4. cluster compatibility -----------------------------------------------

// The discrimination that matters: the same command is fine or broken depending
// only on whether its keys share a slot.
{
  const cross = checkClusterCompatibility("MGET alpha beta gamma");
  ok("keys in different slots are flagged", has(cross, "REDIS-CC-CROSSSLOT"));
  ok("and the verdict fails", !cross.verdict.ok);

  const together = checkClusterCompatibility("MGET user:{42}:name user:{42}:email");
  ok("hash-tagged keys are recognised as safe", has(together, "REDIS-CC-SAMESLOT"));
  ok("and NOT reported as cross-slot", !has(together, "REDIS-CC-CROSSSLOT"));
  ok("and the verdict passes", together.verdict.ok);
}
ok("SELECT is critical", checkClusterCompatibility("SELECT 1").findings.some((f) => f.id === "REDIS-CC-SELECT" && f.severity === "critical"));
ok("KEYS is flagged as per-node", has(checkClusterCompatibility("KEYS *"), "REDIS-CC-PERNODE"));
ok("EVAL is flagged for its KEYS routing", has(checkClusterCompatibility('EVAL "return 1" 1 k'), "REDIS-CC-SCRIPT"));
ok("PUBLISH raises sharded pub/sub", has(checkClusterCompatibility("PUBLISH ch hello"), "REDIS-CC-PUBSUB"));
ok("a plain GET is clean", checkClusterCompatibility("GET foo").verdict.ok);
// A commented-out command must not be read as a command. Checked alongside a
// real one, so an empty input cannot make this pass for the wrong reason.
ok("a commented command is not analysed", checkClusterCompatibility("# SELECT 1\nGET foo").verdict.ok);
ok("but the same line uncommented is", !checkClusterCompatibility("SELECT 1\nGET foo").verdict.ok);
// Comments must also not consume a line NUMBER, or every finding after one
// points at the wrong line. Asserting only that a comment is ignored missed
// this: no rule pattern matches a line starting with #, so the filter looked
// load-bearing when it was not being tested at all.
same(
  "a leading comment does not shift the reported line number",
  checkClusterCompatibility("# a note\nSELECT 1").findings.find((f) => f.id === "REDIS-CC-SELECT")?.line,
  1,
);

// Invalid bounds must be refused rather than emitted. A generated command that
// the server rejects is worse than no command, because the tool appeared to
// approve it.
{
  const junkBound = buildZrange("key: k\nby: index\nmin: NaN");
  ok("an invalid index bound is critical", junkBound.findings.some((f) => f.id === "REDIS-ZRANGE-BOUND" && f.severity === "critical"));
  ok("and no command is offered", junkBound.formatted === undefined);
  ok("and the verdict fails", !junkBound.verdict.ok);
  ok("-inf is valid for a score range", buildZrange("key: k\nby: score\nmin: -inf\nmax: +inf").verdict.ok);
  ok("but not for an index range", !buildZrange("key: k\nby: index\nmin: -inf").verdict.ok);
  ok("an exclusive score bound is valid", buildZrange("key: k\nby: score\nmin: (10\nmax: 100").verdict.ok);
  ok("- and + are valid for lex", buildZrange("key: k\nby: lex\nmin: -\nmax: +").verdict.ok);
  ok("a bare lex value is not", !buildZrange("key: k\nby: lex\nmin: apple\nmax: +").verdict.ok);
}
// The line number has to point at the offending command, or the finding cannot
// be acted on in a long paste.
same("the finding carries its line number", checkClusterCompatibility("GET a\nGET b\nSELECT 1").findings.find((f) => f.id === "REDIS-CC-SELECT")?.line, 3);

// --- 5. key names and prefixes ----------------------------------------------

ok("whitespace in a key is flagged", has(validateKeyNames("a key with spaces"), "REDIS-KEY-WHITESPACE"));
ok("a clean key is not", !has(validateKeyNames("app:user:1"), "REDIS-KEY-WHITESPACE"));
{
  // Built with fromCharCode: a raw control byte in this file would make it
  // binary to grep, and every text sweep would silently skip the whole harness.
  const withNewline = "app:user" + String.fromCharCode(10) + "1";
  ok("a control character is critical", validateKeyNames(withNewline.replace(String.fromCharCode(10), String.fromCharCode(1))).findings.some((f) => f.id === "REDIS-KEY-CONTROL" && f.severity === "critical"));
}
ok("one hash tag for everything is flagged as a hot slot",
  has(validateKeyNames(Array.from({ length: 8 }, (_, i) => `{app}:key:${i}`).join(NL)), "REDIS-KEY-HOTSLOT"));
ok("varied hash tags are not",
  !has(validateKeyNames(Array.from({ length: 8 }, (_, i) => `{user${i}}:key`).join(NL)), "REDIS-KEY-HOTSLOT"));

{
  // Keys with TWO separators, so the FIRST-separator rule is actually tested.
  // With single-separator keys, first and last give the same answer and a
  // mutation to lastIndexOf survives unnoticed.
  const nested = breakdownByPrefix(["app:user:1", "app:user:2", "app:session:9"]);
  same("the prefix is the part before the FIRST separator", nested.map((r) => r.prefix), ["app"]);
  same("and it groups all three", nested[0].count, 3);

  const rows = breakdownByPrefix(["a:1", "a:2", "a:3", "b:1", "solo"]);
  same("prefixes are grouped and sorted by count", rows.map((r) => [r.prefix, r.count]), [["a", 3], ["b", 1], ["solo", 1]]);
  same("shares sum to 1", Math.round(rows.reduce((s, r) => s + r.share, 0) * 1000) / 1000, 1);
  // A key with no separator is its own group. Treating it as sharing a prefix
  // with everything would merge unrelated keys.
  same("a key with no separator is its own group", rows.find((r) => r.prefix === "solo")?.count, 1);
}
ok("a dominant prefix is called out", has(analyzeKeyspace(["x:1", "x:2", "x:3", "y:1"].join(NL)), "REDIS-KEYSPACE-DOMINANT"));
ok("an even spread is not", !has(analyzeKeyspace(["x:1", "y:1", "z:1", "w:1"].join(NL)), "REDIS-KEYSPACE-DOMINANT"));

// --- 6. hostile input -------------------------------------------------------

const NUL = String.fromCharCode(0);
const HOSTILE = [
  "", "   ", NL + NL, "#", NUL, "1)", "(nil)", "(empty array)", "(error) ERR",
  "key: ", ": value", "count: -5", "count: abc", "keyspace-size: 0",
  "min: NaN", "x".repeat(50_000), ("a:1" + NL).repeat(5000),
  "id=", "flags=", "omem=abc", "Biggest found has bytes",
  "total.allocated", "fragmentation\nabc", `operation: ${NUL}`,
];
let survived = 0;
for (const input of HOSTILE) {
  try {
    for (const [, fn] of ALL) {
      const r = fn(input);
      if (typeof r.verdict.title !== "string" || r.verdict.title === "") throw new Error("no verdict title");
      for (const f of r.findings) {
        if (typeof f.detail !== "string" || f.detail === "") throw new Error(`empty detail on ${f.id}`);
        if (typeof f.fix !== "string" || f.fix === "") throw new Error(`empty fix on ${f.id}`);
      }
    }
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw on ${JSON.stringify(input).slice(0, 40)}: ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// Junk means a value WE computed and rendered, not one the visitor typed.
// Quoting invalid input back is correct behaviour, so these inputs deliberately
// contain none of the tokens being searched for: an earlier version fed
// "min: NaN" and then failed the tool for echoing it, which tested nothing.
let junk = 0;
for (const input of ["count: abc", "keyspace-size: 0", "total.allocated\nabc", "omem=abc", "min: zzz", "ttl-seconds: xyz"]) {
  for (const [name, fn] of ALL) {
    const r = fn(input);
    const text = r.verdict.title + r.verdict.detail + (r.formatted ?? "")
      + r.findings.map((f) => f.title + f.detail + f.fix).join("");
    if (/NaN|Infinity|undefined|\[object Object\]/.test(text)) {
      failures.push(`${name} rendered junk for "${input}"`);
      junk += 1;
    }
  }
}
same("no NaN, Infinity, undefined or [object Object] reaches the reader", junk, 0);

// And invalid input IS quoted back, so the reader can see what was rejected
// rather than being told something is wrong without being told what.
ok("an invalid bound is named in the finding", buildZrange("key: k\nby: index\nmin: zzz").findings.some((f) => f.title.includes("zzz")));

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} redis inspect and build checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
