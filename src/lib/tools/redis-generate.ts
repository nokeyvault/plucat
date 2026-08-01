// The Redis config generators.
//
// Ten of the twelve emit a config file, and they share one emitter because the
// alternative is ten copies of the same quoting and comment logic drifting
// apart. `redis-conf.ts` already carries the directive metadata and the
// eviction policy table, and `redis-acl.ts` already carries the rule model, so
// four of these are emitters over engine code that is already tested.
//
// The house rule for every generator here: NO CREDENTIAL IS EVER WRITTEN INTO
// THE OUTPUT. A generator that helpfully fills in `requirepass hunter2`
// produces a file somebody commits. Where a secret belongs, the output carries
// a placeholder and the page says where the real value should come from.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { EVICTION_POLICIES } from "./redis-conf";
import { parseAclRules, auditAcl, ACL_CATEGORIES } from "./redis-acl";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";
import { formGeneratorFor } from "./spec-form";

// --- the shared emitter -----------------------------------------------------

export interface ConfLine {
  /** A directive and its value, or a bare comment when `comment` is set alone. */
  key?: string;
  value?: string;
  /** Explanation written above the line. */
  comment?: string;
  /** Emitted commented out, for something the reader must decide. */
  disabled?: boolean;
}

/**
 * Render config lines with their comments.
 *
 * Values are quoted when they contain whitespace or are empty, because
 * `save ""` is the documented way to disable snapshotting and an unquoted empty
 * value is a parse error rather than a no-op.
 */
export function emitConf(lines: ConfLine[]): string {
  const out: string[] = [];
  for (const line of lines) {
    if (line.comment !== undefined) {
      for (const part of line.comment.split("\n")) out.push(`# ${part}`);
    }
    if (line.key === undefined) {
      out.push("");
      continue;
    }
    const raw = line.value ?? "";
    const value = raw === "" || /\s/.test(raw) ? `"${raw}"` : raw;
    out.push(`${line.disabled === true ? "# " : ""}${line.key} ${value}`.trimEnd());
    out.push("");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

const num = (p: Map<string, string>, k: string, d: number): number => {
  const raw = p.get(k);
  if (raw === undefined) return d;
  const m = /^(\d+(?:\.\d+)?)\s*([kmgt]i?b?)?$/i.exec(raw.replace(/[_,\s]/g, ""));
  if (m === null) return d;
  const scale: Record<string, number> = {
    "": 1, k: 1000, kb: 1024, m: 1e6, mb: 1024 ** 2, g: 1e9, gb: 1024 ** 3,
  };
  return Number(m[1]) * (scale[(m[2] ?? "").toLowerCase()] ?? 1);
};
const str = (p: Map<string, string>, k: string, d: string): string => p.get(k) ?? d;
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const raw = p.get(k);
  return raw === undefined ? d : /^(yes|true|1|on)$/i.test(raw.trim());
};

const ok = (title: string, detail: string): AnalysisResult["verdict"] => ({ ok: true, title, detail });
const bad = (title: string, detail: string): AnalysisResult["verdict"] => ({ ok: false, title, detail });
const f = (
  id: string, severity: Severity, title: string, resource: string, detail: string, fix: string,
): Finding => ({ id, severity, lens: "security", title, resource, detail, fix });

/** Every generator carries this. It is the one that stops a leak. */
const NO_SECRETS = f(
  "REDIS-GEN-SECRET",
  "high",
  "No credential is written into this output, deliberately",
  "generated file",
  "Anywhere a password belongs, the output carries a placeholder. A generator that fills in a real value produces a file somebody commits, and the credential outlives every rotation policy.",
  "Supply the value at runtime: an environment variable read by your entrypoint, a Kubernetes Secret, or a config provider. Never the file in the repository.",
);

const bytes = (n: number): string =>
  n >= 1024 ** 3 ? `${Math.round(n / 1024 ** 3)}gb`
  : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)}mb`
  : `${Math.round(n / 1024)}kb`;

const result = (
  verdict: AnalysisResult["verdict"],
  findings: Finding[],
  formatted: string,
  label: string,
): AnalysisResult => ({ verdict, findings, formatted, formattedLabel: label, formattedApply: false });

const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to generate", what),
  findings: [],
});

// --- 1. redis.conf ----------------------------------------------------------

export function generateRedisConf(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Describe the instance: role, memory, persistence.");
  const p = parseParams(input);
  const role = str(p, "role", "cache").toLowerCase();
  const maxmemory = num(p, "maxmemory", 2 * 1024 ** 3);
  const port = num(p, "port", 6379);
  const bind = str(p, "bind", "127.0.0.1");
  const isCache = role === "cache";
  const policy = str(p, "maxmemory-policy", isCache ? "allkeys-lru" : "noeviction");
  const aof = yes(p, "appendonly", !isCache);

  const findings: Finding[] = [NO_SECRETS];

  if (EVICTION_POLICIES[policy] === undefined) {
    findings.unshift(
      f("REDIS-GEN-POLICY", "critical", `"${policy}" is not an eviction policy`, "maxmemory-policy",
        `Redis accepts only: ${Object.keys(EVICTION_POLICIES).join(", ")}. An invalid value stops the server starting.`,
        "Use allkeys-lru for a cache or noeviction for a datastore."),
    );
  }
  if (bind === "0.0.0.0") {
    findings.unshift(
      f("REDIS-GEN-BIND", "critical", "Binding to 0.0.0.0 exposes every interface", "bind",
        "Combined with no password this is remote code execution, not merely a data leak: CONFIG SET dir plus SAVE writes a file anywhere Redis can write.",
        "Bind to the specific private address the application uses, and set a password regardless."),
    );
  }
  if (isCache && policy === "noeviction") {
    findings.push(
      f("REDIS-GEN-NOEVICT", "high", "A cache with noeviction refuses writes at the limit", "maxmemory-policy",
        "noeviction is the Redis default, so it arrives by omission rather than by choice. Reads keep working while every write fails with OOM.",
        "allkeys-lru or allkeys-lfu for a cache."),
    );
  }
  if (!isCache && !aof) {
    findings.push(
      f("REDIS-GEN-NOAOF", "high", "A datastore with no AOF loses writes on restart", "appendonly",
        "RDB snapshots are point-in-time, so everything written since the last one is gone. For a cache that is fine and for a datastore it is data loss.",
        "appendonly yes with appendfsync everysec, which loses at most one second."),
    );
  }

  const lines: ConfLine[] = [
    { comment: `Generated by cloudopstoolkit.com for a ${role}.\nNo credential is present: see the notes below the output.` },
    { key: "bind", value: bind, comment: "Interfaces to listen on. Not settable at runtime." },
    { key: "port", value: String(port) },
    { key: "protected-mode", value: "yes", comment: "Refuses outside connections while there is no password. Leave it on." },
    { key: "requirepass", value: "CHANGE_ME", disabled: true, comment: "Supply at runtime. Uncomment ONLY if you are injecting the real value here." },
    { comment: "--- memory ---" },
    { key: "maxmemory", value: bytes(maxmemory), comment: "Roughly 60 to 70 percent of the machine. Replication buffers, client\nbuffers and the fork a BGSAVE performs all live outside this limit." },
    { key: "maxmemory-policy", value: policy, comment: EVICTION_POLICIES[policy] ?? "Unrecognised policy." },
    { key: "maxmemory-samples", value: "10", comment: "LRU and LFU are approximate: Redis samples this many keys and evicts the\nbest of the sample. 5 is the default; 10 is more accurate and costs CPU." },
    { comment: "--- persistence ---" },
    ...(aof
      ? [
          { key: "appendonly", value: "yes" } as ConfLine,
          { key: "appendfsync", value: "everysec", comment: "always costs roughly an order of magnitude in throughput.\nno leaves it to the kernel. everysec loses at most one second." },
        ]
      : [
          { key: "appendonly", value: "no" } as ConfLine,
          { key: "save", value: "", comment: "Snapshots disabled. A restart loses everything, which is the correct\nchoice for a cache and data loss for anything else." },
        ]),
    { key: "stop-writes-on-bgsave-error", value: "yes", comment: "Makes a failed save loud. Turning it off means a full disk produces no\nsymptom until the moment you need the snapshot." },
    { comment: "--- operational ---" },
    { key: "timeout", value: "0", comment: "0 disables the idle timeout. Pooled clients hold idle connections by\ndesign and closing them produces reconnect churn." },
    { key: "tcp-keepalive", value: "300" },
    { key: "slowlog-log-slower-than", value: "10000", comment: "Microseconds. Lower it while hunting something specific." },
    { key: "slowlog-max-len", value: "512", comment: "128 by default, which on a busy instance is seconds of history." },
  ];

  return result(
    ok(`A redis.conf for a ${role}`, `maxmemory ${bytes(maxmemory)} with ${policy}, ${aof ? "AOF on" : "snapshots disabled"}. No credential in the output.`),
    findings,
    emitConf(lines),
    "redis.conf",
  );
}

// --- 2. ACL SETUSER ---------------------------------------------------------

export function generateAcl(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Name the user and what it needs: username, key pattern, access.");
  const p = parseParams(input);
  const user = str(p, "username", "app");
  const keys = str(p, "key-pattern", "app:*");
  const channels = str(p, "channel-pattern", "");
  const access = str(p, "access", "readwrite").toLowerCase();

  // Order is everything: grant first, subtract after. `-@dangerous +@all` is
  // a superuser and reads like the opposite.
  const commands =
    access === "read" ? "+@read +@keyspace +@connection"
    : access === "admin" ? "+@all -@dangerous"
    : "+@read +@write +@keyspace +@connection";

  const rule = [
    `ACL SETUSER ${user}`,
    "on",
    "#REPLACE_WITH_SHA256_OF_PASSWORD",
    `~${keys}`,
    channels === "" ? "resetchannels" : `&${channels}`,
    commands,
  ].join(" ");

  const parsed = parseAclRules(`user ${user} on ~${keys} ${commands}`);
  const findings: Finding[] = [
    NO_SECRETS,
    f("REDIS-GEN-ACL-HASH", "high", "The password is a SHA-256 hash, not clear text", "#hash",
      "The > form takes clear text, which then lives in the config file, in shell history and in any log that captured the command. The # form never exposes it.",
      "Produce the hash with: echo -n 'yourpassword' | sha256sum . ACL GETUSER shows existing hashes so you can convert without the original."),
    f("REDIS-GEN-ACL-ORDER", "info", "Grants come before revocations, deliberately", "rule order",
      "ACL rules apply strictly left to right, so +@all -@dangerous is restrictive and -@dangerous +@all grants everything. Nothing warns about the second form and ACL GETUSER shows the result rather than the mistake.",
      "Keep this order if you edit the rule."),
    ...auditAcl(parsed, rule).map((a) =>
      f(a.id, a.severity, a.title, user, a.detail, a.fix)),
  ];

  const body = [
    `# Generated by cloudopstoolkit.com. The password is a placeholder.`,
    `#`,
    `# Categories used, and what each covers:`,
    ...commands.split(" ").filter((c) => c.startsWith("+@") || c.startsWith("-@")).map((c) => {
      const cat = c.slice(2);
      return `#   ${c.padEnd(14)} ${ACL_CATEGORIES[cat] ?? "unrecognised category"}`;
    }),
    ``,
    rule,
    ``,
    `# As a redis.conf line instead:`,
    `user ${user} on #REPLACE_WITH_SHA256_OF_PASSWORD ~${keys} ${channels === "" ? "resetchannels" : `&${channels}`} ${commands}`,
  ].join("\n");

  return result(
    ok(`An ACL for ${user}`, `${access} access to ${keys}, with the password as a hash placeholder.`),
    findings,
    body,
    "ACL SETUSER",
  );
}

// --- 3. maxmemory -----------------------------------------------------------

export function generateMaxmemory(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the machine memory and what the instance is for.");
  const p = parseParams(input);
  const machine = num(p, "machine-memory", 8 * 1024 ** 3);
  const role = str(p, "role", "cache").toLowerCase();
  const fraction = num(p, "usable-fraction", 0.65);
  const limit = Math.round(machine * fraction);
  const policy = str(p, "maxmemory-policy", role === "cache" ? "allkeys-lru" : "noeviction");

  const findings: Finding[] = [
    f("REDIS-GEN-HEADROOM", "high", `maxmemory is ${Math.round(fraction * 100)}% of the machine, not all of it`, "headroom",
      "Replication buffers, client output buffers, the AOF rewrite buffer and the copy-on-write during a BGSAVE all sit OUTSIDE maxmemory. An instance set to the full machine size is OOM killed during a save.",
      "Keep 30 to 40 percent free. On a write-heavy instance the fork alone can approach a second copy of the dataset."),
    f("REDIS-GEN-CONTAINER", "medium", "A container limit equal to maxmemory will be hit", "container limits",
      "The same overheads mean resident size is reliably larger than maxmemory. A memory limit set to the same number kills the container.",
      `Set the container limit to about ${bytes(machine)} and maxmemory to ${bytes(limit)}.`),
    NO_SECRETS,
  ];
  if (policy.startsWith("volatile-")) {
    findings.unshift(
      f("REDIS-GEN-VOLATILE", "high", `${policy} can only evict keys that have a TTL`, "maxmemory-policy",
        "If nothing has a TTL there is nothing eligible, and this behaves exactly like noeviction: writes fail at the limit.",
        "Confirm keys actually get a TTL, or use the allkeys- variant."),
    );
  }

  return result(
    ok(`maxmemory ${bytes(limit)} on a ${bytes(machine)} machine`, `${policy}, with ${bytes(machine - limit)} left for buffers and the fork.`),
    findings,
    emitConf([
      { comment: `Generated by cloudopstoolkit.com for a ${bytes(machine)} machine.` },
      { key: "maxmemory", value: bytes(limit), comment: `${Math.round(fraction * 100)} percent of the machine. The rest is for replication and\nclient buffers and the copy-on-write during a save.` },
      { key: "maxmemory-policy", value: policy, comment: EVICTION_POLICIES[policy] ?? "Unrecognised policy." },
      { key: "maxmemory-samples", value: "10" },
      { key: "maxmemory-clients", value: "5%", comment: "Redis 7 only. Caps the total client output buffer memory, which is one\nof the things that lives outside maxmemory." },
    ]),
    "redis.conf fragment",
  );
}

// --- 4. persistence ---------------------------------------------------------

export function generatePersistence(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Say what you can afford to lose: durability, and the role.");
  const p = parseParams(input);
  const mode = str(p, "durability", "balanced").toLowerCase();
  const both = mode === "strict" || mode === "balanced";

  const findings: Finding[] = [
    f("REDIS-GEN-FORK", "critical", "Both RDB and AOF rewrite fork the process", "memory",
      "Copy-on-write means the extra MEMORY needed is proportional to what is written during the save, not to the dataset. On a write-heavy instance it approaches a full second copy, and this is the most common cause of a Redis instance being OOM killed.",
      "Size the machine for the fork, not only for the dataset."),
    f("REDIS-GEN-PEAK-DISK", "high", "A rewrite needs the old and new AOF at once", "disk",
      "Peak disk is roughly the dataset plus the RDB plus two AOF copies, not the dataset alone.",
      "Provision for the peak. A full disk during a rewrite stops writes with MISCONF."),
    NO_SECRETS,
  ];
  if (mode === "none") {
    findings.unshift(
      f("REDIS-GEN-NONE", "high", "Persistence is off, so a restart loses everything", "durability",
        "This is the correct choice for a pure cache and data loss for anything else. It is worth stating in a comment so the next reader knows it was deliberate.",
        "If any of the data cannot be rebuilt from elsewhere, choose balanced."),
    );
  }
  if (mode === "strict") {
    findings.unshift(
      f("REDIS-GEN-FSYNC-ALWAYS", "medium", "appendfsync always costs roughly an order of magnitude", "appendfsync",
        "Every write waits for an fsync. It is the strongest durability Redis offers and it is rarely what people meant to choose.",
        "everysec loses at most one second of writes and is the default for that reason."),
    );
  }

  const lines: ConfLine[] =
    mode === "none"
      ? [
          { comment: "Generated by cloudopstoolkit.com. Persistence is OFF: a restart loses\neverything. Correct for a pure cache, data loss for anything else." },
          { key: "appendonly", value: "no" },
          { key: "save", value: "", comment: "An empty value disables snapshotting. It must be quoted." },
        ]
      : [
          { comment: `Generated by cloudopstoolkit.com for ${mode} durability.` },
          { key: "appendonly", value: "yes", comment: "The AOF is the recovery path. RDB below is for fast restarts and backups." },
          { key: "appendfsync", value: mode === "strict" ? "always" : "everysec", comment: mode === "strict" ? "Every write waits for an fsync. Slow, and the strongest Redis offers." : "Loses at most one second of writes. The right default." },
          { key: "auto-aof-rewrite-percentage", value: "100", comment: "Rewrite when the file has doubled since the last one. The interval\ntherefore depends on the write rate, not on the clock." },
          { key: "auto-aof-rewrite-min-size", value: "64mb" },
          { key: "aof-use-rdb-preamble", value: "yes", comment: "The rewritten AOF starts with an RDB snapshot, which makes it much\nsmaller and much faster to load." },
          ...(both ? [{ key: "save", value: "900 1", comment: "RDB alongside the AOF. Snapshots are what you copy off the box; the\nAOF is what you recover from." } as ConfLine] : []),
          { key: "stop-writes-on-bgsave-error", value: "yes" },
          { key: "dir", value: "/var/lib/redis", comment: "Both files land here. It must have room for the peak described above." },
        ];

  return result(
    ok(`${mode} durability`, both ? "AOF for recovery, RDB for backups and fast restarts." : "Nothing is written to disk."),
    findings,
    emitConf(lines),
    "redis.conf fragment",
  );
}

// --- 5. Lua scripts ---------------------------------------------------------
//
// The scripts here are short on purpose. Lua in Redis runs on the same single
// thread that serves every other client and it runs to completion with nothing
// interleaved, so a script is a stop-the-world section. That property is what
// makes it atomic and it is also what makes a long one an outage.

const LUA_TEMPLATES: Record<string, { title: string; body: string; keys: string[]; argv: string[] }> = {
  "compare-and-delete": {
    title: "Delete a key only if it still holds the value you expect",
    keys: ["the key to delete"],
    argv: ["the value it must still hold"],
    body: [
      "-- Returns 1 if the key was deleted, 0 if the value had changed.",
      "-- The comparison and the delete happen with nothing interleaved, which is",
      "-- the whole reason this is a script rather than a GET followed by a DEL.",
      "if redis.call('GET', KEYS[1]) == ARGV[1] then",
      "  return redis.call('DEL', KEYS[1])",
      "else",
      "  return 0",
      "end",
    ].join("\n"),
  },
  "conditional-set": {
    title: "Set a key only when the current value is lower",
    keys: ["the key"],
    argv: ["the candidate value"],
    body: [
      "-- Useful for a high-water mark that several writers race on.",
      "local current = redis.call('GET', KEYS[1])",
      "if current == false or tonumber(ARGV[1]) < tonumber(current) then",
      "  redis.call('SET', KEYS[1], ARGV[1])",
      "  return 1",
      "end",
      "return 0",
    ].join("\n"),
  },
  "atomic-counter": {
    title: "Increment with a ceiling, refusing rather than exceeding it",
    keys: ["the counter key"],
    argv: ["the maximum", "the TTL in seconds"],
    body: [
      "-- INCR alone cannot refuse. Checking first and then incrementing is a race.",
      "local value = tonumber(redis.call('GET', KEYS[1]) or '0')",
      "if value >= tonumber(ARGV[1]) then",
      "  return -1",
      "end",
      "value = redis.call('INCR', KEYS[1])",
      "if value == 1 then",
      "  -- Only the first writer sets the TTL, so the window does not slide",
      "  -- forward every time somebody increments.",
      "  redis.call('EXPIRE', KEYS[1], ARGV[2])",
      "end",
      "return value",
    ].join("\n"),
  },
  "pop-and-push": {
    title: "Move an item between lists and record it, in one step",
    keys: ["the source list", "the destination list"],
    argv: ["the timestamp to record"],
    body: [
      "local item = redis.call('RPOP', KEYS[1])",
      "if item == false then",
      "  return nil",
      "end",
      "redis.call('LPUSH', KEYS[2], item)",
      "return item",
    ].join("\n"),
  },
};

export function generateLuaScript(input: string): AnalysisResult {
  if (input.trim() === "") {
    return empty(`Choose an operation: ${Object.keys(LUA_TEMPLATES).join(", ")}.`);
  }
  const p = parseParams(input);
  const operation = str(p, "operation", "compare-and-delete").toLowerCase();
  const template = LUA_TEMPLATES[operation];

  if (template === undefined) {
    return {
      verdict: bad(`No template for "${operation}"`, `Choose one of: ${Object.keys(LUA_TEMPLATES).join(", ")}.`),
      findings: [],
    };
  }

  const findings: Finding[] = [
    f("REDIS-GEN-LUA-KEYS", "critical", "Every key is passed through KEYS, never written into the script", "KEYS",
      "Redis Cluster routes a script by the keys declared in KEYS. A key built inside the script body, or concatenated from ARGV, is invisible to that routing: the script works perfectly on a single instance and breaks the day the data is sharded, which is the worst possible time to find out.",
      "Keep every key in KEYS. If the key name is dynamic, compute it in the client and pass it in."),
    f("REDIS-GEN-LUA-NOROLLBACK", "critical", "A script that fails partway is NOT rolled back", "atomicity",
      "Scripts are atomic in the sense that nothing else runs during them, NOT in the sense of a transaction. If the third command raises, the first two have already applied and stay applied. There is no rollback in Redis, for scripts or for MULTI.",
      "Do every validation before the first write, so the write section cannot fail halfway."),
    f("REDIS-GEN-LUA-BLOCKING", "high", "The whole server is stopped for the duration of the script", "single thread",
      "Lua runs on the thread that serves every client. A script that loops over a large collection stalls every other connection, and once it passes busy-reply-threshold the only ways out are SCRIPT KILL, which fails if the script has already written, or SHUTDOWN NOSAVE.",
      "Keep scripts to a bounded number of commands. Never iterate an unbounded collection inside one."),
    f("REDIS-GEN-LUA-NOSCRIPT", "medium", "EVALSHA fails with NOSCRIPT after a restart or a failover", "script cache",
      "The script cache is in memory and is not replicated to a promoted replica. Any client that only ever sends EVALSHA breaks at exactly the moment of a restart or a failover.",
      "Handle the NOSCRIPT error by sending the full script once and retrying. Every mature client library does this for you; confirm yours is one of them."),
    NO_SECRETS,
  ];

  if (template.body.includes("EXPIRE")) {
    findings.push(
      f("REDIS-GEN-LUA-TTL", "medium", "The TTL is set only on creation, deliberately", "EXPIRE",
        "Calling EXPIRE on every increment slides the window forward each time, so a key under continuous load never expires and the limit it enforces stops meaning what it says.",
        "Keep the check on the first write. If you want a sliding window, use a sorted set of timestamps instead of a counter."),
    );
  }

  const keyArgs = template.keys.map((_, i) => `<key${i + 1}>`).join(" ");
  const argvArgs = template.argv.map((_, i) => `<arg${i + 1}>`).join(" ");
  const body = [
    `-- ${template.title}`,
    `-- Generated by cloudopstoolkit.com.`,
    `--`,
    ...template.keys.map((d, i) => `--   KEYS[${i + 1}]  ${d}`),
    ...template.argv.map((d, i) => `--   ARGV[${i + 1}]  ${d}`),
    ``,
    template.body,
    ``,
    `-- Load it once, then call it by hash:`,
    `--   redis-cli SCRIPT LOAD "$(cat script.lua)"`,
    `--   redis-cli EVALSHA <sha> ${template.keys.length} ${keyArgs} ${argvArgs}`.trimEnd(),
    `--`,
    `-- The ${template.keys.length} after the sha is the KEY COUNT, and getting it wrong is`,
    `-- silent: the extra names land in ARGV instead and the script reads empty.`,
  ].join("\n") + "\n";

  return result(
    ok(template.title, `${template.keys.length} key${template.keys.length === 1 ? "" : "s"}, ${template.argv.length} argument${template.argv.length === 1 ? "" : "s"}, all keys passed through KEYS.`),
    findings,
    body,
    "script.lua",
  );
}

// --- 6. TLS -----------------------------------------------------------------

export function generateTls(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Say whether clients authenticate with certificates, and the port.");
  const p = parseParams(input);
  const port = num(p, "tls-port", 6379);
  const plainToo = yes(p, "allow-plaintext", false);
  const clientCerts = yes(p, "client-certificates", true);
  const replication = yes(p, "tls-replication", true);

  const findings: Finding[] = [
    f("REDIS-GEN-TLS-PORT", "high", "TLS is a SEPARATE port, and `port 0` is what closes the plaintext one", "port",
      "Setting tls-port does not disable the plaintext port. Leaving port at 6379 means the instance still accepts unencrypted connections on it, which is usually the opposite of the intent.",
      "Set port 0 unless you deliberately need both."),
    f("REDIS-GEN-TLS-EXPIRY", "medium", "These certificates expire on a date nobody diarised", "renewal",
      "Expiry is a cluster-wide authentication outage, and it arrives without warning. Redis reloads certificates on CONFIG SET, so renewal does not require a restart.",
      "Automate renewal and alert well before expiry."),
    NO_SECRETS,
  ];
  if (plainToo) {
    findings.unshift(
      f("REDIS-GEN-TLS-BOTH", "high", "Both plaintext and TLS ports are open", "port",
        "Any client that has not been migrated keeps using plaintext silently, and there is nothing in a successful connection to tell you which it used.",
        "Keep both open only during a migration, and close the plaintext port on a date you have written down."),
    );
  }
  if (!clientCerts) {
    findings.push(
      f("REDIS-GEN-TLS-NOAUTH", "medium", "TLS without client certificates encrypts but does not identify", "tls-auth-clients",
        "Anyone who can reach the port can still connect and authenticate with a password. TLS gives confidentiality, not authentication of the client.",
        "tls-auth-clients yes if the client certificates exist, and use them as the ACL identity."),
    );
  }

  return result(
    ok(`TLS on port ${port}`, `${plainToo ? "Plaintext also open" : "Plaintext port closed"}, client certificates ${clientCerts ? "required" : "not required"}.`),
    findings,
    emitConf([
      { comment: "Generated by cloudopstoolkit.com. No key material is present." },
      { key: "tls-port", value: String(port) },
      { key: "port", value: plainToo ? "6380" : "0", comment: plainToo ? "Plaintext port, open during migration only." : "0 closes the plaintext port. Setting tls-port alone does NOT close it." },
      { key: "tls-cert-file", value: "/etc/redis/tls/redis.crt" },
      { key: "tls-key-file", value: "/etc/redis/tls/redis.key", comment: "Must be readable only by the redis user. Redis refuses to start on a\nworld-readable key." },
      { key: "tls-ca-cert-file", value: "/etc/redis/tls/ca.crt", comment: "The CA that signed the client certificates, not a public bundle." },
      { key: "tls-auth-clients", value: clientCerts ? "yes" : "no" },
      { key: "tls-replication", value: replication ? "yes" : "no", comment: "Replication is a separate connection and is NOT encrypted just because\nclient TLS is on." },
      { key: "tls-cluster", value: replication ? "yes" : "no", comment: "The cluster bus is another separate connection again." },
      { key: "tls-protocols", value: "TLSv1.2 TLSv1.3", comment: "Anything older is broken." },
    ]),
    "redis.conf fragment",
  );
}

// --- 7. Sentinel ------------------------------------------------------------

export function generateSentinel(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the primary's name and address, and the sentinel count.");
  const p = parseParams(input);
  const name = str(p, "master-name", "mymaster");
  const host = str(p, "master-host", "10.0.0.1");
  const port = num(p, "master-port", 6379);
  const sentinels = Math.max(1, num(p, "sentinels", 3));
  const quorum = num(p, "quorum", Math.floor(sentinels / 2) + 1);
  const downAfter = num(p, "down-after-ms", 5000);

  const findings: Finding[] = [
    f("REDIS-GEN-SENTINEL-MAJORITY", "critical", "Failover needs a MAJORITY of sentinels, not just the quorum", "quorum",
      `The quorum decides how many sentinels must agree the primary is down. Actually performing the failover additionally needs a majority of ALL sentinels to be reachable. With ${sentinels} sentinels that majority is ${Math.floor(sentinels / 2) + 1}, so a quorum below it does not make failover easier.`,
      "Run an odd number of sentinels, at least three, spread across failure domains."),
    f("REDIS-GEN-SENTINEL-CLIENT", "high", "Clients must talk to Sentinel, not to the primary's address", "client config",
      "A client configured with the primary's host and port keeps pointing at the old primary after a failover. Sentinel does not proxy; it tells clients where the primary is.",
      "Use the client's Sentinel support: give it the sentinel addresses and the master name."),
    NO_SECRETS,
  ];
  if (sentinels % 2 === 0) {
    findings.unshift(
      f("REDIS-GEN-SENTINEL-EVEN", "high", `${sentinels} sentinels is an even number`, "sentinels",
        "An even count buys no extra fault tolerance over the odd number below it and makes a split vote possible.",
        "Use 3 or 5."),
    );
  }
  if (sentinels < 3) {
    findings.unshift(
      f("REDIS-GEN-SENTINEL-TOOFEW", "critical", "Fewer than three sentinels cannot fail over safely", "sentinels",
        "With two, losing one leaves no majority, so no failover can be authorised.",
        "Three minimum, on three separate hosts."),
    );
  }

  return result(
    ok(`Sentinel for ${name}`, `${sentinels} sentinels, quorum ${quorum}, failover after ${downAfter} ms.`),
    findings,
    emitConf([
      { comment: `Generated by cloudopstoolkit.com. Deploy this on ${sentinels} separate hosts.` },
      { key: "port", value: "26379", comment: "Sentinel's own port, not the primary's." },
      { key: "sentinel monitor", value: `${name} ${host} ${port} ${quorum}`, comment: `Quorum ${quorum} of ${sentinels}: how many sentinels must agree the primary is\ndown. Performing the failover ALSO needs a majority of all sentinels.` },
      { key: "sentinel down-after-milliseconds", value: `${name} ${downAfter}`, comment: "How long unreachable counts as down. Too low and a GC pause triggers a\nfailover; too high and an outage lasts longer than it needs to." },
      { key: "sentinel failover-timeout", value: `${name} 60000` },
      { key: "sentinel parallel-syncs", value: `${name} 1`, comment: "How many replicas resync at once after a promotion. 1 keeps the rest\nserving reads while they wait." },
      { key: "sentinel auth-pass", value: `${name} CHANGE_ME`, disabled: true, comment: "Uncomment and supply at runtime if the primary requires a password." },
    ]),
    "sentinel.conf",
  );
}

// --- 8. cluster -------------------------------------------------------------

export function generateCluster(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Give the node count and the replica count.");
  const p = parseParams(input);
  const primaries = Math.max(1, num(p, "primaries", 3));
  const replicas = num(p, "replicas-per-primary", 1);
  const port = num(p, "port", 6379);
  const requireCoverage = yes(p, "require-full-coverage", true);

  const findings: Finding[] = [
    f("REDIS-GEN-CLUSTER-BUS", "high", `The cluster bus port is ${port + 10000}, and it is a separate firewall rule`, "bus port",
      "Nodes gossip on the client port plus 10000. Opening the client port and not the bus port produces a cluster where every node believes every other node is down, while clients connect to all of them perfectly well.",
      "Open both ports between all nodes."),
    f("REDIS-GEN-CLUSTER-DB0", "medium", "Redis Cluster supports database 0 only", "databases",
      "SELECT on any other index fails. A client with a database in its connection URL cannot work against a cluster.",
      "Drop the database index from every connection string."),
    NO_SECRETS,
  ];
  if (primaries < 3) {
    findings.unshift(
      f("REDIS-GEN-CLUSTER-MIN", "critical", "Redis Cluster needs at least three primaries", "primaries",
        "Failover requires a majority of primaries to agree a node is down, which is impossible below three.",
        "Three primaries minimum, even when one would hold the data. Below that, use a single instance with replicas."),
    );
  }
  if (replicas === 0) {
    findings.unshift(
      f("REDIS-GEN-CLUSTER-NOREPLICA", "critical", "No replicas means detection without failover", "replicas",
        `With cluster-require-full-coverage ${requireCoverage ? "on, which is the default" : "off"}, losing one primary ${requireCoverage ? "stops the WHOLE cluster serving" : "leaves its slots unserved"}.`,
        "One replica per primary is the minimum for a cluster that survives a node loss."),
    );
  }

  return result(
    ok(`${primaries} primaries and ${primaries * replicas} replicas`, `${primaries + primaries * replicas} nodes, about ${Math.floor(16384 / primaries).toLocaleString("en-US")} slots each.`),
    findings,
    emitConf([
      { comment: `Generated by cloudopstoolkit.com. Deploy on ${primaries + primaries * replicas} nodes.\n\nCreate the cluster with:\n  redis-cli --cluster create <node1>:${port} ... --cluster-replicas ${replicas}` },
      { key: "cluster-enabled", value: "yes", comment: "Not settable at runtime." },
      { key: "cluster-config-file", value: "nodes.conf", comment: "Written BY Redis, not by you. Never edit or copy it between nodes: it\ncarries the node's own id and its view of the cluster." },
      { key: "cluster-node-timeout", value: "15000" },
      { key: "cluster-require-full-coverage", value: requireCoverage ? "yes" : "no", comment: requireCoverage ? "The whole cluster stops serving if any slot is unassigned. Favours\nconsistency: a partial answer is worse than an error." : "Serves the slots it has when others are missing. Favours availability." },
      { key: "cluster-allow-replica-migration", value: "yes", comment: "Lets a spare replica move to a primary that has none." },
      { key: "port", value: String(port), comment: `The cluster bus is on ${port + 10000}. Both must be open between nodes.` },
      { key: "appendonly", value: "yes", comment: "Each node persists independently. A node restarting with no data\nrejoins empty and its slots are rebuilt from its primary." },
    ]),
    "redis.conf fragment",
  );
}

// --- 9. Docker Compose ------------------------------------------------------

export function generateCompose(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Say which topology: standalone, sentinel or cluster.");
  const p = parseParams(input);
  const topology = str(p, "topology", "standalone").toLowerCase();
  const version = str(p, "version", "7.4");
  const persist = yes(p, "persistence", true);

  const findings: Finding[] = [
    f("REDIS-GEN-COMPOSE-EPHEMERAL", "high", "Without a named volume the data dies with the container", "volumes",
      "A container filesystem is removed on docker compose down. For a cache that is fine; for anything else it is data loss on a routine command.",
      "Use a named volume, which survives down and is removed only by down -v."),
    f("REDIS-GEN-COMPOSE-EXPOSED", "high", "Publishing 6379 exposes Redis to every interface on the host", "ports",
      "docker publishes to 0.0.0.0 by default and this bypasses the host firewall on many setups. An unauthenticated Redis reachable from a network is remote code execution.",
      "Bind to 127.0.0.1:6379:6379 for local development, and do not publish it at all when only other containers need it."),
    NO_SECRETS,
  ];
  if (topology === "cluster") {
    findings.unshift(
      f("REDIS-GEN-COMPOSE-CLUSTER", "high", "Cluster mode in Compose needs the bus port and a real address", "cluster",
        "Nodes advertise the address they are configured with, so a container's internal IP is what other nodes and clients receive. Without cluster-announce-ip a client outside the compose network gets an unreachable address.",
        "Set cluster-announce-ip and cluster-announce-port, and publish the bus port too."),
    );
  }

  const body =
    topology === "sentinel"
      ? `# Generated by cloudopstoolkit.com. Primary, replica and three sentinels.
# No password is set: add one before this leaves your machine.

services:
  redis-primary:
    image: redis:${version}
    command: redis-server --appendonly ${persist ? "yes" : "no"}
    ports: ["127.0.0.1:6379:6379"]
    volumes: ["redis-primary:/data"]

  redis-replica:
    image: redis:${version}
    command: redis-server --replicaof redis-primary 6379 --appendonly ${persist ? "yes" : "no"}
    depends_on: [redis-primary]
    volumes: ["redis-replica:/data"]

  # Three sentinels, because failover needs a majority and two cannot form one.
  sentinel-1: &sentinel
    image: redis:${version}
    command: redis-sentinel /etc/redis/sentinel.conf
    volumes: ["./sentinel.conf:/etc/redis/sentinel.conf"]
    depends_on: [redis-primary]
  sentinel-2: *sentinel
  sentinel-3: *sentinel

volumes:
  redis-primary:
  redis-replica:
`
      : `# Generated by cloudopstoolkit.com.
# No password is set: add one before this leaves your machine.

services:
  redis:
    image: redis:${version}
    # Bound to localhost, not 0.0.0.0. Publishing to every interface bypasses
    # the host firewall on many setups.
    ports: ["127.0.0.1:6379:6379"]
    command: >
      redis-server
      --appendonly ${persist ? "yes" : "no"}
      --maxmemory 512mb
      --maxmemory-policy allkeys-lru
    volumes: ["redis-data:/data"]
    # A container that is running is not a Redis that is ready.
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5

volumes:
  # Named, so the data survives docker compose down. Only down -v removes it.
  redis-data:
`;

  return result(
    ok(`A ${topology} Compose file`, `Redis ${version}, ${persist ? "persistent" : "ephemeral"}, bound to localhost.`),
    findings,
    body,
    "docker-compose.yml",
  );
}

// --- 10. client config ------------------------------------------------------

export function generateClientConfig(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Name the client library: redis-py, ioredis, lettuce or go-redis.");
  const p = parseParams(input);
  const lib = str(p, "library", "redis-py").toLowerCase();
  const tls = yes(p, "tls", true);
  const pool = num(p, "pool-size", 10);
  const host = str(p, "host", "redis.example.com");

  const findings: Finding[] = [
    f("REDIS-GEN-CLIENT-POOL", "medium", "A bigger pool does not mean more throughput", "pool size",
      "Redis executes commands on one thread, so every connection in the pool shares one executor. Extra connections add buffers and contention, not capacity.",
      "Size the pool for the application's concurrency. Pipelining is what raises throughput."),
    f("REDIS-GEN-CLIENT-TIMEOUT", "high", "A client with no timeout hangs forever on a network partition", "timeouts",
      "Most clients default to no socket timeout, so a dropped connection blocks the calling thread until the OS gives up, which can be minutes.",
      "Set both a connect timeout and a command timeout. They are separate settings in every one of these libraries."),
    NO_SECRETS,
  ];
  if (!tls) {
    findings.unshift(
      f("REDIS-GEN-CLIENT-PLAINTEXT", "high", "Without TLS the password crosses the network in the clear", "tls",
        "AUTH sends the password as an ordinary command. Anything on the path can read it.",
        "Enable TLS, or use SCRAM-style authentication if your Redis supports it."),
    );
  }

  const snippets: Record<string, string> = {
    "redis-py": `# redis-py. Note: decode_responses changes what every command returns,
# so set it deliberately rather than copying it.
import os, redis

pool = redis.ConnectionPool(
    host="${host}",
    port=6379,
    username="app",
    password=os.environ["REDIS_PASSWORD"],   # never a literal
    max_connections=${pool},
    socket_connect_timeout=5,
    socket_timeout=5,                        # both, not one
    health_check_interval=30,
    ${tls ? 'connection_class=redis.SSLConnection,\n    ssl_cert_reqs="required",' : ""}
)
r = redis.Redis(connection_pool=pool)`,

    ioredis: `// ioredis. maxRetriesPerRequest defaults to 20, which on a partition
// means a request can hang for a long time before it fails.
import Redis from "ioredis";

const redis = new Redis({
  host: "${host}",
  port: 6379,
  username: "app",
  password: process.env.REDIS_PASSWORD,   // never a literal
  connectTimeout: 5000,
  commandTimeout: 5000,
  maxRetriesPerRequest: 3,
  enableReadyCheck: true,
  ${tls ? "tls: {},                                // {} enables TLS with system CAs" : ""}
});`,

    lettuce: `// Lettuce. The client is thread-safe and a single instance is shared:
// a pool is only needed for blocking commands or transactions.
RedisURI uri = RedisURI.builder()
    .withHost("${host}")
    .withPort(6379)
    .withAuthentication("app", System.getenv("REDIS_PASSWORD"))
    .withTimeout(Duration.ofSeconds(5))
    ${tls ? ".withSsl(true)\n    .withVerifyPeer(true)" : ""}
    .build();

RedisClient client = RedisClient.create(uri);
client.setOptions(ClientOptions.builder()
    .autoReconnect(true)
    .build());`,

    "go-redis": `// go-redis. PoolSize defaults to 10 per CPU, which on a large machine
// is far more connections than intended.
rdb := redis.NewClient(&redis.Options{
    Addr:         "${host}:6379",
    Username:     "app",
    Password:     os.Getenv("REDIS_PASSWORD"), // never a literal
    PoolSize:     ${pool},
    DialTimeout:  5 * time.Second,
    ReadTimeout:  5 * time.Second,
    WriteTimeout: 5 * time.Second,
    ${tls ? "TLSConfig:    &tls.Config{MinVersion: tls.VersionTLS12}," : ""}
})`,
  };

  const body = snippets[lib] ?? `# "${lib}" is not one of the libraries this page covers.\n# Choose redis-py, ioredis, lettuce or go-redis.`;

  return result(
    snippets[lib] === undefined
      ? bad(`No template for "${lib}"`, "Choose redis-py, ioredis, lettuce or go-redis.")
      : ok(`${lib} configuration`, `Pool of ${pool}, ${tls ? "TLS on" : "no TLS"}, timeouts set on both sides.`),
    findings,
    body,
    lib,
  );
}

// --- form schemas for the converted generators ------------------------------
//
// These twelve pages took a textarea until 2026-08-01, which for a plain list of
// answers is a form with the labels, the options and the validation removed. The
// placeholder was doing the work a label should: `redis-conf-generator` showed
// `role: cache` and `maxmemory: 4gb` and left you to guess that
// `maxmemory-policy` was also read, and what its eight legal values were.
//
// The engines are unchanged. `formGeneratorFor` serialises the form back to the
// same `key: value` text `parseParams` already reads, so every finding, every
// harness assertion and every default keeps its meaning. The field NAME is the
// parameter key.
//
// The option sets below are the actual design work: which choices to offer, what
// to default to, and which trap to name in the hint. A select with the eight real
// eviction policies is a different tool from a text box that accepts anything and
// fails on a typo.

export const REDIS_CONF_SECTIONS: SpecSection[] = [
  {
    legend: "What this instance is for",
    hint: "The role changes the defaults for eviction and persistence, because a cache and a datastore want opposite answers to both.",
    fields: [
      {
        name: "role",
        label: "Role",
        type: "select",
        options: [
          { value: "cache", label: "Cache — data can be rebuilt" },
          { value: "datastore", label: "Datastore — losing it is data loss" },
        ],
        value: "cache",
        hint: "A cache defaults to allkeys-lru with no AOF. A datastore defaults to noeviction with AOF on.",
      },
      {
        name: "maxmemory",
        label: "Memory limit",
        value: "2gb",
        placeholder: "4gb",
        hint: "Roughly 60 to 70 percent of the machine. Replication buffers, client output buffers and the fork a BGSAVE performs all sit OUTSIDE this limit, so setting it to the full machine size is reliably OOM killed during a save.",
      },
    ],
  },
  {
    legend: "Eviction",
    fields: [
      {
        name: "maxmemory-policy",
        label: "Eviction policy",
        type: "select",
        // The eight real values, from the same table the validator uses, so a
        // typo is impossible rather than caught. noeviction is listed first
        // because it is Redis's own default and the one people do not choose.
        options: Object.keys(EVICTION_POLICIES),
        value: "allkeys-lru",
        wide: true,
        hint: "noeviction is the default by omission and is wrong for a cache: at the limit reads keep working while every write fails with an OOM error, so the cache stops accepting entries while looking healthy.",
      },
    ],
  },
  {
    legend: "Persistence",
    fields: [
      {
        name: "appendonly",
        label: "Append-only file (AOF)",
        type: "checkbox",
        checked: false,
        hint: "Off means RDB snapshots only, so a restart loses every write since the last one. Correct for a cache, data loss for anything else.",
      },
    ],
  },
  {
    legend: "Network",
    hint: "No password is written into the output, deliberately. A generated credential outlives every rotation policy.",
    fields: [
      {
        name: "bind",
        label: "Bind address",
        value: "127.0.0.1",
        hint: "Binding to 0.0.0.0 with no password is remote code execution, not merely a data leak: CONFIG SET dir plus SAVE writes a file anywhere Redis can write.",
      },
      { name: "port", label: "Port", type: "number", value: 6379, min: 1, max: 65535 },
    ],
  },
];

export const redisConfForm = formGeneratorFor(REDIS_CONF_SECTIONS, generateRedisConf);

export const REDIS_ACL_SECTIONS: SpecSection[] = [
  {
    legend: "The user",
    hint: "No password is written into the rule. The output carries a placeholder for the SHA-256, because an ACL file with a real hash in it is a credential in your repository.",
    fields: [
      {
        name: "username",
        label: "Username",
        value: "app",
        hint: "One user per application, not one shared user. An ACL you cannot revoke for a single caller is not access control.",
      },
      {
        name: "access",
        label: "What it needs",
        type: "select",
        options: [
          { value: "read", label: "Read only" },
          { value: "readwrite", label: "Read and write" },
          { value: "admin", label: "Admin, everything except @dangerous" },
        ],
        value: "readwrite",
        hint: "Rules apply strictly left to right, so +@all -@dangerous is restrictive and -@dangerous +@all is a superuser. Nothing warns about the second form and ACL GETUSER shows the result rather than the mistake.",
      },
    ],
  },
  {
    legend: "What it may touch",
    fields: [
      {
        name: "key-pattern",
        label: "Key pattern",
        value: "app:*",
        hint: "A user with no key pattern can read nothing, not everything. Redis denies by default here.",
      },
      {
        name: "channel-pattern",
        label: "Pub/sub channel pattern",
        value: "",
        placeholder: "app:events:*",
        hint: "Left empty this emits resetchannels, which is the safe default: from Redis 7 a user has no channel access unless it is granted.",
      },
    ],
  },
];

export const REDIS_MAXMEMORY_SECTIONS: SpecSection[] = [
  {
    legend: "The machine",
    hint: "maxmemory is not the machine size. Replication buffers, client output buffers and the copy-on-write of a background save all sit outside it.",
    fields: [
      {
        name: "machine-memory",
        label: "Machine memory",
        value: "8gb",
        hint: "What the instance actually has, not what you want Redis to use.",
      },
      {
        name: "usable-fraction",
        label: "Fraction for the dataset",
        type: "number",
        value: 0.65,
        min: 0.1,
        max: 0.95,
        step: 0.05,
        hint: "0.65 leaves room for the fork a background save performs. Setting this near 1.0 is the reliable way to be OOM killed at the moment the instance is doing the most work.",
      },
    ],
  },
  {
    legend: "The role",
    fields: [
      {
        name: "role",
        label: "Role",
        type: "select",
        options: [
          { value: "cache", label: "Cache, data can be rebuilt" },
          { value: "datastore", label: "Datastore, losing it is data loss" },
        ],
        value: "cache",
      },
      {
        name: "maxmemory-policy",
        label: "Eviction policy",
        type: "select",
        options: Object.keys(EVICTION_POLICIES),
        value: "allkeys-lru",
        hint: "noeviction on a cache means every write fails with OOM at the limit while reads keep working, so it looks healthy and has stopped being useful.",
      },
    ],
  },
];

export const REDIS_PERSISTENCE_SECTIONS: SpecSection[] = [
  {
    legend: "What you can afford to lose",
    hint: "This is the only question that decides the answer, so it is the only field. Both RDB and AOF rewrites FORK, and the extra memory that needs is proportional to what is written during the save, which is the most common cause of a Redis instance being OOM killed.",
    fields: [
      {
        name: "durability",
        label: "Durability",
        type: "select",
        options: [
          { value: "none", label: "None, a restart loses everything" },
          { value: "balanced", label: "Balanced, at most one second of writes" },
          { value: "strict", label: "Strict, fsync on every write" },
        ],
        value: "balanced",
        wide: true,
        hint: "Strict costs roughly an order of magnitude in throughput and is rarely what people meant to choose. None is correct for a pure cache and data loss for anything else.",
      },
    ],
  },
];

export const REDIS_LUA_SECTIONS: SpecSection[] = [
  {
    legend: "The operation",
    hint: "Every key is passed through KEYS and never written into the script body, because Redis Cluster routes a script by its declared keys. A key built inside the script is invisible to that routing: it works on a single instance and breaks the day the data is sharded.",
    fields: [
      {
        name: "operation",
        label: "What the script does",
        type: "select",
        // The four real templates, from the same table the generator reads, so an
        // operation with no template is unreachable rather than an error message.
        options: Object.keys(LUA_TEMPLATES),
        value: "compare-and-delete",
        wide: true,
        hint: "A script that fails partway is NOT rolled back. Redis has no transaction to undo it, so everything written before the error stays written.",
      },
    ],
  },
];

export const REDIS_TLS_SECTIONS: SpecSection[] = [
  {
    legend: "Ports",
    fields: [
      { name: "tls-port", label: "TLS port", type: "number", value: 6379, min: 1, max: 65535 },
      {
        name: "allow-plaintext",
        label: "Also accept plaintext connections",
        type: "checkbox",
        checked: false,
        hint: "Leaving the plaintext port open during a migration means a client that fails to negotiate TLS silently succeeds in the clear rather than failing loudly, so the migration looks finished when it is not.",
      },
    ],
  },
  {
    legend: "Verification",
    fields: [
      {
        name: "client-certificates",
        label: "Require client certificates",
        type: "checkbox",
        checked: true,
        hint: "Off means TLS encrypts the connection and authenticates nothing about the caller. That is transport security without access control.",
      },
      {
        name: "tls-replication",
        label: "Use TLS between primary and replica",
        type: "checkbox",
        checked: true,
        hint: "Off leaves replication traffic in the clear, which is a full copy of the dataset crossing the network unencrypted. This is the setting most often missed, because clients work fine without it.",
      },
    ],
  },
];

export const REDIS_SENTINEL_SECTIONS: SpecSection[] = [
  {
    legend: "The primary",
    fields: [
      {
        name: "master-name",
        label: "Primary name",
        value: "mymaster",
        hint: "Clients connect by this name rather than by host, so changing it is a client change.",
      },
      {
        name: "master-host",
        label: "Primary host",
        value: "10.0.0.1",
        hint: "A real address, not a loopback one: sentinels hand clients the address they were given, so 127.0.0.1 here is what every client receives.",
      },
      { name: "master-port", label: "Primary port", type: "number", value: 6379, min: 1, max: 65535 },
    ],
  },
  {
    legend: "The quorum",
    hint: "Quorum decides how many sentinels must AGREE the primary is down. A majority of sentinels must also be reachable to authorise the failover, which is a separate condition and the one people conflate with quorum.",
    fields: [
      {
        name: "sentinels",
        label: "Number of sentinels",
        type: "number",
        value: 3,
        min: 1,
        max: 9,
        hint: "Three is the minimum that tolerates one failure. Two cannot form a majority once one is gone, so it fails over never rather than always.",
      },
      {
        name: "quorum",
        label: "Quorum",
        type: "number",
        value: 2,
        min: 1,
        max: 9,
        hint: "Leave this at a majority of the sentinel count unless you have a specific reason.",
      },
      {
        name: "down-after-ms",
        label: "down-after-milliseconds",
        type: "number",
        value: 5000,
        min: 100,
        hint: "Too low fails over on a garbage collection pause or a network blip. Too high extends every real outage by exactly this long.",
      },
    ],
  },
];

export const REDIS_CLUSTER_SECTIONS: SpecSection[] = [
  {
    legend: "Shape",
    hint: "Three primaries is the practical minimum: a cluster needs a majority of primaries to authorise a failover, and two cannot form one.",
    fields: [
      { name: "primaries", label: "Primaries", type: "number", value: 3, min: 1, max: 100 },
      {
        name: "replicas-per-primary",
        label: "Replicas per primary",
        type: "number",
        value: 1,
        min: 0,
        max: 5,
        hint: "Zero replicas means one node failure loses its slots permanently, and the cluster cannot recover them on its own.",
      },
      {
        name: "port",
        label: "Base port",
        type: "number",
        value: 6379,
        min: 1,
        max: 65535,
        hint: "The cluster bus runs on this plus 10000 and must also be reachable between nodes. That second port is the one firewalls miss.",
      },
    ],
  },
  {
    legend: "Availability",
    fields: [
      {
        name: "require-full-coverage",
        label: "Require full slot coverage",
        type: "checkbox",
        checked: true,
        hint: "On, the whole cluster stops serving when any slot is uncovered. Off, it keeps serving the slots it still has, which is usually what a cache wants and never what a datastore does.",
      },
    ],
  },
];

export const REDIS_COMPOSE_SECTIONS: SpecSection[] = [
  {
    legend: "Topology",
    fields: [
      {
        name: "topology",
        label: "Topology",
        type: "select",
        options: [
          { value: "standalone", label: "Standalone" },
          { value: "sentinel", label: "Sentinel" },
          { value: "cluster", label: "Cluster" },
        ],
        value: "standalone",
        hint: "Cluster in Compose needs cluster-announce-ip, because nodes advertise the address they were configured with and a container's internal address is unreachable from outside the compose network.",
      },
      {
        name: "version",
        label: "Redis image tag",
        value: "7.4",
        hint: "Pin a minor version. A floating tag changes under you on the next pull, and a Redis major version can change defaults.",
      },
    ],
  },
  {
    legend: "Storage",
    fields: [
      {
        name: "persistence",
        label: "Use a named volume",
        type: "checkbox",
        checked: true,
        hint: "Without one the data dies with the container on compose down, which is a routine command rather than a destructive one.",
      },
    ],
  },
];

export const REDIS_CLIENT_SECTIONS: SpecSection[] = [
  {
    legend: "The library",
    fields: [
      {
        name: "library",
        label: "Client library",
        type: "select",
        options: [
          { value: "redis-py", label: "redis-py (Python)" },
          { value: "ioredis", label: "ioredis (Node)" },
          { value: "lettuce", label: "Lettuce (Java)" },
          { value: "go-redis", label: "go-redis (Go)" },
        ],
        value: "redis-py",
      },
      { name: "host", label: "Host", value: "redis.example.com" },
    ],
  },
  {
    legend: "Connections",
    hint: "Redis executes commands on one thread, so every connection in the pool shares one executor. A bigger pool adds buffers and contention rather than capacity: pipelining is what raises throughput.",
    fields: [
      {
        name: "pool-size",
        label: "Pool size",
        type: "number",
        value: 10,
        min: 1,
        max: 1000,
        hint: "Size it for the application's concurrency, not for the throughput you want.",
      },
      {
        name: "tls",
        label: "Use TLS",
        type: "checkbox",
        checked: true,
        hint: "Off sends the password and every value in the clear.",
      },
    ],
  },
];

export const redisAclForm = formGeneratorFor(REDIS_ACL_SECTIONS, generateAcl);
export const redisMaxmemoryForm = formGeneratorFor(REDIS_MAXMEMORY_SECTIONS, generateMaxmemory);
export const redisPersistenceForm = formGeneratorFor(REDIS_PERSISTENCE_SECTIONS, generatePersistence);
export const redisLuaForm = formGeneratorFor(REDIS_LUA_SECTIONS, generateLuaScript);
export const redisTlsForm = formGeneratorFor(REDIS_TLS_SECTIONS, generateTls);
export const redisSentinelForm = formGeneratorFor(REDIS_SENTINEL_SECTIONS, generateSentinel);
export const redisClusterForm = formGeneratorFor(REDIS_CLUSTER_SECTIONS, generateCluster);
export const redisComposeForm = formGeneratorFor(REDIS_COMPOSE_SECTIONS, generateCompose);
export const redisClientForm = formGeneratorFor(REDIS_CLIENT_SECTIONS, generateClientConfig);
