// Kafka consumer configuration linting.
//
// A consumer config is twenty lines of `key=value` and every one of its
// interesting failures is invisible in the file. Nothing here is a syntax
// error: the file loads, the consumer starts, and then the group rebalances
// forever or quietly skips a thousand records. The rules below are chosen on
// one criterion, the same one `dockerfile.ts` uses: does getting this wrong
// cost somebody a day, or cost them data.
//
// The three that cost the most, and none of them look like a mistake:
//
//  - `max.poll.interval.ms` is a deadline on *your* code, not on the network.
//    It defaults to 300000 and `max.poll.records` defaults to 500, so a batch
//    has 300000 / 500 = 600 ms per record before the coordinator decides this
//    member is gone. Nobody connects the two numbers, because one of them is
//    about the broker and the other is about a for-loop. The visible symptom
//    is a group that rebalances continuously and appears to process nothing,
//    and the fix is almost always to lower `max.poll.records`.
//  - `enable.auto.commit` defaults to true, and auto-commit happens inside
//    `poll()` for records that earlier polls returned. Process after polling
//    and a crash mid-batch skips records whose offsets were already committed.
//    That is at-most-once delivery, arrived at by accident, by people who
//    believe they have at-least-once.
//  - `auto.offset.reset` defaults to `latest`, so a brand-new group attaches to
//    the end of the log and silently skips every message already there. It
//    reads as "my consumer receives nothing" and it is not a bug.
//
// Every rule reads the *effective* config, which is what `Properties.load`
// would hand the client: last duplicate wins. Duplicates are still reported,
// because two `session.timeout.ms` lines in one file is a fact worth knowing.
//
// Parsing is `kafka-properties.ts` and deliberately not a `split("=")` here.
// A `sasl.jaas.config` spans lines, its value contains `=` twice, and getting
// that wrong drops exactly the half of the file that holds the credential.
//
// There is no `formatted` panel on this tool, unlike the YAML and HCL ones.
// The obvious candidate is the canonicalised effective config, and it would
// reprint every value including the inline JAAS password into a second panel
// on the page. A tool that reports a credential should not then render it
// again for convenience.

import {
  buildExcerpt,
  type AnalysisResult,
  type Finding,
  type Severity,
} from "./findings";
import {
  parseProperties,
  type PropertiesParseResult,
  type PropertyEntry,
} from "./kafka-properties";

/** Optional inputs the visitor can supply alongside the file. */
export interface ConsumerLintOptions {
  /**
   * Estimated milliseconds to process one record, end to end, including the
   * database write and the downstream call. Turns the rebalance budget from an
   * explanation into an arithmetic verdict.
   *
   * There is no second input box on the workbench surface, so this is also
   * readable from a comment line in the pasted file (`# ms-per-record=25`).
   * That keeps the estimate with the config it belongs to, and a `#` line is
   * a comment to Java as well, so a file carrying one still loads.
   */
  msPerRecord?: number;
}

// --- the numbers the rules compare against ---------------------------------
//
// Client defaults are from ConsumerConfig. `session.timeout.ms` is 45000 and
// not 10000: it changed in Kafka 3.0 (KIP-735) and half the advice online still
// quotes the old value, which is why the pair rule below works off the ratio
// rather than off a remembered number.

const DEFAULT_MAX_POLL_INTERVAL_MS = 300000;
const DEFAULT_MAX_POLL_RECORDS = 500;
const DEFAULT_SESSION_TIMEOUT_MS = 45000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 3000;
const DEFAULT_AUTO_COMMIT_INTERVAL_MS = 5000;
const DEFAULT_FETCH_MAX_BYTES = 52428800;
const DEFAULT_MAX_PARTITION_FETCH_BYTES = 1048576;

/**
 * Broker-side bounds on what a member may ask for. A `session.timeout.ms`
 * outside this range is not rejected by the client at all: the JoinGroup
 * request fails with InvalidSessionTimeoutException, which names neither the
 * value you sent nor the limit it broke.
 */
const BROKER_MIN_SESSION_TIMEOUT_MS = 6000;
const BROKER_MAX_SESSION_TIMEOUT_MS = 1800000;

/**
 * Broker `message.max.bytes` default. Note it is 1048588 and the consumer's
 * `max.partition.fetch.bytes` default is 1048576, so out of the box a
 * maximum-size record is 12 bytes larger than the consumer asks for. That gap
 * used to wedge the consumer permanently; since KIP-74 the broker returns the
 * oversized record anyway.
 */
const BROKER_MESSAGE_MAX_BYTES = 1048588;

const INT_MAX = 2147483647;
const LONG_MAX_DIGITS = "9223372036854775807";

// --- the config tables -----------------------------------------------------
//
// Table-driven so the validity pass is one loop and adding a setting is one
// row. `type` is the ConfigDef type, because that is what decides whether a
// value is rejected at construction: INT parses with Integer.parseInt, so
// `max.poll.records=3000000000` fails even though it is a perfectly good
// number, and `session.timeout.ms=45.0` fails even though it is 45.

interface NumericSpec {
  type: "int" | "long";
  /** ConfigDef's own lower bound, where it has one. */
  min?: number;
}

const NUMERIC: Record<string, NumericSpec> = {
  "max.poll.records": { type: "int", min: 1 },
  "max.poll.interval.ms": { type: "int", min: 1 },
  "session.timeout.ms": { type: "int" },
  "heartbeat.interval.ms": { type: "int" },
  "auto.commit.interval.ms": { type: "int", min: 0 },
  "fetch.min.bytes": { type: "int" },
  "fetch.max.bytes": { type: "int", min: 0 },
  "fetch.max.wait.ms": { type: "int", min: 0 },
  "max.partition.fetch.bytes": { type: "int", min: 0 },
  "request.timeout.ms": { type: "int", min: 0 },
  "default.api.timeout.ms": { type: "int", min: 0 },
  "send.buffer.bytes": { type: "int", min: -1 },
  "receive.buffer.bytes": { type: "int", min: -1 },
  "metrics.num.samples": { type: "int", min: 1 },
  "metadata.max.age.ms": { type: "long", min: 0 },
  "connections.max.idle.ms": { type: "long" },
  "reconnect.backoff.ms": { type: "long", min: 0 },
  "reconnect.backoff.max.ms": { type: "long", min: 0 },
  "retry.backoff.ms": { type: "long", min: 0 },
  "retry.backoff.max.ms": { type: "long", min: 0 },
  "metrics.sample.window.ms": { type: "long", min: 0 },
  "socket.connection.setup.timeout.ms": { type: "long", min: 0 },
  "socket.connection.setup.timeout.max.ms": { type: "long", min: 0 },
};

const BOOLEANS = new Set([
  "enable.auto.commit",
  "check.crcs",
  "exclude.internal.topics",
  "allow.auto.create.topics",
  "auto.include.jmx.reporter",
  "enable.metrics.push",
  "internal.leave.group.on.close",
]);

interface EnumSpec {
  values: string[];
  /**
   * Whether ConfigDef's validator is case sensitive. `auto.offset.reset` and
   * `isolation.level` are checked against a lowercase list exactly, while
   * `security.protocol` and `group.protocol` accept any case. Mixing these up
   * in either direction produces a false finding, so it is a field.
   */
  exactCase: boolean;
}

const ENUMS: Record<string, EnumSpec> = {
  "auto.offset.reset": { values: ["earliest", "latest", "none"], exactCase: true },
  "isolation.level": { values: ["read_committed", "read_uncommitted"], exactCase: true },
  "group.protocol": { values: ["classic", "consumer"], exactCase: false },
  "security.protocol": {
    values: ["PLAINTEXT", "SSL", "SASL_PLAINTEXT", "SASL_SSL"],
    exactCase: false,
  },
  "metrics.recording.level": { values: ["INFO", "DEBUG", "TRACE"], exactCase: true },
};

/**
 * Old high-level consumer values that people still carry across. Kafka does
 * not translate them: the config is rejected outright, which is at least
 * better than the silence most wrong values get.
 */
const LEGACY_OFFSET_RESET: Record<string, string> = {
  smallest: "earliest",
  largest: "latest",
};

/** String-valued consumer and client settings, for the unknown-key pass. */
const STRING_KEYS = [
  "bootstrap.servers",
  "client.dns.lookup",
  "client.id",
  "client.rack",
  "group.id",
  "group.instance.id",
  "group.remote.assignor",
  "key.deserializer",
  "value.deserializer",
  "partition.assignment.strategy",
  "interceptor.classes",
  "metric.reporters",
  "security.providers",
  "metadata.recovery.strategy",
];

/** Every key the Java consumer recognises, for the typo pass. */
const KNOWN_KEYS = new Set<string>([
  ...Object.keys(NUMERIC),
  ...BOOLEANS,
  ...Object.keys(ENUMS),
  ...STRING_KEYS,
]);

/**
 * Namespaces left alone by the unknown-key pass. `sasl.` and `ssl.` are large,
 * version-dependent and full of callback-handler settings; the rest belong to
 * serialisers and frameworks that legitimately share one properties file. A
 * false "unknown config" on `schema.registry.url` would be exactly the kind of
 * noise that stops people trusting the other findings.
 */
const TOLERATED_PREFIXES = [
  "sasl.",
  "ssl.",
  "schema.registry.",
  "specific.avro.",
  "value.subject.",
  "key.subject.",
  "basic.auth.",
  "bearer.auth.",
  "confluent.",
  "spring.",
  "camel.",
  "quarkus.",
  "micronaut.",
  "logging.",
  "management.",
];

/**
 * Producer-only settings. Present in a consumer config they are logged once as
 * unknown and ignored, which is harmless, but a file holding both halves of a
 * read-process-write application is also a strong hint that transactions are
 * in play, and that changes what `isolation.level` should be.
 */
const PRODUCER_ONLY = new Set([
  "acks",
  "linger.ms",
  "batch.size",
  "buffer.memory",
  "compression.type",
  "compression.gzip.level",
  "compression.lz4.level",
  "compression.zstd.level",
  "retries",
  "max.in.flight.requests.per.connection",
  "delivery.timeout.ms",
  "enable.idempotence",
  "transactional.id",
  "transaction.timeout.ms",
  "key.serializer",
  "value.serializer",
  "partitioner.class",
  "partitioner.ignore.keys",
  "partitioner.adaptive.partitioning.enable",
  "max.request.size",
  "max.block.ms",
  "metadata.max.idle.ms",
]);

/** Keys that only make sense for a consumer, used to spot the wrong file. */
const CONSUMER_ONLY = new Set([
  "group.id",
  "group.instance.id",
  "group.protocol",
  "group.remote.assignor",
  "max.poll.records",
  "max.poll.interval.ms",
  "session.timeout.ms",
  "heartbeat.interval.ms",
  "enable.auto.commit",
  "auto.commit.interval.ms",
  "auto.offset.reset",
  "partition.assignment.strategy",
  "isolation.level",
  "fetch.min.bytes",
  "fetch.max.bytes",
  "fetch.max.wait.ms",
  "max.partition.fetch.bytes",
  "key.deserializer",
  "value.deserializer",
  "allow.auto.create.topics",
  "exclude.internal.topics",
  "check.crcs",
  "client.rack",
]);

/**
 * Settings the classic protocol owns client-side and the new consumer group
 * protocol (KIP-848, Kafka 4.0) moves to the broker. Setting them alongside
 * `group.protocol=consumer` is not a small thing: the numbers in the file stop
 * being the numbers in effect, and the broker-side equivalents are named
 * `group.consumer.*` on a machine you may not administer.
 */
const CLASSIC_ONLY_KEYS = [
  "session.timeout.ms",
  "heartbeat.interval.ms",
  "partition.assignment.strategy",
];

const EAGER_ASSIGNORS = ["range", "roundrobin", "sticky"];

// --- helpers ---------------------------------------------------------------

const entryOf = (
  parsed: PropertiesParseResult,
  key: string,
): PropertyEntry | undefined => parsed.effective.get(key);

/** Trimmed effective value, or undefined when the key is absent or blank. */
const rawOf = (parsed: PropertiesParseResult, key: string): string | undefined => {
  const value = entryOf(parsed, key)?.value?.trim();
  return value === undefined || value === "" ? undefined : value;
};

/**
 * The number a rule should reason about: the effective value when it is a
 * usable integer, otherwise the documented default. A rule must never treat an
 * unparseable value as zero, because that turns one validity finding into a
 * cascade of nonsense arithmetic underneath it.
 */
const numberOrDefault = (
  parsed: PropertiesParseResult,
  key: string,
  fallback: number,
): number => {
  const raw = rawOf(parsed, key);
  if (raw === undefined) return fallback;
  if (!/^[+-]?\d+$/.test(raw)) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

/** Values that are a placeholder rather than a credential. */
const PLACEHOLDER =
  /^(|""|''|changeit|changeme|xxx+|\*+|secret|password|your[-_a-z]*|<[^>]*>|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*)$/i;

/**
 * Kafka's own config-provider indirection, `${file:/path:key}` and
 * `${directory:/dir:key}`. This is the fix the credential rule recommends, so a
 * value in this shape is the opposite of a finding.
 */
const CONFIG_PROVIDER_REF = /^\$\{[a-zA-Z][a-zA-Z0-9_]*:[^}]*\}$/;

/**
 * The password inside a JAAS entry, which is a Java login-module string and not
 * a value in its own right. The whole `sasl.jaas.config` value is never a
 * placeholder, so testing it as one would report every JAAS line ever written,
 * including the ones already resolving the password through a config provider.
 */
const JAAS_PASSWORD = /password\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))/i;

/**
 * Levenshtein distance with an early exit, used only to decide whether an
 * unrecognised key is a typo of a real one. Capped because it runs against
 * every known key and the input can be fifty thousand lines.
 */
const distanceWithin = (a: string, b: string, limit: number): number => {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(
        previous[j]! + 1,
        row[j - 1]! + 1,
        previous[j - 1]! + cost,
      );
      row.push(value);
      if (value < best) best = value;
    }
    if (best > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length]!;
};

const nearestKnownKey = (key: string): string | undefined => {
  let best: string | undefined;
  let bestDistance = 3;
  for (const candidate of KNOWN_KEYS) {
    const d = distanceWithin(key, candidate, 2);
    if (d < bestDistance) {
      bestDistance = d;
      best = candidate;
    }
  }
  return best;
};

/**
 * Keys whose value must never appear in an excerpt. Wider than the set that
 * earns a credential finding, on purpose: this one only decides what is printed,
 * and printing a truststore password nobody cares about costs nothing while
 * missing one costs everything.
 */
const REDACT_KEY = /(^|\.)(password|secret|token)$|jaas\.config$|\.key$/i;

/**
 * The source every excerpt is built from: line endings normalised so the line
 * numbers match the parser's, and every credential-bearing value replaced.
 *
 * The second part is not paranoia, it is a bug this harness caught. An excerpt
 * carries two lines of context either side of the line it is about, so a caret
 * pointing at `sasl.username` printed the `sasl.password` line underneath it,
 * and the verdict excerpt put that on the page above every finding. Redacting
 * at the point of *display* rather than at the point of detection is what makes
 * that class of leak impossible rather than merely handled.
 */
const buildExcerptSource = (text: string, entries: PropertyEntry[]): string => {
  // buildExcerpt splits on "\n" and the parser splits on \r\n, \n or \r, so a
  // file using lone carriage returns would otherwise number its lines
  // differently in the two halves.
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  for (const entry of entries) {
    if (!REDACT_KEY.test(entry.key)) continue;

    let i = entry.line - 1;
    const first = lines[i] ?? "";
    lines[i] = `${first.slice(0, entry.valueColumn - 1)}<redacted>`;

    // A value can span physical lines, and an odd number of trailing
    // backslashes is what makes the next line part of this one.
    let physical = first;
    while (/(^|[^\\])(\\\\)*\\$/.test(physical) && i + 1 < lines.length) {
      i += 1;
      physical = lines[i] ?? "";
      lines[i] = "<redacted>";
    }
  }

  return lines.join("\n");
};

/** Is this decimal string larger than Java's Long.MAX_VALUE? */
const exceedsLong = (digits: string): boolean =>
  digits.length > LONG_MAX_DIGITS.length ||
  (digits.length === LONG_MAX_DIGITS.length && digits > LONG_MAX_DIGITS);

const plural = (n: number, word: string): string =>
  `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Read `# ms-per-record=25` out of the file. Accepts `#` or `!` since Java
 * treats both as comments, and an optional prefix for anyone who wants it
 * obvious that the line is for this page.
 *
 * The prefix is deliberately NOT the brand name. A brand-named directive goes
 * stale the moment the site is renamed, which has already happened once here.
 * `lint:` cannot.
 */
const readMsPerRecordDirective = (src: string): number | undefined => {
  const match = /^[ \t]*[#!][ \t]*(?:lint:[ \t]*)?ms[-.]per[-.]record[ \t]*[=:][ \t]*([0-9]+(?:\.[0-9]+)?)/im.exec(
    src,
  );
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
};

// --- the analyzer ----------------------------------------------------------

export const analyzeKafkaConsumerConfig = (
  src: string,
  options: ConsumerLintOptions = {},
): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste a consumer .properties file. Every rule runs in this tab and nothing is uploaded, which matters here because these files usually carry a SASL credential.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  // --- byte order mark -----------------------------------------------------
  //
  // A BOM makes the first key `﻿bootstrap.servers`, which is not
  // `bootstrap.servers`. Kafka logs "was supplied but isn't a known config",
  // uses the default, and the file looks correct in every editor. Stripped
  // before parsing so the rest of the analysis sees the file the author meant.

  let text = src;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
    add({
      id: "KAFKA_CONSUMER_BOM",
      severity: "high",
      lens: "validity",
      title: "The file starts with a UTF-8 byte order mark",
      resource: "line 1",
      line: 1,
      detail:
        "Those three bytes become part of the first key, so it is no longer the setting you wrote. Kafka logs that the config was supplied but is not known, then uses the default. Nothing in an editor shows it, and Properties.load reads the file as ISO-8859-1 so it does not strip it either.",
      fix: "Save the file as UTF-8 without a BOM, or move the affected setting so a comment line is first. Everything below was checked with the mark removed.",
    });
  }

  const parsed = parseProperties(text);

  if (parsed.entries.length === 0) {
    const looksStructured = /^\s*[[{]/.test(text) || /^\s*\w[\w.-]*:\s*$/m.test(text);
    return {
      verdict: {
        ok: false,
        title: "No properties found",
        detail: looksStructured
          ? "Every line is blank or a comment, and the shape of this input looks like JSON or YAML. A Kafka client config is a Java .properties file: one key=value per line."
          : "Every line is blank or a comment. A Kafka client config is a Java .properties file: one key=value per line.",
      },
      findings,
    };
  }

  const excerptSource = buildExcerptSource(text, parsed.entries);

  const has = (key: string): boolean => parsed.effective.has(key);
  const value = (key: string): string | undefined => rawOf(parsed, key);
  const lineOf = (key: string): number | undefined => entryOf(parsed, key)?.line;
  const excerptFor = (key: string): string | undefined => {
    const entry = entryOf(parsed, key);
    return entry ? buildExcerpt(excerptSource, entry.line, entry.valueColumn) : undefined;
  };

  // =========================================================================
  // 1. Validity. Does this file load at all.
  // =========================================================================

  const blankValueKeys: string[] = [];

  for (const [key, entry] of parsed.effective) {
    if (entry.value.trim() !== "") continue;
    // Absent and present-but-empty are different states and Kafka treats them
    // differently: a blank INT is a ConfigException, a blank string is an
    // empty string rather than the default.
    blankValueKeys.push(key);
  }

  for (const key of blankValueKeys) {
    const typed = NUMERIC[key] !== undefined || BOOLEANS.has(key) || ENUMS[key] !== undefined;
    add({
      id: "KAFKA_CONSUMER_EMPTY_VALUE",
      severity: typed ? "critical" : "medium",
      lens: "validity",
      title: `${key} is set to an empty value`,
      resource: key,
      line: lineOf(key),
      detail: typed
        ? "An empty string is not the default. ConfigDef parses the value it was given, so this fails at construction with an Invalid value message rather than falling back to the documented default."
        : "An empty string is not the same as leaving the key out. The client uses the empty value, so a blank bootstrap.servers or group.id is an empty list or an empty group name rather than a default.",
      fix: `Delete the line to get the default, or give ${key} a value.`,
      evidence: excerptFor(key),
    });
  }

  for (const [key, spec] of Object.entries(NUMERIC)) {
    const raw = value(key);
    if (raw === undefined) continue;

    const digits = /^[+-]?(\d+)$/.exec(raw)?.[1];

    if (digits === undefined) {
      // The single most common wrong value in a Kafka config, and the reason
      // this rule leads: ConfigDef has no unit parsing at all. Every duration
      // is milliseconds and every size is bytes, spelled out in the key name.
      add({
        id: "KAFKA_CONSUMER_NOT_A_NUMBER",
        severity: "critical",
        lens: "validity",
        title: `${key}=${raw} is not a number, so the client will not start`,
        resource: key,
        line: lineOf(key),
        detail:
          "Kafka has no unit suffixes and no duration parsing. The unit is in the key name: anything ending .ms is milliseconds and anything ending .bytes is bytes, as a plain integer. A value like 45s or 5m or 10MB is rejected by ConfigDef, and the consumer throws ConfigException before it connects to anything.",
        fix: `Write the number on its own: ${key}=${
          /\.ms$/.test(key) ? "45000" : "1048576"
        }. Non-integer values are rejected as well, so 45.0 fails the same way.`,
        evidence: excerptFor(key),
      });
      continue;
    }

    const negative = raw.startsWith("-");
    if (!negative && spec.type === "int" && Number(digits) > INT_MAX) {
      add({
        id: "KAFKA_CONSUMER_NUMBER_OUT_OF_RANGE",
        severity: "critical",
        lens: "validity",
        title: `${key}=${raw} is larger than a Java int`,
        resource: key,
        line: lineOf(key),
        detail: `This setting is an INT, so the ceiling is ${INT_MAX} and the value is parsed with Integer.parseInt. Anything above it is a ConfigException at construction, not a clamp to the maximum.`,
        fix: `Choose a value at or below ${INT_MAX}. If you wanted "effectively never", the largest int is around 24 days in milliseconds and is the usual way to say it.`,
        evidence: excerptFor(key),
      });
      continue;
    }

    if (!negative && spec.type === "long" && exceedsLong(digits)) {
      add({
        id: "KAFKA_CONSUMER_NUMBER_OUT_OF_RANGE",
        severity: "critical",
        lens: "validity",
        title: `${key}=${raw} is larger than a Java long`,
        resource: key,
        line: lineOf(key),
        detail: `This setting is a LONG, so the ceiling is ${LONG_MAX_DIGITS}. Above it the value is a ConfigException at construction.`,
        fix: `Choose a value at or below ${LONG_MAX_DIGITS}.`,
        evidence: excerptFor(key),
      });
      continue;
    }

    const parsedNumber = Number(raw);
    if (spec.min !== undefined && parsedNumber < spec.min) {
      add({
        id: "KAFKA_CONSUMER_NUMBER_BELOW_MINIMUM",
        severity: "critical",
        lens: "validity",
        title: `${key}=${raw} is below the minimum of ${spec.min}`,
        resource: key,
        line: lineOf(key),
        detail:
          "ConfigDef carries the range, so this is refused at construction with an Invalid value message. It is not treated as unlimited and it is not treated as the default.",
        fix: `Set ${key} to at least ${spec.min}.`,
        evidence: excerptFor(key),
      });
    }
  }

  for (const key of BOOLEANS) {
    const raw = value(key);
    if (raw === undefined) continue;
    if (/^(true|false)$/i.test(raw)) continue;
    add({
      id: "KAFKA_CONSUMER_NOT_A_BOOLEAN",
      severity: "critical",
      lens: "validity",
      title: `${key}=${raw} is not a boolean`,
      resource: key,
      line: lineOf(key),
      detail:
        "ConfigDef accepts true or false in any case and rejects everything else, so yes, 1, on and enabled all throw ConfigException. This is one of the few places Kafka fails loudly rather than defaulting, which is worth knowing because Java's own Boolean.parseBoolean would have read them all as false.",
      fix: `Write ${key}=true or ${key}=false.`,
      evidence: excerptFor(key),
    });
  }

  for (const [key, spec] of Object.entries(ENUMS)) {
    const raw = value(key);
    if (raw === undefined) continue;

    const accepted = spec.exactCase
      ? spec.values.includes(raw)
      : spec.values.some((v) => v.toLowerCase() === raw.toLowerCase());
    if (accepted) continue;

    const caseOnly =
      spec.exactCase && spec.values.some((v) => v.toLowerCase() === raw.toLowerCase());
    const legacy = key === "auto.offset.reset" ? LEGACY_OFFSET_RESET[raw.toLowerCase()] : undefined;

    add({
      id: "KAFKA_CONSUMER_INVALID_ENUM",
      severity: "critical",
      lens: "validity",
      title: legacy
        ? `auto.offset.reset=${raw} is the old consumer's name for ${legacy}`
        : caseOnly
          ? `${key}=${raw} is the right word in the wrong case`
          : `${key}=${raw} is not one of the accepted values`,
      resource: key,
      line: lineOf(key),
      detail: legacy
        ? `smallest and largest belong to the pre-0.9 high-level consumer. The modern client does not translate them: the value is validated against earliest, latest and none, and anything else is a ConfigException at construction.`
        : caseOnly
          ? `The accepted values for ${key} are checked exactly and they are lowercase, so this is rejected at construction rather than normalised.`
          : `Accepted values are ${spec.values.join(", ")}.`,
      fix: legacy
        ? `Use auto.offset.reset=${legacy}.`
        : `Set ${key} to one of: ${spec.values.join(", ")}.`,
      evidence: excerptFor(key),
    });
  }

  for (const key of parsed.duplicates) {
    const lines = parsed.entries.filter((e) => e.key === key).map((e) => e.line);
    const winner = lines[lines.length - 1];
    add({
      id: "KAFKA_CONSUMER_DUPLICATE_KEY",
      severity: "medium",
      lens: "validity",
      title: `${key} is set ${plural(lines.length, "time")}, and line ${winner} is the one that counts`,
      resource: key,
      line: lines[0],
      detail:
        "Properties.load takes the last value silently: no warning, no error, no record that the earlier line existed. This is how a value someone added at the top of the file has no effect and reviewing the diff does not show why.",
      fix: `Keep one ${key} line. Everything above was analysed using the value from line ${winner}.`,
      evidence: `lines ${lines.join(", ")}`,
    });
  }

  if (!has("bootstrap.servers")) {
    add({
      id: "KAFKA_CONSUMER_NO_BOOTSTRAP",
      severity: "critical",
      lens: "validity",
      title: "No bootstrap.servers",
      resource: "consumer config",
      detail:
        "The consumer cannot be constructed without it: there is no default and no discovery. If this file is only a fragment that a framework merges with another one, that is fine, but on its own it does not start a client.",
      fix: "Add bootstrap.servers=host1:9092,host2:9092. Two or three brokers is enough, since the list is only used to find the rest of the cluster.",
    });
  }

  const missingDeserializers = ["key.deserializer", "value.deserializer"].filter(
    (k) => !has(k),
  );
  if (missingDeserializers.length > 0) {
    // Deliberately info. A --consumer.config file for the CLI tools and a
    // Spring or librdkafka config legitimately omit these, and this page cannot
    // see which one it is holding. Guessing high here would put a false
    // validity failure on a very common paste.
    add({
      id: "KAFKA_CONSUMER_NO_DESERIALIZER",
      severity: "info",
      lens: "validity",
      title: `${missingDeserializers.join(" and ")} not set in this file`,
      resource: "consumer config",
      detail:
        "The Java KafkaConsumer has no default for either and throws ConfigException without them. It is normal for them to be missing from a file passed to kafka-console-consumer, or set in code, or supplied by a framework, so this is a note rather than a fault.",
      fix: "If this file is the whole config handed to a KafkaConsumer, add both, for example value.deserializer=org.apache.kafka.common.serialization.StringDeserializer.",
    });
  }

  // Unknown keys. Kafka's response to one is a single WARN at startup and then
  // silence, so `max.poll.record=100` is indistinguishable from having typed
  // nothing at all. Capped so a fifty thousand line paste stays fast.
  const unnamedUnknown: string[] = [];
  const producerKeys: string[] = [];
  // The near-miss search is a Levenshtein pass over every known key, so it is
  // capped rather than run for all fifty thousand lines of a hostile paste.
  // Past the cap a key is still listed, just not diagnosed as a typo.
  const TYPO_SEARCH_LIMIT = 200;
  let unknownExamined = 0;

  for (const key of parsed.effective.keys()) {
    if (KNOWN_KEYS.has(key)) continue;
    if (PRODUCER_ONLY.has(key)) {
      producerKeys.push(key);
      continue;
    }
    if (TOLERATED_PREFIXES.some((p) => key.startsWith(p))) continue;

    const near = unknownExamined < TYPO_SEARCH_LIMIT ? nearestKnownKey(key) : undefined;
    unknownExamined += 1;

    if (near === undefined) {
      unnamedUnknown.push(key);
      continue;
    }

    add({
      id: "KAFKA_CONSUMER_TYPO_KEY",
      severity: "high",
      lens: "validity",
      title: `${key} is not a Kafka config, and ${near} is one character or two away`,
      resource: key,
      line: lineOf(key),
      detail:
        "An unrecognised key is not an error. Kafka logs one line saying the config was supplied but is not known, then carries on with the default for the setting you meant. Everything looks configured and nothing is.",
      fix: `Rename it to ${near}, then check the startup log for "was supplied but isn't a known config" to catch the rest.`,
      evidence: excerptFor(key),
    });
  }

  if (unnamedUnknown.length > 0) {
    add({
      id: "KAFKA_CONSUMER_UNKNOWN_KEYS",
      severity: "info",
      lens: "validity",
      title: `${plural(unnamedUnknown.length, "key")} the Java consumer does not recognise`,
      resource: "consumer config",
      line: lineOf(unnamedUnknown[0]!),
      detail:
        "These may belong to a serialiser, a framework or another client library, which is normal in a shared properties file. If any of them was meant for the consumer itself, it is being ignored with one WARN line at startup.",
      fix: "Check the names against the consumer configuration reference. Values are not shown here.",
      evidence: unnamedUnknown.slice(0, 12).join("\n"),
    });
  }

  const hasConsumerSignal = [...parsed.effective.keys()].some((k) => CONSUMER_ONLY.has(k));

  if (producerKeys.length > 0) {
    add({
      id: "KAFKA_CONSUMER_PRODUCER_KEYS",
      severity: hasConsumerSignal ? "info" : "high",
      lens: "validity",
      title: hasConsumerSignal
        ? `${plural(producerKeys.length, "producer setting")} in this file, ignored by the consumer`
        : `This file is producer settings, and the consumer rules do not apply to it`,
      resource: "consumer config",
      line: lineOf(producerKeys[0]!),
      detail: hasConsumerSignal
        ? "One properties file shared by both halves of a read-process-write application is a normal pattern, and the consumer ignores the producer keys with a WARN each. Worth knowing that acks, retries and enable.idempotence have no consumer equivalent: what decides whether a consumer loses a record is enable.auto.commit and where you commit."
        : "Nothing here is a consumer setting, so this is almost certainly a producer config. The findings above are still real, but none of the rebalance, offset or delivery analysis on this page applies to it.",
      fix: hasConsumerSignal
        ? "Nothing to change if the split is intentional. If the producer half is dead configuration, delete it so the file stops describing something that is not happening."
        : "Paste the consumer half of the config instead.",
      evidence: producerKeys.slice(0, 12).join("\n"),
    });
  }

  // =========================================================================
  // 2. Credentials in the file. About the file, not about Kafka.
  // =========================================================================

  const credentialFindings: Array<{ key: string; why: string; severity: Severity }> = [];

  for (const [key, entry] of parsed.effective) {
    const raw = entry.value.trim();

    if (key === "sasl.jaas.config") {
      const inline = JAAS_PASSWORD.exec(raw);
      const password = inline?.[1] ?? inline?.[2] ?? inline?.[3];
      if (
        password !== undefined &&
        !PLACEHOLDER.test(password) &&
        !CONFIG_PROVIDER_REF.test(password)
      ) {
        credentialFindings.push({
          key,
          why: "the JAAS entry carries an inline password",
          severity: "high",
        });
      }
      continue;
    }

    if (raw === "" || PLACEHOLDER.test(raw) || CONFIG_PROVIDER_REF.test(raw)) continue;
    if (/(^|\.)password$/.test(key)) {
      credentialFindings.push({
        key,
        why: "the key names a password",
        // A truststore holds public certificates, so its password protects
        // nothing anyone cares about. Reporting it at the same severity as a
        // keystore password is how a real finding gets filtered away with it.
        severity: key === "ssl.truststore.password" ? "low" : "high",
      });
      continue;
    }
    if (key === "ssl.keystore.key" || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) {
      credentialFindings.push({
        key,
        why: "the value is a PEM private key",
        severity: "critical",
      });
      continue;
    }
    if (/(^|\.)(secret|token)$/.test(key) || /client\.secret$/.test(key)) {
      credentialFindings.push({
        key,
        why: "the key names a secret or a token",
        severity: "high",
      });
    }
  }

  for (const item of credentialFindings) {
    add({
      id: "KAFKA_CONSUMER_CREDENTIAL_IN_FILE",
      severity: item.severity,
      lens: "security",
      title: `${item.key} holds a credential in this file`,
      resource: item.key,
      line: lineOf(item.key),
      detail: `Reported because ${item.why}. The value was not printed here and nothing you pasted left this tab, which is the point: the file itself is the exposure. A client .properties is routinely committed to a repository, baked into an image, mounted from a ConfigMap and pasted into a support ticket, and every one of those is a copy of the credential.`,
      fix: "Keep the value out of the file: Kafka resolves ${file:/path/to/file:key} and ${directory:/etc/creds:key} through its own config providers, so the properties file can name the secret without containing it. On Kubernetes, mount it from a Secret rather than a ConfigMap and treat anything already committed as leaked, because deleting it from a later commit does not remove it from the history.",
      evidence: `${item.key}=<redacted>`,
    });
  }

  const librdkafkaCredentialKeys = ["sasl.username", "sasl.password"].filter((k) => has(k));
  if (librdkafkaCredentialKeys.length > 0 && !has("sasl.jaas.config")) {
    add({
      id: "KAFKA_CONSUMER_LIBRDKAFKA_SASL_KEYS",
      severity: "high",
      lens: "validity",
      title: `${librdkafkaCredentialKeys.join(" and ")} is a librdkafka name, not a Java one`,
      resource: librdkafkaCredentialKeys[0]!,
      line: lineOf(librdkafkaCredentialKeys[0]!),
      detail:
        "librdkafka clients (confluent-kafka-python, confluent-kafka-go, node-rdkafka) take sasl.username and sasl.password. The Java client takes neither: it reads the credential out of sasl.jaas.config. If this file is going to a Java client the credential is ignored and authentication fails with a message about the login module, which sends people looking at the broker.",
      fix: 'For the Java client use sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="..." password="...";  For a librdkafka client these keys are correct and nothing needs to change.',
    });
  }

  // Everything past here is about runtime behaviour. On a producer config that
  // would be a page of confident findings about a consumer nobody is running.
  if (!hasConsumerSignal && producerKeys.length > 0) {
    return {
      verdict: {
        ok: false,
        title: "This is not a consumer config",
        detail: `It parses as a properties file and holds ${plural(producerKeys.length, "producer setting")}, but nothing a consumer reads. The rebalance, offset and delivery analysis was not run.`,
      },
      findings,
    };
  }

  // =========================================================================
  // 3. Group membership and the protocol in use.
  // =========================================================================

  const groupProtocol = value("group.protocol")?.toLowerCase();
  const newProtocol = groupProtocol === "consumer";

  if (!has("group.id")) {
    add({
      id: "KAFKA_CONSUMER_NO_GROUP_ID",
      severity: "high",
      lens: "reliability",
      title: "No group.id: no committed offsets and no group management",
      resource: "consumer config",
      detail:
        "This is legal and it is occasionally what you want, for a tool that reads a partition and exits. It also means subscribe() throws InvalidGroupIdException, only assign() works, no offset is ever committed and no rebalancing happens, so every restart begins wherever auto.offset.reset says. If a framework supplies the group id elsewhere, ignore this.",
      fix: "Add group.id=my-application if this consumer is meant to share partitions with its own replicas or resume where it left off.",
    });
  }

  if (newProtocol) {
    const ignored = CLASSIC_ONLY_KEYS.filter((k) => has(k));
    if (ignored.length > 0) {
      add({
        id: "KAFKA_CONSUMER_CLASSIC_KEYS_UNDER_NEW_PROTOCOL",
        severity: "medium",
        lens: "validity",
        title: `group.protocol=consumer, so ${ignored.join(", ")} ${ignored.length === 1 ? "is" : "are"} not what is in effect`,
        resource: ignored[0]!,
        line: lineOf(ignored[0]!),
        detail:
          "The new consumer group protocol (KIP-848) moves assignment and liveness to the broker. The session timeout comes from the broker's group.consumer.session.timeout.ms, the heartbeat from group.consumer.heartbeat.interval.ms, and the assignor from group.consumer.assignors with the choice named by group.remote.assignor. Depending on the client version these keys are either ignored with a warning or rejected at construction. max.poll.interval.ms is still yours and still applies.",
        fix: "Remove them from the client config and set the group.consumer.* equivalents on the broker, or per group with kafka-configs.sh, since a value in this file is not the value in force.",
        evidence: excerptFor(ignored[0]!),
      });
    }
  }

  if (has("group.id") && !has("group.instance.id")) {
    add({
      id: "KAFKA_CONSUMER_NO_STATIC_MEMBERSHIP",
      severity: "info",
      lens: "reliability",
      title: "No group.instance.id, so every rolling restart rebalances the whole group",
      resource: "consumer config",
      detail:
        "Without it a member is anonymous: leaving the group drops its assignment and rejoining triggers another rebalance, so a rolling restart of ten pods costs up to twenty rebalances and every member stops consuming during each one. A static member keeps its assignment across a restart as long as it returns inside session.timeout.ms.",
      fix: "Set group.instance.id to something stable per instance, which on Kubernetes means the StatefulSet pod ordinal rather than a random value, and raise session.timeout.ms above your restart time. Two instances sharing one id fence each other with FencedInstanceIdException.",
    });
  }

  if (has("group.instance.id")) {
    const sessionTimeout = numberOrDefault(
      parsed,
      "session.timeout.ms",
      DEFAULT_SESSION_TIMEOUT_MS,
    );
    add({
      id: "KAFKA_CONSUMER_STATIC_MEMBERSHIP",
      severity: "info",
      lens: "reliability",
      title: `Static membership is on, so a restart has ${sessionTimeout} ms to come back`,
      resource: "group.instance.id",
      line: lineOf("group.instance.id"),
      detail:
        "This is the setting that makes a rolling restart free, and it cuts the other way too: a member that dies for real keeps its partitions until session.timeout.ms expires, and nobody processes them in the meantime. The timeout is now the recovery time for a crash as well as the grace period for a restart.",
      fix: `Make session.timeout.ms comfortably longer than a pod restart and shorter than the outage you are willing to accept. The id must be stable and unique per instance: a duplicate is rejected with FencedInstanceIdException, which is deliberate.`,
    });
  }

  // =========================================================================
  // 4. Rebalancing. The headline, because it is where consumers break.
  // =========================================================================

  const maxPollInterval = numberOrDefault(
    parsed,
    "max.poll.interval.ms",
    DEFAULT_MAX_POLL_INTERVAL_MS,
  );
  const maxPollRecords = numberOrDefault(
    parsed,
    "max.poll.records",
    DEFAULT_MAX_POLL_RECORDS,
  );
  const sessionTimeout = numberOrDefault(
    parsed,
    "session.timeout.ms",
    DEFAULT_SESSION_TIMEOUT_MS,
  );
  const heartbeatInterval = numberOrDefault(
    parsed,
    "heartbeat.interval.ms",
    DEFAULT_HEARTBEAT_INTERVAL_MS,
  );

  const msPerRecord = options.msPerRecord ?? readMsPerRecordDirective(text);
  const budgetPerRecord = maxPollRecords > 0 ? maxPollInterval / maxPollRecords : 0;
  const roundedBudget = Math.round(budgetPerRecord * 100) / 100;
  const defaulted = (key: string) => (has(key) ? "" : " (the default)");

  const arithmetic =
    `max.poll.records=${maxPollRecords}${defaulted("max.poll.records")} times ` +
    `the time to process one record must stay under max.poll.interval.ms=${maxPollInterval}` +
    `${defaulted("max.poll.interval.ms")}, which leaves ${roundedBudget} ms per record.`;

  const revokeStory =
    "Go over it and the coordinator decides this member is gone, revokes its partitions and gives them to another member. Your code does not find out until it next tries to commit, which fails with CommitFailedException. The batch is then reprocessed elsewhere, takes just as long, and the group rebalances again: continuous rebalancing, no visible progress, and no error that mentions either setting.";

  if (msPerRecord !== undefined) {
    const total = maxPollRecords * msPerRecord;
    const headroom = maxPollInterval - total;
    const safeRecords = msPerRecord > 0 ? Math.floor(maxPollInterval / msPerRecord) : maxPollRecords;
    const over = total > maxPollInterval;
    const tight = !over && headroom < maxPollInterval * 0.2;

    add({
      id: "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED",
      severity: over ? "critical" : tight ? "high" : "info",
      lens: "reliability",
      title: over
        ? `A full batch needs ${total} ms and max.poll.interval.ms is ${maxPollInterval}, so this group rebalances forever`
        : tight
          ? `A full batch needs ${total} ms of the ${maxPollInterval} ms allowed, leaving ${headroom} ms of headroom`
          : `A full batch needs ${total} ms of the ${maxPollInterval} ms allowed`,
      resource: "max.poll.interval.ms",
      line: lineOf("max.poll.interval.ms") ?? lineOf("max.poll.records"),
      detail: `${maxPollRecords} records at ${msPerRecord} ms each is ${total} ms, against a max.poll.interval.ms of ${maxPollInterval}. ${
        over
          ? revokeStory
          : "That fits, but the estimate is an average: one slow record, one retry, one GC pause or one downstream timeout multiplies across the whole batch, and the deadline applies to the batch."
      }`,
      fix: over
        ? `Lower max.poll.records to ${Math.max(1, safeRecords)} or below, which is the fix people reach last and should reach first: a smaller batch keeps the poll loop responsive. Raising max.poll.interval.ms works too and costs you detection time, because a genuinely stuck consumer then holds its partitions for that long.`
        : `Keep the margin. If processing time is variable, size max.poll.records off the slow case rather than the average: at ${msPerRecord} ms per record the ceiling is ${Math.max(1, safeRecords)} records.`,
      evidence: excerptFor("max.poll.interval.ms") ?? excerptFor("max.poll.records"),
    });
  } else {
    add({
      id: "KAFKA_CONSUMER_POLL_BUDGET",
      // Info, not a warning. This page cannot see how long a record takes, and
      // guessing would be inventing a finding. What it can do is put the
      // arithmetic on screen, because the reason this failure is so common is
      // that nobody does the multiplication.
      severity: budgetPerRecord < 10 ? "high" : "info",
      lens: "reliability",
      title:
        budgetPerRecord < 10
          ? `Each record has ${roundedBudget} ms before the group rebalances`
          : `Rebalance budget: ${roundedBudget} ms per record`,
      resource: "max.poll.interval.ms",
      line: lineOf("max.poll.interval.ms") ?? lineOf("max.poll.records"),
      detail: `${arithmetic} ${
        budgetPerRecord < 10
          ? "That is tight for anything that makes a network call or a database write per record."
          : ""
      }${revokeStory}`,
      fix: `Time your slowest record, multiply, and compare. To have this page do it, add a comment line to the file: # ms-per-record=25. If the batch does not fit, lower max.poll.records rather than raising max.poll.interval.ms: the smaller batch keeps the loop responsive, while a longer interval means a stuck consumer holds its partitions for that long.`,
      evidence: excerptFor("max.poll.interval.ms") ?? excerptFor("max.poll.records"),
    });
  }

  if (has("max.poll.interval.ms") && maxPollInterval > 600000) {
    add({
      id: "KAFKA_CONSUMER_POLL_INTERVAL_VERY_HIGH",
      severity: "medium",
      lens: "reliability",
      title: `max.poll.interval.ms=${maxPollInterval} is how long a stuck consumer keeps its partitions`,
      resource: "max.poll.interval.ms",
      line: lineOf("max.poll.interval.ms"),
      detail:
        "Raising this is the usual response to continuous rebalancing and it treats the symptom. The setting is the only thing that detects a consumer wedged inside your own code: a deadlock, an infinite retry loop, a downstream call with no timeout. Until it fires, those partitions have an owner that is doing nothing, and lag grows with no member marked unhealthy.",
      fix: "Lower max.poll.records so a batch finishes inside the default interval, and move genuinely long work off the poll thread. If the work really is minutes long per batch, keep this value but know that it is now your outage detection time.",
      evidence: excerptFor("max.poll.interval.ms"),
    });
  }

  // The session and heartbeat pair. Skipped under the new protocol, where the
  // broker owns both and a client-side value proves nothing.
  if (!newProtocol) {
    if (heartbeatInterval >= sessionTimeout) {
      add({
        id: "KAFKA_CONSUMER_HEARTBEAT_ABOVE_SESSION",
        severity: "critical",
        lens: "reliability",
        title: `heartbeat.interval.ms=${heartbeatInterval} is not below session.timeout.ms=${sessionTimeout}`,
        resource: "heartbeat.interval.ms",
        line: lineOf("heartbeat.interval.ms") ?? lineOf("session.timeout.ms"),
        detail:
          "The session expires before a second heartbeat is even due, so the member is evicted on schedule regardless of how healthy it is. Kafka documents that heartbeat.interval.ms must be lower than session.timeout.ms, and this configuration cannot satisfy the timeout it is being measured against.",
        fix: `Set heartbeat.interval.ms to about a third of session.timeout.ms, so ${Math.max(1, Math.floor(sessionTimeout / 3))} here. The defaults, 3000 against 45000, are that ratio.`,
        evidence: excerptFor("heartbeat.interval.ms") ?? excerptFor("session.timeout.ms"),
      });
    } else if (heartbeatInterval * 3 > sessionTimeout) {
      add({
        id: "KAFKA_CONSUMER_HEARTBEAT_RATIO",
        severity: "medium",
        lens: "reliability",
        title: `heartbeat.interval.ms=${heartbeatInterval} is more than a third of session.timeout.ms=${sessionTimeout}`,
        resource: "heartbeat.interval.ms",
        line: lineOf("heartbeat.interval.ms") ?? lineOf("session.timeout.ms"),
        detail:
          "The two are a pair. At a third, a member survives two lost heartbeats before the coordinator gives up on it, which is the margin that absorbs a GC pause or a brief network blip. Above a third there is no margin: a single missed heartbeat can expire the session and rebalance the group for no reason.",
        fix: `Set heartbeat.interval.ms to ${Math.max(1, Math.floor(sessionTimeout / 3))} or lower, or raise session.timeout.ms to ${heartbeatInterval * 3} or more. The defaults are 3000 and 45000.`,
        evidence: excerptFor("heartbeat.interval.ms") ?? excerptFor("session.timeout.ms"),
      });
    }

    if (has("session.timeout.ms")) {
      if (
        sessionTimeout < BROKER_MIN_SESSION_TIMEOUT_MS ||
        sessionTimeout > BROKER_MAX_SESSION_TIMEOUT_MS
      ) {
        add({
          id: "KAFKA_CONSUMER_SESSION_TIMEOUT_OUT_OF_BROKER_RANGE",
          severity: "high",
          lens: "reliability",
          title: `session.timeout.ms=${sessionTimeout} is outside the broker's default allowed range`,
          resource: "session.timeout.ms",
          line: lineOf("session.timeout.ms"),
          detail: `The client accepts any value here and the broker does not. It must sit between group.min.session.timeout.ms (default ${BROKER_MIN_SESSION_TIMEOUT_MS}) and group.max.session.timeout.ms (default ${BROKER_MAX_SESSION_TIMEOUT_MS}), and outside that range the JoinGroup request is rejected with InvalidSessionTimeoutException. That error names neither your value nor the limit, so it reads as a broker problem.`,
          fix: `Choose a value inside the range, or check the cluster's actual group.min.session.timeout.ms and group.max.session.timeout.ms, since an operator may have narrowed them further.`,
          evidence: excerptFor("session.timeout.ms"),
        });
      }
    }

    // Naming which timeout does what, once, where somebody reading a finding
    // about one of them will see it. Conflating the two is the most common
    // misreading of this whole area, and it has been true since heartbeats
    // moved to a background thread in 0.10.1.
    if (has("session.timeout.ms") || has("heartbeat.interval.ms") || has("max.poll.interval.ms")) {
      add({
        id: "KAFKA_CONSUMER_TIMEOUT_ROLES",
        severity: "info",
        lens: "reliability",
        title: "session.timeout.ms detects a dead process, max.poll.interval.ms detects a stuck one",
        resource: "consumer config",
        detail: `Heartbeats run on a background thread, so they keep arriving while your code is busy. That splits liveness in two. session.timeout.ms=${sessionTimeout} is how long the coordinator waits for a heartbeat, which stops arriving when the process dies, the container is killed or the network partitions. max.poll.interval.ms=${maxPollInterval} is how long it waits for the application to call poll() again, which is what expires when the process is alive and heartbeating but wedged in your own code. Different failures, different settings, and raising one does nothing for the other.`,
        fix: "Size session.timeout.ms for how fast you want a crashed instance noticed, and size max.poll.interval.ms against max.poll.records times your per-record processing time. Tuning the first to fix a slow-processing rebalance is the classic wrong turn.",
      });
    }

    // --- partition.assignment.strategy -------------------------------------

    const strategyRaw = value("partition.assignment.strategy");
    if (strategyRaw === undefined) {
      add({
        id: "KAFKA_CONSUMER_DEFAULT_ASSIGNOR",
        severity: "info",
        lens: "reliability",
        title: "The default assignor list still resolves to the eager protocol",
        resource: "partition.assignment.strategy",
        detail:
          "Since Kafka 3.0 the default is [RangeAssignor, CooperativeStickyAssignor], and the coordinator picks the most preferred assignor that every member supports. Range is first, so it wins, and the group uses eager rebalancing: on every rebalance every member revokes every partition and stops consuming until the new assignment arrives. The cooperative entry is there so that a future release can drop Range without a coordinated upgrade.",
        fix: "Leaving it alone is fine. To get incremental rebalancing, move to cooperative-sticky in two rolling restarts, never one: see the note this page gives when you set it.",
      });
    } else {
      const strategies = strategyRaw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
      const simple = strategies.map((s) => {
        const tail = s.split(".").pop() ?? s;
        return tail.replace(/Assignor$/i, "").toLowerCase();
      });
      const hasCooperative = simple.some((s) => s.includes("cooperativesticky") || s === "cooperative-sticky");
      const eager = simple.filter(
        (s) => EAGER_ASSIGNORS.includes(s) && s !== "cooperative-sticky",
      );

      if (hasCooperative && eager.length === 0) {
        add({
          id: "KAFKA_CONSUMER_COOPERATIVE_STICKY_ALONE",
          // Medium, not high. This is exactly right for a group that is
          // already upgraded or brand new, and the finding is about how you
          // get here rather than about where you are.
          severity: "medium",
          lens: "reliability",
          title: "cooperative-sticky cannot be adopted in a single rolling restart",
          resource: "partition.assignment.strategy",
          line: lineOf("partition.assignment.strategy"),
          detail:
            "The eager and cooperative protocols are not compatible within one group. If some members offer only cooperative-sticky while others offer only an eager assignor, there is no assignor every member supports and the join fails with InconsistentGroupProtocolException: the group cannot form, which takes the application down rather than degrading it. This is the right end state, and it is only reachable in two phases.",
          fix: "Phase one: deploy partition.assignment.strategy=org.apache.kafka.clients.consumer.CooperativeStickyAssignor,org.apache.kafka.clients.consumer.RangeAssignor and roll every member. The group keeps using Range, because that is the only assignor the not-yet-restarted members support. Phase two: remove RangeAssignor and roll again. If this group is new, or every member already runs this config, there is nothing to do.",
          evidence: excerptFor("partition.assignment.strategy"),
        });
      } else if (hasCooperative && eager.length > 0) {
        add({
          id: "KAFKA_CONSUMER_COOPERATIVE_STICKY_PHASE_ONE",
          severity: "info",
          lens: "reliability",
          title: `Phase one of the cooperative-sticky upgrade: ${eager.join(", ")} is still in the list`,
          resource: "partition.assignment.strategy",
          line: lineOf("partition.assignment.strategy"),
          detail:
            "With both in the list the coordinator picks the assignor every member supports, so while any member still offers only the eager one the whole group stays eager. Nothing is wrong, and nothing has improved yet either: the incremental rebalancing only starts after the second roll.",
          fix: `Once every member is running this config, remove ${eager.join(" and ")} and roll again. Leaving it here forever means paying for a two-phase upgrade and never collecting.`,
          evidence: excerptFor("partition.assignment.strategy"),
        });
      }
    }
  }

  // =========================================================================
  // 5. Delivery semantics. Offsets, commits and what a crash costs.
  // =========================================================================

  const autoCommitRaw = value("enable.auto.commit");
  const autoCommit = autoCommitRaw === undefined ? true : /^true$/i.test(autoCommitRaw);
  const autoCommitInterval = numberOrDefault(
    parsed,
    "auto.commit.interval.ms",
    DEFAULT_AUTO_COMMIT_INTERVAL_MS,
  );

  if (autoCommit) {
    const explicit = autoCommitRaw !== undefined;
    add({
      id: explicit
        ? "KAFKA_CONSUMER_AUTO_COMMIT_ENABLED"
        : "KAFKA_CONSUMER_AUTO_COMMIT_DEFAULT",
      severity: "high",
      lens: "reliability",
      title: explicit
        ? "enable.auto.commit=true gives at-most-once delivery, which is probably not what you think you have"
        : "enable.auto.commit defaults to true, so this consumer can lose records without anyone choosing that",
      resource: "enable.auto.commit",
      line: lineOf("enable.auto.commit"),
      detail: `Auto-commit runs inside poll(): every ${autoCommitInterval} ms, the next poll() commits the offsets of records earlier polls already returned. If your code processes records after polling and the process dies mid-batch, those offsets are already committed and the records are never processed by anybody. That is at-most-once delivery. Almost everyone who leaves this on believes they have at-least-once, and the loss is silent: no error, no lag, no retry, just records that were fetched and dropped.`,
      fix: "Set enable.auto.commit=false and commit after processing, with commitSync() at the end of the batch. That gives at-least-once, so make the processing idempotent, because a crash between processing and committing reprocesses the batch. If you genuinely want at-most-once, leave it on and write down that you chose it.",
      evidence: explicit ? excerptFor("enable.auto.commit") : undefined,
    });
  } else {
    add({
      id: "KAFKA_CONSUMER_MANUAL_COMMIT",
      severity: "info",
      lens: "reliability",
      title: "enable.auto.commit=false, so committing is entirely your code's job",
      resource: "enable.auto.commit",
      line: lineOf("enable.auto.commit"),
      detail:
        "This is the right setting for at-least-once, and it moves the failure into code this page cannot see. The two that bite: commitAsync() alone loses the last commit when the process shuts down, since there is nothing left to retry it, and a consumer that never commits at all silently reprocesses everything from auto.offset.reset on each restart, which looks like a working consumer until the first restart.",
      fix: "commitAsync() in the loop for throughput, then commitSync() in a finally block and in onPartitionsRevoked. Check the committed offsets of a running group with kafka-consumer-groups.sh --describe to confirm they advance.",
    });
  }

  // --- auto.offset.reset ---------------------------------------------------

  const offsetReset = value("auto.offset.reset")?.toLowerCase();
  const resetIsValid =
    offsetReset === undefined || ["earliest", "latest", "none"].includes(offsetReset);

  if (resetIsValid) {
    const effective = offsetReset ?? "latest";
    const explicit = offsetReset !== undefined;
    const whenItApplies =
      "It only applies where there is no committed offset for this group and partition, which is a brand-new group, a new partition, or a group whose committed offset has fallen off the log because retention deleted it. That last case is the one that surprises people: a consumer down over a weekend can come back and hit this path.";

    if (effective === "latest") {
      add({
        id: "KAFKA_CONSUMER_OFFSET_RESET_LATEST",
        severity: "medium",
        lens: "reliability",
        title: explicit
          ? "auto.offset.reset=latest skips everything already in the topic"
          : "auto.offset.reset defaults to latest, so a new group skips everything already in the topic",
        resource: "auto.offset.reset",
        line: lineOf("auto.offset.reset"),
        detail: `A new group attaches to the end of the log and receives only what is produced after it starts. Every message already there is skipped, with no error and no lag: the reported symptom is "my consumer receives nothing", and it is working exactly as configured. ${whenItApplies} On that path, latest silently discards the backlog that accumulated while the consumer was away.`,
        fix: "Choose it deliberately rather than inheriting it. latest is right for a metrics or cache-warming consumer where old data is worthless. earliest is right for anything that must not miss a record. none makes the consumer throw NoOffsetForPartitionException instead of guessing, which is the honest choice when either default would be wrong.",
        evidence: explicit ? excerptFor("auto.offset.reset") : undefined,
      });
    } else if (effective === "earliest") {
      add({
        id: "KAFKA_CONSUMER_OFFSET_RESET_EARLIEST",
        severity: "low",
        lens: "reliability",
        title: "auto.offset.reset=earliest replays the whole retained topic on a new group",
        resource: "auto.offset.reset",
        line: lineOf("auto.offset.reset"),
        detail: `This is the safe direction for not losing records and it has a cost worth planning for: the first start of a new group reads everything still inside the retention window, which arrives as fast as the consumer can fetch it. A typo in group.id therefore reads as a flood rather than as a mistake, because a misspelled group is a new group. ${whenItApplies}`,
        fix: "Fine as a deliberate choice. If a replay would overwhelm what you write to, seed the group's offsets before starting it: kafka-consumer-groups.sh --reset-offsets --to-latest --execute on a group with no live members.",
        evidence: excerptFor("auto.offset.reset"),
      });
    } else {
      add({
        id: "KAFKA_CONSUMER_OFFSET_RESET_NONE",
        severity: "info",
        lens: "reliability",
        title: "auto.offset.reset=none throws instead of guessing",
        resource: "auto.offset.reset",
        line: lineOf("auto.offset.reset"),
        detail: `poll() raises NoOffsetForPartitionException when there is no committed offset, which is the deliberate choice for a consumer where both a skip and a replay would be wrong. ${whenItApplies} It also means the first ever start of the group fails until somebody sets its offsets, and a new partition added to the topic fails the same way.`,
        fix: "Set the group's starting offsets explicitly with kafka-consumer-groups.sh --reset-offsets before the first run, and make sure the exception is handled rather than crash-looping the pod.",
        evidence: excerptFor("auto.offset.reset"),
      });
    }
  }

  // --- isolation.level -----------------------------------------------------

  const isolation = value("isolation.level")?.toLowerCase();
  const transactionalHints = [
    "transactional.id",
    "transaction.timeout.ms",
    "processing.guarantee",
  ].filter((k) => has(k));
  const idempotentProducer = /^true$/i.test(value("enable.idempotence") ?? "");
  const hint = transactionalHints.length > 0 || idempotentProducer;

  if (isolation === undefined || isolation === "read_uncommitted") {
    add({
      id: "KAFKA_CONSUMER_READ_UNCOMMITTED",
      severity: hint ? "high" : "info",
      lens: "reliability",
      title: hint
        ? `isolation.level is read_uncommitted while this file also sets ${transactionalHints[0] ?? "enable.idempotence"}`
        : "isolation.level defaults to read_uncommitted, which returns aborted messages",
      resource: "isolation.level",
      line: lineOf("isolation.level"),
      detail: `read_uncommitted returns every record in the log, including records written by a transaction that was later aborted. A producer using transactions relies on the consumer filtering those out, and the default does not. ${
        hint
          ? "This file carries transactional producer settings, so somebody in this system is writing transactionally and this consumer will read work that was explicitly rolled back."
          : "If nothing writes to these topics transactionally, the setting makes no difference at all."
      } It is also the half of exactly-once that is easiest to miss, because nothing fails: you simply see records that were never meant to be visible.`,
      fix: "Set isolation.level=read_committed on any consumer reading a topic that a transactional producer writes to. Note what changes: the consumer reads only up to the last stable offset, so an open transaction holds it up, and lag no longer means what it did.",
      evidence: isolation === undefined ? undefined : excerptFor("isolation.level"),
    });
  } else if (isolation === "read_committed") {
    add({
      id: "KAFKA_CONSUMER_READ_COMMITTED",
      severity: "info",
      lens: "reliability",
      title: "read_committed reads only up to the last stable offset",
      resource: "isolation.level",
      line: lineOf("isolation.level"),
      detail:
        "The right setting for reading transactional topics, and it changes two things people then debug in the wrong place. The consumer cannot read past the first still-open transaction, so a producer that crashed mid-transaction blocks this partition until transaction.timeout.ms expires and the coordinator aborts it. And reported lag includes records the consumer is not allowed to see yet, so lag greater than zero on an idle topic is normal here.",
      fix: "Nothing to change. If a partition stalls with lag that does not move, look for an open transaction rather than for a slow consumer, and check the producer's transaction.timeout.ms.",
      evidence: excerptFor("isolation.level"),
    });
  }

  // =========================================================================
  // 6. Fetch sizing. Memory, and the record that will not fit.
  // =========================================================================

  const fetchMaxBytes = numberOrDefault(parsed, "fetch.max.bytes", DEFAULT_FETCH_MAX_BYTES);
  const partitionFetchBytes = numberOrDefault(
    parsed,
    "max.partition.fetch.bytes",
    DEFAULT_MAX_PARTITION_FETCH_BYTES,
  );

  if (has("max.partition.fetch.bytes") && partitionFetchBytes > fetchMaxBytes) {
    add({
      id: "KAFKA_CONSUMER_PARTITION_FETCH_ABOVE_TOTAL",
      severity: "medium",
      lens: "validity",
      title: `max.partition.fetch.bytes=${partitionFetchBytes} is above fetch.max.bytes=${fetchMaxBytes}, so it can never be reached`,
      resource: "max.partition.fetch.bytes",
      line: lineOf("max.partition.fetch.bytes"),
      detail:
        "fetch.max.bytes caps a whole fetch response from one broker and max.partition.fetch.bytes caps one partition's share of it. A per-partition limit above the total is not an error, it is simply unreachable, which usually means the intended increase did not take effect and somebody is still hitting the smaller number.",
      fix: `Raise fetch.max.bytes to at least ${partitionFetchBytes} if the larger per-partition batch is the goal, remembering that fetch.max.bytes is per broker so peak memory is roughly that value times the number of brokers being fetched from.`,
      evidence: excerptFor("max.partition.fetch.bytes"),
    });
  }

  if (has("max.partition.fetch.bytes") && partitionFetchBytes < BROKER_MESSAGE_MAX_BYTES) {
    add({
      id: "KAFKA_CONSUMER_PARTITION_FETCH_BELOW_MESSAGE_MAX",
      severity: "low",
      lens: "reliability",
      title: `max.partition.fetch.bytes=${partitionFetchBytes} is below the broker's default message.max.bytes of ${BROKER_MESSAGE_MAX_BYTES}`,
      resource: "max.partition.fetch.bytes",
      line: lineOf("max.partition.fetch.bytes"),
      detail:
        "A record larger than this limit used to stall the consumer permanently: it could not fetch the record, could not skip it, and made no progress on that partition. Since KIP-74 the broker returns an oversized record anyway so the consumer keeps moving, which turns a hang into a memory spike. The sizing still matters, because this value times the number of assigned partitions is the memory a single fetch round can ask for.",
      fix: `Match it to the largest record the producers actually write, and check the broker's message.max.bytes and the topic's own max.message.bytes override rather than assuming the default. Then check the arithmetic: ${partitionFetchBytes} bytes across, say, 100 partitions is ${Math.round((partitionFetchBytes * 100) / 1048576)} MiB in flight.`,
      evidence: excerptFor("max.partition.fetch.bytes"),
    });
  }

  // =========================================================================
  // Verdict. Validity first: will this file load at all.
  // =========================================================================

  // Two different failures, and merging them produces a verdict that is wrong
  // in one direction or the other. A value ConfigDef rejects means the client
  // throws at construction: nothing runs. A key Kafka does not recognise means
  // the client starts perfectly and ignores the line, so the file describes a
  // configuration that is not in force. Saying "will not load" about the second
  // sends somebody looking for a crash that never happens.
  const fatal = findings.filter((f) => f.lens === "validity" && f.severity === "critical");
  const ignored = findings.filter((f) => f.lens === "validity" && f.severity === "high");
  const blocking = [...fatal, ...ignored];

  const settings = parsed.effective.size;
  const protocolNote = newProtocol
    ? " group.protocol=consumer, so the broker owns assignment and liveness and the classic client-side timeouts were not checked."
    : "";
  const limits =
    " This reads the file, not the cluster: broker limits, topic settings, quotas and what your code does between polls are outside it.";

  const verdict = blocking.length
    ? {
        ok: false,
        title:
          fatal.length > 0
            ? fatal.length === 1
              ? "This config will not load"
              : `This config will not load: ${plural(fatal.length, "rejected value")}`
            : `This config loads, and ${plural(ignored.length, "line")} of it ${ignored.length === 1 ? "does" : "do"} nothing`,
        detail:
          fatal.length > 0
            ? `${plural(fatal.length, "value")} Kafka rejects at construction, so the consumer throws before it connects.${
                ignored.length > 0
                  ? ` A further ${plural(ignored.length, "line")} ${ignored.length === 1 ? "is" : "are"} accepted and silently ignored.`
                  : ""
              }${protocolNote}${limits}`
            : `Every value parses, so the client starts. ${plural(ignored.length, "setting")} ${ignored.length === 1 ? "is" : "are"} not one Kafka reads, which it logs once as unknown and then ignores, so the effective config is not what this file says.${protocolNote}${limits}`,
        line: blocking[0]!.line,
        column: blocking[0]!.line !== undefined
          ? entryOf(parsed, blocking[0]!.resource)?.valueColumn
          : undefined,
        excerpt:
          blocking[0]!.line !== undefined
            ? buildExcerpt(
                excerptSource,
                blocking[0]!.line,
                entryOf(parsed, blocking[0]!.resource)?.valueColumn,
              )
            : undefined,
      }
    : {
        ok: true,
        title: `Valid consumer config, ${plural(settings, "setting")}`,
        detail: `Every value parses and every key is one Kafka reads, so the client will construct.${protocolNote} Everything below is about what this consumer does at runtime: when it rebalances, what a crash costs, and where it starts reading.${limits}`,
      };

  return { verdict, findings };
};
