// Harness for kafka-topic-name.ts.
//
// What is pinned here, because each one is a number or a rule somebody would
// reasonably "tidy" into something wrong:
//
//   249 exactly. 250 is rejected and 249 is not. The tempting number is 255,
//   which is the filesystem limit the 249 is derived from rather than the limit
//   itself, so getting it wrong looks defensible in review.
//
//   The "." and "_" collision, on a colliding pair AND its absence on a single
//   unrelated name. A collision rule that fires on every name that merely
//   contains a dot would pass a one-sided test and be useless in practice.
//
//   That "." and ".." are refused and "..." is not. Kafka rejects exactly two
//   names, by name, and checks nothing else about dots.
//
//   That uppercase is legal. Every naming validator on this site except this one
//   rejects it, so it is the most likely thing to be copied in by mistake.
//
//   That the reserved-name table is a Map. As an object literal, a topic named
//   __proto__ resolves to Object.prototype, which is truthy, so it would be
//   reported as one of Kafka's internal topics with Object.prototype as its
//   description. Every key in that table starts with "__", which is exactly why
//   this is not a theoretical concern.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-topic-name.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/ktn.mjs" && node "$TEMP/ktn.mjs"

import {
  MAX_TOPIC_NAME_LENGTH,
  checkKafkaTopicName,
  kafkaMetricName,
  validateKafkaTopicNames,
} from "./kafka-topic-name";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail ? `${label}\n       ${detail}` : label);
  }
};

const run = (src: string): AnalysisResult => validateKafkaTopicNames(src);
const ids = (result: AnalysisResult): string[] => result.findings.map((f) => f.id);
const has = (result: AnalysisResult, id: string): boolean => ids(result).includes(id);
const finding = (result: AnalysisResult, id: string) =>
  result.findings.find((f) => f.id === id);

/** One name, one expected finding id. The workhorse of the character checks. */
const expectId = (label: string, name: string, id: string) => {
  const result = run(name);
  check(
    label,
    has(result, id),
    `expected ${id}, got ${ids(result).join(", ") || "no findings"}`,
  );
};

const expectNoId = (label: string, src: string, id: string) => {
  const result = run(src);
  check(label, !has(result, id), `${id} fired on:\n       ${src.replace(/\n/g, " | ")}`);
};

// ---------------------------------------------------------------------------
// 1. The length boundary, both sides
// ---------------------------------------------------------------------------

console.log("\n1. 249 exactly, not 255");

check("the exported limit is 249", MAX_TOPIC_NAME_LENGTH === 249, `it is ${MAX_TOPIC_NAME_LENGTH}`);

const at249 = "a".repeat(249);
const at250 = "a".repeat(250);
const at248 = "a".repeat(248);

check(
  "249 characters is a legal name",
  checkKafkaTopicName(at249).violations.length === 0,
  JSON.stringify(checkKafkaTopicName(at249).violations),
);
check(
  "250 characters is not",
  checkKafkaTopicName(at250).violations.some((v) => v.id === "KAFKA_TOPIC_TOO_LONG"),
  JSON.stringify(checkKafkaTopicName(at250).violations),
);
check("248 characters is legal too", checkKafkaTopicName(at248).violations.length === 0);
expectNoId("249 through the analyzer reports no length fault", at249, "KAFKA_TOPIC_TOO_LONG");
expectId("250 through the analyzer does", at250, "KAFKA_TOPIC_TOO_LONG");

const at250Result = run(at250);
check(
  "the caret for a too-long name points at character 250",
  (finding(at250Result, "KAFKA_TOPIC_TOO_LONG")?.evidence ?? "").includes("position 250"),
  finding(at250Result, "KAFKA_TOPIC_TOO_LONG")?.evidence?.slice(0, 120),
);
check(
  "a rejected name puts the verdict at not-ok",
  at250Result.verdict.ok === false,
  at250Result.verdict.title,
);
check(
  "and names the count",
  at250Result.verdict.title.includes("1 of 1"),
  at250Result.verdict.title,
);

// 255 is the number a careless reading reaches for. Pin that it is not the limit.
check(
  "255 characters is rejected, so the filesystem limit is not being used as the name limit",
  checkKafkaTopicName("a".repeat(255)).violations.some(
    (v) => v.id === "KAFKA_TOPIC_TOO_LONG",
  ),
);

// ---------------------------------------------------------------------------
// 2. The alphabet, one class at a time
// ---------------------------------------------------------------------------

console.log("\n2. every illegal character class, named specifically");

expectId("a slash", "orders/v1", "KAFKA_TOPIC_SLASH");
expectId("a space", "my topic", "KAFKA_TOPIC_WHITESPACE");
expectId("a tab", "my\ttopic", "KAFKA_TOPIC_WHITESPACE");
expectId("a colon", "orders:1", "KAFKA_TOPIC_COLON");
expectId("a comma", "orders,payments", "KAFKA_TOPIC_COMMA");
expectId("an asterisk", "orders*", "KAFKA_TOPIC_WILDCARD");
expectId("a question mark", "orders?", "KAFKA_TOPIC_WILDCARD");
expectId("a control character", "orders\u0001v1", "KAFKA_TOPIC_CONTROL_CHAR");
expectId("a NUL", "orders\u0000v1", "KAFKA_TOPIC_CONTROL_CHAR");
expectId("an accented letter", "café-events", "KAFKA_TOPIC_NON_ASCII");
expectId("an emoji", "orders-🎉", "KAFKA_TOPIC_NON_ASCII");
expectId("a plus", "orders+v1", "KAFKA_TOPIC_INVALID_CHAR");
expectId("an at sign", "orders@prod", "KAFKA_TOPIC_INVALID_CHAR");
expectId("a percent", "orders%20v1", "KAFKA_TOPIC_INVALID_CHAR");
expectId("a hash", "orders#1", "KAFKA_TOPIC_INVALID_CHAR");
expectId("a backslash", "orders\\v1", "KAFKA_TOPIC_INVALID_CHAR");
expectId("a quote", 'orders"v1', "KAFKA_TOPIC_INVALID_CHAR");
expectId("a bracket", "orders[0]", "KAFKA_TOPIC_INVALID_CHAR");
expectId("an empty name from a topic: line with no value", "topic:", "KAFKA_TOPIC_EMPTY");

// An emoji is one character, not two UTF-16 units, and is reported once with its
// code point. Iterating by unit would report two faults at two positions and
// print half a surrogate pair at the visitor.
const emoji = run("orders-🎉");
const emojiFinding = finding(emoji, "KAFKA_TOPIC_NON_ASCII");
check(
  "an emoji is reported once, by code point",
  emoji.findings.filter((f) => f.id === "KAFKA_TOPIC_NON_ASCII").length === 1 &&
    // "orders-" is 7 characters, so the emoji is the 8th. Counted by code point,
    // which is the only count a human would recognise: by UTF-16 unit it would
    // be reported twice, at positions 8 and 9, as two broken halves.
    (emojiFinding?.evidence ?? "").includes("position 8") &&
    (emojiFinding?.evidence ?? "").includes("U+1F389"),
  emojiFinding?.evidence,
);

// The caret has to land under the right character, which is the whole point of
// borrowing the pattern from k8s-names.ts.
const spaced = run("my topic");
const spacedEvidence = (finding(spaced, "KAFKA_TOPIC_WHITESPACE")?.evidence ?? "").split("\n");
check(
  "the caret sits under the offending character",
  spacedEvidence[0] === "my topic" && spacedEvidence[1]?.startsWith("  ^ position 3"),
  JSON.stringify(spacedEvidence.slice(0, 2)),
);

// Uppercase is legal. This is the one every other name validator on this site
// gets to reject, and rejecting it here would be a confident false positive.
check(
  "uppercase is legal, and Orders and orders are two topics",
  checkKafkaTopicName("Orders").violations.length === 0 &&
    run("Orders").findings.length === 0,
  JSON.stringify(run("Orders").findings.map((f) => f.id)),
);
check(
  "hyphens, dots and underscores are all in the alphabet",
  checkKafkaTopicName("a.b_c-d").violations.length === 0,
);

// Two faults at once are both reported, so fixing them is one round trip.
const twoFaults = run(`orders/v1 ${"x".repeat(260)}`);
const twoFaultsPrimary = twoFaults.findings[0];
check(
  "a name with several faults reports all of them",
  (twoFaultsPrimary?.detail ?? "").includes("things are wrong with it"),
  twoFaultsPrimary?.detail?.slice(0, 160),
);

// No invented correction. The fix text must not hand back a name.
const slashResult = run("orders/v1");
check(
  "no corrected name is invented for an illegal character",
  !/\borders-v1\b|\borders_v1\b|\borders\.v1\b/.test(
    finding(slashResult, "KAFKA_TOPIC_SLASH")?.fix ?? "",
  ),
  finding(slashResult, "KAFKA_TOPIC_SLASH")?.fix,
);

// ---------------------------------------------------------------------------
// 3. The dot names
// ---------------------------------------------------------------------------

console.log('\n3. "." and ".." are refused by name, "..." is not');

expectId("a single dot", ".", "KAFKA_TOPIC_DOT_NAME");
expectId("two dots", "..", "KAFKA_TOPIC_DOT_NAME");
check(
  "three dots is a legal Kafka topic name",
  checkKafkaTopicName("...").violations.length === 0,
  JSON.stringify(checkKafkaTopicName("...").violations),
);
expectId("and is reported as risky rather than invalid", "...", "KAFKA_TOPIC_DOTS_ONLY");
expectNoId("three dots is not reported as invalid", "...", "KAFKA_TOPIC_DOT_NAME");
expectId("a leading dot hides the log directory", ".orders", "KAFKA_TOPIC_LEADING_DOT");
expectId("a leading hyphen breaks every CLI", "-orders", "KAFKA_TOPIC_LEADING_HYPHEN");
check(
  "a name that is only dots still returns a verdict",
  typeof run("...\n....\n.....").verdict.ok === "boolean",
);

// ---------------------------------------------------------------------------
// 4. The collision, which is the reason the page exists
// ---------------------------------------------------------------------------

console.log("\n4. the . and _ metric-name collision");

check("the metric name replaces every dot", kafkaMetricName("a.b.c") === "a_b_c");
check("and leaves an underscore alone", kafkaMetricName("a_b_c") === "a_b_c");
check("and leaves a hyphen alone", kafkaMetricName("a-b-c") === "a-b-c");

const pair = run("orders.v1\norders_v1");
check(
  "a colliding pair is reported",
  has(pair, "KAFKA_TOPIC_COLLISION"),
  ids(pair).join(", ") || "no findings",
);
check(
  "the collision names both topics and the shared metric name",
  (() => {
    const f = finding(pair, "KAFKA_TOPIC_COLLISION");
    return (
      !!f &&
      f.severity === "high" &&
      f.detail.includes("orders.v1") &&
      f.detail.includes("orders_v1") &&
      (f.evidence ?? "").includes("orders_v1")
    );
  })(),
  JSON.stringify(finding(pair, "KAFKA_TOPIC_COLLISION")),
);
check(
  "a collision puts the verdict at not-ok even though both names are legal",
  pair.verdict.ok === false && pair.verdict.title.includes("legal"),
  pair.verdict.title,
);
check(
  "the table shows what each name collides with",
  (pair.formatted ?? "").includes("collides with orders_v1"),
  pair.formatted,
);
// One finding for the set, not one per member, so a three-way collision is
// described once.
const three = run("a.b\na_b\nA.b");
check(
  "one finding per colliding set",
  three.findings.filter((f) => f.id === "KAFKA_TOPIC_COLLISION").length === 1,
  ids(three).join(", "),
);
check(
  "case is not folded, so A.b is a separate collision set",
  three.findings.filter((f) => f.id === "KAFKA_TOPIC_COLLISION_RISK").length === 1,
  ids(three).join(", "),
);

// The other half of the rule, and the one a one-sided test would miss.
expectNoId(
  "a single unrelated name with a dot does not report a collision",
  "orders.v1",
  "KAFKA_TOPIC_COLLISION",
);
expectId(
  "it reports the risk instead, at low severity",
  "orders.v1",
  "KAFKA_TOPIC_COLLISION_RISK",
);
check(
  "and the risk is low, since the name is legal",
  finding(run("orders.v1"), "KAFKA_TOPIC_COLLISION_RISK")?.severity === "low",
  finding(run("orders.v1"), "KAFKA_TOPIC_COLLISION_RISK")?.severity,
);
check(
  "a name with a dot alone still passes the verdict",
  run("orders.v1").verdict.ok === true,
  run("orders.v1").verdict.title,
);
expectId(
  "an underscore carries the same risk as a dot",
  "orders_v1",
  "KAFKA_TOPIC_COLLISION_RISK",
);
check(
  "and names the dotted spelling that would land on top of it",
  (finding(run("orders_v1"), "KAFKA_TOPIC_COLLISION_RISK")?.title ?? "").includes(
    '"orders.v1"',
  ),
  finding(run("orders_v1"), "KAFKA_TOPIC_COLLISION_RISK")?.title,
);
// The one place the risk is noise: nobody is renaming Kafka's own topic to
// avoid a metric collision, and the finding that matters there is the other one.
expectNoId(
  "a reserved internal name is not also given the collision risk",
  "__consumer_offsets",
  "KAFKA_TOPIC_COLLISION_RISK",
);
check(
  "a rejected name is given no metric name, since it will never own one",
  (run("my topic").formatted ?? "").includes("(none)"),
  run("my topic").formatted,
);
expectNoId(
  "two names that both contain separators but do not collide",
  "orders.v1\npayments_v2",
  "KAFKA_TOPIC_COLLISION",
);
check(
  "and both are still reported as risky individually",
  run("orders.v1\npayments_v2").findings.filter(
    (f) => f.id === "KAFKA_TOPIC_COLLISION_RISK",
  ).length === 2,
  ids(run("orders.v1\npayments_v2")).join(", "),
);
// A name already in a colliding set does not also get the per-name risk card:
// the same fact twice reads as two problems.
check(
  "a colliding name is not double-reported as a risk",
  !has(pair, "KAFKA_TOPIC_COLLISION_RISK"),
  ids(pair).join(", "),
);
// hasCollision(a, a) is true, so a duplicated line must not collide with itself.
expectNoId(
  "the same name twice does not collide with itself",
  "orders.v1\norders.v1",
  "KAFKA_TOPIC_COLLISION",
);
expectId(
  "it is reported as a duplicate instead",
  "orders.v1\norders.v1",
  "KAFKA_TOPIC_DUPLICATE",
);
// An illegal name owns no metric, so it cannot collide with anything.
expectNoId(
  "an illegal name is not part of a collision set",
  "orders.v1\norders/v1",
  "KAFKA_TOPIC_COLLISION",
);

// ---------------------------------------------------------------------------
// 5. The internal topics
// ---------------------------------------------------------------------------

console.log("\n5. the reserved internal topics");

expectId("__consumer_offsets", "__consumer_offsets", "KAFKA_TOPIC_RESERVED_INTERNAL");
expectId("__transaction_state", "__transaction_state", "KAFKA_TOPIC_RESERVED_INTERNAL");
expectId("__cluster_metadata", "__cluster_metadata", "KAFKA_TOPIC_RESERVED_INTERNAL");
check(
  "a reserved name is legal in its characters and still fails the verdict",
  checkKafkaTopicName("__consumer_offsets").violations.length === 0 &&
    run("__consumer_offsets").verdict.ok === false,
  run("__consumer_offsets").verdict.title,
);
expectId(
  "a user topic starting with __ is legal and worth a word",
  "__my_audit_log",
  "KAFKA_TOPIC_INTERNAL_PREFIX",
);
expectNoId(
  "and is not reported as reserved",
  "__my_audit_log",
  "KAFKA_TOPIC_RESERVED_INTERNAL",
);
check(
  "a leading __ passes the verdict, since the name is legal",
  run("__my_audit_log").verdict.ok === true,
  run("__my_audit_log").verdict.title,
);
// The prototype-pollution guard. Every reserved key starts with "__", so an
// object literal here would report __proto__ as one of Kafka's own topics.
const proto = run("__proto__");
check(
  "__proto__ is not reported as a reserved internal topic",
  !has(proto, "KAFKA_TOPIC_RESERVED_INTERNAL"),
  ids(proto).join(", "),
);
check(
  "__proto__ is reported as an ordinary __ prefixed name",
  has(proto, "KAFKA_TOPIC_INTERNAL_PREFIX") &&
    !JSON.stringify(proto).includes("[object Object]"),
  JSON.stringify(proto.findings.map((f) => f.title)),
);
expectNoId("constructor is an ordinary name", "constructor", "KAFKA_TOPIC_RESERVED_INTERNAL");
check(
  "constructor produces no findings at all",
  run("constructor").findings.length === 0,
  ids(run("constructor")).join(", "),
);

// ---------------------------------------------------------------------------
// 6. The false-positive gate
// ---------------------------------------------------------------------------

console.log("\n6. a clean list produces nothing");

for (const clean of [
  "orders",
  "payments-events-v2",
  "Orders",
  "a",
  "0",
  "checkout-order-placed",
  "ORDERS-DLQ",
  "x".repeat(MAX_TOPIC_NAME_LENGTH - 100),
]) {
  const result = run(clean);
  check(
    `clean: ${clean.length > 30 ? `${clean.length} characters` : clean}`,
    result.findings.length === 0 && result.verdict.ok === true,
    `${result.verdict.title}: ${ids(result).join(", ")}`,
  );
}

const cleanList = run("orders\npayments\nshipments\ncheckout-order-placed\ninventory-v2");
check(
  "a clean list of five reports nothing and says so",
  cleanList.findings.length === 0 &&
    cleanList.verdict.ok === true &&
    cleanList.verdict.title === "5 names checked, all legal",
  `${cleanList.verdict.title}: ${ids(cleanList).join(", ")}`,
);
check(
  "the table is a rendering, not a correction, so it does not offer Use this",
  cleanList.formattedApply === false && (cleanList.formatted ?? "").includes("JMX NAME"),
  cleanList.formatted?.split("\n")[0],
);
check(
  "a name with no dot shows (same) in the JMX column",
  (cleanList.formatted ?? "").includes("(same)"),
  cleanList.formatted?.split("\n")[1],
);
// Comments and blank lines are input furniture, not names.
check(
  "comments and blank lines are skipped",
  run("# my topics\n\norders\n\n  # another\npayments").verdict.title ===
    "2 names checked, all legal",
  run("# my topics\n\norders\n\n  # another\npayments").verdict.title,
);
// A CRLF file must not make every name illegal for an invisible reason. The
// topic path is trimmed anyway, so the case that actually needs the carriage
// return removed is the group id, which is deliberately not trimmed.
check(
  "a CRLF paste of topic names is clean",
  run("orders\r\npayments\r\n").findings.length === 0,
  ids(run("orders\r\npayments\r\n")).join(", "),
);
// $ does not match before a carriage return, so an unstripped one stops the
// group line being recognised as one at all: it falls through to the topic
// branch and is reported as a name full of illegal characters.
const crlfGroup = run("group.id: orders-consumer\r\norders\r\n");
check(
  "a CRLF group id line is still read as a group id, and cleanly",
  has(crlfGroup, "KAFKA_GROUP_ID_NO_RULES") &&
    !has(crlfGroup, "KAFKA_GROUP_ID_WHITESPACE") &&
    crlfGroup.findings.every((f) => !f.id.startsWith("KAFKA_TOPIC_")) &&
    crlfGroup.verdict.title === "1 name checked, all legal",
  `${crlfGroup.verdict.title}: ${ids(crlfGroup).join(", ")}`,
);
check(
  "quoted names are unquoted",
  run('"orders"\n\'payments\'').findings.length === 0,
  ids(run('"orders"\n\'payments\'')).join(", "),
);
check(
  "a topic: prefix is understood",
  run("topic: orders\ntopic.name = payments").verdict.title ===
    "2 names checked, all legal",
  run("topic: orders\ntopic.name = payments").verdict.title,
);
// A dot inside the name must not be mistaken for the topic.name key.
check(
  "topic.orders is a name, not a topic.name key",
  run("topic.orders").findings.length === 1 &&
    has(run("topic.orders"), "KAFKA_TOPIC_COLLISION_RISK"),
  ids(run("topic.orders")).join(", "),
);

// ---------------------------------------------------------------------------
// 7. The Kafka Streams derived limit
// ---------------------------------------------------------------------------

console.log("\n7. the Streams derived name, and its arithmetic");

// -repartition is 12 characters, plus the hyphen after the application.id, so
// 236 is the last length that leaves room for an application.id at all.
const streamsFits = "s".repeat(236);
const streamsCannot = "s".repeat(237);
check(
  "236 characters still leaves room for a 0 character application.id",
  !has(run(streamsFits), "KAFKA_TOPIC_STREAMS_OVER_LIMIT"),
  ids(run(streamsFits)).join(", "),
);
check(
  "237 characters cannot fit under any application.id",
  has(run(streamsCannot), "KAFKA_TOPIC_STREAMS_OVER_LIMIT"),
  ids(run(streamsCannot)).join(", "),
);
check(
  "the arithmetic is named rather than asserted",
  (finding(run(streamsCannot), "KAFKA_TOPIC_STREAMS_OVER_LIMIT")?.detail ?? "").includes(
    "237 + 1 + 12 is already 250",
  ),
  finding(run(streamsCannot), "KAFKA_TOPIC_STREAMS_OVER_LIMIT")?.detail,
);
check(
  "a 200 character name reports the budget it leaves for an application.id",
  (finding(run("s".repeat(200)), "KAFKA_TOPIC_STREAMS_HEADROOM")?.title ?? "").includes(
    "leaves 36 characters",
  ),
  finding(run("s".repeat(200)), "KAFKA_TOPIC_STREAMS_HEADROOM")?.title,
);
expectNoId(
  "a short name says nothing about Streams",
  "orders",
  "KAFKA_TOPIC_STREAMS_HEADROOM",
);

// With an application.id supplied the arithmetic is exact rather than a budget.
// 14 + 1 + 222 + 12 = 249, which fits; one more does not.
const appId = "my-streams-app";
check("the application.id used here is 14 characters", appId.length === 14);
const exactFit = `application.id: ${appId}\n${"t".repeat(222)}`;
const exactOver = `application.id: ${appId}\n${"t".repeat(223)}`;
check(
  "14 + 1 + 222 + 12 = 249 fits",
  !has(run(exactFit), "KAFKA_TOPIC_STREAMS_OVER_LIMIT"),
  ids(run(exactFit)).join(", "),
);
check(
  "and 223 does not",
  has(run(exactOver), "KAFKA_TOPIC_STREAMS_OVER_LIMIT"),
  ids(run(exactOver)).join(", "),
);
check(
  "the over-limit finding names the derived length and the overshoot",
  (() => {
    const f = finding(run(exactOver), "KAFKA_TOPIC_STREAMS_OVER_LIMIT");
    return (
      !!f &&
      f.severity === "high" &&
      f.detail.includes("250 characters") &&
      f.detail.includes("1 past it") &&
      (f.evidence ?? "").includes("14 + 1 + 223 + 12 = 250")
    );
  })(),
  JSON.stringify(finding(run(exactOver), "KAFKA_TOPIC_STREAMS_OVER_LIMIT")),
);
check(
  "a name at exactly 249 also reports the Streams limit, since it leaves nothing",
  has(run(at249), "KAFKA_TOPIC_STREAMS_OVER_LIMIT"),
  ids(run(at249)).join(", "),
);

// ---------------------------------------------------------------------------
// 8. The group id
// ---------------------------------------------------------------------------

console.log("\n8. the group id, which has no rules and is worse for it");

const groupOnly = run("group.id: orders-consumer");
check(
  "a group id alone still returns a verdict and says nothing was measured",
  groupOnly.verdict.ok === true &&
    groupOnly.verdict.title.startsWith("No topic name to check") &&
    groupOnly.formatted === undefined,
  groupOnly.verdict.title,
);
check(
  "and it says the broker validates nothing",
  has(groupOnly, "KAFKA_GROUP_ID_NO_RULES"),
  ids(groupOnly).join(", "),
);
expectId("an empty group id", "group.id:", "KAFKA_GROUP_ID_EMPTY");
check(
  "an empty group id fails the verdict",
  run("group.id:").verdict.ok === false,
  run("group.id:").verdict.title,
);
expectId("a trailing space in a group id", "group.id: orders ", "KAFKA_GROUP_ID_WHITESPACE");
expectId("a space inside a group id", "group.id: my orders", "KAFKA_GROUP_ID_WHITESPACE");
check(
  "whitespace in a group id is medium, not a rejection, because Kafka accepts it",
  finding(run("group.id: orders "), "KAFKA_GROUP_ID_WHITESPACE")?.severity === "medium" &&
    run("group.id: orders ").verdict.ok === true,
  finding(run("group.id: orders "), "KAFKA_GROUP_ID_WHITESPACE")?.severity,
);
for (const spelling of [
  "group.id: a",
  "group: a",
  "groupId = a",
  "application.id: a",
  "app.id=a",
]) {
  check(
    `the spelling "${spelling}" is read as a group id`,
    has(run(spelling), "KAFKA_GROUP_ID_NO_RULES"),
    ids(run(spelling)).join(", "),
  );
}
check(
  "a group id is not measured against the topic alphabet",
  run("group.id: orders/v1 with spaces.and.dots").findings.every(
    (f) => !f.id.startsWith("KAFKA_TOPIC_"),
  ),
  ids(run("group.id: orders/v1 with spaces.and.dots")).join(", "),
);

// ---------------------------------------------------------------------------
// 9. Hostile input: a verdict every time
// ---------------------------------------------------------------------------

console.log("\n9. hostile input returns a verdict, never a throw");

const hostile: Array<[string, string]> = [
  ["empty", ""],
  ["whitespace only", "   \n\t\n  \r\n"],
  ["newlines only", "\n\n\n\n"],
  ["comments only", "# nothing here\n# or here"],
  ["one very long name", "a".repeat(100_000)],
  ["one very long illegal name", "/".repeat(100_000)],
  ["a long unicode name", "é".repeat(50_000)],
  ["10,000 names", Array.from({ length: 10_000 }, (_, i) => `topic-${i}`).join("\n")],
  [
    "10,000 colliding names",
    Array.from({ length: 5_000 }, (_, i) => `t.${i}\nt_${i}`).join("\n"),
  ],
  ["only dots", "."],
  ["only dots, many", "...................."],
  ["control characters", "\u0000\u0001\u0002\u001F\u007F"],
  ["a lone high surrogate", "orders-\ud800"],
  ["a lone low surrogate", "orders-\udc00"],
  ["__proto__", "__proto__"],
  ["constructor and prototype", "constructor\nprototype\n__proto__\ntoString"],
  ["a name that is only separators", "._-._-"],
  ["a YAML document", "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x"],
  ["a JSON blob", '{"topics":["a","b"]}'],
  ["a group id and nothing else", "group.id:"],
  ["a group id of 40,000 characters", `group.id: ${"g".repeat(40_000)}`],
  ["a group id of nothing but spaces", `group.id: ${" ".repeat(5_000)}x`],
  ["RTL and combining marks", "orders-\u202E\u0301"],
  ["a name of 249 NULs", "\u0000".repeat(249)],
  ["tabs as separators", "orders\tpayments\tshipments"],
  ["a single hyphen", "-"],
  ["a single underscore", "_"],
  ["quotes only", '""'],
];

for (const [label, src] of hostile) {
  try {
    const result = validateKafkaTopicNames(src);
    const usable =
      !!result.verdict &&
      typeof result.verdict.ok === "boolean" &&
      typeof result.verdict.title === "string" &&
      result.verdict.title.length > 0 &&
      Array.isArray(result.findings);
    check(`verdict  ${label}`, usable, JSON.stringify(result.verdict));
  } catch (err) {
    check(
      `verdict  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
}

// Nothing user-derived is allowed to arrive as markup, and every finding has to
// carry the four fields the renderer reads.
const shapeSample = validateKafkaTopicNames(
  `orders.v1\norders_v1\n<img src=x onerror=alert(1)>\n${"a".repeat(300)}\n__consumer_offsets\ngroup.id: g`,
);
check(
  "every finding carries id, title, resource, detail and fix",
  shapeSample.findings.every(
    (f) =>
      typeof f.id === "string" &&
      f.id.length > 0 &&
      typeof f.title === "string" &&
      f.title.length > 0 &&
      typeof f.resource === "string" &&
      typeof f.detail === "string" &&
      f.detail.length > 0 &&
      typeof f.fix === "string" &&
      f.fix.length > 0,
  ),
  JSON.stringify(shapeSample.findings.map((f) => f.id)),
);
check(
  "the markup-shaped name is reported as illegal characters, as text",
  shapeSample.findings.some((f) => f.id === "KAFKA_TOPIC_INVALID_CHAR"),
  ids(shapeSample).join(", "),
);

// The caps. 10,000 names must produce an answer rather than 10,000 cards.
const many = validateKafkaTopicNames(
  Array.from({ length: 10_000 }, (_, i) => `bad/name-${i}`).join("\n"),
);
check(
  "10,000 faults are capped and the truncation is reported",
  many.findings.length <= 210 && has(many, "KAFKA_TOPIC_REPORT_TRUNCATED"),
  `${many.findings.length} findings: ${many.verdict.title}`,
);
check(
  "and the verdict still counts every one of them",
  many.verdict.title.includes("10000 of 10000"),
  many.verdict.title,
);
check(
  "the table is capped too, and says so",
  (many.formatted ?? "").split("\n").length <= 501 &&
    (many.formattedNote ?? "").includes("first 500 of 10000"),
  `${(many.formatted ?? "").split("\n").length} rows`,
);

const spacedGroup = validateKafkaTopicNames(`group.id: ${" ".repeat(5_000)}x`);
check(
  "a group id of 5,000 spaces reports a handful of them, not 5,000",
  (finding(spacedGroup, "KAFKA_GROUP_ID_WHITESPACE")?.evidence ?? "").split("\n").length <=
    16,
  `${(finding(spacedGroup, "KAFKA_GROUP_ID_WHITESPACE")?.evidence ?? "").split("\n").length} lines`,
);

// A 100,000 character name of nothing but slashes must not print 100,000 lines
// of evidence.
const longIllegal = validateKafkaTopicNames("/".repeat(100_000));
const longEvidence = finding(longIllegal, "KAFKA_TOPIC_SLASH")?.evidence ?? "";
check(
  "a 100,000 fault name reports the first few and counts the rest",
  longEvidence.split("\n").length <= 16 && longEvidence.includes("more of the same kind"),
  `${longEvidence.split("\n").length} lines`,
);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka topic name checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
