// Analyzers for the second Redis batch: config, ACLs, INFO, SLOWLOG and
// CLUSTER NODES.
//
// Same seam as redis-analyze.ts. The engine work is in redis-conf.ts,
// redis-acl.ts, redis-info.ts and redis-cluster.ts; this file decides what is
// worth telling somebody about.

import type { AnalysisResult, Finding, Severity } from "./findings";
import {
  DANGEROUS_COMMANDS,
  DIRECTIVES,
  EVICTION_POLICIES,
  KEYSPACE_FLAGS,
  parseKeyspaceFlags,
  parseRedisConf,
  toConfigSet,
  type ConfParse,
} from "./redis-conf";
import { auditAcl, parseAclRules, ACL_CATEGORIES } from "./redis-acl";
import { deriveInfo, parseInfo, parseSlowlog, SLOW_CAUSES } from "./redis-info";
import { assessCluster, formatRanges, parseClusterNodes } from "./redis-cluster";

const ok = (title: string, detail: string): AnalysisResult["verdict"] => ({ ok: true, title, detail });
const bad = (title: string, detail: string, line?: number): AnalysisResult["verdict"] => ({
  ok: false,
  title,
  detail,
  line,
});
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to read", what),
  findings: [],
});

// --- 1. redis.conf validator ------------------------------------------------

export function analyzeConfValidate(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste a redis.conf.");
  const conf = parseRedisConf(input);
  const findings: Finding[] = [];

  for (const e of conf.errors) {
    findings.push({
      id: "CONF-SYNTAX",
      severity: "critical",
      lens: "validity",
      title: e.message,
      resource: `line ${e.line}`,
      line: e.line,
      detail: "Redis parses this file at startup and refuses to start if a line does not parse. There is no partial load.",
      fix: "Balance the quotes on this line.",
    });
  }

  for (const dup of conf.duplicates) {
    findings.push({
      id: "CONF-DUPLICATE",
      severity: "high",
      lens: "reliability",
      title: `${dup.key} is set ${dup.lines.length} times`,
      resource: dup.key,
      line: dup.lines[dup.lines.length - 1],
      detail: `Redis uses the LAST occurrence, on line ${dup.lines[dup.lines.length - 1]}, and ignores the earlier ones silently. Nothing warns about this, so an edit made in the wrong place has no effect and looks like Redis ignored it.`,
      fix: `Keep one ${dup.key} line. The others are on lines ${dup.lines.slice(0, -1).join(", ")}.`,
    });
  }

  for (const d of conf.directives) {
    if (DIRECTIVES[d.key] === undefined && d.key !== "include") {
      findings.push({
        id: "CONF-UNKNOWN",
        severity: "low",
        lens: "validity",
        title: `${d.name} is not in this tool's directive list`,
        resource: d.name,
        line: d.line,
        detail:
          "This is not the same as saying it is invalid. This tool carries a curated list of the directives it can reason about rather than a guessed full one, and anything outside it is reported rather than assumed correct. Redis itself refuses to start on a genuinely unknown directive.",
        fix: "Check the spelling against redis.conf for your version. Directives are renamed between versions, for example hash-max-ziplist-entries became hash-max-listpack-entries in 7.0.",
      });
    }
  }

  const policy = conf.map.get("maxmemory-policy");
  if (policy !== undefined && EVICTION_POLICIES[policy.args[0]] === undefined) {
    findings.push({
      id: "CONF-POLICY",
      severity: "critical",
      lens: "validity",
      title: `"${policy.args[0]}" is not an eviction policy`,
      resource: "maxmemory-policy",
      line: policy.line,
      detail: `Redis accepts exactly these: ${Object.keys(EVICTION_POLICIES).join(", ")}. An invalid value stops the server starting.`,
      fix: "Use allkeys-lru for a cache, or noeviction for a datastore.",
    });
  }

  if (conf.includes.length > 0) {
    findings.push({
      id: "CONF-INCLUDE",
      severity: "info",
      lens: "validity",
      title: `${conf.includes.length} include directive${conf.includes.length === 1 ? "" : "s"}`,
      resource: conf.includes.join(", "),
      detail:
        "Included files are not visible here, so anything they set is invisible to this analysis. An include placed at the END of the file overrides everything above it, which is the opposite of what most people assume.",
      fix: "Paste the included files too if their settings matter to what you are checking.",
    });
  }

  const summary = conf.directives
    .map((d) => `${String(d.line).padStart(4)}  ${d.key.padEnd(32)} ${d.args.join(" ")}`)
    .join("\n");

  return {
    verdict:
      conf.errors.length > 0
        ? bad(
            `${conf.errors.length} syntax error${conf.errors.length === 1 ? "" : "s"}`,
            "Redis will refuse to start.",
            conf.errors[0].line,
          )
        : ok(
            `${conf.directives.length} directives parsed`,
            `${conf.duplicates.length} scalar directive${conf.duplicates.length === 1 ? " is" : "s are"} set more than once.`,
          ),
    findings,
    formatted: summary === "" ? "" : `line  directive                        value\n${summary}`,
    formattedLabel: "Parsed directives",
    formattedApply: false,
  };
}

// --- 2. production config linter --------------------------------------------

export function analyzeConfLint(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste a redis.conf.");
  const conf = parseRedisConf(input);
  const findings: Finding[] = [];
  const get = (k: string) => conf.map.get(k)?.args[0];
  const add = (
    id: string,
    severity: Severity,
    title: string,
    resource: string,
    detail: string,
    fix: string,
    line?: number,
  ) => findings.push({ id, severity, lens: "security", title, resource, detail, fix, line });

  // --- exposure
  const requirepass = get("requirepass");
  const bind = conf.multi.get("bind");
  const protectedMode = get("protected-mode") ?? "yes";
  const hasUsers = (conf.multi.get("user")?.length ?? 0) > 0;

  if (requirepass === undefined && !hasUsers) {
    add(
      "REDIS-NOAUTH",
      protectedMode === "no" ? "critical" : "high",
      "No authentication is configured",
      "requirepass",
      protectedMode === "no"
        ? "There is no password AND protected-mode is off, so anything that can reach the port has full access with no credentials. This is the configuration behind essentially every public Redis compromise."
        : "There is no password. protected-mode is on, which refuses connections from outside the loopback interface while no password is set, so this is contained rather than open, but it is one bind line away from being open.",
      "Set requirepass, or define ACL users. On Redis 6 and later prefer ACL users, because requirepass only configures the default user.",
      conf.map.get("requirepass")?.line,
    );
  }
  if (protectedMode === "no" && requirepass === undefined && !hasUsers) {
    add(
      "REDIS-PROTECTED-OFF",
      "critical",
      "protected-mode is off with no password",
      "protected-mode",
      "protected-mode exists precisely to stop an unconfigured Redis from accepting the internet. Turning it off without setting a password removes the last guard.",
      "Set protected-mode yes, and set a password.",
      conf.map.get("protected-mode")?.line,
    );
  }
  if (bind !== undefined && bind.some((b) => b.args.includes("0.0.0.0"))) {
    add(
      "REDIS-BIND-ALL",
      requirepass === undefined ? "critical" : "high",
      "Bound to 0.0.0.0, so every interface",
      "bind",
      "This listens on every network interface the host has, including public ones. Combined with no password it is remote code execution, because CONFIG SET dir plus SAVE can write a file anywhere Redis can write.",
      "Bind to the specific private address the application uses, and rely on the network as well as the password rather than either alone.",
      bind[0].line,
    );
  }

  // --- persistence
  const appendonly = get("appendonly") ?? "no";
  const saves = conf.multi.get("save") ?? [];
  const savesDisabled = saves.length > 0 && saves.every((s) => s.args.length === 0 || s.args[0] === "");
  if (appendonly === "no" && (savesDisabled || saves.length === 0)) {
    findings.push({
      id: "REDIS-NO-PERSISTENCE",
      severity: savesDisabled ? "high" : "medium",
      lens: "reliability",
      title: "No persistence is configured",
      resource: "appendonly / save",
      detail: savesDisabled
        ? 'appendonly is no and save is explicitly disabled with save "", so a restart loses everything in memory. That is a valid choice for a pure cache and data loss for anything else.'
        : "appendonly is no and no save schedule is set in this file. Redis has built-in save defaults, so snapshots may still happen, but nothing here says so.",
      fix: "For a cache, state the choice in a comment so the next reader knows it is deliberate. For anything else, set appendonly yes.",
      line: saves[0]?.line,
    });
  }
  if (appendonly === "yes" && get("appendfsync") === "always") {
    findings.push({
      id: "REDIS-FSYNC-ALWAYS",
      severity: "medium",
      lens: "reliability",
      title: "appendfsync always costs roughly an order of magnitude in throughput",
      resource: "appendfsync",
      detail:
        "Every write waits for an fsync. It is the strongest durability Redis offers and it is rarely what people meant to choose; everysec loses at most one second of writes and is the default for that reason.",
      fix: "Use everysec unless losing one second of writes is genuinely unacceptable.",
      line: conf.map.get("appendfsync")?.line,
    });
  }

  // --- memory
  const maxmemory = get("maxmemory");
  const policy = get("maxmemory-policy") ?? "noeviction";
  if (maxmemory === undefined || maxmemory === "0") {
    findings.push({
      id: "REDIS-NO-MAXMEMORY",
      severity: "high",
      lens: "reliability",
      title: "maxmemory is not set",
      resource: "maxmemory",
      detail:
        "Redis will grow until the host runs out and the kernel's OOM killer terminates it, losing everything not persisted. A limit converts that outage into either eviction or a clear OOM error.",
      fix: "Set maxmemory to roughly 60 to 70 percent of the host's memory, leaving room for replication buffers, client buffers and the fork that BGSAVE performs.",
      line: conf.map.get("maxmemory")?.line,
    });
  }
  if (maxmemory !== undefined && maxmemory !== "0" && /^\d+(\.\d+)?[kmg]$/i.test(maxmemory)) {
    findings.push({
      id: "REDIS-MEM-DECIMAL",
      severity: "medium",
      lens: "reliability",
      title: `maxmemory ${maxmemory} uses the DECIMAL suffix`,
      resource: "maxmemory",
      detail:
        "In redis.conf a suffix without b is decimal and with b is binary, so 1g is 1,000,000,000 bytes and 1gb is 1,073,741,824. Capacity planning is done in binary units, so the decimal form gives about seven percent less than intended.",
      fix: `Write ${maxmemory}b if you meant the binary unit.`,
      line: conf.map.get("maxmemory")?.line,
    });
  }
  if (maxmemory !== undefined && maxmemory !== "0" && policy === "noeviction") {
    findings.push({
      id: "REDIS-NOEVICTION",
      severity: "medium",
      lens: "reliability",
      title: "maxmemory is set but the policy is noeviction",
      resource: "maxmemory-policy",
      detail:
        "At the limit, writes fail with OOM while reads keep working. For a datastore that is correct and deliberate. For a cache it is an outage where an eviction was wanted, and noeviction is the DEFAULT, so this happens by omission rather than by choice.",
      fix: "For a cache, set allkeys-lru or allkeys-lfu.",
      line: conf.map.get("maxmemory-policy")?.line,
    });
  }
  if (policy.startsWith("volatile-")) {
    findings.push({
      id: "REDIS-VOLATILE",
      severity: "medium",
      lens: "reliability",
      title: `${policy} only evicts keys that have a TTL`,
      resource: "maxmemory-policy",
      detail:
        "If nothing has a TTL, there is nothing eligible to evict and this behaves exactly like noeviction: writes fail at the limit. The failure looks like a policy that is not working rather than one that has nothing to do.",
      fix: "Confirm that keys actually get a TTL, or use the allkeys- variant.",
      line: conf.map.get("maxmemory-policy")?.line,
    });
  }

  // --- operational
  const renamed = (conf.multi.get("rename-command") ?? []).map((d) => d.args[0]?.toUpperCase());
  const stillReachable = DANGEROUS_COMMANDS.filter((c) => !renamed.includes(c));
  if (requirepass === undefined && !hasUsers && stillReachable.length > 0) {
    findings.push({
      id: "REDIS-DANGEROUS",
      severity: "medium",
      lens: "security",
      title: "Destructive commands are reachable with no authentication",
      resource: stillReachable.join(", "),
      detail:
        "FLUSHALL empties the instance, CONFIG can move the data directory, and DEBUG can crash it. With authentication these are an administrative concern; without it they are the attack.",
      fix: "Set a password first. ACL categories are a better tool than rename-command: -@dangerous removes the whole class and survives new commands being added.",
    });
  }
  if (get("stop-writes-on-bgsave-error") === "no") {
    findings.push({
      id: "REDIS-BGSAVE-IGNORE",
      severity: "medium",
      lens: "reliability",
      title: "Write failures on a broken BGSAVE are being ignored",
      resource: "stop-writes-on-bgsave-error",
      detail:
        "The default yes makes Redis refuse writes when a snapshot fails, which is loud and stops silent data loss. Setting it to no means a full disk produces no symptom until the moment you need the snapshot.",
      fix: "Leave it at yes, and alert on rdb_last_bgsave_status instead.",
      line: conf.map.get("stop-writes-on-bgsave-error")?.line,
    });
  }
  const timeout = get("timeout");
  if (timeout !== undefined && timeout !== "0" && Number(timeout) < 60) {
    findings.push({
      id: "REDIS-TIMEOUT-LOW",
      severity: "low",
      lens: "reliability",
      title: `timeout ${timeout} closes idle connections aggressively`,
      resource: "timeout",
      detail: "Pooled clients hold idle connections by design, and closing them produces reconnect churn that looks like a network fault.",
      fix: "0 disables the idle timeout, which is the default and usually correct when clients pool.",
      line: conf.map.get("timeout")?.line,
    });
  }

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const highs = findings.filter((f) => f.severity === "high").length;

  return {
    verdict:
      criticals > 0
        ? bad(`${criticals} critical problem${criticals === 1 ? "" : "s"}`, "This config should not be exposed to a network as it stands.")
        : highs > 0
          ? bad(`${highs} problem${highs === 1 ? "" : "s"} worth fixing before production`, "Nothing is critical, but these are the ones that cause incidents.")
          : ok("No production problems found", `${conf.directives.length} directives checked against the rules this linter carries. Absence of a finding is not proof of a safe config; see what this cannot see.`),
    findings,
  };
}

// --- 3. conf to CONFIG SET --------------------------------------------------

export function analyzeConfToConfigSet(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste a redis.conf.");
  const conf = parseRedisConf(input);
  const lines = toConfigSet(conf);
  const restartOnly = lines.filter((l) => !l.runtime);

  const findings: Finding[] = restartOnly.map((l) => ({
    id: "CONF-RESTART",
    severity: "medium" as Severity,
    lens: "reliability" as const,
    title: l.command.replace(/^#\s*/, "").split(" ")[0] + " cannot be changed at runtime",
    resource: l.command.replace(/^#\s*/, "").split(" ")[0],
    detail: l.note ?? "",
    fix: "Edit the file and restart. CONFIG SET errors on a read-only parameter rather than silently ignoring it, so nothing here fails quietly.",
  }));

  findings.push({
    id: "CONF-NOT-PERSISTED",
    severity: "high",
    lens: "reliability",
    title: "CONFIG SET does not survive a restart",
    resource: "all of them",
    detail:
      "Every one of these changes memory only. A restart reverts to whatever is in the file, which is the classic incident: a fix applied live at 3am, forgotten, and undone by an unrelated restart weeks later.",
    fix: "Run CONFIG REWRITE afterwards to write the running config back to the file, or make the same edit in the file by hand. CONFIG REWRITE needs Redis to have been started with a config file.",
  });

  return {
    verdict: ok(
      `${lines.filter((l) => l.runtime).length} of ${lines.length} directives are settable at runtime`,
      `${restartOnly.length} require a restart and are commented out below.`,
    ),
    findings,
    formatted: lines
      .map((l) => (l.note === undefined ? l.command : `${l.command}\n#   ${l.note}`))
      .join("\n"),
    formattedLabel: "CONFIG SET commands",
    formattedApply: false,
  };
}

// --- 4, 5. ACLs -------------------------------------------------------------

function aclReport(input: string, auditOnly: boolean): AnalysisResult {
  if (input.trim() === "") return empty("Paste an ACL rule line, for example: user app on >secret ~app:* +@read +@write");

  const users = input
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

  const findings: Finding[] = [];
  const blocks: string[] = [];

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
        fix: "Correct the rule. A typo in a category name is the usual cause.",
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
        fix: f.fix,
      });
    }

    if (!auditOnly) {
      blocks.push(
        `${label}\n${user.rules.map((r) => `  ${r.raw.padEnd(18)} ${r.detail}`).join("\n")}\n` +
          `  --\n` +
          `  can log in:   ${user.enabled ? "yes" : "NO, the user is off"}\n` +
          `  passwords:    ${user.nopass ? "nopass, so ANY password works" : user.passwordCount}\n` +
          `  key access:   ${user.keyPatterns.length === 0 ? "none" : user.keyPatterns.join(", ")}\n` +
          `  channels:     ${user.channelPatterns.length === 0 ? "none" : user.channelPatterns.join(", ")}\n` +
          `  commands:     ${user.commandRules.length === 0 ? "none" : user.commandRules.join(" ")}`,
      );
    }
  }

  const criticals = findings.filter((f) => f.severity === "critical").length;

  return {
    verdict:
      criticals > 0
        ? bad(`${criticals} critical problem${criticals === 1 ? "" : "s"}`, "This rule set does not grant what it appears to.")
        : ok(
            `${users.length} rule set${users.length === 1 ? "" : "s"} read`,
            "Rules apply strictly left to right, so a later grant overwrites an earlier revocation.",
          ),
    findings,
    formatted: blocks.join("\n\n"),
    formattedLabel: "What each rule does, in order",
    formattedApply: false,
  };
}

export function analyzeAclDecode(input: string): AnalysisResult {
  return aclReport(input, false);
}

export function analyzeAclValidate(input: string): AnalysisResult {
  const result = aclReport(input, true);
  return {
    ...result,
    formatted: `Categories Redis ships:\n${Object.entries(ACL_CATEGORIES)
      .map(([k, v]) => `  @${k.padEnd(14)} ${v}`)
      .join("\n")}`,
    formattedLabel: "ACL categories",
    formattedApply: false,
  };
}

// --- 6. INFO ----------------------------------------------------------------

export function analyzeInfo(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of INFO, or INFO all.");
  const parsed = parseInfo(input);
  if (parsed.fields.size === 0) {
    return {
      verdict: bad("No INFO fields found", "Expected lines of the form field:value, with # Section headers."),
      findings: [],
    };
  }

  const derived = deriveInfo(parsed);
  const findings: Finding[] = derived
    .filter((d) => d.concern !== undefined)
    .map((d) => ({
      id: `INFO-${d.label.toUpperCase().replace(/[^A-Z]+/g, "-")}`,
      severity: d.concern as Severity,
      lens: "reliability" as const,
      title: `${d.label}: ${d.value}`,
      resource: d.label,
      detail: d.note,
      fix: "See the note. Most of these need a second sample to distinguish a trend from a total.",
    }));

  findings.push({
    id: "INFO-CUMULATIVE",
    severity: "info",
    lens: "reliability",
    title: "Most INFO counters are totals since startup, not rates",
    resource: "stats",
    detail:
      "keyspace_hits, expired_keys, evicted_keys and total_commands_processed all count from the last CONFIG RESETSTAT or restart. A single sample cannot show a problem that began an hour ago on an instance that has been up for a month.",
    fix: "Take two samples a minute apart and compare. The difference is the rate; the absolute number rarely is.",
  });

  const table = derived
    .map((d) => `${d.label.padEnd(34)} ${d.value.padEnd(18)} ${d.concern ?? ""}`)
    .join("\n");
  const notes = derived.map((d) => `${d.label}\n  ${d.note}`).join("\n\n");

  return {
    verdict: ok(
      `${parsed.fields.size} fields across ${parsed.sections.size} sections`,
      `${findings.length - 1} thing${findings.length - 1 === 1 ? "" : "s"} worth looking at.`,
    ),
    findings,
    formatted: `metric                             value              concern\n${table}\n\n--- what each one means ---\n\n${notes}`,
    formattedLabel: "Derived metrics",
    formattedApply: false,
  };
}

// --- 7. SLOWLOG -------------------------------------------------------------

export function analyzeSlowlog(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of SLOWLOG GET.");
  const { entries, unparsed } = parseSlowlog(input);
  if (entries.length === 0) {
    return {
      verdict: bad(
        "No slow log entries found",
        "Expected redis-cli SLOWLOG GET output: a numbered list where each entry has an id, a timestamp and a duration in microseconds.",
      ),
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const byCommand = new Map<string, { count: number; total: number; worst: number }>();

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
    const worstMs = agg.worst / 1000;
    findings.push({
      id: `SLOWLOG-${name}`,
      severity: worstMs > 100 ? "high" : worstMs > 10 ? "medium" : "low",
      lens: "reliability",
      title: `${name}: ${agg.count} entr${agg.count === 1 ? "y" : "ies"}, worst ${worstMs.toFixed(1)} ms`,
      resource: name,
      detail:
        (cause ?? "No specific known cause for this command; the cost is most likely the size of the value or the result set.") +
        " Redis is single threaded, so this is time during which every other client waited.",
      fix: cause !== undefined ? "See above." : "Check the size of the key involved with MEMORY USAGE or the type-specific length command.",
      evidence: entries
        .filter((e) => (e.command[0] ?? "").toUpperCase() === name)
        .slice(0, 3)
        .map((e) => `${(e.microseconds / 1000).toFixed(1)} ms  ${e.command.join(" ").slice(0, 90)}`)
        .join("\n"),
    });
  }

  const total = entries.reduce((n, e) => n + e.microseconds, 0);
  const worst = entries.reduce((m, e) => (e.microseconds > m.microseconds ? e : m), entries[0]);

  if (unparsed > 0) {
    findings.push({
      id: "SLOWLOG-UNPARSED",
      severity: "info",
      lens: "validity",
      title: `${unparsed} block${unparsed === 1 ? "" : "s"} could not be read`,
      resource: "input",
      detail: "SLOWLOG GET has no stable machine format, so an unusual client or a truncated paste can produce blocks this cannot interpret.",
      fix: "Paste the raw redis-cli output without reformatting it.",
    });
  }

  findings.push({
    id: "SLOWLOG-WINDOW",
    severity: "info",
    lens: "reliability",
    title: "The slow log is a small ring buffer",
    resource: "slowlog-max-len",
    detail:
      "It keeps slowlog-max-len entries, 128 by default, and older ones are discarded. On a busy instance that can be seconds of history, so an empty slow log is not evidence that nothing is slow.",
    fix: "Raise slowlog-max-len, and lower slowlog-log-slower-than from its 10000 microsecond default if you are hunting something smaller.",
  });

  const rows = entries
    .sort((a, b) => b.microseconds - a.microseconds)
    .slice(0, 25)
    .map(
      (e) =>
        `${(e.microseconds / 1000).toFixed(2).padStart(10)} ms  ${new Date(e.timestamp * 1000).toISOString()}  ${e.command.join(" ").slice(0, 70)}`,
    )
    .join("\n");

  return {
    verdict: ok(
      `${entries.length} entries, worst ${(worst.microseconds / 1000).toFixed(1)} ms`,
      `${(total / 1000).toFixed(1)} ms of blocking in total across the captured window.`,
    ),
    findings,
    formatted: `  duration  when                      command\n${rows}`,
    formattedLabel: "Slowest first",
    formattedApply: false,
  };
}

// --- 8, 9. CLUSTER NODES ----------------------------------------------------

function clusterFindings(input: string): { findings: Finding[]; health: ReturnType<typeof assessCluster>; nodes: ReturnType<typeof parseClusterNodes> } {
  const parsed = parseClusterNodes(input);
  const health = assessCluster(parsed.nodes);
  const findings: Finding[] = [];

  for (const e of parsed.errors) {
    findings.push({
      id: "CLUSTER-PARSE",
      severity: "high",
      lens: "validity",
      title: e.message,
      resource: `line ${e.line}`,
      line: e.line,
      detail: "A CLUSTER NODES line has at least eight space-separated fields before the slot list.",
      fix: "Paste the raw output of CLUSTER NODES without reformatting.",
    });
  }

  const covered = health.totalCovered;
  if (parsed.nodes.length > 0 && covered < 16384) {
    findings.push({
      id: "CLUSTER-GAPS",
      severity: "critical",
      lens: "reliability",
      title: `${(16384 - covered).toLocaleString("en-US")} slots are unassigned`,
      resource: "slot coverage",
      detail:
        "A cluster with any unassigned slot refuses to serve requests for it. With cluster-require-full-coverage set to yes, the default, the whole cluster stops serving rather than only the missing range.",
      fix: `Assign the missing slots with CLUSTER ADDSLOTS or redis-cli --cluster fix. Missing: ${formatRanges(health.gaps)}.`,
      evidence: formatRanges(health.gaps, 12),
    });
  }

  for (const overlap of health.overlaps.slice(0, 5)) {
    findings.push({
      id: "CLUSTER-OVERLAP",
      severity: "critical",
      lens: "reliability",
      title: `Slot ${overlap.slot} is claimed by ${overlap.nodes.length} nodes`,
      resource: `slot ${overlap.slot}`,
      detail: "Two primaries believe they own the same slot. The higher config epoch wins eventually, but until the cluster converges, requests route inconsistently.",
      fix: "Let the cluster settle, then verify with redis-cli --cluster check. A split brain that does not resolve needs manual intervention.",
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
      detail: node.isFailed
        ? "A quorum of primaries agreed this node is down. If it held slots and has no replica, those slots are unserved."
        : "One node reported this as unreachable but no quorum has agreed yet. This is often transient; if it persists it becomes fail.",
      fix: "Check the node itself and the cluster bus port, which is the client port plus 10000 and is a separate firewall rule people routinely miss.",
    });
  }

  for (const master of health.mastersWithoutReplica) {
    findings.push({
      id: "CLUSTER-NO-REPLICA",
      severity: "high",
      lens: "reliability",
      title: `${master.host}:${master.port} holds ${master.slotCount.toLocaleString("en-US")} slots with no replica`,
      resource: master.id.slice(0, 12),
      line: master.line,
      detail:
        "If this node fails there is nothing to promote, so its slots become unavailable and, with cluster-require-full-coverage on, take the whole cluster down with them.",
      fix: "Add a replica. A cluster with no replicas has no failover, only detection.",
    });
  }

  for (const orphan of health.orphanReplicas) {
    findings.push({
      id: "CLUSTER-ORPHAN",
      severity: "medium",
      lens: "reliability",
      title: `${orphan.host}:${orphan.port} is a replica of a primary not in this output`,
      resource: orphan.id.slice(0, 12),
      line: orphan.line,
      detail: "Either the primary is missing from the paste, or this replica is following a node the cluster no longer knows.",
      fix: "Confirm the full CLUSTER NODES output was pasted, then check with CLUSTER NODES on the replica itself.",
    });
  }

  if (health.resharding) {
    findings.push({
      id: "CLUSTER-RESHARDING",
      severity: "info",
      lens: "reliability",
      title: "A resharding is in progress",
      resource: "migrating / importing",
      detail:
        "Slots in brackets are migrating or importing and are NOT counted as owned. During a migration, a key already moved answers with ASK rather than MOVED, and a client must send ASKING and retry once WITHOUT updating its slot map.",
      fix: "Nothing to fix if this is expected. If it has been stuck, redis-cli --cluster fix resolves a half-finished migration.",
    });
  }

  return { findings, health, nodes: parsed };
}

export function analyzeClusterNodes(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of CLUSTER NODES.");
  const { findings, health, nodes } = clusterFindings(input);
  if (nodes.nodes.length === 0) {
    return { verdict: bad("No nodes found", "Expected CLUSTER NODES output."), findings };
  }

  const rows = nodes.nodes
    .map(
      (n) =>
        `${n.id.slice(0, 8)}  ${`${n.host}:${n.port}`.padEnd(24)} ${(n.isMaster ? "primary" : "replica").padEnd(8)} ${n.linkState.padEnd(10)} ${String(n.slotCount).padStart(6)}  ${formatRanges(n.slots, 3)}${n.isMyself ? "  (myself)" : ""}`,
    )
    .join("\n");

  return {
    verdict:
      health.totalCovered === 16384
        ? ok(
            `${health.masters.length} primaries, ${health.replicas.length} replicas, all 16,384 slots covered`,
            "Coverage is complete, which is the precondition for the cluster serving at all.",
          )
        : bad(
            `${(16384 - health.totalCovered).toLocaleString("en-US")} slots unassigned`,
            "The cluster will refuse requests for the missing slots.",
          ),
    findings,
    formatted: `id        endpoint                 role     link       slots  ranges\n${rows}`,
    formattedLabel: "Nodes",
    formattedApply: false,
  };
}

export function analyzeClusterSlots(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste the output of CLUSTER NODES.");
  const { findings, health, nodes } = clusterFindings(input);
  if (nodes.nodes.length === 0) {
    return { verdict: bad("No nodes found", "Expected CLUSTER NODES output."), findings };
  }

  const masters = health.masters.filter((m) => m.slotCount > 0);
  const ideal = masters.length === 0 ? 0 : 16384 / masters.length;

  const rows = masters
    .map((m) => {
      const pct = (m.slotCount / 16384) * 100;
      const skew = ideal === 0 ? 0 : ((m.slotCount - ideal) / ideal) * 100;
      const bar = "#".repeat(Math.max(0, Math.round(pct / 2)));
      return `${`${m.host}:${m.port}`.padEnd(24)} ${String(m.slotCount).padStart(6)}  ${pct.toFixed(1).padStart(5)}%  ${skew >= 0 ? "+" : ""}${skew.toFixed(0)}%  ${bar}`;
    })
    .join("\n");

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
      detail:
        "Slots are not keys. An even slot split does not mean an even key split or an even load split, and an uneven slot split makes that worse. A hash tag concentrating many keys on one tag lands them all in one slot, which no rebalancing can spread.",
      fix: "redis-cli --cluster rebalance evens the slot counts. It does not help if the imbalance is really key distribution within slots.",
    });
  }

  return {
    verdict:
      health.totalCovered === 16384
        ? ok(
            `${masters.length} primaries sharing 16,384 slots`,
            `Ideal share is ${Math.round(ideal).toLocaleString("en-US")} slots each; the widest deviation is ${worstSkew.toFixed(0)}%.`,
          )
        : bad(
            `Only ${health.totalCovered.toLocaleString("en-US")} of 16,384 slots are assigned`,
            `Unassigned: ${formatRanges(health.gaps, 8)}.`,
          ),
    findings,
    formatted: `endpoint                  slots   share   skew  distribution\n${rows}${health.gaps.length > 0 ? `\n\nunassigned: ${formatRanges(health.gaps, 20)}` : ""}`,
    formattedLabel: "Slot distribution",
    formattedApply: false,
  };
}

// --- 10. keyspace notification flags ----------------------------------------

export function analyzeKeyspaceFlags(input: string): AnalysisResult {
  const text = input.trim().replace(/^notify-keyspace-events\s+/i, "").replace(/^["']|["']$/g, "");
  if (text === "") {
    return empty('Enter a flag string such as KEA, or Ex, or paste the whole notify-keyspace-events line.');
  }

  const parsed = parseKeyspaceFlags(text);
  const findings: Finding[] = [];

  for (const u of parsed.unknown) {
    findings.push({
      id: "NOTIFY-UNKNOWN",
      severity: "high",
      lens: "validity",
      title: `"${u}" is not a keyspace notification flag`,
      resource: u,
      detail: `Redis rejects the whole value if any character is not a flag. Valid flags are ${KEYSPACE_FLAGS.map((f) => f.flag).join(" ")}.`,
      fix: "Remove the character. Case matters: K and k are not the same, and only the uppercase forms listed are valid.",
    });
  }

  if (!parsed.hasChannel && parsed.flags.length > 0) {
    findings.push({
      id: "NOTIFY-NO-CHANNEL",
      severity: "critical",
      lens: "validity",
      title: "No K or E, so nothing is published at all",
      resource: text,
      detail:
        "K and E select which channel family events go to. Without at least one of them, every event class you selected is computed and published nowhere. This is the single most common mistake with this setting, and it produces total silence rather than an error.",
      fix: "Add K for __keyspace@<db>__ channels, E for __keyevent@<db>__ channels, or both.",
    });
  }

  if (parsed.flags.includes("A")) {
    findings.push({
      id: "NOTIFY-A-INCOMPLETE",
      severity: "medium",
      lens: "validity",
      title: "A is not everything: it excludes n and m",
      resource: "A",
      detail:
        "A expands to g$lshzxetd. It deliberately leaves out n (new key) and m (key miss) because both are very high volume. Anyone who set A expecting key-miss events is receiving none.",
      fix: "Add m or n explicitly if you need them, and be aware of the volume before you do.",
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
      fix: "Confirm a subscriber exists and can keep up. An unread pub/sub message is discarded, but producing it still costs.",
    });
  }

  if (parsed.flags.includes("x")) {
    findings.push({
      id: "NOTIFY-EXPIRED-LATE",
      severity: "info",
      lens: "reliability",
      title: "Expired events are not fired when the TTL passes",
      resource: "x",
      detail:
        "Redis fires the expired event when the key is actually deleted, which happens either lazily on the next access or via a sampling cycle that runs ten times a second over a subset of keys. A key with a long-passed TTL that nobody touches can wait a noticeable time for its event.",
      fix: "Do not use expired events as a timer. If exact timing matters, a sorted set keyed by expiry that you poll gives you control over the precision.",
    });
  }

  findings.push({
    id: "NOTIFY-NOT-RELIABLE",
    severity: "info",
    lens: "reliability",
    title: "Keyspace notifications are fire and forget",
    resource: "delivery",
    detail:
      "They are ordinary pub/sub, so a message published while no subscriber is connected is gone. There is no buffer, no replay and no acknowledgement. A disconnect of any length is silent data loss for the consumer.",
    fix: "For anything that must not be missed, use a stream and a consumer group, which does have acknowledgement and replay.",
  });

  const table = KEYSPACE_FLAGS.filter((f) => f.flag !== "A")
    .map((f) => {
      const on = parsed.expanded.includes(f.flag);
      return `  ${on ? "ON " : "   "} ${f.flag}  ${f.label.padEnd(24)} ${f.detail}`;
    })
    .join("\n");

  const channels: string[] = [];
  if (parsed.flags.includes("K")) channels.push("__keyspace@0__:<key>  ->  message is the event name");
  if (parsed.flags.includes("E")) channels.push("__keyevent@0__:<event>  ->  message is the key name");

  return {
    verdict: parsed.hasChannel
      ? ok(
          `${parsed.expanded.filter((f) => f !== "K" && f !== "E").length} event classes on ${parsed.flags.includes("K") && parsed.flags.includes("E") ? "both channel families" : "one channel family"}`,
          `Effective flags: ${parsed.expanded.join("")}`,
        )
      : bad("Nothing will be published", "No K or E flag, so there is no channel to publish to."),
    findings,
    formatted:
      (channels.length > 0 ? `channels\n${channels.map((c) => `  ${c}`).join("\n")}\n\n` : "") +
      `event classes\n${table}`,
    formattedLabel: "What this flag string selects",
    formattedApply: false,
  };
}
