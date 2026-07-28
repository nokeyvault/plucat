// What breaks when you move a Kafka config from one version to another.
//
// This is the question the versioned ConfigDef dataset was built to answer, and
// it is a different question from what the producer and consumer linters ask.
// They read a config against one version's rules. This one reads it against
// two, and reports the difference: the settings that stop existing, the
// defaults that move under a setting you did not write down, and the values
// that stop being accepted.
//
// The hard part is not finding the differences, it is being right about the
// consequence, because Kafka has three of them and they are not interchangeable:
//
//   - **A client ignores an unknown config**, logging
//     `The configuration 'x' was supplied but isn't a known config.` at WARN and
//     carrying on. So a removed producer setting is not a crash, it is the
//     tuning silently reverting to a default. That is worse to diagnose, not
//     better, and it is why these are `high` rather than `critical`.
//   - **A broker also ignores unknown properties**, with the same shape of
//     warning. The exception is ZooKeeper mode, which 4.0 removed outright: that
//     is a broker that does not start, and it is the one genuine `critical` here.
//   - **A topic config is validated and rejected.** `kafka-topics.sh --config`
//     and `AlterConfigs` refuse an unknown key rather than ignoring it, so the
//     same fact is a failed command.
//
// Getting that backwards would make the tool confidently wrong about whether an
// upgrade is safe, which is the only thing anyone comes to it for.
//
// Pure, and takes its datasets as parameters rather than importing them, so the
// page can load only the kinds it needs and the whole thing stays testable
// without a browser. Same arrangement as `manifest-diff.ts`.

import { buildExcerpt, type AnalysisResult, type Finding, type Severity } from "./findings";
import { parseProperties, type PropertyEntry, type PropertiesParseResult } from "./kafka-properties";
import {
  compareVersions,
  minorLine,
  presentIn,
  fieldAt,
  lookup,
  isKnown,
  allNames,
  defaultAt,
  suggestName,
  type ConfigDefSet,
  type StoredSetting,
} from "./kafka-configdef";

export type KafkaConfigKind =
  | "broker"
  | "topic"
  | "producer"
  | "consumer"
  | "streams"
  | "admin"
  | "connect";

export const KIND_LABEL: Record<KafkaConfigKind, string> = {
  broker: "broker (server.properties)",
  topic: "topic config",
  producer: "producer client",
  consumer: "consumer client",
  streams: "Kafka Streams",
  admin: "admin client",
  connect: "Kafka Connect worker",
};

// --- which kind of config is this -----------------------------------------
//
// Signature settings: keys that exist in exactly one kind and are common enough
// to actually appear. Detection matters because the same file pasted as the
// wrong kind reports every line as unknown, which is a wall of false positives.
//
// Ordered most to least decisive. `group.id` is deliberately absent: it is a
// consumer setting, a Connect worker setting and a Streams-adjacent one, so it
// decides nothing.
const SIGNATURES: Array<{ kind: KafkaConfigKind; keys: string[] }> = [
  { kind: "streams", keys: ["application.id", "num.stream.threads", "processing.guarantee"] },
  { kind: "broker", keys: ["process.roles", "node.id", "log.dirs", "broker.id", "controller.quorum.voters", "zookeeper.connect", "listeners"] },
  { kind: "connect", keys: ["config.storage.topic", "offset.storage.topic", "status.storage.topic", "plugin.path", "key.converter"] },
  { kind: "producer", keys: ["key.serializer", "value.serializer", "acks", "linger.ms", "batch.size", "buffer.memory", "enable.idempotence"] },
  { kind: "consumer", keys: ["key.deserializer", "value.deserializer", "max.poll.records", "auto.offset.reset", "enable.auto.commit", "max.poll.interval.ms"] },
  { kind: "topic", keys: ["cleanup.policy", "min.insync.replicas", "retention.ms", "segment.bytes", "max.message.bytes"] },
];

export interface KindDetection {
  kind: KafkaConfigKind;
  /** `certain` when a key unique to that kind appeared, `likely` on a weaker
   *  signal, `unknown` when nothing matched and the fallback was used. */
  confidence: "certain" | "likely" | "unknown";
  /** The keys that decided it, so the page can say why rather than asserting. */
  matched: string[];
}

/**
 * Guesses the kind from the keys present. Never throws, and always returns
 * something, because the caller has to analyse against *some* kind: the
 * confidence field is how the page tells the visitor it is a guess and offers
 * the override.
 */
export function detectConfigKind(parsed: PropertiesParseResult): KindDetection {
  let best: KindDetection = { kind: "broker", confidence: "unknown", matched: [] };
  let bestScore = 0;

  for (const { kind, keys } of SIGNATURES) {
    const matched = keys.filter((k) => parsed.effective.has(k));
    if (matched.length === 0) continue;
    // A key from the front of the list is more decisive than one from the back,
    // so weight by position as well as count.
    const score = matched.reduce((sum, k) => sum + (keys.length - keys.indexOf(k)), 0);
    if (score > bestScore) {
      bestScore = score;
      best = {
        kind,
        confidence: matched.length >= 2 || keys.indexOf(matched[0]) < 3 ? "certain" : "likely",
        matched,
      };
    }
  }
  return best;
}

// --- credentials ----------------------------------------------------------
//
// The same stance as the producer linter: a finding may name the key, never the
// value. This page exists to be safe to paste a real config into, and a config
// with SASL in it is the case people most need checked.
const CREDENTIAL_NAME =
  /(^|\.)(password|passwd|secret|credentials?|key)(\.|$)|\.password$|secret$|jaas\.config$/i;

const isCredentialKey = (key: string): boolean => CREDENTIAL_NAME.test(key);

// --- valid values ---------------------------------------------------------

/**
 * Reads an enumerated `Valid Values` string into its members, or null when it is
 * not an enumeration.
 *
 * Deliberately refuses anything it cannot read exactly. `[1,...,9] or -1` and
 * `[0,...]` are ranges, and treating the literal `...` as a permitted value
 * would reject every real number. `non-null string` is a constraint with no
 * members. Returning null in those cases means the value check simply does not
 * run, which is the house rule: a rule that cannot be sure stays silent.
 */
export function parseEnumValues(
  validValues: string | null
): { members: string[]; caseInsensitive: boolean } | null {
  if (!validValues) return null;
  let text = validValues.trim();
  let caseInsensitive = false;

  const marker = /^\(case insensitive\)\s*/i.exec(text);
  if (marker) {
    caseInsensitive = true;
    text = text.slice(marker[0].length).trim();
  }

  if (!text.startsWith("[") || !text.endsWith("]")) return null;
  const inner = text.slice(1, -1);
  // A range, not a set.
  if (inner.includes("...")) return null;
  const members = inner.split(",").map((m) => m.trim());
  if (members.length === 0 || members.some((m) => m.length === 0)) return null;
  return { members, caseInsensitive };
}

/** Whether a configured value satisfies an enumerated constraint. A `list`
 *  typed setting holds several members, each of which must be permitted. */
export function valueAllowed(
  configured: string,
  enumeration: { members: string[]; caseInsensitive: boolean },
  type: string | null
): boolean {
  const norm = (s: string) => (enumeration.caseInsensitive ? s.toLowerCase() : s);
  const permitted = new Set(enumeration.members.map(norm));
  const parts = type === "list" ? configured.split(",") : [configured];
  return parts.every((part) => {
    const value = part.trim();
    // An empty list is not a disallowed value, it is an empty list.
    if (value === "" && type === "list") return true;
    return permitted.has(norm(value));
  });
}

// --- ZooKeeper mode, the one thing that stops a broker booting -------------
//
// 4.0 is KRaft only. Every one of these is gone, and a broker configured for
// ZooKeeper does not start on it: this is a migration, not a config tidy-up.
// Listed explicitly rather than inferred from the `zookeeper.` prefix because
// the two that matter most do not carry it.
const ZOOKEEPER_MODE_KEYS = new Set([
  "zookeeper.connect",
  "broker.id.generation.enable",
  "inter.broker.protocol.version",
  "zookeeper.connection.timeout.ms",
  "zookeeper.session.timeout.ms",
  "zookeeper.set.acl",
  "zookeeper.max.in.flight.requests",
]);

const KRAFT_KEYS = ["process.roles", "node.id", "controller.quorum.voters", "controller.quorum.bootstrap.servers"];

// --- the analysis ---------------------------------------------------------

export interface UpgradeRequest {
  src: string;
  /** The version currently running. */
  from: string;
  /** The version being upgraded to. */
  to: string;
  kind: KafkaConfigKind;
  /** The dataset for `kind`. */
  set: ConfigDefSet;
  /** Other kinds, so an unrecognised key can be identified as belonging to a
   *  different config file rather than reported as a typo. Optional: the check
   *  degrades to a typo suggestion without it. */
  others?: Array<[KafkaConfigKind, ConfigDefSet]>;
  /** How the kind was arrived at, reported in the verdict so a guess reads as
   *  a guess. */
  detection?: KindDetection;
}

/**
 * A per-line rule family stops after this many findings. A 50000-line paste
 * would otherwise produce a card per line, each carrying an excerpt, and
 * buildExcerpt splits the source once per call, so both the analysis and the
 * page go quadratic. The same cap and the same reasoning as the producer linter.
 */
const REPORT_LIMIT = 25;

export function analyzeKafkaConfigUpgrade(req: UpgradeRequest): AnalysisResult {
  const { src, kind, set, others = [] } = req;
  const from = minorLine(req.from);
  const to = minorLine(req.to);
  const parsed = parseProperties(src);

  // buildExcerpt splits on "\n" while the parser also accepts a bare "\r", so
  // an old Mac-style file would draw the caret on the wrong line.
  const excerptSrc = src.replace(/\r\n?/g, "\n");
  const physicalLines = excerptSrc.split("\n");

  const excerptFor = (e: PropertyEntry | undefined): string | undefined => {
    if (!e) return undefined;
    // The excerpt is the input verbatim, so a caret pointing at a password
    // prints the password. Context 0 as well: the neighbouring line is an
    // unrelated property and might itself be the sasl.jaas.config.
    if (isCredentialKey(e.key)) return undefined;
    const physical = physicalLines[e.line - 1] ?? "";
    const column = e.valueColumn <= physical.length ? e.valueColumn : undefined;
    return buildExcerpt(excerptSrc, e.line, column, 0);
  };

  const findings: Finding[] = [];
  const counts = { removed: 0, unknown: 0, defaults: 0, invalid: 0 };
  const label = KIND_LABEL[kind];

  // There is deliberately no helper here for printing a configured value.
  //
  // An earlier version had one that redacted by key name, and it was both
  // unreachable and the weaker design. Redaction by key name cannot work in
  // general: a password pasted into the wrong key has an innocent name. So no
  // finding's title, detail or fix echoes a configured value at all, which makes
  // the invariant absolute and testable in one line, and it is those three
  // strings that a summary and the markdown export carry out of the page.
  //
  // The excerpt is the single place input is echoed, and it is suppressed
  // entirely for a credential-shaped key.
  const entries = [...parsed.effective.values()];

  // --- nothing to do cases -------------------------------------------------

  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          parsed.commentLines.length > 0
            ? "Every line is a comment or blank, so there is no setting to compare between versions."
            : "Paste a Kafka .properties config to compare it between two versions.",
      },
      findings: [],
    };
  }

  const sameVersion = compareVersions(from, to) === 0;
  const downgrade = compareVersions(from, to) > 0;

  // --- the BOM, which the parser reports and nothing else would -------------

  if (parsed.hadBom) {
    findings.push({
      id: "KAFKA_CFG_BOM",
      severity: "high",
      lens: "validity",
      title: "The file starts with a UTF-8 byte order mark",
      resource: "line 1",
      line: 1,
      detail:
        "Java loads a .properties file as ISO-8859-1, so the byte order mark becomes three characters glued to the front of the first key. That first setting is not the one the client reads, and there is no error anywhere.",
      fix: "Save the file as UTF-8 without a byte order mark. Every check below was run against the config with the mark stripped, so it reflects what you meant rather than what the file says.",
    });
  }

  // --- per setting ---------------------------------------------------------

  for (const e of entries) {
    const key = e.key;
    const entry: StoredSetting | null = lookup(set, key);

    // 1. Not a setting of this kind in any version in the dataset.
    if (!entry) {
      if (counts.unknown >= REPORT_LIMIT) continue;
      counts.unknown += 1;

      const elsewhere = others
        .filter(([, other]) => isKnown(other, key))
        .map(([otherKind]) => otherKind);

      if (elsewhere.length > 0) {
        const names = elsewhere.map((k) => KIND_LABEL[k]).join(", ");
        findings.push({
          id: "KAFKA_CFG_WRONG_KIND",
          severity: "high",
          lens: "validity",
          title: `${key} is not a ${label} setting, it belongs to the ${names} config`,
          resource: key,
          line: e.line,
          detail:
            "A client ignores a config it does not recognise, logging one WARN line and carrying on, so this setting is not doing anything where it is. Nothing fails and nothing reports it beyond that line.",
          fix: `Move ${key} to the ${names} configuration, or remove it here if it was copied in by mistake.`,
          evidence: excerptFor(e),
        });
        continue;
      }

      const suggestion = suggestName(set, key);
      findings.push({
        id: "KAFKA_CFG_UNKNOWN",
        severity: suggestion ? "high" : "medium",
        lens: "validity",
        title: suggestion
          ? `${key} is not a known ${label} setting, did you mean ${suggestion}`
          : `${key} is not a known ${label} setting in any version from ${set.meta.versions[0]} to ${set.meta.versions[set.meta.versions.length - 1]}`,
        resource: key,
        line: e.line,
        detail: suggestion
          ? "An unrecognised config is ignored with a single WARN line, so a misspelled setting reads as a setting that had no effect. The intended value is simply not applied."
          : "This is not in Kafka's own ConfigDef for this kind of config, in any version covered here. It may belong to a client library, an interceptor, a metrics reporter or a Connect plugin, all of which read their own keys from the same file, in which case it is fine and this tool cannot see it.",
        fix: suggestion
          ? `Correct it to ${suggestion}, or remove the line if it is not needed.`
          : "Check it against whichever component reads it. If nothing does, remove it: an ignored line reads as configuration that is in force.",
        evidence: excerptFor(e),
      });
      continue;
    }

    const inFrom = presentIn(entry, from);
    const inTo = presentIn(entry, to);

    // 2. Exists now, gone in the target. The headline finding.
    if (inFrom && !inTo) {
      counts.removed += 1;
      const zkMode = kind === "broker" && ZOOKEEPER_MODE_KEYS.has(key);
      const hasKraft = KRAFT_KEYS.some((k) => parsed.effective.has(k));

      // The version test is unreachable as false today and is kept on purpose.
      // Every key in ZOOKEEPER_MODE_KEYS has `until: "3.9"`, so reaching here at
      // all already means the target is 4.0 or later. It stays because the
      // message it guards claims something specific, that the target is KRaft
      // only, and if Kafka ever retires one of these keys in an earlier release
      // the guard is what stops that claim being made about the wrong version.
      // Mutation testing flags this as an equivalent mutant, which is correct.
      if (zkMode && compareVersions(to, "4.0") >= 0) {
        findings.push({
          id: "KAFKA_CFG_ZOOKEEPER_MODE",
          severity: "critical",
          lens: "validity",
          title: `${key} configures ZooKeeper mode, which does not exist in ${to}`,
          resource: key,
          line: e.line,
          detail: `Kafka ${to} is KRaft only. This is not a setting that stopped being read, it is a mode that was removed, so the broker does not start rather than starting with a warning.${
            hasKraft
              ? " This config already carries KRaft settings, so it may be mid-migration."
              : " Nothing in this config sets process.roles, node.id or a controller quorum, so there is no KRaft configuration to fall back to."
          }`,
          fix: hasKraft
            ? `Remove ${key} once the migration to KRaft is complete. Both cannot be present on ${to}.`
            : "Migrate to KRaft before upgrading: set process.roles and node.id, provide a controller quorum, and format the storage directory with kafka-storage.sh. Kafka's own ZooKeeper to KRaft migration guide is the reference, and 3.9 is the last version that can run either mode.",
          evidence: excerptFor(e),
        });
        continue;
      }

      // The consequence differs by kind, and this is the whole reason the tool
      // is worth a page.
      const rejected = kind === "topic";
      findings.push({
        id: "KAFKA_CFG_REMOVED",
        severity: rejected ? "critical" : "high",
        lens: "validity",
        title: `${key} was removed in ${entry.until === null ? to : nextAfter(set, entry.until)}, so it does nothing in ${to}`,
        resource: key,
        line: e.line,
        detail: rejected
          ? `A topic config is validated rather than ignored: kafka-topics.sh --config and AlterConfigs refuse a key they do not know, so this is a command that fails rather than a setting quietly dropped. It was last valid in ${entry.until}.`
          : `An unrecognised config is not an error here. The client logs "The configuration '${key}' was supplied but isn't a known config." at WARN and starts normally, so whatever this was tuning reverts to the built-in behaviour with no failure to notice. It was last present in ${entry.until}.`,
        fix: `Remove ${key} before upgrading to ${to}, and check whether whatever it was set for now needs a different setting. Leaving it in place is not harmless: it reads as configuration that is in force.`,
        evidence: excerptFor(e),
      });
      continue;
    }

    // 3. In the file, but does not exist on the version being run. The setting
    // is being ignored right now, which people do not expect from a config they
    // copied from current documentation.
    if (!inFrom && inTo) {
      findings.push({
        id: "KAFKA_CFG_NOT_YET",
        severity: "medium",
        lens: "validity",
        title: `${key} does not exist in ${from}, it arrived in ${entry.since}`,
        resource: key,
        line: e.line,
        detail: `This line is being ignored on the version you are running now, with one WARN line, and starts taking effect after the upgrade to ${to}. That is a behaviour change caused by the upgrade even though the config did not change.`,
        // The configured value is not echoed here either: it is arbitrary
        // input, and the excerpt below already shows the line whenever the key
        // is not credential-shaped.
        fix: `Decide what value you want it to have on ${to} rather than discovering the effect at upgrade time.`,
        evidence: excerptFor(e),
      });
      continue;
    }

    if (!inFrom && !inTo) {
      findings.push({
        id: "KAFKA_CFG_ABSENT_BOTH",
        severity: "medium",
        lens: "validity",
        title: `${key} exists in neither ${from} nor ${to}`,
        resource: key,
        line: e.line,
        detail: `Kafka's ConfigDef carries this setting${entry.until ? ` up to ${entry.until}` : ""}${
          entry.since ? `, from ${entry.since}` : ""
        }, and neither version selected here is inside that range. It is ignored on both, so the upgrade does not change anything about it.`,
        fix: "Remove the line, or pick the versions you actually run if these were selected by mistake.",
        evidence: excerptFor(e),
      });
      continue;
    }

    // Present in both. Now the quieter changes.

    // 4. A value that stops being accepted. ConfigDef validates against its
    // Validator and throws ConfigException, so this one really is fatal.
    const enumeration = parseEnumValues(fieldAt(entry, "validValues", to));
    const type = fieldAt(entry, "type", to);
    const configured = e.value.trim();
    if (enumeration && configured !== "" && !valueAllowed(configured, enumeration, type)) {
      counts.invalid += 1;
      const allowedNow = parseEnumValues(fieldAt(entry, "validValues", from));
      const wasAllowed = allowedNow ? valueAllowed(configured, allowedNow, type) : true;
      findings.push({
        id: "KAFKA_CFG_VALUE_INVALID",
        severity: "critical",
        lens: "validity",
        // The value is deliberately not echoed. An unpermitted value is by
        // definition not one of Kafka's own tokens, so it is arbitrary input,
        // and this is the one finding whose whole subject is a value somebody
        // got wrong. A config with a password pasted into the wrong key is
        // exactly the mistake that would print it. The permitted set is the
        // useful half anyway, and the excerpt already shows the line for any
        // key that is not credential-shaped.
        title: `${key} is not set to a permitted value for ${to}`,
        resource: key,
        line: e.line,
        detail: `${to} accepts ${enumeration.members.join(", ")}. ConfigDef validates this one rather than ignoring it, so it throws a ConfigException at startup.${
          wasAllowed ? ` It is accepted on ${from}, so the upgrade is what breaks it.` : ""
        }`,
        fix: `Change ${key} to one of ${enumeration.members.join(", ")} before upgrading.`,
        evidence: excerptFor(e),
      });
      continue;
    }

    // 5. The type changed under it. Rare and worth shouting about.
    const typeFrom = fieldAt(entry, "type", from);
    if (typeFrom && type && typeFrom !== type) {
      findings.push({
        id: "KAFKA_CFG_TYPE_CHANGED",
        severity: "high",
        lens: "validity",
        title: `${key} changed type from ${typeFrom} to ${type}`,
        resource: key,
        line: e.line,
        detail: "A type change means the value is parsed differently, and a value that parsed before can be rejected afterwards.",
        fix: `Check that the value on this line is still valid as a ${type}.`,
        evidence: excerptFor(e),
      });
    }

    // 6. Deprecated and still present.
    if (entry.deprecated) {
      findings.push({
        id: "KAFKA_CFG_DEPRECATED",
        severity: "medium",
        lens: "reliability",
        title: entry.removalAnnounced
          ? `${key} is deprecated and the documentation says it will be removed in ${entry.removalAnnounced}`
          : `${key} is deprecated`,
        resource: key,
        line: e.line,
        detail: entry.removalAnnounced
          ? `It still works in ${to}. The removal is announced rather than done, so this is planned work rather than a blocker, and it is much cheaper to handle now than during the upgrade that removes it.`
          : `It still works in ${to}, and Kafka's own documentation for it says it is deprecated.`,
        fix: `Plan to remove ${key}. Read its entry in the Kafka documentation for what replaces it.`,
        evidence: excerptFor(e),
      });
    }

    // 7. Set to exactly what the target defaults to.
    const targetDefault = defaultAt(entry, to);
    if (targetDefault.value !== null && targetDefault.value === configured) {
      const fromDefault = defaultAt(entry, from);
      const movedToMatch = fromDefault.value !== configured;
      findings.push({
        id: "KAFKA_CFG_REDUNDANT",
        severity: "info",
        lens: "validity",
        title: `${key} is already the default in ${to}`,
        resource: key,
        line: e.line,
        detail: movedToMatch
          ? `The default moved from ${fromDefault.value ?? "no value"} to match the value on this line, so it stops having any effect after the upgrade. It is not a problem, it is one fewer thing to maintain.`
          : "This line restates the default, so it changes nothing. Keeping it is a reasonable way to pin a value against a future default change, which is the argument for leaving it.",
        fix: "Leave it if you are pinning the value deliberately, or remove it to shorten the config.",
      });
    }
  }

  // --- defaults that move under settings the config does not mention ---------
  //
  // This is the half people miss. A config that says nothing about `acks` gets
  // `1` on 2.8 and `all` on 3.0, and nothing in the file changed.

  // Also an equivalent guard rather than a behavioural one: with the same
  // version on both sides every default compares equal and the loop below emits
  // nothing. It is a short-circuit over 365 settings, kept for that reason.
  if (!sameVersion) {
    const moved: Array<{ name: string; before: string | null; after: string | null; importance: string | null }> = [];
    for (const name of allNames(set)) {
      if (parsed.effective.has(name)) continue; // explicitly set, so the default is irrelevant
      const entry = set.settings[name];
      if (!presentIn(entry, from) || !presentIn(entry, to)) continue;
      const before = defaultAt(entry, from);
      const after = defaultAt(entry, to);
      if (before.value === after.value) continue;
      // The more important of the two versions, not the target's. Kafka
      // relabelled `acks` from high to low importance in 3.0, on the reasoning
      // that idempotence now handles it, and taking the target's word for it
      // would rank the 1-to-all default change as medium. That change is one of
      // the most consequential in Kafka's history. A default matters if the
      // setting was important in either era.
      const importanceFrom = fieldAt(entry, "importance", from);
      const importanceTo = fieldAt(entry, "importance", to);
      moved.push({
        name,
        before: before.value,
        after: after.value,
        importance: moreImportant(importanceFrom, importanceTo),
      });
    }

    // Highest importance first: a default change on a `high` importance setting
    // is the one worth reading, and there can be a lot of these.
    const rank = (i: string | null) => (i === "high" ? 0 : i === "medium" ? 1 : 2);
    moved.sort((a, b) => rank(a.importance) - rank(b.importance) || a.name.localeCompare(b.name));
    counts.defaults = moved.length;

    for (const m of moved.slice(0, REPORT_LIMIT)) {
      findings.push({
        id: "KAFKA_CFG_DEFAULT_MOVED",
        severity: m.importance === "high" ? "high" : "medium",
        lens: "reliability",
        title: `${m.name} is not set, and its default changes from ${m.before ?? "no value"} to ${m.after ?? "no value"} in ${to}`,
        resource: m.name,
        detail: `Nothing in this config mentions ${m.name}, so it takes the default, and the default is different on the two versions. The behaviour changes at upgrade with no change to the file, which is why this class of problem is hard to see in a diff.`,
        fix: `If the ${from} behaviour is what you want, set ${m.name}=${m.before ?? ""} explicitly before upgrading. If the new default is what you want, no action is needed, but knowing about it beats finding out.`,
      });
    }

    if (moved.length > REPORT_LIMIT) {
      findings.push({
        id: "KAFKA_CFG_DEFAULT_MOVED_MORE",
        severity: "info",
        lens: "reliability",
        title: `${moved.length - REPORT_LIMIT} further default changes are not listed`,
        resource: `${from} to ${to}`,
        detail: `${moved.length} settings this config does not mention have a different default in ${to}. The ${REPORT_LIMIT} listed above are the ones Kafka marks most important; the rest are low importance.`,
        fix: "Set the ones that matter to you explicitly, which pins them against this and any future default change.",
      });
    }
  }

  // --- the verdict ---------------------------------------------------------

  const blocking = findings.filter((f) => f.severity === "critical").length;
  const serious = findings.filter((f) => f.severity === "high").length;
  const detected = req.detection;
  const kindNote =
    detected && detected.confidence !== "certain"
      ? ` Read as a ${label} config, which was a guess${
          detected.matched.length ? ` from ${detected.matched.join(", ")}` : " with nothing to go on"
        }: change the selector if that is wrong.`
      : "";

  const range = sameVersion
    ? `on ${to}`
    : downgrade
      ? `moving back from ${from} to ${to}`
      : `upgrading from ${from} to ${to}`;

  let title: string;
  let detail: string;
  if (blocking > 0) {
    title = `${blocking} blocking change${blocking === 1 ? "" : "s"} ${range}`;
    detail = `${blocking} setting${blocking === 1 ? "" : "s"} here will stop ${
      kind === "topic" ? "the command being accepted" : "this starting"
    } on ${to}.${kindNote}`;
  } else if (serious > 0) {
    // The direction is named here as well as in the clean and blocking cases. A
    // downgrade reports the same findings for the opposite reason, and a report
    // that does not say which way it read the two versions is ambiguous exactly
    // when somebody has them the wrong way round.
    title = downgrade
      ? `Runs on ${to} going back, with ${serious} silent change${serious === 1 ? "" : "s"}`
      : `Starts on ${to}, with ${serious} silent change${serious === 1 ? "" : "s"}`;
    detail = `Read as ${range}. Nothing here prevents startup. ${serious} setting${serious === 1 ? " is" : "s are"} ignored or behave differently on ${to}, which is the harder kind to notice because there is no error.${kindNote}`;
  } else if (findings.length > 0) {
    title = `No blocking changes ${range}`;
    detail = `Every setting here exists on both versions and keeps its value. What is left is worth reading rather than acting on.${kindNote}`;
  } else if (sameVersion) {
    title = `Nothing to compare`;
    detail = `The two versions are the same, so there is no upgrade to check. Every setting here is valid on ${to}.${kindNote}`;
  } else {
    title = `Clean ${range}`;
    detail = `Every setting in this config exists on both versions with the same type and default, and no default this config leaves unset moves between them.${kindNote}`;
  }

  return {
    verdict: { ok: blocking === 0 && serious === 0, title, detail },
    findings,
  };
}

const IMPORTANCE_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** The higher of two ConfigDef importance labels, treating an unknown label as
 *  the lowest so it can never inflate a severity. */
function moreImportant(a: string | null, b: string | null): string | null {
  const rank = (v: string | null) => (v && v in IMPORTANCE_RANK ? IMPORTANCE_RANK[v] : 99);
  if (rank(a) === 99 && rank(b) === 99) return a ?? b;
  return rank(a) <= rank(b) ? a : b;
}

/** The dataset version immediately after `version`, which is the release the
 *  setting was actually absent from. `until` is the last version that had it. */
function nextAfter(set: ConfigDefSet, version: string): string {
  const i = set.meta.versions.indexOf(version);
  return i >= 0 && i + 1 < set.meta.versions.length ? set.meta.versions[i + 1] : version;
}
