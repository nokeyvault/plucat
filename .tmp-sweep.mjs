// src/lib/tools/redis-conf.ts
var ACCUMULATING = /* @__PURE__ */ new Set([
  "save",
  "client-output-buffer-limit",
  "rename-command",
  "user",
  "bind",
  "replicaof",
  "slaveof",
  "sentinel",
  "module",
  "include",
  "notify-keyspace-events"
]);
function splitConfLine(line) {
  const args = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i += 1;
    if (i >= line.length) break;
    let current = "";
    let inQuote = null;
    let closed = false;
    if (line[i] === '"' || line[i] === "'") {
      inQuote = line[i];
      i += 1;
    }
    while (i < line.length) {
      const ch = line[i];
      if (inQuote === '"' && ch === "\\" && i + 1 < line.length) {
        const next = line[i + 1];
        const map = { n: "\n", r: "\r", t: "	", b: "\b", a: "\x07" };
        current += map[next] ?? next;
        i += 2;
        continue;
      }
      if (inQuote !== null && ch === inQuote) {
        i += 1;
        closed = true;
        break;
      }
      if (inQuote === null && /\s/.test(ch)) break;
      current += ch;
      i += 1;
    }
    if (inQuote !== null && !closed) {
      return { args, error: `Unbalanced ${inQuote} quote` };
    }
    args.push(current);
  }
  return { args };
}
function parseRedisConf(input) {
  const directives = [];
  const errors = [];
  const includes = [];
  for (const [index, rawLine] of input.split("\n").entries()) {
    const line = index + 1;
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const { args, error } = splitConfLine(trimmed);
    if (error !== void 0) {
      errors.push({ line, message: `${error}. Redis refuses to start on this.` });
      continue;
    }
    if (args.length === 0) continue;
    const name = args[0];
    const key = name.toLowerCase();
    const rest = args.slice(1);
    if (key === "include") includes.push(rest[0] ?? "");
    directives.push({
      name,
      key,
      args: rest,
      raw: trimmed.slice(name.length).trim(),
      line
    });
  }
  const map = /* @__PURE__ */ new Map();
  const multi = /* @__PURE__ */ new Map();
  const seen = /* @__PURE__ */ new Map();
  for (const d of directives) {
    if (ACCUMULATING.has(d.key)) {
      const list = multi.get(d.key) ?? [];
      list.push(d);
      multi.set(d.key, list);
    } else {
      map.set(d.key, d);
      seen.set(d.key, [...seen.get(d.key) ?? [], d.line]);
    }
  }
  const duplicates = [...seen.entries()].filter(([, ls]) => ls.length > 1).map(([key, ls]) => ({ key, lines: ls }));
  return { directives, map, multi, duplicates, includes, errors };
}
var DIRECTIVES = {
  maxmemory: { runtime: true, summary: "Upper bound on the dataset before the eviction policy applies", default: "0" },
  "maxmemory-policy": { runtime: true, summary: "What to evict when maxmemory is reached", default: "noeviction" },
  "maxmemory-samples": { runtime: true, summary: "Sample size for approximated LRU and LFU", default: "5" },
  appendonly: { runtime: true, summary: "Write every change to the append-only file", default: "no" },
  appendfsync: { runtime: true, summary: "How often the AOF is fsynced", default: "everysec" },
  save: { runtime: true, summary: "RDB snapshot schedules, as seconds and changed-key pairs" },
  requirepass: { runtime: true, summary: "Password for the default user", default: "(none)" },
  "protected-mode": { runtime: true, summary: "Refuse external connections when there is no password and no bind", default: "yes" },
  bind: { runtime: false, summary: "Interfaces to listen on. Not settable at runtime" },
  port: { runtime: false, summary: "TCP port. Not settable at runtime", default: "6379" },
  "tls-port": { runtime: false, summary: "TLS port. Not settable at runtime", default: "0" },
  timeout: { runtime: true, summary: "Close idle client connections after N seconds", default: "0" },
  "tcp-keepalive": { runtime: true, summary: "TCP keepalive interval in seconds", default: "300" },
  maxclients: { runtime: true, summary: "Maximum simultaneous client connections", default: "10000" },
  databases: { runtime: false, summary: "Number of logical databases. Not settable at runtime", default: "16" },
  "rename-command": { runtime: false, summary: "Rename or disable a command. Not settable at runtime" },
  "cluster-enabled": { runtime: false, summary: "Run in cluster mode. Not settable at runtime", default: "no" },
  "hash-max-listpack-entries": { runtime: true, summary: "Above this, a hash stops using the compact encoding", default: "128" },
  "hash-max-listpack-value": { runtime: true, summary: "Above this value length, a hash stops using the compact encoding", default: "64" },
  "hash-max-ziplist-entries": { runtime: true, summary: "Pre-7.0 name for hash-max-listpack-entries", default: "128" },
  "list-max-listpack-size": { runtime: true, summary: "List compact-encoding threshold", default: "128" },
  "set-max-intset-entries": { runtime: true, summary: "Above this, an all-integer set stops using the intset encoding", default: "512" },
  "set-max-listpack-entries": { runtime: true, summary: "Above this, a small set stops using the compact encoding", default: "128" },
  "zset-max-listpack-entries": { runtime: true, summary: "Above this, a sorted set stops using the compact encoding", default: "128" },
  "zset-max-ziplist-entries": { runtime: true, summary: "Pre-7.0 name for zset-max-listpack-entries", default: "128" },
  "lua-time-limit": { runtime: true, summary: "Milliseconds before a script is reported as busy", default: "5000" },
  "busy-reply-threshold": { runtime: true, summary: "7.0 name for lua-time-limit", default: "5000" },
  "slowlog-log-slower-than": { runtime: true, summary: "Microseconds above which a command is logged as slow", default: "10000" },
  "slowlog-max-len": { runtime: true, summary: "How many slow entries to keep", default: "128" },
  "notify-keyspace-events": { runtime: true, summary: "Which keyspace notifications to publish", default: "(none)" },
  "stop-writes-on-bgsave-error": { runtime: true, summary: "Refuse writes if the last background save failed", default: "yes" },
  "repl-backlog-size": { runtime: true, summary: "Buffer allowing a replica to resync partially", default: "1mb" },
  "client-output-buffer-limit": { runtime: true, summary: "Per-class output buffer limits" },
  "activedefrag": { runtime: true, summary: "Active defragmentation", default: "no" },
  "appendfilename": { runtime: false, summary: "AOF file name. Not settable at runtime" },
  dir: { runtime: true, summary: "Working directory for RDB and AOF files" },
  daemonize: { runtime: false, summary: "Run in the background. Not settable at runtime", default: "no" },
  loglevel: { runtime: true, summary: "Log verbosity", default: "notice" },
  logfile: { runtime: true, summary: "Log destination. Empty means stdout" },
  "io-threads": { runtime: false, summary: "Threads for reading and writing sockets. Not settable at runtime", default: "1" },
  "lazyfree-lazy-eviction": { runtime: true, summary: "Free evicted keys in a background thread", default: "no" },
  "lazyfree-lazy-expire": { runtime: true, summary: "Free expired keys in a background thread", default: "no" },
  "acl-pubsub-default": { runtime: true, summary: "Whether new ACL users get all channels by default", default: "resetchannels" }
};
var EVICTION_POLICIES = {
  noeviction: "Refuse writes with OOM once maxmemory is reached. Reads still work. This is the default and is correct for a datastore, wrong for a cache.",
  "allkeys-lru": "Evict any key, least recently used first. The usual choice for a pure cache.",
  "allkeys-lfu": "Evict any key, least frequently used first. Better than LRU when a small set of keys is hot over a long period.",
  "allkeys-random": "Evict any key at random. Cheaper than LRU and worse at keeping the useful ones.",
  "volatile-lru": "Evict only keys that have a TTL, least recently used first. If nothing has a TTL this behaves as noeviction.",
  "volatile-lfu": "Evict only keys with a TTL, least frequently used first. Same trap as volatile-lru.",
  "volatile-random": "Evict only keys with a TTL, at random.",
  "volatile-ttl": "Evict only keys with a TTL, shortest remaining first."
};
var KEYSPACE_FLAGS = [
  { flag: "K", label: "Keyspace events", channel: true, detail: "Publishes to __keyspace@<db>__:<key>, where the channel names the KEY and the message is the event name. Use this to watch one key." },
  { flag: "E", label: "Keyevent events", channel: true, detail: "Publishes to __keyevent@<db>__:<event>, where the channel names the EVENT and the message is the key. Use this to watch one kind of change across all keys." },
  { flag: "g", label: "Generic commands", inA: true, detail: "Type-independent commands: DEL, EXPIRE, RENAME, PERSIST, MOVE, COPY, RESTORE." },
  { flag: "$", label: "String commands", inA: true, detail: "SET, SETRANGE, INCRBY, APPEND and friends." },
  { flag: "l", label: "List commands", inA: true, detail: "LPUSH, RPOP, LINSERT, LSET, LREM and friends." },
  { flag: "s", label: "Set commands", inA: true, detail: "SADD, SREM, SPOP, SINTERSTORE and friends." },
  { flag: "h", label: "Hash commands", inA: true, detail: "HSET, HDEL, HINCRBY and friends." },
  { flag: "z", label: "Sorted set commands", inA: true, detail: "ZADD, ZREM, ZINCR, ZRANGESTORE and friends." },
  { flag: "x", label: "Expired events", inA: true, detail: "Fired when a key expires. NOT at the moment the TTL passes: Redis fires it when the key is actually removed, either lazily on access or by the sampling cycle, so the event can arrive noticeably late." },
  { flag: "e", label: "Evicted events", inA: true, detail: "Fired when a key is removed for maxmemory pressure, which is a different thing from expiry." },
  { flag: "t", label: "Stream commands", inA: true, detail: "XADD, XTRIM, XDEL, XGROUP and friends." },
  { flag: "d", label: "Module key type events", inA: true, detail: "Events from module-defined types." },
  { flag: "n", label: "New key events", detail: "Fired when a key is created. NOT included in A, because on a write-heavy instance it is very high volume." },
  { flag: "m", label: "Key miss events", detail: "Fired when a read finds no key. NOT included in A, because on a cache this fires constantly." },
  { flag: "A", label: "Alias for g$lshzxetd", detail: "Every event class EXCEPT n and m. It is not 'all', and on its own it publishes nothing because it selects no channel." }
];
function parseKeyspaceFlags(input) {
  const known = new Map(KEYSPACE_FLAGS.map((f) => [f.flag, f]));
  const flags = [];
  const unknown = [];
  for (const ch of input.trim()) {
    if (/\s/.test(ch)) continue;
    if (known.has(ch)) {
      if (!flags.includes(ch)) flags.push(ch);
    } else if (!unknown.includes(ch)) {
      unknown.push(ch);
    }
  }
  const expanded = flags.includes("A") ? [
    ...flags.filter((f) => f !== "A" && (f === "K" || f === "E")),
    ...KEYSPACE_FLAGS.filter((f) => f.inA === true).map((f) => f.flag),
    ...flags.filter((f) => f !== "A" && f !== "K" && f !== "E")
  ].filter((f, i, a) => a.indexOf(f) === i) : flags;
  return {
    flags,
    unknown,
    hasChannel: flags.includes("K") || flags.includes("E"),
    expanded
  };
}
var DANGEROUS_COMMANDS = [
  "FLUSHALL",
  "FLUSHDB",
  "KEYS",
  "CONFIG",
  "SHUTDOWN",
  "DEBUG",
  "REPLICAOF",
  "SLAVEOF",
  "MODULE"
];
function toConfigSet(parsed) {
  const out = [];
  const quote = (v) => v === "" || /\s/.test(v) ? JSON.stringify(v) : v;
  for (const d of parsed.directives) {
    if (d.key === "include") continue;
    const info2 = DIRECTIVES[d.key];
    const value = d.args.map(quote).join(" ");
    if (info2 === void 0) {
      out.push({
        command: `CONFIG SET ${d.key} ${value || '""'}`,
        runtime: false,
        note: "Not in this tool's directive list, so whether it is settable at runtime is unknown. CONFIG SET will tell you; it errors on an unknown or read-only parameter rather than silently ignoring it."
      });
      continue;
    }
    if (!info2.runtime) {
      out.push({
        command: `# ${d.key} ${value}`,
        runtime: false,
        note: `${info2.summary}. Requires a restart, so this line is commented out.`
      });
      continue;
    }
    out.push({ command: `CONFIG SET ${d.key} ${value || '""'}`, runtime: true });
  }
  return out;
}

// src/lib/tools/redis-acl.ts
var ACL_CATEGORIES = {
  keyspace: "Commands that operate on the keyspace as a whole, including KEYS, SCAN, DEL, EXPIRE and FLUSHDB",
  read: "Any command that reads a key's value",
  write: "Any command that writes a key's value",
  set: "Set commands",
  sortedset: "Sorted set commands",
  list: "List commands",
  hash: "Hash commands",
  string: "String commands",
  bitmap: "Bitmap commands",
  hyperloglog: "HyperLogLog commands",
  geo: "Geospatial commands",
  stream: "Stream commands",
  pubsub: "Pub/sub commands",
  admin: "Administrative commands, including CONFIG, SHUTDOWN, REPLICAOF, DEBUG and MODULE",
  fast: "Commands that are O(1) or close to it",
  slow: "Everything not in @fast. Note this includes many ordinary commands",
  blocking: "Commands that may block the client, such as BLPOP",
  dangerous: "Commands that can damage the instance or leak information: FLUSHALL, KEYS, CONFIG, SHUTDOWN, DEBUG and others",
  connection: "Connection handling: AUTH, HELLO, PING, SELECT, RESET",
  transaction: "MULTI, EXEC, DISCARD, WATCH",
  scripting: "EVAL, EVALSHA, FUNCTION and related"
};
var RESET_RULES = /* @__PURE__ */ new Set(["reset", "resetpass", "resetkeys", "resetchannels", "clearselectors"]);
function parseAclRules(input) {
  const errors = [];
  const rules = [];
  const tokens = input.trim().split(/\s+/).filter((t) => t !== "");
  let username;
  let start = 0;
  if (tokens[0]?.toLowerCase() === "user" && tokens.length > 1) {
    username = tokens[1];
    start = 2;
  } else if (tokens[0]?.toLowerCase() === "acl" && tokens[1]?.toLowerCase() === "setuser") {
    username = tokens[2];
    start = 3;
  }
  const state = {
    username,
    rules,
    enabled: false,
    nopass: false,
    passwordCount: 0,
    keyPatterns: [],
    channelPatterns: [],
    commandRules: [],
    allCommands: false,
    errors
  };
  for (let i = start; i < tokens.length; i += 1) {
    const raw = tokens[i];
    const lower = raw.toLowerCase();
    const at = rules.length;
    if (lower === "on" || lower === "off") {
      state.enabled = lower === "on";
      rules.push({
        raw,
        kind: "enabled",
        grants: lower === "on",
        detail: lower === "on" ? "The user can authenticate." : "The user exists but cannot log in.",
        index: at
      });
      continue;
    }
    if (lower === "nopass") {
      state.nopass = true;
      state.passwordCount = 0;
      rules.push({
        raw,
        kind: "password",
        grants: true,
        detail: "Any password is accepted, including none. This is not the same as being disabled.",
        index: at
      });
      continue;
    }
    if (RESET_RULES.has(lower)) {
      if (lower === "reset") {
        state.enabled = false;
        state.nopass = false;
        state.passwordCount = 0;
        state.keyPatterns = [];
        state.channelPatterns = [];
        state.commandRules = [];
        state.allCommands = false;
      }
      if (lower === "resetpass") {
        state.passwordCount = 0;
        state.nopass = false;
      }
      if (lower === "resetkeys") state.keyPatterns = [];
      if (lower === "resetchannels") state.channelPatterns = [];
      rules.push({
        raw,
        kind: "reset",
        detail: lower === "reset" ? "Discards every rule set so far and returns the user to the default deny-everything state." : `Discards everything ${lower.slice(5)} related set so far.`,
        index: at
      });
      continue;
    }
    if (raw.startsWith(">") || raw.startsWith("#")) {
      state.passwordCount += 1;
      state.nopass = false;
      rules.push({
        raw: raw.startsWith(">") ? ">..." : raw,
        kind: "password",
        grants: true,
        detail: raw.startsWith(">") ? "Adds a password, given in clear text. It will be stored hashed, but it is in clear text here and in any log or shell history that captured this line." : "Adds a password by its SHA-256 hash, which keeps the clear text out of the config file.",
        index: at
      });
      continue;
    }
    if (raw.startsWith("<") || raw.startsWith("!")) {
      state.passwordCount = Math.max(0, state.passwordCount - 1);
      rules.push({ raw, kind: "password", grants: false, detail: "Removes a password.", index: at });
      continue;
    }
    if (lower === "allkeys" || raw === "~*") {
      state.keyPatterns = ["*"];
      rules.push({ raw, kind: "keys", grants: true, detail: "Full access to every key.", index: at });
      continue;
    }
    if (lower === "allchannels" || raw === "&*") {
      state.channelPatterns = ["*"];
      rules.push({ raw, kind: "channels", grants: true, detail: "Full access to every pub/sub channel.", index: at });
      continue;
    }
    if (raw.startsWith("~") || raw.startsWith("%")) {
      let pattern = raw;
      let mode = "read and write";
      const m = /^%(R|W|RW)~(.*)$/i.exec(raw);
      if (m !== null) {
        mode = m[1].toUpperCase() === "R" ? "read only" : m[1].toUpperCase() === "W" ? "write only" : "read and write";
        pattern = m[2];
      } else if (raw.startsWith("%")) {
        errors.push(`${raw} is not a valid key permission. Use %R~, %W~ or %RW~ followed by a pattern.`);
        continue;
      } else {
        pattern = raw.slice(1);
      }
      state.keyPatterns.push(pattern);
      rules.push({
        raw,
        kind: "keys",
        grants: true,
        detail: `Grants ${mode} access to keys matching ${pattern || "(empty pattern, which matches nothing)"}.`,
        index: at
      });
      continue;
    }
    if (raw.startsWith("&")) {
      state.channelPatterns.push(raw.slice(1));
      rules.push({
        raw,
        kind: "channels",
        grants: true,
        detail: `Grants access to pub/sub channels matching ${raw.slice(1)}.`,
        index: at
      });
      continue;
    }
    if (lower === "allcommands" || lower === "+@all") {
      state.allCommands = true;
      state.commandRules.push("+@all");
      rules.push({
        raw,
        kind: "commands",
        grants: true,
        detail: "Grants every command, including ones added by a future Redis version.",
        index: at
      });
      continue;
    }
    if (lower === "nocommands" || lower === "-@all") {
      state.allCommands = false;
      state.commandRules.push("-@all");
      rules.push({ raw, kind: "commands", grants: false, detail: "Revokes every command.", index: at });
      continue;
    }
    if (raw.startsWith("+") || raw.startsWith("-")) {
      const grants = raw.startsWith("+");
      const body = raw.slice(1);
      state.commandRules.push(raw);
      if (body.startsWith("@")) {
        const category = body.slice(1).toLowerCase();
        if (ACL_CATEGORIES[category] === void 0) {
          errors.push(`@${category} is not a Redis ACL category. ACL SETUSER rejects the whole rule set on an unknown category.`);
        }
        rules.push({
          raw,
          kind: "commands",
          grants,
          detail: `${grants ? "Grants" : "Revokes"} the @${category} category. ${ACL_CATEGORIES[category] ?? "Unrecognised category."}`,
          index: at
        });
        continue;
      }
      rules.push({
        raw,
        kind: "commands",
        grants,
        detail: `${grants ? "Grants" : "Revokes"} ${body.includes("|") ? `the ${body} subcommand` : `the ${body.toUpperCase()} command`}.`,
        index: at
      });
      continue;
    }
    if (raw.startsWith("(")) {
      rules.push({
        raw,
        kind: "selector",
        detail: "A selector, added in Redis 7.0. It grants an additional independent set of permissions that apply only together, which is how you express read access to one key space and write access to another.",
        index: at
      });
      continue;
    }
    if (lower === "sanitize-payload" || lower === "skip-sanitize-payload") {
      rules.push({ raw, kind: "other", detail: "Controls deep sanitisation of RESTORE payloads.", index: at });
      continue;
    }
    errors.push(`"${raw}" is not a rule Redis recognises.`);
  }
  return state;
}
function auditAcl(user, source) {
  const findings = [];
  const commandOrder = user.commandRules;
  const lastAll = commandOrder.lastIndexOf("+@all");
  if (lastAll > 0) {
    const revokedBefore = commandOrder.slice(0, lastAll).filter((r) => r.startsWith("-"));
    if (revokedBefore.length > 0) {
      findings.push({
        id: "ACL-ORDER",
        severity: "critical",
        title: "+@all comes after a revocation, so the revocation does nothing",
        detail: `Rules are applied left to right. ${revokedBefore.join(", ")} appears before +@all, so it is overwritten and this user has every command. ACL GETUSER will show the final permissions rather than this mistake.`,
        fix: "Put +@all first and subtract afterwards: +@all -@dangerous, never -@dangerous +@all."
      });
    }
  }
  if (user.nopass && user.enabled) {
    findings.push({
      id: "ACL-NOPASS",
      severity: "critical",
      title: "nopass means any password is accepted",
      detail: "This user authenticates with anything at all, including an empty string. It is not the same as having no access; it is unrestricted access for anyone who can reach the port.",
      fix: "Set a password with >password or #hash, or disable the user with off."
    });
  }
  if (user.enabled && user.passwordCount === 0 && !user.nopass) {
    findings.push({
      id: "ACL-NOAUTH",
      severity: "high",
      title: "The user is enabled but has no password",
      detail: "An enabled user with no password and without nopass cannot authenticate at all, so every AUTH attempt fails. This is usually an incomplete rule set rather than an intentional lockout.",
      fix: "Add >password, or #hash for a config file, or remove the user."
    });
  }
  if (source.includes(">")) {
    findings.push({
      id: "ACL-CLEARTEXT",
      severity: "high",
      title: "A password is written in clear text",
      detail: "The > form puts the password in the config file, in shell history if it was typed, and in any log that captured the command. Redis stores it hashed, but everything upstream of Redis saw it.",
      fix: "Use #<sha256hex> instead. ACL GETUSER shows the hash of an existing password, so you can convert without knowing the clear text."
    });
  }
  const allKeys = user.keyPatterns.includes("*");
  if (allKeys && user.allCommands && user.enabled) {
    findings.push({
      id: "ACL-SUPERUSER",
      severity: "high",
      title: "This is a superuser",
      detail: "Every command on every key. If this is not the default administrative account, it defeats the purpose of defining an ACL at all.",
      fix: "Grant the categories the application actually uses. +@read +@write +@keyspace covers most application users, and ACL LOG shows what a user was denied so you can widen it from evidence."
    });
  }
  if (user.enabled && user.keyPatterns.length === 0 && user.commandRules.length > 0) {
    findings.push({
      id: "ACL-NOKEYS",
      severity: "high",
      title: "Commands are granted but no key pattern is",
      detail: "Key access and command access are independent. A user with commands and no ~ pattern can run those commands and touch no keys, and the resulting NOPERM error names the key rather than the command, which sends people looking in the wrong place.",
      fix: "Add a key pattern such as ~app:* , or allkeys if the user genuinely needs everything."
    });
  }
  if (user.channelPatterns.length === 0 && user.commandRules.some((r) => r.includes("pubsub"))) {
    findings.push({
      id: "ACL-NOCHANNELS",
      severity: "medium",
      title: "Pub/sub commands are granted but no channel pattern is",
      detail: "Since Redis 7.0 the default for acl-pubsub-default is resetchannels, so a new user has no channels unless one is granted. On 6.x the default was allchannels, which is why this breaks on upgrade.",
      fix: "Add &channel-pattern, or allchannels."
    });
  }
  if (user.keyPatterns.some((p) => p === "")) {
    findings.push({
      id: "ACL-EMPTY-PATTERN",
      severity: "medium",
      title: "An empty key pattern matches nothing",
      detail: "A bare ~ with no pattern after it grants access to no keys, silently.",
      fix: "Write the pattern, for example ~cache:*."
    });
  }
  return findings;
}

// src/lib/tools/redis-info.ts
function parseInfo(input) {
  const sections = /* @__PURE__ */ new Map();
  const fields = /* @__PURE__ */ new Map();
  let current = "default";
  for (const rawLine of input.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line.startsWith("#")) {
      current = line.slice(1).trim().toLowerCase();
      if (!sections.has(current)) sections.set(current, /* @__PURE__ */ new Map());
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!sections.has(current)) sections.set(current, /* @__PURE__ */ new Map());
    sections.get(current).set(key, value);
    fields.set(key, value);
  }
  return { sections, fields };
}
var num = (parsed, key) => {
  const raw = parsed.fields.get(key);
  if (raw === void 0) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};
function deriveInfo(parsed) {
  const out = [];
  const hits = num(parsed, "keyspace_hits");
  const misses = num(parsed, "keyspace_misses");
  if (hits !== null && misses !== null) {
    const total = hits + misses;
    const ratio = total === 0 ? 0 : hits / total * 100;
    out.push({
      label: "Cache hit ratio",
      value: total === 0 ? "no reads yet" : `${ratio.toFixed(2)}%`,
      concern: total > 1e3 && ratio < 80 ? "medium" : void 0,
      note: total === 0 ? "No keyspace reads have happened since the last stats reset." : "keyspace_hits divided by hits plus misses, counted since the last reset rather than recently. A long-running instance averages away a recent collapse, so compare two samples rather than reading one."
    });
  }
  const frag = num(parsed, "mem_fragmentation_ratio");
  if (frag !== null) {
    out.push({
      label: "Memory fragmentation ratio",
      value: frag.toFixed(2),
      concern: frag < 1 ? "critical" : frag > 1.5 ? "high" : void 0,
      note: frag < 1 ? "BELOW 1 means the operating system has swapped part of the dataset to disk. This is the worst number in INFO: Redis is single threaded, so a page fault stalls every client. Fix the memory pressure or disable swap for this process." : frag > 1.5 ? "Above roughly 1.5 the allocator is holding significantly more than the dataset needs. Consider activedefrag yes, and check whether a large peak has since been freed." : "Ratio of resident memory to what Redis thinks the data occupies. Slightly above 1 is normal and healthy."
    });
  }
  const used = num(parsed, "used_memory");
  const maxmemory = num(parsed, "maxmemory");
  if (used !== null && maxmemory !== null && maxmemory > 0) {
    const pct = used / maxmemory * 100;
    out.push({
      label: "Memory used against maxmemory",
      value: `${pct.toFixed(1)}%`,
      concern: pct > 95 ? "critical" : pct > 85 ? "high" : void 0,
      note: "Once this reaches 100% the eviction policy decides what happens. With noeviction, which is the default, writes start failing with OOM while reads keep working."
    });
  }
  if (used !== null && (maxmemory === null || maxmemory === 0)) {
    out.push({
      label: "maxmemory",
      value: "not set",
      concern: "high",
      note: "With no limit, Redis grows until the kernel's OOM killer terminates it, which loses everything not persisted. A limit plus a policy turns an outage into eviction."
    });
  }
  const evicted = num(parsed, "evicted_keys");
  const expired = num(parsed, "expired_keys");
  if (evicted !== null) {
    out.push({
      label: "Evicted keys",
      value: evicted.toLocaleString("en-US"),
      concern: evicted > 0 ? "medium" : void 0,
      note: evicted > 0 ? "Keys were removed to stay under maxmemory. For a cache this is normal. For anything treated as a datastore it is silent data loss, and the distinction is a policy choice rather than something Redis knows about." : "Nothing has been evicted for memory pressure."
    });
  }
  if (expired !== null && evicted !== null) {
    out.push({
      label: "Expired against evicted",
      value: `${expired.toLocaleString("en-US")} expired, ${evicted.toLocaleString("en-US")} evicted`,
      note: "Expired means a TTL elapsed, which is intended. Evicted means memory pressure removed a key that had not expired. A key that vanished is one or the other, and only these counters distinguish them."
    });
  }
  const clients = num(parsed, "connected_clients");
  const maxclients = num(parsed, "maxclients");
  if (clients !== null) {
    const pct = maxclients !== null && maxclients > 0 ? clients / maxclients * 100 : null;
    out.push({
      label: "Connected clients",
      value: maxclients !== null && maxclients > 0 ? `${clients} of ${maxclients}` : String(clients),
      concern: pct !== null && pct > 80 ? "high" : void 0,
      note: "Approaching maxclients means new connections are refused. A number far above what the application should hold usually means a client library is not pooling, or connections are leaking."
    });
  }
  const blocked = num(parsed, "blocked_clients");
  if (blocked !== null && blocked > 0) {
    out.push({
      label: "Blocked clients",
      value: String(blocked),
      note: "Clients waiting inside BLPOP, BRPOP, XREAD BLOCK or similar. Normal for a queue workload, and not a problem by itself."
    });
  }
  const rdbStatus = parsed.fields.get("rdb_last_bgsave_status");
  if (rdbStatus !== void 0) {
    out.push({
      label: "Last background save",
      value: rdbStatus,
      concern: rdbStatus !== "ok" ? "critical" : void 0,
      note: rdbStatus !== "ok" ? "A failed BGSAVE with stop-writes-on-bgsave-error set to yes, which is the default, makes Redis REFUSE ALL WRITES with MISCONF. The usual cause is no disk space or no permission on dir." : "The most recent RDB snapshot completed."
    });
  }
  const aofStatus = parsed.fields.get("aof_last_write_status");
  if (aofStatus !== void 0 && aofStatus !== "ok") {
    out.push({
      label: "Last AOF write",
      value: aofStatus,
      concern: "critical",
      note: "An AOF write failed, so recent changes may not be recoverable."
    });
  }
  const role = parsed.fields.get("role");
  if (role === "slave" || role === "replica") {
    const linkStatus = parsed.fields.get("master_link_status");
    const lag = num(parsed, "master_last_io_seconds_ago");
    out.push({
      label: "Replication link",
      value: linkStatus ?? "unknown",
      concern: linkStatus !== "up" ? "critical" : void 0,
      note: linkStatus !== "up" ? "This replica is not connected to its primary, so its data is stale and getting staler." : "Connected to the primary."
    });
    if (lag !== null) {
      out.push({
        label: "Seconds since last primary contact",
        value: String(lag),
        concern: lag > 10 ? "high" : void 0,
        note: "Large values mean the replica is falling behind or the link is unstable."
      });
    }
  }
  const sysMemory = parsed.fields.get("used_memory_rss_human");
  if (sysMemory !== void 0) {
    out.push({
      label: "Resident memory",
      value: sysMemory,
      note: "What the operating system sees. Reliably larger than maxmemory, because replication buffers, client output buffers and allocator overhead sit outside the limit. A container limit set equal to maxmemory will be hit."
    });
  }
  const version = parsed.fields.get("redis_version");
  if (version !== void 0) {
    out.push({
      label: "Version",
      value: version,
      note: "Encoding thresholds and available commands depend on this, so any memory estimate made without it is a guess."
    });
  }
  return out;
}
function parseSlowlog(input) {
  const entries = [];
  let unparsed = 0;
  const blocks = input.split(/\n(?=\d+\))/);
  for (const block of blocks) {
    if (block.trim() === "") continue;
    const ints = [...block.matchAll(/\(integer\)\s*(-?\d+)/g)].map((m) => Number(m[1]));
    const strings = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(
      (m) => m[1].replace(/\\(.)/g, "$1")
    );
    const numbers = ints.length > 0 ? ints : [...block.matchAll(/^\s*\d+\)\s*(-?\d+)\s*$/gm)].map((m) => Number(m[1]));
    if (numbers.length < 3 || numbers.some((n) => !Number.isFinite(n))) {
      unparsed += 1;
      continue;
    }
    const isAddress = (s) => /^\[?[\da-fA-F.:]+\]?:\d+$/.test(s);
    const [id, timestamp, microseconds] = numbers;
    entries.push({
      id,
      timestamp,
      microseconds,
      command: strings.filter((s) => s !== "" && !isAddress(s)),
      client: strings.find(isAddress)
    });
  }
  return { entries, unparsed };
}
var SLOW_CAUSES = {
  KEYS: "KEYS walks the entire keyspace and blocks the server for the whole scan. Use SCAN, which is cursor-based and does bounded work per call.",
  FLUSHALL: "Synchronous FLUSHALL frees every key on the main thread. FLUSHALL ASYNC hands the work to a background thread.",
  FLUSHDB: "Same as FLUSHALL, for one database. FLUSHDB ASYNC avoids the stall.",
  SMEMBERS: "Returns an entire set. On a large set this is O(N) both to build and to transmit. SSCAN iterates instead.",
  HGETALL: "Returns an entire hash. Same problem as SMEMBERS on a large one; HSCAN iterates.",
  LRANGE: "LRANGE over a large range is O(N). LRANGE key 0 -1 on a long list is the usual offender.",
  SORT: "SORT is O(N log N) and runs on the main thread, with BY and GET patterns making it worse.",
  ZRANGEBYSCORE: "Cheap unless the range is huge. A very large result set is the cost, not the lookup.",
  SUNION: "Set algebra over large sets is O(total members) on the main thread.",
  SINTERSTORE: "Same, plus the cost of writing the result.",
  DEL: "DEL of a very large collection frees every element synchronously. UNLINK does it in a background thread.",
  EVAL: "A script runs to completion with everything else blocked. lua-time-limit only controls when it is REPORTED as busy, not when it is stopped.",
  SAVE: "Synchronous SAVE forks nothing and blocks until the whole dataset is written. BGSAVE is almost always what was meant."
};

// src/lib/tools/redis-cluster.ts
function parseClusterNodes(input) {
  const nodes = [];
  const errors = [];
  for (const [index, rawLine] of input.split("\n").entries()) {
    const line = index + 1;
    const text = rawLine.trim();
    if (text === "" || text.startsWith("#")) continue;
    const parts = text.split(/\s+/);
    if (parts.length < 8) {
      errors.push({
        line,
        message: `Expected at least 8 fields, found ${parts.length}. A CLUSTER NODES line is id, endpoint, flags, primary, ping-sent, pong-recv, epoch, link-state, then slots.`
      });
      continue;
    }
    const [id, endpoint, flagText, primary, , , epochText, linkState] = parts;
    const flags = flagText.split(",").filter((f) => f !== "");
    const [addressPart, hostname] = endpoint.split(",");
    const at = addressPart.lastIndexOf("@");
    const address = at === -1 ? addressPart : addressPart.slice(0, at);
    const busPort = at === -1 ? void 0 : Number(addressPart.slice(at + 1));
    const colon = address.lastIndexOf(":");
    const host = colon === -1 ? address : address.slice(0, colon);
    const port = colon === -1 ? 0 : Number(address.slice(colon + 1));
    const slots = [];
    const importing = [];
    const migrating2 = [];
    for (const token of parts.slice(8)) {
      if (token.startsWith("[")) {
        if (token.includes("-<-")) importing.push(token);
        else if (token.includes("->-")) migrating2.push(token);
        continue;
      }
      const dash = token.indexOf("-");
      if (dash === -1) {
        const s = Number(token);
        if (Number.isInteger(s) && s >= 0 && s <= 16383) slots.push([s, s]);
        else errors.push({ line, message: `"${token}" is not a valid slot.` });
        continue;
      }
      const from = Number(token.slice(0, dash));
      const to = Number(token.slice(dash + 1));
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 16383 || from > to) {
        errors.push({ line, message: `"${token}" is not a valid slot range.` });
        continue;
      }
      slots.push([from, to]);
    }
    nodes.push({
      id,
      endpoint,
      host,
      port,
      busPort: Number.isFinite(busPort) ? busPort : void 0,
      hostname,
      flags,
      isMyself: flags.includes("myself"),
      isMaster: flags.includes("master"),
      isReplica: flags.includes("slave") || flags.includes("replica"),
      isFailed: flags.includes("fail"),
      isFailing: flags.includes("fail?"),
      isHandshake: flags.includes("handshake"),
      primaryId: primary === "-" ? void 0 : primary,
      configEpoch: Number(epochText),
      linkState,
      slots,
      slotCount: slots.reduce((n, [a, b]) => n + (b - a + 1), 0),
      importing,
      migrating: migrating2,
      line
    });
  }
  return { nodes, errors };
}
function assessCluster(nodes) {
  const owner = /* @__PURE__ */ new Map();
  for (const node of nodes) {
    if (!node.isMaster) continue;
    for (const [from, to] of node.slots) {
      for (let s = from; s <= to; s += 1) {
        owner.set(s, [...owner.get(s) ?? [], node.id]);
      }
    }
  }
  const gaps = [];
  let runStart = null;
  for (let s = 0; s < 16384; s += 1) {
    if (owner.has(s)) {
      if (runStart !== null) {
        gaps.push([runStart, s - 1]);
        runStart = null;
      }
    } else if (runStart === null) {
      runStart = s;
    }
  }
  if (runStart !== null) gaps.push([runStart, 16383]);
  const overlaps = [...owner.entries()].filter(([, ids]) => ids.length > 1).map(([slot, ids]) => ({ slot, nodes: ids }));
  const masters = nodes.filter((n) => n.isMaster);
  const replicas = nodes.filter((n) => n.isReplica);
  const replicaCount = /* @__PURE__ */ new Map();
  for (const r of replicas) {
    if (r.primaryId !== void 0) {
      replicaCount.set(r.primaryId, (replicaCount.get(r.primaryId) ?? 0) + 1);
    }
  }
  const masterIds = new Set(masters.map((m) => m.id));
  return {
    totalCovered: owner.size,
    gaps,
    overlaps,
    masters,
    replicas,
    mastersWithoutReplica: masters.filter(
      (m) => m.slotCount > 0 && (replicaCount.get(m.id) ?? 0) === 0
    ),
    orphanReplicas: replicas.filter(
      (r) => r.primaryId === void 0 || !masterIds.has(r.primaryId)
    ),
    resharding: nodes.some((n) => n.importing.length > 0 || n.migrating.length > 0)
  };
}
function formatRanges(ranges, limit = 6) {
  if (ranges.length === 0) return "none";
  const shown = ranges.slice(0, limit).map(([a, b]) => a === b ? String(a) : `${a}-${b}`).join(", ");
  return ranges.length > limit ? `${shown}, and ${ranges.length - limit} more` : shown;
}

// src/lib/tools/redis-ops-analyze.ts
var ok = (title, detail) => ({ ok: true, title, detail });
var bad = (title, detail, line) => ({
  ok: false,
  title,
  detail,
  line
});
var empty = (what) => ({
  verdict: bad("Nothing to read", what),
  findings: []
});
function analyzeConfValidate(input) {
  if (input.trim() === "") return empty("Paste a redis.conf.");
  const conf2 = parseRedisConf(input);
  const findings = [];
  for (const e of conf2.errors) {
    findings.push({
      id: "CONF-SYNTAX",
      severity: "critical",
      lens: "validity",
      title: e.message,
      resource: `line ${e.line}`,
      line: e.line,
      detail: "Redis parses this file at startup and refuses to start if a line does not parse. There is no partial load.",
      fix: "Balance the quotes on this line."
    });
  }
  for (const dup of conf2.duplicates) {
    findings.push({
      id: "CONF-DUPLICATE",
      severity: "high",
      lens: "reliability",
      title: `${dup.key} is set ${dup.lines.length} times`,
      resource: dup.key,
      line: dup.lines[dup.lines.length - 1],
      detail: `Redis uses the LAST occurrence, on line ${dup.lines[dup.lines.length - 1]}, and ignores the earlier ones silently. Nothing warns about this, so an edit made in the wrong place has no effect and looks like Redis ignored it.`,
      fix: `Keep one ${dup.key} line. The others are on lines ${dup.lines.slice(0, -1).join(", ")}.`
    });
  }
  for (const d of conf2.directives) {
    if (DIRECTIVES[d.key] === void 0 && d.key !== "include") {
      findings.push({
        id: "CONF-UNKNOWN",
        severity: "low",
        lens: "validity",
        title: `${d.name} is not in this tool's directive list`,
        resource: d.name,
        line: d.line,
        detail: "This is not the same as saying it is invalid. This tool carries a curated list of the directives it can reason about rather than a guessed full one, and anything outside it is reported rather than assumed correct. Redis itself refuses to start on a genuinely unknown directive.",
        fix: "Check the spelling against redis.conf for your version. Directives are renamed between versions, for example hash-max-ziplist-entries became hash-max-listpack-entries in 7.0."
      });
    }
  }
  const policy = conf2.map.get("maxmemory-policy");
  if (policy !== void 0 && EVICTION_POLICIES[policy.args[0]] === void 0) {
    findings.push({
      id: "CONF-POLICY",
      severity: "critical",
      lens: "validity",
      title: `"${policy.args[0]}" is not an eviction policy`,
      resource: "maxmemory-policy",
      line: policy.line,
      detail: `Redis accepts exactly these: ${Object.keys(EVICTION_POLICIES).join(", ")}. An invalid value stops the server starting.`,
      fix: "Use allkeys-lru for a cache, or noeviction for a datastore."
    });
  }
  if (conf2.includes.length > 0) {
    findings.push({
      id: "CONF-INCLUDE",
      severity: "info",
      lens: "validity",
      title: `${conf2.includes.length} include directive${conf2.includes.length === 1 ? "" : "s"}`,
      resource: conf2.includes.join(", "),
      detail: "Included files are not visible here, so anything they set is invisible to this analysis. An include placed at the END of the file overrides everything above it, which is the opposite of what most people assume.",
      fix: "Paste the included files too if their settings matter to what you are checking."
    });
  }
  const summary = conf2.directives.map((d) => `${String(d.line).padStart(4)}  ${d.key.padEnd(32)} ${d.args.join(" ")}`).join("\n");
  return {
    verdict: conf2.errors.length > 0 ? bad(
      `${conf2.errors.length} syntax error${conf2.errors.length === 1 ? "" : "s"}`,
      "Redis will refuse to start.",
      conf2.errors[0].line
    ) : ok(
      `${conf2.directives.length} directives parsed`,
      `${conf2.duplicates.length} scalar directive${conf2.duplicates.length === 1 ? " is" : "s are"} set more than once.`
    ),
    findings,
    formatted: summary === "" ? "" : `line  directive                        value
${summary}`,
    formattedLabel: "Parsed directives",
    formattedApply: false
  };
}
function analyzeConfLint(input) {
  if (input.trim() === "") return empty("Paste a redis.conf.");
  const conf2 = parseRedisConf(input);
  const findings = [];
  const get = (k) => conf2.map.get(k)?.args[0];
  const add = (id, severity, title, resource, detail, fix, line) => findings.push({ id, severity, lens: "security", title, resource, detail, fix, line });
  const requirepass = get("requirepass");
  const bind = conf2.multi.get("bind");
  const protectedMode = get("protected-mode") ?? "yes";
  const hasUsers = (conf2.multi.get("user")?.length ?? 0) > 0;
  if (requirepass === void 0 && !hasUsers) {
    add(
      "REDIS-NOAUTH",
      protectedMode === "no" ? "critical" : "high",
      "No authentication is configured",
      "requirepass",
      protectedMode === "no" ? "There is no password AND protected-mode is off, so anything that can reach the port has full access with no credentials. This is the configuration behind essentially every public Redis compromise." : "There is no password. protected-mode is on, which refuses connections from outside the loopback interface while no password is set, so this is contained rather than open, but it is one bind line away from being open.",
      "Set requirepass, or define ACL users. On Redis 6 and later prefer ACL users, because requirepass only configures the default user.",
      conf2.map.get("requirepass")?.line
    );
  }
  if (protectedMode === "no" && requirepass === void 0 && !hasUsers) {
    add(
      "REDIS-PROTECTED-OFF",
      "critical",
      "protected-mode is off with no password",
      "protected-mode",
      "protected-mode exists precisely to stop an unconfigured Redis from accepting the internet. Turning it off without setting a password removes the last guard.",
      "Set protected-mode yes, and set a password.",
      conf2.map.get("protected-mode")?.line
    );
  }
  if (bind !== void 0 && bind.some((b) => b.args.includes("0.0.0.0"))) {
    add(
      "REDIS-BIND-ALL",
      requirepass === void 0 ? "critical" : "high",
      "Bound to 0.0.0.0, so every interface",
      "bind",
      "This listens on every network interface the host has, including public ones. Combined with no password it is remote code execution, because CONFIG SET dir plus SAVE can write a file anywhere Redis can write.",
      "Bind to the specific private address the application uses, and rely on the network as well as the password rather than either alone.",
      bind[0].line
    );
  }
  const appendonly = get("appendonly") ?? "no";
  const saves = conf2.multi.get("save") ?? [];
  const savesDisabled = saves.length > 0 && saves.every((s) => s.args.length === 0 || s.args[0] === "");
  if (appendonly === "no" && (savesDisabled || saves.length === 0)) {
    findings.push({
      id: "REDIS-NO-PERSISTENCE",
      severity: savesDisabled ? "high" : "medium",
      lens: "reliability",
      title: "No persistence is configured",
      resource: "appendonly / save",
      detail: savesDisabled ? 'appendonly is no and save is explicitly disabled with save "", so a restart loses everything in memory. That is a valid choice for a pure cache and data loss for anything else.' : "appendonly is no and no save schedule is set in this file. Redis has built-in save defaults, so snapshots may still happen, but nothing here says so.",
      fix: "For a cache, state the choice in a comment so the next reader knows it is deliberate. For anything else, set appendonly yes.",
      line: saves[0]?.line
    });
  }
  if (appendonly === "yes" && get("appendfsync") === "always") {
    findings.push({
      id: "REDIS-FSYNC-ALWAYS",
      severity: "medium",
      lens: "reliability",
      title: "appendfsync always costs roughly an order of magnitude in throughput",
      resource: "appendfsync",
      detail: "Every write waits for an fsync. It is the strongest durability Redis offers and it is rarely what people meant to choose; everysec loses at most one second of writes and is the default for that reason.",
      fix: "Use everysec unless losing one second of writes is genuinely unacceptable.",
      line: conf2.map.get("appendfsync")?.line
    });
  }
  const maxmemory = get("maxmemory");
  const policy = get("maxmemory-policy") ?? "noeviction";
  if (maxmemory === void 0 || maxmemory === "0") {
    findings.push({
      id: "REDIS-NO-MAXMEMORY",
      severity: "high",
      lens: "reliability",
      title: "maxmemory is not set",
      resource: "maxmemory",
      detail: "Redis will grow until the host runs out and the kernel's OOM killer terminates it, losing everything not persisted. A limit converts that outage into either eviction or a clear OOM error.",
      fix: "Set maxmemory to roughly 60 to 70 percent of the host's memory, leaving room for replication buffers, client buffers and the fork that BGSAVE performs.",
      line: conf2.map.get("maxmemory")?.line
    });
  }
  if (maxmemory !== void 0 && maxmemory !== "0" && /^\d+(\.\d+)?[kmg]$/i.test(maxmemory)) {
    findings.push({
      id: "REDIS-MEM-DECIMAL",
      severity: "medium",
      lens: "reliability",
      title: `maxmemory ${maxmemory} uses the DECIMAL suffix`,
      resource: "maxmemory",
      detail: "In redis.conf a suffix without b is decimal and with b is binary, so 1g is 1,000,000,000 bytes and 1gb is 1,073,741,824. Capacity planning is done in binary units, so the decimal form gives about seven percent less than intended.",
      fix: `Write ${maxmemory}b if you meant the binary unit.`,
      line: conf2.map.get("maxmemory")?.line
    });
  }
  if (maxmemory !== void 0 && maxmemory !== "0" && policy === "noeviction") {
    findings.push({
      id: "REDIS-NOEVICTION",
      severity: "medium",
      lens: "reliability",
      title: "maxmemory is set but the policy is noeviction",
      resource: "maxmemory-policy",
      detail: "At the limit, writes fail with OOM while reads keep working. For a datastore that is correct and deliberate. For a cache it is an outage where an eviction was wanted, and noeviction is the DEFAULT, so this happens by omission rather than by choice.",
      fix: "For a cache, set allkeys-lru or allkeys-lfu.",
      line: conf2.map.get("maxmemory-policy")?.line
    });
  }
  if (policy.startsWith("volatile-")) {
    findings.push({
      id: "REDIS-VOLATILE",
      severity: "medium",
      lens: "reliability",
      title: `${policy} only evicts keys that have a TTL`,
      resource: "maxmemory-policy",
      detail: "If nothing has a TTL, there is nothing eligible to evict and this behaves exactly like noeviction: writes fail at the limit. The failure looks like a policy that is not working rather than one that has nothing to do.",
      fix: "Confirm that keys actually get a TTL, or use the allkeys- variant.",
      line: conf2.map.get("maxmemory-policy")?.line
    });
  }
  const renamed = (conf2.multi.get("rename-command") ?? []).map((d) => d.args[0]?.toUpperCase());
  const stillReachable = DANGEROUS_COMMANDS.filter((c) => !renamed.includes(c));
  if (requirepass === void 0 && !hasUsers && stillReachable.length > 0) {
    findings.push({
      id: "REDIS-DANGEROUS",
      severity: "medium",
      lens: "security",
      title: "Destructive commands are reachable with no authentication",
      resource: stillReachable.join(", "),
      detail: "FLUSHALL empties the instance, CONFIG can move the data directory, and DEBUG can crash it. With authentication these are an administrative concern; without it they are the attack.",
      fix: "Set a password first. ACL categories are a better tool than rename-command: -@dangerous removes the whole class and survives new commands being added."
    });
  }
  if (get("stop-writes-on-bgsave-error") === "no") {
    findings.push({
      id: "REDIS-BGSAVE-IGNORE",
      severity: "medium",
      lens: "reliability",
      title: "Write failures on a broken BGSAVE are being ignored",
      resource: "stop-writes-on-bgsave-error",
      detail: "The default yes makes Redis refuse writes when a snapshot fails, which is loud and stops silent data loss. Setting it to no means a full disk produces no symptom until the moment you need the snapshot.",
      fix: "Leave it at yes, and alert on rdb_last_bgsave_status instead.",
      line: conf2.map.get("stop-writes-on-bgsave-error")?.line
    });
  }
  const timeout = get("timeout");
  if (timeout !== void 0 && timeout !== "0" && Number(timeout) < 60) {
    findings.push({
      id: "REDIS-TIMEOUT-LOW",
      severity: "low",
      lens: "reliability",
      title: `timeout ${timeout} closes idle connections aggressively`,
      resource: "timeout",
      detail: "Pooled clients hold idle connections by design, and closing them produces reconnect churn that looks like a network fault.",
      fix: "0 disables the idle timeout, which is the default and usually correct when clients pool.",
      line: conf2.map.get("timeout")?.line
    });
  }
  const criticals = findings.filter((f) => f.severity === "critical").length;
  const highs = findings.filter((f) => f.severity === "high").length;
  return {
    verdict: criticals > 0 ? bad(`${criticals} critical problem${criticals === 1 ? "" : "s"}`, "This config should not be exposed to a network as it stands.") : highs > 0 ? bad(`${highs} problem${highs === 1 ? "" : "s"} worth fixing before production`, "Nothing is critical, but these are the ones that cause incidents.") : ok("No production problems found", `${conf2.directives.length} directives checked against the rules this linter carries. Absence of a finding is not proof of a safe config; see what this cannot see.`),
    findings
  };
}
function analyzeConfToConfigSet(input) {
  if (input.trim() === "") return empty("Paste a redis.conf.");
  const conf2 = parseRedisConf(input);
  const lines = toConfigSet(conf2);
  const restartOnly = lines.filter((l) => !l.runtime);
  const findings = restartOnly.map((l) => ({
    id: "CONF-RESTART",
    severity: "medium",
    lens: "reliability",
    title: l.command.replace(/^#\s*/, "").split(" ")[0] + " cannot be changed at runtime",
    resource: l.command.replace(/^#\s*/, "").split(" ")[0],
    detail: l.note ?? "",
    fix: "Edit the file and restart. CONFIG SET errors on a read-only parameter rather than silently ignoring it, so nothing here fails quietly."
  }));
  findings.push({
    id: "CONF-NOT-PERSISTED",
    severity: "high",
    lens: "reliability",
    title: "CONFIG SET does not survive a restart",
    resource: "all of them",
    detail: "Every one of these changes memory only. A restart reverts to whatever is in the file, which is the classic incident: a fix applied live at 3am, forgotten, and undone by an unrelated restart weeks later.",
    fix: "Run CONFIG REWRITE afterwards to write the running config back to the file, or make the same edit in the file by hand. CONFIG REWRITE needs Redis to have been started with a config file."
  });
  return {
    verdict: ok(
      `${lines.filter((l) => l.runtime).length} of ${lines.length} directives are settable at runtime`,
      `${restartOnly.length} require a restart and are commented out below.`
    ),
    findings,
    formatted: lines.map((l) => l.note === void 0 ? l.command : `${l.command}
#   ${l.note}`).join("\n"),
    formattedLabel: "CONFIG SET commands",
    formattedApply: false
  };
}
function aclReport(input, auditOnly) {
  if (input.trim() === "") return empty("Paste an ACL rule line, for example: user app on >secret ~app:* +@read +@write");
  const users = input.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
  const findings = [];
  const blocks = [];
  for (const [i, line] of users.entries()) {
    const user = parseAclRules(line);
    const label = user.username ?? `rule set ${i + 1}`;
    for (const err of user.errors) {
      findings.push({
        id: "ACL-PARSE",
        severity: "high",
        lens: "validity",
        title: err,
        resource: label,
        line: i + 1,
        detail: "ACL SETUSER applies rules atomically: if any rule is rejected, none of them are applied and the user is left as it was.",
        fix: "Correct the rule. A typo in a category name is the usual cause."
      });
    }
    for (const f of auditAcl(user, line)) {
      findings.push({
        id: f.id,
        severity: f.severity,
        lens: f.id.includes("ORDER") || f.id.includes("NOKEYS") ? "validity" : "security",
        title: f.title,
        resource: label,
        line: i + 1,
        detail: f.detail,
        fix: f.fix
      });
    }
    if (!auditOnly) {
      blocks.push(
        `${label}
${user.rules.map((r) => `  ${r.raw.padEnd(18)} ${r.detail}`).join("\n")}
  --
  can log in:   ${user.enabled ? "yes" : "NO, the user is off"}
  passwords:    ${user.nopass ? "nopass, so ANY password works" : user.passwordCount}
  key access:   ${user.keyPatterns.length === 0 ? "none" : user.keyPatterns.join(", ")}
  channels:     ${user.channelPatterns.length === 0 ? "none" : user.channelPatterns.join(", ")}
  commands:     ${user.commandRules.length === 0 ? "none" : user.commandRules.join(" ")}`
      );
    }
  }
  const criticals = findings.filter((f) => f.severity === "critical").length;
  return {
    verdict: criticals > 0 ? bad(`${criticals} critical problem${criticals === 1 ? "" : "s"}`, "This rule set does not grant what it appears to.") : ok(
      `${users.length} rule set${users.length === 1 ? "" : "s"} read`,
      "Rules apply strictly left to right, so a later grant overwrites an earlier revocation."
    ),
    findings,
    formatted: blocks.join("\n\n"),
    formattedLabel: "What each rule does, in order",
    formattedApply: false
  };
}
function analyzeAclDecode(input) {
  return aclReport(input, false);
}
function analyzeAclValidate(input) {
  const result = aclReport(input, true);
  return {
    ...result,
    formatted: `Categories Redis ships:
${Object.entries(ACL_CATEGORIES).map(([k, v]) => `  @${k.padEnd(14)} ${v}`).join("\n")}`,
    formattedLabel: "ACL categories",
    formattedApply: false
  };
}
function analyzeInfo(input) {
  if (input.trim() === "") return empty("Paste the output of INFO, or INFO all.");
  const parsed = parseInfo(input);
  if (parsed.fields.size === 0) {
    return {
      verdict: bad("No INFO fields found", "Expected lines of the form field:value, with # Section headers."),
      findings: []
    };
  }
  const derived2 = deriveInfo(parsed);
  const findings = derived2.filter((d) => d.concern !== void 0).map((d) => ({
    id: `INFO-${d.label.toUpperCase().replace(/[^A-Z]+/g, "-")}`,
    severity: d.concern,
    lens: "reliability",
    title: `${d.label}: ${d.value}`,
    resource: d.label,
    detail: d.note,
    fix: "See the note. Most of these need a second sample to distinguish a trend from a total."
  }));
  findings.push({
    id: "INFO-CUMULATIVE",
    severity: "info",
    lens: "reliability",
    title: "Most INFO counters are totals since startup, not rates",
    resource: "stats",
    detail: "keyspace_hits, expired_keys, evicted_keys and total_commands_processed all count from the last CONFIG RESETSTAT or restart. A single sample cannot show a problem that began an hour ago on an instance that has been up for a month.",
    fix: "Take two samples a minute apart and compare. The difference is the rate; the absolute number rarely is."
  });
  const table = derived2.map((d) => `${d.label.padEnd(34)} ${d.value.padEnd(18)} ${d.concern ?? ""}`).join("\n");
  const notes = derived2.map((d) => `${d.label}
  ${d.note}`).join("\n\n");
  return {
    verdict: ok(
      `${parsed.fields.size} fields across ${parsed.sections.size} sections`,
      `${findings.length - 1} thing${findings.length - 1 === 1 ? "" : "s"} worth looking at.`
    ),
    findings,
    formatted: `metric                             value              concern
${table}

--- what each one means ---

${notes}`,
    formattedLabel: "Derived metrics",
    formattedApply: false
  };
}
function analyzeSlowlog(input) {
  if (input.trim() === "") return empty("Paste the output of SLOWLOG GET.");
  const { entries, unparsed } = parseSlowlog(input);
  if (entries.length === 0) {
    return {
      verdict: bad(
        "No slow log entries found",
        "Expected redis-cli SLOWLOG GET output: a numbered list where each entry has an id, a timestamp and a duration in microseconds."
      ),
      findings: []
    };
  }
  const findings = [];
  const byCommand = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const name = (e.command[0] ?? "?").toUpperCase();
    const agg = byCommand.get(name) ?? { count: 0, total: 0, worst: 0 };
    agg.count += 1;
    agg.total += e.microseconds;
    agg.worst = Math.max(agg.worst, e.microseconds);
    byCommand.set(name, agg);
  }
  for (const [name, agg] of [...byCommand.entries()].sort((a, b) => b[1].total - a[1].total)) {
    const cause = SLOW_CAUSES[name];
    const worstMs = agg.worst / 1e3;
    findings.push({
      id: `SLOWLOG-${name}`,
      severity: worstMs > 100 ? "high" : worstMs > 10 ? "medium" : "low",
      lens: "reliability",
      title: `${name}: ${agg.count} entr${agg.count === 1 ? "y" : "ies"}, worst ${worstMs.toFixed(1)} ms`,
      resource: name,
      detail: (cause ?? "No specific known cause for this command; the cost is most likely the size of the value or the result set.") + " Redis is single threaded, so this is time during which every other client waited.",
      fix: cause !== void 0 ? "See above." : "Check the size of the key involved with MEMORY USAGE or the type-specific length command.",
      evidence: entries.filter((e) => (e.command[0] ?? "").toUpperCase() === name).slice(0, 3).map((e) => `${(e.microseconds / 1e3).toFixed(1)} ms  ${e.command.join(" ").slice(0, 90)}`).join("\n")
    });
  }
  const total = entries.reduce((n, e) => n + e.microseconds, 0);
  const worst = entries.reduce((m, e) => e.microseconds > m.microseconds ? e : m, entries[0]);
  if (unparsed > 0) {
    findings.push({
      id: "SLOWLOG-UNPARSED",
      severity: "info",
      lens: "validity",
      title: `${unparsed} block${unparsed === 1 ? "" : "s"} could not be read`,
      resource: "input",
      detail: "SLOWLOG GET has no stable machine format, so an unusual client or a truncated paste can produce blocks this cannot interpret.",
      fix: "Paste the raw redis-cli output without reformatting it."
    });
  }
  findings.push({
    id: "SLOWLOG-WINDOW",
    severity: "info",
    lens: "reliability",
    title: "The slow log is a small ring buffer",
    resource: "slowlog-max-len",
    detail: "It keeps slowlog-max-len entries, 128 by default, and older ones are discarded. On a busy instance that can be seconds of history, so an empty slow log is not evidence that nothing is slow.",
    fix: "Raise slowlog-max-len, and lower slowlog-log-slower-than from its 10000 microsecond default if you are hunting something smaller."
  });
  const rows = entries.sort((a, b) => b.microseconds - a.microseconds).slice(0, 25).map(
    (e) => `${(e.microseconds / 1e3).toFixed(2).padStart(10)} ms  ${new Date(e.timestamp * 1e3).toISOString()}  ${e.command.join(" ").slice(0, 70)}`
  ).join("\n");
  return {
    verdict: ok(
      `${entries.length} entries, worst ${(worst.microseconds / 1e3).toFixed(1)} ms`,
      `${(total / 1e3).toFixed(1)} ms of blocking in total across the captured window.`
    ),
    findings,
    formatted: `  duration  when                      command
${rows}`,
    formattedLabel: "Slowest first",
    formattedApply: false
  };
}
function clusterFindings(input) {
  const parsed = parseClusterNodes(input);
  const health2 = assessCluster(parsed.nodes);
  const findings = [];
  for (const e of parsed.errors) {
    findings.push({
      id: "CLUSTER-PARSE",
      severity: "high",
      lens: "validity",
      title: e.message,
      resource: `line ${e.line}`,
      line: e.line,
      detail: "A CLUSTER NODES line has at least eight space-separated fields before the slot list.",
      fix: "Paste the raw output of CLUSTER NODES without reformatting."
    });
  }
  const covered = health2.totalCovered;
  if (parsed.nodes.length > 0 && covered < 16384) {
    findings.push({
      id: "CLUSTER-GAPS",
      severity: "critical",
      lens: "reliability",
      title: `${(16384 - covered).toLocaleString("en-US")} slots are unassigned`,
      resource: "slot coverage",
      detail: "A cluster with any unassigned slot refuses to serve requests for it. With cluster-require-full-coverage set to yes, the default, the whole cluster stops serving rather than only the missing range.",
      fix: `Assign the missing slots with CLUSTER ADDSLOTS or redis-cli --cluster fix. Missing: ${formatRanges(health2.gaps)}.`,
      evidence: formatRanges(health2.gaps, 12)
    });
  }
  for (const overlap2 of health2.overlaps.slice(0, 5)) {
    findings.push({
      id: "CLUSTER-OVERLAP",
      severity: "critical",
      lens: "reliability",
      title: `Slot ${overlap2.slot} is claimed by ${overlap2.nodes.length} nodes`,
      resource: `slot ${overlap2.slot}`,
      detail: "Two primaries believe they own the same slot. The higher config epoch wins eventually, but until the cluster converges, requests route inconsistently.",
      fix: "Let the cluster settle, then verify with redis-cli --cluster check. A split brain that does not resolve needs manual intervention."
    });
  }
  for (const node of parsed.nodes.filter((n) => n.isFailed || n.isFailing)) {
    findings.push({
      id: node.isFailed ? "CLUSTER-FAIL" : "CLUSTER-PFAIL",
      severity: node.isFailed ? "critical" : "high",
      lens: "reliability",
      title: `${node.host}:${node.port} is marked ${node.isFailed ? "fail" : "fail? (possibly failing)"}`,
      resource: node.id.slice(0, 12),
      line: node.line,
      detail: node.isFailed ? "A quorum of primaries agreed this node is down. If it held slots and has no replica, those slots are unserved." : "One node reported this as unreachable but no quorum has agreed yet. This is often transient; if it persists it becomes fail.",
      fix: "Check the node itself and the cluster bus port, which is the client port plus 10000 and is a separate firewall rule people routinely miss."
    });
  }
  for (const master of health2.mastersWithoutReplica) {
    findings.push({
      id: "CLUSTER-NO-REPLICA",
      severity: "high",
      lens: "reliability",
      title: `${master.host}:${master.port} holds ${master.slotCount.toLocaleString("en-US")} slots with no replica`,
      resource: master.id.slice(0, 12),
      line: master.line,
      detail: "If this node fails there is nothing to promote, so its slots become unavailable and, with cluster-require-full-coverage on, take the whole cluster down with them.",
      fix: "Add a replica. A cluster with no replicas has no failover, only detection."
    });
  }
  for (const orphan of health2.orphanReplicas) {
    findings.push({
      id: "CLUSTER-ORPHAN",
      severity: "medium",
      lens: "reliability",
      title: `${orphan.host}:${orphan.port} is a replica of a primary not in this output`,
      resource: orphan.id.slice(0, 12),
      line: orphan.line,
      detail: "Either the primary is missing from the paste, or this replica is following a node the cluster no longer knows.",
      fix: "Confirm the full CLUSTER NODES output was pasted, then check with CLUSTER NODES on the replica itself."
    });
  }
  if (health2.resharding) {
    findings.push({
      id: "CLUSTER-RESHARDING",
      severity: "info",
      lens: "reliability",
      title: "A resharding is in progress",
      resource: "migrating / importing",
      detail: "Slots in brackets are migrating or importing and are NOT counted as owned. During a migration, a key already moved answers with ASK rather than MOVED, and a client must send ASKING and retry once WITHOUT updating its slot map.",
      fix: "Nothing to fix if this is expected. If it has been stuck, redis-cli --cluster fix resolves a half-finished migration."
    });
  }
  return { findings, health: health2, nodes: parsed };
}
function analyzeClusterNodes(input) {
  if (input.trim() === "") return empty("Paste the output of CLUSTER NODES.");
  const { findings, health: health2, nodes } = clusterFindings(input);
  if (nodes.nodes.length === 0) {
    return { verdict: bad("No nodes found", "Expected CLUSTER NODES output."), findings };
  }
  const rows = nodes.nodes.map(
    (n) => `${n.id.slice(0, 8)}  ${`${n.host}:${n.port}`.padEnd(24)} ${(n.isMaster ? "primary" : "replica").padEnd(8)} ${n.linkState.padEnd(10)} ${String(n.slotCount).padStart(6)}  ${formatRanges(n.slots, 3)}${n.isMyself ? "  (myself)" : ""}`
  ).join("\n");
  return {
    verdict: health2.totalCovered === 16384 ? ok(
      `${health2.masters.length} primaries, ${health2.replicas.length} replicas, all 16,384 slots covered`,
      "Coverage is complete, which is the precondition for the cluster serving at all."
    ) : bad(
      `${(16384 - health2.totalCovered).toLocaleString("en-US")} slots unassigned`,
      "The cluster will refuse requests for the missing slots."
    ),
    findings,
    formatted: `id        endpoint                 role     link       slots  ranges
${rows}`,
    formattedLabel: "Nodes",
    formattedApply: false
  };
}
function analyzeClusterSlots(input) {
  if (input.trim() === "") return empty("Paste the output of CLUSTER NODES.");
  const { findings, health: health2, nodes } = clusterFindings(input);
  if (nodes.nodes.length === 0) {
    return { verdict: bad("No nodes found", "Expected CLUSTER NODES output."), findings };
  }
  const masters = health2.masters.filter((m) => m.slotCount > 0);
  const ideal = masters.length === 0 ? 0 : 16384 / masters.length;
  const rows = masters.map((m) => {
    const pct = m.slotCount / 16384 * 100;
    const skew = ideal === 0 ? 0 : (m.slotCount - ideal) / ideal * 100;
    const bar = "#".repeat(Math.max(0, Math.round(pct / 2)));
    return `${`${m.host}:${m.port}`.padEnd(24)} ${String(m.slotCount).padStart(6)}  ${pct.toFixed(1).padStart(5)}%  ${skew >= 0 ? "+" : ""}${skew.toFixed(0)}%  ${bar}`;
  }).join("\n");
  const worstSkew = masters.reduce((w, m) => {
    const skew = ideal === 0 ? 0 : Math.abs((m.slotCount - ideal) / ideal) * 100;
    return Math.max(w, skew);
  }, 0);
  if (worstSkew > 15 && masters.length > 1) {
    findings.push({
      id: "CLUSTER-SKEW",
      severity: "medium",
      lens: "reliability",
      title: `Slot distribution is up to ${worstSkew.toFixed(0)}% away from even`,
      resource: "slot distribution",
      detail: "Slots are not keys. An even slot split does not mean an even key split or an even load split, and an uneven slot split makes that worse. A hash tag concentrating many keys on one tag lands them all in one slot, which no rebalancing can spread.",
      fix: "redis-cli --cluster rebalance evens the slot counts. It does not help if the imbalance is really key distribution within slots."
    });
  }
  return {
    verdict: health2.totalCovered === 16384 ? ok(
      `${masters.length} primaries sharing 16,384 slots`,
      `Ideal share is ${Math.round(ideal).toLocaleString("en-US")} slots each; the widest deviation is ${worstSkew.toFixed(0)}%.`
    ) : bad(
      `Only ${health2.totalCovered.toLocaleString("en-US")} of 16,384 slots are assigned`,
      `Unassigned: ${formatRanges(health2.gaps, 8)}.`
    ),
    findings,
    formatted: `endpoint                  slots   share   skew  distribution
${rows}${health2.gaps.length > 0 ? `

unassigned: ${formatRanges(health2.gaps, 20)}` : ""}`,
    formattedLabel: "Slot distribution",
    formattedApply: false
  };
}
function analyzeKeyspaceFlags(input) {
  const text = input.trim().replace(/^notify-keyspace-events\s+/i, "").replace(/^["']|["']$/g, "");
  if (text === "") {
    return empty("Enter a flag string such as KEA, or Ex, or paste the whole notify-keyspace-events line.");
  }
  const parsed = parseKeyspaceFlags(text);
  const findings = [];
  for (const u of parsed.unknown) {
    findings.push({
      id: "NOTIFY-UNKNOWN",
      severity: "high",
      lens: "validity",
      title: `"${u}" is not a keyspace notification flag`,
      resource: u,
      detail: `Redis rejects the whole value if any character is not a flag. Valid flags are ${KEYSPACE_FLAGS.map((f) => f.flag).join(" ")}.`,
      fix: "Remove the character. Case matters: K and k are not the same, and only the uppercase forms listed are valid."
    });
  }
  if (!parsed.hasChannel && parsed.flags.length > 0) {
    findings.push({
      id: "NOTIFY-NO-CHANNEL",
      severity: "critical",
      lens: "validity",
      title: "No K or E, so nothing is published at all",
      resource: text,
      detail: "K and E select which channel family events go to. Without at least one of them, every event class you selected is computed and published nowhere. This is the single most common mistake with this setting, and it produces total silence rather than an error.",
      fix: "Add K for __keyspace@<db>__ channels, E for __keyevent@<db>__ channels, or both."
    });
  }
  if (parsed.flags.includes("A")) {
    findings.push({
      id: "NOTIFY-A-INCOMPLETE",
      severity: "medium",
      lens: "validity",
      title: "A is not everything: it excludes n and m",
      resource: "A",
      detail: "A expands to g$lshzxetd. It deliberately leaves out n (new key) and m (key miss) because both are very high volume. Anyone who set A expecting key-miss events is receiving none.",
      fix: "Add m or n explicitly if you need them, and be aware of the volume before you do."
    });
  }
  if (parsed.flags.includes("m")) {
    findings.push({
      id: "NOTIFY-KEYMISS",
      severity: "medium",
      lens: "cost",
      title: "Key-miss events fire on every read that finds nothing",
      resource: "m",
      detail: "On a cache, misses are a large fraction of reads, so this can publish more messages than the workload itself.",
      fix: "Confirm a subscriber exists and can keep up. An unread pub/sub message is discarded, but producing it still costs."
    });
  }
  if (parsed.flags.includes("x")) {
    findings.push({
      id: "NOTIFY-EXPIRED-LATE",
      severity: "info",
      lens: "reliability",
      title: "Expired events are not fired when the TTL passes",
      resource: "x",
      detail: "Redis fires the expired event when the key is actually deleted, which happens either lazily on the next access or via a sampling cycle that runs ten times a second over a subset of keys. A key with a long-passed TTL that nobody touches can wait a noticeable time for its event.",
      fix: "Do not use expired events as a timer. If exact timing matters, a sorted set keyed by expiry that you poll gives you control over the precision."
    });
  }
  findings.push({
    id: "NOTIFY-NOT-RELIABLE",
    severity: "info",
    lens: "reliability",
    title: "Keyspace notifications are fire and forget",
    resource: "delivery",
    detail: "They are ordinary pub/sub, so a message published while no subscriber is connected is gone. There is no buffer, no replay and no acknowledgement. A disconnect of any length is silent data loss for the consumer.",
    fix: "For anything that must not be missed, use a stream and a consumer group, which does have acknowledgement and replay."
  });
  const table = KEYSPACE_FLAGS.filter((f) => f.flag !== "A").map((f) => {
    const on = parsed.expanded.includes(f.flag);
    return `  ${on ? "ON " : "   "} ${f.flag}  ${f.label.padEnd(24)} ${f.detail}`;
  }).join("\n");
  const channels = [];
  if (parsed.flags.includes("K")) channels.push("__keyspace@0__:<key>  ->  message is the event name");
  if (parsed.flags.includes("E")) channels.push("__keyevent@0__:<event>  ->  message is the key name");
  return {
    verdict: parsed.hasChannel ? ok(
      `${parsed.expanded.filter((f) => f !== "K" && f !== "E").length} event classes on ${parsed.flags.includes("K") && parsed.flags.includes("E") ? "both channel families" : "one channel family"}`,
      `Effective flags: ${parsed.expanded.join("")}`
    ) : bad("Nothing will be published", "No K or E flag, so there is no channel to publish to."),
    findings,
    formatted: (channels.length > 0 ? `channels
${channels.map((c) => `  ${c}`).join("\n")}

` : "") + `event classes
${table}`,
    formattedLabel: "What this flag string selects",
    formattedApply: false
  };
}

// src/lib/tools/__check-redis-ops.ts
var failures = [];
var pass = 0;
function same(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass += 1;
  else failures.push(`${label}
       expected ${e}
       got      ${a}`);
}
function ok2(label, condition) {
  if (condition) pass += 1;
  else failures.push(label);
}
var hasId = (r, id) => r.findings.some((f) => f.id === id);
same("plain split", splitConfLine("maxmemory 2gb").args, ["maxmemory", "2gb"]);
same("quoted empty value", splitConfLine('save ""').args, ["save", ""]);
same("quoted value with a space", splitConfLine('requirepass "a b"').args, ["requirepass", "a b"]);
same("single quotes", splitConfLine("requirepass 'a b'").args, ["requirepass", "a b"]);
same("escape inside double quotes", splitConfLine('x "a\\"b"').args, ["x", 'a"b']);
same("escaped newline", splitConfLine('x "a\\nb"').args, ["x", "a\nb"]);
same("multiple args", splitConfLine("save 900 1").args, ["save", "900", "1"]);
same("collapses whitespace", splitConfLine("save   900    1").args, ["save", "900", "1"]);
ok2("unbalanced quote is an error", splitConfLine('x "abc').error !== void 0);
same("empty line", splitConfLine("").args, []);
var CONF = `# comment
port 6379
maxmemory 1gb
maxmemory 2gb
save 900 1
save 300 10
save ""
appendonly yes
bind 127.0.0.1 ::1
`;
var conf = parseRedisConf(CONF);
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
var sets = toConfigSet(parseRedisConf("maxmemory 1gb\nport 6380\ndatabases 32"));
ok2("maxmemory is runtime", sets.some((s) => s.command === "CONFIG SET maxmemory 1gb" && s.runtime));
ok2("port is not runtime", sets.some((s) => s.command.startsWith("# port") && !s.runtime));
ok2("databases is not runtime", sets.some((s) => s.command.startsWith("# databases") && !s.runtime));
ok2('save "" is quoted back', toConfigSet(parseRedisConf('save ""')).some((s) => s.command.includes('""')));
var good = parseAclRules("user app on >pw ~app:* +@read +@write");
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
ok2("a bad category is an error", parseAclRules("+@nosuchcategory").errors.length > 0);
ok2("a real category is not", parseAclRules("+@dangerous").errors.length === 0);
ok2("garbage is an error", parseAclRules("on \xA3\xA3\xA3").errors.length > 0);
ok2("a selector is recognised", parseAclRules("(+GET ~k:*)").rules.some((r) => r.kind === "selector"));
var wrongOrder = parseAclRules("user bad on >pw ~* -@dangerous +@all");
var rightOrder = parseAclRules("user good on >pw ~* +@all -@dangerous");
ok2(
  "a revocation before +@all is reported",
  auditAcl(wrongOrder, "").some((f) => f.id === "ACL-ORDER")
);
ok2(
  "a revocation AFTER +@all is not reported",
  !auditAcl(rightOrder, "").some((f) => f.id === "ACL-ORDER")
);
var twoAlls = parseAclRules("user x on >p ~* +@all -@dangerous +@all");
ok2(
  "a revocation between two +@all is still reported",
  auditAcl(twoAlls, "").some((f) => f.id === "ACL-ORDER")
);
var revokeLast = parseAclRules("user x on >p ~* +@all +@all -@dangerous");
ok2(
  "two +@all followed by a revocation is fine",
  !auditAcl(revokeLast, "").some((f) => f.id === "ACL-ORDER")
);
ok2("nopass is critical", auditAcl(parseAclRules("on nopass"), "").some((f) => f.id === "ACL-NOPASS" && f.severity === "critical"));
ok2("an off user with nopass is not flagged as nopass", !auditAcl(parseAclRules("off nopass"), "").some((f) => f.id === "ACL-NOPASS"));
ok2("cleartext password is flagged", auditAcl(parseAclRules("on >secret"), "on >secret").some((f) => f.id === "ACL-CLEARTEXT"));
ok2("a hashed password is not", !auditAcl(parseAclRules("on #abc"), "on #abc").some((f) => f.id === "ACL-CLEARTEXT"));
ok2("commands with no keys is flagged", auditAcl(parseAclRules("on >p +@all"), "").some((f) => f.id === "ACL-NOKEYS"));
ok2("commands with keys is not", !auditAcl(parseAclRules("on >p ~* +@all"), "").some((f) => f.id === "ACL-NOKEYS"));
ok2("superuser is flagged", auditAcl(parseAclRules("on >p ~* +@all"), "").some((f) => f.id === "ACL-SUPERUSER"));
var INFO = `# Server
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
var info = parseInfo(INFO);
same("sections are found", info.sections.size, 6);
same("fields are flat too", info.fields.get("redis_version"), "7.2.4");
same("a numeric field", info.fields.get("connected_clients"), "50");
same("a value containing a colon survives", parseInfo("db0:keys=1,expires=0").fields.get("db0"), "keys=1,expires=0");
var derived = deriveInfo(info);
var byLabel = (l) => derived.find((d) => d.label === l);
same("hit ratio is computed", byLabel("Cache hit ratio")?.value, "90.00%");
same("memory against maxmemory", byLabel("Memory used against maxmemory")?.value, "50.0%");
ok2("a healthy fragmentation ratio is not a concern", byLabel("Memory fragmentation ratio")?.concern === void 0);
var swapping = deriveInfo(parseInfo("mem_fragmentation_ratio:0.65"));
same("below 1 is critical", swapping[0].concern, "critical");
ok2("and says swap", (swapping[0].note ?? "").toLowerCase().includes("swap"));
var noMax = deriveInfo(parseInfo("used_memory:100\nmaxmemory:0"));
ok2("maxmemory 0 is reported as unset", noMax.some((d) => d.label === "maxmemory" && d.value === "not set"));
var failedSave = deriveInfo(parseInfo("rdb_last_bgsave_status:err"));
same("a failed bgsave is critical", failedSave[0].concern, "critical");
ok2("and mentions refusing writes", (failedSave[0].note ?? "").includes("REFUSE"));
var brokenLink = deriveInfo(parseInfo("role:slave\nmaster_link_status:down"));
ok2("a down replication link is critical", brokenLink.some((d) => d.concern === "critical"));
same("no reads yet is handled", deriveInfo(parseInfo("keyspace_hits:0\nkeyspace_misses:0"))[0].value, "no reads yet");
var SLOWLOG = `1) 1) (integer) 14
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
var slow = parseSlowlog(SLOWLOG);
same("two entries", slow.entries.length, 2);
same("id", slow.entries[0].id, 14);
same("duration in microseconds", slow.entries[0].microseconds, 15e3);
same("command is captured", slow.entries[0].command[0], "KEYS");
same("client address is separated out", slow.entries[0].client, "127.0.0.1:53892");
same("second entry duration", slow.entries[1].microseconds, 25e4);
same("empty input yields nothing", parseSlowlog("").entries.length, 0);
same("garbage yields nothing", parseSlowlog("hello world").entries.length, 0);
same(
  "two integers is not an entry",
  parseSlowlog("1) 1) (integer) 5\n   2) (integer) 1700000000").entries.length,
  0
);
same(
  "and is counted as unparsed",
  parseSlowlog("1) 1) (integer) 5\n   2) (integer) 1700000000").unparsed,
  1
);
same(
  "three integers is an entry",
  parseSlowlog("1) 1) (integer) 5\n   2) (integer) 1700000000\n   3) (integer) 99").entries.length,
  1
);
var NODES = `07c37df 127.0.0.1:30004@31004 slave e7d1eec 0 1426238317239 4 connected
67ed2db 127.0.0.1:30002@31002 master - 0 1426238316232 2 connected 5461-10922
292f8b3 127.0.0.1:30003@31003 master - 0 1426238318243 3 connected 10923-16383
e7d1eec 127.0.0.1:30001@31001 myself,master - 0 0 1 connected 0-5460`;
var cluster = parseClusterNodes(NODES);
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
same("a master has no primary", cluster.nodes[1].primaryId, void 0);
var health = assessCluster(cluster.nodes);
same("full coverage", health.totalCovered, 16384);
same("no gaps", health.gaps.length, 0);
same("no overlaps", health.overlaps.length, 0);
same("three masters", health.masters.length, 3);
same("one replica", health.replicas.length, 1);
same("two masters have no replica", health.mastersWithoutReplica.length, 2);
same("not resharding", health.resharding, false);
var missingOne = assessCluster(
  parseClusterNodes(
    `a 1.1.1.1:1@2 master - 0 0 1 connected 0-16382`
  ).nodes
);
same("one missing slot is detected", missingOne.totalCovered, 16383);
same("and located exactly", missingOne.gaps, [[16383, 16383]]);
var replicaWithSlots = assessCluster(
  parseClusterNodes(
    `a 1.1.1.1:1@2 master - 0 0 1 connected 0-8191
b 2.2.2.2:1@2 slave a 0 0 2 connected 8192-16383`
  ).nodes
);
same("a replica's slots are not coverage", replicaWithSlots.totalCovered, 8192);
same("so the rest is a gap", replicaWithSlots.gaps, [[8192, 16383]]);
var missingMiddle = assessCluster(
  parseClusterNodes(`a 1.1.1.1:1@2 master - 0 0 1 connected 0-100 200-16383`).nodes
);
same("an interior gap is found", missingMiddle.gaps, [[101, 199]]);
var missingFirst = assessCluster(
  parseClusterNodes(`a 1.1.1.1:1@2 master - 0 0 1 connected 1-16383`).nodes
);
same("a gap at slot 0 is found", missingFirst.gaps, [[0, 0]]);
var migrating = parseClusterNodes(
  `a 1.1.1.1:1@2 master - 0 0 1 connected 0-16383 [100->-b1234]
b 2.2.2.2:1@2 master - 0 0 2 connected [100-<-a1234]`
);
same("an exporting marker is not a slot", migrating.nodes[0].slotCount, 16384);
same("exporting is recorded", migrating.nodes[0].migrating.length, 1);
same("an importing marker is not a slot", migrating.nodes[1].slotCount, 0);
same("importing is recorded", migrating.nodes[1].importing.length, 1);
same("resharding is detected", assessCluster(migrating.nodes).resharding, true);
var overlap = assessCluster(
  parseClusterNodes(`a 1.1.1.1:1@2 master - 0 0 1 connected 0-100
b 2.2.2.2:1@2 master - 0 0 2 connected 50-150`).nodes
);
ok2("an overlap is detected", overlap.overlaps.length === 51);
same("a single slot is parsed", parseClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 42").nodes[0].slotCount, 1);
ok2("a short line is an error", parseClusterNodes("a b c").errors.length > 0);
ok2("an out-of-range slot is an error", parseClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 99999").errors.length > 0);
ok2("a reversed range is an error", parseClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 100-50").errors.length > 0);
same("a hostname is kept", parseClusterNodes("a 1.1.1.1:1@2,node1.example.com master - 0 0 1 connected").nodes[0].hostname, "node1.example.com");
same("fail flag", parseClusterNodes("a 1.1.1.1:1@2 master,fail - 0 0 1 disconnected").nodes[0].isFailed, true);
same("fail? flag", parseClusterNodes("a 1.1.1.1:1@2 master,fail? - 0 0 1 connected").nodes[0].isFailing, true);
same("ranges render compactly", formatRanges([[0, 10], [20, 20]]), "0-10, 20");
same("no ranges", formatRanges([]), "none");
same("KEA has a channel", parseKeyspaceFlags("KEA").hasChannel, true);
same("A alone has no channel", parseKeyspaceFlags("A").hasChannel, false);
same("K alone has a channel", parseKeyspaceFlags("K").hasChannel, true);
ok2("A expands to the classes", parseKeyspaceFlags("KA").expanded.includes("g"));
ok2("A does NOT include m", !parseKeyspaceFlags("KA").expanded.includes("m"));
ok2("A does NOT include n", !parseKeyspaceFlags("KA").expanded.includes("n"));
ok2("m can be added explicitly", parseKeyspaceFlags("KAm").expanded.includes("m"));
same("an unknown flag is reported", parseKeyspaceFlags("KEQ").unknown, ["Q"]);
same("duplicates collapse", parseKeyspaceFlags("KKK").flags, ["K"]);
same("empty is empty", parseKeyspaceFlags("").flags, []);
ok2("a duplicate directive is reported", hasId(analyzeConfValidate("maxmemory 1gb\nmaxmemory 2gb"), "CONF-DUPLICATE"));
ok2("a single directive is not", !hasId(analyzeConfValidate("maxmemory 1gb"), "CONF-DUPLICATE"));
ok2("an unbalanced quote fails the verdict", !analyzeConfValidate('requirepass "abc').verdict.ok);
ok2("a bad eviction policy is reported", hasId(analyzeConfValidate("maxmemory-policy allkeys-mru"), "CONF-POLICY"));
ok2("a good one is not", !hasId(analyzeConfValidate("maxmemory-policy allkeys-lru"), "CONF-POLICY"));
ok2("no auth is reported", hasId(analyzeConfLint("port 6379"), "REDIS-NOAUTH"));
ok2("requirepass silences it", !hasId(analyzeConfLint("requirepass hunter2"), "REDIS-NOAUTH"));
ok2("an ACL user silences it too", !hasId(analyzeConfLint("user app on >p ~* +@all"), "REDIS-NOAUTH"));
ok2("bind 0.0.0.0 is reported", hasId(analyzeConfLint("bind 0.0.0.0"), "REDIS-BIND-ALL"));
ok2("bind to a private address is not", !hasId(analyzeConfLint("bind 10.0.0.5"), "REDIS-BIND-ALL"));
ok2("protected-mode off with no password is critical", analyzeConfLint("protected-mode no").findings.some((f) => f.id === "REDIS-PROTECTED-OFF" && f.severity === "critical"));
ok2("no maxmemory is reported", hasId(analyzeConfLint("requirepass x"), "REDIS-NO-MAXMEMORY"));
ok2("maxmemory 0 counts as unset", hasId(analyzeConfLint("maxmemory 0"), "REDIS-NO-MAXMEMORY"));
ok2("the decimal suffix is reported", hasId(analyzeConfLint("maxmemory 1g"), "REDIS-MEM-DECIMAL"));
ok2("the binary suffix is not", !hasId(analyzeConfLint("maxmemory 1gb"), "REDIS-MEM-DECIMAL"));
ok2("noeviction with a limit is reported", hasId(analyzeConfLint("maxmemory 1gb"), "REDIS-NOEVICTION"));
ok2("allkeys-lru is not", !hasId(analyzeConfLint("maxmemory 1gb\nmaxmemory-policy allkeys-lru"), "REDIS-NOEVICTION"));
ok2("volatile- is warned about", hasId(analyzeConfLint("maxmemory 1gb\nmaxmemory-policy volatile-lru"), "REDIS-VOLATILE"));
ok2("disabled persistence is reported", hasId(analyzeConfLint('save ""\nappendonly no'), "REDIS-NO-PERSISTENCE"));
ok2("appendonly yes silences it", !hasId(analyzeConfLint('save ""\nappendonly yes'), "REDIS-NO-PERSISTENCE"));
ok2("fsync always is reported", hasId(analyzeConfLint("appendonly yes\nappendfsync always"), "REDIS-FSYNC-ALWAYS"));
ok2("CONFIG SET always warns about persistence", hasId(analyzeConfToConfigSet("maxmemory 1gb"), "CONF-NOT-PERSISTED"));
ok2("and about restart-only directives", hasId(analyzeConfToConfigSet("port 6380"), "CONF-RESTART"));
ok2("the ACL order trap reaches the report", hasId(analyzeAclDecode("user x on >p ~* -@dangerous +@all"), "ACL-ORDER"));
ok2("the decoder explains each rule", (analyzeAclDecode("user x on >p ~* +@all").formatted ?? "").includes("can log in"));
ok2("the validator lists categories", (analyzeAclValidate("on").formatted ?? "").includes("@dangerous"));
ok2("INFO produces derived metrics", (analyzeInfo(INFO).formatted ?? "").includes("Cache hit ratio"));
ok2("INFO always warns that counters are cumulative", hasId(analyzeInfo(INFO), "INFO-CUMULATIVE"));
ok2("INFO on junk fails cleanly", !analyzeInfo("not info output at all").verdict.ok);
ok2("SLOWLOG explains KEYS", hasId(analyzeSlowlog(SLOWLOG), "SLOWLOG-KEYS"));
ok2("SLOWLOG warns about the ring buffer", hasId(analyzeSlowlog(SLOWLOG), "SLOWLOG-WINDOW"));
ok2("SLOWLOG on junk fails cleanly", !analyzeSlowlog("hello").verdict.ok);
ok2("a healthy cluster passes", analyzeClusterNodes(NODES).verdict.ok);
ok2("a gap fails", !analyzeClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 0-16000").verdict.ok);
ok2("and is reported", hasId(analyzeClusterNodes("a 1.1.1.1:1@2 master - 0 0 1 connected 0-16000"), "CLUSTER-GAPS"));
ok2("a master with no replica is reported", hasId(analyzeClusterNodes(NODES), "CLUSTER-NO-REPLICA"));
ok2("the slot view reports skew", hasId(analyzeClusterSlots("a 1.1.1.1:1@2 master - 0 0 1 connected 0-15000\nb 2.2.2.2:1@2 master - 0 0 2 connected 15001-16383"), "CLUSTER-SKEW"));
ok2("an even split is not skewed", !hasId(analyzeClusterSlots("a 1.1.1.1:1@2 master - 0 0 1 connected 0-8191\nb 2.2.2.2:1@2 master - 0 0 2 connected 8192-16383"), "CLUSTER-SKEW"));
ok2("A alone is critical", hasId(analyzeKeyspaceFlags("A"), "NOTIFY-NO-CHANNEL"));
ok2("KEA is not", !hasId(analyzeKeyspaceFlags("KEA"), "NOTIFY-NO-CHANNEL"));
ok2("A is explained as incomplete", hasId(analyzeKeyspaceFlags("KEA"), "NOTIFY-A-INCOMPLETE"));
ok2("the whole config line is accepted", analyzeKeyspaceFlags('notify-keyspace-events "KEA"').verdict.ok);
ok2("an unknown flag is reported", hasId(analyzeKeyspaceFlags("KEQ"), "NOTIFY-UNKNOWN"));
ok2("delivery is always caveated", hasId(analyzeKeyspaceFlags("KEA"), "NOTIFY-NOT-RELIABLE"));
var NUL = String.fromCharCode(0);
var HOSTILE = [
  "",
  "   ",
  "\n\n\n",
  "#only a comment",
  NUL,
  "\r\n",
  "x".repeat(6e4),
  "a ".repeat(2e4),
  '"'.repeat(500),
  "1) ".repeat(3e3),
  ":".repeat(2e3),
  "<script>alert(1)</script>",
  "'; DROP TABLE x; --",
  "a 1.1.1.1:1@2 master - 0 0 1 connected " + "0-16383 ".repeat(500),
  "user " + "x".repeat(1e4),
  "%".repeat(300),
  "~".repeat(300),
  "999999999999999999999999999",
  "-1",
  "NaN",
  "Infinity"
];
var survived = 0;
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
    failures.push(`hostile input threw on ${JSON.stringify(input).slice(0, 40)}
       ${String(error)}`);
  }
}
same("every hostile input returns a verdict", survived, HOSTILE.length);
console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0 ? `${pass}/${pass} redis ops checks passed` : `${pass}/${pass + failures.length} redis ops checks passed, ${failures.length} FAILED`
);
if (failures.length > 0) process.exitCode = 1;
