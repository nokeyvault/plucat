// Kafka topic names. Four hard rules, and one that is not a rule at all and is
// the reason this page exists.
//
// The hard part is not the alphabet. It is that the two most common separators,
// "." and "_", are both legal and are the same character as far as Kafka's
// metrics are concerned: a metric name uses "." as its own hierarchy separator,
// so Kafka replaces "." with "_" when it puts a topic name into one. `my.topic`
// and `my_topic` therefore report one set of metrics between them, summed, with
// no way to tell afterwards which topic the bytes came from. kafka-topics.sh
// warns about it on every create and the warning scrolls past. Nothing else
// ever mentions it again.
//
// The second thing nobody guesses is 249. Not 255, not 256: 249, because the
// name is not only a name. Every partition becomes a directory called
// <topic>-<partition> under log.dirs, and a single path component stops at 255
// bytes on ext4, xfs and NTFS alike.
//
// Everything here is decidable from pasted text, which is the whole reason it is
// worth a tool: a broker will tell you the name is illegal, and it will not tell
// you the name is a bad idea.
//
// Nothing in this file builds markup. Every user-derived string leaves as text
// on a Finding and is rendered through textContent by findings.ts.

import type { AnalysisResult, Finding } from "./findings";

// ---------------------------------------------------------------------------
// The rules themselves
// ---------------------------------------------------------------------------

/**
 * org.apache.kafka.common.internals.Topic.MAX_NAME_LENGTH.
 *
 * 249 and not 255, which is the number everyone reaches for. The name becomes a
 * directory name, so the ceiling is the filesystem's limit on one path
 * component, and Kafka keeps headroom under it for the "-<partition>" the
 * directory name adds and for the suffixes it renames a log directory with.
 */
export const MAX_TOPIC_NAME_LENGTH = 249;

/** The limit the 249 is derived from, named so the arithmetic can be checked. */
const PATH_COMPONENT_LIMIT = 255;

/**
 * Kafka Streams builds an internal topic as
 * <application.id>-<name>-changelog or <application.id>-<name>-repartition.
 * The longer suffix is the one worth measuring against, since a name that fits
 * with it fits with both.
 */
const STREAMS_SUFFIX = "-repartition";

/**
 * Reporting thresholds, not Kafka numbers, and separated out so they read as
 * the judgement calls they are.
 *
 * An application.id is conventionally a service name and an environment, which
 * is comfortably under 64 characters, so a topic name that leaves less than
 * that for one is where the arithmetic starts being worth printing. And when
 * the application.id is known, 24 characters of remaining room is less than one
 * auto-generated store name (`KSTREAM-AGGREGATE-STATE-STORE-0000000012` is 40),
 * so that is the point at which the headroom is worth saying out loud.
 */
const STREAMS_APPID_BUDGET_NOTE = 64;
const STREAMS_NEAR_LIMIT = 24;

/**
 * The topics Kafka keeps for itself. A Map rather than an object literal on
 * purpose: every key here starts with "__" and `({})["__proto__"]` is truthy,
 * so an object lookup would report a topic named __proto__ as reserved and hand
 * Object.prototype back as its description.
 */
const RESERVED_INTERNAL = new Map<string, string>([
  [
    "__consumer_offsets",
    "This is where every consumer group's committed offsets live. Topic.isInternal returns true for it, so a pattern subscription skips it unless the consumer sets exclude.internal.topics=false, and kafka-topics.sh refuses to delete it.",
  ],
  [
    "__transaction_state",
    "This is the transaction coordinator's own log: the state of every open and completed transaction, which is what makes exactly-once work. Topic.isInternal returns true for it as well.",
  ],
  [
    "__cluster_metadata",
    "On a KRaft cluster this is the metadata log itself, the replicated record of every topic, partition and broker in the cluster. It is the one topic the cluster cannot be told about, because it is how the cluster is told about everything else.",
  ],
]);

/** 1-based code point position in the name, and why it is wrong. */
interface Violation {
  /** Stable id. The first violation supplies the finding id. */
  id: string;
  /** 1-based code point position, or 0 when the whole name is the problem. */
  position: number;
  message: string;
}

export interface TopicNameCheck {
  violations: Violation[];
  /** Faults past the cap, counted so the report can say how many are unlisted. */
  hidden: number;
}

/**
 * Faults reported per name. A 100,000 character name of nothing but slashes has
 * 100,000 faults and listing them helps nobody, so the tail is counted instead.
 */
const VIOLATION_CAP = 12;

/** Kafka's alphabet, character by character rather than as a regex, so each
 *  rejected character can be described specifically. Note what IS allowed and
 *  surprises people: uppercase. `Orders` and `orders` are two legal, separate
 *  topics. */
const isLegalChar = (c: string): boolean =>
  (c >= "a" && c <= "z") ||
  (c >= "A" && c <= "Z") ||
  (c >= "0" && c <= "9") ||
  c === "." ||
  c === "_" ||
  c === "-";

const codePointLabel = (c: string): string =>
  `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * Why this particular character is rejected. The generic message is true for
 * all of them and useless for most of them: a space and a slash arrive for
 * different reasons and are fixed differently, and a character above U+007F
 * usually means the name was typed somewhere that autocorrected it.
 */
const describeChar = (c: string): { id: string; message: string } => {
  const code = c.codePointAt(0) ?? 0;

  if (c === "/") {
    return {
      id: "KAFKA_TOPIC_SLASH",
      message:
        'a "/", and the name becomes a directory name under log.dirs, so a path separator can never be part of one',
    };
  }
  if (c === " ") {
    return {
      id: "KAFKA_TOPIC_WHITESPACE",
      message: "a space, which is rejected and which a copy and paste hides completely",
    };
  }
  if (c === "\t") {
    return {
      id: "KAFKA_TOPIC_WHITESPACE",
      message: "a tab, which is rejected and which a copy and paste hides completely",
    };
  }
  if (code < 0x20 || code === 0x7f) {
    return {
      id: "KAFKA_TOPIC_CONTROL_CHAR",
      message: `a control character, ${codePointLabel(c)}, inside the name. A trailing carriage return from a CRLF file is stripped before this check, so this one is inside the name rather than at the end of the line`,
    };
  }
  if (c === ":") {
    return {
      id: "KAFKA_TOPIC_COLON",
      message:
        'a ":", which is the separator in the topic:partition:offset arguments the Kafka tools take, and is not in the alphabet',
    };
  }
  if (c === ",") {
    return {
      id: "KAFKA_TOPIC_COMMA",
      message:
        'a ",", which is how a list of topics is written and never part of one name',
    };
  }
  if (c === "*" || c === "?") {
    return {
      id: "KAFKA_TOPIC_WILDCARD",
      message: `a "${c}", which belongs in a subscription pattern or an ACL and not in the name of a topic that has to exist`,
    };
  }
  if (code > 0x7f) {
    return {
      id: "KAFKA_TOPIC_NON_ASCII",
      message: `"${c}" is ${codePointLabel(c)}, outside ASCII. Kafka's alphabet is ASCII letters and digits only, so a name that reads correctly in a terminal is still refused`,
    };
  }
  return {
    id: "KAFKA_TOPIC_INVALID_CHAR",
    message: `"${c}" is not in the alphabet, which is ASCII letters, digits, ".", "_" and "-"`,
  };
};

/**
 * Every reason `name` is not a legal topic name, each with the exact position.
 *
 * All of them are collected rather than stopping at the first, because the usual
 * paste has two problems at once, a slash and a colon out of a URL, and fixing
 * one at a time is two round trips. Iterated by code point rather than by UTF-16
 * unit so an emoji is reported once, as one character, with its code point.
 */
export const checkKafkaTopicName = (name: string): TopicNameCheck => {
  if (name === "") {
    return {
      violations: [
        {
          id: "KAFKA_TOPIC_EMPTY",
          position: 0,
          message: "the name is empty, which Kafka rejects before it checks anything else",
        },
      ],
      hidden: 0,
    };
  }

  const violations: Violation[] = [];
  let hidden = 0;
  const push = (v: Violation) => {
    if (violations.length < VIOLATION_CAP) violations.push(v);
    else hidden += 1;
  };

  // Rejected by name, not by character: both are legal under the alphabet and
  // both are directory references, which is what the name is about to become.
  if (name === "." || name === "..") {
    push({
      id: "KAFKA_TOPIC_DOT_NAME",
      position: 0,
      message: `"${name}" is a directory reference rather than a name, and the log directory would be "${name}-0". Kafka refuses these two by name`,
    });
  }

  if (name.length > MAX_TOPIC_NAME_LENGTH) {
    push({
      id: "KAFKA_TOPIC_TOO_LONG",
      // The first character past the limit is a real position and is the one to
      // cut at, which is more use than pointing at character 1.
      position: MAX_TOPIC_NAME_LENGTH + 1,
      message: `${name.length} characters, and a topic name stops at ${MAX_TOPIC_NAME_LENGTH}`,
    });
  }

  Array.from(name).forEach((c, index) => {
    if (isLegalChar(c)) return;
    const { id, message } = describeChar(c);
    push({ id, position: index + 1, message });
  });

  return { violations: violations.sort((a, b) => a.position - b.position), hidden };
};

/**
 * The name Kafka reports this topic's metrics under.
 *
 * One line, and it is the whole reason two legal names can be the same name.
 * A metric name is a dotted hierarchy, so a "." inside a topic name would split
 * it, and Kafka replaces it with "_".
 */
export const kafkaMetricName = (name: string): string => name.replace(/\./g, "_");

const hasCollisionChars = (name: string): boolean =>
  name.includes(".") || name.includes("_");

/**
 * The name with a caret under each offending character, the way a compiler
 * prints one. Long names drop the caret art, since a caret 180 columns along is
 * unreadable, and give the positions in words instead.
 */
const pointerBlock = (name: string, check: TopicNameCheck): string => {
  const chars = Array.from(name);
  const wide = chars.length > 72;
  const out: string[] = [wide ? `${chars.slice(0, 69).join("")}...` : name];

  for (const v of check.violations) {
    if (!wide && v.position > 0 && v.position <= chars.length) {
      out.push(`${" ".repeat(v.position - 1)}^ position ${v.position}: ${v.message}`);
    } else if (v.position > 0) {
      out.push(`position ${v.position}: ${v.message}`);
    } else {
      out.push(v.message);
    }
  }
  if (check.hidden > 0) {
    out.push(`and ${check.hidden} more of the same kind, not listed`);
  }
  return out.join("\n");
};

// ---------------------------------------------------------------------------
// Reading the input
// ---------------------------------------------------------------------------

interface Entry {
  /** The value as pasted, with quotes and a trailing comment removed. */
  value: string;
  /** 1-based line in the input. */
  line: number;
}

const unquote = (text: string): string => {
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'")))
  ) {
    return text.slice(1, -1);
  }
  return text;
};

/**
 * A group id or a Streams application.id, written the way a client config
 * writes it. Both spellings of each, since `group.id` and `groupId` are the
 * same field in different languages.
 */
const GROUP_LINE =
  /^(?:group\.?id|group|application\.?id|app\.?id)\s*[:=]\s*(.*)$/i;

/** An optional `topic:` prefix, so a pasted config fragment works too. */
const TOPIC_LINE = /^(?:topic\.?names?|topics?)\s*[:=]\s*(.*)$/i;

interface ParsedInput {
  topics: Entry[];
  groups: Entry[];
}

const parseInput = (src: string): ParsedInput => {
  const topics: Entry[] = [];
  const groups: Entry[] = [];

  src.split("\n").forEach((rawLine, index) => {
    // A trailing carriage return comes from the file, not from the value. It has
    // to be stripped here rather than left to the trim below, because the group
    // id path deliberately does not trim: a CRLF file would otherwise report
    // whitespace in every group id, which is a confident false positive on the
    // one finding that says a stray space makes a different group.
    const line = rawLine.replace(/\r$/, "");
    const leftTrimmed = line.replace(/^\s+/, "");
    if (leftTrimmed === "" || leftTrimmed.startsWith("#")) return;

    const groupMatch = GROUP_LINE.exec(leftTrimmed);
    if (groupMatch) {
      // Taken exactly as written, with no trailing trim and no comment
      // stripping. A group id has no comment syntax and no illegal character,
      // and Java's Properties.load keeps trailing whitespace on a value, so
      // trimming here would hide the one thing worth reporting about it.
      groups.push({ value: unquote(groupMatch[1] ?? ""), line: index + 1 });
      return;
    }

    const topicMatch = TOPIC_LINE.exec(leftTrimmed);
    const text = (topicMatch ? (topicMatch[1] ?? "") : leftTrimmed)
      .replace(/\s+#.*$/, "")
      .trim();
    if (text === "" && !topicMatch) return;
    topics.push({ value: unquote(text), line: index + 1 });
  });

  return { topics, groups };
};

// ---------------------------------------------------------------------------
// The analyzer
// ---------------------------------------------------------------------------

/**
 * Findings emitted from the per-name loop. 10,000 pasted names could otherwise
 * produce 10,000 cards, which is a hung tab rather than an answer. The verdict
 * counts every name either way and the truncation is reported.
 */
const MAX_ITEM_FINDINGS = 200;

/** Rows in the table, for the same reason. */
const MAX_TABLE_ROWS = 500;

const shorten = (text: string, width: number): string =>
  Array.from(text).length > width
    ? `${Array.from(text).slice(0, width - 3).join("")}...`
    : text;

const plural = (n: number): string => (n === 1 ? "" : "s");

export const validateKafkaTopicNames = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste topic names one per line. Add a line reading group.id: my-app or application.id: my-app and the group id is checked too, and the Kafka Streams arithmetic becomes exact rather than assumed.",
      },
      findings: [],
    };
  }

  const { topics, groups } = parseInput(src);

  if (topics.length === 0 && groups.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No names found",
        detail:
          "Nothing here parsed as a name. One topic name per line, and optionally a group.id or application.id line.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  let suppressed = 0;
  /** Capped, so a huge paste still renders. Everything outside the per-item
   *  loops goes straight onto `findings` and is never suppressed. */
  const pushItem = (finding: Finding) => {
    if (findings.length < MAX_ITEM_FINDINGS) findings.push(finding);
    else suppressed += 1;
  };

  // --- the collision map, built before anything is reported --------------
  //
  // Built over the legal names only: a name the broker refuses will never own a
  // metric, so reporting a collision on it is noise on top of a rejection. And
  // built over the distinct names, because hasCollision(a, a) is true and would
  // otherwise report every duplicated line as colliding with itself. Kafka's own
  // create path guards the same case for the same reason.
  const legalNames = new Set<string>();
  const duplicateLines = new Map<string, number[]>();
  for (const entry of topics) {
    const lines = duplicateLines.get(entry.value) ?? [];
    lines.push(entry.line);
    duplicateLines.set(entry.value, lines);
    if (checkKafkaTopicName(entry.value).violations.length === 0) {
      legalNames.add(entry.value);
    }
  }

  const byMetricName = new Map<string, string[]>();
  for (const name of legalNames) {
    const key = kafkaMetricName(name);
    const bucket = byMetricName.get(key) ?? [];
    bucket.push(name);
    byMetricName.set(key, bucket);
  }
  const collided = new Set<string>();
  for (const [, names] of byMetricName) {
    if (names.length > 1) for (const name of names) collided.add(name);
  }

  // --- the group id, read first because a topic finding can use it --------
  //
  // The last one wins if several are pasted, which is what Java's
  // Properties.load does with a duplicated key. Every one of them is still
  // reported, so a paste holding two is visible rather than silently resolved.
  const appId = groups.length > 0 ? groups[groups.length - 1]!.value : null;

  for (const group of groups) {
    const id = group.value;

    if (id === "") {
      findings.push({
        id: "KAFKA_GROUP_ID_EMPTY",
        severity: "high",
        lens: "validity",
        title: "The group id is empty",
        resource: "group.id",
        line: group.line,
        detail:
          'An empty group.id is not the same as an unset one and neither does what people expect. Empty is deprecated and a subscribe() call with it throws InvalidGroupIdException. Unset means the consumer has no group at all: assign() works, subscribe() does not, and there is nowhere to commit an offset to.',
        fix: "Set group.id to the name of the application that is consuming. It is the identity offsets are stored against, so it has to outlive the process.",
      });
      continue;
    }

    // Deliberately not "invalid": Kafka enforces nothing here, and saying it is
    // invalid would be inventing a rule. What it costs is a different group.
    const whitespace = Array.from(id)
      .map((c, index) => ({ c, index }))
      .filter(({ c }) => /\s/.test(c));
    if (whitespace.length > 0) {
      findings.push({
        id: "KAFKA_GROUP_ID_WHITESPACE",
        severity: "medium",
        lens: "reliability",
        title: `The group id "${shorten(id, 40)}" contains whitespace, which is legal and probably not intended`,
        resource: "group.id",
        line: group.line,
        detail:
          'A group id is compared byte for byte and has no alphabet to break, so "orders " and "orders" are two different groups. The second one has never committed an offset, so it starts wherever auto.offset.reset points: earliest reprocesses the whole retention window, latest skips everything currently backed up. Java\'s Properties.load keeps trailing whitespace on a value, so a stray space in a client.properties file survives into the group id rather than being tidied away.',
        fix: "Remove the whitespace, and check the client.properties line it came from rather than only the code. If this space came from the paste rather than the config, there is nothing to fix.",
        // Capped for the same reason the name faults are: a group id of nothing
        // but spaces would otherwise print one caret line per space.
        evidence: `${shorten(id, 72)}\n${whitespace
          .slice(0, VIOLATION_CAP)
          .map(({ index }) => `${" ".repeat(Math.min(index, 70))}^ position ${index + 1}`)
          .join("\n")}${
          whitespace.length > VIOLATION_CAP
            ? `\nand ${whitespace.length - VIOLATION_CAP} more, not listed`
            : ""
        }`,
      });
    }

    findings.push({
      id: "KAFKA_GROUP_ID_NO_RULES",
      severity: "info",
      lens: "validity",
      title: `"${shorten(id, 40)}" is a valid group id, because almost anything is`,
      resource: "group.id",
      line: group.line,
      detail:
        "A group id is not a topic name. The broker validates no alphabet and no length on it: dots, slashes, spaces and unicode are all accepted, and the only hard ceiling is the 32,767 byte limit on a protocol string. So there is no such thing as a rejected group id, only a group id that is not the one holding the offsets you expected.",
      fix: "Nothing to change. Treat a typo here as a silent reset rather than an error, and confirm with kafka-consumer-groups.sh --describe --group that the group you meant is the group that exists.",
    });
  }

  // --- collisions, one finding per colliding set -------------------------
  //
  // Reported before the per-name loop so that on a huge paste these get the
  // finding budget first. They are the most valuable thing on the page and the
  // per-name cards are the most numerous, so filling the list in input order
  // would bury exactly the wrong half.
  for (const [metric, names] of byMetricName) {
    if (names.length < 2) continue;
    const sorted = [...names].sort();
    pushItem({
      id: "KAFKA_TOPIC_COLLISION",
      severity: "high",
      lens: "reliability",
      title: `${sorted.length} of these names report their metrics as "${shorten(metric, 40)}"`,
      resource: `metric name ${shorten(metric, 60)}`,
      detail: `Kafka replaces "." with "_" when it puts a topic name into a metric name, because a metric name is a dotted hierarchy and a dot inside the topic would split it. So ${sorted
        .map((n) => `"${shorten(n, 30)}"`)
        .join(" and ")} share one set of metrics: bytes in, bytes out, messages in and every lag figure derived from them are added together, and nothing downstream can separate them again. Kafka has a function for exactly this pair test, Topic.hasCollision, and the ZooKeeper-based create path used it to refuse the second topic with "Topic '${shorten(sorted[1] ?? "", 30)}' collides with existing topics". Do not depend on the create being refused: what is true on every cluster is that the metrics merge.`,
      fix: "Rename one of them so the two differ by more than a dot against an underscore. If both already exist and carry data, every number you have been reading for either is the sum of both.",
      evidence: `${sorted
        .map((n) => `${shorten(n, 40).padEnd(42)}-> ${shorten(metric, 40)}`)
        .join("\n")}\n${" ".repeat(42)}   ^ one metric name for ${sorted.length === 2 ? "both" : "all of them"}`,
    });
  }

  // --- per topic ---------------------------------------------------------
  let illegal = 0;
  let risky = 0;
  const rows: string[][] = [["NAME", "LEN", "LIMIT", "JMX NAME", "VERDICT"]];

  for (const entry of topics) {
    const name = entry.value;
    const check = checkKafkaTopicName(name);
    const jmx = kafkaMetricName(name);
    const before = findings.length + suppressed;

    if (check.violations.length > 0) {
      illegal += 1;
      const primary = check.violations[0]!;
      pushItem({
        id: primary.id,
        severity: "high",
        lens: "validity",
        title: `"${shorten(name, 40)}" has ${primary.message}`,
        resource: `topic ${shorten(name, 60)}`,
        line: entry.line,
        detail:
          `A topic name is ASCII letters, digits, ".", "_" and "-", between 1 and ${MAX_TOPIC_NAME_LENGTH} characters, and neither "." nor "..". That is the whole of it, and the broker applies it in Topic.validate before the topic reaches any partition assignment. ` +
          (check.violations.length > 1
            ? `${check.violations.length}${check.hidden > 0 ? " or more" : ""} things are wrong with it: ${check.violations
                .map((v) => `position ${v.position || 1}, ${v.message}`)
                .join("; ")}.`
            : "The create is refused with InvalidTopicException, and a producer writing to it with auto.create.topics.enable set gets the same error rather than a topic."),
        // No corrected name, on purpose. For a Kafka topic the choice between
        // "-", "." and "_" decides which other topics this one collides with in
        // the metrics, so there is no mechanical fix: the correction would be a
        // guess wearing the clothes of an answer.
        fix: "Correct the characters marked above. No corrected name is offered here: choosing between a hyphen, a dot and an underscore changes which other topics this one shares its metrics with, so the fix is a decision rather than a substitution.",
        evidence: pointerBlock(name, check),
      });
      rows.push([
        shorten(name, 44),
        String(name.length),
        String(MAX_TOPIC_NAME_LENGTH),
        // A topic that cannot be created never reports a metric, so printing
        // one for it would be inventing a fact about a topic that will not
        // exist.
        "(none)",
        "rejected",
      ]);
      continue;
    }

    // Legal from here. Everything below is a name the broker accepts.

    const reserved = RESERVED_INTERNAL.get(name);
    if (reserved !== undefined) {
      pushItem({
        id: "KAFKA_TOPIC_RESERVED_INTERNAL",
        severity: "high",
        lens: "validity",
        title: `"${name}" is one of Kafka's own topics`,
        resource: `topic ${name}`,
        line: entry.line,
        detail: `${reserved} The name is legal in the sense that the characters are legal, and it is not available.`,
        fix: "Pick another name. If the intent was to read this topic rather than create it, it is readable: set exclude.internal.topics=false on the consumer for a pattern subscription, and expect Kafka's own binary format in the values rather than yours.",
      });
    } else if (name.startsWith("__")) {
      pushItem({
        id: "KAFKA_TOPIC_INTERNAL_PREFIX",
        severity: "low",
        lens: "reliability",
        title: `"${shorten(name, 40)}" starts with "__", which is the convention for a topic the cluster owns`,
        resource: `topic ${shorten(name, 60)}`,
        line: entry.line,
        detail:
          "A leading double underscore is how Kafka names the topics it keeps for itself: __consumer_offsets, __transaction_state and, on KRaft, __cluster_metadata. Nothing stops you using it and the broker will not object. What it costs is that much of the tooling around Kafka filters on the prefix rather than asking the broker which topics are actually internal, so a topic named this way quietly goes missing from listings, dashboards and retention audits while working perfectly.",
        fix: "Use a prefix of your own, a team or a domain name. Leave the double underscore to the cluster.",
      });
    }

    // Legal, and it should not be. Kafka rejects exactly two dot names and
    // checks nothing else about dots, so three of them is a valid topic.
    if (/^\.+$/.test(name)) {
      pushItem({
        id: "KAFKA_TOPIC_DOTS_ONLY",
        severity: "medium",
        lens: "reliability",
        title: `"${name}" is nothing but dots, and Kafka accepts it`,
        resource: `topic ${name}`,
        line: entry.line,
        detail: `The two names Kafka refuses are "." and "..", by name, because they are directory references. It checks nothing else about dots, so this one is created: the log directory is "${name}-0", which is hidden from ls and from any cleanup script that globs, and every dot becomes an underscore in the metric name, so it reports itself as "${jmx}".`,
        fix: "Use a name. Nothing outside a test has a reason to be called this.",
      });
    } else if (name.startsWith(".")) {
      pushItem({
        id: "KAFKA_TOPIC_LEADING_DOT",
        severity: "low",
        lens: "reliability",
        title: `"${shorten(name, 40)}" starts with a dot, so its log directories are hidden files`,
        resource: `topic ${shorten(name, 60)}`,
        line: entry.line,
        detail: `Legal, and every partition directory under log.dirs is called "${shorten(name, 30)}-<partition>", which ls does not show and a glob does not match. Disk usage scripts, cleanup jobs and anything that walks log.dirs with a shell pattern skip it silently.`,
        fix: "Move the dot inside the name, or use a hyphen. There is no benefit to the leading position.",
      });
    }

    if (name.startsWith("-")) {
      pushItem({
        id: "KAFKA_TOPIC_LEADING_HYPHEN",
        severity: "medium",
        lens: "reliability",
        title: `"${shorten(name, 40)}" starts with a hyphen, which every command line reads as an option`,
        resource: `topic ${shorten(name, 60)}`,
        line: entry.line,
        detail:
          "Kafka accepts it and no shell does. kafka-topics.sh --topic -orders parses -orders as an option, so the error names the option rather than the topic, and the same happens to kafka-console-consumer, kafka-configs and anything that shells out to them.",
        fix: "Rename it. Nothing else makes the argument parsing work everywhere it has to.",
      });
    }

    // The headline finding, and the reason the name is risky rather than wrong.
    if (collided.has(name)) {
      // Reported once per colliding set, below, so the set is described in one
      // place rather than N times with N different titles.
      risky += 1;
    } else if (hasCollisionChars(name) && reserved === undefined) {
      // Suppressed on Kafka's own topics: the finding to act on there is that
      // the name is not available, and nobody is going to rename
      // __consumer_offsets to avoid a metric collision.
      risky += 1;
      const both = name.includes(".") && name.includes("_");
      pushItem({
        id: "KAFKA_TOPIC_COLLISION_RISK",
        severity: "low",
        lens: "reliability",
        // Two wordings, because a name with only underscores has the same
        // problem from the other side: its metric name is already the name, and
        // it is the dotted spelling that would land on top of it.
        title:
          jmx === name
            ? `"${shorten(name, 40)}" reports its metrics under that exact name, and so would "${shorten(name.replace(/_/g, "."), 40)}"`
            : `"${shorten(name, 40)}" reports its metrics as "${shorten(jmx, 40)}", so that name is taken as well`,
        resource: `topic ${shorten(name, 60)}`,
        line: entry.line,
        detail:
          `The name is legal and nothing here is wrong. What is worth knowing is what kafka-topics.sh prints on every create that contains one of these characters: "WARNING: Due to limitations in metric names, topics with a period ('.') or underscore ('_') could collide. To avoid issues it is best to use either, but not both." A metric name is a dotted hierarchy, so Kafka replaces "." with "_" when it builds one, and this topic and any other topic whose name maps to "${shorten(jmx, 40)}" would share a single set of metrics.` +
          (both
            ? " This name uses both characters, which widens the set of names it can collide with rather than narrowing it."
            : ""),
        fix: "Pick one separator and use it across the cluster. Which one does not matter. Mixing them is what produces the collision, and it is the second topic that is the accident.",
      });
    }

    // The derived-name limit, which is the same class of problem as a
    // Kubernetes CronJob name: the name is legal, and something builds another
    // name out of it and runs out of room.
    const streams = streamsFinding(name, appId, entry.line);
    if (streams) {
      if (streams.severity === "high" || streams.severity === "critical") risky += 1;
      pushItem(streams);
    }

    const raised = findings.length + suppressed - before;
    rows.push([
      shorten(name, 44),
      String(name.length),
      String(MAX_TOPIC_NAME_LENGTH),
      jmx === name ? "(same)" : shorten(jmx, 24),
      collided.has(name)
        ? `collides with ${byMetricName
            .get(jmx)!
            .filter((other) => other !== name)
            .map((other) => shorten(other, 24))
            .join(", ")}`
        : raised === 0
          ? "ok"
          : "legal, see findings",
    ]);
  }

  // --- duplicates --------------------------------------------------------
  const duplicated = [...duplicateLines.entries()].filter(([, lines]) => lines.length > 1);
  if (duplicated.length > 0) {
    findings.push({
      id: "KAFKA_TOPIC_DUPLICATE",
      severity: "info",
      lens: "validity",
      title: `${duplicated.length} name${plural(duplicated.length)} appear more than once in what you pasted`,
      resource: "input",
      line: duplicated[0]![1][1],
      detail: `Counted once for the collision check, since a name cannot collide with itself, and listed once per line in the table. ${duplicated
        .slice(0, 5)
        .map(([name, lines]) => `"${shorten(name, 30)}" on lines ${lines.slice(0, 6).join(", ")}`)
        .join("; ")}${duplicated.length > 5 ? ", and more" : ""}.`,
      fix: "Nothing to change here. On a cluster the second create is refused as a topic that already exists, which is a different error from an invalid name and is usually what you want.",
    });
  }

  if (suppressed > 0) {
    findings.push({
      id: "KAFKA_TOPIC_REPORT_TRUNCATED",
      severity: "info",
      lens: "validity",
      title: `${suppressed} further finding${plural(suppressed)} are not listed`,
      resource: "input",
      detail: `Every one of the ${topics.length} names was checked and the counts above include all of them. The list stops at ${MAX_ITEM_FINDINGS} cards, because rendering thousands of them is a hung tab rather than an answer.`,
      fix: `Fix what is listed and run it again, or paste fewer than ${MAX_ITEM_FINDINGS} names at a time.`,
    });
  }

  // --- the table ---------------------------------------------------------
  const truncatedRows = rows.length - 1 > MAX_TABLE_ROWS;
  const shown = truncatedRows ? [rows[0]!, ...rows.slice(1, MAX_TABLE_ROWS + 1)] : rows;
  const widths = shown[0]!.map((_, column) =>
    Math.max(...shown.map((row) => row[column]!.length)),
  );
  const table = shown
    .map((row) =>
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell.padEnd(widths[column]!),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");

  const serious = findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;
  const nothingMeasured = topics.length === 0;

  return {
    verdict: {
      ok: illegal === 0 && serious === 0,
      title: nothingMeasured
        ? serious > 0
          ? `No topic name to check, and ${serious} thing${plural(serious)} wrong with the group id`
          : `No topic name to check, ${findings.length} note${plural(findings.length)} on the group id`
        : illegal > 0
          ? `${illegal} of ${topics.length} name${plural(topics.length)} would be rejected by the broker`
          : serious > 0
            ? `${topics.length} name${plural(topics.length)} are legal, and ${serious} thing${plural(serious)} will still cause a failure`
            : risky > 0
              ? `${topics.length} name${plural(topics.length)} checked, all legal, ${risky} worth a second look`
              : `${topics.length} name${plural(topics.length)} checked, all legal`,
      detail: nothingMeasured
        ? "Only a group id was pasted, so there was no topic name to measure. Add the topic names one per line and the same box checks both."
        : illegal > 0
          ? "Each rejection below carries the character position that caused it. The alphabet is smaller than it looks: uppercase is allowed and a slash, a colon and a space are not."
          : serious > 0
            ? "Legal is not the same as safe here. What is reported below is accepted by the broker and goes wrong afterwards, in the metrics or at the first Kafka Streams startup."
            : "Every name is inside Kafka's alphabet and its 249 character limit. What this cannot see: whether the name is already taken, and whether it collides with a topic that is already on the cluster. The collision check covers the names in this box and nothing else, so kafka-topics.sh --list is what settles that half.",
    },
    findings,
    formatted: nothingMeasured ? undefined : table,
    formattedLabel: "Every name, its length, and the metric name it reports under",
    formattedNote:
      `JMX NAME is the name Kafka reports this topic's metrics under, which is the name with every "." replaced by "_". Two topics with the same JMX name share one set of metrics. LIMIT is ${MAX_TOPIC_NAME_LENGTH}, which is a filesystem limit rather than a protocol one: each partition is a directory called <topic>-<partition> under log.dirs and one path component stops at ${PATH_COMPONENT_LIMIT} bytes.` +
      (truncatedRows ? ` The first ${MAX_TABLE_ROWS} of ${topics.length} names are shown.` : ""),
    formattedApply: false,
  };
};

/**
 * The Kafka Streams derived-name limit.
 *
 * Same class of problem as a Kubernetes CronJob name at 52 characters: the name
 * is legal on its own, and something builds a second name out of it and runs out
 * of room. Streams names its internal topics
 * <application.id>-<name>-changelog and <application.id>-<name>-repartition,
 * where <name> is a store or processor node name, and the same 249 limit applies
 * to the result. The failure arrives at startup, from Streams rather than from
 * whoever created this topic, and names the derived topic rather than this one.
 *
 * The condition is stated rather than assumed: this only bites when the name is
 * reused as a store or node name, which Materialized.as, Repartitioned.as and
 * through() all do. Where the application.id is known the arithmetic is exact;
 * where it is not, the only certain statement is how much room is left for one.
 */
const streamsFinding = (
  name: string,
  appId: string | null,
  line: number,
): Finding | null => {
  const suffix = STREAMS_SUFFIX.length;

  if (appId !== null && appId !== "") {
    const derived = appId.length + 1 + name.length + suffix;
    const over = derived - MAX_TOPIC_NAME_LENGTH;
    const arithmetic = `${appId.length} + 1 + ${name.length} + ${suffix} = ${derived}`;

    if (over > 0) {
      return {
        id: "KAFKA_TOPIC_STREAMS_OVER_LIMIT",
        severity: "high",
        lens: "reliability",
        title: `Used as a Kafka Streams store name under "${shorten(appId, 30)}", this becomes a ${derived} character topic`,
        resource: `topic ${shorten(name, 60)}`,
        line,
        detail: `Streams names its internal topics <application.id>-<name>-repartition and <application.id>-<name>-changelog. The suffix adds ${suffix} characters and the application.id with its hyphen adds ${appId.length + 1}, so the derived topic is ${derived} characters against the same ${MAX_TOPIC_NAME_LENGTH} limit, ${over} past it. It fails when Streams creates the topic at startup, with an InvalidTopicException naming the derived topic rather than this one, which is why it is hard to trace back here.`,
        fix: `Shorten this name to ${MAX_TOPIC_NAME_LENGTH - appId.length - 1 - suffix} characters or fewer, or shorten the application.id, which is the cheaper of the two if it carries an environment prefix.`,
        evidence: `${shorten(appId, 30)}-${shorten(name, 40)}${STREAMS_SUFFIX}\n${arithmetic}, and the limit is ${MAX_TOPIC_NAME_LENGTH}`,
      };
    }

    if (MAX_TOPIC_NAME_LENGTH - derived < STREAMS_NEAR_LIMIT) {
      return {
        id: "KAFKA_TOPIC_STREAMS_HEADROOM",
        severity: "low",
        lens: "reliability",
        title: `Used as a Kafka Streams store name under "${shorten(appId, 30)}", this leaves ${MAX_TOPIC_NAME_LENGTH - derived} characters spare`,
        resource: `topic ${shorten(name, 60)}`,
        line,
        detail: `Streams internal topics are <application.id>-<name>-repartition and <application.id>-<name>-changelog, against the same ${MAX_TOPIC_NAME_LENGTH} limit: ${arithmetic}. That fits. It stops fitting if the application.id gains an environment prefix, and a store name Streams generates for itself is longer than this name, KSTREAM-AGGREGATE-STATE-STORE-0000000012 being 40 characters.`,
        fix: "Nothing is broken. Worth knowing before the application.id changes, since the failure appears at Streams startup and names the derived topic rather than this one.",
      };
    }
    return null;
  }

  // No application.id supplied, so the only exact statement is what is left for
  // one. Reported as arithmetic rather than as a verdict.
  const budget = MAX_TOPIC_NAME_LENGTH - name.length - 1 - suffix;

  if (budget < 0) {
    return {
      id: "KAFKA_TOPIC_STREAMS_OVER_LIMIT",
      severity: "high",
      lens: "reliability",
      title: `At ${name.length} characters this cannot be a Kafka Streams store name under any application.id`,
      resource: `topic ${shorten(name, 60)}`,
      line,
      detail: `Streams names its internal topics <application.id>-<name>-repartition and <application.id>-<name>-changelog, against the same ${MAX_TOPIC_NAME_LENGTH} limit. The suffix alone adds ${suffix} characters and the application.id adds at least two more with its hyphen, so ${name.length} + 1 + ${suffix} is already ${name.length + 1 + suffix}. No application.id, however short, makes it fit.`,
      fix: `Keep the name to ${MAX_TOPIC_NAME_LENGTH - 1 - suffix} characters or fewer if it will ever be a store name, a Repartitioned.as name or a through() topic, and shorter than that by the length of the application.id.`,
      evidence: `<application.id>-${shorten(name, 40)}${STREAMS_SUFFIX}\nat least 1 + ${name.length} + ${suffix} = ${name.length + 1 + suffix}, and the limit is ${MAX_TOPIC_NAME_LENGTH}`,
    };
  }

  if (budget < STREAMS_APPID_BUDGET_NOTE) {
    return {
      id: "KAFKA_TOPIC_STREAMS_HEADROOM",
      severity: "low",
      lens: "reliability",
      title: `At ${name.length} characters this leaves ${budget} characters for a Kafka Streams application.id`,
      resource: `topic ${shorten(name, 60)}`,
      line,
      detail: `Streams names its internal topics <application.id>-<name>-repartition and <application.id>-<name>-changelog, and the ${MAX_TOPIC_NAME_LENGTH} limit applies to the result rather than to this name. ${MAX_TOPIC_NAME_LENGTH} - ${name.length} - 1 - ${suffix} leaves ${budget} characters for the application.id if this name is ever used as a store name, a Repartitioned.as name or a through() topic.`,
      fix: `Nothing is wrong with the name. Add a line reading application.id: your-app to this box and the arithmetic is done exactly rather than left as a budget.`,
    };
  }

  return null;
};
