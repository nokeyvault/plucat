// Five tools that build or check a Redis command.
//
// The shared theme: these commands have options whose interaction is not
// obvious and whose failure is silent. SET without KEEPTTL clears an existing
// expiry. ZRANGE REV swaps the meaning of its own arguments. SCAN's COUNT is a
// hint that is routinely read as a page size. None of these produce an error;
// they produce the wrong answer, which is worse.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import { hashTag, hashSlot } from "./redis-slot";
import type { SpecSection } from "./spec-form";
import { formGeneratorFor } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({ verdict: bad("Nothing to do", what), findings: [] });

const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const raw = p.get(k);
  return raw === undefined ? d : /^(yes|true|1|on)$/i.test(raw.trim());
};

// --- 1. SET command builder -------------------------------------------------

export function buildSetCommand(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Describe the write: key, value, expiry, and whether it may overwrite.");
  const p = parseParams(input);
  const key = str(p, "key", "session:abc123");
  const value = str(p, "value", "<value>");
  const expiry = str(p, "expiry", "").toLowerCase();
  const seconds = str(p, "ttl-seconds", "");
  const mode = str(p, "mode", "").toLowerCase();
  const keepTtl = yes(p, "keep-ttl", false);
  const returnOld = yes(p, "get-old-value", false);

  const args = ["SET", key, JSON.stringify(value)];
  const findings: Finding[] = [];

  if (expiry === "seconds" || (seconds !== "" && expiry === "")) {
    args.push("EX", seconds === "" ? "3600" : seconds);
  } else if (expiry === "milliseconds") {
    args.push("PX", seconds === "" ? "60000" : seconds);
  } else if (expiry === "at-unix-seconds") {
    args.push("EXAT", seconds === "" ? "<unix-seconds>" : seconds);
  } else if (expiry === "keep") {
    args.push("KEEPTTL");
  }

  if (mode === "only-if-new") args.push("NX");
  else if (mode === "only-if-exists") args.push("XX");
  if (keepTtl && !args.includes("KEEPTTL") && !args.includes("EX")) args.push("KEEPTTL");
  if (returnOld) args.push("GET");

  const hasExpiry = args.includes("EX") || args.includes("PX") || args.includes("EXAT") || args.includes("PXAT");
  const hasKeep = args.includes("KEEPTTL");

  // The trap that silently destroys data lifetimes. A plain SET removes the
  // TTL, so a cache entry becomes permanent and the eviction policy never
  // reclaims it. There is no error and no warning.
  if (!hasExpiry && !hasKeep) {
    findings.push(f(
      "REDIS-SET-TTL-LOST", "high", "reliability",
      "This SET CLEARS any existing expiry on the key",
      key,
      "A SET with neither an expiry option nor KEEPTTL discards the TTL the key already had. A key that was expiring in an hour becomes permanent, silently, and on a cache that means it is never reclaimed until eviction pressure removes it.",
      "Add KEEPTTL to preserve the existing expiry, or set the expiry explicitly with EX. Decide which; the default is the one nobody chooses on purpose.",
    ));
  }

  if (args.includes("NX") && args.includes("GET")) {
    findings.push(f(
      "REDIS-SET-NX-GET", "medium", "validity",
      "NX together with GET requires Redis 7.0 or newer",
      "NX GET",
      "Before 7.0 the server rejected GET combined with NX as a syntax error. The combination is genuinely useful, because it tells you the existing value in the same round trip that fails to overwrite it.",
      "Confirm the server is 7.0 or newer. On older versions use a Lua script for the same atomicity.",
    ));
  }

  if (args.includes("EXAT") || args.includes("PXAT")) {
    findings.push(f(
      "REDIS-SET-EXAT", "info", "validity",
      "EXAT and PXAT require Redis 6.2 or newer",
      "EXAT",
      "They set an absolute expiry instead of a relative one, which avoids the drift you get from recomputing a duration on every write.",
      "On older servers, compute the remaining seconds and use EX.",
    ));
  }

  if (args.includes("NX")) {
    findings.push(f(
      "REDIS-SET-NX-LOCK", "medium", "reliability",
      "SET NX with an expiry is a lock, and an unlock must check ownership",
      "NX",
      "The common failure is not acquiring the lock, it is releasing one that has already expired and been taken by somebody else. A plain DEL then deletes the other holder's lock.",
      "Release with a Lua script that deletes only if the value still matches your token. A compare-and-delete, not a DEL.",
    ));
  }

  findings.push(f(
    "REDIS-SET-SETNX", "info", "validity",
    "SETNX, SETEX and PSETEX are superseded by this form",
    "SET",
    "They still work and are not going away, but SET with options does everything they do and can combine expiry with a conditional set, which they cannot.",
    "Prefer SET with options in new code.",
  ));

  return {
    verdict: ok(
      `SET with ${args.length - 3} option${args.length - 3 === 1 ? "" : "s"}`,
      hasExpiry ? "An expiry is set explicitly." : hasKeep ? "The existing expiry is preserved." : "No expiry: this key will not expire, and any existing TTL is cleared.",
    ),
    findings,
    formatted: args.join(" ") + "\n",
    formattedLabel: "command",
    formattedApply: false,
  };
}

// --- 2. ZRANGE builder ------------------------------------------------------

export function buildZrange(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Describe the query: key, by (index, score or lex), and the range.");
  const p = parseParams(input);
  const key = str(p, "key", "leaderboard");
  const by = str(p, "by", "index").toLowerCase();
  const min = str(p, "min", by === "score" ? "-inf" : by === "lex" ? "-" : "0");
  const max = str(p, "max", by === "score" ? "+inf" : by === "lex" ? "+" : "-1");
  const rev = yes(p, "reverse", false);
  const withScores = yes(p, "with-scores", by !== "lex");
  const limit = str(p, "limit", "");

  const args = ["ZRANGE", key];
  // REV swaps the argument order: the higher bound comes FIRST. Emitting them
  // in the written order would produce an empty result, silently.
  args.push(rev ? max : min, rev ? min : max);
  if (by === "score") args.push("BYSCORE");
  else if (by === "lex") args.push("BYLEX");
  if (rev) args.push("REV");
  if (limit !== "") args.push("LIMIT", ...limit.split(/\s+/).slice(0, 2));
  if (withScores && by !== "lex") args.push("WITHSCORES");

  const findings: Finding[] = [];

  // Validate the bounds before emitting them. Echoing whatever was typed
  // produced commands like `ZRANGE k NaN -1`, which Redis rejects at runtime
  // with an unhelpful error, and the tool looked like it had approved them.
  //
  // What counts as valid depends on the range type, which is the whole point:
  // -inf is fine for a score range and meaningless for an index one.
  const validBound = (value: string): boolean => {
    if (by === "lex") return value === "-" || value === "+" || /^[([]/.test(value);
    const bare = value.replace(/^\(/, "");
    if (by === "score") return /^[+-]?inf$/i.test(bare) || /^[+-]?\d+(\.\d+)?$/.test(bare);
    return /^[+-]?\d+$/.test(bare);
  };
  const badBounds = [["min", min], ["max", max]].filter(([, v]) => !validBound(v));
  for (const [which, value] of badBounds) {
    findings.push(f(
      "REDIS-ZRANGE-BOUND", "critical", "validity",
      `"${value}" is not a valid ${by} bound`,
      which,
      by === "index" ? "An index range takes whole numbers, where -1 means the last element. Anything else is a syntax error at the server."
        : by === "score" ? "A score range takes a number, -inf or +inf, optionally prefixed with ( to exclude the endpoint."
        : "A lexicographic range takes - or +, or a value prefixed with [ to include it or ( to exclude it. A bare value is a syntax error.",
      by === "index" ? "Use 0 and -1 for the whole set."
        : by === "score" ? "Use -inf and +inf for an unbounded range."
        : "Use - and + for the extremes, and [value or (value otherwise.",
    ));
  }

  if (rev) {
    findings.push(f(
      "REDIS-ZRANGE-REV", "high", "validity",
      "REV swaps the argument order, and this command is already written that way",
      "REV",
      "With REV the FIRST bound is the higher one. Writing the arguments in the order you say them out loud, low then high, returns an empty set with no error, which is the most common ZRANGE bug there is.",
      "Keep the order as generated. If you edit it, remember that REV reverses which end comes first.",
    ));
  }

  if (limit !== "" && by === "index") {
    findings.push(f(
      "REDIS-ZRANGE-LIMIT", "critical", "validity",
      "LIMIT is only valid with BYSCORE or BYLEX",
      "LIMIT",
      "With an index range, LIMIT is a syntax error. Index ranges already take a start and stop, so the offset and count would be meaningless.",
      "Either drop LIMIT, or switch to BYSCORE, where LIMIT is how you paginate.",
    ));
  }

  if (by === "lex") {
    findings.push(f(
      "REDIS-ZRANGE-LEX", "high", "validity",
      "BYLEX is only meaningful when every member has the SAME score",
      "BYLEX",
      "Lexicographic ordering assumes the sorted set is ordered by member rather than by score. If scores differ, the ordering is by score first and the result is not the alphabetical range it looks like, with no error to say so.",
      "Use it only on sets built with a single score, conventionally 0. Otherwise use BYSCORE.",
    ));
  }

  if (by !== "index" || rev) {
    findings.push(f(
      "REDIS-ZRANGE-62", "info", "validity",
      "BYSCORE, BYLEX and REV on ZRANGE require Redis 6.2 or newer",
      "ZRANGE",
      "Before 6.2 these were separate commands: ZRANGEBYSCORE, ZRANGEBYLEX, ZREVRANGE and their variants. They still work and are only soft-deprecated.",
      "On an older server, use the specific command instead.",
    ));
  }

  if (min.startsWith("(") || max.startsWith("(")) {
    findings.push(f(
      "REDIS-ZRANGE-EXCLUSIVE", "info", "validity",
      "A leading ( makes a bound exclusive",
      "bounds",
      "Bounds are inclusive by default. The parenthesis is the only way to exclude an endpoint, and it is easy to lose when a value is built by string concatenation.",
      "Keep the parenthesis attached to the value, not added separately.",
    ));
  }

  // A command with an invalid bound is not offered as something to run.
  if (badBounds.length > 0) {
    return {
      verdict: bad(
        `${badBounds.length} invalid ${by} bound${badBounds.length === 1 ? "" : "s"}`,
        "Fix the bounds and the command will be generated. Redis would reject this one.",
      ),
      findings,
    };
  }

  return {
    verdict: ok(
      `ZRANGE by ${by}${rev ? ", reversed" : ""}`,
      by === "index" ? "Index ranges are inclusive, and -1 is the last element."
        : by === "score" ? "Score ranges accept -inf and +inf, and ( for an exclusive bound."
        : "Lexicographic ranges use - and + for the extremes.",
    ),
    findings,
    formatted: args.join(" ") + "\n",
    formattedLabel: "command",
    formattedApply: false,
  };
}

// --- 3. SCAN planner --------------------------------------------------------

export function planScan(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Describe the iteration: keyspace size, match pattern, and COUNT.");
  const p = parseParams(input);
  const total = Number(str(p, "keyspace-size", "1000000").replace(/[_,]/g, "")) || 1_000_000;
  const count = Number(str(p, "count", "10").replace(/[_,]/g, "")) || 10;
  const match = str(p, "match", "");
  const type = str(p, "type", "");
  const cluster = yes(p, "cluster", false);

  const args = ["SCAN", "<cursor>", "COUNT", String(count)];
  if (match !== "") args.push("MATCH", match);
  if (type !== "") args.push("TYPE", type);

  const roundTrips = Math.ceil(total / Math.max(1, count));
  const findings: Finding[] = [];

  // The guarantee people assume and do not get.
  findings.push(f(
    "REDIS-SCAN-DUPES", "high", "validity",
    "SCAN can return the same key more than once",
    "guarantees",
    "The only guarantees are that a key present for the whole iteration is returned at least once, and that a key absent for the whole iteration is never returned. Keys added or removed during the scan may or may not appear, and any key may appear repeatedly.",
    "Deduplicate on the client. Code that counts keys by summing batch lengths overcounts, and code that processes each key must be safe to run twice.",
  ));

  findings.push(f(
    "REDIS-SCAN-COUNT", count > 1000 ? "high" : "info", "reliability",
    count > 1000
      ? `COUNT ${count} is large enough to cause a latency spike`
      : "COUNT is a hint, not a page size",
    "COUNT",
    count > 1000
      ? "Each SCAN call is a single blocking operation on the one thread. A large COUNT does more work per call, so it trades round trips for a longer pause per call, and past a few thousand that pause is measurable by every other client."
      : "The server uses COUNT as a guide for how much work to do per call and may return more or fewer keys, including zero, while still returning a non-zero cursor. Treating a short batch as the end is a bug.",
    count > 1000
      ? "Keep COUNT in the hundreds. The default of 10 is conservative; 100 to 1000 is the usual working range."
      : "Stop only when the returned cursor is 0.",
  ));

  if (match !== "") {
    findings.push(f(
      "REDIS-SCAN-MATCH", "medium", "reliability",
      "MATCH filters AFTER the server has gathered COUNT keys",
      "MATCH",
      "The pattern does not make the scan cheaper: the server still walks COUNT keys per call and then discards the ones that do not match. A selective pattern over a large keyspace therefore returns many empty batches while doing full work for each.",
      `Raise COUNT when the pattern is selective, so each call does useful work. With ${total.toLocaleString("en-US")} keys this is roughly ${roundTrips.toLocaleString("en-US")} round trips at COUNT ${count}.`,
    ));
  }

  if (type !== "") {
    findings.push(f(
      "REDIS-SCAN-TYPE", "info", "validity",
      "The TYPE option requires Redis 6.0 or newer",
      "TYPE",
      "It filters server-side, which saves sending keys you would discard, but like MATCH it does not reduce the work the server does per call.",
      "On older servers, filter on the client with TYPE per key, at the cost of a round trip each.",
    ));
  }

  if (cluster) {
    findings.push(f(
      "REDIS-SCAN-CLUSTER", "high", "validity",
      "SCAN iterates ONE node, not the cluster",
      "cluster",
      "Each node has its own cursor space and its own keys. A scan against one node returns only the slots that node owns, so a client that scans a single node and treats the result as the keyspace silently misses most of it.",
      "Iterate every primary independently and combine the results. redis-cli --scan does this when pointed at a cluster with -c.",
    ));
  }

  findings.push(f(
    "REDIS-SCAN-KEYS", "info", "reliability",
    "This is the safe alternative to KEYS",
    "SCAN",
    "KEYS returns everything in one blocking operation, so on a large keyspace it stops the server for the whole scan. SCAN spreads the same work across many short calls, which is why it can be run against production.",
    "Never use KEYS outside a development instance, whatever the pattern.",
  ));

  return {
    verdict: ok(
      `About ${roundTrips.toLocaleString("en-US")} round trips at COUNT ${count}`,
      `Over roughly ${total.toLocaleString("en-US")} keys. Deduplicate on the client, and stop only at cursor 0.`,
    ),
    findings,
    formatted: [
      "# Each call returns a cursor and a batch. Feed the cursor back in.",
      "# Stop when the RETURNED cursor is 0, not when a batch is empty.",
      "",
      args.join(" "),
      "",
      "# redis-cli does the loop for you:",
      `redis-cli --scan${match !== "" ? ` --pattern '${match}'` : ""} --count ${count}`,
    ].join("\n") + "\n",
    formattedLabel: "command",
    formattedApply: false,
  };
}

// --- 4. key name validator --------------------------------------------------

export function validateKeyNames(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste key names, one per line.");
  const keys = input.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (keys.length === 0) return empty("No key names found.");

  const findings: Finding[] = [];
  const add = (id: string, severity: Severity, lens: Lens, title: string, resource: string, detail: string, fix: string) =>
    findings.push(f(id, severity, lens, title, resource, detail, fix));

  const withWhitespace = keys.filter((k) => /\s/.test(k));
  if (withWhitespace.length > 0) {
    add("REDIS-KEY-WHITESPACE", "high", "validity",
      `${withWhitespace.length} key${withWhitespace.length === 1 ? " contains" : "s contain"} whitespace`,
      withWhitespace.slice(0, 3).join(", "),
      "Redis accepts any byte sequence as a key, so these are legal and will work. They are painful everywhere else: redis-cli needs them quoted, they break shell one-liners, and they make MONITOR and SLOWLOG output ambiguous to read.",
      "Use a separator such as : and avoid spaces entirely.");
  }

  // Control characters make a key unprintable, which turns every diagnostic
  // into a guess.
  const withControl = keys.filter((k) => [...k].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127));
  if (withControl.length > 0) {
    add("REDIS-KEY-CONTROL", "critical", "validity",
      `${withControl.length} key${withControl.length === 1 ? " contains" : "s contain"} control characters`,
      "control characters",
      "These are legal keys and they will store and retrieve correctly. They are invisible in every diagnostic, so a key with a stray newline looks identical to one without, and a difference nobody can see is a bug nobody can fix.",
      "Strip control characters before building a key. If the key is derived from user input, hash it instead of embedding it.");
  }

  const long = keys.filter((k) => k.length > 200);
  if (long.length > 0) {
    add("REDIS-KEY-LONG", "medium", "cost",
      `${long.length} key${long.length === 1 ? " is" : "s are"} over 200 characters`,
      `${Math.max(...long.map((k) => k.length))} characters at the longest`,
      "The key string is stored in full, in memory, once per key. At scale the names themselves become a measurable fraction of the dataset, and they are also copied into every reply and every log line.",
      "Shorten the prefix, or hash the variable part. The limit is 512 MB, so this is about cost rather than validity.");
  }

  const separators = new Map<string, number>();
  for (const k of keys) {
    for (const sep of [":", ".", "-", "_", "/"]) {
      if (k.includes(sep)) separators.set(sep, (separators.get(sep) ?? 0) + 1);
    }
  }
  if (separators.size > 2) {
    add("REDIS-KEY-MIXED", "low", "validity",
      `${separators.size} different separators in use: ${[...separators.keys()].join(" ")}`,
      "naming",
      "Mixed separators make prefix matching unreliable, because a SCAN pattern written for one convention silently misses keys following another.",
      "Pick one, conventionally the colon, and use it consistently.");
  }

  // Hash tags decide slot placement, so a tag that is present but wrong is
  // worse than none: it silently concentrates the keyspace on one node.
  // hashTag returns a descriptor, not a string, and hashSlot returns a record
  // whose `.slot` is the number. Comparing the objects directly compares
  // identity, so a Set of them never deduplicates and every key looks unique.
  // That is exactly how this shipped wrong the first time.
  const tagged = keys.map((k) => ({ key: k, tag: hashTag(k) })).filter((x) => x.tag.tagged);
  if (tagged.length > 0) {
    const uniqueTags = new Set(tagged.map((x) => x.tag.hashed));
    if (uniqueTags.size === 1 && tagged.length > 5) {
      const slot = hashSlot(tagged[0].key).slot;
      add("REDIS-KEY-HOTSLOT", "high", "reliability",
        `All ${tagged.length} tagged keys share one hash tag, so they all land in slot ${slot}`,
        `{${tagged[0].tag.hashed}}`,
        "A hash tag forces keys into the same slot, which is what makes multi-key operations possible on a cluster. Using one tag for everything puts the entire keyspace on a single node, so the cluster cannot balance and one node carries all the load.",
        "Use a tag that varies per logical group, such as the tenant or user id, not a constant.");
    } else {
      add("REDIS-KEY-TAGS", "info", "validity",
        `${tagged.length} key${tagged.length === 1 ? " uses" : "s use"} a hash tag, across ${uniqueTags.size} groups`,
        "hash tags",
        "Only the text between the first { and the first } after it is hashed, so these keys co-locate by group. That is what allows MGET, MSET and Lua scripts across them on a cluster.",
        "Check the groups are the ones you intended: {} is not a tag, and an unclosed { is not a tag either.");
    }
  } else if (keys.length > 5) {
    add("REDIS-KEY-NOTAGS", "info", "validity",
      "No hash tags, so no two of these keys are guaranteed to share a slot",
      "hash tags",
      "On a single instance this is fine. On a cluster, any multi-key command over them fails with CROSSSLOT, and that failure appears only after sharding, which is usually long after the code was written.",
      "If these keys are read together, add a hash tag around the part they share.");
  }

  const duplicates = keys.filter((k, i) => keys.indexOf(k) !== i);
  if (duplicates.length > 0) {
    add("REDIS-KEY-DUPES", "info", "validity",
      `${new Set(duplicates).size} name${new Set(duplicates).size === 1 ? " appears" : "s appear"} more than once`,
      [...new Set(duplicates)].slice(0, 3).join(", "),
      "In a pasted sample this usually means the list came from SCAN, which can return the same key more than once.",
      "Deduplicate before drawing conclusions about key counts.");
  }

  const clean = findings.filter((x) => x.severity !== "info").length === 0;
  return {
    verdict: clean
      ? ok(`${keys.length} key name${keys.length === 1 ? "" : "s"}, nothing problematic`, "No whitespace, no control characters, consistent separators.")
      : ok(`${keys.length} key name${keys.length === 1 ? "" : "s"} checked`, `${findings.filter((x) => x.severity !== "info").length} thing${findings.filter((x) => x.severity !== "info").length === 1 ? "" : "s"} worth changing.`),
    findings,
  };
}

// --- 5. cluster compatibility checker ---------------------------------------

/**
 * Commands that behave differently, or fail, in cluster mode.
 *
 * The list is deliberately about BEHAVIOUR rather than being a full command
 * table: a complete inventory of every Redis command would go stale on every
 * release, and the shapes below have been stable for years.
 */
const CLUSTER_RULES: Array<{
  test: RegExp; id: string; severity: Severity; title: string; detail: string; fix: string;
}> = [
  {
    test: /^\s*SELECT\b/i, id: "REDIS-CC-SELECT", severity: "critical",
    title: "SELECT fails: cluster mode has only database 0",
    detail: "Any index other than 0 is an error, and a connection URL carrying a database number cannot work against a cluster at all.",
    fix: "Remove the database index. Use key prefixes for the separation it was providing.",
  },
  {
    test: /^\s*(SWAPDB|MOVE)\b/i, id: "REDIS-CC-MULTIDB", severity: "critical",
    title: "This command operates across databases, which cluster mode does not have",
    detail: "SWAPDB and MOVE both assume more than one database exists on the node.",
    fix: "There is no cluster equivalent. The operation has to be redesigned around keys.",
  },
  {
    test: /^\s*(MGET|MSET|MSETNX|SUNION|SUNIONSTORE|SINTER|SINTERSTORE|SINTERCARD|SDIFF|SDIFFSTORE|ZUNIONSTORE|ZINTERSTORE|ZDIFFSTORE|PFMERGE|PFCOUNT|BITOP|RENAME|RENAMENX|SMOVE|LMOVE|RPOPLPUSH|LCS|COPY|GEOSEARCHSTORE|ZRANGESTORE)\b/i,
    id: "REDIS-CC-CROSSSLOT", severity: "high",
    title: "Multi-key command: every key must hash to the same slot",
    detail: "Without a shared hash tag this fails with CROSSSLOT. It works on a single instance and on a cluster where the keys happen to collide, so it can pass every test and fail in production.",
    fix: "Give the keys a common hash tag, as in user:{42}:name and user:{42}:email, so they land in one slot.",
  },
  {
    test: /^\s*(KEYS|SCAN|DBSIZE|FLUSHALL|FLUSHDB|RANDOMKEY)\b/i,
    id: "REDIS-CC-PERNODE", severity: "high",
    title: "This answers for ONE node, not for the cluster",
    detail: "Each node knows only its own slots. A client that runs this against a single node and treats the answer as the whole keyspace silently sees a fraction of it.",
    fix: "Run it against every primary and combine the results. redis-cli -c --scan does that for scanning.",
  },
  {
    test: /^\s*(MULTI|EXEC|WATCH)\b/i, id: "REDIS-CC-TRANSACTION", severity: "high",
    title: "Transactions cannot span slots",
    detail: "Every key touched between MULTI and EXEC must be in the same slot, and the failure arrives at EXEC rather than at the command that introduced the second slot.",
    fix: "Hash-tag the keys into one slot, or split the transaction so each part is single-slot.",
  },
  {
    test: /^\s*(EVAL|EVALSHA|FCALL)\b/i, id: "REDIS-CC-SCRIPT", severity: "high",
    title: "A script is routed by its declared KEYS, which must share a slot",
    detail: "Keys built inside the script body are invisible to routing, so the script runs on a node that may not own them. It works on a single instance and breaks once the data is sharded.",
    fix: "Declare every key in KEYS and hash-tag them into one slot.",
  },
  {
    test: /^\s*(SUBSCRIBE|PSUBSCRIBE|PUBLISH)\b/i, id: "REDIS-CC-PUBSUB", severity: "medium",
    title: "Ordinary pub/sub is broadcast to every node in the cluster",
    detail: "PUBLISH propagates across the whole cluster bus so any subscriber on any node receives it. That is convenient and it means pub/sub traffic does not scale with the number of shards.",
    fix: "Use SPUBLISH and SSUBSCRIBE, sharded pub/sub, added in Redis 7.0. Those are routed by slot.",
  },
  {
    test: /^\s*(WAIT|FAILOVER)\b/i, id: "REDIS-CC-NODESCOPE", severity: "info",
    title: "This applies to one shard's replication, not to the cluster",
    detail: "WAIT counts replicas of the node handling the connection. It says nothing about other shards.",
    fix: "Issue it per shard if the guarantee is needed cluster-wide.",
  },
];

export function checkClusterCompatibility(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste Redis commands, one per line.");
  const lines = input.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
  if (lines.length === 0) return empty("No commands found.");

  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of CLUSTER_RULES) {
      if (!rule.test.test(line)) continue;

      // A multi-key command whose keys already share a tag is fine, so check
      // rather than warning about something that is correct.
      if (rule.id === "REDIS-CC-CROSSSLOT") {
        const keys = line.split(/\s+/).slice(1).filter((t) => !/^\d+$/.test(t));
        const slots = new Set(keys.filter((k) => k !== "").map((k) => hashSlot(k).slot));
        if (keys.length > 1 && slots.size === 1) {
          const id = `REDIS-CC-OK-${i}`;
          if (!seen.has(id)) {
            seen.add(id);
            findings.push(f(
              "REDIS-CC-SAMESLOT", "info", "validity",
              `Multi-key command, and its keys DO share slot ${[...slots][0]}`,
              line.slice(0, 60),
              "Every key here hashes to the same slot, so this works on a cluster. That is either a deliberate hash tag or luck; only the tag makes it reliable.",
              "If there is no explicit hash tag, add one. Accidental co-location breaks the moment a key name changes.",
            ));
          }
          continue;
        }
      }

      const id = `${rule.id}-${i}`;
      if (seen.has(id)) continue;
      seen.add(id);
      findings.push({
        id: rule.id, severity: rule.severity, lens: "validity",
        title: rule.title, resource: line.slice(0, 60), line: i + 1,
        detail: rule.detail, fix: rule.fix,
      });
    }
  }

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  return {
    verdict: blocking === 0
      ? ok(`${lines.length} command${lines.length === 1 ? "" : "s"}, nothing that breaks on a cluster`,
           "No cross-slot operations, no database selection, no per-node command read as cluster-wide.")
      : bad(`${blocking} command${blocking === 1 ? "" : "s"} will not work as written on a cluster`,
            "Each is listed below with the slot rule it breaks."),
    findings,
  };
}

// --- form schemas for the two command builders ------------------------------
//
// Both took a textarea until 2026-08-01. Their inputs are a handful of choices
// with exact legal values, which is the case a select exists for: the SET builder
// accepts four expiry forms and a free-text box accepted all four spellings of
// each. See the note in redis-generate.ts for the shared reasoning.

export const REDIS_SET_SECTIONS: SpecSection[] = [
  {
    legend: "The write",
    fields: [
      { name: "key", label: "Key", value: "session:abc123" },
      { name: "value", label: "Value", value: "<value>", hint: "Quoted in the output, so a value with spaces in it stays one argument." },
    ],
  },
  {
    legend: "Expiry",
    hint: "This is the section that matters. A SET with neither an expiry nor KEEPTTL DISCARDS the TTL the key already had, silently, so a key that was expiring in an hour becomes permanent.",
    fields: [
      {
        name: "expiry",
        label: "Expiry form",
        type: "select",
        options: [
          { value: "", label: "None, and clear any existing TTL" },
          { value: "seconds", label: "EX, relative seconds" },
          { value: "milliseconds", label: "PX, relative milliseconds" },
          { value: "at-unix-seconds", label: "EXAT, absolute unix seconds" },
          { value: "keep", label: "KEEPTTL, leave the existing TTL alone" },
        ],
        value: "seconds",
        hint: "EXAT and PXAT need Redis 6.2 or newer. They avoid the drift you get from recomputing a duration on every write.",
      },
      {
        name: "ttl-seconds",
        label: "Expiry value",
        value: "3600",
        hint: "Read in whichever unit the form above selects. Ignored for KEEPTTL and for none.",
      },
      {
        name: "keep-ttl",
        label: "Add KEEPTTL as well",
        type: "checkbox",
        checked: false,
        hint: "Only applies when no explicit expiry is set. It is the fix for the silent TTL loss above.",
      },
    ],
  },
  {
    legend: "Overwrite and return",
    fields: [
      {
        name: "mode",
        label: "When may it write?",
        type: "select",
        options: [
          { value: "", label: "Always, overwriting whatever is there" },
          { value: "only-if-new", label: "NX, only if the key does not exist" },
          { value: "only-if-exists", label: "XX, only if the key already exists" },
        ],
        value: "",
      },
      {
        name: "get-old-value",
        label: "Return the previous value (GET)",
        type: "checkbox",
        checked: false,
        hint: "NX together with GET needs Redis 7.0 or newer. Before that the server rejected the combination as a syntax error.",
      },
    ],
  },
];

export const REDIS_ZRANGE_SECTIONS: SpecSection[] = [
  {
    legend: "What to query",
    fields: [
      { name: "key", label: "Key", value: "leaderboard" },
      {
        name: "by",
        label: "Range by",
        type: "select",
        options: [
          { value: "index", label: "Index, 0 to -1" },
          { value: "score", label: "BYSCORE, -inf to +inf" },
          { value: "lex", label: "BYLEX, - to +" },
        ],
        value: "index",
        hint: "The legal bound syntax changes with this: index takes integers, BYSCORE takes scores or -inf and +inf, BYLEX requires every bound to start with [ or ( or be - or +.",
      },
    ],
  },
  {
    legend: "The range",
    hint: "With REV the higher bound comes FIRST. Emitting the bounds in the order they were written produces an empty result rather than an error, which is the trap this tool exists for.",
    fields: [
      { name: "min", label: "Lower bound", value: "0" },
      { name: "max", label: "Upper bound", value: "-1" },
      {
        name: "reverse",
        label: "Reverse (REV)",
        type: "checkbox",
        checked: false,
        hint: "The builder swaps the two bounds for you when this is on.",
      },
      {
        name: "limit",
        label: "LIMIT offset and count",
        value: "",
        placeholder: "0 10",
        hint: "Two numbers. LIMIT is only legal with BYSCORE or BYLEX, never with an index range.",
      },
      {
        name: "with-scores",
        label: "WITHSCORES",
        type: "checkbox",
        checked: true,
        hint: "Not legal with BYLEX, because a lexicographic range assumes every member shares one score.",
      },
    ],
  },
];

export const redisSetForm = formGeneratorFor(REDIS_SET_SECTIONS, buildSetCommand);
export const redisZrangeForm = formGeneratorFor(REDIS_ZRANGE_SECTIONS, buildZrange);
