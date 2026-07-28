// Harness for the Kafka consumer config linter.
//
// The rules on that page are all judgement, so what is worth pinning is not
// "does it produce findings" but the four things that would quietly rot:
//
//   1. the high-value findings fire on the configs they exist for
//   2. they do NOT fire on a config that is already right, which is the only
//      protection a public tool has against being ignored
//   3. the arithmetic is the real arithmetic, not a remembered constant
//   4. every hostile input returns a verdict, because mountWorkbench treats a
//      throw as our bug and shows the visitor nothing at all
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-consumer-lint.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kcl.mjs" && node "$TEMP/kcl.mjs"

import { analyzeKafkaConsumerConfig } from "./kafka-consumer-lint";
import type { AnalysisResult, Severity } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(`${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const hasId = (r: AnalysisResult, id: string) => find(r, id) !== undefined;
const countAtLeast = (r: AnalysisResult, ...severities: Severity[]) =>
  r.findings.filter((f) => severities.includes(f.severity)).length;

// A config with nothing wrong with it, used as the false-positive gate and as
// the base for the single-setting mutations below. The JAAS password is a Kafka
// config-provider reference, which is the fix the credential rule recommends,
// so it must not itself be reported as a credential.
const SENSIBLE = `# orders-processor consumer
bootstrap.servers=kafka-0.broker:9092,kafka-1.broker:9092
group.id=orders-processor
group.instance.id=orders-processor-0
key.deserializer=org.apache.kafka.common.serialization.StringDeserializer
value.deserializer=org.apache.kafka.common.serialization.ByteArrayDeserializer
enable.auto.commit=false
auto.offset.reset=earliest
session.timeout.ms=45000
heartbeat.interval.ms=3000
max.poll.records=100
max.poll.interval.ms=300000
isolation.level=read_committed
security.protocol=SASL_SSL
sasl.mechanism=SCRAM-SHA-512
sasl.jaas.config=org.apache.kafka.common.security.scram.ScramLoginModule required \\
  username="orders" password="\${file:/etc/kafka/creds:password}";
`;

/** SENSIBLE with one setting replaced or appended, so a rule is isolated. */
const withSetting = (key: string, value: string | null): string => {
  const lines = SENSIBLE.split("\n").filter(
    (l) => !new RegExp(`^${key.replace(/\./g, "\\.")}\\s*[=:]`).test(l),
  );
  if (value !== null) lines.push(`${key}=${value}`);
  return lines.join("\n");
};

// =============================================================================
console.log("\n1. the false-positive gate");
// =============================================================================

const sensible = analyzeKafkaConsumerConfig(SENSIBLE);

check("sensible config loads", sensible.verdict.ok === true, sensible.verdict);
check(
  "sensible config has no critical, high or medium findings",
  countAtLeast(sensible, "critical", "high", "medium") === 0,
  sensible.findings
    .filter((f) => ["critical", "high", "medium"].includes(f.severity))
    .map((f) => `${f.severity} ${f.id}`),
);
check(
  "sensible config still teaches something",
  sensible.findings.length >= 4,
  ids(sensible),
);
check(
  "a config-provider reference is not reported as a credential",
  !hasId(sensible, "KAFKA_CONSUMER_CREDENTIAL_IN_FILE"),
  ids(sensible),
);
check(
  "a correct heartbeat ratio is not reported",
  !hasId(sensible, "KAFKA_CONSUMER_HEARTBEAT_RATIO") &&
    !hasId(sensible, "KAFKA_CONSUMER_HEARTBEAT_ABOVE_SESSION"),
  ids(sensible),
);
check(
  "the multi-line JAAS entry did not become an unknown key",
  !hasId(sensible, "KAFKA_CONSUMER_UNKNOWN_KEYS") && !hasId(sensible, "KAFKA_CONSUMER_TYPO_KEY"),
  ids(sensible),
);

// =============================================================================
console.log("\n2. delivery semantics");
// =============================================================================

const autoCommitOn = analyzeKafkaConsumerConfig(withSetting("enable.auto.commit", "true"));
const autoCommitFinding = find(autoCommitOn, "KAFKA_CONSUMER_AUTO_COMMIT_ENABLED");
check("enable.auto.commit=true is reported", autoCommitFinding !== undefined, ids(autoCommitOn));
check(
  "the auto-commit finding names at-most-once",
  /at-most-once/.test(autoCommitFinding?.title ?? "") ||
    /at-most-once/.test(autoCommitFinding?.detail ?? ""),
  autoCommitFinding?.title,
);
check(
  "the auto-commit finding is at least high",
  autoCommitFinding?.severity === "high" || autoCommitFinding?.severity === "critical",
  autoCommitFinding?.severity,
);
check(
  "the auto-commit finding points at its line",
  autoCommitFinding?.line !== undefined,
  autoCommitFinding?.line,
);

const autoCommitDefault = analyzeKafkaConsumerConfig(withSetting("enable.auto.commit", null));
check(
  "an absent enable.auto.commit is reported as the default that loses records",
  hasId(autoCommitDefault, "KAFKA_CONSUMER_AUTO_COMMIT_DEFAULT"),
  ids(autoCommitDefault),
);
check(
  "the default auto-commit finding has no evidence to point at",
  find(autoCommitDefault, "KAFKA_CONSUMER_AUTO_COMMIT_DEFAULT")?.evidence === undefined,
);
check(
  "enable.auto.commit=false is not reported as a fault",
  find(sensible, "KAFKA_CONSUMER_MANUAL_COMMIT")?.severity === "info",
  ids(sensible),
);

// =============================================================================
console.log("\n3. auto.offset.reset");
// =============================================================================

const latest = analyzeKafkaConsumerConfig(withSetting("auto.offset.reset", "latest"));
const latestFinding = find(latest, "KAFKA_CONSUMER_OFFSET_RESET_LATEST");
check("auto.offset.reset=latest is reported", latestFinding !== undefined, ids(latest));
check(
  "the latest finding says the backlog is skipped",
  /skips everything/.test(latestFinding?.title ?? ""),
  latestFinding?.title,
);
check(
  "the latest finding names the retention path as well as a new group",
  /retention/.test(latestFinding?.detail ?? ""),
  latestFinding?.detail,
);

const absentReset = analyzeKafkaConsumerConfig(withSetting("auto.offset.reset", null));
check(
  "an absent auto.offset.reset is reported as the unmade decision",
  /defaults to latest/.test(find(absentReset, "KAFKA_CONSUMER_OFFSET_RESET_LATEST")?.title ?? ""),
  ids(absentReset),
);
check(
  "earliest is reported as a replay, not as a fault",
  find(sensible, "KAFKA_CONSUMER_OFFSET_RESET_EARLIEST")?.severity === "low",
  find(sensible, "KAFKA_CONSUMER_OFFSET_RESET_EARLIEST")?.severity,
);
const noneReset = analyzeKafkaConsumerConfig(withSetting("auto.offset.reset", "none"));
check(
  "none is reported as throwing rather than guessing",
  hasId(noneReset, "KAFKA_CONSUMER_OFFSET_RESET_NONE") &&
    !hasId(noneReset, "KAFKA_CONSUMER_OFFSET_RESET_LATEST"),
  ids(noneReset),
);
const legacyReset = analyzeKafkaConsumerConfig(withSetting("auto.offset.reset", "smallest"));
check(
  "smallest is named as the old consumer's word for earliest",
  /old consumer's name for earliest/.test(
    find(legacyReset, "KAFKA_CONSUMER_INVALID_ENUM")?.title ?? "",
  ),
  find(legacyReset, "KAFKA_CONSUMER_INVALID_ENUM")?.title,
);
check(
  "an invalid auto.offset.reset does not also produce a behaviour finding",
  !ids(legacyReset).some((id) => id.startsWith("KAFKA_CONSUMER_OFFSET_RESET_")),
  ids(legacyReset),
);

// =============================================================================
console.log("\n4. the rebalance budget");
// =============================================================================

// 500 records at 700 ms is 350000 ms against a 300000 ms deadline.
const overBudget = analyzeKafkaConsumerConfig(
  `group.id=g\nmax.poll.records=500\nmax.poll.interval.ms=300000\n`,
  { msPerRecord: 700 },
);
const budget = find(overBudget, "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED");
check("an over-budget batch is reported", budget !== undefined, ids(overBudget));
check("an over-budget batch is critical", budget?.severity === "critical", budget?.severity);
check(
  "the over-budget finding shows the real product",
  /350000/.test(budget?.title ?? "") && /300000/.test(budget?.title ?? ""),
  budget?.title,
);
check(
  "the fix names the safe max.poll.records, floor(300000 / 700) = 428",
  /428/.test(budget?.fix ?? ""),
  budget?.fix,
);
check(
  "the fix leads with lowering max.poll.records",
  /^Lower max\.poll\.records/.test(budget?.fix ?? ""),
  budget?.fix,
);

// The same arithmetic, supplied as a comment in the file rather than an option.
const viaDirective = analyzeKafkaConsumerConfig(
  `# ms-per-record=700\ngroup.id=g\nmax.poll.records=500\nmax.poll.interval.ms=300000\n`,
);
check(
  "the estimate can come from a comment line",
  find(viaDirective, "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED")?.severity === "critical",
  ids(viaDirective),
);

const insideBudget = analyzeKafkaConsumerConfig(
  `group.id=g\nmax.poll.records=100\nmax.poll.interval.ms=300000\n`,
  { msPerRecord: 20 },
);
check(
  "a batch that fits with headroom is info, not a warning",
  find(insideBudget, "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED")?.severity === "info",
  find(insideBudget, "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED")?.severity,
);

const tightBudget = analyzeKafkaConsumerConfig(
  `group.id=g\nmax.poll.records=500\nmax.poll.interval.ms=300000\n`,
  { msPerRecord: 550 },
);
check(
  "a batch that fits with under 20 percent spare is high",
  find(tightBudget, "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED")?.severity === "high",
  find(tightBudget, "KAFKA_CONSUMER_POLL_BUDGET_EXCEEDED")?.severity,
);

// With no estimate the page cannot know, so it shows the division instead.
const noEstimate = analyzeKafkaConsumerConfig(`group.id=g\n`);
const explained = find(noEstimate, "KAFKA_CONSUMER_POLL_BUDGET");
check("the budget is explained without an estimate", explained !== undefined, ids(noEstimate));
check(
  "the explanation uses the defaults 500 and 300000 and divides them to 600",
  /500/.test(explained?.detail ?? "") &&
    /300000/.test(explained?.detail ?? "") &&
    /600 ms per record/.test(explained?.detail ?? ""),
  explained?.detail,
);
check(
  "the explanation says the defaults are defaults",
  /\(the default\)/.test(explained?.detail ?? ""),
  explained?.detail,
);
check(
  "the explanation names CommitFailedException as the symptom",
  /CommitFailedException/.test(explained?.detail ?? ""),
  explained?.detail,
);
check("the explanation is info", explained?.severity === "info", explained?.severity);

// 5000 / 500 is 10 ms per record, which is not enough for anything doing IO.
const tinyBudget = analyzeKafkaConsumerConfig(
  `group.id=g\nmax.poll.records=500\nmax.poll.interval.ms=4000\n`,
);
check(
  "a per-record budget under 10 ms is raised without an estimate",
  find(tinyBudget, "KAFKA_CONSUMER_POLL_BUDGET")?.severity === "high",
  find(tinyBudget, "KAFKA_CONSUMER_POLL_BUDGET")?.severity,
);

const hugeInterval = analyzeKafkaConsumerConfig(withSetting("max.poll.interval.ms", "1800000"));
check(
  "a very high max.poll.interval.ms is named as the detection time it costs",
  hasId(hugeInterval, "KAFKA_CONSUMER_POLL_INTERVAL_VERY_HIGH"),
  ids(hugeInterval),
);

// =============================================================================
console.log("\n5. the session and heartbeat pair");
// =============================================================================

const badRatio = analyzeKafkaConsumerConfig(withSetting("heartbeat.interval.ms", "20000"));
const ratio = find(badRatio, "KAFKA_CONSUMER_HEARTBEAT_RATIO");
check("a heartbeat above a third of the session is reported", ratio !== undefined, ids(badRatio));
check("that finding is medium", ratio?.severity === "medium", ratio?.severity);
check(
  "the fix gives the arithmetic, session / 3 = 15000",
  /15000/.test(ratio?.fix ?? ""),
  ratio?.fix,
);

// Exactly a third is the documented guidance, so it must stay silent.
const exactThird = analyzeKafkaConsumerConfig(withSetting("heartbeat.interval.ms", "15000"));
check(
  "exactly a third is not reported",
  !hasId(exactThird, "KAFKA_CONSUMER_HEARTBEAT_RATIO"),
  ids(exactThird),
);

const inverted = analyzeKafkaConsumerConfig(withSetting("heartbeat.interval.ms", "45000"));
check(
  "a heartbeat at or above the session timeout is critical",
  find(inverted, "KAFKA_CONSUMER_HEARTBEAT_ABOVE_SESSION")?.severity === "critical",
  ids(inverted),
);

const tooShortSession = analyzeKafkaConsumerConfig(
  `group.id=g\nsession.timeout.ms=3000\nheartbeat.interval.ms=1000\n`,
);
const range = find(tooShortSession, "KAFKA_CONSUMER_SESSION_TIMEOUT_OUT_OF_BROKER_RANGE");
check("a session timeout under the broker minimum is reported", range !== undefined, ids(tooShortSession));
check(
  "it names both broker settings and the error that mentions neither value",
  /group\.min\.session\.timeout\.ms/.test(range?.detail ?? "") &&
    /group\.max\.session\.timeout\.ms/.test(range?.detail ?? "") &&
    /InvalidSessionTimeoutException/.test(range?.detail ?? ""),
  range?.detail,
);
const tooLongSession = analyzeKafkaConsumerConfig(
  `group.id=g\nsession.timeout.ms=2000000\nheartbeat.interval.ms=3000\n`,
);
check(
  "a session timeout over the broker maximum is reported",
  hasId(tooLongSession, "KAFKA_CONSUMER_SESSION_TIMEOUT_OUT_OF_BROKER_RANGE"),
  ids(tooLongSession),
);
check(
  "45000 is inside the broker range",
  !hasId(sensible, "KAFKA_CONSUMER_SESSION_TIMEOUT_OUT_OF_BROKER_RANGE"),
);

const roles = find(sensible, "KAFKA_CONSUMER_TIMEOUT_ROLES");
check("the two timeouts are told apart", roles !== undefined, ids(sensible));
check(
  "and it says which detects a dead process and which a stuck one",
  /dead process/.test(roles?.title ?? "") && /stuck/.test(roles?.title ?? ""),
  roles?.title,
);
check(
  "and it explains why, which is the background heartbeat thread",
  /background thread/.test(roles?.detail ?? ""),
  roles?.detail,
);

// =============================================================================
console.log("\n6. partition.assignment.strategy");
// =============================================================================

const cooperativeOnly = analyzeKafkaConsumerConfig(
  withSetting(
    "partition.assignment.strategy",
    "org.apache.kafka.clients.consumer.CooperativeStickyAssignor",
  ),
);
const coop = find(cooperativeOnly, "KAFKA_CONSUMER_COOPERATIVE_STICKY_ALONE");
check("cooperative-sticky alone gets the upgrade warning", coop !== undefined, ids(cooperativeOnly));
check(
  "it says a single rolling restart is not enough",
  /single rolling restart/.test(coop?.title ?? ""),
  coop?.title,
);
check(
  "it names the failure, which is the group not forming",
  /InconsistentGroupProtocolException/.test(coop?.detail ?? ""),
  coop?.detail,
);
check(
  "the fix spells out both phases in order",
  /Phase one/.test(coop?.fix ?? "") &&
    /Phase two/.test(coop?.fix ?? "") &&
    coop!.fix.indexOf("Phase one") < coop!.fix.indexOf("Phase two"),
  coop?.fix,
);
check(
  "the short assignor name is recognised too",
  hasId(
    analyzeKafkaConsumerConfig(withSetting("partition.assignment.strategy", "cooperative-sticky")),
    "KAFKA_CONSUMER_COOPERATIVE_STICKY_ALONE",
  ),
);

const bothAssignors = analyzeKafkaConsumerConfig(
  withSetting(
    "partition.assignment.strategy",
    "org.apache.kafka.clients.consumer.CooperativeStickyAssignor,org.apache.kafka.clients.consumer.RangeAssignor",
  ),
);
check(
  "both assignors listed is phase one, not a fault",
  hasId(bothAssignors, "KAFKA_CONSUMER_COOPERATIVE_STICKY_PHASE_ONE") &&
    !hasId(bothAssignors, "KAFKA_CONSUMER_COOPERATIVE_STICKY_ALONE"),
  ids(bothAssignors),
);

const eagerOnly = analyzeKafkaConsumerConfig(
  withSetting(
    "partition.assignment.strategy",
    "org.apache.kafka.clients.consumer.RangeAssignor",
  ),
);
check(
  "an eager assignor on its own gets no cooperative finding",
  !ids(eagerOnly).some((id) => id.includes("COOPERATIVE")),
  ids(eagerOnly),
);
check(
  "an absent strategy explains that the default list still resolves to eager",
  /eager/.test(find(sensible, "KAFKA_CONSUMER_DEFAULT_ASSIGNOR")?.title ?? ""),
  find(sensible, "KAFKA_CONSUMER_DEFAULT_ASSIGNOR")?.title,
);

// =============================================================================
console.log("\n7. isolation.level");
// =============================================================================

const withTransactions = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nenable.auto.commit=false\ntransactional.id=tx-orders\n`,
);
const uncommitted = find(withTransactions, "KAFKA_CONSUMER_READ_UNCOMMITTED");
check(
  "read_uncommitted next to a transactional hint is raised",
  uncommitted?.severity === "high",
  uncommitted?.severity,
);
check(
  "and it names the setting that gave the hint",
  /transactional\.id/.test(uncommitted?.title ?? ""),
  uncommitted?.title,
);
check(
  "and it says aborted records are returned",
  /aborted/.test(uncommitted?.detail ?? ""),
  uncommitted?.detail,
);

const noHint = analyzeKafkaConsumerConfig(`bootstrap.servers=b:9092\ngroup.id=g\n`);
check(
  "read_uncommitted with nothing transactional in sight is only info",
  find(noHint, "KAFKA_CONSUMER_READ_UNCOMMITTED")?.severity === "info",
  find(noHint, "KAFKA_CONSUMER_READ_UNCOMMITTED")?.severity,
);

const explicitUncommitted = analyzeKafkaConsumerConfig(
  withSetting("isolation.level", "read_uncommitted"),
);
check(
  "an explicit read_uncommitted is still reported",
  hasId(explicitUncommitted, "KAFKA_CONSUMER_READ_UNCOMMITTED"),
  ids(explicitUncommitted),
);
check(
  "read_committed explains the last stable offset and the lag it implies",
  /last stable offset/.test(find(sensible, "KAFKA_CONSUMER_READ_COMMITTED")?.title ?? "") &&
    /lag/.test(find(sensible, "KAFKA_CONSUMER_READ_COMMITTED")?.detail ?? ""),
  find(sensible, "KAFKA_CONSUMER_READ_COMMITTED")?.detail,
);
check(
  "READ_COMMITTED in the wrong case is a validity failure, not a pass",
  /right word in the wrong case/.test(
    find(
      analyzeKafkaConsumerConfig(withSetting("isolation.level", "READ_COMMITTED")),
      "KAFKA_CONSUMER_INVALID_ENUM",
    )?.title ?? "",
  ),
);
check(
  "security.protocol in the wrong case is NOT reported, because that one is case insensitive",
  !hasId(
    analyzeKafkaConsumerConfig(withSetting("security.protocol", "sasl_ssl")),
    "KAFKA_CONSUMER_INVALID_ENUM",
  ),
);

// =============================================================================
console.log("\n8. credentials, reported without being echoed");
// =============================================================================

const SECRET = "hunter2-do-not-print";
const withCredential = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092
group.id=g
security.protocol=SASL_SSL
sasl.mechanism=PLAIN
sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="app" password="${SECRET}";
ssl.truststore.location=/etc/kafka/truststore.jks
ssl.truststore.password=${SECRET}-truststore
ssl.keystore.password=${SECRET}-keystore
`,
);
const credentials = withCredential.findings.filter(
  (f) => f.id === "KAFKA_CONSUMER_CREDENTIAL_IN_FILE",
);
check("the inline JAAS password is reported", credentials.length >= 1, ids(withCredential));
check(
  "all three credential-bearing keys are found",
  credentials.map((f) => f.resource).sort().join(",") ===
    "sasl.jaas.config,ssl.keystore.password,ssl.truststore.password",
  credentials.map((f) => f.resource),
);
check(
  "no credential value reaches the output, anywhere in the result",
  !JSON.stringify(withCredential).includes("hunter2"),
  JSON.stringify(withCredential).slice(0, 200),
);
check(
  "the evidence is a redaction, not a value",
  credentials.every((f) => f.evidence === `${f.resource}=<redacted>`),
  credentials.map((f) => f.evidence),
);
check(
  "the truststore password is ranked below the keystore one",
  find(withCredential, "KAFKA_CONSUMER_CREDENTIAL_IN_FILE") !== undefined &&
    credentials.find((f) => f.resource === "ssl.truststore.password")?.severity === "low" &&
    credentials.find((f) => f.resource === "ssl.keystore.password")?.severity === "high",
  credentials.map((f) => `${f.resource} ${f.severity}`),
);
check(
  "the fix names Kafka's own config providers rather than only saying be careful",
  /\$\{file:/.test(credentials[0]?.fix ?? ""),
  credentials[0]?.fix,
);
check(
  "changeit on a truststore is not treated as a credential",
  !hasId(
    analyzeKafkaConsumerConfig(
      `bootstrap.servers=b:9092\ngroup.id=g\nssl.truststore.password=changeit\n`,
    ),
    "KAFKA_CONSUMER_CREDENTIAL_IN_FILE",
  ),
);
check(
  "a PEM private key pasted into ssl.keystore.key is critical",
  find(
    analyzeKafkaConsumerConfig(
      `bootstrap.servers=b:9092\ngroup.id=g\nssl.keystore.key=-----BEGIN PRIVATE KEY-----MIIEvQ\n`,
    ),
    "KAFKA_CONSUMER_CREDENTIAL_IN_FILE",
  )?.severity === "critical",
);
// Regression. An excerpt carries two lines of context either side, so a caret
// pointing at a perfectly innocent line printed the credential on the line
// below it, and the verdict excerpt put that at the top of the page. This is
// the assertion that found it.
const neighbour = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nsession.timeout.ms=45s\nssl.keystore.password=${SECRET}\nmax.poll.records=500\n`,
);
check(
  "a credential on a neighbouring line does not leak into another finding's excerpt",
  !JSON.stringify(neighbour).includes("hunter2"),
  neighbour.verdict.excerpt,
);
check(
  "and the redacted excerpt is still a usable excerpt",
  /<redacted>/.test(neighbour.verdict.excerpt ?? "") &&
    /session\.timeout\.ms=45s/.test(neighbour.verdict.excerpt ?? ""),
  neighbour.verdict.excerpt,
);
check(
  "a multi-line JAAS value is redacted on every physical line it spans",
  !JSON.stringify(
    analyzeKafkaConsumerConfig(
      `bootstrap.servers=b:9092\ngroup.id=g\nsasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required \\\n  username="app" \\\n  password="${SECRET}";\nsession.timeout.ms=45s\n`,
    ),
  ).includes("hunter2"),
);

check(
  "librdkafka's sasl.password is named as the wrong key for a Java client",
  hasId(
    analyzeKafkaConsumerConfig(
      `bootstrap.servers=b:9092\ngroup.id=g\nsasl.username=app\nsasl.password=${SECRET}\n`,
    ),
    "KAFKA_CONSUMER_LIBRDKAFKA_SASL_KEYS",
  ),
);
check(
  "and that config still does not echo the password",
  !JSON.stringify(
    analyzeKafkaConsumerConfig(
      `bootstrap.servers=b:9092\ngroup.id=g\nsasl.username=app\nsasl.password=${SECRET}\n`,
    ),
  ).includes("hunter2"),
);

// =============================================================================
console.log("\n9. validity, which comes before any of the analysis");
// =============================================================================

const units = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nsession.timeout.ms=45s\n`,
);
const unitFinding = find(units, "KAFKA_CONSUMER_NOT_A_NUMBER");
check("session.timeout.ms=45s is a validity failure", unitFinding !== undefined, ids(units));
check("it is critical", unitFinding?.severity === "critical", unitFinding?.severity);
check("it points at line 3", unitFinding?.line === 3, unitFinding?.line);
// The caret has to sit under the value, not under the key: the whole point of
// valueColumn. Both lines carry the same gutter, so the caret's index in its
// line must equal the value's index in the line above it.
const excerptLines = (unitFinding?.evidence ?? "").split("\n");
const sourceLine = excerptLines.find((l) => l.includes("session.timeout.ms=45s")) ?? "";
const caretLine = excerptLines.find((l) => l.trim().endsWith("^")) ?? "";
check(
  "its evidence carries a caret under the value, not under the key",
  caretLine !== "" && caretLine.indexOf("^") === sourceLine.indexOf("45s"),
  { caretLine, sourceLine },
);
check(
  "the verdict fails and carries the excerpt",
  units.verdict.ok === false && !!units.verdict.excerpt,
  units.verdict,
);
check(
  "a rejected value means the verdict says the config will not load",
  units.verdict.title === "This config will not load",
  units.verdict.title,
);
// A typo is accepted by the client, so claiming a crash would send somebody
// looking for one that never happens.
const typoOnly = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nenable.auto.commit=false\nmax.poll.record=100\n`,
);
check(
  "an ignored key fails the verdict without claiming the config will not load",
  typoOnly.verdict.ok === false &&
    /loads, and 1 line of it does nothing/.test(typoOnly.verdict.title),
  typoOnly.verdict.title,
);
check(
  "the verdict points at the same line and column",
  units.verdict.line === 3 && units.verdict.column === 20,
  units.verdict,
);
check(
  "a broken value does not produce nonsense arithmetic underneath it",
  /45000/.test(find(units, "KAFKA_CONSUMER_TIMEOUT_ROLES")?.detail ?? ""),
  find(units, "KAFKA_CONSUMER_TIMEOUT_ROLES")?.detail,
);

check(
  "a decimal in an INT setting is rejected",
  hasId(
    analyzeKafkaConsumerConfig(`group.id=g\nsession.timeout.ms=45.0\n`),
    "KAFKA_CONSUMER_NOT_A_NUMBER",
  ),
);
check(
  "a value past Integer.MAX_VALUE is rejected",
  /larger than a Java int/.test(
    find(
      analyzeKafkaConsumerConfig(`group.id=g\nmax.poll.interval.ms=99999999999\n`),
      "KAFKA_CONSUMER_NUMBER_OUT_OF_RANGE",
    )?.title ?? "",
  ),
);
check(
  "a value past Long.MAX_VALUE is rejected for a long setting",
  /larger than a Java long/.test(
    find(
      analyzeKafkaConsumerConfig(`group.id=g\nmetadata.max.age.ms=99999999999999999999\n`),
      "KAFKA_CONSUMER_NUMBER_OUT_OF_RANGE",
    )?.title ?? "",
  ),
);
check(
  "2147483647 exactly is accepted",
  !hasId(
    analyzeKafkaConsumerConfig(`group.id=g\nmax.poll.interval.ms=2147483647\n`),
    "KAFKA_CONSUMER_NUMBER_OUT_OF_RANGE",
  ),
);
check(
  "max.poll.records=0 is below its minimum",
  hasId(
    analyzeKafkaConsumerConfig(`group.id=g\nmax.poll.records=0\n`),
    "KAFKA_CONSUMER_NUMBER_BELOW_MINIMUM",
  ),
);
check(
  "receive.buffer.bytes=-1 is allowed, because -1 means use the OS default",
  !hasId(
    analyzeKafkaConsumerConfig(`group.id=g\nreceive.buffer.bytes=-1\n`),
    "KAFKA_CONSUMER_NUMBER_BELOW_MINIMUM",
  ),
);
check(
  "enable.auto.commit=yes is rejected rather than read as false",
  hasId(
    analyzeKafkaConsumerConfig(`group.id=g\nenable.auto.commit=yes\n`),
    "KAFKA_CONSUMER_NOT_A_BOOLEAN",
  ),
);
check(
  "enable.auto.commit=TRUE is accepted",
  !hasId(
    analyzeKafkaConsumerConfig(`group.id=g\nenable.auto.commit=TRUE\n`),
    "KAFKA_CONSUMER_NOT_A_BOOLEAN",
  ),
);

const duplicated = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nmax.poll.records=500\nenable.auto.commit=false\nmax.poll.records=10\n`,
);
const duplicate = find(duplicated, "KAFKA_CONSUMER_DUPLICATE_KEY");
check("a duplicate key is reported", duplicate !== undefined, ids(duplicated));
check("and it names the line that wins", /line 5 is the one that counts/.test(duplicate?.title ?? ""), duplicate?.title);
check(
  "and the analysis used the winning value, 300000 / 10 = 30000 ms per record",
  /30000 ms per record/.test(find(duplicated, "KAFKA_CONSUMER_POLL_BUDGET")?.detail ?? ""),
  find(duplicated, "KAFKA_CONSUMER_POLL_BUDGET")?.detail,
);

const typo = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nmax.poll.record=100\n`,
);
check(
  "a one-character typo in a key is caught",
  /max\.poll\.records is one character or two away/.test(
    find(typo, "KAFKA_CONSUMER_TYPO_KEY")?.title ?? "",
  ),
  find(typo, "KAFKA_CONSUMER_TYPO_KEY")?.title,
);
check(
  "and the analysis reports the default, since the typo does nothing",
  /500 \(the default\)/.test(find(typo, "KAFKA_CONSUMER_POLL_BUDGET")?.detail ?? ""),
  find(typo, "KAFKA_CONSUMER_POLL_BUDGET")?.detail,
);
check(
  "a serde key from another library is not called a typo",
  !hasId(
    analyzeKafkaConsumerConfig(
      `bootstrap.servers=b:9092\ngroup.id=g\nschema.registry.url=https://sr:8081\n`,
    ),
    "KAFKA_CONSUMER_TYPO_KEY",
  ),
);

const bom = analyzeKafkaConsumerConfig(
  `﻿bootstrap.servers=b:9092\ngroup.id=g\nenable.auto.commit=false\n`,
);
check("a byte order mark is reported", hasId(bom, "KAFKA_CONSUMER_BOM"), ids(bom));
check(
  "and the file is still analysed with it removed, so bootstrap.servers is seen",
  !hasId(bom, "KAFKA_CONSUMER_NO_BOOTSTRAP"),
  ids(bom),
);

check(
  "a missing bootstrap.servers is critical",
  find(
    analyzeKafkaConsumerConfig(`group.id=g\nenable.auto.commit=false\n`),
    "KAFKA_CONSUMER_NO_BOOTSTRAP",
  )?.severity === "critical",
);
check(
  "a missing group.id is reported with what it costs",
  /no committed offsets/.test(
    find(
      analyzeKafkaConsumerConfig(`bootstrap.servers=b:9092\nenable.auto.commit=false\n`),
      "KAFKA_CONSUMER_NO_GROUP_ID",
    )?.title ?? "",
  ),
);
check(
  "an empty value is not treated as the default",
  hasId(
    analyzeKafkaConsumerConfig(`bootstrap.servers=b:9092\ngroup.id=g\nmax.poll.records=\n`),
    "KAFKA_CONSUMER_EMPTY_VALUE",
  ),
);
check(
  "missing deserializers are a note, not a failure",
  find(sensible, "KAFKA_CONSUMER_NO_DESERIALIZER") === undefined &&
    find(
      analyzeKafkaConsumerConfig(`bootstrap.servers=b:9092\ngroup.id=g\n`),
      "KAFKA_CONSUMER_NO_DESERIALIZER",
    )?.severity === "info",
);

// =============================================================================
console.log("\n10. the wrong file, and the new group protocol");
// =============================================================================

const producerFile = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\nacks=all\nlinger.ms=10\nenable.idempotence=true\ncompression.type=zstd\n`,
);
check(
  "a producer config is refused rather than analysed as a consumer",
  producerFile.verdict.ok === false && /not a consumer config/i.test(producerFile.verdict.title),
  producerFile.verdict,
);
check(
  "and no rebalance or offset findings are invented for it",
  !ids(producerFile).some(
    (id) => id.includes("POLL_BUDGET") || id.includes("OFFSET_RESET") || id.includes("AUTO_COMMIT"),
  ),
  ids(producerFile),
);
check(
  "a mixed read-process-write file is analysed, with a note about the producer half",
  find(withTransactions, "KAFKA_CONSUMER_PRODUCER_KEYS")?.severity === "info" &&
    hasId(withTransactions, "KAFKA_CONSUMER_POLL_BUDGET"),
  ids(withTransactions),
);

const newProtocol = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\ngroup.protocol=consumer\nsession.timeout.ms=45000\nheartbeat.interval.ms=30000\nenable.auto.commit=false\n`,
);
check(
  "classic-only keys under group.protocol=consumer are reported as not in effect",
  hasId(newProtocol, "KAFKA_CONSUMER_CLASSIC_KEYS_UNDER_NEW_PROTOCOL"),
  ids(newProtocol),
);
check(
  "and the classic pair rules are suppressed rather than being wrong",
  !hasId(newProtocol, "KAFKA_CONSUMER_HEARTBEAT_RATIO") &&
    !hasId(newProtocol, "KAFKA_CONSUMER_TIMEOUT_ROLES") &&
    !hasId(newProtocol, "KAFKA_CONSUMER_DEFAULT_ASSIGNOR"),
  ids(newProtocol),
);
check(
  "while max.poll.interval.ms, which the new protocol keeps, is still analysed",
  hasId(newProtocol, "KAFKA_CONSUMER_POLL_BUDGET"),
  ids(newProtocol),
);
check(
  "the broker-side equivalents are named",
  /group\.consumer\.session\.timeout\.ms/.test(
    find(newProtocol, "KAFKA_CONSUMER_CLASSIC_KEYS_UNDER_NEW_PROTOCOL")?.detail ?? "",
  ),
);

// =============================================================================
console.log("\n11. fetch sizing");
// =============================================================================

const fetchSizing = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nenable.auto.commit=false\nfetch.max.bytes=1048576\nmax.partition.fetch.bytes=10485760\n`,
);
check(
  "a per-partition limit above the total is reported as unreachable",
  hasId(fetchSizing, "KAFKA_CONSUMER_PARTITION_FETCH_ABOVE_TOTAL"),
  ids(fetchSizing),
);
const belowMessageMax = analyzeKafkaConsumerConfig(
  `bootstrap.servers=b:9092\ngroup.id=g\nenable.auto.commit=false\nmax.partition.fetch.bytes=524288\n`,
);
check(
  "a per-partition limit below the broker's message.max.bytes is reported",
  hasId(belowMessageMax, "KAFKA_CONSUMER_PARTITION_FETCH_BELOW_MESSAGE_MAX"),
  ids(belowMessageMax),
);
check(
  "and it says KIP-74 turned the stall into a memory question",
  /KIP-74/.test(
    find(belowMessageMax, "KAFKA_CONSUMER_PARTITION_FETCH_BELOW_MESSAGE_MAX")?.detail ?? "",
  ),
);
check(
  "the fetch rules stay quiet when the keys are absent, since the defaults are the broker's business",
  !ids(sensible).some((id) => id.includes("PARTITION_FETCH")),
  ids(sensible),
);

// =============================================================================
console.log("\n12. static membership");
// =============================================================================

check(
  "static membership names the session timeout as the recovery time",
  /45000 ms to come back/.test(find(sensible, "KAFKA_CONSUMER_STATIC_MEMBERSHIP")?.title ?? ""),
  find(sensible, "KAFKA_CONSUMER_STATIC_MEMBERSHIP")?.title,
);
check(
  "and its absence is reported as a rebalance per restart",
  hasId(
    analyzeKafkaConsumerConfig(withSetting("group.instance.id", null)),
    "KAFKA_CONSUMER_NO_STATIC_MEMBERSHIP",
  ),
);

// =============================================================================
console.log("\n13. the contract: hostile input returns a verdict");
// =============================================================================

const returnsVerdict = (label: string, src: string, options?: { msPerRecord?: number }) => {
  try {
    const result = analyzeKafkaConsumerConfig(src, options);
    const ok =
      !!result.verdict &&
      typeof result.verdict.ok === "boolean" &&
      typeof result.verdict.title === "string" &&
      Array.isArray(result.findings) &&
      result.findings.every(
        (f) => typeof f.id === "string" && typeof f.title === "string" && typeof f.fix === "string",
      );
    check(`verdict  ${label}`, ok, result.verdict);
  } catch (err) {
    check(`verdict  ${label}`, false, err instanceof Error ? err.message : String(err));
  }
};

returnsVerdict("empty string", "");
returnsVerdict("whitespace only", "   \n\t\n  ");
returnsVerdict("comments only", "# nothing here\n! also a comment\n");
returnsVerdict("JSON pasted by mistake", `{"bootstrap.servers": "b:9092"}`);
returnsVerdict("YAML pasted by mistake", "consumer:\n  bootstrap.servers: b:9092\n");
returnsVerdict("a base64 blob", "aGVsbG8gd29ybGQgdGhpcyBpcyBub3QgYSBjb25maWc=");
returnsVerdict("one bare word", "kafka");
returnsVerdict("a key with no separator", "bootstrap.servers\n");
returnsVerdict("a separator with no key", "=value\n");
returnsVerdict("colon separators throughout", "group.id:g\nsession.timeout.ms:45000\n");
returnsVerdict("whitespace separators", "group.id g\nmax.poll.records 500\n");
returnsVerdict("CRLF line endings", "group.id=g\r\nenable.auto.commit=true\r\n");
returnsVerdict("a lone CR", "group.id=g\rmax.poll.records=1\r");
returnsVerdict("an unterminated continuation", "sasl.jaas.config=something \\");
returnsVerdict("a truncated unicode escape", "group.id=g\\u00\n");
returnsVerdict("escaped separators in a key", "weird\\=key=value\n");
returnsVerdict("a unicode key", "gruppeß.id=g\n");
returnsVerdict("negative everything", "session.timeout.ms=-1\nmax.poll.records=-500\nfetch.max.bytes=-1\n");
returnsVerdict("zero everywhere", "session.timeout.ms=0\nheartbeat.interval.ms=0\nmax.poll.records=0\nmax.poll.interval.ms=0\n");
returnsVerdict("numbers past every ceiling", "session.timeout.ms=1e309\nmax.poll.records=99999999999999999999999\nmetadata.max.age.ms=-99999999999999999999999\n");
returnsVerdict("a plus sign", "max.poll.records=+500\n");
returnsVerdict("leading zeroes", "max.poll.records=000500\n");
returnsVerdict("a NaN", "max.poll.records=NaN\nmax.poll.interval.ms=Infinity\n");
returnsVerdict("an absurd msPerRecord", "group.id=g\n", { msPerRecord: Number.MAX_VALUE });
returnsVerdict("a zero msPerRecord", "group.id=g\n", { msPerRecord: 0 });
returnsVerdict("a negative msPerRecord", "group.id=g\n", { msPerRecord: -5 });
returnsVerdict("a NaN msPerRecord", "group.id=g\n", { msPerRecord: Number.NaN });
returnsVerdict("a garbage directive", "# ms-per-record=banana\ngroup.id=g\n");
returnsVerdict("markup in a value", `group.id=<img src=x onerror=alert(1)>\n`);
returnsVerdict("a very long single line", `group.id=${"a".repeat(200000)}\n`);
returnsVerdict("only a BOM", "﻿");
returnsVerdict("a BOM then nothing but comments", "﻿# hello\n");
returnsVerdict("null bytes", "group.id=g\u0000\nmax.poll.records=1\u0000\n");

// The size case, timed, because the typo search is the part that could quietly
// become quadratic and 50000 lines is a plausible paste of a merged config dump.
const bigLines: string[] = ["bootstrap.servers=b:9092", "group.id=g", "enable.auto.commit=false"];
for (let i = 0; i < 50000; i += 1) bigLines.push(`app.setting.${i}=value-${i}`);
const bigSrc = bigLines.join("\n");
const started = Date.now();
returnsVerdict("50000 lines", bigSrc);
const elapsed = Date.now() - started;
check(`50000 lines finishes quickly, took ${elapsed} ms`, elapsed < 5000, elapsed);

const duplicateStorm = `bootstrap.servers=b:9092\ngroup.id=g\n${"max.poll.records=1\n".repeat(5000)}`;
returnsVerdict("5000 duplicates of one key", duplicateStorm);
check(
  "5000 duplicates produce one finding, not 5000",
  analyzeKafkaConsumerConfig(duplicateStorm).findings.filter(
    (f) => f.id === "KAFKA_CONSUMER_DUPLICATE_KEY",
  ).length === 1,
);

// Every finding must be renderable: the card shows title, detail and fix, and a
// line of undefined is fine but a line of NaN would print "line NaN".
const allFindings = [
  sensible,
  autoCommitOn,
  latest,
  overBudget,
  badRatio,
  cooperativeOnly,
  withTransactions,
  withCredential,
  units,
  newProtocol,
  fetchSizing,
  analyzeKafkaConsumerConfig(bigSrc),
].flatMap((r) => r.findings);
check(
  "every finding has a non-empty title, detail and fix",
  allFindings.every((f) => f.title.length > 0 && f.detail.length > 0 && f.fix.length > 0),
);
check(
  "no finding carries a NaN or a fractional line number",
  allFindings.every((f) => f.line === undefined || Number.isInteger(f.line)),
  allFindings.filter((f) => f.line !== undefined && !Number.isInteger(f.line)).map((f) => f.id),
);
// House style, asserted rather than trusted. Written as escapes so this file
// does not itself contain the characters it is banning.
check(
  "no finding text contains an em dash or an en dash",
  !allFindings.some((f) => /[\u2013\u2014]/.test(`${f.title}${f.detail}${f.fix}`)),
);

// --- result ------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka consumer lint checks passed`);
} else {
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
