// Harness for the Redis memory model and the thirteen capacity calculators.
//
// A sizing tool is trusted more than it deserves: somebody reads a number and
// buys hardware. So the assertions here are about the things that would make a
// number confidently wrong:
//
//   1. **jemalloc rounding is real and is applied.** A 57 byte allocation costs
//      64. Without this the estimate is optimistic everywhere, and the error
//      compounds across millions of keys.
//   2. **The encoding cliff is found in the right place.** One element either
//      side of the threshold is 1.5x to 3.4x depending on value size, measured
//      rather than assumed: the first draft of the page claimed an order of
//      magnitude and that was wrong.
//   3. **Version changes the encoding.** Sets gained listpack in 7.2 and hashes
//      moved from ziplist to listpack in 7.0. Reporting 7.2 behaviour for a 6.2
//      cluster is wrong in the expensive direction.
//   4. **A bitmap is sized by its highest bit.** This is the trap the page
//      exists for, and getting it wrong would understate by orders of magnitude.
//   5. **Every calculator survives hostile input** and always returns a verdict,
//      because a sizing page that throws is worse than one that says nothing.
//
// Run:
//   npx esbuild src/lib/tools/__check-redis-capacity.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/rc.mjs" \
//     && node "$TEMP/rc.mjs"

import {
  DEFAULT_ENCODING,
  bitmapBytes,
  encodingFor,
  estimateMemory,
  formatBytes,
  formatRange,
  hyperloglog,
  jemalloc,
  sdsBytes,
} from "./redis-memory";
import {
  parseParams,
  analyzeMemory,
  analyzeKeyMemory,
  analyzeEncodingThreshold,
  analyzeBitmap,
  analyzeHyperloglog,
  analyzeClusterSizing,
  analyzePersistenceSize,
  analyzeReplicationBandwidth,
  analyzeConnectionPool,
  analyzePipeline,
  analyzeCacheHitRate,
  analyzeEviction,
  analyzeCost,
} from "./redis-capacity";

const failures: string[] = [];
let pass = 0;
const same = (label: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${label}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (label: string, cond: boolean) => {
  if (cond) pass += 1;
  else failures.push(label);
};
const hasId = (r: { findings: Array<{ id: string }> }, id: string) => r.findings.some((f) => f.id === id);

// --- 1. jemalloc ------------------------------------------------------------

same("exact class", jemalloc(64), 64);
same("rounds up to the next class", jemalloc(57), 64);
same("rounds up from 1", jemalloc(1), 8);
same("129 rounds to 160", jemalloc(129), 160);
same("zero is zero", jemalloc(0), 0);
same("negative is zero", jemalloc(-5), 0);
same("at the last class", jemalloc(16384), 16384);
same("above the classes rounds to a page", jemalloc(16385), 20480);
same("large allocation", jemalloc(100000), 102400);

// Rounding must never LOSE bytes, which would understate every estimate.
let understated = 0;
for (let i = 1; i <= 20000; i += 1) if (jemalloc(i) < i) understated += 1;
same("rounding never returns less than requested", understated, 0);

// --- 2. sds -----------------------------------------------------------------

same("a short key uses the smallest header", sdsBytes(10), jemalloc(3 + 10 + 1));
same("32 crosses to the next header", sdsBytes(32), jemalloc(4 + 32 + 1));
same("256 crosses again", sdsBytes(256), jemalloc(5 + 256 + 1));
ok("a longer key costs more", sdsBytes(100) > sdsBytes(10));
// The header size must actually change the result. At length 32 both a 3 and a
// 4 byte header round to the same jemalloc class, so that assertion alone
// cannot see a header bug. 60 is a length where the classes differ.
same("the header size is observable at 60 bytes", sdsBytes(60), 80);
same("and a 3-byte header would give 64", jemalloc(3 + 60 + 1), 64);

// --- 3. encodings -----------------------------------------------------------

const enc = (over: Partial<Parameters<typeof encodingFor>[0]>, version: "6.2" | "7.0" | "7.2" = "7.2") =>
  encodingFor({ type: "hash", elements: 10, elementBytes: 20, fieldBytes: 10, ...over }, DEFAULT_ENCODING, version);

same("a small hash is compact", enc({}).compact, true);
same("128 fields is still compact", enc({ elements: 128 }).compact, true);
same("129 fields is not", enc({ elements: 129 }).compact, false);
same("and becomes a hashtable", enc({ elements: 129 }).encoding, "hashtable");
same("a long value breaks it too", enc({ elementBytes: 65 }).compact, false);
same("64 bytes is still fine", enc({ elementBytes: 64 }).compact, true);
same("a long FIELD name breaks it", enc({ fieldBytes: 65 }).compact, false);

same("6.2 calls it ziplist", enc({}, "6.2").encoding, "ziplist");
same("7.0 calls it listpack", enc({}, "7.0").encoding, "listpack");

// Sets: intset, then listpack from 7.2 only.
const setEnc = (over: object, v: "6.2" | "7.2" = "7.2") =>
  encodingFor({ type: "set", elements: 10, elementBytes: 8, ...over } as Parameters<typeof encodingFor>[0], DEFAULT_ENCODING, v);
same("an integer set is an intset", setEnc({ allIntegers: true }).encoding, "intset");
same("512 integers is still an intset", setEnc({ allIntegers: true, elements: 512 }).encoding, "intset");
same("513 is not", setEnc({ allIntegers: true, elements: 513 }).encoding, "hashtable");
same("a string set on 7.2 is a listpack", setEnc({}).encoding, "listpack");
same("a string set on 6.2 has no compact form", setEnc({}, "6.2").encoding, "hashtable");

// Strings.
const strEnc = (bytes: number) =>
  encodingFor({ type: "string", elements: 1, elementBytes: bytes }, DEFAULT_ENCODING, "7.2");
same("44 bytes is embstr", strEnc(44).encoding, "embstr");
same("45 bytes is raw", strEnc(45).encoding, "raw");

// Lists and streams.
same("a short list is compact", encodingFor({ type: "list", elements: 100, elementBytes: 10 }, DEFAULT_ENCODING, "7.2").compact, true);
same("a long list is a quicklist", encodingFor({ type: "list", elements: 200, elementBytes: 10 }, DEFAULT_ENCODING, "7.2").encoding, "quicklist");
same("a stream is always a stream", encodingFor({ type: "stream", elements: 1, elementBytes: 10 }, DEFAULT_ENCODING, "7.2").encoding, "stream");

// --- 4. the cliff, which is the headline claim ------------------------------

const below = estimateMemory(1_000_000, 24, { type: "hash", elements: 128, elementBytes: 20, fieldBytes: 10 });
const above = estimateMemory(1_000_000, 24, { type: "hash", elements: 129, elementBytes: 20, fieldBytes: 10 });
// Measured at 1.5x to 3.4x across realistic shapes, largest when values are
// small. The copy on the page states that range rather than "an order of
// magnitude", which was the first draft and was wrong.
ok("crossing the threshold costs meaningfully more", above.totalLow > below.totalLow * 1.5);
const tinyBelow = estimateMemory(1, 24, { type: "hash", elements: 128, elementBytes: 4, fieldBytes: 2 });
const tinyAbove = estimateMemory(1, 24, { type: "hash", elements: 129, elementBytes: 4, fieldBytes: 2 });
ok("small values make the cliff steeper", tinyAbove.totalLow / tinyBelow.totalLow > above.totalLow / below.totalLow);
ok("and the encodings differ", below.encoding.encoding !== above.encoding.encoding);
ok("the low estimate is never above the high", below.totalLow <= below.totalHigh);
// A listpack estimate is genuinely uncertain, so the range must be a range.
// Collapsing it to a single number would look more precise and be less honest.
ok("a compact encoding gives a real range", below.totalHigh > below.totalLow);
ok("and so does a pointer-based one", above.totalHigh > above.totalLow);
ok("more keys costs more", estimateMemory(2, 24, { type: "hash", elements: 10, elementBytes: 20 }).totalLow >
   estimateMemory(1, 24, { type: "hash", elements: 10, elementBytes: 20 }).totalLow);
ok("zero keys is zero", estimateMemory(0, 24, { type: "hash", elements: 10, elementBytes: 20 }).totalLow === 0);
ok("overhead share is a fraction", below.overheadShare >= 0 && below.overheadShare <= 1);

// A small string key must be dominated by overhead, which is the claim the
// key-memory page makes.
const tiny = estimateMemory(1, 30, { type: "string", elements: 1, elementBytes: 8 });
ok("a tiny value is mostly overhead", tiny.overheadShare > 0.7);

// --- 5. bitmaps and HLL -----------------------------------------------------

same("bit 0 needs one byte", bitmapBytes(0) > 0, true);
ok("bit 1,000,000 needs about 125 KB", bitmapBytes(1_000_000) > 125_000 && bitmapBytes(1_000_000) < 132_000);
ok("a higher bit costs more", bitmapBytes(2_000_000) > bitmapBytes(1_000_000));
same("a negative bit is zero", bitmapBytes(-1), 0);

const smallHll = hyperloglog(100);
const bigHll = hyperloglog(100_000_000);
same("a small cardinality is sparse", smallHll.representation, "sparse");
same("a large one is dense", bigHll.representation, "dense");
// 12288 registers plus the sds header, rounded by jemalloc to the next size
// class. The logical size is 12 KB and the allocated size is the next class up.
ok("dense is capped near 12 KB", bigHll.bytes > 12288 && bigHll.bytes < 16384);
same("the error does not depend on cardinality", smallHll.errorPercent, bigHll.errorPercent);

// --- 6. parameter parsing ---------------------------------------------------

const p1 = parseParams("keys: 1000\nkey-bytes = 24\n# comment\n\ntype: hash");
same("colon form", p1.get("keys"), "1000");
same("equals form", p1.get("key-bytes"), "24");
same("comments skipped", p1.has("# comment"), false);
same("keys are lowercased", parseParams("KEYS: 5").get("keys"), "5");

// Units in values must be honoured, because a sizing page taking a bare number
// where somebody typed 4gb would be wrong by a factor of a billion.
// Assert on the RENDERED value, not on a substring of the verdict. 4gb read as
// four billion bytes still renders as "3.73 GiB" and still contains "GiB", so a
// substring check passed under a decimal-versus-binary mutation and let it
// survive. The rendered figure is where the difference is actually visible.
const rendered = (input: string) => analyzeEviction(`maxmemory: ${input}\ndataset: 1`).formatted ?? "";
ok("4gb is binary and renders as 4.00 GiB", rendered("4gb").includes("4.00 GiB"));
ok("4g is decimal and renders as 3.73 GiB", rendered("4g").includes("3.73 GiB"));
ok("4gib matches 4gb", rendered("4gib").includes("4.00 GiB"));
ok("512mb is binary", rendered("512mb").includes("512.0 MiB"));
ok("500m is decimal", rendered("500m").includes("476.8 MiB"));
const mixed = analyzeEviction("maxmemory: 1g\ndataset: 2gb\nmaxmemory-policy: allkeys-lru");
ok("1g decimal is smaller than 2gb binary", !mixed.verdict.ok);

// --- 7. the calculators -----------------------------------------------------

ok("memory reports the range caveat", hasId(analyzeMemory("keys: 100"), "REDIS-CAP-RANGE"));
ok("a hashtable encoding is reported", hasId(analyzeMemory("type: hash\nelements: 500"), "REDIS-CAP-ENCODING"));
ok("a listpack encoding is not", !hasId(analyzeMemory("type: hash\nelements: 10"), "REDIS-CAP-ENCODING"));
ok("a long key name is reported", hasId(analyzeMemory("keys: 1000000\nkey-bytes: 80"), "REDIS-CAP-KEYNAME"));

ok("the cliff is reported", hasId(analyzeEncodingThreshold("type: hash\nelements: 10"), "REDIS-CAP-CLIFF"));
ok("being over the threshold is reported", hasId(analyzeEncodingThreshold("type: hash\nelements: 500"), "REDIS-CAP-OVER"));

ok("bitmap density is explained", hasId(analyzeBitmap("highest-bit: 1000000"), "REDIS-BITMAP-DENSE"));
ok("a sparse bitmap is flagged", hasId(analyzeBitmap("highest-bit: 1000000\nset-bits: 100"), "REDIS-BITMAP-SPARSE"));
ok("a dense one is not", !hasId(analyzeBitmap("highest-bit: 1000\nset-bits: 900"), "REDIS-BITMAP-SPARSE"));

ok("hll is fixed size", hasId(analyzeHyperloglog("cardinality: 1000000"), "REDIS-HLL-FIXED"));
ok("a tiny cardinality is questioned", analyzeHyperloglog("cardinality: 100").findings.some((f) => f.id === "REDIS-HLL-APPROX" && f.severity === "medium"));

ok("a cluster under three primaries is corrected", hasId(analyzeClusterSizing("dataset: 1gb\nnode-memory: 32gb"), "REDIS-CLUSTER-MIN"));
ok("no replicas is critical", analyzeClusterSizing("dataset: 500gb\nnode-memory: 32gb\nreplicas: 0").findings.some((f) => f.id === "REDIS-CLUSTER-NOREPLICA" && f.severity === "critical"));
ok("with replicas it is not", !hasId(analyzeClusterSizing("dataset: 500gb\nnode-memory: 32gb\nreplicas: 1"), "REDIS-CLUSTER-NOREPLICA"));

ok("the fork is always mentioned", hasId(analyzePersistenceSize("dataset: 10gb"), "REDIS-PERSIST-FORK"));
ok("a small backlog is critical", analyzeReplicationBandwidth("writes-per-second: 50000\nrepl-backlog-size: 1mb").findings.some((f) => f.id === "REDIS-REPL-BACKLOG" && f.severity === "critical"));
ok("a large backlog is not", !hasId(analyzeReplicationBandwidth("writes-per-second: 100\nrepl-backlog-size: 256mb"), "REDIS-REPL-BACKLOG"));

ok("maxclients pressure is reported", hasId(analyzeConnectionPool("app-instances: 500\npool-size: 20\nmaxclients: 10000"), "REDIS-POOL-MAXCLIENTS"));
ok("a small pool is not", !hasId(analyzeConnectionPool("app-instances: 5\npool-size: 10\nmaxclients: 10000"), "REDIS-POOL-MAXCLIENTS"));
ok("pipelining explains round trips", hasId(analyzePipeline("commands: 1000"), "REDIS-PIPE-RTT"));
ok("a huge batch is flagged", analyzePipeline("commands: 100000\npipeline-depth: 50000").findings.some((f) => f.id === "REDIS-PIPE-MEMORY" && f.severity === "high"));

ok("hit rate non-linearity is explained", hasId(analyzeCacheHitRate("requests-per-second: 1000"), "REDIS-CACHE-NONLINEAR"));
ok("noeviction is reported", hasId(analyzeEviction("maxmemory: 4gb\ndataset: 1gb"), "REDIS-EVICT-NOEVICTION"));
ok("being over the limit fails the verdict", !analyzeEviction("maxmemory: 1gb\ndataset: 4gb").verdict.ok);
ok("volatile with no TTLs is critical", analyzeEviction("maxmemory: 4gb\ndataset: 1gb\nmaxmemory-policy: volatile-lru\nkeys-with-ttl-percent: 0").findings.some((f) => f.id === "REDIS-EVICT-VOLATILE" && f.severity === "critical"));
ok("allkeys-lru is clean", !hasId(analyzeEviction("maxmemory: 4gb\ndataset: 1gb\nmaxmemory-policy: allkeys-lru"), "REDIS-EVICT-NOEVICTION"));
ok("cost uses supplied rates", hasId(analyzeCost("nodes: 6\nnode-hourly: 0.2"), "REDIS-COST-RATES"));

// Every calculator must carry the range caveat. It is the honesty of the set.
const ALL = [
  analyzeMemory("keys: 100"), analyzeKeyMemory("keys: 100"), analyzeEncodingThreshold("type: hash"),
  analyzeBitmap("highest-bit: 100"), analyzeHyperloglog("cardinality: 100"), analyzeClusterSizing("dataset: 1gb"),
  analyzePersistenceSize("dataset: 1gb"), analyzeReplicationBandwidth("writes-per-second: 10"),
  analyzeConnectionPool("app-instances: 2"), analyzePipeline("commands: 10"), analyzeCacheHitRate("requests-per-second: 10"),
  analyzeEviction("maxmemory: 1gb"), analyzeCost("nodes: 1"),
];
same("all thirteen carry the range caveat", ALL.filter((r) => hasId(r, "REDIS-CAP-RANGE")).length, 13);
same("all thirteen produce a verdict title", ALL.filter((r) => r.verdict.title.trim() !== "").length, 13);

// --- 8. hostile input -------------------------------------------------------

const NUL = String.fromCharCode(0);
const HOSTILE = [
  "", "   ", "\n\n", "#only a comment", NUL, "keys:", ": 5", "keys: abc",
  "keys: -1", "keys: 0", "keys: 999999999999999999999", "elements: -5",
  "x".repeat(50_000), "keys: 1\n".repeat(5000), "keys: NaN", "keys: Infinity",
  "maxmemory: 0", "hit-rate: 0", "hit-rate: 200", "rtt-ms: 0", "pipeline-depth: 0",
  "<script>", "'; DROP TABLE", "keys: 1e999",
];
const FNS = [
  analyzeMemory, analyzeKeyMemory, analyzeEncodingThreshold, analyzeBitmap, analyzeHyperloglog,
  analyzeClusterSizing, analyzePersistenceSize, analyzeReplicationBandwidth, analyzeConnectionPool,
  analyzePipeline, analyzeCacheHitRate, analyzeEviction, analyzeCost,
];
let survived = 0;
for (const input of HOSTILE) {
  try {
    for (const fn of FNS) {
      const r = fn(input);
      if (typeof r.verdict.title !== "string") throw new Error("no verdict title");
      for (const finding of r.findings) {
        if (typeof finding.detail !== "string" || finding.detail === "") throw new Error(`empty detail on ${finding.id}`);
      }
    }
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw on ${JSON.stringify(input).slice(0, 40)}\n       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// No calculator may render NaN or Infinity into its output, which is the most
// visible way a sizing page loses trust.
let leaked = 0;
for (const input of ["keys: 0", "rtt-ms: 0", "hit-rate: 0", "maxmemory: 0", "commands: 0", "writes-per-second: 0"]) {
  for (const fn of FNS) {
    const r = fn(input);
    const text = r.verdict.title + r.verdict.detail + (r.formatted ?? "") + r.findings.map((f) => f.detail + f.fix).join("");
    if (/NaN|Infinity|undefined/.test(text)) leaked += 1;
  }
}
same("no NaN, Infinity or undefined reaches the output", leaked, 0);

// --- 9. formatting ----------------------------------------------------------

same("bytes", formatBytes(512), "512 B");
same("kibibytes", formatBytes(2048), "2.0 KiB");
same("mebibytes", formatBytes(5 * 1024 ** 2), "5.0 MiB");
same("gibibytes", formatBytes(3 * 1024 ** 3), "3.00 GiB");
same("an equal range collapses", formatRange(1024, 1024), "1.0 KiB");
ok("a real range shows both", formatRange(1024, 2048).includes("to"));

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} redis capacity checks passed`
    : `${pass}/${pass + failures.length} redis capacity checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
