// The analyzers behind the ten Redis pages.
//
// Each one turns a paste into the site's standard AnalysisResult. The real work
// lives in redis-slot.ts, resp.ts, redis-glob.ts, redis-units.ts and
// redis-connection.ts; this file is the seam between those and the workbench,
// and it holds the judgement about what counts as a finding.
//
// The bar for a finding here is that it changes what somebody should DO. A
// hash tag that quietly failed to apply is a finding, because two keys the
// author believes are co-located are not. A key with no braces at all is not a
// finding, because nothing is wrong with it.

import type { AnalysisResult, Finding } from "./findings";
import { crossSlotCheck, evenSplitOwner, hashSlot, SLOT_COUNT } from "./redis-slot";
import {
  decodeResp,
  encodeCommand,
  renderValue,
  respTypeName,
  splitCommand,
  RESP3_ONLY,
  type RespNode,
} from "./resp";
import { explainPattern, redisGlob } from "./redis-glob";
import {
  formatBytes,
  humanizeMs,
  parseMemory,
  parseTtl,
  ttlCommands,
  TTL_NO_EXPIRY,
  TTL_NO_KEY,
  type TtlUnit,
} from "./redis-units";
import { parseRedisUrl, parseStreamId, STREAM_SPECIALS } from "./redis-connection";

const lines = (input: string): string[] =>
  input
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

const ok = (title: string, detail: string): AnalysisResult["verdict"] => ({
  ok: true,
  title,
  detail,
});
const bad = (title: string, detail: string, line?: number): AnalysisResult["verdict"] => ({
  ok: false,
  title,
  detail,
  line,
});

// --- 1. hash slot calculator ------------------------------------------------

export function analyzeHashSlot(input: string, primaries = 3): AnalysisResult {
  const keys = lines(input);
  if (keys.length === 0) {
    return { verdict: bad("Nothing to hash", "Paste one key per line."), findings: [] };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  const results = keys.map((k) => hashSlot(k));

  for (const [i, r] of results.entries()) {
    const owner = evenSplitOwner(r.slot, primaries);
    rows.push(
      `${String(r.slot).padStart(5)}  ${r.tag.tagged ? `{${r.tag.hashed}}` : "(whole key)"}  node ${owner}  ${r.key}`,
    );

    if (r.tag.note !== undefined) {
      findings.push({
        id: "REDIS-TAG-INERT",
        severity: "high",
        lens: "reliability",
        title: "This key has braces that do not form a hash tag",
        resource: r.key,
        line: i + 1,
        detail: `${r.tag.note} Any key written this way is distributed as though the braces were ordinary characters, so keys the author expects to be co-located are not.`,
        fix: "A tag needs a { followed later by a } with at least one byte between them. {} is not a tag, and a { with no closing } is not a tag.",
        evidence: `slot ${r.slot}`,
      });
    }
  }

  const tagged = results.filter((r) => r.tag.tagged);
  const moved = tagged.filter((r) => r.slot !== r.rawSlot);
  const distinct = new Set(results.map((r) => r.slot));

  if (results.length > 1 && distinct.size > 1) {
    findings.push({
      id: "REDIS-CROSSSLOT",
      severity: "info",
      lens: "validity",
      title: `These keys span ${distinct.size} slots, so they cannot be used in one multi-key command`,
      resource: `${results.length} keys`,
      detail:
        "MGET, MSET, SUNIONSTORE, a Lua script declaring several KEYS, and a transaction all require every key to live in the same slot. Redis rejects the command with CROSSSLOT rather than fetching across nodes.",
      fix: "Give the keys a shared hash tag, for example {user1000}:profile and {user1000}:sessions, or issue one command per key.",
      evidence: `slots ${[...distinct].sort((a, b) => a - b).slice(0, 8).join(", ")}${distinct.size > 8 ? "..." : ""}`,
    });
  }

  return {
    verdict: ok(
      distinct.size === 1 && results.length > 1
        ? `All ${results.length} keys are in slot ${[...distinct][0]}`
        : `${results.length} key${results.length === 1 ? "" : "s"} across ${distinct.size} slot${distinct.size === 1 ? "" : "s"}`,
      `CRC16 of the hashed part, masked to ${SLOT_COUNT} slots. ${moved.length} key${moved.length === 1 ? "" : "s"} had a hash tag that changed the slot. Node numbers assume an even split across ${primaries} primaries, which is a guess: only CLUSTER NODES knows the real ranges.`,
    ),
    findings,
    formatted: `slot   hashed              owner    key\n${rows.join("\n")}`,
    formattedLabel: "Slot per key",
    formattedApply: false,
  };
}

// --- 2. hash tag tester -----------------------------------------------------

export function analyzeHashTag(input: string): AnalysisResult {
  const keys = lines(input);
  if (keys.length === 0) {
    return {
      verdict: bad("Nothing to check", "Paste the keys you intend to use together, one per line."),
      findings: [],
    };
  }

  const check = crossSlotCheck(keys);
  const findings: Finding[] = [];
  const untagged = check.slots.filter((s) => !s.tag.tagged);

  if (!check.ok) {
    findings.push({
      id: "REDIS-CROSSSLOT",
      severity: "critical",
      lens: "validity",
      title: "These keys are NOT co-located, so a multi-key command over them fails",
      resource: `${keys.length} keys`,
      detail: `They land in ${check.distinct.length} different slots. Redis answers a multi-key command spanning slots with CROSSSLOT Keys in request don't hash to the same slot, and that is a slot check rather than a node check: two slots on the same node today still fail, because the answer has to survive a resharding.`,
      fix: "Wrap the shared part of every key in braces, so all of them hash the same tag. {user1000}:profile and {user1000}:sessions are one slot; user1000:profile and user1000:sessions are two.",
      evidence: check.slots.map((s) => `${s.key} -> ${s.slot}`).join("\n"),
    });
  }
  for (const [i, s] of check.slots.entries()) {
    if (s.tag.note !== undefined) {
      findings.push({
        id: "REDIS-TAG-INERT",
        severity: "high",
        lens: "reliability",
        title: "Braces present but inert",
        resource: s.key,
        line: i + 1,
        detail: s.tag.note,
        fix: "Use { ... } with at least one byte between the braces.",
      });
    }
  }
  if (check.ok && untagged.length === keys.length && keys.length > 1) {
    findings.push({
      id: "REDIS-TAG-LUCKY",
      severity: "medium",
      lens: "reliability",
      title: "Same slot by coincidence, not by design",
      resource: `${keys.length} keys`,
      detail:
        "None of these keys has a hash tag, so nothing guarantees they stay together. They collide into one slot today because CRC16 happened to agree, and a change to any key name breaks it silently.",
      fix: "Add a shared hash tag if co-location is required rather than incidental.",
    });
  }

  const table = check.slots
    .map((s) => `${String(s.slot).padStart(5)}  ${s.tag.tagged ? `{${s.tag.hashed}}` : "(none)"}  ${s.key}`)
    .join("\n");

  return {
    verdict: check.ok
      ? ok(
          `All ${keys.length} keys hash to slot ${check.distinct[0]}`,
          "A multi-key command over these is legal, and stays legal across a resharding because the slot follows the tag.",
        )
      : bad(
          `${check.distinct.length} slots, so CROSSSLOT`,
          "A multi-key command over these keys is rejected by Redis Cluster.",
        ),
    findings,
    formatted: `slot   tag        key\n${table}`,
    formattedLabel: "Slot per key",
    formattedApply: false,
  };
}

// --- 3, 4, 5. RESP ----------------------------------------------------------

function respFindings(nodes: RespNode[], usesResp3: boolean): Finding[] {
  const findings: Finding[] = [];
  const walk = (node: RespNode): void => {
    if (node.value.kind === "error" || node.value.kind === "blobError") {
      const text = node.value.value;
      const code = text.split(" ")[0];
      findings.push({
        id: `REDIS-REPLY-${code}`,
        severity: "high",
        lens: "reliability",
        title: `Error reply: ${code}`,
        resource: `byte ${node.start}`,
        detail: ERROR_CODES[code] ?? text,
        fix: ERROR_FIXES[code] ?? "Read the message; Redis error replies carry their own explanation after the code.",
        evidence: text,
      });
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const node of nodes) walk(node);

  if (usesResp3) {
    findings.push({
      id: "REDIS-RESP3",
      severity: "info",
      lens: "validity",
      title: "This stream uses RESP3 types",
      resource: "protocol",
      detail:
        "RESP3 arrived in Redis 6 and is opt-in: a connection speaks RESP2 until it sends HELLO 3. A client that never sent HELLO 3 will not understand these replies.",
      fix: "Confirm the client sends HELLO 3, and that the server is Redis 6 or newer.",
    });
  }
  return findings;
}

const ERROR_CODES: Record<string, string> = {
  WRONGTYPE: "The key exists and holds a different type than the command expects, for example GET against a hash. Redis does not coerce types.",
  MOVED: "This slot lives on another node permanently. The client is expected to follow the redirect and update its slot map.",
  ASK: "This slot is migrating and this specific key has already moved. Unlike MOVED this is a ONE-OFF redirect and must not update the slot map.",
  CROSSSLOT: "A multi-key command whose keys do not all hash to the same slot.",
  OOM: "maxmemory is reached and the eviction policy cannot free anything, so writes are refused.",
  LOADING: "The server is loading its dataset from disk and is not ready to serve.",
  BUSYGROUP: "The consumer group already exists. XGROUP CREATE is not idempotent.",
  NOSCRIPT: "EVALSHA was given a SHA the server does not have cached. The script cache is not persistent and is cleared by SCRIPT FLUSH and by a restart.",
  NOAUTH: "The connection is not authenticated.",
  READONLY: "A write was sent to a replica.",
  MISCONF: "Redis is configured to save to disk but the last save failed, so writes are refused.",
  BUSY: "A script has been running longer than lua-time-limit.",
  NOPROTO: "The server does not support the requested protocol version, so RESP3 is unavailable.",
};

const ERROR_FIXES: Record<string, string> = {
  WRONGTYPE: "Check the key name for a collision between two features sharing a namespace, and use TYPE key to see what is actually stored.",
  MOVED: "Follow the redirect to the given node and refresh the slot map. A client doing this per command rather than caching the map is a latency problem.",
  ASK: "Send ASKING then retry on the named node, once. Do NOT update the slot map, because the slot has not finished moving.",
  CROSSSLOT: "Give the keys a shared hash tag, or split into one command per key.",
  OOM: "Raise maxmemory, or set a policy that can evict such as allkeys-lru. With noeviction, which is the default, Redis refuses writes rather than dropping data.",
  NOSCRIPT: "Fall back to EVAL with the script body, then use EVALSHA afterwards. Every client should implement this fallback.",
  BUSYGROUP: "Use XGROUP CREATE ... MKSTREAM and treat BUSYGROUP as success on startup.",
};

export function analyzeResp(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: bad("Nothing to decode", "Paste a RESP reply."), findings: [] };
  }
  const result = decodeResp(input);
  const findings = respFindings(result.nodes, result.usesResp3);

  if (result.error !== undefined) {
    const before = input.slice(0, result.error.offset);
    findings.unshift({
      id: "RESP-PARSE",
      severity: "critical",
      lens: "validity",
      title: result.error.message,
      resource: `byte ${result.error.offset}`,
      detail: result.error.hint ?? "The stream does not parse as RESP from this point.",
      fix: "Check that the capture is complete and that CRLF line endings survived the copy.",
      evidence: JSON.stringify(input.slice(Math.max(0, result.error.offset - 24), result.error.offset + 24)),
    });
    return {
      verdict: bad(
        "Not valid RESP",
        `${result.error.message}, at byte ${result.error.offset}.`,
        before.split("\n").length,
      ),
      findings,
      formatted: result.nodes.map((n) => renderValue(n.value)).join("\n"),
      formattedLabel: `Decoded before the error (${result.nodes.length} complete ${result.nodes.length === 1 ? "reply" : "replies"})`,
      formattedApply: false,
    };
  }

  const rendered = result.nodes.map((n) => renderValue(n.value)).join("\n");
  const tree = result.nodes.map((n) => describe(n, "")).join("\n");

  return {
    verdict: ok(
      `${result.nodes.length} complete ${result.nodes.length === 1 ? "reply" : "replies"}`,
      `Valid ${result.usesResp3 ? "RESP3" : "RESP2"}. ${result.consumed} bytes consumed.`,
    ),
    findings,
    formatted: `${rendered}\n\n--- structure ---\n${tree}`,
    formattedLabel: "As redis-cli would print it",
    formattedApply: false,
  };
}

function describe(node: RespNode, indent: string): string {
  const marker = node.value.kind;
  const head = `${indent}${marker}${node.version === 3 ? " (RESP3)" : ""}  bytes ${node.start}..${node.end}`;
  if (node.children === undefined) return head;
  return [head, ...node.children.map((c) => describe(c, indent + "  "))].join("\n");
}

export function analyzeCommandToResp(input: string): AnalysisResult {
  const commandLines = input.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (commandLines.length === 0) {
    return { verdict: bad("Nothing to encode", "Type a command, for example SET foo bar."), findings: [] };
  }

  const findings: Finding[] = [];
  const out: string[] = [];
  let bytes = 0;

  for (const [i, line] of commandLines.entries()) {
    const { args, error } = splitCommand(line);
    if (error !== undefined) {
      findings.push({
        id: "REDIS-QUOTE",
        severity: "high",
        lens: "validity",
        title: error,
        resource: line,
        line: i + 1,
        detail: "redis-cli splits on whitespace outside quotes. An unclosed quote swallows the rest of the line into one argument.",
        fix: "Close the quote, or escape it as \\\" inside a double-quoted argument.",
      });
      continue;
    }
    if (args.length === 0) continue;
    const encoded = encodeCommand(args);
    bytes += new TextEncoder().encode(encoded).length;
    out.push(encoded.replace(/\r\n/g, "\\r\\n\n"));

    if (args.some((a) => a.includes("\n"))) {
      findings.push({
        id: "REDIS-ARG-NEWLINE",
        severity: "info",
        lens: "validity",
        title: "An argument contains a newline",
        resource: args[0],
        line: i + 1,
        detail: "This is legal. A bulk string is length-prefixed, so any byte is allowed inside it including CR and LF.",
        fix: "Nothing to change. It is worth knowing that the inline command form could not carry this, which is one reason clients never use it.",
      });
    }
  }

  return {
    verdict: ok(
      `${out.length} command${out.length === 1 ? "" : "s"}, ${bytes} bytes on the wire`,
      "A client always sends an array of bulk strings, whatever the reply type will be.",
    ),
    findings,
    formatted: out.join("\n"),
    formattedLabel: "RESP bytes (CRLF shown as \\r\\n)",
    formattedApply: false,
  };
}

// --- 6. glob tester ---------------------------------------------------------

export function analyzeGlob(input: string, pattern: string): AnalysisResult {
  if (pattern.trim() === "") {
    return { verdict: bad("No pattern", "Enter a pattern such as user:*:session."), findings: [] };
  }
  const keys = input.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (keys.length === 0) {
    return { verdict: bad("No keys", "Paste the keys to test, one per line."), findings: [] };
  }

  const rows: string[] = [];
  let matched = 0;
  let aborted = 0;
  for (const key of keys) {
    const r = redisGlob(pattern, key);
    if (r.aborted === true) aborted += 1;
    if (r.matched) matched += 1;
    rows.push(`${r.matched ? "MATCH  " : "       "}${key}`);
  }

  const findings: Finding[] = explainPattern(pattern).map((note, i) => ({
    id: `REDIS-GLOB-${i}`,
    severity: "medium",
    lens: "validity",
    title: note.title,
    resource: pattern,
    detail: note.detail,
    fix: "Adjust the pattern if it does not mean what you intended. None of these make it invalid, which is why nothing reports them at runtime.",
  }));

  if (aborted > 0) {
    findings.unshift({
      id: "REDIS-GLOB-PATHOLOGICAL",
      severity: "high",
      lens: "reliability",
      title: `${aborted} key${aborted === 1 ? "" : "s"} hit the matching step limit`,
      resource: pattern,
      detail:
        "A pattern with several stars separated by literals backtracks heavily. Redis has the same behaviour, and on a large keyspace with KEYS it blocks the server for the duration.",
      fix: "Simplify the pattern, and use SCAN MATCH rather than KEYS so the work is bounded per call.",
    });
  }

  return {
    verdict: ok(
      `${matched} of ${keys.length} keys match`,
      "Matched with Redis's own stringmatchlen rules, on bytes, which is not the same as shell glob or minimatch.",
    ),
    findings,
    formatted: rows.join("\n"),
    formattedLabel: `Keys matching ${pattern}`,
    formattedApply: false,
  };
}

// --- 7. connection URL ------------------------------------------------------

export function analyzeRedisUrl(input: string): AnalysisResult {
  const result = parseRedisUrl(input);
  if (result.parts === undefined) {
    return {
      verdict: bad("Not a Redis URL", result.error ?? "Could not parse."),
      findings: [],
    };
  }
  const p = result.parts;
  const findings: Finding[] = result.warnings.map((w, i) => ({
    id: `REDIS-URL-${i}`,
    severity: w.includes("plaintext") || w.includes("password is in the URL") ? "high" : "medium",
    lens: "security",
    title: w.split(".")[0],
    resource: p.host === "" ? (p.socketPath ?? "socket") : `${p.host}:${p.port}`,
    detail: w,
    fix: w.includes("plaintext")
      ? "Use rediss:// if the server has TLS enabled. If it does not, the credentials cross the network in the clear."
      : "Supply the password out of band where the client supports it.",
  }));

  const rows = [
    ["scheme", p.scheme + (p.tls ? "  (TLS)" : "  (plaintext)")],
    ...(p.socketPath !== undefined ? [["socket", p.socketPath]] : [["host", p.host], ["port", String(p.port)]]),
    ["database", String(p.db)],
    ["username", p.username ?? "(none, so the default user)"],
    ["password", p.password === undefined ? "(none)" : `${"*".repeat(Math.min(12, p.password.length))}  (${p.password.length} chars)`],
    ...p.params.map(([k, v]) => [`param ${k}`, v]),
  ];

  return {
    verdict: ok(
      `${p.tls ? "TLS" : "Plaintext"} connection to ${p.socketPath ?? `${p.host}:${p.port}`}, database ${p.db}`,
      "The path component of a Redis URL is the database index, not a path.",
    ),
    findings,
    formatted: rows.map(([k, v]) => `${k.padEnd(12)} ${v}`).join("\n"),
    formattedLabel: "Parsed",
    formattedApply: false,
  };
}

// --- 8, 9. units ------------------------------------------------------------

export function analyzeMemoryUnit(input: string): AnalysisResult {
  const values = lines(input);
  if (values.length === 0) {
    return { verdict: bad("Nothing to convert", "Enter a value such as 1gb or 512mb."), findings: [] };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];

  for (const [i, value] of values.entries()) {
    const parsed = parseMemory(value);
    if (parsed.bytes === null) {
      findings.push({
        id: "REDIS-MEM-PARSE",
        severity: "high",
        lens: "validity",
        title: parsed.error ?? "Could not parse",
        resource: value,
        line: i + 1,
        detail: "redis.conf accepts a number with an optional b, k, kb, m, mb, g or gb suffix.",
        fix: "Write the value as a number plus one of those suffixes.",
      });
      continue;
    }
    const f = formatBytes(parsed.bytes);
    rows.push(`${value.padEnd(10)} = ${f.bytes.padStart(18)} bytes   ${f.mb.padStart(12)}   ${f.gb.padStart(12)}`);

    if (parsed.ambiguity !== undefined) {
      findings.push({
        id: "REDIS-MEM-DECIMAL",
        severity: "high",
        lens: "reliability",
        title: `"${value}" is the DECIMAL unit, which is ${parsed.ambiguity.percent.toFixed(1)}% smaller than "${value}b"`,
        resource: value,
        line: i + 1,
        detail: `In redis.conf a suffix without b is decimal and a suffix with b is binary. ${value} is ${parsed.bytes.toLocaleString("en-US")} bytes; ${value}b is ${parsed.ambiguity.binary.toLocaleString("en-US")} bytes. The difference is ${parsed.ambiguity.differenceBytes.toLocaleString("en-US")} bytes.`,
        fix: `If you meant the binary unit, write ${value}b. This is the single most common redis.conf mistake, and it shows up much later as eviction starting sooner than the capacity plan said it would.`,
      });
    }
  }

  return {
    verdict: ok(
      `${rows.length} value${rows.length === 1 ? "" : "s"} converted`,
      "redis.conf treats k as 1000 and kb as 1024. The b is the whole difference.",
    ),
    findings,
    formatted: rows.length === 0 ? "" : `value        bytes                         MiB            GiB\n${rows.join("\n")}`,
    formattedLabel: "Converted",
    formattedApply: false,
  };
}

export function analyzeTtl(input: string, unit: TtlUnit): AnalysisResult {
  const values = lines(input);
  if (values.length === 0) {
    return { verdict: bad("Nothing to convert", "Enter a TTL, or a duration such as 3d."), findings: [] };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];

  for (const [i, value] of values.entries()) {
    const parsed = parseTtl(value, unit);
    if (parsed.sentinel !== undefined) {
      const isNoKey = parsed.sentinel === "no-key";
      findings.push({
        id: isNoKey ? "REDIS-TTL-NOKEY" : "REDIS-TTL-PERSIST",
        severity: isNoKey ? "high" : "info",
        lens: "reliability",
        title: isNoKey
          ? `${TTL_NO_KEY} means the key does not exist`
          : `${TTL_NO_EXPIRY} means the key exists with no expiry`,
        resource: value,
        line: i + 1,
        detail: isNoKey
          ? "TTL returns -2 for a missing key. It is not a duration, and a monitoring system that averages TTLs will quietly fold it in as a negative number."
          : "TTL returns -1 for a key that exists and will never expire. Also not a duration.",
        fix: isNoKey
          ? "Check whether the key was evicted, expired, or never written. EXISTS distinguishes the first two from the third only in combination with a log."
          : "If the key was expected to expire, something called PERSIST, or the write path used SET without EX and overwrote the TTL. A plain SET clears an existing expiry, which is the usual cause.",
      });
      rows.push(`${value.padEnd(14)} sentinel: ${isNoKey ? "no such key" : "no expiry"}`);
      continue;
    }
    if (parsed.ms === null) {
      findings.push({
        id: "REDIS-TTL-PARSE",
        severity: "high",
        lens: "validity",
        title: parsed.error ?? "Could not parse",
        resource: value,
        line: i + 1,
        detail: "Enter a number, or a duration such as 90m, 12h or 3d.",
        fix: "Use a plain number in the selected unit, or a duration suffix.",
      });
      continue;
    }
    rows.push(
      `${value.padEnd(14)} ${String(parsed.ms).padStart(14)} ms  ${String(parsed.ms / 1000).padStart(12)} s   ${humanizeMs(parsed.ms)}`,
    );
    if (parsed.ms > 0 && parsed.ms < 1000 && unit === "seconds") {
      findings.push({
        id: "REDIS-TTL-SUBSECOND",
        severity: "medium",
        lens: "validity",
        title: "Sub-second TTL cannot be expressed with EXPIRE",
        resource: value,
        line: i + 1,
        detail: "EXPIRE takes whole seconds and rounds. Anything under a second needs PEXPIRE.",
        fix: `Use PEXPIRE key ${parsed.ms}.`,
      });
    }
  }

  const first = values.map((v) => parseTtl(v, unit)).find((p) => p.ms !== null);
  const commands = first?.ms !== undefined && first.ms !== null ? ttlCommands(first.ms) : [];

  return {
    verdict: ok(
      `${rows.length} value${rows.length === 1 ? "" : "s"}`,
      "TTL returns seconds and PTTL returns milliseconds. -1 and -2 are sentinels, not durations.",
    ),
    findings,
    formatted:
      rows.length === 0
        ? ""
        : `input          milliseconds        seconds   human\n${rows.join("\n")}` +
          (commands.length > 0
            ? `\n\n--- commands for the first value ---\n${commands.map((c) => `${c.command.padEnd(34)} ${c.note}`).join("\n")}`
            : ""),
    formattedLabel: "Converted",
    formattedApply: false,
  };
}

// --- 10. stream IDs ---------------------------------------------------------

export function analyzeStreamId(input: string): AnalysisResult {
  const ids = lines(input);
  if (ids.length === 0) {
    return { verdict: bad("Nothing to parse", "Paste stream IDs, one per line."), findings: [] };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  let previous: { ms: number; seq: number } | null = null;

  for (const [i, raw] of ids.entries()) {
    const id = parseStreamId(raw);
    if (id.error !== undefined) {
      findings.push({
        id: "REDIS-STREAMID-PARSE",
        severity: "high",
        lens: "validity",
        title: id.error,
        resource: raw,
        line: i + 1,
        detail: "A stream ID is ms-seq, where ms is a Unix millisecond timestamp.",
        fix: "Write it as 1700000000000-0, or use one of the special forms - + $ > *.",
      });
      continue;
    }
    if (id.special !== undefined) {
      rows.push(`${raw.padEnd(24)} special: ${id.special}`);
      findings.push({
        id: `REDIS-STREAMID-${id.special.toUpperCase()}`,
        severity: id.special === "new" || id.special === "last" ? "info" : "info",
        lens: "validity",
        title: `${raw} is a special form, not a timestamp`,
        resource: raw,
        line: i + 1,
        detail: STREAM_SPECIALS[id.special],
        fix: "Nothing to change if this is what you meant. Confusing $ with > in XREADGROUP is the classic cause of a consumer that re-reads or never reads.",
      });
      continue;
    }

    const date = new Date(id.ms);
    const dateText = Number.isFinite(date.getTime()) ? date.toISOString() : "(out of range)";
    rows.push(
      `${raw.padEnd(24)} ${dateText}  seq ${id.seq}${id.seqImplied === true ? "  (implied)" : ""}`,
    );

    if (id.ms > 0 && id.ms < 1e11) {
      findings.push({
        id: "REDIS-STREAMID-SECONDS",
        severity: "high",
        lens: "validity",
        title: "This looks like seconds, not milliseconds",
        resource: raw,
        line: i + 1,
        detail: `A stream ID's first part is milliseconds since the epoch. ${id.ms} read as milliseconds is ${dateText}, which is in 1970. Read as seconds it would be ${new Date(id.ms * 1000).toISOString()}.`,
        fix: "Multiply by 1000. An ID built from a seconds timestamp sorts before every real entry, so XRANGE from it returns the whole stream.",
      });
    }
    if (previous !== null && (id.ms < previous.ms || (id.ms === previous.ms && id.seq < previous.seq))) {
      findings.push({
        id: "REDIS-STREAMID-ORDER",
        severity: "medium",
        lens: "validity",
        title: "This ID is smaller than the one before it",
        resource: raw,
        line: i + 1,
        detail: "Stream IDs must strictly increase. XADD refuses an ID that is not greater than the stream's last, with ERR The ID specified in XADD is equal or smaller than the target stream top item.",
        fix: "Let the server generate IDs with * unless you have a reason not to.",
      });
    }
    previous = { ms: id.ms, seq: id.seq };
  }

  return {
    verdict: ok(
      `${rows.length} ID${rows.length === 1 ? "" : "s"} parsed`,
      "The first part is a Unix millisecond timestamp; the second disambiguates entries written in the same millisecond.",
    ),
    findings,
    formatted: rows.length === 0 ? "" : `id                       time (UTC)                  seq\n${rows.join("\n")}`,
    formattedLabel: "Parsed",
    formattedApply: false,
  };
}

// --- RESP3 comparison -------------------------------------------------------

export function analyzeResp3(input: string): AnalysisResult {
  const base = analyzeResp(input);
  if (!base.verdict.ok) return base;

  const result = decodeResp(input);
  const notes: string[] = [];
  const walk = (node: RespNode): void => {
    const marker = Object.entries({
      map: "%",
      set: "~",
      push: ">",
      double: ",",
      boolean: "#",
      bignum: "(",
      blobError: "!",
      verbatim: "=",
    }).find(([kind]) => kind === node.value.kind)?.[1];
    if (marker !== undefined && RESP3_ONLY.has(marker)) {
      notes.push(
        `${respTypeName(marker)} (${marker}) at byte ${node.start}: in RESP2 this arrives as ${RESP2_EQUIVALENT[node.value.kind] ?? "a flat array"}`,
      );
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const node of result.nodes) walk(node);

  return {
    ...base,
    verdict: ok(
      result.usesResp3 ? "RESP3, with types RESP2 does not have" : "RESP2 only",
      result.usesResp3
        ? "The listed types below change shape on a RESP2 connection, which is what a client sees if it never sent HELLO 3."
        : "Nothing here needs RESP3. This decodes identically on both protocol versions.",
    ),
    formatted:
      base.formatted +
      (notes.length > 0 ? `\n\n--- what RESP2 would have sent ---\n${notes.join("\n")}` : ""),
  };
}

const RESP2_EQUIVALENT: Record<string, string> = {
  map: "a flat array of alternating keys and values, so the client has to pair them up",
  set: "a plain array, with no signal that the order is meaningless",
  push: "a plain array, indistinguishable from a normal reply without tracking subscription state",
  double: "a bulk string, which the client parses to a number itself",
  boolean: "an integer 1 or 0",
  bignum: "a bulk string",
  blobError: "a simple error, which cannot contain binary or newlines",
  verbatim: "a bulk string, losing the format hint",
};
