// Harness for the ten Redis config generators.
//
// The assertion that matters most is the first one, and it is not about
// correctness of the config: NO GENERATOR MAY EVER EMIT A CREDENTIAL. A tool
// that helpfully writes `requirepass hunter2` produces a file somebody commits,
// and the credential then outlives every rotation policy. That is checked
// against every generator and every input, including the ones where the user
// literally supplies a password parameter.
//
// After that:
//
//   1. **`save ""` is quoted.** An empty value is the documented way to disable
//      snapshotting and an unquoted one is a parse error, so a generator that
//      emits `save` alone produces a file Redis refuses to start on.
//   2. **The traps fire on the shape that has them and not otherwise.** A
//      warning that appears on every input teaches nothing.
//   3. **The output parses back.** Everything these generators emit as
//      redis.conf is fed through the real parser, so a generator cannot produce
//      something the validator on this same site would reject.
//   4. **Hostile input still returns a verdict**, because a generator that
//      throws is worse than one that says nothing.
//
// Run:
//   npx esbuild src/lib/tools/__check-redis-generate.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/rg.mjs" \
//     && node "$TEMP/rg.mjs"

import { emitConf, generateRedisConf, generateAcl, generateMaxmemory, generatePersistence,
  generateLuaScript, generateTls, generateSentinel, generateCluster, generateCompose,
  generateClientConfig } from "./redis-generate";
import { parseRedisConf } from "./redis-conf";
import type { AnalysisResult } from "./findings";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["conf", generateRedisConf], ["acl", generateAcl], ["maxmemory", generateMaxmemory],
  ["persistence", generatePersistence], ["lua", generateLuaScript],
  ["tls", generateTls], ["sentinel", generateSentinel], ["cluster", generateCluster],
  ["compose", generateCompose], ["client", generateClientConfig],
];

// --- 1. no generator emits a credential, ever -------------------------------
//
// Including when the input hands one over. Somebody WILL paste a real password
// into a form field labelled "password" and expect it back in the output.
const SECRETS = ["hunter2", "s3cr3t", "AKIAIOSFODNN7EXAMPLE", "correct-horse-battery"];
const LOADED = [
  "role: cache\npassword: hunter2\nrequirepass: hunter2",
  "username: app\npassword: s3cr3t\nkey-pattern: app:*",
  "library: redis-py\npassword: correct-horse-battery",
  "topology: standalone\npassword: hunter2",
  "master-name: mymaster\nauth-pass: s3cr3t",
];
let leaked = 0;
for (const [name, fn] of ALL) {
  for (const input of LOADED) {
    const out = (fn(input).formatted ?? "").toLowerCase();
    for (const secret of SECRETS) {
      if (out.includes(secret.toLowerCase())) {
        failures.push(`${name} LEAKED ${secret} into its output`);
        leaked += 1;
      }
    }
  }
}
same("no generator emits a supplied credential", leaked, 0);

// And every one says so, so the absence is explained rather than looking like
// an omission the reader should fix.
for (const [name, fn] of ALL) {
  ok(`${name} carries the no-secrets note`, has(fn("role: cache\nlibrary: redis-py\ntopology: standalone"), "REDIS-GEN-SECRET"));
}

// --- 2. quoting -------------------------------------------------------------

same("an empty value is quoted", emitConf([{ key: "save", value: "" }]).trim(), 'save ""');
same("a value with spaces is quoted", emitConf([{ key: "save", value: "900 1" }]).trim(), 'save "900 1"');
same("a plain value is not", emitConf([{ key: "port", value: "6379" }]).trim(), "port 6379");
ok("a comment is emitted above its directive", emitConf([{ key: "port", value: "1", comment: "why" }]).startsWith("# why\nport 1"));
ok("a disabled line is commented out", emitConf([{ key: "requirepass", value: "X", disabled: true }]).trim().startsWith("# requirepass"));

// The cache path emits `save ""`, and it must be quoted or Redis will not start.
const cacheConf = generateRedisConf("role: cache").formatted ?? "";
ok("a cache disables snapshots with a QUOTED empty value", cacheConf.includes('save ""'));
ok("and never emits a bare save", !/^save\s*$/m.test(cacheConf));

// --- 3. the output parses back ----------------------------------------------
//
// Fed through the real redis.conf parser. A generator that emits something the
// validator on this same site rejects would be embarrassing and is easy to do.
const CONF_GENERATORS: Array<[string, (i: string) => AnalysisResult, string]> = [
  ["conf cache", generateRedisConf, "role: cache\nmaxmemory: 4gb"],
  ["conf store", generateRedisConf, "role: datastore\nmaxmemory: 8gb"],
  ["maxmemory", generateMaxmemory, "machine-memory: 16gb"],
  ["persistence balanced", generatePersistence, "durability: balanced"],
  ["persistence none", generatePersistence, "durability: none"],
  ["tls", generateTls, "tls-port: 6379"],
  ["sentinel", generateSentinel, "sentinels: 3"],
  ["cluster", generateCluster, "primaries: 3"],
];
let unparseable = 0;
for (const [name, fn, input] of CONF_GENERATORS) {
  const parsed = parseRedisConf(fn(input).formatted ?? "");
  if (parsed.errors.length > 0) {
    failures.push(`${name} emitted config the parser rejects: ${parsed.errors[0].message}`);
    unparseable += 1;
  }
  if (parsed.directives.length === 0) {
    failures.push(`${name} emitted no directives at all`);
    unparseable += 1;
  }
}
same("every generated redis.conf parses back cleanly", unparseable, 0);

// A generated cache config must also pass this site's own linter shape: the
// policy it emits has to be one Redis accepts.
const policy = parseRedisConf(generateRedisConf("role: cache").formatted ?? "").map.get("maxmemory-policy");
ok("the cache policy is a real one", policy?.args[0] === "allkeys-lru");
const storePolicy = parseRedisConf(generateRedisConf("role: datastore").formatted ?? "").map.get("maxmemory-policy");
ok("the datastore policy is noeviction", storePolicy?.args[0] === "noeviction");

// --- 4. the traps fire on the right shape, and only then --------------------

ok("0.0.0.0 is critical", generateRedisConf("bind: 0.0.0.0").findings.some((f) => f.id === "REDIS-GEN-BIND" && f.severity === "critical"));
ok("a loopback bind is not flagged", !has(generateRedisConf("bind: 127.0.0.1"), "REDIS-GEN-BIND"));
ok("an invalid policy is caught", has(generateRedisConf("maxmemory-policy: allkeys-mru"), "REDIS-GEN-POLICY"));
ok("a valid one is not", !has(generateRedisConf("maxmemory-policy: allkeys-lfu"), "REDIS-GEN-POLICY"));
ok("a cache with noeviction is flagged", has(generateRedisConf("role: cache\nmaxmemory-policy: noeviction"), "REDIS-GEN-NOEVICT"));
ok("a datastore with noeviction is not", !has(generateRedisConf("role: datastore\nmaxmemory-policy: noeviction"), "REDIS-GEN-NOEVICT"));
ok("a datastore without AOF is flagged", has(generateRedisConf("role: datastore\nappendonly: no"), "REDIS-GEN-NOAOF"));
ok("a cache without AOF is not", !has(generateRedisConf("role: cache\nappendonly: no"), "REDIS-GEN-NOAOF"));

ok("volatile with the allkeys alternative is flagged", has(generateMaxmemory("maxmemory-policy: volatile-lru"), "REDIS-GEN-VOLATILE"));
ok("allkeys is not", !has(generateMaxmemory("maxmemory-policy: allkeys-lru"), "REDIS-GEN-VOLATILE"));
ok("headroom is always explained", has(generateMaxmemory("machine-memory: 8gb"), "REDIS-GEN-HEADROOM"));

// maxmemory must be BELOW the machine size, which is the whole point of the
// tool. Both paths are checked: the explicit fraction AND the default. Testing
// only the explicit one leaves the default free to be 1.0, which is exactly the
// bug this tool exists to prevent, and a mutant proved it survived that way.
const limitFor = (input: string) => /maxmemory (\S+)/.exec(generateMaxmemory(input).formatted ?? "")?.[1] ?? "";
same("an explicit fraction is applied", limitFor("machine-memory: 10gb\nusable-fraction: 0.65"), "7gb");
same("an explicit half is applied", limitFor("machine-memory: 10gb\nusable-fraction: 0.5"), "5gb");
const defaulted = limitFor("machine-memory: 10gb");
ok(`the DEFAULT fraction leaves headroom too (got ${defaulted})`, /^[5-8]gb$/.test(defaulted));
same("the default is never the whole machine", defaulted === "10gb", false);

ok("fsync always is questioned", has(generatePersistence("durability: strict"), "REDIS-GEN-FSYNC-ALWAYS"));
ok("everysec is not", !has(generatePersistence("durability: balanced"), "REDIS-GEN-FSYNC-ALWAYS"));
// And the emitted value must actually match the mode. Asserting only that the
// warning fires lets the generator warn about a setting it did not emit.
const fsync = (mode: string) => /appendfsync (\S+)/.exec(generatePersistence(`durability: ${mode}`).formatted ?? "")?.[1];
same("strict emits appendfsync always", fsync("strict"), "always");
same("balanced emits appendfsync everysec", fsync("balanced"), "everysec");
ok("no persistence is flagged", has(generatePersistence("durability: none"), "REDIS-GEN-NONE"));
ok("the fork is always mentioned", has(generatePersistence("durability: balanced"), "REDIS-GEN-FORK"));

// The Lua generator. The assertion that matters is that NO key name is ever
// written into a script body: Redis Cluster routes a script by KEYS alone, so
// a hardcoded key works on one instance and breaks the day the data is sharded.
let hardcoded = 0;
for (const op of ["compare-and-delete", "conditional-set", "atomic-counter", "pop-and-push"]) {
  const body = generateLuaScript(`operation: ${op}`).formatted ?? "";
  const code = body.split(String.fromCharCode(10)).filter((l) => !l.startsWith("--")).join(String.fromCharCode(10));
  // Every redis.call must take KEYS[n] as its key argument, never a literal.
  for (const call of code.match(/redis\.call\('[A-Z]+',\s*([^,)]+)/g) ?? []) {
    const arg = call.split(",").slice(1).join(",").trim();
    if (!arg.startsWith("KEYS[")) { failures.push(`${op} passes a non-KEYS key to redis.call: ${arg}`); hardcoded += 1; }
  }
}
same("no Lua template hardcodes a key name", hardcoded, 0);

// Every template must declare its keys and arguments, because the key COUNT is
// what EVALSHA takes and getting it wrong is silent: extra names land in ARGV.
for (const op of ["compare-and-delete", "conditional-set", "atomic-counter", "pop-and-push"]) {
  const r = generateLuaScript(`operation: ${op}`);
  const body = r.formatted ?? "";
  const declared = (body.match(/KEYS\[(\d+)\]  /g) ?? []).length;
  const used = new Set((body.match(/KEYS\[(\d+)\]/g) ?? []).map((m) => m));
  ok(`${op} declares every key it uses`, declared === used.size && declared > 0);
  ok(`${op} states the key count in the EVALSHA line`, new RegExp(`EVALSHA <sha> ${declared}\\b`).test(body));
}

ok("the no-rollback trap is always stated", has(generateLuaScript("operation: atomic-counter"), "REDIS-GEN-LUA-NOROLLBACK"));
ok("the KEYS routing trap is always stated", has(generateLuaScript("operation: pop-and-push"), "REDIS-GEN-LUA-KEYS"));
ok("the blocking trap is always stated", has(generateLuaScript("operation: conditional-set"), "REDIS-GEN-LUA-BLOCKING"));
ok("NOSCRIPT is always stated", has(generateLuaScript("operation: compare-and-delete"), "REDIS-GEN-LUA-NOSCRIPT"));
// The TTL caveat belongs only on the template that sets one.
ok("the TTL caveat is on the counter", has(generateLuaScript("operation: atomic-counter"), "REDIS-GEN-LUA-TTL"));
// And the script must actually do what the caveat claims. Warning about the
// sliding window while emitting a script that slides is worse than silence: a
// mutation that changed the guard to `>= 1` left every assertion above green
// while the generated limiter stopped enforcing its own window.
{
  const counter = generateLuaScript("operation: atomic-counter").formatted ?? "";
  const guard = /if value ([=><]+) 1 then\n\s*(?:--[^\n]*\n\s*)*redis\.call\('EXPIRE'/.exec(counter);
  ok("EXPIRE is guarded on the FIRST write only", guard?.[1] === "==");
  ok("and there is exactly one EXPIRE in the script", (counter.match(/redis\.call\('EXPIRE'/g) ?? []).length === 1);
}
ok("and not on the others", !has(generateLuaScript("operation: compare-and-delete"), "REDIS-GEN-LUA-TTL"));
ok("an unknown operation fails rather than guessing", !generateLuaScript("operation: transfer-funds").verdict.ok);

ok("the plaintext port trap is always explained", has(generateTls("tls-port: 6379"), "REDIS-GEN-TLS-PORT"));
ok("keeping plaintext open is flagged", has(generateTls("allow-plaintext: yes"), "REDIS-GEN-TLS-BOTH"));
ok("closing it is not", !has(generateTls("allow-plaintext: no"), "REDIS-GEN-TLS-BOTH"));
// `port 0` is what actually closes the plaintext listener.
ok("port 0 is emitted when plaintext is closed", (generateTls("allow-plaintext: no").formatted ?? "").includes("port 0"));
ok("and not when it is kept", !(generateTls("allow-plaintext: yes").formatted ?? "").includes("\nport 0"));

ok("two sentinels is critical", generateSentinel("sentinels: 2").findings.some((f) => f.id === "REDIS-GEN-SENTINEL-TOOFEW" && f.severity === "critical"));
ok("three is not", !has(generateSentinel("sentinels: 3"), "REDIS-GEN-SENTINEL-TOOFEW"));
ok("an even count is flagged", has(generateSentinel("sentinels: 4"), "REDIS-GEN-SENTINEL-EVEN"));
ok("an odd one is not", !has(generateSentinel("sentinels: 5"), "REDIS-GEN-SENTINEL-EVEN"));
ok("the majority rule is always explained", has(generateSentinel("sentinels: 3"), "REDIS-GEN-SENTINEL-MAJORITY"));

ok("under three primaries is critical", generateCluster("primaries: 2").findings.some((f) => f.id === "REDIS-GEN-CLUSTER-MIN" && f.severity === "critical"));
ok("three is not", !has(generateCluster("primaries: 3"), "REDIS-GEN-CLUSTER-MIN"));
ok("no replicas is critical", generateCluster("primaries: 3\nreplicas-per-primary: 0").findings.some((f) => f.id === "REDIS-GEN-CLUSTER-NOREPLICA" && f.severity === "critical"));
ok("one replica is not", !has(generateCluster("primaries: 3\nreplicas-per-primary: 1"), "REDIS-GEN-CLUSTER-NOREPLICA"));
// The bus port is the client port plus 10000, and it is a separate firewall rule.
ok("the bus port is named correctly", (generateCluster("port: 6379").findings.find((f) => f.id === "REDIS-GEN-CLUSTER-BUS")?.title ?? "").includes("16379"));
ok("and follows a custom port", (generateCluster("port: 7000").findings.find((f) => f.id === "REDIS-GEN-CLUSTER-BUS")?.title ?? "").includes("17000"));

// Compose must bind to loopback, not to every interface, in EVERY topology.
// Checking one branch let a mutant flip the other, because docker publishes to
// 0.0.0.0 by default and that bypasses the host firewall on many setups.
let exposed = 0;
for (const topology of ["standalone", "sentinel", "cluster", "junk", ""]) {
  const text = generateCompose(`topology: ${topology}`).formatted ?? "";
  for (const line of text.split("\n")) {
    if (!/ports:/.test(line)) continue;
    if (!line.includes("127.0.0.1:")) { failures.push(`compose "${topology}" publishes to every interface: ${line.trim()}`); exposed += 1; }
  }
}
same("no topology publishes a port to every interface", exposed, 0);

// The ADVICE has to be safe too, not only the config. A mutation that flipped
// the address inside a finding's fix text survived every check above: the
// generated file stayed correct while the page told the reader to publish
// Redis to every interface, which is worse than emitting it, because the reader
// applies it somewhere this tool never sees.
let badAdvice = 0;
for (const [name, fn] of ALL) {
  for (const input of ["topology: standalone", "role: cache", "library: redis-py", "sentinels: 3", "primaries: 3"]) {
    for (const finding of fn(input).findings) {
      if (/(?:bind|publish|listen)[^.]{0,40}0\.0\.0\.0/i.test(finding.fix)) {
        failures.push(`${name}/${finding.id} recommends 0.0.0.0 in its fix text`);
        badAdvice += 1;
      }
    }
  }
}
same("no finding recommends binding to every interface", badAdvice, 0);

const compose = generateCompose("topology: standalone").formatted ?? "";
// The SERVICE must mount the named volume. Asserting only that a `volumes:`
// key exists passes while the service mounts a tmpfs, which is data loss.
ok("the service mounts the named volume", /volumes:\s*\["redis-data:\/data"\]/.test(compose));
ok("and the volume is declared", /^volumes:$/m.test(compose) && /^ {2}redis-data:$/m.test(compose));
ok("nothing is mounted on a tmpfs", !compose.includes("tmpfs"));
ok("compose has a healthcheck", compose.includes("healthcheck:"));
// The sentinel topology runs three sentinels, because two cannot form a majority.
const composeSentinel = generateCompose("topology: sentinel").formatted ?? "";
same("sentinel compose runs three sentinels", (composeSentinel.match(/^ {2}sentinel-\d:/gm) ?? []).length, 3);

// Each client library gets its own snippet, and an unknown one fails loudly.
for (const lib of ["redis-py", "ioredis", "lettuce", "go-redis"]) {
  const r = generateClientConfig(`library: ${lib}`);
  ok(`${lib} produces a snippet`, r.verdict.ok && (r.formatted ?? "").length > 100);
  ok(`${lib} reads the password from the environment`, /env|getenv|process\.env|System\.getenv/i.test(r.formatted ?? ""));
}
ok("an unknown library fails rather than guessing", !generateClientConfig("library: jedis").verdict.ok);
ok("no TLS is flagged", has(generateClientConfig("library: redis-py\ntls: no"), "REDIS-GEN-CLIENT-PLAINTEXT"));
ok("TLS is not", !has(generateClientConfig("library: redis-py\ntls: yes"), "REDIS-GEN-CLIENT-PLAINTEXT"));
ok("timeouts are always raised", has(generateClientConfig("library: ioredis"), "REDIS-GEN-CLIENT-TIMEOUT"));

// --- 5. hostile input -------------------------------------------------------

const NUL = String.fromCharCode(0);
const HOSTILE = [
  "", "   ", "\n\n", "#comment", NUL, "role:", ": x", "role: é",
  "maxmemory: -1", "maxmemory: abc", "primaries: 0", "sentinels: 0", "sentinels: -3",
  "machine-memory: 0", "pool-size: 999999", "x".repeat(40_000),
  "role: cache\n".repeat(3000), "library: <script>", "username: '; DROP TABLE",
  "key-pattern: \"", `operation: ${NUL}`, "master-host: ../../etc/passwd",
];
let survived = 0;
for (const input of HOSTILE) {
  try {
    for (const [, fn] of ALL) {
      const r = fn(input);
      if (typeof r.verdict.title !== "string" || r.verdict.title === "") throw new Error("no verdict title");
      for (const f of r.findings) {
        if (typeof f.detail !== "string" || f.detail === "") throw new Error(`empty detail on ${f.id}`);
      }
    }
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw on ${JSON.stringify(input).slice(0, 40)}\n       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);

// Nothing may render NaN or undefined into a config file somebody will apply.
let junk = 0;
for (const input of ["maxmemory: abc", "machine-memory: 0", "primaries: 0", "sentinels: 0", "pool-size: x"]) {
  for (const [name, fn] of ALL) {
    const r = fn(input);
    const text = r.verdict.title + r.verdict.detail + (r.formatted ?? "");
    if (/NaN|Infinity|undefined/.test(text)) { failures.push(`${name} rendered junk for "${input}"`); junk += 1; }
  }
}
same("no NaN, Infinity or undefined reaches a generated file", junk, 0);

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} redis generator checks passed`
    : `${pass}/${pass + failures.length} redis generator checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
