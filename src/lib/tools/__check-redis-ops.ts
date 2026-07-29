// Harness for the Redis ops engine: redis.conf, ACLs, INFO, SLOWLOG and
// CLUSTER NODES.
//
// What is asserted, worst-bug-first:
//
//   1. **ACL rule ORDER.** `-@dangerous +@all` grants everything and
//      `+@all -@dangerous` does not. A tool that reports the first as
//      restrictive is actively harmful, because it confirms a belief that is
//      wrong about a security boundary.
//   2. **Config quoting and accumulation.** `save ""` disables snapshots and a
//      whitespace split turns it into something else. `save` appears once per
//      schedule, so treating the file as a map silently drops all but the last.
//   3. **Slot coverage arithmetic.** A cluster missing one slot refuses to
//      serve, so an off-by-one in the gap detection is the difference between
//      "healthy" and an outage nobody was warned about.
//   4. **Migrating slots are NOT owned.** Counting bracketed slots as coverage
//      hides a stuck resharding behind a green result.
//   5. **`A` is not all, and `A` alone publishes nothing.** Both are silent
//      failures with no error anywhere.
//
// Run:
//   npx esbuild src/lib/tools/__check-redis-ops.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ro.mjs" \
//     && node "$TEMP/ro.mjs"

import { parseRedisConf, splitConfLine, toConfigSet, parseKeyspaceFlags } from "./redis-conf";
import { parseAclRules, auditAcl } from "./redis-acl";
import { parseInfo, deriveInfo, parseSlowlog } from "./redis-info";
import { parseClusterNodes, assessCluster, formatRanges } from "./redis-cluster";
import {
  analyzeConfValidate,
  analyzeConfLint,
  analyzeConfToConfigSet,
  analyzeAclDecode,
  analyzeAclValidate,
  analyzeInfo,
  analyzeSlowlog,
  analyzeClusterNodes,
  analyzeClusterSlots,
  analyzeKeyspaceFlags,
} from "./redis-ops-analyze";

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
const hasId = (r: { findings: Array<{ id: string }> }, id: string) =>
  r.findings.some((f) => f.id === id);

// --- 1. config parsing ------------------------------------------------------

same("plain split", splitConfLine("maxmemory 2gb").args, ["maxmemory", "2gb"]);
same("quoted empty value", splitConfLine('save ""').args, ["save", ""]);
same("quoted value with a space", splitConfLine('requirepass "a b"').args, ["requirepass", "a b"]);
same("single quotes", splitConfLine("requirepass 'a b'").args, ["requirepass", "a b"]);
same("escape inside double quotes", splitConfLine('x "a\\"b"').args, ["x", 'a"b']);
same("escaped newline", splitConfLine('x "a\\nb"').args, ["x", "a\nb"]);
same("multiple args", splitConfLine("save 900 1").args, ["save", "900", "1"]);
same("collapses whitespace", splitConfLine("save   900    1").args, ["save", "900", "1"]);
ok("unbalanced quote is an error", splitConfLine('x "abc').error !== undefined);
same("empty line", splitConfLine("").args, []);

const CONF = `# comment
port 6379
maxmemory 1gb
maxmemory 2gb
save 900 1
save 300 10
save ""
appendonly yes
bind 127.0.0.1 ::1
`;
const conf = parseRedisConf(CONF);
same("comments are skipped", conf.directives.length, 8);
same("last scalar wins", conf.map.get("maxmemory")?.args[0], "2gb");
same("duplicate scalar is reported", conf.duplicates.length, 1);
same("the duplicate is maxmemory", conf.duplicates[0].key, "maxmemory");
same("duplicate lines are recorded", conf.duplicates[0].lines, [3, 4]);
same("save accumulates", conf.multi.get("save")?.length, 3);
same("save is not in the scalar map", conf.map.has("save"), false);
same("the last save is the empty one", conf.multi.get("save")?.[2].args, [""]);
same("bind keeps both addresses", conf.multi.get("bind")?.[0].args, ["127.0.0.1", "::1"]);
same("directive names are lowercased", parseRedisConf("MaxMemory 1gb").map.has("maxmemory"), true);
same("values keep their case", parseRedisConf("requirepass AbC").map.get("requirepass")?.args[0], "AbC");
same("line numbers are 1-based", conf.directives[0].line, 2);

// CONFIG SET conversion must not claim a restart-only directive is live.
const sets = toConfigSet(parseRedisConf("maxmemory 1gb\nport 6380\ndatabases 32"));
ok("maxmemory is runtime", sets.some((s) => s.command === "CONFIG SET maxmemory 1gb" && s.runtime));
ok("port is not runtime", sets.some((s) => s.command.startsWith("# port") && !s.runtime));
ok("databases is not runtime", sets.some((s) => s.command.startsWith("# databases") && !s.runtime));
ok('save "" is quoted back', toConfigSet(parseRedisConf('save ""')).some((s) => s.command.includes('""')));

// --- 2. ACLs, and the ordering trap -----------------------------------------

const good = parseAclRules("user app on >pw ~app:* +@read +@write");
same("username is read", good.username, "app");
same("enabled", good.enabled, true);
same("password counted", good.passwordCount, 1);
same("key pattern", good.keyPatterns, ["app:*"]);
same("command rules in order", good.commandRules, ["+@read", "+@write"]);
same("a clean rule set has no errors", good.errors.length, 0);

same("acl setuser prefix is accepted", parseAclRules("ACL SETUSER bob on").username, "bob");
same("bare rules work", parseAclRules("on ~* +@all").enabled, true);
same("allkeys is ~*", parseAclRules("allkeys").keyPatterns, ["*"]);
same("allchannels is &*", parseAclRules("allchannels").channelPatterns, ["*"]);
same("nopass is recorded", parseAclRules("on nopass").nopass, true);
same("nopass clears passwords", parseAclRules("on >a nopass").passwordCount, 0);
same("resetpass clears nopass", parseAclRules("on nopass resetpass").nopass, false);
same("reset wipes everything", parseAclRules("on ~* +@all reset").enabled, false);
same("resetkeys clears key patterns", parseAclRules("~a:* resetkeys").keyPatterns, []);
same("read-only key perm", parseAclRules("%R~cache:*").keyPatterns, ["cache:*"]);
same("read-write key perm", parseAclRules("%RW~a:*").keyPatterns, ["a:*"]);
ok("a bad category is an error", parseAclRules("+@nosuchcategory").errors.length > 0);
ok("a real category is not", parseAclRules("+@dangerous").errors.length === 0);
ok("garbage is an error", parseAclRules("on £££").errors.length > 0);
ok("a selector is recognised", parseAclRules("(+GET ~k:*)").rules.some((r) => r.kind === "selector"));

// THE assertion. Order decides what a rule set grants.
const wrongOrder = parseAclRules("user bad on >pw ~* -@dangerous +@all");
const rightOrder = parseAclRules("user good on >pw ~* +@all -@dangerous");
ok(
  "a revocation before +@all is reported",
  auditAcl(wrongOrder, "").some((f) => f.id === "ACL-ORDER"),
);
ok(
  "a revocation AFTER +@all is not reported",
  !auditAcl(rightOrder, "").some((f) => f.id === "ACL-ORDER"),
);
// It is the LAST +@all that matters, not the first. With one +@all the two are
// indistinguishable, so this uses two: a revocation between them is still
// overwritten, and a check using indexOf would wrongly clear this.
const twoAlls = parseAclRules("user x on >p ~* +@all -@dangerous +@all");
ok(
  "a revocation between two +@all is still reported",
  auditAcl(twoAlls, "").some((f) => f.id === "ACL-ORDER"),
);
const revokeLast = parseAclRules("user x on >p ~* +@all +@all -@dangerous");
ok(
  "two +@all followed by a revocation is fine",
  !auditAcl(revokeLast, "").some((f) => f.id === "ACL-ORDER"),
);
ok("nopass is critical", auditAcl(parseAclRules("on nopass"), "").some((f) => f.id === "ACL-NOPASS" && f.severity === "critical"));
ok("an off user with nopass is not flagged as nopass", !auditAcl(parseAclRules("off nopass"), "").some((f) => f.id === "ACL-NOPASS"));
ok("cleartext password is flagged", auditAcl(parseAclRules("on >secret"), "on >secret").some((f) => f.id === "ACL-CLEARTEXT"));
ok("a hashed password is not", !auditAcl(parseAclRules("on #abc"), "on #abc").some((f) => f.id === "ACL-CLEARTEXT"));
ok("commands with no keys is flagged", auditAcl(parseAclRules("on >p +@all"), "").some((f) => f.id === "ACL-NOKEYS"));
ok("commands with keys is not", !auditAcl(parseAclRules("on >p ~* +@all"), "").some((f) => f.id === "ACL-NOKEYS"));
ok("superuser is flagged", auditAcl(parseAclRules("on >p ~* +@all"), "").some((f) => f.id === "ACL-SUPERUSER"));

// --- 3. INFO ----------------------------------------------------------------

const INFO = `# Server
redis_version:7.2.4
# Clients
connected_clients:50
maxclients:10000
blocked_clients:2
# Memory
used_memory:1073741824
used_memory_rss_human:1.20G
maxmemory:2147483648
mem_fragmentation_ratio:1.15
# Persistence
rdb_last_bgsave_status:ok
# Stats
keyspace_hits:9000
keyspace_misses:1000
expired_keys:500
evicted_keys:0
# Replication
role:master
`;
const info = parseInfo(INFO);
same("sections are found", info.sections.size, 6);
same("fields are flat too", info.fields.get("redis_version"), "7.2.4");
same("a numeric field", info.fields.get("connected_clients"), "50");
same("a value containing a colon survives", parseInfo("db0:keys=1,expires=0").fields.get("db0"), "keys=1,expires=0");

const derived = deriveInfo(info);
const byLabel = (l: string) => derived.find((d) => d.label === l);
same("hit ratio is computed", byLabel("Cache hit ratio")?.value, "90.00%");
same("memory against maxmemory", byLabel("Memory used against maxmemory")?.value, "50.0%");
ok("a healthy fragmentation ratio is not a concern", byLabel("Memory fragmentation ratio")?.concern === undefined);

// Fragmentation below 1 means swapping, which is the worst signal in INFO.
const swapping = deriveInfo(parseInfo("mem_fragmentation_ratio:0.65"));
same("below 1 is critical", swapping[0].concern, "critical");
ok("and says swap", (swapping[0].note ?? "").toLowerCase().includes("swap"));

const noMax = deriveInfo(parseInfo("used_memory:100\nmaxmemory:0"));
ok("maxmemory 0 is reported as unset", noMax.some((d) => d.label === "maxmemory" && d.value === "not set"));

const failedSave = deriveInfo(parseInfo("rdb_last_bgsave_status:err"));
same("a failed bgsave is critical", failedSave[0].concern, "critical");
ok("and mentions refusing writes", (failedSave[0].note ?? "").includes("REFUSE"));

const brokenLink = deriveInfo(parseInfo("role:slave\nmaster_link_status:down"));
ok("a down replication link is critical", brokenLink.some((d) => d.concern === "critical"));

same("no reads yet is handled", deriveInfo(parseInfo("keyspace_hits:0\nkeyspace_misses:0"))[0].value, "no reads yet");

// --- 4. SLOWLOG -------------------------------------------------------------

const SLOWLOG = `1) 1) (integer) 14
   2) (integer) 1700000000
   3) (integer) 15000
   4) 1) "KEYS"
      2) "*"
   5) "127.0.0.1:53892"
   6) ""
2) 1) (integer) 13
   2) (integer) 1699999999
   3) (integer) 250000
   4) 1) "HGETALL"
      2) "big:hash"
`;
const slow = parseSlowlog(SLOWLOG);
same("two entries", slow.entries.length, 2);
same("id", slow.entries[0].id, 14);
same("duration in microseconds", slow.entries[0].microseconds, 15000);
same("command is captured", slow.entries[0].command[0], "KEYS");
same("client address is separated out", slow.entries[0].client, "127.0.0.1:53892");
same("second entry duration", slow.entries[1].microseconds, 250000);
same("empty input yields nothing", parseSlowlog("").entries.length, 0);
same("garbage yields nothing", parseSlowlog("hello world").entries.length, 0);
// An entry needs id, timestamp AND duration. Two integers is a truncated paste,
// and accepting it would invent a duration of undefined for a real-looking row.
same(
  "two integers is not an entry",
  parseSlowlog("1) 1) (integer) 5\n   2) (integer) 1700000000").entries.length,
  0,
);
same(
  "and is counted as unparsed",
  parseSlowlog("1) 1) (integer) 5\n   2) (integer) 1700000000").unparsed,
  1,
);
same(
  "three integers is an entry",
  parseSlowlog("1) 1) (integer) 5\n   2) (integer) 1700000000\n   3) (integer) 99").entries.length,
  1,
);

// --- 5. CLUSTER NODES -------------------------------------------------------

const NODES = `07c37df 127.0.0.1:30004@31004 slave e7d1eec 0 1426238317239 4 connected
67ed2db 127.0.0.1:30002@31002 master - 0 1426238316232 2 connected 5461-10922
292f8b3 127.0.0.1:30003@31003 master - 0 1426238318243 3 connected 10923-16383
e7d1eec 127.0.0.1:30001@31001 myself,master - 0 0 1 connected 0-5460`;
const cluster = parseClusterNodes(NODES);
same("four nodes", cluster.nodes.length, 4);
same("no parse errors", cluster.errors.length, 0);
same("host is split out", cluster.nodes[1].host, "127.0.0.1");
same("port is split out", cluster.nodes[1].port, 30002);
same("bus port is split out", cluster.nodes[1].busPort, 31002);
same("a range is counted", cluster.nodes[1].slotCount, 5462);
same("myself is a flag, not a role", cluster.nodes[3].isMaster, true);
same("and myself is recorded", cluster.nodes[3].isMyself, true);
same("a replica is not a master", cluster.nodes[0].isMaster, false);
same("a replica knows its primary", cluster.nodes[0].primaryId, "e7d1eec");
same("a master has no primary", cluster.nodes[1].primaryId, undefined);

const health = assessCluster(cluster.nodes);
same("full coverage", health.totalCovered, 16384);
same("no gaps", health.gaps.length, 0);
same("no overlaps", health.overlaps.length, 0);
same("three masters", health.masters.length, 3);
same("one replica", health.replicas.length, 1);
same("two masters have no replica", health.mastersWithoutReplica.length, 2);
same("not resharding", health.resharding, false);

// A single missing slot must be found, because one is enough to stop the cluster.
const missingOne = assessCluster(
  parseClusterNodes(
    `a 1.1.1.1:1@2 master - 0 0 1 connected 0-16382`,
  ).nodes,
);
same("one missing slot is detected", missingOne.totalCovered, 16383);
same("and located exactly", missingOne.gaps, [[16383, 16383]]);

// Only primaries own slots. A replica line carrying slots appears transiently
// around a failover, and counting them as coverage would report a cluster as
// fully covered while the slots have no serving owner.
const replicaWithSlots = assessCluster(
  parseClusterNodes(
    `a 1.1.1.1:1@2 master - 0 0 1 connected 0-8191\nb 2.2.2.2:1@2 slave a 0 0 2 connected 8192-16383`,
  ).nodes,
);
same("a replica's slots are not coverage", replicaWithSlots.totalCovered, 8192);
same("so the rest is a gap", replicaWithSlots.gaps, [[8192, 16383]]);

const missingMiddle = assessCluster(
  parseClusterNodes(`a 1.1.1.1:1@2 master - 0 0 1 connected 0-100 200-16383`).nodes,
);
same("an interior gap is found", missingMiddle.gaps, [[101, 199]]);

const missingFirst = assessCluster(
  parseClusterNodes(`a 1.1.1.1:1@2 master - 0 0 1 connected 1-16383`).nodes,
);
same("a gap at slot 0 is found", missingFirst.gaps, [[0, 0]]);

// Migrating slots are NOT owned. Counting them hides a stuck resharding.
const migrating = parseClusterNodes(
  `a 1.1.1.1:1@2 master - 0 0 1 connected 0-16383 [100->-b1234]
b 2.2.2.2:1@2 master - 0 0 2 connected [100-<-a1234]`,
);
same("an exporting marker is not a slot", migrating.nodes[0].slotCount, 16384);
same("exporting is recorded", migrating.nodes[0].migrating.length, 1);
same("an importing marker is not a slot", migrating.nodes[1].slotCount, 0);
same("importing is recorded", migrating.nodes[1].importing.length, 1);
same("resharding is detected", assessCluster(migrating.nodes).resharding, true);

const overlap = assessCluster(
  parseClusterNodes(`a 1.1.1.1:1@2 master - 0 0 1 connected 0-100\nb 2.2.2.2:1@2 master - 0 0 2 connected 50-150`).nodes,
);
ok("an overlap is detected", overlap.overlaps.length === 51);

same("a single slot is parsed", parseClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 42").nodes[0].slotCount, 1);
ok("a short line is an error", parseClusterNodes("a b c").errors.length > 0);
ok("an out-of-range slot is an error", parseClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 99999").errors.length > 0);
ok("a reversed range is an error", parseClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 100-50").errors.length > 0);
same("a hostname is kept", parseClusterNodes("a 1.1.1.1:1@2,node1.example.com master - 0 0 1 connected").nodes[0].hostname, "node1.example.com");
same("fail flag", parseClusterNodes("a 1.1.1.1:1@2 master,fail - 0 0 1 disconnected").nodes[0].isFailed, true);
same("fail? flag", parseClusterNodes("a 1.1.1.1:1@2 master,fail? - 0 0 1 connected").nodes[0].isFailing, true);
same("ranges render compactly", formatRanges([[0, 10], [20, 20]]), "0-10, 20");
same("no ranges", formatRanges([]), "none");

// --- 6. keyspace flags ------------------------------------------------------

same("KEA has a channel", parseKeyspaceFlags("KEA").hasChannel, true);
same("A alone has no channel", parseKeyspaceFlags("A").hasChannel, false);
same("K alone has a channel", parseKeyspaceFlags("K").hasChannel, true);
ok("A expands to the classes", parseKeyspaceFlags("KA").expanded.includes("g"));
ok("A does NOT include m", !parseKeyspaceFlags("KA").expanded.includes("m"));
ok("A does NOT include n", !parseKeyspaceFlags("KA").expanded.includes("n"));
ok("m can be added explicitly", parseKeyspaceFlags("KAm").expanded.includes("m"));
same("an unknown flag is reported", parseKeyspaceFlags("KEQ").unknown, ["Q"]);
same("duplicates collapse", parseKeyspaceFlags("KKK").flags, ["K"]);
same("empty is empty", parseKeyspaceFlags("").flags, []);

// --- 7. the analyzers -------------------------------------------------------

ok("a duplicate directive is reported", hasId(analyzeConfValidate("maxmemory 1gb\nmaxmemory 2gb"), "CONF-DUPLICATE"));
ok("a single directive is not", !hasId(analyzeConfValidate("maxmemory 1gb"), "CONF-DUPLICATE"));
ok("an unbalanced quote fails the verdict", !analyzeConfValidate('requirepass "abc').verdict.ok);
ok("a bad eviction policy is reported", hasId(analyzeConfValidate("maxmemory-policy allkeys-mru"), "CONF-POLICY"));
ok("a good one is not", !hasId(analyzeConfValidate("maxmemory-policy allkeys-lru"), "CONF-POLICY"));

ok("no auth is reported", hasId(analyzeConfLint("port 6379"), "REDIS-NOAUTH"));
ok("requirepass silences it", !hasId(analyzeConfLint("requirepass hunter2"), "REDIS-NOAUTH"));
ok("an ACL user silences it too", !hasId(analyzeConfLint("user app on >p ~* +@all"), "REDIS-NOAUTH"));
ok("bind 0.0.0.0 is reported", hasId(analyzeConfLint("bind 0.0.0.0"), "REDIS-BIND-ALL"));
ok("bind to a private address is not", !hasId(analyzeConfLint("bind 10.0.0.5"), "REDIS-BIND-ALL"));
ok("protected-mode off with no password is critical", analyzeConfLint("protected-mode no").findings.some((f) => f.id === "REDIS-PROTECTED-OFF" && f.severity === "critical"));
ok("no maxmemory is reported", hasId(analyzeConfLint("requirepass x"), "REDIS-NO-MAXMEMORY"));
ok("maxmemory 0 counts as unset", hasId(analyzeConfLint("maxmemory 0"), "REDIS-NO-MAXMEMORY"));
ok("the decimal suffix is reported", hasId(analyzeConfLint("maxmemory 1g"), "REDIS-MEM-DECIMAL"));
ok("the binary suffix is not", !hasId(analyzeConfLint("maxmemory 1gb"), "REDIS-MEM-DECIMAL"));
ok("noeviction with a limit is reported", hasId(analyzeConfLint("maxmemory 1gb"), "REDIS-NOEVICTION"));
ok("allkeys-lru is not", !hasId(analyzeConfLint("maxmemory 1gb\nmaxmemory-policy allkeys-lru"), "REDIS-NOEVICTION"));
ok("volatile- is warned about", hasId(analyzeConfLint("maxmemory 1gb\nmaxmemory-policy volatile-lru"), "REDIS-VOLATILE"));
ok("disabled persistence is reported", hasId(analyzeConfLint('save ""\nappendonly no'), "REDIS-NO-PERSISTENCE"));
ok("appendonly yes silences it", !hasId(analyzeConfLint('save ""\nappendonly yes'), "REDIS-NO-PERSISTENCE"));
ok("fsync always is reported", hasId(analyzeConfLint("appendonly yes\nappendfsync always"), "REDIS-FSYNC-ALWAYS"));

ok("CONFIG SET always warns about persistence", hasId(analyzeConfToConfigSet("maxmemory 1gb"), "CONF-NOT-PERSISTED"));
ok("and about restart-only directives", hasId(analyzeConfToConfigSet("port 6380"), "CONF-RESTART"));

ok("the ACL order trap reaches the report", hasId(analyzeAclDecode("user x on >p ~* -@dangerous +@all"), "ACL-ORDER"));
ok("the decoder explains each rule", (analyzeAclDecode("user x on >p ~* +@all").formatted ?? "").includes("can log in"));
ok("the validator lists categories", (analyzeAclValidate("on").formatted ?? "").includes("@dangerous"));

ok("INFO produces derived metrics", (analyzeInfo(INFO).formatted ?? "").includes("Cache hit ratio"));
ok("INFO always warns that counters are cumulative", hasId(analyzeInfo(INFO), "INFO-CUMULATIVE"));
ok("INFO on junk fails cleanly", !analyzeInfo("not info output at all").verdict.ok);

ok("SLOWLOG explains KEYS", hasId(analyzeSlowlog(SLOWLOG), "SLOWLOG-KEYS"));
ok("SLOWLOG warns about the ring buffer", hasId(analyzeSlowlog(SLOWLOG), "SLOWLOG-WINDOW"));
ok("SLOWLOG on junk fails cleanly", !analyzeSlowlog("hello").verdict.ok);

ok("a healthy cluster passes", analyzeClusterNodes(NODES).verdict.ok);
ok("a gap fails", !analyzeClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 0-16000").verdict.ok);
ok("and is reported", hasId(analyzeClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 0-16000"), "CLUSTER-GAPS"));
ok("a master with no replica is reported", hasId(analyzeClusterNodes(NODES), "CLUSTER-NO-REPLICA"));
ok("the slot view reports skew", hasId(analyzeClusterSlots("a 1.1.1.1:1@2 master - 0 0 1 connected 0-15000\nb 2.2.2.2:1@2 master - 0 0 2 connected 15001-16383"), "CLUSTER-SKEW"));
ok("an even split is not skewed", !hasId(analyzeClusterSlots("a 1.1.1.1:1@2 master - 0 0 1 connected 0-8191\nb 2.2.2.2:1@2 master - 0 0 2 connected 8192-16383"), "CLUSTER-SKEW"));

ok("A alone is critical", hasId(analyzeKeyspaceFlags("A"), "NOTIFY-NO-CHANNEL"));
ok("KEA is not", !hasId(analyzeKeyspaceFlags("KEA"), "NOTIFY-NO-CHANNEL"));
ok("A is explained as incomplete", hasId(analyzeKeyspaceFlags("KEA"), "NOTIFY-A-INCOMPLETE"));
ok("the whole config line is accepted", analyzeKeyspaceFlags('notify-keyspace-events "KEA"').verdict.ok);
ok("an unknown flag is reported", hasId(analyzeKeyspaceFlags("KEQ"), "NOTIFY-UNKNOWN"));
ok("delivery is always caveated", hasId(analyzeKeyspaceFlags("KEA"), "NOTIFY-NOT-RELIABLE"));

// --- 8. hostile input -------------------------------------------------------

const NUL = String.fromCharCode(0);
const HOSTILE = [
  "", "   ", "\n\n\n", "#only a comment", NUL, "\r\n",
  "x".repeat(60_000), "a ".repeat(20_000), '"'.repeat(500),
  "1) ".repeat(3000), ":".repeat(2000),
  "<script>alert(1)</script>", "'; DROP TABLE x; --",
  "a 1.1.1.1:1@2 master - 0 0 1 connected " + "0-16383 ".repeat(500),
  "user " + "x".repeat(10_000), "%".repeat(300), "~".repeat(300),
  "999999999999999999999999999", "-1", "NaN", "Infinity",
];
let survived = 0;
for (const input of HOSTILE) {
  try {
    analyzeConfValidate(input);
    analyzeConfLint(input);
    analyzeConfToConfigSet(input);
    analyzeAclDecode(input);
    analyzeAclValidate(input);
    analyzeInfo(input);
    analyzeSlowlog(input);
    analyzeClusterNodes(input);
    analyzeClusterSlots(input);
    analyzeKeyspaceFlags(input);
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw on ${JSON.stringify(input).slice(0, 40)}\n       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} redis ops checks passed`
    : `${pass}/${pass + failures.length} redis ops checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
