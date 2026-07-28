// Harness for the two assignment visualizers.
//
// The assignor half is worth asserting hard because the algorithms are Kafka's, not
// an approximation, and the whole value of the page is that the answer matches what
// the coordinator would hand out. Every expected assignment below is written out by
// hand from the algorithm rather than from running the code.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. range's remainder goes to the FIRST members     6 over 3 is even and cannot
//                                                       tell that from any other
//                                                       rule, so 7 over 3 is used
//   2. range is per topic                              the reason the same member
//                                                       gets partition 0 of every
//                                                       topic
//   3. round robin deals across topics                 a different answer from range
//                                                       for the same input
//   4. sticky matches round robin on a FIRST assignment and the report says so rather
//                                                       than implying stickiness is
//                                                       visible
//   5. leadership skew, with replicas even             the finding a replica-count
//                                                       check cannot make
//   6. rack violation, and the negative control
//   7. hostile input returns a verdict
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-assign.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/assign.mjs" \
//     && node "$TEMP/assign.mjs"

import {
  analyzeGroupAssignment,
  analyzePartitionAssignment,
  assignRange,
  assignRoundRobin,
  assignSticky,
  computePartitionAssignment,
  parseAssignments,
  type Assignor,
} from "./kafka-assign";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string): boolean => ids(r).includes(id);
const sev = (r: AnalysisResult, id: string): string =>
  r.findings.find((f) => f.id === id)?.severity ?? "(absent)";
const body = (r: AnalysisResult): string => r.formatted ?? "";

/** An assignment as `member:p1 p2` strings, so an expectation reads like the answer. */
const shape = (result: Array<{ member: string; partitions: string[] }>): string =>
  result.map((a) => `${a.member}:${a.partitions.join(" ")}`).join(" | ");

const MEMBERS3 = ["m0", "m1", "m2"];

// ---------------------------------------------------------------------------
// 1. RangeAssignor
// ---------------------------------------------------------------------------

// 6 over 3 divides evenly, so it is the case that cannot distinguish anything.
check(
  "range over an even split gives contiguous blocks",
  shape(assignRange(MEMBERS3, new Map([["t", 6]]))) === "m0:t-0 t-1 | m1:t-2 t-3 | m2:t-4 t-5",
  shape(assignRange(MEMBERS3, new Map([["t", 6]]))),
);

// 7 over 3 is where the remainder rule shows. Kafka gives the extra partition to
// the FIRST members, so m0 gets three and the others two. A rule that gave the
// remainder to the last member would produce m0:0,1 m1:2,3 m2:4,5,6.
check(
  "range gives the remainder to the first members",
  shape(assignRange(MEMBERS3, new Map([["t", 7]]))) === "m0:t-0 t-1 t-2 | m1:t-3 t-4 | m2:t-5 t-6",
  shape(assignRange(MEMBERS3, new Map([["t", 7]]))),
);
check(
  "range with two extra spreads them over the first two members",
  shape(assignRange(MEMBERS3, new Map([["t", 8]]))) === "m0:t-0 t-1 t-2 | m1:t-3 t-4 t-5 | m2:t-6 t-7",
  shape(assignRange(MEMBERS3, new Map([["t", 8]]))),
);

// Per topic, which is the behaviour that concentrates partition 0 on one member.
check(
  "range restarts from the first member for every topic",
  shape(assignRange(MEMBERS3, new Map([["a", 3], ["b", 3]]))) === "m0:a-0 b-0 | m1:a-1 b-1 | m2:a-2 b-2",
  shape(assignRange(MEMBERS3, new Map([["a", 3], ["b", 3]]))),
);
check(
  "so with two 2-partition topics the third member gets nothing",
  shape(assignRange(MEMBERS3, new Map([["a", 2], ["b", 2]]))) === "m0:a-0 b-0 | m1:a-1 b-1 | m2:",
  shape(assignRange(MEMBERS3, new Map([["a", 2], ["b", 2]]))),
);

// More members than partitions leaves the tail idle rather than erroring.
check(
  "range with more members than partitions leaves the tail empty",
  shape(assignRange(MEMBERS3, new Map([["t", 2]]))) === "m0:t-0 | m1:t-1 | m2:",
  shape(assignRange(MEMBERS3, new Map([["t", 2]]))),
);
check("range with one member takes everything", shape(assignRange(["m0"], new Map([["t", 4]]))) === "m0:t-0 t-1 t-2 t-3");

// Members are sorted, as the coordinator sorts them, so input order cannot change
// the answer.
check(
  "range sorts members, so input order does not matter",
  shape(assignRange(["m2", "m0", "m1"], new Map([["t", 7]]))) === shape(assignRange(MEMBERS3, new Map([["t", 7]]))),
);

// ---------------------------------------------------------------------------
// 2. RoundRobinAssignor
// ---------------------------------------------------------------------------

check(
  "round robin deals one at a time",
  shape(assignRoundRobin(MEMBERS3, new Map([["t", 7]]))) === "m0:t-0 t-3 t-6 | m1:t-1 t-4 | m2:t-2 t-5",
  shape(assignRoundRobin(MEMBERS3, new Map([["t", 7]]))),
);
// Across topics it keeps dealing rather than restarting, which is exactly where it
// differs from range and why it balances better.
check(
  "round robin does not restart per topic",
  shape(assignRoundRobin(MEMBERS3, new Map([["a", 2], ["b", 2]]))) === "m0:a-0 b-1 | m1:a-1 | m2:b-0",
  shape(assignRoundRobin(MEMBERS3, new Map([["a", 2], ["b", 2]]))),
);
check(
  "and it differs from range on that input",
  shape(assignRoundRobin(MEMBERS3, new Map([["a", 2], ["b", 2]]))) !==
    shape(assignRange(MEMBERS3, new Map([["a", 2], ["b", 2]]))),
);
check(
  "where range leaves a member idle, round robin does not",
  assignRoundRobin(MEMBERS3, new Map([["a", 2], ["b", 2]])).every((a) => a.partitions.length > 0),
  shape(assignRoundRobin(MEMBERS3, new Map([["a", 2], ["b", 2]]))),
);

// ---------------------------------------------------------------------------
// 3. Sticky, on a first assignment
// ---------------------------------------------------------------------------

// With nothing to preserve, sticky is a pure balance, which produces the same
// counts as round robin. Asserted as counts rather than as identical sets, because
// the two need not agree on which partition goes where.
const stickyCounts = assignSticky(MEMBERS3, new Map([["t", 7]])).map((a) => a.partitions.length);
const rrCounts = assignRoundRobin(MEMBERS3, new Map([["t", 7]])).map((a) => a.partitions.length);
check("sticky balances to the same counts as round robin on a first assignment", stickyCounts.join(",") === rrCounts.join(","), `${stickyCounts} vs ${rrCounts}`);
check("sticky never leaves a member more than one ahead", Math.max(...stickyCounts) - Math.min(...stickyCounts) <= 1, String(stickyCounts));
check(
  "sticky is deterministic, since ties go to the lowest member",
  shape(assignSticky(MEMBERS3, new Map([["t", 7]]))) === shape(assignSticky(["m2", "m1", "m0"], new Map([["t", 7]]))),
);

// And the report has to say that stickiness is not what is being shown.
const stickyReport = analyzeGroupAssignment({ members: MEMBERS3, topics: new Map([["t", 6]]), assignor: "sticky" });
check("the sticky report admits stickiness is invisible here", has(stickyReport, "KGASSIGN_STICKY_FIRST"), ids(stickyReport).join(", "));
check(
  "explaining that the advantage shows on the second assignment",
  (stickyReport.findings.find((f) => f.id === "KGASSIGN_STICKY_FIRST")?.detail ?? "").includes("second assignment"),
);
check("and it is info rather than a problem", sev(stickyReport, "KGASSIGN_STICKY_FIRST") === "info");
check("and sticky raises no eager warning", !has(stickyReport, "KGASSIGN_EAGER"), ids(stickyReport).join(", "));

// ---------------------------------------------------------------------------
// 4. Group assignment findings
// ---------------------------------------------------------------------------

const group = (members: string[], topics: Array<[string, number]>, assignor: Assignor = "range") =>
  analyzeGroupAssignment({ members, topics: new Map(topics), assignor });

const evenGroup = group(MEMBERS3, [["t", 6]], "sticky");
check("an even group passes", evenGroup.verdict.ok || ids(evenGroup).every((id) => id === "KGASSIGN_STICKY_FIRST"), `${evenGroup.verdict.title} ${ids(evenGroup).join(", ")}`);

const idleGroup = group(["m0", "m1", "m2", "m3"], [["t", 2]]);
check("idle members are reported", has(idleGroup, "KGASSIGN_IDLE"), ids(idleGroup).join(", "));
check("at high", sev(idleGroup, "KGASSIGN_IDLE") === "high");
check(
  "and named as adding rebalance time while consuming nothing",
  (idleGroup.findings.find((f) => f.id === "KGASSIGN_IDLE")?.detail ?? "").includes("join barrier"),
);
check("a group with work for everyone raises no idle finding", !has(group(MEMBERS3, [["t", 6]]), "KGASSIGN_IDLE"));

check(
  "range across several topics is flagged as concentrating the low partitions",
  has(group(MEMBERS3, [["a", 3], ["b", 3]]), "KGASSIGN_RANGE_MULTITOPIC"),
);
check("and on a single topic it is not", !has(group(MEMBERS3, [["t", 6]]), "KGASSIGN_RANGE_MULTITOPIC"));

check("range is flagged as eager", has(group(MEMBERS3, [["t", 6]], "range"), "KGASSIGN_EAGER"));
check("round robin is flagged as eager", has(group(MEMBERS3, [["t", 6]], "roundrobin"), "KGASSIGN_EAGER"));
check(
  "and the fix names the two-deploy switch",
  (group(MEMBERS3, [["t", 6]], "range").findings.find((f) => f.id === "KGASSIGN_EAGER")?.fix ?? "").includes("both assignors"),
);

// The comparison is always in the output, whichever assignor was chosen.
const comparison = body(group(MEMBERS3, [["a", 2], ["b", 2]], "range"));
check("the report compares all three assignors", ["range", "roundrobin", "sticky"].every((name) => comparison.includes(name)), comparison);
check("and names the class of the chosen one", body(group(MEMBERS3, [["t", 6]], "sticky")).includes("CooperativeStickyAssignor"));

check("no members is refused", !group([], [["t", 6]]).verdict.ok);
check("no topics is refused", !group(MEMBERS3, []).verdict.ok);

// ---------------------------------------------------------------------------
// 5. Partition assignment parsing
// ---------------------------------------------------------------------------

const DESCRIBE = `Topic: orders	TopicId: abc	PartitionCount: 3	ReplicationFactor: 3	Configs: min.insync.replicas=2
	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3
	Topic: orders	Partition: 1	Leader: 2	Replicas: 2,3,1	Isr: 2,3,1
	Topic: orders	Partition: 2	Leader: 3	Replicas: 3,1,2	Isr: 3,1`;

const described = parseAssignments(DESCRIBE);
check("a --describe paste parses three partitions", described.assignments.length === 3, JSON.stringify(described));
check("with replicas in order", described.assignments[1].replicas.join(",") === "2,3,1", String(described.assignments[1].replicas));
check("the leader read", described.assignments[1].leader === 2, String(described.assignments[1].leader));
check("the ISR read", described.assignments[2].isr?.join(",") === "3,1", String(described.assignments[2].isr));
check("and the topic summary line skipped rather than reported", described.unparsed.length === 0, described.unparsed.join(" | "));

const REASSIGN = '{"version":1,"partitions":[{"topic":"orders","partition":0,"replicas":[1,2,3]},{"topic":"orders","partition":1,"replicas":[2,3,1]}]}';
const reassign = parseAssignments(REASSIGN);
check("a reassignment JSON parses", reassign.assignments.length === 2, JSON.stringify(reassign));
check("with no leader, since the JSON has none", reassign.assignments[0].leader === undefined);
check("broken JSON is reported", parseAssignments("{not json").unparsed.length === 1);

// A line that is neither a summary nor a partition must be reported rather than
// dropped. Skipping everything without "Partition:" silently is the difference,
// and it hides a paste that was not what the user thought it was.
const WITH_JUNK = `hello there
	Topic: t	Partition: 0	Replicas: 1,2	Isr: 1,2`;
const withJunk = parseAssignments(WITH_JUNK);
check("a junk line is reported as unparsed", withJunk.unparsed.length === 1, JSON.stringify(withJunk.unparsed));
check("while the real partition still parses", withJunk.assignments.length === 1, JSON.stringify(withJunk.assignments));
const junkReport = analyzePartitionAssignment({ src: WITH_JUNK, racks: new Map() });
check("and the report says a line was skipped", has(junkReport, "KASSIGN_UNPARSED"), ids(junkReport).join(", "));
// A summary line, by contrast, is expected and must not be reported.
check(
  "the topic summary line is not reported as junk",
  parseAssignments(DESCRIBE).unparsed.length === 0,
  parseAssignments(DESCRIBE).unparsed.join(" | "),
);

// ---------------------------------------------------------------------------
// 6. Leadership skew, with replicas perfectly even
// ---------------------------------------------------------------------------
//
// This is the case the tool exists for. Three partitions, RF 3, so every broker
// holds exactly three replicas: replica count cannot distinguish anything. Every
// list starts with broker 1, so broker 1 is the preferred leader for all three.

const SKEWED = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3
	Topic: orders	Partition: 1	Leader: 1	Replicas: 1,3,2	Isr: 1,3,2
	Topic: orders	Partition: 2	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3`;

const skewedParsed = parseAssignments(SKEWED);
const skewedResult = computePartitionAssignment(skewedParsed.assignments, new Map());
check("replicas are perfectly even", [1, 2, 3].every((b) => skewedResult.replicaLoad.get(b) === 3), JSON.stringify([...skewedResult.replicaLoad]));
check("and leadership is entirely on broker 1", skewedResult.leaderLoad.get(1) === 3 && skewedResult.leaderLoad.get(2) === undefined, JSON.stringify([...skewedResult.leaderLoad]));

const skewedReport = analyzePartitionAssignment({ src: SKEWED, racks: new Map() });
check("leadership skew is reported", has(skewedReport, "KASSIGN_LEADER_SKEW"), ids(skewedReport).join(", "));
check("at high", sev(skewedReport, "KASSIGN_LEADER_SKEW") === "high");
check("and replica skew is not, because there is none", !has(skewedReport, "KASSIGN_REPLICA_SKEW"), ids(skewedReport).join(", "));
check(
  "the reason given is that leadership is the load",
  (skewedReport.findings.find((f) => f.id === "KASSIGN_LEADER_SKEW")?.detail ?? "").includes("leadership is the load"),
);

// The negative control: rotate the first replica and the finding must clear.
const BALANCED = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3
	Topic: orders	Partition: 1	Leader: 2	Replicas: 2,3,1	Isr: 2,3,1
	Topic: orders	Partition: 2	Leader: 3	Replicas: 3,1,2	Isr: 3,1,2`;
const balanced = analyzePartitionAssignment({ src: BALANCED, racks: new Map() });

// A genuinely FINITE skew above the threshold, which neither the even case nor the
// infinite one exercises. Every broker has to lead at least one partition, or the
// minimum is zero and the ratio is Infinity: the first attempt at this test had
// broker 3 leading nothing and was therefore another infinite case in disguise,
// which is why raising the threshold from 1.5 to 50 still survived.
//
// Four partitions, preferred leaders 1, 1, 2, 3. So broker 1 leads two and the
// others lead one each: a ratio of exactly 2, over the 1.5 threshold and far below
// 50. Replicas are 4 on every broker, so replica skew is 1 and cannot be what fires.
const FINITE_SKEW = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3
	Topic: orders	Partition: 1	Leader: 1	Replicas: 1,3,2	Isr: 1,3,2
	Topic: orders	Partition: 2	Leader: 2	Replicas: 2,1,3	Isr: 2,1,3
	Topic: orders	Partition: 3	Leader: 3	Replicas: 3,1,2	Isr: 3,1,2`;
const finiteSkew = computePartitionAssignment(parseAssignments(FINITE_SKEW).assignments, new Map());
check("broker 1 leads two of four", finiteSkew.leaderLoad.get(1) === 2, JSON.stringify([...finiteSkew.leaderLoad]));
check("broker 2 leads one", finiteSkew.leaderLoad.get(2) === 1, JSON.stringify([...finiteSkew.leaderLoad]));
check("broker 3 leads one, so the minimum is not zero", finiteSkew.leaderLoad.get(3) === 1, JSON.stringify([...finiteSkew.leaderLoad]));
check("and replicas are even, so replica skew cannot be what fires", [1, 2, 3].every((b) => finiteSkew.replicaLoad.get(b) === 4), JSON.stringify([...finiteSkew.replicaLoad]));
const finiteReport = analyzePartitionAssignment({ src: FINITE_SKEW, racks: new Map() });
check("a finite leadership skew of 2 is reported", has(finiteReport, "KASSIGN_LEADER_SKEW"), ids(finiteReport).join(", "));
check("with the ratio in the title rather than a phrase", /2\.00x/.test(finiteReport.findings.find((f) => f.id === "KASSIGN_LEADER_SKEW")?.title ?? ""), finiteReport.findings.find((f) => f.id === "KASSIGN_LEADER_SKEW")?.title);
check("and no replica skew finding", !has(finiteReport, "KASSIGN_REPLICA_SKEW"), ids(finiteReport).join(", "));

// And a skew just under the threshold must not fire, or the threshold means nothing.
// Three partitions, broker 1 leads two and broker 2 leads one: a ratio of 2, which
// is over 1.5. Six partitions split 3/3 is a ratio of 1, which is not.
const MILD = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2	Isr: 1,2
	Topic: orders	Partition: 1	Leader: 2	Replicas: 2,1	Isr: 2,1`;
const mild = analyzePartitionAssignment({ src: MILD, racks: new Map() });
check("an even two-partition spread raises no skew finding", !has(mild, "KASSIGN_LEADER_SKEW"), ids(mild).join(", "));
check("rotating the first replica clears the skew finding", !has(balanced, "KASSIGN_LEADER_SKEW"), ids(balanced).join(", "));
check("and the balanced set passes", balanced.verdict.ok, `${balanced.verdict.title} ${ids(balanced).join(", ")}`);

// Preferred against actual, which only a --describe paste can show.
const MOVED = `	Topic: orders	Partition: 0	Leader: 2	Replicas: 1,2,3	Isr: 1,2,3
	Topic: orders	Partition: 1	Leader: 3	Replicas: 2,3,1	Isr: 2,3,1
	Topic: orders	Partition: 2	Leader: 1	Replicas: 3,1,2	Isr: 3,1,2`;
const moved = analyzePartitionAssignment({ src: MOVED, racks: new Map() });
check("leadership away from the preferred replica is reported", has(moved, "KASSIGN_NOT_PREFERRED"), ids(moved).join(", "));
check("and the preferred election is named as the fix", (moved.findings.find((f) => f.id === "KASSIGN_NOT_PREFERRED")?.fix ?? "").includes("kafka-leader-election"));
check("a reassignment JSON raises no such finding, having no leaders", !has(analyzePartitionAssignment({ src: REASSIGN, racks: new Map() }), "KASSIGN_NOT_PREFERRED"));
check("and the report omits the leading-now column then", !body(analyzePartitionAssignment({ src: REASSIGN, racks: new Map() })).includes("Leading now"));

// ---------------------------------------------------------------------------
// 7. Racks, duplicates, replication factor
// ---------------------------------------------------------------------------

const racks = new Map([
  [1, "a"],
  [2, "a"],
  [3, "b"],
]);
// Partition 0 on brokers 1 and 2 is entirely in rack a, with rack b unused.
const RACK_BAD = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2	Isr: 1,2`;
const rackBad = analyzePartitionAssignment({ src: RACK_BAD, racks });
check("a partition inside one rack is reported", has(rackBad, "KASSIGN_RACK"), ids(rackBad).join(", "));
check("as losing every copy with the rack", (rackBad.findings.find((f) => f.id === "KASSIGN_RACK")?.detail ?? "").includes("loses every copy"));
const RACK_OK = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,3	Isr: 1,3`;
check("spreading across racks clears it", !has(analyzePartitionAssignment({ src: RACK_OK, racks }), "KASSIGN_RACK"));
check("and with no racks given the check is skipped", !has(analyzePartitionAssignment({ src: RACK_BAD, racks: new Map() }), "KASSIGN_RACK"));
// Three replicas over two racks cannot use three racks, so it must not be flagged.
const RACK_THREE = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3`;
check(
  "a replication factor above the rack count is not a violation",
  !has(analyzePartitionAssignment({ src: RACK_THREE, racks }), "KASSIGN_RACK"),
  ids(analyzePartitionAssignment({ src: RACK_THREE, racks })).join(", "),
);

const DUPLICATE = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,1,2	Isr: 1,2`;
check("a broker listed twice is critical", sev(analyzePartitionAssignment({ src: DUPLICATE, racks: new Map() }), "KASSIGN_DUPLICATE_REPLICA") === "critical");

const RF_ONE = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1	Isr: 1`;
check("a single replica is critical", sev(analyzePartitionAssignment({ src: RF_ONE, racks: new Map() }), "KASSIGN_RF_ONE") === "critical");
const MIXED_RF = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3
	Topic: orders	Partition: 1	Leader: 2	Replicas: 2,3	Isr: 2,3`;
check("mixed replication factors are reported", has(analyzePartitionAssignment({ src: MIXED_RF, racks: new Map() }), "KASSIGN_MIXED_RF"));
check("and a uniform set is not", !has(balanced, "KASSIGN_MIXED_RF"), ids(balanced).join(", "));

const UNDER = `	Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1`;
check("an under-replicated partition is reported", has(analyzePartitionAssignment({ src: UNDER, racks: new Map() }), "KASSIGN_UNDER_REPLICATED"));

// ---------------------------------------------------------------------------
// 8. Diagrams
// ---------------------------------------------------------------------------

for (const [label, result] of [
  ["partition", skewedReport],
  ["group", stickyReport],
] as Array<[string, AnalysisResult]>) {
  const diagram = result.diagram;
  check(`${label} diagram exists`, diagram !== undefined && diagram !== null);
  if (diagram === undefined || diagram === null) continue;
  const sizes = diagram.segments.map((s) => s.size).concat(
    (diagram.tracks?.rows ?? []).flatMap((row) => row.spans.map((s) => s.size)),
  );
  check(`${label} diagram sizes are all finite`, sizes.every((s) => Number.isFinite(s)), JSON.stringify(sizes));
  check(`${label} diagram has a caption`, diagram.caption.trim() !== "");
  check(`${label} diagram has no dash`, !/[–—]/.test(diagram.caption));
}

// ---------------------------------------------------------------------------
// 9. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE = ["", " ", "{}", '{"partitions":[]}', '{"partitions":null}', "[]", "null", "Topic:", "Partition: x", "Replicas: a,b", "a".repeat(20000), " ", "Topic: t\tPartition: 0\tReplicas:", "\n\n\n"];

for (const src of HOSTILE) {
  const label = JSON.stringify(src.length > 24 ? `${src.slice(0, 21)}...` : src);
  let ok = false;
  let detail = "";
  try {
    const result = analyzePartitionAssignment({ src, racks: new Map([[1, "a"]]) });
    const all = [result.verdict.title, result.verdict.detail, result.formatted ?? ""].join("\n");
    ok = result.verdict.title !== "" && !all.includes("NaN") && !all.includes("undefined");
    if (!ok) detail = all.slice(0, 160);
  } catch (error) {
    detail = `threw ${error instanceof Error ? error.message : String(error)}`;
  }
  check(`partition assignment survives ${label}`, ok, detail);
}

for (const members of [[], [""], [" "], ["a".repeat(500)], ["m", "m"]]) {
  for (const topics of [[] as Array<[string, number]>, [["t", 0]] as Array<[string, number]>, [["t", 1000]] as Array<[string, number]>]) {
    let threw = "";
    try {
      analyzeGroupAssignment({ members, topics: new Map(topics), assignor: "sticky" });
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }
    check(`group assignment survives ${JSON.stringify(members)} x ${JSON.stringify(topics)}`, threw === "", threw);
  }
}

// ---------------------------------------------------------------------------
// 10. House rules
// ---------------------------------------------------------------------------

const prose = [skewedReport, balanced, moved, rackBad, idleGroup, stickyReport, evenGroup]
  .flatMap((r) => [
    r.verdict.title,
    r.verdict.detail,
    r.formatted ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.title, f.detail, f.fix, f.resource]),
  ])
  .join("\n");
check("no em or en dashes", !/[–—]/.test(prose), JSON.stringify(prose.match(/[–—]/g)));
check("no space before a comma", !/ ,/.test(prose));
check("no NaN anywhere", !prose.includes("NaN"));
check(
  "every finding id is prefixed by its tool",
  [skewedReport, idleGroup].flatMap((r) => r.findings).every((f) => /^(KASSIGN|KGASSIGN)_/.test(f.id)),
);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka-assign checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
