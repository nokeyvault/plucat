// Harness for the replication safety checker.
//
// The tolerance numbers are the product, so they are asserted as numbers rather
// than by looking for words in the output: every case in the header comment of
// kafka-replication.ts has a row here with its exact answer. The two that matter
// most are the pair that looks like a rounding difference and is a production
// outage: RF=3 with min.insync.replicas=2 tolerates one broker failure, RF=3
// with min.insync.replicas=3 tolerates none.
//
// Also asserted, because both were wrong at some point while writing this:
//
//   - acks=1 is reported as data loss whatever min.insync.replicas says, since
//     min.insync.replicas is only enforced for acks=all and acks=-1.
//   - a value Kafka would reject is not read as an absent value. Falling back to
//     the default of 1 for `min.insync.replicas=two` printed a confident table
//     for a broker that does not start.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-replication.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/krep.mjs" && node "$TEMP/krep.mjs"

import {
  analyzeKafkaReplication,
  computeTolerance,
  writesAcceptedAfter,
  MAX_REPLICATION_FACTOR,
} from "./kafka-replication";
import type { AnalysisResult, Finding, Severity } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(`${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
};

const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

const ids = (result: AnalysisResult): string[] => result.findings.map((f) => f.id);
const has = (result: AnalysisResult, id: string): boolean => ids(result).includes(id);
const find = (result: AnalysisResult, id: string): Finding | undefined =>
  result.findings.find((f) => f.id === id);
const severityOf = (result: AnalysisResult, id: string): Severity | undefined =>
  find(result, id)?.severity;
const countAt = (result: AnalysisResult, severity: Severity): number =>
  result.findings.filter((f) => f.severity === severity).length;

/** Runs the analyzer and fails the check rather than the process if it throws. */
const analyze = (label: string, src: string): AnalysisResult => {
  try {
    const result = analyzeKafkaReplication(src);
    check(
      `returns a verdict  ${label}`,
      !!result.verdict && typeof result.verdict.ok === "boolean" && Array.isArray(result.findings),
      result,
    );
    return result;
  } catch (err) {
    check(
      `returns a verdict  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
    return { verdict: { ok: false, title: "threw", detail: "threw" }, findings: [] };
  }
};

// =============================================================================
// 1. the arithmetic, asserted as numbers
// =============================================================================

console.log("\n1. the arithmetic");

// The standard answer, and the number the page exists to state.
eq("RF=3 min=2 acks=all tolerates 1 failure", computeTolerance(3, 2, "all").writeFailures, 1);
eq("RF=3 min=2 acks=all data survives 1 permanent loss", computeTolerance(3, 2, "all").dataFailures, 1);
eq("RF=3 min=2 acks=all commits on 2 replicas", computeTolerance(3, 2, "all").committedCopies, 2);
eq("RF=3 min=2 acks=all is writable", computeTolerance(3, 2, "all").everWritable, true);

// The trap: reaching for safety and getting zero tolerance.
eq("RF=3 min=3 acks=all tolerates 0 failures", computeTolerance(3, 3, "all").writeFailures, 0);
eq("RF=3 min=3 acks=all is still writable while healthy", computeTolerance(3, 3, "all").everWritable, true);
eq("RF=3 min=3 acks=all commits on 3 replicas", computeTolerance(3, 3, "all").committedCopies, 3);
eq("RF=3 min=3 acks=all data survives 2 permanent losses", computeTolerance(3, 3, "all").dataFailures, 2);

// min > RF: never writable, not merely fragile.
eq("RF=3 min=4 acks=all is never writable", computeTolerance(3, 4, "all").everWritable, false);
eq("RF=3 min=4 acks=all commits on nothing", computeTolerance(3, 4, "all").committedCopies, 0);
eq("RF=1 min=2 acks=all is never writable", computeTolerance(1, 2, "all").everWritable, false);

// acks=1: min.insync.replicas is not consulted, so durability is zero and
// write availability is HIGHER than with acks=all. Both halves matter.
eq("RF=3 min=2 acks=1 keeps writing through 2 failures", computeTolerance(3, 2, "leader").writeFailures, 2);
eq("RF=3 min=2 acks=1 guarantees 0 permanent losses", computeTolerance(3, 2, "leader").dataFailures, 0);
eq("RF=3 min=2 acks=1 commits on 1 replica", computeTolerance(3, 2, "leader").committedCopies, 1);
eq("RF=3 min=3 acks=1 is unaffected by min.insync.replicas", computeTolerance(3, 3, "leader").writeFailures, 2);
eq("RF=3 min=4 acks=1 still writes, absurd as that is", computeTolerance(3, 4, "leader").everWritable, true);

// acks=0: nothing is acknowledged, so nothing is guaranteed.
eq("RF=3 acks=0 commits on nothing", computeTolerance(3, 2, "none").committedCopies, 0);
eq("RF=3 acks=0 guarantees 0 permanent losses", computeTolerance(3, 2, "none").dataFailures, 0);

// RF=1.
eq("RF=1 min=1 acks=all tolerates 0 failures", computeTolerance(1, 1, "all").writeFailures, 0);
eq("RF=1 min=1 acks=all guarantees 0 permanent losses", computeTolerance(1, 1, "all").dataFailures, 0);
eq("RF=1 acks=1 tolerates 0 failures", computeTolerance(1, 1, "leader").writeFailures, 0);

// Wider setups, to prove the formula rather than the three-broker special case.
eq("RF=5 min=2 acks=all tolerates 3 failures", computeTolerance(5, 2, "all").writeFailures, 3);
eq("RF=5 min=3 acks=all tolerates 2 failures", computeTolerance(5, 3, "all").writeFailures, 2);
eq("RF=5 min=3 acks=all survives 2 permanent losses", computeTolerance(5, 3, "all").dataFailures, 2);
eq("RF=2 min=2 acks=all tolerates 0 failures", computeTolerance(2, 2, "all").writeFailures, 0);

// An absent min.insync.replicas is 1, and a nonsense one is normalised rather
// than believed: the analyzer refuses to draw a table for those, but the pure
// function must not return a negative tolerance to anything that calls it.
eq("min=0 is floored to 1", computeTolerance(3, 0, "all").writeFailures, 2);
eq("min=-5 is floored to 1", computeTolerance(3, -5, "all").committedCopies, 1);
eq("RF=0 is not writable", computeTolerance(0, 1, "all").everWritable, false);
eq("RF=0 acks=1 is not writable", computeTolerance(0, 1, "leader").everWritable, false);
eq("a fractional RF is floored", computeTolerance(3.9, 2, "all").writeFailures, 1);
eq("NaN does not produce NaN tolerance", computeTolerance(NaN, NaN, "all").writeFailures, 0);

// The per-row predicate the table is built from.
eq("acks=all RF=3 min=2: 0 down, writes accepted", writesAcceptedAfter(0, 3, 2, "all"), true);
eq("acks=all RF=3 min=2: 1 down, writes accepted", writesAcceptedAfter(1, 3, 2, "all"), true);
eq("acks=all RF=3 min=2: 2 down, writes refused", writesAcceptedAfter(2, 3, 2, "all"), false);
eq("acks=all RF=3 min=3: 1 down, writes refused", writesAcceptedAfter(1, 3, 3, "all"), false);
eq("acks=1 RF=3: 2 down, writes accepted", writesAcceptedAfter(2, 3, 2, "leader"), true);
eq("acks=1 RF=3: 3 down, no leader left", writesAcceptedAfter(3, 3, 2, "leader"), false);
eq("the RF ceiling is Kafka's short", MAX_REPLICATION_FACTOR, 32767);

// =============================================================================
// 2. the false-positive gate
// =============================================================================

console.log("\n2. the safe config produces nothing to fix");

const safe = analyze(
  "safe config",
  `# broker or topic config, owned by the platform team
replication.factor=3
min.insync.replicas=2
unclean.leader.election.enable=false

# producer config, owned by the application
acks=all
enable.idempotence=true
`,
);

eq("safe config has no critical findings", countAt(safe, "critical"), 0);
eq("safe config has no high findings", countAt(safe, "high"), 0);
eq("safe config has no medium findings", countAt(safe, "medium"), 0);
eq("safe config passes", safe.verdict.ok, true);
check(
  "safe config states the tolerance in the headline",
  safe.verdict.title.includes("1 broker failure"),
  safe.verdict.title,
);
check(
  "safe config still says what it cannot see",
  has(safe, "KAFKA_REPL_SCOPE") && has(safe, "KAFKA_REPL_RACK_UNKNOWN"),
  ids(safe),
);
check(
  "safe config draws the proportional bar",
  safe.diagram !== undefined && safe.diagram.segments.length === 2,
  safe.diagram,
);
check(
  "the table names the failure count where writes stop",
  (safe.formatted ?? "").includes("refused: NotEnoughReplicasException"),
  safe.formatted,
);

// =============================================================================
// 3. every hazard, with its exact number
// =============================================================================

console.log("\n3. the hazards");

// --- min.insync.replicas equal to the replication factor ---------------------

const equalIsr = analyze(
  "min.insync.replicas equals RF",
  `replication.factor=3\nmin.insync.replicas=3\nacks=all\n`,
);
check("min=RF is reported", has(equalIsr, "KAFKA_REPL_MIN_ISR_EQUALS_RF"), ids(equalIsr));
eq("min=RF is high", severityOf(equalIsr, "KAFKA_REPL_MIN_ISR_EQUALS_RF"), "high");
eq("min=RF does not pass", equalIsr.verdict.ok, false);
check(
  "min=RF headline says zero failures",
  equalIsr.verdict.title.includes("0 broker failures"),
  equalIsr.verdict.title,
);
check(
  "min=RF names the exception a restart produces",
  (find(equalIsr, "KAFKA_REPL_MIN_ISR_EQUALS_RF")?.detail ?? "").includes("NotEnoughReplicasException"),
  find(equalIsr, "KAFKA_REPL_MIN_ISR_EQUALS_RF")?.detail,
);
check(
  "min=RF fix names the value to use",
  (find(equalIsr, "KAFKA_REPL_MIN_ISR_EQUALS_RF")?.fix ?? "").includes("min.insync.replicas=2"),
  find(equalIsr, "KAFKA_REPL_MIN_ISR_EQUALS_RF")?.fix,
);
check(
  "min=RF: the table's first row already refuses writes",
  (equalIsr.formatted ?? "").includes("1      refused: NotEnoughReplicasException"),
  equalIsr.formatted,
);

// acks=1 removes the outage, because min.insync.replicas is not consulted.
const equalIsrAcksOne = analyze(
  "min=RF with acks=1",
  `replication.factor=3\nmin.insync.replicas=3\nacks=1\n`,
);
check(
  "min=RF is not reported when acks=1, because it is not enforced",
  !has(equalIsrAcksOne, "KAFKA_REPL_MIN_ISR_EQUALS_RF"),
  ids(equalIsrAcksOne),
);

// --- min.insync.replicas above the replication factor -----------------------

const aboveIsr = analyze(
  "min.insync.replicas above RF",
  `replication.factor=3\nmin.insync.replicas=4\nacks=all\n`,
);
check("min>RF is reported", has(aboveIsr, "KAFKA_REPL_MIN_ISR_ABOVE_RF"), ids(aboveIsr));
eq("min>RF is critical", severityOf(aboveIsr, "KAFKA_REPL_MIN_ISR_ABOVE_RF"), "critical");
eq("min>RF never writes", aboveIsr.verdict.title, "No write can ever be accepted");
eq("min>RF does not pass", aboveIsr.verdict.ok, false);
check(
  "min>RF draws no proportional bar, because there is no proportion",
  aboveIsr.diagram === undefined,
  aboveIsr.diagram,
);
check(
  "min>RF says so in the worked output",
  (aboveIsr.formatted ?? "").includes("no write is ever accepted"),
  aboveIsr.formatted,
);

// --- acks=1 ------------------------------------------------------------------

const acksOneWithIsr = analyze(
  "acks=1 with min.insync.replicas=2",
  `replication.factor=3\nmin.insync.replicas=2\nacks=1\n`,
);
check("acks=1 is reported", has(acksOneWithIsr, "KAFKA_REPL_ACKS_LEADER_ONLY"), ids(acksOneWithIsr));
eq(
  "acks=1 with a durability claim is critical",
  severityOf(acksOneWithIsr, "KAFKA_REPL_ACKS_LEADER_ONLY"),
  "critical",
);
check(
  "acks=1 says min.insync.replicas is not consulted",
  (find(acksOneWithIsr, "KAFKA_REPL_ACKS_LEADER_ONLY")?.detail ?? "").includes("only enforced for acks=all"),
  find(acksOneWithIsr, "KAFKA_REPL_ACKS_LEADER_ONLY")?.detail,
);
check(
  "acks=1 headline says data is lost by one failure",
  acksOneWithIsr.verdict.title.includes("0 before data can be lost"),
  acksOneWithIsr.verdict.title,
);
check(
  "acks=1 table has data at risk from the first failure",
  (acksOneWithIsr.formatted ?? "").includes("1      accepted                              at risk"),
  acksOneWithIsr.formatted,
);
eq("acks=1 does not pass", acksOneWithIsr.verdict.ok, false);

const acksOneNoIsr = analyze("acks=1 with no min.insync.replicas", `replication.factor=3\nacks=1\n`);
check(
  "acks=1 is reported as data loss with min.insync.replicas absent too",
  has(acksOneNoIsr, "KAFKA_REPL_ACKS_LEADER_ONLY"),
  ids(acksOneNoIsr),
);
eq(
  "acks=1 with nothing claimed is high rather than critical",
  severityOf(acksOneNoIsr, "KAFKA_REPL_ACKS_LEADER_ONLY"),
  "high",
);
check(
  "acks=1 does not also fire the min.insync.replicas=1 finding, which would be noise",
  !has(acksOneNoIsr, "KAFKA_REPL_MIN_ISR_ONE"),
  ids(acksOneNoIsr),
);

// --- acks=0 ------------------------------------------------------------------

const acksZero = analyze("acks=0", `replication.factor=3\nmin.insync.replicas=2\nacks=0\n`);
check("acks=0 is reported", has(acksZero, "KAFKA_REPL_ACKS_NONE"), ids(acksZero));
eq("acks=0 is critical", severityOf(acksZero, "KAFKA_REPL_ACKS_NONE"), "critical");
check(
  "acks=0 table never shows data as safe",
  !(acksZero.formatted ?? "").includes("safe"),
  acksZero.formatted,
);

// --- unclean leader election -------------------------------------------------

const unclean = analyze(
  "unclean leader election on an otherwise safe config",
  `replication.factor=3\nmin.insync.replicas=2\nacks=all\nunclean.leader.election.enable=true\n`,
);
check("unclean election is reported", has(unclean, "KAFKA_REPL_UNCLEAN_ELECTION"), ids(unclean));
eq("unclean election is critical", severityOf(unclean, "KAFKA_REPL_UNCLEAN_ELECTION"), "critical");
eq("unclean election fails an otherwise safe config", unclean.verdict.ok, false);
check(
  "unclean election is named in the verdict, not only in a card",
  unclean.verdict.detail.includes("unclean.leader.election.enable=true"),
  unclean.verdict.detail,
);
eq("unclean election is attributed to its line", find(unclean, "KAFKA_REPL_UNCLEAN_ELECTION")?.line, 4);

// --- replication.factor=1 ----------------------------------------------------

const rfOne = analyze("RF=1", `replication.factor=1\nmin.insync.replicas=1\nacks=all\n`);
check("RF=1 is reported", has(rfOne, "KAFKA_REPL_RF_ONE"), ids(rfOne));
eq("RF=1 is critical", severityOf(rfOne, "KAFKA_REPL_RF_ONE"), "critical");
eq("RF=1 does not pass", rfOne.verdict.ok, false);
check(
  "RF=1 mentions the rolling restart",
  (find(rfOne, "KAFKA_REPL_RF_ONE")?.detail ?? "").includes("rolling restart"),
  find(rfOne, "KAFKA_REPL_RF_ONE")?.detail,
);
check(
  "RF=1 does not fire the min.insync.replicas=1 finding, which is forced there",
  !has(rfOne, "KAFKA_REPL_MIN_ISR_ONE"),
  ids(rfOne),
);
check("RF=1 offers no rack finding either", !has(rfOne, "KAFKA_REPL_RACK_UNKNOWN"), ids(rfOne));

const rfOneSingleBroker = analyze(
  "RF=1 on a one broker cluster",
  `brokers=1\nreplication.factor=1\nmin.insync.replicas=1\nacks=all\n`,
);
eq(
  "RF=1 is high rather than critical when there is only one broker",
  severityOf(rfOneSingleBroker, "KAFKA_REPL_RF_ONE"),
  "high",
);

// --- replication.factor above the broker count -------------------------------

const rfAboveBrokers = analyze(
  "RF above the broker count",
  `brokers=2\nreplication.factor=3\nmin.insync.replicas=2\nacks=all\n`,
);
check("RF>brokers is reported", has(rfAboveBrokers, "KAFKA_REPL_RF_ABOVE_BROKERS"), ids(rfAboveBrokers));
eq("RF>brokers is critical", severityOf(rfAboveBrokers, "KAFKA_REPL_RF_ABOVE_BROKERS"), "critical");
check(
  "RF>brokers names the error topic creation actually fails with",
  (find(rfAboveBrokers, "KAFKA_REPL_RF_ABOVE_BROKERS")?.detail ?? "").includes(
    "InvalidReplicationFactorException",
  ),
  find(rfAboveBrokers, "KAFKA_REPL_RF_ABOVE_BROKERS")?.detail,
);
eq("RF>brokers does not pass", rfAboveBrokers.verdict.ok, false);
check(
  "RF equal to the broker count is not reported",
  !has(
    analyze("RF equals brokers", `brokers=3\nreplication.factor=3\nmin.insync.replicas=2\nacks=all\n`),
    "KAFKA_REPL_RF_ABOVE_BROKERS",
  ),
  "RF=3 with 3 brokers was flagged",
);

// --- min.insync.replicas left at its default ---------------------------------

const isrDefault = analyze("acks=all with no min.insync.replicas", `replication.factor=3\nacks=all\n`);
check("an absent min.insync.replicas is reported", has(isrDefault, "KAFKA_REPL_MIN_ISR_ONE"), ids(isrDefault));
eq("an absent min.insync.replicas is high", severityOf(isrDefault, "KAFKA_REPL_MIN_ISR_ONE"), "high");
eq("acks=all with min defaulting to 1 does not pass", isrDefault.verdict.ok, false);
check(
  "and the table shows data at risk from the first failure",
  (isrDefault.formatted ?? "").includes("not set, defaults to 1"),
  isrDefault.formatted,
);
eq(
  "an explicit min.insync.replicas=1 is the same finding",
  has(analyze("explicit min=1", `replication.factor=3\nmin.insync.replicas=1\nacks=all\n`), "KAFKA_REPL_MIN_ISR_ONE"),
  true,
);

// --- an absent acks, which means different things on different clients -------

const acksAbsentProducer = analyze(
  "producer config with no acks",
  `bootstrap.servers=kafka:9092\nkey.serializer=org.apache.kafka.common.serialization.StringSerializer\nlinger.ms=5\nreplication.factor=3\nmin.insync.replicas=2\n`,
);
check("an absent acks is reported", has(acksAbsentProducer, "KAFKA_REPL_ACKS_ABSENT"), ids(acksAbsentProducer));
eq("an absent acks is high", severityOf(acksAbsentProducer, "KAFKA_REPL_ACKS_ABSENT"), "high");
check(
  "an absent acks is not guessed at in the verdict",
  acksAbsentProducer.verdict.title.includes("1 or 2 broker failures"),
  acksAbsentProducer.verdict.title,
);
check(
  "both readings are worked out rather than one being chosen",
  (acksAbsentProducer.formatted ?? "").includes("Kafka 3.0 or newer") &&
    (acksAbsentProducer.formatted ?? "").includes("older than 3.0"),
  acksAbsentProducer.formatted,
);
eq("an absent acks cannot pass", acksAbsentProducer.verdict.ok, false);
check(
  "an absent acks draws no bar, because there are two answers",
  acksAbsentProducer.diagram === undefined,
  acksAbsentProducer.diagram,
);

const brokerOnly = analyze(
  "broker config with no producer half",
  `broker.id=1\nreplication.factor=3\nmin.insync.replicas=2\nunclean.leader.election.enable=false\n`,
);
check(
  "a broker config on its own says the producer half is missing",
  has(brokerOnly, "KAFKA_REPL_NO_PRODUCER_CONFIG"),
  ids(brokerOnly),
);
check(
  "and does not accuse the producer config of omitting acks",
  !has(brokerOnly, "KAFKA_REPL_ACKS_ABSENT"),
  ids(brokerOnly),
);

const idempotentNoAcks = analyze(
  "enable.idempotence=true with no acks",
  `replication.factor=3\nmin.insync.replicas=2\nenable.idempotence=true\n`,
);
check(
  "enable.idempotence=true settles an absent acks",
  !has(idempotentNoAcks, "KAFKA_REPL_ACKS_ABSENT") && idempotentNoAcks.verdict.ok,
  { ids: ids(idempotentNoAcks), verdict: idempotentNoAcks.verdict },
);
check(
  "and the inputs table says where acks came from",
  (idempotentNoAcks.formatted ?? "").includes("forced by enable.idempotence=true"),
  idempotentNoAcks.formatted,
);

const idempotenceOff = analyze(
  "enable.idempotence=false with no acks",
  `replication.factor=3\nmin.insync.replicas=2\nenable.idempotence=false\n`,
);
check(
  "enable.idempotence=false means acks=1, which is the data loss case",
  has(idempotenceOff, "KAFKA_REPL_ACKS_LEADER_ONLY"),
  ids(idempotenceOff),
);

const idempotenceConflict = analyze(
  "enable.idempotence=true with acks=1",
  `replication.factor=3\nmin.insync.replicas=2\nacks=1\nenable.idempotence=true\n`,
);
check(
  "idempotence with acks=1 is a producer that will not start",
  has(idempotenceConflict, "KAFKA_REPL_IDEMPOTENCE_CONFLICT"),
  ids(idempotenceConflict),
);
eq(
  "and it is critical",
  severityOf(idempotenceConflict, "KAFKA_REPL_IDEMPOTENCE_CONFLICT"),
  "critical",
);

// --- racks -------------------------------------------------------------------

const twoRacks = analyze(
  "RF=3 across 2 racks",
  `replication.factor=3\nmin.insync.replicas=2\nacks=all\nracks=2\nbrokers=6\n`,
);
check("a rack loss that stops writes is reported", has(twoRacks, "KAFKA_REPL_RACK_LOSS"), ids(twoRacks));
eq("a rack loss is high", severityOf(twoRacks, "KAFKA_REPL_RACK_LOSS"), "high");
check(
  "and the arithmetic is stated: 2 of 3 replicas in one rack",
  (twoRacks.formatted ?? "").includes("the largest rack holds 2 replicas"),
  twoRacks.formatted,
);
check(
  "a rack count at least the replication factor is not flagged",
  !has(
    analyze("RF=3 across 3 racks", `replication.factor=3\nmin.insync.replicas=2\nacks=all\nracks=3\n`),
    "KAFKA_REPL_RACK_LOSS",
  ),
  "RF=3 across 3 racks was flagged",
);
check(
  "with a rack count supplied there is no unknown-placement note",
  !has(twoRacks, "KAFKA_REPL_RACK_UNKNOWN"),
  ids(twoRacks),
);
check(
  "a rack finding is not stacked on top of acks=1, which already loses data at one failure",
  !has(
    analyze("acks=1 across 2 racks", `replication.factor=3\nmin.insync.replicas=2\nacks=1\nracks=2\n`),
    "KAFKA_REPL_RACK_LOSS",
  ),
  "acks=1 produced two cards for one fault",
);
check(
  "every replica in one rack is reported whatever acks says",
  has(
    analyze("everything in one rack", `replication.factor=3\nmin.insync.replicas=2\nacks=1\nracks=1\n`),
    "KAFKA_REPL_RACK_LOSS",
  ),
  "racks=1 was not flagged",
);

// --- internal topics ---------------------------------------------------------

const quickstart = analyze(
  "the quickstart internal topic settings",
  `offsets.topic.replication.factor=1\ntransaction.state.log.replication.factor=1\ntransaction.state.log.min.isr=1\nreplication.factor=3\nmin.insync.replicas=2\nacks=all\nbrokers=3\n`,
);
eq(
  "both internal topics are reported",
  quickstart.findings.filter((f) => f.id === "KAFKA_REPL_INTERNAL_TOPIC_RF").length,
  2,
);
eq(
  "an internal topic on one broker is high",
  severityOf(quickstart, "KAFKA_REPL_INTERNAL_TOPIC_RF"),
  "high",
);
eq("and the data topic verdict is still computed", quickstart.verdict.ok, false);

const txnBroken = analyze(
  "transaction log min.isr above its RF",
  `transaction.state.log.replication.factor=2\ntransaction.state.log.min.isr=3\nreplication.factor=3\nmin.insync.replicas=2\nacks=all\n`,
);
check(
  "an unsatisfiable transaction log is reported",
  has(txnBroken, "KAFKA_REPL_TXN_MIN_ISR_ABOVE_RF"),
  ids(txnBroken),
);
eq("and it is critical", severityOf(txnBroken, "KAFKA_REPL_TXN_MIN_ISR_ABOVE_RF"), "critical");

// --- retries and idempotence -------------------------------------------------

const noRetries = analyze(
  "acks=all with retries=0",
  `replication.factor=3\nmin.insync.replicas=2\nacks=all\nretries=0\n`,
);
check("retries=0 is reported", has(noRetries, "KAFKA_REPL_NO_RETRIES"), ids(noRetries));
eq("retries=0 is medium", severityOf(noRetries, "KAFKA_REPL_NO_RETRIES"), "medium");

const idemOffWithAll = analyze(
  "acks=all with idempotence off and retries on",
  `replication.factor=3\nmin.insync.replicas=2\nacks=all\nenable.idempotence=false\nretries=5\n`,
);
check(
  "idempotence off is reported as a duplicate risk, not a loss risk",
  has(idemOffWithAll, "KAFKA_REPL_IDEMPOTENCE_OFF") &&
    severityOf(idemOffWithAll, "KAFKA_REPL_IDEMPOTENCE_OFF") === "low",
  ids(idemOffWithAll),
);

// =============================================================================
// 4. values Kafka would reject
// =============================================================================

console.log("\n4. invalid values are refusals, not defaults");

const isrWord = analyze(
  "min.insync.replicas=two",
  `replication.factor=3\nmin.insync.replicas=two\nacks=all\n`,
);
check("a non-numeric min.insync.replicas is reported", has(isrWord, "KAFKA_REPL_INVALID_NUMBER"), ids(isrWord));
eq("and it is critical", severityOf(isrWord, "KAFKA_REPL_INVALID_NUMBER"), "critical");
eq("and it carries the line", find(isrWord, "KAFKA_REPL_INVALID_NUMBER")?.line, 2);
eq("and the evidence is the line itself", find(isrWord, "KAFKA_REPL_INVALID_NUMBER")?.evidence, "min.insync.replicas=two");
check(
  "a rejected value is not read as the default of 1",
  !has(isrWord, "KAFKA_REPL_MIN_ISR_ONE") && !(isrWord.formatted ?? "").includes("BROKER FAILURES TOLERATED\n\n  counted"),
  { ids: ids(isrWord), formatted: isrWord.formatted },
);
check(
  "and no tolerance is claimed",
  isrWord.verdict.title.includes("not a whole number") && isrWord.verdict.ok === false,
  isrWord.verdict,
);

const isrZero = analyze("min.insync.replicas=0", `replication.factor=3\nmin.insync.replicas=0\nacks=all\n`);
check("min.insync.replicas=0 is out of range", has(isrZero, "KAFKA_REPL_INVALID_NUMBER"), ids(isrZero));

const rfNegative = analyze("replication.factor=-1", `replication.factor=-1\nacks=all\n`);
check("a negative replication factor is reported", has(rfNegative, "KAFKA_REPL_INVALID_NUMBER"), ids(rfNegative));
check(
  "and no table is drawn",
  (rfNegative.formatted ?? "").includes("Cannot be worked out"),
  rfNegative.formatted,
);

const rfHuge = analyze("replication.factor=1000000", `replication.factor=1000000\nmin.insync.replicas=2\nacks=all\n`);
check(
  "a replication factor past the short ceiling is reported",
  has(rfHuge, "KAFKA_REPL_INVALID_NUMBER"),
  ids(rfHuge),
);

const rfBig = analyze("replication.factor=9999", `replication.factor=9999\nmin.insync.replicas=2\nacks=all\n`);
check(
  "a legal but absurd replication factor still produces a bounded table",
  (rfBig.formatted ?? "").split("\n").length < 60,
  (rfBig.formatted ?? "").split("\n").length,
);
check(
  "and says the rows were truncated rather than stopping silently",
  (rfBig.formatted ?? "").includes("further rows say the same thing"),
  rfBig.formatted,
);

const rfFractional = analyze("replication.factor=2.5", `replication.factor=2.5\nacks=all\n`);
check("a fractional replication factor is reported", has(rfFractional, "KAFKA_REPL_INVALID_NUMBER"), ids(rfFractional));

// "3.0" parses to the integer 3 in JavaScript and is refused by
// Integer.parseInt, so the written form has to be checked rather than the value.
const rfDecimalZero = analyze("replication.factor=3.0", `replication.factor=3.0\nmin.insync.replicas=2\nacks=all\n`);
check(
  "a decimal that happens to be whole is still reported",
  has(rfDecimalZero, "KAFKA_REPL_INVALID_NUMBER"),
  ids(rfDecimalZero),
);
check(
  "and no tolerance is claimed for it",
  !rfDecimalZero.verdict.ok && (rfDecimalZero.formatted ?? "").includes("Cannot be worked out"),
  rfDecimalZero.verdict,
);
const isrTrailingSpace = analyze(
  "min.insync.replicas with a trailing space",
  "replication.factor=3\nmin.insync.replicas=2 \nacks=all\n",
);
check(
  "trailing whitespace on a value does not make it invalid",
  !has(isrTrailingSpace, "KAFKA_REPL_INVALID_NUMBER") && isrTrailingSpace.verdict.ok,
  { ids: ids(isrTrailingSpace), verdict: isrTrailingSpace.verdict },
);

const acksTwo = analyze("acks=2", `replication.factor=3\nmin.insync.replicas=2\nacks=2\n`);
check("acks=2 is reported", has(acksTwo, "KAFKA_REPL_INVALID_ACKS"), ids(acksTwo));
eq("acks=2 is critical", severityOf(acksTwo, "KAFKA_REPL_INVALID_ACKS"), "critical");
check(
  "acks=2 is not treated as an absent acks",
  !has(acksTwo, "KAFKA_REPL_ACKS_ABSENT") && !(acksTwo.formatted ?? "").includes("Kafka 3.0 or newer"),
  { ids: ids(acksTwo), formatted: acksTwo.formatted },
);

const acksUpper = analyze("acks=ALL", `replication.factor=3\nmin.insync.replicas=2\nacks=ALL\n`);
check("the casing of acks is reported", has(acksUpper, "KAFKA_REPL_ACKS_CASE"), ids(acksUpper));
check(
  "and the arithmetic still treats it as all",
  acksUpper.verdict.title.includes("1 broker failure"),
  acksUpper.verdict.title,
);

const uncleanYes = analyze(
  "unclean.leader.election.enable=yes",
  `replication.factor=3\nmin.insync.replicas=2\nacks=all\nunclean.leader.election.enable=yes\n`,
);
check("a non-boolean is reported", has(uncleanYes, "KAFKA_REPL_INVALID_BOOLEAN"), ids(uncleanYes));
eq("and it is critical", severityOf(uncleanYes, "KAFKA_REPL_INVALID_BOOLEAN"), "critical");
check(
  "and it is not read as false",
  !uncleanYes.verdict.ok,
  uncleanYes.verdict,
);

// =============================================================================
// 5. the shared properties parser is actually being used
// =============================================================================

console.log("\n5. the input is read as a .properties file");

const realistic = analyze(
  "a real client.properties with a continued JAAS line",
  `bootstrap.servers=b1:9093,b2:9093
security.protocol=SASL_SSL
sasl.mechanism=PLAIN
sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required \\
  username="svc" \\
  password="p=ss:word";
acks : 1
min.insync.replicas 2
replication.factor=3
`,
);
check(
  "the continued value does not swallow the acks line",
  has(realistic, "KAFKA_REPL_ACKS_LEADER_ONLY"),
  ids(realistic),
);
check(
  "a colon separator is read",
  realistic.verdict.title.includes("2 broker failures"),
  realistic.verdict.title,
);
check(
  "a bare whitespace separator is read",
  (realistic.formatted ?? "").includes("min.insync.replicas"),
  realistic.formatted,
);
eq(
  "the acks line is attributed past the continuation",
  find(realistic, "KAFKA_REPL_ACKS_LEADER_ONLY")?.line,
  7,
);

const duplicated = analyze(
  "acks set twice",
  `replication.factor=3\nmin.insync.replicas=2\nacks=all\nacks=1\n`,
);
check("a duplicate key is reported", has(duplicated, "KAFKA_REPL_DUPLICATE_KEY"), ids(duplicated));
check(
  "and the last value is the one used",
  has(duplicated, "KAFKA_REPL_ACKS_LEADER_ONLY"),
  ids(duplicated),
);

const commented = analyze(
  "the setting is commented out",
  `replication.factor=3\nmin.insync.replicas=2\n# acks=all\nacks=1\n`,
);
check(
  "a commented line is not read as config",
  has(commented, "KAFKA_REPL_ACKS_LEADER_ONLY") && !has(commented, "KAFKA_REPL_DUPLICATE_KEY"),
  ids(commented),
);

// =============================================================================
// 6. hostile input: a verdict every time
// =============================================================================

console.log("\n6. hostile input");

const empty = analyze("empty", "");
eq("empty input returns a failing verdict", empty.verdict.ok, false);
eq("empty input invents no findings", empty.findings.length, 0);

analyze("whitespace only", "   \n\t\n  ");
analyze("a comment only", "# nothing here\n! nor here\n");

const garbage = analyze("prose", "the quick brown fox jumps over the lazy dog\n");
eq("prose returns a failing verdict", garbage.verdict.ok, false);
eq("prose invents no findings", garbage.findings.length, 0);

analyze("a JSON document", `{"replication.factor": 3, "acks": "all"}`);
analyze("YAML", "replication:\n  factor: 3\n");
analyze("an HTML injection attempt", `acks=<img src=x onerror=alert(1)>\nreplication.factor=<script>\n`);
analyze("a null byte", `acks=all\u0000\nreplication.factor=3\n`);
analyze("only separators", "=\n:\n===\n");
analyze("a key with no value", "acks=\nmin.insync.replicas=\nreplication.factor=\n");
analyze("a value with no key", "=all\n");
analyze("Windows line endings", "replication.factor=3\r\nmin.insync.replicas=2\r\nacks=all\r\n");
analyze("a BOM", "\ufeffreplication.factor=3\nacks=all\n");
analyze("unicode keys", "replicación.factor=3\nacks=all\n");
analyze("scientific notation", "replication.factor=1e3\nmin.insync.replicas=2\nacks=all\n");
analyze("a very large number", `replication.factor=${"9".repeat(400)}\nacks=all\n`);
analyze("Infinity", "replication.factor=Infinity\nacks=all\n");
analyze("a trailing continuation backslash", "replication.factor=3\nacks=all\\");
analyze("10000 lines", Array.from({ length: 10000 }, (_, i) => `key.${i}=${i}`).join("\n"));
analyze("one very long line", `acks=${"a".repeat(100000)}`);
analyze("every read key at once, all invalid", [
  "replication.factor=x",
  "default.replication.factor=y",
  "min.insync.replicas=z",
  "acks=maybe",
  "enable.idempotence=perhaps",
  "unclean.leader.election.enable=sometimes",
  "brokers=lots",
  "racks=some",
  "retries=none",
  "offsets.topic.replication.factor=w",
  "transaction.state.log.replication.factor=v",
  "transaction.state.log.min.isr=u",
].join("\n"));

const emptyAcks = analyze("acks with an empty value", `replication.factor=3\nmin.insync.replicas=2\nacks=\n`);
check(
  "an empty acks is treated as absent rather than invalid",
  has(emptyAcks, "KAFKA_REPL_ACKS_ABSENT"),
  ids(emptyAcks),
);

const defaultRf = analyze(
  "default.replication.factor stands in for replication.factor",
  `default.replication.factor=2\nmin.insync.replicas=2\nacks=all\n`,
);
check(
  "the broker default is read when the topic setting is absent",
  defaultRf.verdict.title.includes("0 broker failures"),
  defaultRf.verdict.title,
);
check(
  "and it is named as the key that was read",
  (defaultRf.formatted ?? "").includes("default.replication.factor"),
  defaultRf.formatted,
);

// Every finding must carry a fix and a resource, or the card renders half empty.
const allResults = [
  safe, equalIsr, aboveIsr, acksOneWithIsr, acksZero, unclean, rfOne, rfAboveBrokers,
  isrDefault, acksAbsentProducer, brokerOnly, twoRacks, quickstart, txnBroken, noRetries,
  isrWord, acksTwo, uncleanYes, realistic, duplicated, idempotenceConflict, idemOffWithAll,
];
const allFindings = allResults.flatMap((r) => r.findings);
check(
  "every finding has a title, a resource, a detail and a fix",
  allFindings.every((f) => f.title && f.resource && f.detail && f.fix),
  allFindings.filter((f) => !(f.title && f.resource && f.detail && f.fix)).map((f) => f.id),
);
check(
  "no finding text contains an em dash or en dash",
  !allFindings.some((f) =>
    /[\u2013\u2014]/.test(`${f.title}${f.detail}${f.fix}${f.resource}${f.evidence ?? ""}`),
  ),
  allFindings.filter((f) => /[\u2013\u2014]/.test(`${f.title}${f.detail}${f.fix}`)).map((f) => f.id),
);
check(
  "no verdict or worked output contains an em dash or en dash",
  !allResults.some((r) =>
    /[\u2013\u2014]/.test(`${r.verdict.title}${r.verdict.detail}${r.formatted ?? ""}`),
  ),
  "a dash reached the output",
);
check(
  "no finding text says a tolerance of NaN or undefined",
  !allFindings.some((f) => /NaN|undefined/.test(`${f.title}${f.detail}${f.fix}`)),
  allFindings.filter((f) => /NaN|undefined/.test(`${f.title}${f.detail}${f.fix}`)).map((f) => f.id),
);
// Plain English is part of being trusted about the numbers next to it. Every
// one of these was in the output on the first run.
check(
  "nothing is pluralised by bolting an s onto an irregular word",
  !allResults.some((r) =>
    /losss|copys|propertys|lossses/.test(`${r.formatted ?? ""}${r.verdict.detail}${r.findings.map((f) => f.detail + f.fix).join("")}`),
  ),
  "a mis-pluralised word reached the output",
);
check(
  "zero permanent losses reads correctly",
  (acksOneWithIsr.formatted ?? "").includes("it survives 0 permanent losses"),
  acksOneWithIsr.formatted,
);
check(
  "one permanent loss reads correctly",
  (safe.formatted ?? "").includes("it survives 1 permanent loss"),
  safe.formatted,
);
check(
  "a topic that never accepts a write has nothing acknowledged to lose",
  (aboveIsr.formatted ?? "").includes("none acknowledged") &&
    !(aboveIsr.formatted ?? "").includes("at risk"),
  aboveIsr.formatted,
);
check(
  "no worked output says NaN or undefined",
  !allResults.some((r) => /NaN|undefined/.test(`${r.formatted ?? ""}${r.verdict.title}${r.verdict.detail}`)),
  "NaN or undefined reached the output",
);

// --- result ------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} replication checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
