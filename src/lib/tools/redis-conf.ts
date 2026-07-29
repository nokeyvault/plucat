// redis.conf: parsing, and the directive metadata the tools around it need.
//
// The file format is deliberately simple and has exactly three details that
// matter, all of which a naive line splitter gets wrong:
//
//   1. **Values can be quoted**, and a quoted value can contain spaces. This is
//      how `save ""` disables snapshotting entirely and how a password with a
//      space is written. Splitting on whitespace turns `save ""` into a
//      directive with one empty argument, which reads as "no snapshots" only if
//      the quoting was understood in the first place.
//   2. **Some directives ACCUMULATE rather than replace.** `save` appears once
//      per schedule, `client-output-buffer-limit` once per class and
//      `rename-command` once per command. Treating the file as a map keyed by
//      directive name silently drops all but the last, which for `save` means
//      reporting the wrong persistence policy.
//   3. **The last occurrence of a scalar directive wins.** Redis does not warn
//      about a duplicate, so a file with `maxmemory` set twice uses the second
//      and the first is invisible. That is worth reporting, because it is
//      almost always an editing accident.
//
// Directive names are case insensitive. Values are not.

export interface ConfDirective {
  name: string;
  /** Lower-cased name, which is what everything else keys on. */
  key: string;
  args: string[];
  /** The raw value as written, for echoing back. */
  raw: string;
  line: number;
}

export interface ConfParse {
  directives: ConfDirective[];
  /** Scalar lookup, last occurrence wins, matching Redis. */
  map: Map<string, ConfDirective>;
  /** Directives that legitimately appear more than once. */
  multi: Map<string, ConfDirective[]>;
  /** Scalar directives written more than once, which is usually a mistake. */
  duplicates: Array<{ key: string; lines: number[] }>;
  includes: string[];
  errors: Array<{ line: number; message: string }>;
}

/** Directives where repetition is the intended syntax rather than an override. */
export const ACCUMULATING = new Set([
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
  "notify-keyspace-events",
]);

/**
 * Split a config line the way Redis's `sdssplitargs` does.
 *
 * Handles double quotes with escapes, single quotes without, and treats an
 * unbalanced quote as an error rather than silently consuming the rest of the
 * line, because Redis refuses to start on one.
 */
export function splitConfLine(line: string): { args: string[]; error?: string } {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i += 1;
    if (i >= line.length) break;

    let current = "";
    let inQuote: '"' | "'" | null = null;
    let closed = false;

    if (line[i] === '"' || line[i] === "'") {
      inQuote = line[i] as '"' | "'";
      i += 1;
    }

    while (i < line.length) {
      const ch = line[i];
      if (inQuote === '"' && ch === "\\" && i + 1 < line.length) {
        const next = line[i + 1];
        const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", a: "\x07" };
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

export function parseRedisConf(input: string): ConfParse {
  const directives: ConfDirective[] = [];
  const errors: ConfParse["errors"] = [];
  const includes: string[] = [];

  for (const [index, rawLine] of input.split("\n").entries()) {
    const line = index + 1;
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const { args, error } = splitConfLine(trimmed);
    if (error !== undefined) {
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
      line,
    });
  }

  const map = new Map<string, ConfDirective>();
  const multi = new Map<string, ConfDirective[]>();
  const seen = new Map<string, number[]>();

  for (const d of directives) {
    if (ACCUMULATING.has(d.key)) {
      const list = multi.get(d.key) ?? [];
      list.push(d);
      multi.set(d.key, list);
    } else {
      map.set(d.key, d); // last wins, as Redis does
      seen.set(d.key, [...(seen.get(d.key) ?? []), d.line]);
    }
  }

  const duplicates = [...seen.entries()]
    .filter(([, ls]) => ls.length > 1)
    .map(([key, ls]) => ({ key, lines: ls }));

  return { directives, map, multi, duplicates, includes, errors };
}

// --- directive metadata -----------------------------------------------------

export interface DirectiveInfo {
  /** Can CONFIG SET change it without a restart? */
  runtime: boolean;
  /** What it does, in one line. */
  summary: string;
  /** Ships as, when there is a single meaningful default. */
  default?: string;
}

/**
 * The directives these tools reason about.
 *
 * Deliberately NOT an attempt at all ~200. A partial list that is right is more
 * useful than a full one that is guessed, and everything here is checked
 * against redis.conf and the CONFIG SET documentation. Anything absent is
 * reported as unknown rather than assumed to be settable at runtime, because
 * telling somebody they can change `appendonly` live when they cannot is worse
 * than saying nothing.
 */
export const DIRECTIVES: Record<string, DirectiveInfo> = {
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
  "acl-pubsub-default": { runtime: true, summary: "Whether new ACL users get all channels by default", default: "resetchannels" },
};

/** Eviction policies Redis accepts, with what each actually does. */
export const EVICTION_POLICIES: Record<string, string> = {
  noeviction: "Refuse writes with OOM once maxmemory is reached. Reads still work. This is the default and is correct for a datastore, wrong for a cache.",
  "allkeys-lru": "Evict any key, least recently used first. The usual choice for a pure cache.",
  "allkeys-lfu": "Evict any key, least frequently used first. Better than LRU when a small set of keys is hot over a long period.",
  "allkeys-random": "Evict any key at random. Cheaper than LRU and worse at keeping the useful ones.",
  "volatile-lru": "Evict only keys that have a TTL, least recently used first. If nothing has a TTL this behaves as noeviction.",
  "volatile-lfu": "Evict only keys with a TTL, least frequently used first. Same trap as volatile-lru.",
  "volatile-random": "Evict only keys with a TTL, at random.",
  "volatile-ttl": "Evict only keys with a TTL, shortest remaining first.",
};

// --- keyspace notification flags --------------------------------------------
//
// notify-keyspace-events takes a string of single-character flags, and the two
// things people get wrong are both about what is NOT included:
//
//   1. **A alone does nothing.** A is an alias for the event CLASSES, but
//      without K or E there is no channel to publish on, so `notify-keyspace-events A`
//      produces silence. It needs at least one of K or E.
//   2. **A does not mean everything.** It expands to "g$lshzxetd" and
//      deliberately excludes m (key miss) and n (new key), because both are
//      high volume. Anyone who wrote A expecting key-miss events gets none.

export interface KeyspaceFlag {
  flag: string;
  label: string;
  detail: string;
  /** True when the flag selects a channel rather than an event class. */
  channel?: boolean;
  /** True when A expands to include it. */
  inA?: boolean;
}

export const KEYSPACE_FLAGS: KeyspaceFlag[] = [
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
  { flag: "A", label: "Alias for g$lshzxetd", detail: "Every event class EXCEPT n and m. It is not 'all', and on its own it publishes nothing because it selects no channel." },
];

export interface KeyspaceFlagParse {
  flags: string[];
  unknown: string[];
  hasChannel: boolean;
  expanded: string[];
}

export function parseKeyspaceFlags(input: string): KeyspaceFlagParse {
  const known = new Map(KEYSPACE_FLAGS.map((f) => [f.flag, f]));
  const flags: string[] = [];
  const unknown: string[] = [];

  for (const ch of input.trim()) {
    if (/\s/.test(ch)) continue;
    if (known.has(ch)) {
      if (!flags.includes(ch)) flags.push(ch);
    } else if (!unknown.includes(ch)) {
      unknown.push(ch);
    }
  }

  const expanded = flags.includes("A")
    ? [
        ...flags.filter((f) => f !== "A" && (f === "K" || f === "E")),
        ...KEYSPACE_FLAGS.filter((f) => f.inA === true).map((f) => f.flag),
        ...flags.filter((f) => f !== "A" && f !== "K" && f !== "E"),
      ].filter((f, i, a) => a.indexOf(f) === i)
    : flags;

  return {
    flags,
    unknown,
    hasChannel: flags.includes("K") || flags.includes("E"),
    expanded,
  };
}

/** Commands worth knowing are reachable, for the config linter. */
export const DANGEROUS_COMMANDS = [
  "FLUSHALL",
  "FLUSHDB",
  "KEYS",
  "CONFIG",
  "SHUTDOWN",
  "DEBUG",
  "REPLICAOF",
  "SLAVEOF",
  "MODULE",
];

/** Turn a parsed config into the CONFIG SET calls that would apply it live. */
export interface ConfigSetLine {
  command: string;
  runtime: boolean;
  note?: string;
}

export function toConfigSet(parsed: ConfParse): ConfigSetLine[] {
  const out: ConfigSetLine[] = [];
  const quote = (v: string) => (v === "" || /\s/.test(v) ? JSON.stringify(v) : v);

  for (const d of parsed.directives) {
    if (d.key === "include") continue;
    const info = DIRECTIVES[d.key];
    const value = d.args.map(quote).join(" ");

    if (info === undefined) {
      out.push({
        command: `CONFIG SET ${d.key} ${value || '""'}`,
        runtime: false,
        note: "Not in this tool's directive list, so whether it is settable at runtime is unknown. CONFIG SET will tell you; it errors on an unknown or read-only parameter rather than silently ignoring it.",
      });
      continue;
    }
    if (!info.runtime) {
      out.push({
        command: `# ${d.key} ${value}`,
        runtime: false,
        note: `${info.summary}. Requires a restart, so this line is commented out.`,
      });
      continue;
    }
    out.push({ command: `CONFIG SET ${d.key} ${value || '""'}`, runtime: true });
  }
  return out;
}
