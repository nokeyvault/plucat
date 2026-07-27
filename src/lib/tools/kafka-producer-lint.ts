// Kafka producer configuration linting.
//
// The input is a Java `.properties` file and every character of parsing is done
// by ./kafka-properties, which the other Kafka tools share. This file is the
// rule table and the version reasoning, nothing else.
//
// Why a linter rather than a reference page: almost every producer pitfall is a
// *combination* of settings, and the combinations changed meaning in Kafka 3.0.
// `enable.idempotence` became true by default, which pulls `acks` to all and
// `retries` to Integer.MAX_VALUE with it, so the same file means two different
// things depending on which client jar is on the classpath. Where that is the
// case the rule reports the ambiguity instead of picking a side. Picking one is
// wrong half the time, and a confident wrong answer about durability costs more
// trust than a question does.
//
// The part that is not obvious from the documentation is *how* the client
// validates the idempotence group. It throws or silently backs off depending on
// whether you wrote the key yourself:
//
//   acks=1 and enable.idempotence=true            ConfigException, no start
//   acks=1, enable.idempotence unset, 3.0+        idempotence quietly turned
//                                                 off, logged at INFO, starts
//   max.in.flight=10 with idempotence on, whether
//   explicitly or by the 3.0 default              ConfigException, no start
//
// The middle row is the one that costs people. A config that was correct on 2.8
// keeps working after the upgrade and quietly does not gain the guarantee the
// upgrade advertised, so there is no error to search for.
//
// What this cannot see, and says so in the output rather than implying it
// checked: `min.insync.replicas`, `message.max.bytes` and
// `transaction.max.timeout.ms` are broker and topic settings, so `acks=all`
// durability, `max.request.size` fit and the transaction timeout cannot be
// settled from a producer file alone.
//
// There is deliberately no `formatted` panel. `formatProperties()` exists and
// would produce a tidy canonical file, but this input routinely contains
// `sasl.jaas.config` and keystore passwords, and a copy button that re-emits
// them into a second panel is a credential workflow being smoothed rather than
// broken. Same reason the Secret decoder does not encode.

import { buildExcerpt, type AnalysisResult, type Finding, type Severity } from "./findings";
import { parseProperties, type PropertyEntry } from "./kafka-properties";

// --- what the client accepts -------------------------------------------------

interface NumericSpec {
  /** Kafka's own default, used for the arithmetic when the key is absent. */
  fallback: number;
  /** The lower bound from the setting's own ConfigDef validator, where it has one. */
  min?: number;
  /** INT values must fit a signed 32-bit int or the value is refused outright. */
  type: "int" | "long";
}

/**
 * The numeric producer settings this file reasons about, with the defaults the
 * arithmetic needs. `retries` defaults to Integer.MAX_VALUE from 2.1 onward,
 * not to 0 and not to 3: KIP-91 moved the real bound to `delivery.timeout.ms`
 * and left `retries` effectively unbounded, which is why a rule about retries
 * that does not mention the timeout is describing a setting that no longer
 * decides anything.
 */
const NUMERIC: Record<string, NumericSpec> = {
  "linger.ms": { fallback: 0, min: 0, type: "long" },
  "batch.size": { fallback: 16384, min: 0, type: "int" },
  "buffer.memory": { fallback: 33554432, min: 0, type: "long" },
  "max.block.ms": { fallback: 60000, min: 0, type: "long" },
  "request.timeout.ms": { fallback: 30000, min: 0, type: "int" },
  "delivery.timeout.ms": { fallback: 120000, min: 0, type: "int" },
  retries: { fallback: 2147483647, min: 0, type: "int" },
  "retry.backoff.ms": { fallback: 100, min: 0, type: "long" },
  "retry.backoff.max.ms": { fallback: 1000, min: 0, type: "long" },
  "max.in.flight.requests.per.connection": { fallback: 5, min: 1, type: "int" },
  "max.request.size": { fallback: 1048576, min: 0, type: "int" },
  "transaction.timeout.ms": { fallback: 60000, type: "int" },
  "metadata.max.age.ms": { fallback: 300000, min: 0, type: "long" },
  "metadata.max.idle.ms": { fallback: 300000, min: 5000, type: "long" },
  "send.buffer.bytes": { fallback: 131072, min: -1, type: "int" },
  "receive.buffer.bytes": { fallback: 65536, min: -1, type: "int" },
  "connections.max.idle.ms": { fallback: 540000, type: "long" },
  "reconnect.backoff.ms": { fallback: 50, min: 0, type: "long" },
  "reconnect.backoff.max.ms": { fallback: 1000, min: 0, type: "long" },
  "partitioner.availability.timeout.ms": { fallback: 0, min: 0, type: "long" },
  "metrics.sample.window.ms": { fallback: 30000, min: 0, type: "long" },
  "metrics.num.samples": { fallback: 2, min: 1, type: "int" },
};

/**
 * Boolean settings. Kafka's ConfigDef is stricter than Java's
 * `Boolean.parseBoolean`: `parseBoolean` treats anything that is not "true" as
 * false, ConfigDef refuses anything that is not "true" or "false" and the
 * client does not start. So `enable.idempotence=yes` is a startup failure, not
 * a silent false, which is the opposite of what most people assume.
 */
const BOOLEAN_KEYS = new Set([
  "enable.idempotence",
  "partitioner.ignore.keys",
  "partitioner.adaptive.partitioning.enable",
  "auto.include.jmx.reporter",
  "enable.metrics.push",
]);

/**
 * Settings validated against a fixed list of strings. The comparison is exact,
 * so `acks=ALL` is refused even though the code that reads `acks` afterwards
 * would have accepted it case-insensitively. `acks=2` is refused for the same
 * reason, despite being a number the protocol has no meaning for.
 */
const ENUMS: Record<string, string[]> = {
  acks: ["all", "-1", "0", "1"],
  "compression.type": ["none", "gzip", "snappy", "lz4", "zstd"],
  "security.protocol": ["PLAINTEXT", "SSL", "SASL_PLAINTEXT", "SASL_SSL"],
  "client.dns.lookup": ["use_all_dns_ips", "resolve_canonical_bootstrap_servers_only"],
  "metrics.recording.level": ["INFO", "DEBUG", "TRACE"],
};

/** Every producer setting the 3.x client knows about, so a typo can be named. */
const KNOWN_KEYS = new Set<string>([
  ...Object.keys(NUMERIC),
  ...BOOLEAN_KEYS,
  ...Object.keys(ENUMS),
  "bootstrap.servers",
  "key.serializer",
  "value.serializer",
  "client.id",
  "compression.gzip.level",
  "compression.lz4.level",
  "compression.zstd.level",
  "partitioner.class",
  "interceptor.classes",
  "metric.reporters",
  "transactional.id",
  "security.providers",
  "socket.connection.setup.timeout.ms",
  "socket.connection.setup.timeout.max.ms",
  "metadata.recovery.strategy",
  "metadata.recovery.rebootstrap.trigger.ms",
]);

/**
 * Keys that are real Kafka settings but belong somewhere else. A producer does
 * not reject them: it logs "The configuration 'x' was supplied but isn't a
 * known config" once, at WARN, and carries on with the default. That log line
 * is easy to miss in a startup dump, so a `min.insync.replicas` in a producer
 * file reads as durability that was never configured anywhere.
 */
const FOREIGN_KEYS: Record<string, string> = {
  "group.id": "a consumer setting",
  "group.instance.id": "a consumer setting",
  "auto.offset.reset": "a consumer setting",
  "enable.auto.commit": "a consumer setting",
  "auto.commit.interval.ms": "a consumer setting",
  "fetch.min.bytes": "a consumer setting",
  "fetch.max.bytes": "a consumer setting",
  "fetch.max.wait.ms": "a consumer setting",
  "max.poll.records": "a consumer setting",
  "max.poll.interval.ms": "a consumer setting",
  "session.timeout.ms": "a consumer setting",
  "heartbeat.interval.ms": "a consumer setting",
  "isolation.level": "a consumer setting, and the one that decides whether transactions are visible",
  "key.deserializer": "a consumer setting",
  "value.deserializer": "a consumer setting",
  "partition.assignment.strategy": "a consumer setting",
  "max.partition.fetch.bytes": "a consumer setting",
  "min.insync.replicas": "a broker and topic setting, and it is what decides how much acks=all is worth",
  "message.max.bytes": "a broker setting, overridden per topic by max.message.bytes",
  "max.message.bytes": "a topic setting",
  "transaction.max.timeout.ms": "a broker setting, and it caps the producer's transaction.timeout.ms",
  "unclean.leader.election.enable": "a broker and topic setting",
  "num.partitions": "a broker setting",
  "default.replication.factor": "a broker setting",
  "replication.factor": "a topic setting",
  "retention.ms": "a topic setting",
  "retention.bytes": "a topic setting",
  "cleanup.policy": "a topic setting",
  "segment.bytes": "a topic setting",
};

/**
 * Keys whose value is a credential. Split by what the credential protects: a
 * truststore holds public certificates and its password is conventionally
 * `changeit`, so reporting it at the same severity as a private key password
 * trains people to ignore the rule.
 */
const CREDENTIAL_KEYS: Record<string, Severity> = {
  "ssl.keystore.password": "high",
  "ssl.key.password": "high",
  "ssl.keystore.key": "high",
  "ssl.truststore.password": "low",
};

/** Names that mean a credential whatever the vendor prefix in front of them. */
const CREDENTIAL_NAME = /(^|\.)(password|passwd|secret|credentials?)(\.|$)|\.password$|secret$/i;

/**
 * Values that are a reference rather than a credential: an environment
 * placeholder, a Helm template, an obvious dummy. A false positive here reads
 * as "you leaked something" about a file that leaks nothing, so the check is
 * deliberately quiet about anything that looks like substitution.
 */
const PLACEHOLDER =
  /^(|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\{\{[^}]*\}\}|<[^>]*>|changeit|changeme|x{3,}|\*+|redacted|secret|password|todo|tbd)$/i;

// --- small helpers -----------------------------------------------------------

/** Edit distance, cheap and capped, only ever used to suggest a key name. */
const distance = (a: string, b: string): number => {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        prev[j]! + 1,
        row[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length]!;
};

/** Is this key's value a credential, and how much does the credential matter? */
const credentialSeverity = (key: string): Severity | undefined => {
  const known = CREDENTIAL_KEYS[key];
  if (known) return known;
  if (key === "sasl.jaas.config") return "high";
  if (CREDENTIAL_NAME.test(key)) return "high";
  return undefined;
};

const isCredentialKey = (key: string): boolean => credentialSeverity(key) !== undefined;

const nearestKey = (key: string): string | undefined => {
  let best: string | undefined;
  let bestDistance = 4;
  for (const candidate of KNOWN_KEYS) {
    const d = distance(key, candidate);
    if (d < bestDistance) {
      bestDistance = d;
      best = candidate;
    }
  }
  return best;
};

/** How the client resolves idempotence, which is not always one answer. */
type Idempotence =
  /** Explicitly on, or implied by transactional.id, on every version. */
  | "on"
  /** Explicitly off, or turned off by a value the 3.0 client backs down from. */
  | "off"
  /** Absent: false before 3.0, true from 3.0 onward. */
  | "version";

export const analyzeKafkaProducerConfig = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste a producer .properties file, or the key/value list you pass to KafkaProducer. Every rule runs in this tab.",
      },
      findings: [],
    };
  }

  const parsed = parseProperties(src);

  if (parsed.entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No properties found",
        detail:
          "Every line is blank, a comment, or has no key before its separator. A producer config needs at least bootstrap.servers, key.serializer and value.serializer.",
      },
      findings: [],
    };
  }

  // buildExcerpt splits on "\n" while the parser also accepts a bare "\r" as a
  // line ending, so an old Mac-style file would put the caret on the wrong
  // line. Normalising here keeps the two in step for the price of one copy.
  const excerptSrc = src.replace(/\r\n?/g, "\n");
  const physicalLines = excerptSrc.split("\n");

  const findings: Finding[] = [];
  /**
   * The per-line rule families stop here. A 50000-line paste with a typo on
   * every line would otherwise produce 50000 cards, each carrying its own
   * excerpt, and buildExcerpt splits the source once per call, so the page and
   * the analysis both go quadratic on an input a linter should survive. Twenty
   * five examples plus a count says the same thing.
   */
  const REPORT_LIMIT = 25;
  /** Startup failures on every client version. */
  const fatal: Finding[] = [];
  /** Startup failures only on 3.0 and later, where idempotence defaults on. */
  const fatal30: Finding[] = [];

  const add = (f: Finding) => {
    findings.push(f);
    return f;
  };

  const entry = (key: string): PropertyEntry | undefined => parsed.effective.get(key);
  const present = (key: string): boolean => parsed.effective.has(key);
  const raw = (key: string): string | undefined => entry(key)?.value.trim();

  /**
   * An excerpt with a caret under the value, except on a line whose value is a
   * credential: the excerpt is the input verbatim, so a caret pointing at a
   * password would print the password back out. That is the one thing this page
   * promises not to do.
   */
  const excerptFor = (e: PropertyEntry | undefined): string | undefined => {
    if (!e) return undefined;
    if (isCredentialKey(e.key)) return undefined;
    // valueColumn indexes the *logical* line, so on a continued property it can
    // run past the end of the physical line the caret would be drawn on. Drop
    // the column in that case rather than pointing at nothing.
    const physical = physicalLines[e.line - 1] ?? "";
    const column = e.valueColumn <= physical.length ? e.valueColumn : undefined;
    // Context 0, which is not the buildExcerpt default. Two lines either side is
    // right for a manifest, where the neighbours are the same object, and wrong
    // here: the neighbouring line is an unrelated property and it might be the
    // sasl.jaas.config holding a password. Suppressing the excerpt on the
    // credential's own line is not enough if the line above it comes along for
    // the ride.
    return buildExcerpt(excerptSrc, e.line, column, 0);
  };

  // --- types and ranges: the values the client refuses outright --------------
  //
  // These run first and their results feed everything below, because a value
  // the client will not parse is a validity failure rather than a durability
  // opinion, and reading `linger.ms=10ms` as 10 would hide the actual fault.

  const numbers = new Map<string, number>();

  for (const e of parsed.effective.values()) {
    const spec = NUMERIC[e.key];
    if (!spec) continue;
    const text = e.value.trim();

    if (!/^[+-]?\d+$/.test(text)) {
      fatal.push(
        add({
          id: "KPROD_VALUE_NOT_A_NUMBER",
          severity: "critical",
          lens: "validity",
          title: `${e.key} is not a number, so the client will not start`,
          resource: e.key,
          line: e.line,
          detail:
            "Kafka's config parser takes a bare count of milliseconds or bytes and rejects anything else, including a unit suffix and a decimal point. The producer constructor throws before a single record is sent.",
          fix: `Write it as a plain integer: ${e.key}=${spec.fallback} is the default.`,
          evidence: excerptFor(e),
        }),
      );
      continue;
    }

    const value = Number(text);

    if (spec.type === "int" && (value > 2147483647 || value < -2147483648)) {
      fatal.push(
        add({
          id: "KPROD_VALUE_OUT_OF_INT_RANGE",
          severity: "critical",
          lens: "validity",
          title: `${e.key} does not fit a 32-bit integer`,
          resource: e.key,
          line: e.line,
          detail:
            "The setting is an INT, so the ceiling is 2147483647 and the client refuses the value while parsing the config. Writing a bigger number is a common way to mean \"forever\", and it fails at startup instead.",
          fix: `Use 2147483647 if you mean the maximum, or a real bound. Default is ${spec.fallback}.`,
          evidence: excerptFor(e),
        }),
      );
      continue;
    }

    if (spec.min !== undefined && value < spec.min) {
      fatal.push(
        add({
          id: "KPROD_VALUE_BELOW_MINIMUM",
          severity: "critical",
          lens: "validity",
          title: `${e.key}=${text} is below the minimum the client accepts`,
          resource: e.key,
          line: e.line,
          detail: `This setting is validated as at least ${spec.min}, and a value under that is refused when the config is parsed.`,
          fix: `Set it to ${spec.min} or more. Default is ${spec.fallback}.`,
          evidence: excerptFor(e),
        }),
      );
      continue;
    }

    numbers.set(e.key, value);
  }

  /** The effective value: what was set if it was usable, otherwise the default. */
  const num = (key: string): number => numbers.get(key) ?? NUMERIC[key]!.fallback;

  const booleans = new Map<string, boolean>();

  for (const e of parsed.effective.values()) {
    if (!BOOLEAN_KEYS.has(e.key)) continue;
    const text = e.value.trim().toLowerCase();
    if (text === "true" || text === "false") {
      booleans.set(e.key, text === "true");
      continue;
    }
    fatal.push(
      add({
        id: "KPROD_VALUE_NOT_A_BOOLEAN",
        severity: "critical",
        lens: "validity",
        title: `${e.key} must be true or false`,
        resource: e.key,
        line: e.line,
        detail:
          "Kafka's config parser is stricter than Java's Boolean.parseBoolean, which would have read this as false and started. The client throws instead, which is the better outcome: a silently false enable.idempotence is a durability change nobody sees.",
        fix: `Write ${e.key}=true or ${e.key}=false.`,
        evidence: excerptFor(e),
      }),
    );
  }

  for (const e of parsed.effective.values()) {
    const allowed = ENUMS[e.key];
    if (!allowed) continue;
    const text = e.value.trim();
    if (allowed.includes(text)) continue;
    const caseOnly = allowed.find((a) => a.toLowerCase() === text.toLowerCase());
    fatal.push(
      add({
        id: "KPROD_VALUE_NOT_ALLOWED",
        severity: "critical",
        lens: "validity",
        title: caseOnly
          ? `${e.key}=${text} is rejected: the accepted spelling is ${caseOnly}`
          : `${e.key}=${text} is not one of the accepted values`,
        resource: e.key,
        line: e.line,
        detail: caseOnly
          ? `The validator compares against its list exactly, so the case matters here even though the code that reads the value afterwards does not care. The client refuses to start.`
          : `The validator accepts ${allowed.join(", ")} and nothing else. The client refuses to start.`,
        fix: `Use one of: ${allowed.join(", ")}.`,
        evidence: excerptFor(e),
      }),
    );
  }

  // --- the settings with no default -----------------------------------------

  for (const key of ["key.serializer", "value.serializer"] as const) {
    if (present(key) && raw(key) !== "") continue;
    fatal.push(
      add({
        id: "KPROD_MISSING_SERIALIZER",
        severity: "critical",
        lens: "validity",
        title: `${key} is not set`,
        resource: key,
        detail:
          "Both serializers are required and have no default, so the KafkaProducer constructor throws ConfigException naming the missing key. They can also be passed as Class objects in code rather than in the file, in which case this line is expected to be absent.",
        fix: `Set ${key}=org.apache.kafka.common.serialization.StringSerializer, or pass the class to the constructor.`,
      }),
    );
  }

  const bootstrap = raw("bootstrap.servers");
  const bootstrapEntry = entry("bootstrap.servers");

  if (bootstrap === undefined || bootstrap === "") {
    fatal.push(
      add({
        id: "KPROD_NO_BOOTSTRAP",
        severity: "critical",
        lens: "validity",
        title: "bootstrap.servers is empty",
        resource: "bootstrap.servers",
        line: bootstrapEntry?.line,
        detail:
          "The list defaults to empty rather than being flagged as required, and the failure comes later: the constructor throws a ConfigException about there being no resolvable bootstrap URL.",
        fix: "Set bootstrap.servers to a comma-separated host:port list, with more than one entry.",
        evidence: excerptFor(bootstrapEntry),
      }),
    );
  } else if (!/\$\{|\{\{/.test(bootstrap)) {
    // Anything holding a placeholder is resolved outside this file, so the
    // shape rules stay silent rather than inventing a finding about it.
    const hosts = bootstrap.split(",").map((h) => h.trim()).filter((h) => h !== "");

    for (const host of hosts) {
      if (host.includes("://")) {
        fatal.push(
          add({
            id: "KPROD_BOOTSTRAP_HAS_SCHEME",
            severity: "critical",
            lens: "validity",
            title: "bootstrap.servers has a listener name in front of the host",
            resource: host,
            line: bootstrapEntry?.line,
            detail:
              "PLAINTEXT:// and SASL_SSL:// belong in the broker's listeners setting, not in a client's bootstrap list. The client parses host:port only and throws a ConfigException about an invalid URL.",
            fix: "Drop the scheme and keep host:port. The protocol comes from security.protocol.",
            evidence: excerptFor(bootstrapEntry),
          }),
        );
        continue;
      }
      const bracketed = /^\[[^\]]+\]:\d+$/.test(host);
      const plain = /^[^:\s]+:\d+$/.test(host);
      if (!bracketed && !plain) {
        fatal.push(
          add({
            id: "KPROD_BOOTSTRAP_NO_PORT",
            severity: "critical",
            lens: "validity",
            title: `bootstrap.servers entry "${host}" has no port`,
            resource: host,
            line: bootstrapEntry?.line,
            detail:
              "There is no default port. The client requires host:port for every entry and throws a ConfigException about an invalid URL, naming the entry. An IPv6 literal has to be in square brackets.",
            fix: "Write broker:9092, or [::1]:9092 for an IPv6 literal.",
            evidence: excerptFor(bootstrapEntry),
          }),
        );
      }
    }

    if (hosts.length === 1 && !hosts[0]!.includes("://")) {
      add({
        id: "KPROD_BOOTSTRAP_SINGLE",
        severity: "low",
        lens: "reliability",
        title: "bootstrap.servers names one broker",
        resource: hosts[0]!,
        line: bootstrapEntry?.line,
        detail:
          "The list is only used for the first connection: after that the client knows the whole cluster from the metadata response. So one entry is enough while that broker is up, and is a startup dependency on a single machine when it is not, which surfaces during a rolling restart.",
        fix: "List two or three brokers, or a DNS name that resolves to several.",
      });
    }
  }

  // --- idempotence, and what it implies -------------------------------------

  const idempotenceSet = present("enable.idempotence");
  const idempotenceValue = booleans.get("enable.idempotence");
  const transactionalId = raw("transactional.id");
  const hasTransactions = transactionalId !== undefined && transactionalId !== "";

  const acksRaw = raw("acks");
  const acksAllowed = acksRaw === undefined || ENUMS.acks!.includes(acksRaw);
  const acksLevel: "none" | "leader" | "all" | "unset" | "invalid" =
    acksRaw === undefined
      ? "unset"
      : !acksAllowed
        ? "invalid"
        : acksRaw === "0"
          ? "none"
          : acksRaw === "1"
            ? "leader"
            : "all";

  const retriesSet = present("retries") && numbers.has("retries");
  const retries = num("retries");
  const maxInFlightSet = present("max.in.flight.requests.per.connection");
  const maxInFlight = num("max.in.flight.requests.per.connection");

  // A value the 3.0 client backs down from: acks other than all, or retries=0.
  // It only backs down when *you* did not write enable.idempotence yourself.
  const weakensIdempotence = acksLevel === "none" || acksLevel === "leader" || retries === 0;

  const idempotence: Idempotence = hasTransactions
    ? "on"
    : idempotenceSet && idempotenceValue === true
      ? "on"
      : idempotenceSet && idempotenceValue === false
        ? "off"
        : weakensIdempotence
          ? "off"
          : "version";

  if (idempotenceSet && idempotenceValue === true && (acksLevel === "none" || acksLevel === "leader")) {
    fatal.push(
      add({
        id: "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL",
        severity: "critical",
        lens: "validity",
        title: `enable.idempotence=true with acks=${acksRaw} is a startup failure`,
        resource: "enable.idempotence",
        line: entry("acks")?.line,
        detail:
          "The producer cannot deduplicate what it cannot confirm, so the constructor throws ConfigException: \"Must set acks to all in order to use the idempotent producer\". This is not a warning and the producer does not start.",
        fix: "Set acks=all, or remove enable.idempotence and accept that duplicates and reordering are possible.",
        evidence: excerptFor(entry("acks")),
      }),
    );
  }

  if (idempotenceSet && idempotenceValue === true && retriesSet && retries === 0) {
    fatal.push(
      add({
        id: "KPROD_IDEMPOTENCE_NEEDS_RETRIES",
        severity: "critical",
        lens: "validity",
        title: "enable.idempotence=true with retries=0 is a startup failure",
        resource: "retries",
        line: entry("retries")?.line,
        detail:
          "Idempotence exists so that a retry cannot duplicate a record, so a producer that never retries has nothing to deduplicate. The constructor throws ConfigException: \"Must set retries to non-zero when using the idempotent producer\".",
        fix: "Leave retries unset, which means Integer.MAX_VALUE, and bound the attempts with delivery.timeout.ms instead.",
        evidence: excerptFor(entry("retries")),
      }),
    );
  }

  // The in-flight check throws whether idempotence was your choice or the 3.0
  // default, which makes this the config most likely to break on upgrade: it
  // starts on 2.8 and refuses to start on 3.0 with nothing changed.
  if (idempotence !== "off" && maxInFlight > 5) {
    const versionOnly = idempotence === "version";
    const f = add({
      id: "KPROD_IDEMPOTENCE_INFLIGHT_LIMIT",
      severity: "critical",
      lens: "validity",
      title: versionOnly
        ? `max.in.flight.requests.per.connection=${maxInFlight} stops a Kafka 3.0 or later client from starting`
        : `max.in.flight.requests.per.connection=${maxInFlight} is above the idempotent limit of 5`,
      resource: "max.in.flight.requests.per.connection",
      line: entry("max.in.flight.requests.per.connection")?.line,
      detail: versionOnly
        ? "enable.idempotence is not set here, so it is false before 3.0 and true from 3.0 onward. With it on, the client throws ConfigException: \"Must set max.in.flight.requests.per.connection to at most 5 when using the idempotent producer\". This config starts on 2.8 and refuses to start on 3.0 with nothing else changed."
        : "The sequence-number window the broker keeps per partition is five, so more in flight than that cannot be deduplicated. The client throws ConfigException at construction rather than degrading.",
      fix: "Set max.in.flight.requests.per.connection=5 or lower. Five in flight with idempotence on still preserves order, which is the whole point of it.",
      evidence: excerptFor(entry("max.in.flight.requests.per.connection")),
    });
    (versionOnly ? fatal30 : fatal).push(f);
  }

  if (hasTransactions && idempotenceSet && idempotenceValue === false) {
    fatal.push(
      add({
        id: "KPROD_TRANSACTIONS_NEED_IDEMPOTENCE",
        severity: "critical",
        lens: "validity",
        title: "transactional.id is set with enable.idempotence=false",
        resource: "transactional.id",
        line: entry("transactional.id")?.line,
        detail:
          "Transactions are built on the idempotent producer, so this pair contradicts itself and the client throws ConfigException: \"Cannot set a transactional.id without also enabling idempotence\".",
        fix: "Remove enable.idempotence=false. Setting transactional.id turns idempotence on by itself.",
        evidence: excerptFor(entry("transactional.id")),
      }),
    );
  }

  if (hasTransactions && (acksLevel === "none" || acksLevel === "leader")) {
    fatal.push(
      add({
        id: "KPROD_TRANSACTIONS_NEED_ACKS_ALL",
        severity: "critical",
        lens: "validity",
        title: `transactional.id is set with acks=${acksRaw}`,
        resource: "transactional.id",
        line: entry("acks")?.line,
        detail:
          "transactional.id implies idempotence, and idempotence requires acks=all, so the two validations meet and the client refuses to start. A transaction that could lose a committed record would not be a transaction.",
        fix: "Set acks=all, or drop transactional.id if you do not need atomic multi-partition writes.",
        evidence: excerptFor(entry("acks")),
      }),
    );
  }

  // The 3.0 silent-downgrade case. Nothing fails, nothing is logged above INFO,
  // and the guarantee the upgrade advertised is simply not there.
  if (!idempotenceSet && !hasTransactions && weakensIdempotence) {
    const reason = retries === 0 ? "retries=0" : `acks=${acksRaw}`;
    add({
      id: "KPROD_IDEMPOTENCE_SILENTLY_DISABLED",
      severity: "high",
      lens: "reliability",
      title: `${reason} quietly turns off idempotence on a Kafka 3.0 or later client`,
      resource: retries === 0 ? "retries" : "acks",
      line: (retries === 0 ? entry("retries") : entry("acks"))?.line,
      detail:
        "From 3.0 the default is enable.idempotence=true, and when a value contradicts it and you did not write the key yourself, the client turns idempotence off and logs one INFO line rather than failing. So the upgrade appears to give you exactly-once-per-partition semantics and does not.",
      fix: "Decide explicitly. enable.idempotence=true with acks=all and no retries override, or enable.idempotence=false so the file says what it does.",
      evidence: excerptFor(retries === 0 ? entry("retries") : entry("acks")),
    });
  }

  // Guarded on the key being absent as well as on the resolution, so this never
  // claims "not set" about a line that is sitting there with an unusable value.
  if (idempotence === "version" && !idempotenceSet) {
    add({
      id: "KPROD_IDEMPOTENCE_UNSET",
      severity: "medium",
      lens: "reliability",
      title: "enable.idempotence is not set, so its value depends on the client version",
      resource: "enable.idempotence",
      detail:
        "Before Kafka 3.0 it is false and a retry can duplicate a record. From 3.0 it is true, which also pulls acks to all and retries to Integer.MAX_VALUE unless you set them. The same file therefore describes two different durability profiles.",
      fix: "Set enable.idempotence explicitly, so the file does not change meaning when the client jar is upgraded.",
    });
  }

  // --- acks ------------------------------------------------------------------

  if (acksLevel === "unset") {
    add({
      id: "KPROD_ACKS_UNSET",
      severity: "high",
      lens: "reliability",
      title: "acks is not set, and its default changed in Kafka 3.0",
      resource: "acks",
      detail:
        "On a client before 3.0 the default is acks=1, so a record is confirmed by the leader alone and is lost if that broker fails before a follower copies it. From 3.0 the idempotence default pulls acks to all. This is reported rather than guessed because there is no way to tell from the file which client will read it.",
      fix: "Write acks=all for anything you would not want to lose, and acks=1 or acks=0 only where you have decided the loss is acceptable.",
    });
  }

  if (acksLevel === "none") {
    add({
      id: "KPROD_ACKS_NONE",
      severity: "critical",
      lens: "reliability",
      title: "acks=0 means no durability at all",
      resource: "acks",
      line: entry("acks")?.line,
      detail:
        "The producer writes to the socket and treats that as success. It does not wait for the leader, so a broker restart, a leader election or a full request queue loses records silently, and the send callback is invoked with no error because there is nothing to report. Retries are also inert: there is no failure to retry on.",
      fix: "Use acks=1 at minimum, and acks=all where losing a record would matter. Keep acks=0 only for a stream where a gap is genuinely cheaper than the latency.",
      evidence: excerptFor(entry("acks")),
    });
  }

  if (acksLevel === "leader") {
    add({
      id: "KPROD_ACKS_LEADER",
      severity: "high",
      lens: "reliability",
      title: "acks=1 confirms the leader only",
      resource: "acks",
      line: entry("acks")?.line,
      detail:
        "The leader answers as soon as it has the record in its own log, before any follower has copied it. If that broker fails in the window before replication, the record is gone and the producer has already reported success, so nothing downstream knows a record is missing.",
      fix: "acks=all, together with min.insync.replicas=2 on the broker or topic, is the pair that actually survives losing one broker.",
      evidence: excerptFor(entry("acks")),
    });
  }

  if (acksLevel === "all") {
    add({
      id: "KPROD_ACKS_ALL_NEEDS_MIN_ISR",
      severity: "info",
      lens: "reliability",
      title: "acks=all is only as strong as min.insync.replicas",
      resource: "acks",
      line: entry("acks")?.line,
      detail:
        "all means every replica currently in sync, not every replica. With min.insync.replicas=1 and followers lagging, a single in-sync leader satisfies acks=all and the record is still on one machine. That setting lives on the broker or the topic, so this file cannot show you which case you are in.",
      fix: "Check min.insync.replicas=2 with replication.factor=3 on the topics this producer writes to. Two is the value that lets one broker fail without blocking writes.",
    });
  }

  // --- ordering --------------------------------------------------------------

  if (idempotence !== "on" && maxInFlight > 1 && retries !== 0) {
    const versionOnly = idempotence === "version";
    add({
      id: "KPROD_REORDERING_RISK",
      severity: versionOnly ? "medium" : "high",
      lens: "reliability",
      title: versionOnly
        ? `${maxInFlight} requests in flight without idempotence reorders records on a pre-3.0 client`
        : `${maxInFlight} requests in flight with retries and no idempotence silently reorders records`,
      resource: "max.in.flight.requests.per.connection",
      line: entry("max.in.flight.requests.per.connection")?.line,
      detail: versionOnly
        ? "enable.idempotence is unset, so before 3.0 this is the reordering case: batch 1 fails, batch 2 succeeds, batch 1 is retried and lands after it. From 3.0 the idempotence default prevents it. Nothing in the file tells you which client will read it."
        : "Batches to one partition are sent concurrently. If the first fails and is retried while the second has already been accepted, the retried batch is appended after it, and per-key ordering is gone. Partitioning by key does not help: it guarantees the records go to one partition, not the order they arrive in it. There is no error and no log line.",
      fix: "Set enable.idempotence=true, which keeps order with up to 5 in flight. Setting max.in.flight.requests.per.connection=1 also works and costs a round trip per batch.",
      evidence: excerptFor(entry("max.in.flight.requests.per.connection")),
    });
  }

  if (maxInFlightSet && maxInFlight === 1 && idempotence !== "off") {
    add({
      id: "KPROD_INFLIGHT_ONE_UNNEEDED",
      severity: "info",
      lens: "cost",
      title: "max.in.flight.requests.per.connection=1 with idempotence is a throughput cost for nothing",
      resource: "max.in.flight.requests.per.connection",
      line: entry("max.in.flight.requests.per.connection")?.line,
      detail:
        "One in flight was the way to guarantee ordering before the idempotent producer existed, and it serialises the connection: every batch waits a full round trip. Idempotence keeps order with five in flight by rejecting out-of-sequence batches at the broker.",
      fix: "Raise it to 5 and keep enable.idempotence=true.",
    });
  }

  // --- the retry and timeout arithmetic -------------------------------------

  const lingerMs = num("linger.ms");
  const requestTimeout = num("request.timeout.ms");
  const deliveryTimeout = num("delivery.timeout.ms");
  const deliverySet = present("delivery.timeout.ms") && numbers.has("delivery.timeout.ms");
  const lingerPlusRequest = lingerMs + requestTimeout;

  if (deliverySet && deliveryTimeout < lingerPlusRequest) {
    fatal.push(
      add({
        id: "KPROD_DELIVERY_TIMEOUT_TOO_LOW",
        severity: "critical",
        lens: "validity",
        title: `delivery.timeout.ms=${deliveryTimeout} is below linger.ms plus request.timeout.ms`,
        resource: "delivery.timeout.ms",
        line: entry("delivery.timeout.ms")?.line,
        detail: `This is a validated constraint, not a guideline: the client throws "delivery.timeout.ms should be equal to or larger than linger.ms + request.timeout.ms" at construction. Here that sum is ${lingerMs} + ${requestTimeout} = ${lingerPlusRequest}.`,
        fix: `Raise delivery.timeout.ms to at least ${lingerPlusRequest}, or lower linger.ms or request.timeout.ms.`,
        evidence: excerptFor(entry("delivery.timeout.ms")),
      }),
    );
  }

  // The same inequality with delivery.timeout.ms absent does not throw: the
  // client raises the timeout to the sum and logs a warning. Worth reporting,
  // because the effective deadline is then a number that appears nowhere.
  if (!deliverySet && NUMERIC["delivery.timeout.ms"]!.fallback < lingerPlusRequest) {
    add({
      id: "KPROD_DELIVERY_TIMEOUT_RAISED",
      severity: "medium",
      lens: "reliability",
      title: "delivery.timeout.ms is being raised for you, to a value the file does not contain",
      resource: "delivery.timeout.ms",
      detail: `linger.ms plus request.timeout.ms is ${lingerPlusRequest}, above the 120000 default. Rather than failing, the client raises delivery.timeout.ms to that sum and logs a warning, so the real deadline for a send is ${lingerPlusRequest} ms and nothing in this file says so.`,
      fix: `Set delivery.timeout.ms explicitly to the total time you are willing to wait for one record, at least ${lingerPlusRequest}.`,
    });
  }

  if (retriesSet && retries === 0 && idempotence === "off") {
    add({
      id: "KPROD_RETRIES_ZERO_IS_NOT_FAIL_FAST",
      severity: "medium",
      lens: "reliability",
      title: "retries=0 does not make a send fail fast",
      resource: "retries",
      line: entry("retries")?.line,
      detail: `delivery.timeout.ms is the bound on a send, and it covers time spent waiting for metadata and sitting in the accumulator, not only retries. With it at ${deliveryTimeout} a callback can still take that long to fire with retries=0, for example while the partition leader is unknown.`,
      fix: "Lower delivery.timeout.ms to the latency you actually want, and leave retries alone. Set request.timeout.ms below it to bound a single attempt.",
      evidence: excerptFor(entry("retries")),
    });
  }

  if (retriesSet && retries > 0 && retries !== 2147483647) {
    const backoff = num("retry.backoff.ms");
    add({
      id: "KPROD_RETRIES_CAPPED_BY_TIMEOUT",
      severity: "low",
      lens: "reliability",
      title: `retries=${retries} is not the bound on attempts`,
      resource: "retries",
      line: entry("retries")?.line,
      detail: `Since 2.1 the producer stops retrying when delivery.timeout.ms expires, whichever comes first. At ${backoff} ms of backoff plus a request each, ${deliveryTimeout} ms will not fit ${retries} attempts unless the requests are fast, so the number here is mostly decorative.`,
      fix: "Leave retries at its default of Integer.MAX_VALUE and express the intent as delivery.timeout.ms, which is the setting that decides when a record is given up on.",
      evidence: excerptFor(entry("retries")),
    });
  }

  // --- batching and throughput ---------------------------------------------

  const batchSize = num("batch.size");
  const batchSet = present("batch.size") && numbers.has("batch.size");
  const lingerSet = present("linger.ms") && numbers.has("linger.ms");

  if (lingerMs === 0 && batchSet && batchSize > NUMERIC["batch.size"]!.fallback) {
    add({
      id: "KPROD_BATCH_SIZE_WITHOUT_LINGER",
      severity: "medium",
      lens: "cost",
      title: `batch.size=${batchSize} does nothing while linger.ms is 0`,
      resource: "batch.size",
      line: entry("batch.size")?.line,
      detail:
        "batch.size is a ceiling, not a target. With linger.ms at 0 the producer sends whatever has accumulated as soon as a sender thread is free, so under anything but saturation the batches stay small and the larger buffer is never filled. The two settings only work as a pair.",
      fix: "Set linger.ms to the delay you can afford, 5 to 100 ms is the usual range, so there is time for records to accumulate into the batch you have sized.",
      evidence: excerptFor(entry("batch.size")),
    });
  } else if (lingerMs === 0) {
    add({
      id: "KPROD_LINGER_ZERO",
      severity: lingerSet ? "low" : "medium",
      lens: "cost",
      title: lingerSet
        ? "linger.ms=0 sends as soon as possible, one small batch at a time"
        : "linger.ms is unset, so it is 0 and batches stay small",
      resource: "linger.ms",
      line: entry("linger.ms")?.line,
      detail:
        "At 0 the producer does not wait for a batch to fill, so under low or moderate load it sends near-single-record requests. That multiplies request count and broker CPU for the same bytes, and it weakens compression, which works per batch and has almost nothing to work with in a batch of one.",
      fix: "Set linger.ms=5 to 100. The added latency is bounded by the value, and throughput per request usually improves by more than that costs.",
    });
  }

  const compression = raw("compression.type");

  if (compression === undefined || compression === "none") {
    add({
      id: "KPROD_NO_COMPRESSION",
      severity: "medium",
      lens: "cost",
      title:
        compression === undefined
          ? "compression.type is unset, so it is none"
          : "compression.type=none",
      resource: "compression.type",
      line: entry("compression.type")?.line,
      detail:
        "Uncompressed is the default and is rarely the right answer for text payloads, where 3x to 10x is normal. It is paid three times over: network out of the producer, disk on every replica, and network again to every consumer group. The producer compresses each batch once and the brokers store it compressed, so the cost is one CPU hit on the client.",
      fix: "Use compression.type=lz4 for low CPU cost, or zstd for the best ratio. Pair it with linger.ms so there is a real batch to compress.",
    });
  }

  if (compression === "zstd") {
    add({
      id: "KPROD_ZSTD_REQUIRES_NEW_BROKER",
      severity: "info",
      lens: "reliability",
      title: "zstd needs brokers on 2.1 or later",
      resource: "compression.type",
      line: entry("compression.type")?.line,
      detail:
        "zstd arrived with the v2 message format in Kafka 2.1. An older broker rejects the produce request with UNSUPPORTED_COMPRESSION_TYPE, and so does a consumer older than that reading the topic, which makes this a client and broker version constraint rather than a producer-only choice.",
      fix: "Confirm the brokers and every consumer are on 2.1 or later. Use lz4 if any part of the estate is older.",
    });
  }

  // --- memory, and the send() that blocks -----------------------------------

  const bufferMemory = num("buffer.memory");
  const maxBlock = num("max.block.ms");
  const maxRequestSize = num("max.request.size");
  const needsPerBatch = Math.max(batchSize, maxRequestSize);

  if (bufferMemory < needsPerBatch) {
    add({
      id: "KPROD_BUFFER_SMALLER_THAN_BATCH",
      severity: "high",
      lens: "reliability",
      title: `buffer.memory=${bufferMemory} is smaller than a single allocation can need`,
      resource: "buffer.memory",
      line: entry("buffer.memory")?.line,
      detail: `The accumulator allocates max(batch.size, record size), here up to ${needsPerBatch} bytes, out of buffer.memory. An allocation larger than the whole pool cannot ever be satisfied, so it is refused immediately with a hard-limit error instead of blocking, and every record big enough to trigger it fails.`,
      fix: `Raise buffer.memory above max.request.size and batch.size, or lower those. The default pool is 33554432.`,
      evidence: excerptFor(entry("buffer.memory")),
    });
  }

  if (!present("max.block.ms")) {
    add({
      id: "KPROD_MAX_BLOCK_DEFAULT",
      severity: "info",
      lens: "reliability",
      title: "send() can block for 60 seconds before it throws",
      resource: "max.block.ms",
      detail: `send() is asynchronous only while there is buffer space and known metadata. When ${bufferMemory} bytes of buffer.memory is full, or the topic's metadata is not yet fetched, the calling thread blocks for up to max.block.ms, 60000 by default, and then throws TimeoutException. A request thread doing this stalls for a minute in code that reads as non-blocking.`,
      fix: "Set max.block.ms to something a caller can survive, and treat the timeout as backpressure rather than a retryable error.",
    });
  } else if (maxBlock > 60000) {
    add({
      id: "KPROD_MAX_BLOCK_LONG",
      severity: "medium",
      lens: "reliability",
      title: `max.block.ms=${maxBlock} is how long send() may block the calling thread`,
      resource: "max.block.ms",
      line: entry("max.block.ms")?.line,
      detail:
        "This is not a background timeout. When the buffer is full or metadata is missing, the thread that called send() waits here, so on a request-handling thread pool it converts producer backpressure into exhausted threads and a stalled service.",
      fix: "Keep max.block.ms short enough that the caller can shed load, and handle the resulting TimeoutException as backpressure.",
      evidence: excerptFor(entry("max.block.ms")),
    });
  }

  if (present("max.request.size") && numbers.has("max.request.size")) {
    const above = maxRequestSize > 1048576;
    add({
      id: above ? "KPROD_MAX_REQUEST_SIZE_ABOVE_BROKER" : "KPROD_MAX_REQUEST_SIZE_BELOW_DEFAULT",
      severity: above ? "medium" : "info",
      lens: "reliability",
      title: above
        ? `max.request.size=${maxRequestSize} is above the broker's default limit`
        : `max.request.size=${maxRequestSize} rejects large records in the client`,
      resource: "max.request.size",
      line: entry("max.request.size")?.line,
      detail: above
        ? "The broker checks its own message.max.bytes, 1048576 by default, and the topic's max.message.bytes overrides that. Raising only the client turns a local rejection into a RecordTooLargeException from the broker, which arrives in a callback and looks like a client bug. All three limits have to agree, and the consumer side needs max.partition.fetch.bytes raised too or it cannot read what was written."
        : "The producer checks this before sending and throws RecordTooLargeException locally, which at least fails at the call site rather than in a callback. Note that the limit applies to the compressed batch, so it is not a per-record byte count.",
      fix: above
        ? "Raise message.max.bytes on the brokers and max.message.bytes on the topic to match, or split the payload and put the bulk in object storage with a reference on the topic."
        : "Confirm this is the limit you meant. It is compared against the compressed batch, not against one record.",
      evidence: excerptFor(entry("max.request.size")),
    });
  }

  // --- transactions ----------------------------------------------------------

  if (hasTransactions) {
    const txnTimeout = num("transaction.timeout.ms");
    if (txnTimeout > 900000) {
      add({
        id: "KPROD_TXN_TIMEOUT_ABOVE_BROKER_MAX",
        severity: "high",
        lens: "reliability",
        title: `transaction.timeout.ms=${txnTimeout} is above the broker's usual maximum`,
        resource: "transaction.timeout.ms",
        line: entry("transaction.timeout.ms")?.line,
        detail:
          "The broker refuses a transaction timeout larger than its own transaction.max.timeout.ms, which defaults to 900000. initTransactions() fails with InvalidTxnTimeoutException, so this is a startup-time failure that only shows up once the producer talks to a broker rather than while the config is parsed.",
        fix: "Keep transaction.timeout.ms at or under the broker's transaction.max.timeout.ms, or raise that setting on the brokers first.",
        evidence: excerptFor(entry("transaction.timeout.ms")),
      });
    }

    add({
      id: "KPROD_TXN_NOTES",
      severity: "info",
      lens: "reliability",
      title: "transactional.id turns this into a transactional producer",
      resource: "transactional.id",
      line: entry("transactional.id")?.line,
      detail:
        "It implies idempotence, forces acks=all, and requires initTransactions() before the first send. The id has to be stable across restarts and unique per producer instance: two live producers sharing one id fence each other, which is the behaviour that makes zombie writers safe and the mistake that makes a horizontally scaled service fail intermittently. Records still reach the log before the commit, so a consumer left at the default isolation.level sees aborted ones.",
      fix: "Give each instance its own stable id, and set isolation.level=read_committed on the consumers that must not see aborted records.",
    });
  }

  // --- credentials in the file ----------------------------------------------
  //
  // This is a finding about the file, not about Kafka. The value is never
  // echoed: not in the title, not in the evidence, not through an excerpt. A
  // page that prints a password back to prove it found one has copied it into
  // the DOM, the clipboard export and any screenshot of the result.

  for (const e of parsed.entries) {
    if (e.overridden) continue;
    const severity = credentialSeverity(e.key);
    if (severity === undefined) continue;

    if (e.key === "sasl.jaas.config") {
      const inline = /(password|secret)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+?));?\s*$/i.exec(e.value);
      const value = (inline?.[2] ?? inline?.[3] ?? inline?.[4] ?? "").replace(/;$/, "");
      if (!inline || PLACEHOLDER.test(value)) continue;
      add({
        id: "KPROD_CREDENTIAL_IN_FILE",
        severity: "high",
        lens: "security",
        title: "sasl.jaas.config carries an inline password",
        resource: "sasl.jaas.config",
        line: e.line,
        detail:
          "The JAAS string holds the credential in plain text on this line, so it is in the file, in whatever built the file, and in git if the file is committed. Nothing was uploaded and nothing was stored by this page: the value is not shown back to you here either, deliberately.",
        fix: "Reference an external JAAS file with -Djava.security.auth.login.config, or supply the value from a secret store or environment variable at startup. If this file has been committed anywhere, rotate the credential rather than deleting the line.",
        evidence: "sasl.jaas.config = <value withheld>",
      });
      continue;
    }

    if (PLACEHOLDER.test(e.value.trim())) continue;

    add({
      id: "KPROD_CREDENTIAL_IN_FILE",
      severity,
      lens: "security",
      title:
        severity === "low"
          ? `${e.key} is set, which protects public certificates only`
          : `${e.key} is a credential stored in this file`,
      resource: e.key,
      line: e.line,
      detail:
        severity === "low"
          ? "A truststore holds the certificates you trust, all of which are public, so this password guards nothing secret and is conventionally changeit. It is reported for completeness rather than as an exposure."
          : "The value unlocks a private key, so the file is as sensitive as the keystore it points at. Nothing was uploaded and nothing was stored by this page, and the value is deliberately not printed back.",
      fix:
        severity === "low"
          ? "No action needed beyond keeping it out of a public repository."
          : "Inject it at startup from a secret store or an environment variable rather than committing it. If the file is already in git, treat the key as compromised and reissue it.",
      evidence: `${e.key} = <value withheld>`,
    });
  }

  const securityProtocol = raw("security.protocol");
  const hasSaslConfig = present("sasl.jaas.config") || present("sasl.mechanism");
  const mechanism = raw("sasl.mechanism")?.toUpperCase();

  if (hasSaslConfig && (securityProtocol === undefined || securityProtocol === "PLAINTEXT")) {
    add({
      id: "KPROD_SASL_NOT_ENABLED",
      severity: "high",
      lens: "security",
      title:
        securityProtocol === undefined
          ? "sasl.* is set but security.protocol is not, so authentication is not used"
          : "sasl.* is set but security.protocol=PLAINTEXT, so authentication is not used",
      resource: "security.protocol",
      line: entry("security.protocol")?.line,
      detail:
        "security.protocol defaults to PLAINTEXT, and under PLAINTEXT the sasl settings are ignored entirely: the client connects with no authentication. Where the broker's listener requires SASL this fails at connect time with an unhelpful disconnect, and where it does not, the producer writes happily as nobody.",
      fix: "Set security.protocol=SASL_SSL, or SASL_PLAINTEXT only inside a network you already trust.",
    });
  }

  if (securityProtocol === "SASL_PLAINTEXT") {
    add({
      id: "KPROD_SASL_UNENCRYPTED",
      severity: mechanism === "PLAIN" || mechanism === undefined ? "high" : "medium",
      lens: "security",
      title:
        mechanism === "PLAIN" || mechanism === undefined
          ? "SASL_PLAINTEXT with the PLAIN mechanism sends the password in the clear"
          : "SASL_PLAINTEXT authenticates but does not encrypt",
      resource: "security.protocol",
      line: entry("security.protocol")?.line,
      detail:
        mechanism === "PLAIN" || mechanism === undefined
          ? "PLAIN transmits the username and password as-is, and SASL_PLAINTEXT means there is no TLS underneath, so anything on the path reads the credential and every record. sasl.mechanism defaults to GSSAPI, so an unset mechanism with a PlainLoginModule in the JAAS string is its own mismatch worth checking."
          : "SCRAM does not send the password itself, so the credential survives, but the channel is unencrypted and every record and key crosses the network readable.",
      fix: "Use security.protocol=SASL_SSL. Keep SASL_PLAINTEXT only for a local broker you are testing against.",
      evidence: excerptFor(entry("security.protocol")),
    });
  }

  // --- file hygiene ---------------------------------------------------------

  // Grouped once rather than filtered per duplicate, which is the difference
  // between linear and quadratic on a file with many repeated keys.
  const byKey = new Map<string, PropertyEntry[]>();
  for (const e of parsed.entries) {
    const list = byKey.get(e.key);
    if (list) list.push(e);
    else byKey.set(e.key, [e]);
  }

  for (const key of parsed.duplicates.slice(0, REPORT_LIMIT)) {
    const occurrences = byKey.get(key)!;
    const winner = occurrences[occurrences.length - 1]!;
    add({
      id: "KPROD_DUPLICATE_KEY",
      severity: "medium",
      lens: "validity",
      title: `${key} is set ${occurrences.length} times`,
      resource: key,
      line: occurrences[0]!.line,
      detail: `Properties.load keeps the last one and discards the rest with no warning, so the value in force is the one on line ${winner.line}. Two acks lines is the shape a merged config file or a careless append leaves behind, and reviewing the top of the file tells you the wrong answer.`,
      fix: `Keep one ${key} line. If two environments need different values, keep two files rather than two lines.`,
      evidence: isCredentialKey(key)
        ? `${key} appears on lines ${occurrences.map((e) => e.line).join(", ")}`
        : occurrences.map((e) => `line ${e.line}: ${key}=${e.value}`).join("\n"),
    });
  }

  let foreignSeen = 0;
  let unknownSeen = 0;

  for (const e of parsed.effective.values()) {
    const foreign = FOREIGN_KEYS[e.key];
    if (foreign) {
      foreignSeen += 1;
      if (foreignSeen > REPORT_LIMIT) continue;
      add({
        id: "KPROD_NOT_A_PRODUCER_SETTING",
        severity: "medium",
        lens: "validity",
        title: `${e.key} is not a producer setting, so it is ignored`,
        resource: e.key,
        line: e.line,
        detail: `${e.key} is ${foreign}. An unrecognised key does not fail the producer: it logs "The configuration was supplied but isn't a known config" once at WARN and uses the default for whatever you meant to change, which is why this reads as configured and behaves as unconfigured.`,
        fix: `Move ${e.key} to the config it belongs to. Nothing on the producer side reads it.`,
        evidence: excerptFor(e),
      });
      continue;
    }

    if (KNOWN_KEYS.has(e.key)) continue;
    // Vendor and transport families carry keys this table will never hold in
    // full, and they are passed through to the SSL and SASL implementations, so
    // guessing about them would be inventing findings.
    if (/^(ssl|sasl|security|confluent|schema\.registry)\./.test(e.key)) continue;

    unknownSeen += 1;
    if (unknownSeen > REPORT_LIMIT) continue;

    const suggestion = nearestKey(e.key);
    add({
      id: "KPROD_UNKNOWN_SETTING",
      severity: suggestion ? "high" : "low",
      lens: "validity",
      title: suggestion
        ? `${e.key} is not a producer setting. Did you mean ${suggestion}?`
        : `${e.key} is not a recognised producer setting`,
      resource: e.key,
      line: e.line,
      detail: suggestion
        ? `A misspelled key is not an error: it is logged once at WARN and ignored, so ${suggestion} keeps its default and the file looks like it was configured. This is the most common way a durability setting turns out never to have been applied.`
        : "The producer logs unknown keys at WARN and ignores them. That is also how serializer and interceptor implementations receive their own settings, so a deliberate custom key is expected to appear here.",
      fix: suggestion
        ? `Correct the spelling to ${suggestion}, then check the startup log for any remaining "isn't a known config" line.`
        : "Ignore this if the key is read by your own serializer or interceptor. Otherwise remove it, since nothing reads it.",
      evidence: excerptFor(e),
    });
  }

  // Say what was held back, rather than letting the list look complete.
  const truncated =
    Math.max(0, foreignSeen - REPORT_LIMIT) +
    Math.max(0, unknownSeen - REPORT_LIMIT) +
    Math.max(0, parsed.duplicates.length - REPORT_LIMIT);

  if (truncated > 0) {
    add({
      id: "KPROD_MORE_OF_THE_SAME",
      severity: "info",
      lens: "validity",
      title: `${truncated} further key problems of the kinds above were not listed`,
      resource: "file",
      detail:
        "The unknown-key, wrong-config and duplicate-key rules stop after 25 examples each, because a card per line stops being a report. Every other rule ran over the whole file.",
      fix: "Fix the listed ones and run it again to see the rest.",
    });
  }

  // --- verdict --------------------------------------------------------------
  //
  // Validity first: whether the client starts is the question, and a durability
  // opinion about a producer that throws at construction is noise.

  const total = parsed.effective.size;
  const scope =
    " Broker and topic settings are not visible here, so min.insync.replicas, message.max.bytes and transaction.max.timeout.ms are named where they matter rather than checked.";

  if (fatal.length > 0) {
    const first = fatal[0]!;
    return {
      verdict: {
        ok: false,
        title: "This producer will not start",
        detail: `${fatal.length} setting${fatal.length === 1 ? "" : "s"} the client rejects while building the producer, listed first.${
          fatal30.length > 0 ? ` A further ${fatal30.length} fails only on Kafka 3.0 and later.` : ""
        }`,
        line: first.line,
        // The excerpt already carries its own caret, and a finding about a
        // credential deliberately has no excerpt, so there is nothing to show.
        excerpt: first.evidence?.includes("withheld") ? undefined : first.evidence,
      },
      findings,
    };
  }

  if (fatal30.length > 0) {
    const first = fatal30[0]!;
    return {
      verdict: {
        ok: false,
        title: "This producer will not start on Kafka 3.0 or later",
        detail:
          "It starts on a 2.x client. From 3.0 the idempotence default turns on validation that this config fails, so the same file that works today refuses to start after a client upgrade.",
        line: first.line,
        excerpt: first.evidence,
      },
      findings,
    };
  }

  return {
    verdict: {
      ok: true,
      title: `Valid producer config, ${total} setting${total === 1 ? "" : "s"}`,
      detail: `Every value parses and the client will start. What follows is about durability, ordering and throughput.${scope}`,
    },
    findings,
  };
};
