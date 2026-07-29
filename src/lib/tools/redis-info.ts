// INFO, SLOWLOG and CLUSTER NODES output.
//
// All three are paste-driven for the same reason: a browser cannot open a Redis
// connection, and pretending otherwise would mean a tool that works for nobody.
// Taking the output people already have is both honest and, for INFO in
// particular, exactly what they were going to paste into a forum anyway.
//
// The value in the INFO analyzer is not the parsing, which is trivial. It is
// the derived numbers nobody remembers the formula for, and the thresholds that
// separate a normal value from a symptom.

export interface InfoParse {
  sections: Map<string, Map<string, string>>;
  /** Flat lookup across every section, since field names are unique. */
  fields: Map<string, string>;
}

export function parseInfo(input: string): InfoParse {
  const sections = new Map<string, Map<string, string>>();
  const fields = new Map<string, string>();
  let current = "default";

  for (const rawLine of input.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line.startsWith("#")) {
      current = line.slice(1).trim().toLowerCase();
      if (!sections.has(current)) sections.set(current, new Map());
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!sections.has(current)) sections.set(current, new Map());
    sections.get(current)!.set(key, value);
    fields.set(key, value);
  }
  return { sections, fields };
}

const num = (parsed: InfoParse, key: string): number | null => {
  const raw = parsed.fields.get(key);
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
};

export interface Derived {
  label: string;
  value: string;
  /** Set when the value is worth acting on. */
  concern?: "critical" | "high" | "medium";
  note: string;
}

/**
 * The numbers people actually want from INFO.
 *
 * Every one of these is a ratio or a comparison that INFO does not print, which
 * is why the raw output gets pasted into forums so often.
 */
export function deriveInfo(parsed: InfoParse): Derived[] {
  const out: Derived[] = [];

  const hits = num(parsed, "keyspace_hits");
  const misses = num(parsed, "keyspace_misses");
  if (hits !== null && misses !== null) {
    const total = hits + misses;
    const ratio = total === 0 ? 0 : (hits / total) * 100;
    out.push({
      label: "Cache hit ratio",
      value: total === 0 ? "no reads yet" : `${ratio.toFixed(2)}%`,
      concern: total > 1000 && ratio < 80 ? "medium" : undefined,
      note:
        total === 0
          ? "No keyspace reads have happened since the last stats reset."
          : "keyspace_hits divided by hits plus misses, counted since the last reset rather than recently. A long-running instance averages away a recent collapse, so compare two samples rather than reading one.",
    });
  }

  const frag = num(parsed, "mem_fragmentation_ratio");
  if (frag !== null) {
    out.push({
      label: "Memory fragmentation ratio",
      value: frag.toFixed(2),
      concern: frag < 1 ? "critical" : frag > 1.5 ? "high" : undefined,
      note:
        frag < 1
          ? "BELOW 1 means the operating system has swapped part of the dataset to disk. This is the worst number in INFO: Redis is single threaded, so a page fault stalls every client. Fix the memory pressure or disable swap for this process."
          : frag > 1.5
            ? "Above roughly 1.5 the allocator is holding significantly more than the dataset needs. Consider activedefrag yes, and check whether a large peak has since been freed."
            : "Ratio of resident memory to what Redis thinks the data occupies. Slightly above 1 is normal and healthy.",
    });
  }

  const used = num(parsed, "used_memory");
  const maxmemory = num(parsed, "maxmemory");
  if (used !== null && maxmemory !== null && maxmemory > 0) {
    const pct = (used / maxmemory) * 100;
    out.push({
      label: "Memory used against maxmemory",
      value: `${pct.toFixed(1)}%`,
      concern: pct > 95 ? "critical" : pct > 85 ? "high" : undefined,
      note:
        "Once this reaches 100% the eviction policy decides what happens. With noeviction, which is the default, writes start failing with OOM while reads keep working.",
    });
  }
  if (used !== null && (maxmemory === null || maxmemory === 0)) {
    out.push({
      label: "maxmemory",
      value: "not set",
      concern: "high",
      note:
        "With no limit, Redis grows until the kernel's OOM killer terminates it, which loses everything not persisted. A limit plus a policy turns an outage into eviction.",
    });
  }

  const evicted = num(parsed, "evicted_keys");
  const expired = num(parsed, "expired_keys");
  if (evicted !== null) {
    out.push({
      label: "Evicted keys",
      value: evicted.toLocaleString("en-US"),
      concern: evicted > 0 ? "medium" : undefined,
      note:
        evicted > 0
          ? "Keys were removed to stay under maxmemory. For a cache this is normal. For anything treated as a datastore it is silent data loss, and the distinction is a policy choice rather than something Redis knows about."
          : "Nothing has been evicted for memory pressure.",
    });
  }
  if (expired !== null && evicted !== null) {
    out.push({
      label: "Expired against evicted",
      value: `${expired.toLocaleString("en-US")} expired, ${evicted.toLocaleString("en-US")} evicted`,
      note:
        "Expired means a TTL elapsed, which is intended. Evicted means memory pressure removed a key that had not expired. A key that vanished is one or the other, and only these counters distinguish them.",
    });
  }

  const clients = num(parsed, "connected_clients");
  const maxclients = num(parsed, "maxclients");
  if (clients !== null) {
    const pct = maxclients !== null && maxclients > 0 ? (clients / maxclients) * 100 : null;
    out.push({
      label: "Connected clients",
      value: maxclients !== null && maxclients > 0 ? `${clients} of ${maxclients}` : String(clients),
      concern: pct !== null && pct > 80 ? "high" : undefined,
      note:
        "Approaching maxclients means new connections are refused. A number far above what the application should hold usually means a client library is not pooling, or connections are leaking.",
    });
  }

  const blocked = num(parsed, "blocked_clients");
  if (blocked !== null && blocked > 0) {
    out.push({
      label: "Blocked clients",
      value: String(blocked),
      note: "Clients waiting inside BLPOP, BRPOP, XREAD BLOCK or similar. Normal for a queue workload, and not a problem by itself.",
    });
  }

  const rdbStatus = parsed.fields.get("rdb_last_bgsave_status");
  if (rdbStatus !== undefined) {
    out.push({
      label: "Last background save",
      value: rdbStatus,
      concern: rdbStatus !== "ok" ? "critical" : undefined,
      note:
        rdbStatus !== "ok"
          ? "A failed BGSAVE with stop-writes-on-bgsave-error set to yes, which is the default, makes Redis REFUSE ALL WRITES with MISCONF. The usual cause is no disk space or no permission on dir."
          : "The most recent RDB snapshot completed.",
    });
  }

  const aofStatus = parsed.fields.get("aof_last_write_status");
  if (aofStatus !== undefined && aofStatus !== "ok") {
    out.push({
      label: "Last AOF write",
      value: aofStatus,
      concern: "critical",
      note: "An AOF write failed, so recent changes may not be recoverable.",
    });
  }

  const role = parsed.fields.get("role");
  if (role === "slave" || role === "replica") {
    const linkStatus = parsed.fields.get("master_link_status");
    const lag = num(parsed, "master_last_io_seconds_ago");
    out.push({
      label: "Replication link",
      value: linkStatus ?? "unknown",
      concern: linkStatus !== "up" ? "critical" : undefined,
      note:
        linkStatus !== "up"
          ? "This replica is not connected to its primary, so its data is stale and getting staler."
          : "Connected to the primary.",
    });
    if (lag !== null) {
      out.push({
        label: "Seconds since last primary contact",
        value: String(lag),
        concern: lag > 10 ? "high" : undefined,
        note: "Large values mean the replica is falling behind or the link is unstable.",
      });
    }
  }

  const sysMemory = parsed.fields.get("used_memory_rss_human");
  if (sysMemory !== undefined) {
    out.push({
      label: "Resident memory",
      value: sysMemory,
      note: "What the operating system sees. Reliably larger than maxmemory, because replication buffers, client output buffers and allocator overhead sit outside the limit. A container limit set equal to maxmemory will be hit.",
    });
  }

  const version = parsed.fields.get("redis_version");
  if (version !== undefined) {
    out.push({
      label: "Version",
      value: version,
      note: "Encoding thresholds and available commands depend on this, so any memory estimate made without it is a guess.",
    });
  }

  return out;
}

// --- SLOWLOG ----------------------------------------------------------------

export interface SlowEntry {
  id: number;
  timestamp: number;
  microseconds: number;
  command: string[];
  client?: string;
}

/**
 * Parse `redis-cli SLOWLOG GET` output.
 *
 * The CLI prints a numbered array of six-element arrays. There is no stable
 * machine format, so this is deliberately forgiving about indentation and
 * strict about the shape: an entry needs an id, a timestamp and a duration.
 */
export function parseSlowlog(input: string): { entries: SlowEntry[]; unparsed: number } {
  const entries: SlowEntry[] = [];
  let unparsed = 0;

  // Entries start with an UNINDENTED "N)" marker. Everything belonging to that
  // entry is indented under it, including the nested "1)" that shares the first
  // physical line, which is why the split anchors on column zero.
  const blocks = input.split(/\n(?=\d+\))/);

  for (const block of blocks) {
    if (block.trim() === "") continue;

    // Parse by VALUE TYPE rather than by indentation. redis-cli nests the
    // command as an array inside the entry, so `4) 1) "KEYS"` carries two
    // markers on one line and any line-oriented parse mis-reads it. The reply
    // shape is fixed, so pulling the integers and the quoted strings out in
    // order is both simpler and robust to how the output was wrapped.
    const ints = [...block.matchAll(/\(integer\)\s*(-?\d+)/g)].map((m) => Number(m[1]));
    const strings = [...block.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
      m[1].replace(/\\(.)/g, "$1"),
    );

    // Some clients print bare numbers with no (integer) prefix. Fall back to
    // those only when there are NO typed integers at all: an earlier version
    // fell back whenever there were fewer than three, which threw away a
    // partial result and replaced it with an empty one, so a truncated entry
    // reached the length check as zero numbers rather than two. That made the
    // check untestable, which is how mutation testing found it.
    const numbers =
      ints.length > 0
        ? ints
        : [...block.matchAll(/^\s*\d+\)\s*(-?\d+)\s*$/gm)].map((m) => Number(m[1]));

    if (numbers.length < 3 || numbers.some((n) => !Number.isFinite(n))) {
      unparsed += 1;
      continue;
    }

    // The last two strings are the client address and the client name, both
    // added in Redis 4.0 and both optional in older output, so they are
    // identified by shape rather than by position.
    const isAddress = (s: string) => /^\[?[\da-fA-F.:]+\]?:\d+$/.test(s);
    const [id, timestamp, microseconds] = numbers;
    entries.push({
      id,
      timestamp,
      microseconds,
      command: strings.filter((s) => s !== "" && !isAddress(s)),
      client: strings.find(isAddress),
    });
  }
  return { entries, unparsed };
}

/** Commands whose presence in the slow log has a specific, well-known cause. */
export const SLOW_CAUSES: Record<string, string> = {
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
  SAVE: "Synchronous SAVE forks nothing and blocks until the whole dataset is written. BGSAVE is almost always what was meant.",
};
