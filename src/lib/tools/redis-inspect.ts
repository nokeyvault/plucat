// Five analyzers over output redis-cli already gives you.
//
// The shared job of all of them: the raw output is a wall of numbers where the
// number that matters is not the biggest one. `fragmentation` below 1.0 is far
// more urgent than a large `overhead.total`, and a large `omem` on one client
// matters more than a thousand idle connections. These read the wall and say
// which number to look at.
//
// Every one of them parses output pasted from a terminal, so the parsing has to
// survive `redis-cli` quirks: the numbered `1)` markers, quoted keys, `(integer)`
// prefixes, and two markers on one line. That last one has already cost a bug
// here, in the SLOWLOG parser, where `1) 1) (integer) 14` was read as one value.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to analyze", what), findings: [],
});

const bytes = (n: number): string =>
  !Number.isFinite(n) ? "?"
  : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB`
  : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB`
  : n >= 1024 ? `${(n / 1024).toFixed(1)} KB`
  : `${Math.round(n)} B`;

const pct = (n: number): string => `${(n * 100).toFixed(1)}%`;

/**
 * Strip the decoration redis-cli adds so a value can be read.
 *
 * Handles the numbered list markers, the type prefixes and the quoting. The
 * markers are stripped repeatedly because a nested reply puts more than one on
 * a line, which is the bug the SLOWLOG parser shipped with.
 */
const clean = (raw: string): string => {
  let text = raw.trim();
  let previous = "";
  while (text !== previous) {
    previous = text;
    text = text.replace(/^\s*\d+\)\s*/, "");
  }
  return text.replace(/^\((?:integer|double|nil|error)\)\s*/, "").replace(/^"(.*)"$/s, "$1").trim();
};

const numberOf = (raw: string): number => {
  const value = Number(clean(raw).replace(/[_,]/g, ""));
  return Number.isFinite(value) ? value : NaN;
};

// --- 1. MEMORY STATS --------------------------------------------------------

/**
 * MEMORY STATS returns a flat array of alternating field names and values, so
 * `redis-cli` prints them on alternating lines. Pairing adjacent lines is the
 * whole parse.
 */
export function parseMemoryStats(input: string): Map<string, number> {
  const lines = input.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const out = new Map<string, number>();

  // The name/value pairs may also arrive as "name: value" if somebody has
  // reformatted them, so both shapes are accepted.
  for (let i = 0; i < lines.length; i += 1) {
    const inline = /^(?:\s*\d+\)\s*)?"?([a-z0-9._-]+)"?\s*[:=]\s*(.+)$/i.exec(lines[i]);
    if (inline !== null && /^[a-z]/i.test(inline[1])) {
      const value = numberOf(inline[2]);
      if (!Number.isNaN(value)) { out.set(inline[1].toLowerCase(), value); continue; }
    }
    const name = clean(lines[i]);
    if (!/^[a-z][a-z0-9._-]*$/i.test(name) || i + 1 >= lines.length) continue;
    const value = numberOf(lines[i + 1]);
    if (Number.isNaN(value)) continue;
    out.set(name.toLowerCase(), value);
    i += 1;
  }
  return out;
}

export function analyzeMemoryStats(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of: redis-cli MEMORY STATS");
  const stats = parseMemoryStats(input);
  if (stats.size === 0) {
    return {
      verdict: bad("No MEMORY STATS fields found", "Expected alternating field names and values, as MEMORY STATS prints them."),
      findings: [],
    };
  }

  const get = (k: string): number | undefined => stats.get(k);
  const total = get("total.allocated");
  const peak = get("peak.allocated");
  const dataset = get("dataset.bytes");
  const overhead = get("overhead.total");
  const keys = get("keys.count");
  const perKey = get("keys.bytes-per-key");
  const frag = get("fragmentation");
  const fragBytes = get("fragmentation.bytes");
  const replBacklog = get("replication.backlog");
  const clientsNormal = get("clients.normal");
  const luaCaches = get("lua.caches");

  const findings: Finding[] = [];

  // The counter-intuitive one, and the reason this tool exists. A ratio BELOW
  // 1.0 means the RSS is smaller than what Redis allocated, which means part of
  // the process is in swap. That is far worse than fragmentation and it reads
  // like a good number.
  if (frag !== undefined && frag < 1 && frag > 0) {
    findings.push(f(
      "REDIS-MEM-SWAP", "critical", "reliability",
      `Fragmentation ratio is ${frag.toFixed(2)}, which is BELOW 1.0 and means swapping`,
      "fragmentation",
      "A ratio under 1.0 means resident memory is smaller than what Redis allocated, so part of the dataset is in swap. Every access to a swapped page is a disk read on a single-threaded server, which turns microsecond commands into millisecond ones.",
      "Confirm with the operating system, then remove swap pressure: lower maxmemory, move to a larger machine, or stop whatever else is on it. Do not treat this as a fragmentation problem.",
    ));
  } else if (frag !== undefined && frag >= 1.5) {
    findings.push(f(
      "REDIS-MEM-FRAG", "high", "cost",
      `Fragmentation ratio is ${frag.toFixed(2)}${fragBytes !== undefined ? `, wasting about ${bytes(fragBytes)}` : ""}`,
      "fragmentation",
      "The allocator is holding memory the dataset is not using. Above roughly 1.5 this is real waste rather than normal allocator behaviour, and it usually follows a workload that deleted or expired a large number of keys.",
      "Turn on activedefrag, which defragments incrementally while serving. A restart also clears it and costs an outage, so try defrag first.",
    ));
  }

  if (overhead !== undefined && total !== undefined && total > 0) {
    const share = overhead / total;
    if (share > 0.5) {
      findings.push(f(
        "REDIS-MEM-OVERHEAD", "high", "cost",
        `Overhead is ${pct(share)} of allocated memory, so most of it is not your data`,
        "overhead.total",
        "Overhead is the dictionaries, expires table, client buffers and replication backlog. When it passes half, the instance is mostly bookkeeping, which almost always means a very large number of very small keys.",
        "Group small keys into hashes. A hash under hash-max-listpack-entries is stored as a single compact object rather than one dict entry per key.",
      ));
    }
  }

  if (perKey !== undefined && perKey > 0 && perKey < 100 && (keys ?? 0) > 100_000) {
    findings.push(f(
      "REDIS-MEM-SMALLKEYS", "medium", "cost",
      `${Math.round(perKey)} bytes per key across ${Math.round(keys ?? 0).toLocaleString("en-US")} keys`,
      "keys.bytes-per-key",
      "Every key costs a dict entry, a robj and the key string itself before any value, which is roughly 50 to 100 bytes. At this size the per-key overhead is comparable to or larger than the data.",
      "Consolidate into hashes keyed by a shared prefix. It is the single largest memory saving available on a keyspace shaped like this.",
    ));
  }

  if (peak !== undefined && total !== undefined && peak > 0 && total / peak < 0.5) {
    findings.push(f(
      "REDIS-MEM-PEAK", "info", "cost",
      `Currently using ${pct(total / peak)} of the peak of ${bytes(peak)}`,
      "peak.allocated",
      "Redis has released memory but the allocator may not have returned it to the operating system, so resident size can stay near the peak. This is normal and is what the fragmentation ratio then reports.",
      "Size the machine for the PEAK, not for current usage. The peak is what has to fit.",
    ));
  }

  if (replBacklog !== undefined && total !== undefined && total > 0 && replBacklog / total > 0.25) {
    findings.push(f(
      "REDIS-MEM-BACKLOG", "medium", "cost",
      `The replication backlog is ${bytes(replBacklog)}, ${pct(replBacklog / total)} of allocated memory`,
      "replication.backlog",
      "The backlog is a fixed buffer that lets a briefly disconnected replica resync partially instead of fully. It is sized by repl-backlog-size and it lives OUTSIDE maxmemory.",
      "Keep it large enough to cover a typical disconnect and no larger. Oversizing it wastes memory on every instance including the replicas.",
    ));
  }

  if (luaCaches !== undefined && luaCaches > 32 * 1024 * 1024) {
    findings.push(f(
      "REDIS-MEM-LUA", "medium", "reliability",
      `The Lua script cache is holding ${bytes(luaCaches)}`,
      "lua.caches",
      "Scripts are cached forever and are never evicted. A client that builds script text dynamically loads a new script on every variation, and the cache grows without bound.",
      "Use a fixed set of scripts with values passed through KEYS and ARGV. SCRIPT FLUSH clears it, at the cost of a NOSCRIPT on the next call from every client.",
    ));
  }

  findings.push(f(
    "REDIS-MEM-SCOPE", "info", "validity",
    "These numbers are one instance at one moment",
    "MEMORY STATS",
    "MEMORY STATS is a point-in-time snapshot of this node only. On a cluster each node reports its own, and a problem on one shard does not appear in another's output.",
    "Run it on every node when diagnosing a cluster, and take it again under load rather than reasoning from a single quiet sample.",
  ));

  const headline = frag !== undefined && frag < 1 ? "Swapping, which is worse than it looks"
    : total !== undefined ? `${bytes(total)} allocated`
    : `${stats.size} fields read`;

  return {
    verdict: ok(headline, [
      dataset !== undefined ? `${bytes(dataset)} of data` : null,
      overhead !== undefined ? `${bytes(overhead)} overhead` : null,
      keys !== undefined ? `${Math.round(keys).toLocaleString("en-US")} keys` : null,
      frag !== undefined ? `fragmentation ${frag.toFixed(2)}` : null,
    ].filter(Boolean).join(", ") || "Parsed, with nothing notable."),
    findings,
  };
}

// --- 2. --bigkeys / --memkeys ----------------------------------------------

export interface BigKey { type: string; key: string; size: number; unit: string }

export function parseBigkeys(input: string): { biggest: BigKey[]; totals: Map<string, number> } {
  const biggest: BigKey[] = [];
  const totals = new Map<string, number>();

  for (const line of input.split("\n")) {
    // "Biggest   string found '"foo"' has 1024 bytes"
    const big = /Biggest\s+(\w+)\s+found\s+'?"?(.*?)"?'?\s+has\s+([\d,_]+)\s+(\w+)/i.exec(line);
    if (big !== null) {
      biggest.push({
        type: big[1].toLowerCase(), key: big[2],
        size: Number(big[3].replace(/[,_]/g, "")), unit: big[4].toLowerCase(),
      });
      continue;
    }
    // "1000000 strings with 123456789 bytes (50.00% of keys, avg size 123.46)"
    const summary = /^([\d,_]+)\s+(\w+?)s?\s+with\s+([\d,_]+)\s+(\w+)/i.exec(line.trim());
    if (summary !== null) totals.set(summary[2].toLowerCase(), Number(summary[1].replace(/[,_]/g, "")));
  }
  return { biggest, totals };
}

export function analyzeBigkeys(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of: redis-cli --bigkeys, or --memkeys");
  const { biggest, totals } = parseBigkeys(input);
  if (biggest.length === 0 && totals.size === 0) {
    return {
      verdict: bad("No --bigkeys summary found", "Expected the lines beginning \"Biggest\", which appear in the summary at the end of the run."),
      findings: [],
    };
  }

  const isMemkeys = /bytes/i.test(input) && biggest.every((b) => b.unit.startsWith("byte"));
  const findings: Finding[] = [];

  // The misreading this tool exists to prevent.
  findings.push(f(
    "REDIS-BIG-UNITS", "high", "validity",
    isMemkeys
      ? "These are memory sizes, which is what you want for a memory question"
      : "--bigkeys counts ELEMENTS, not memory",
    "units",
    isMemkeys
      ? "--memkeys reports serialised memory per key, so these numbers answer 'what is using the RAM'. --bigkeys would not: it reports element counts."
      : "For collections, --bigkeys reports the number of elements. A list of 100,000 small integers can use less memory than a list of 1,000 long strings, so the biggest key here is not necessarily the one using the most memory.",
    isMemkeys ? "No action; this is the right tool for a memory question."
      : "Run redis-cli --memkeys for the memory question, or MEMORY USAGE <key> on the specific keys named here.",
  ));

  // Big collections are a different problem from big strings.
  const collections = biggest.filter((b) => b.type !== "string" && b.size >= 10_000);
  for (const c of collections) {
    findings.push(f(
      "REDIS-BIG-COLLECTION", c.size >= 1_000_000 ? "critical" : "high", "reliability",
      `${c.type} "${c.key}" holds ${c.size.toLocaleString("en-US")} ${c.unit}`,
      c.key,
      "A collection this size is a latency problem on a single-threaded server: any O(N) command over it, and DEL itself, blocks every other client for the duration. On a cluster it is also unsplittable, because one key lives in one slot, so it caps how evenly the data can shard.",
      "Delete it with UNLINK rather than DEL, which frees it on a background thread. To fix it properly, split it across several keys with a hash tag if they must stay co-located.",
    ));
  }

  const bigStrings = biggest.filter((b) => b.type === "string" && b.size >= 100 * 1024);
  for (const s of bigStrings) {
    findings.push(f(
      "REDIS-BIG-STRING", s.size >= 10 * 1024 * 1024 ? "high" : "medium", "reliability",
      `string "${s.key}" is ${bytes(s.size)}`,
      s.key,
      "Every read of this key copies the whole value into the client output buffer, and that buffer is outside maxmemory. A handful of concurrent readers can allocate several times the value size.",
      "Store it compressed, split it, or keep it somewhere that streams. If it is a serialised object, consider a hash so fields can be read individually.",
    ));
  }

  findings.push(f(
    "REDIS-BIG-COST", "medium", "reliability",
    "This scan added load to the instance it measured",
    "--bigkeys",
    "It walks the whole keyspace with SCAN and issues a TYPE and a size command per key. It does not block, but on a large keyspace it is a sustained extra load, and the sample is spread over however long the run took.",
    "Run it against a replica where possible, and treat the result as a sample rather than a census.",
  ));

  const largest = [...biggest].sort((a, b) => b.size - a.size)[0];
  return {
    verdict: ok(
      largest !== undefined
        ? `Largest is a ${largest.type}: ${largest.size.toLocaleString("en-US")} ${largest.unit}`
        : `${totals.size} key types summarised`,
      isMemkeys ? "Memory sizes, so these are the keys actually using the RAM."
        : "Element counts. The biggest key here is not necessarily the one using most memory.",
    ),
    findings,
  };
}

// --- 3. CLIENT LIST ---------------------------------------------------------

export interface ClientRow { fields: Map<string, string>; raw: string }

export function parseClientList(input: string): ClientRow[] {
  const rows: ClientRow[] = [];
  for (const line of input.split("\n")) {
    const text = clean(line);
    if (!/(^|\s)(id|addr)=/.test(text)) continue;
    const fields = new Map<string, string>();
    for (const m of text.matchAll(/([a-z0-9-]+)=(\S*)/gi)) fields.set(m[1].toLowerCase(), m[2]);
    if (fields.size > 2) rows.push({ fields, raw: text });
  }
  return rows;
}

export function analyzeClientList(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of: redis-cli CLIENT LIST");
  const rows = parseClientList(input);
  if (rows.length === 0) {
    return {
      verdict: bad("No client rows found", "Expected lines of key=value pairs including id= and addr=, as CLIENT LIST prints them."),
      findings: [],
    };
  }

  const num = (r: ClientRow, k: string): number => {
    const v = Number(r.fields.get(k));
    return Number.isFinite(v) ? v : 0;
  };
  const findings: Finding[] = [];

  // A MONITOR client receives every command the server executes. It is the
  // single most expensive thing that can be attached to a Redis instance and it
  // is usually somebody's forgotten debugging session.
  const monitors = rows.filter((r) => (r.fields.get("flags") ?? "").includes("O"));
  if (monitors.length > 0) {
    findings.push(f(
      "REDIS-CLIENT-MONITOR", "critical", "reliability",
      `${monitors.length} client${monitors.length === 1 ? " is" : "s are"} running MONITOR`,
      monitors.map((m) => m.fields.get("addr") ?? "?").join(", "),
      "MONITOR streams every command the server executes to that client. It is a large, sustained throughput cost on a single-threaded server, and a forgotten MONITOR session is a common cause of unexplained slowdown.",
      "CLIENT KILL the connection. Use SLOWLOG or LATENCY for diagnosis instead, both of which cost almost nothing.",
    ));
  }

  // omem is the output buffer. A large one means the server is producing faster
  // than this client is reading, and client-output-buffer-limit will eventually
  // disconnect it, silently as far as the application is concerned.
  const slow = rows.filter((r) => num(r, "omem") > 1024 * 1024).sort((a, b) => num(b, "omem") - num(a, "omem"));
  for (const r of slow.slice(0, 5)) {
    findings.push(f(
      "REDIS-CLIENT-OMEM", num(r, "omem") > 32 * 1024 * 1024 ? "critical" : "high", "reliability",
      `Client ${r.fields.get("addr") ?? "?"} has ${bytes(num(r, "omem"))} of unread output buffered`,
      r.fields.get("addr") ?? "?",
      "The server has produced more than this client has read. That buffer is outside maxmemory, and when it crosses client-output-buffer-limit the server disconnects the client, which the application sees as a dropped connection rather than as backpressure.",
      `Find why it is not reading${(r.fields.get("cmd") ?? "").includes("subscribe") ? ": this is a pub/sub subscriber, and a slow subscriber is the usual cause" : ""}. Raising the limit hides it and moves the failure into the server's memory.`,
    ));
  }

  // Many connections from one address means no pooling, or a pool that leaks.
  const byAddr = new Map<string, number>();
  for (const r of rows) {
    const host = (r.fields.get("addr") ?? "").split(":")[0];
    if (host !== "") byAddr.set(host, (byAddr.get(host) ?? 0) + 1);
  }
  for (const [host, count] of [...byAddr].sort((a, b) => b[1] - a[1]).slice(0, 3)) {
    if (count < 50) continue;
    findings.push(f(
      "REDIS-CLIENT-COUNT", count > 500 ? "high" : "medium", "reliability",
      `${count} connections from ${host}`,
      host,
      "Every connection costs a file descriptor and its own buffers, and they all share the one thread that executes commands, so extra connections add contention rather than throughput. A count like this usually means no connection pooling, or a pool that is not returning connections.",
      "Pool connections and size the pool for concurrency. If the count grows over time rather than settling, it is a leak.",
    ));
  }

  const idle = rows.filter((r) => num(r, "idle") > 3600);
  if (idle.length > 0) {
    findings.push(f(
      "REDIS-CLIENT-IDLE", "info", "cost",
      `${idle.length} connection${idle.length === 1 ? "" : "s"} idle for over an hour`,
      "idle",
      "Pooled clients hold idle connections on purpose, so this is usually correct rather than a leak. It only matters if the count keeps growing or the buffers are large.",
      "Leave them alone unless the count is climbing. Setting the server timeout to close them produces reconnect churn on a healthy pool.",
    ));
  }

  const totalOmem = rows.reduce((sum, r) => sum + num(r, "omem"), 0);
  return {
    verdict: ok(
      `${rows.length} client${rows.length === 1 ? "" : "s"} connected`,
      `${bytes(totalOmem)} of output buffered in total${monitors.length > 0 ? `, and ${monitors.length} running MONITOR` : ""}.`,
    ),
    findings,
  };
}

// --- 4. LATENCY -------------------------------------------------------------

export interface LatencyEvent { event: string; last: number; latest: number; max: number }

export function parseLatency(input: string): LatencyEvent[] {
  const events: LatencyEvent[] = [];
  const lines = input.split("\n").map((l) => l.trim()).filter((l) => l !== "");

  // LATENCY LATEST is a list of 4-element replies, which redis-cli prints as an
  // event name followed by three integers, usually one per line.
  for (let i = 0; i < lines.length; i += 1) {
    const name = clean(lines[i]);
    if (!/^[a-z][a-z0-9-]*$/i.test(name)) continue;
    const rest = lines.slice(i + 1, i + 4).map(numberOf);
    if (rest.length === 3 && rest.every((n) => !Number.isNaN(n))) {
      events.push({ event: name.toLowerCase(), last: rest[0], latest: rest[1], max: rest[2] });
      i += 3;
      continue;
    }
    // Also accept a single line: "command 1699000000 250 500"
    const inline = /^([a-z][a-z0-9-]*)\s+(\d+)\s+(\d+)\s+(\d+)$/i.exec(clean(lines[i]));
    if (inline !== null) {
      events.push({
        event: inline[1].toLowerCase(), last: Number(inline[2]),
        latest: Number(inline[3]), max: Number(inline[4]),
      });
    }
  }
  return events;
}

const LATENCY_CAUSE: Record<string, [string, string]> = {
  fork: [
    "Forking for a background save or an AOF rewrite. The pause scales with how much memory the process has mapped, and on virtualised hardware it is often several times worse than on bare metal.",
    "Reduce the dataset per instance, or move saves to a replica so the primary never forks.",
  ],
  command: [
    "A command took this long to execute. On one thread that is dead time for every other client.",
    "SLOWLOG names the specific command. It is almost always an O(N) call over a large collection: KEYS, a full HGETALL, SMEMBERS or a wide ZRANGE.",
  ],
  "aof-fsync-always": [
    "appendfsync always makes every write wait for a disk fsync, so this latency is the disk, not Redis.",
    "Use appendfsync everysec unless you can state why one second of exposure is unacceptable.",
  ],
  "aof-write": [
    "Writing to the AOF blocked. Usually the disk is saturated or another process is competing for it.",
    "Check disk utilisation during the spike, and whether an AOF rewrite was running.",
  ],
  "expire-cycle": [
    "The active expiration cycle spent this long removing expired keys. It happens when a large number of keys expire at once.",
    "Spread TTLs with a random jitter so they do not all land in the same second.",
  ],
  "eviction-cycle": [
    "Evicting to stay under maxmemory took this long. The instance is at its limit and doing this work constantly.",
    "Raise maxmemory or reduce what is stored. Eviction pressure is a capacity signal, not a tuning problem.",
  ],
  "eviction-del": [
    "Deleting evicted keys blocked. Large collections make each eviction expensive.",
    "Enable lazyfree-lazy-eviction so the freeing happens on a background thread.",
  ],
};

export function analyzeLatency(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of: redis-cli LATENCY LATEST");
  const events = parseLatency(input);

  // The trap that makes an empty report meaningless.
  const emptyReport = events.length === 0;
  const findings: Finding[] = [
    f(
      "REDIS-LAT-THRESHOLD", emptyReport ? "critical" : "info", "validity",
      emptyReport
        ? "An empty report usually means the monitor was never switched on"
        : "This only records events above latency-monitor-threshold",
      "latency-monitor-threshold",
      "The latency monitor is DISABLED by default: latency-monitor-threshold is 0, and nothing is recorded at all. So an empty report means either that there were no spikes or that nobody enabled it, and those look identical.",
      "CONFIG SET latency-monitor-threshold 100 records anything over 100 ms. Set it in redis.conf too, or it is lost on restart.",
    ),
  ];

  for (const e of events) {
    const [cause, fix] = LATENCY_CAUSE[e.event] ?? [
      `The ${e.event} event exceeded the latency threshold.`,
      "LATENCY DOCTOR gives Redis's own reading of this event.",
    ];
    const severity: Severity = e.max >= 1000 ? "critical" : e.max >= 200 ? "high" : "medium";
    findings.push(f(
      `REDIS-LAT-${e.event.toUpperCase().replace(/[^A-Z]/g, "")}`,
      severity, "reliability",
      `${e.event}: worst ${e.max} ms, most recent ${e.latest} ms`,
      e.event, cause, fix,
    ));
  }

  const worst = events.reduce<LatencyEvent | null>((a, b) => (a === null || b.max > a.max ? b : a), null);
  return {
    verdict: emptyReport
      ? bad("No latency events", "Either nothing exceeded the threshold, or the monitor is off. Those are indistinguishable from this output.")
      : ok(
          `${events.length} event type${events.length === 1 ? "" : "s"} recorded`,
          worst === null ? "" : `Worst is ${worst.event} at ${worst.max} ms.`,
        ),
    findings,
  };
}

// --- 5. keyspace prefix breakdown -------------------------------------------

export interface PrefixRow { prefix: string; count: number; share: number; example: string }

export function breakdownByPrefix(keys: string[], separator = ":"): PrefixRow[] {
  const groups = new Map<string, { count: number; example: string }>();
  for (const key of keys) {
    const cut = key.indexOf(separator);
    // A key with no separator is its own group, which is the honest reading:
    // it has no namespace rather than belonging to a shared one.
    const prefix = cut > 0 ? key.slice(0, cut) : key;
    const entry = groups.get(prefix);
    if (entry === undefined) groups.set(prefix, { count: 1, example: key });
    else entry.count += 1;
  }
  const total = keys.length;
  return [...groups]
    .map(([prefix, g]) => ({ prefix, count: g.count, share: total === 0 ? 0 : g.count / total, example: g.example }))
    .sort((a, b) => b.count - a.count);
}

export function analyzeKeyspace(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste a list of keys, one per line, from redis-cli --scan");

  const keys = input.split("\n")
    .map((l) => clean(l))
    .filter((l) => l !== "" && !/^-+$/.test(l));
  if (keys.length === 0) return empty("No keys found. Expected one key per line.");

  const rows = breakdownByPrefix(keys);
  const findings: Finding[] = [];

  // A single prefix dominating is the shape that matters: it is the family that
  // will grow without bound, and the one worth putting a TTL on.
  const top = rows[0];
  if (top !== undefined && top.share > 0.5 && rows.length > 1) {
    findings.push(f(
      "REDIS-KEYSPACE-DOMINANT", "medium", "cost",
      `"${top.prefix}" is ${pct(top.share)} of the sample, ${top.count.toLocaleString("en-US")} keys`,
      top.prefix,
      "One family this dominant is where growth and memory will come from, and it is usually the one nobody has put an expiry on.",
      `Check whether these have a TTL: redis-cli TTL "${top.example}". A -1 means no expiry, and this many keys without one only ever grows.`,
    ));
  }

  // The proportion test does the real work here. The count guard only exists to
  // stop this firing on a three-key paste, where "most keys have no namespace"
  // is not a finding about the keyspace. It was 20, which was arbitrary and
  // higher than it needed to be: a twelve-key sample that is 80 percent
  // unnamespaced is worth saying something about.
  const unnamespaced = rows.filter((r) => !r.prefix.includes(":") && r.count === 1);
  if (unnamespaced.length > keys.length * 0.2 && keys.length >= 10) {
    findings.push(f(
      "REDIS-KEYSPACE-FLAT", "low", "cost",
      `${unnamespaced.length} keys have no namespace separator`,
      "naming",
      "Keys without a shared prefix cannot be found, counted or expired as a group, and they make a keyspace impossible to reason about once it is large.",
      "Adopt a prefix convention such as app:entity:id. It costs a few bytes per key and makes everything after it tractable.",
    ));
  }

  findings.push(f(
    "REDIS-KEYSPACE-SAMPLE", "info", "validity",
    "This is a sample, and how you produced it decides what it is worth",
    "input",
    "redis-cli --scan uses SCAN, which is safe on a live instance but may return a key more than once and gives no guarantee about keys added or removed during the iteration. KEYS gives a consistent answer and blocks the server for the whole scan, which is why it must not be used in production.",
    "Use --scan. If a prefix here matters, count it specifically rather than trusting the proportion in a partial sample.",
  ));

  const formatted = [
    `${"prefix".padEnd(32)}${"keys".padStart(12)}${"share".padStart(9)}`,
    "-".repeat(53),
    ...rows.slice(0, 40).map((r) =>
      `${r.prefix.slice(0, 31).padEnd(32)}${r.count.toLocaleString("en-US").padStart(12)}${pct(r.share).padStart(9)}`),
    rows.length > 40 ? `... and ${rows.length - 40} more prefixes` : "",
  ].filter((l) => l !== "").join("\n");

  return {
    verdict: ok(
      `${rows.length} prefix${rows.length === 1 ? "" : "es"} across ${keys.length.toLocaleString("en-US")} keys`,
      top === undefined ? "" : `Largest is "${top.prefix}" at ${pct(top.share)}.`,
    ),
    findings,
    formatted,
    formattedLabel: "prefix breakdown",
    formattedApply: false,
  };
}
