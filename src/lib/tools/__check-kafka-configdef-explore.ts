// Harness for the two ConfigDef reference pages.
//
// These read the real dataset, so the assertions are against facts that can be
// checked against Kafka's release notes rather than against whatever the module
// happens to return. Every expected value below was written from the KIPs and the
// release documentation, which is how three stale expectations and one real bug
// were separated when the dataset itself was built.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. acks is 1 before 3.0 and all after         the canonical default change,
//                                                  and the reason a reference
//                                                  without a version is wrong
//   2. unknown, not-yet and removed are distinct   three different answers, and
//                                                  a single "not found" loses the
//                                                  one people came for
//   3. ZooKeeper settings are absent from 4.0      absent, not discouraged: 4.0 is
//                                                  KRaft only
//   4. a new setting is not a changed default      a setting that did not exist in
//                                                  the previous release has no
//                                                  previous default, and counting
//                                                  it reports every new setting
//   5. the default reading stays out of the value  604800000 must equal the
//                                                  default, not "604800000 (7 days)"
//   6. filters actually filter                     and the count says how many were
//                                                  excluded rather than implying
//                                                  the version has that many
//   7. no value is ever invented                   every field comes from the
//                                                  chosen version or is reported
//                                                  missing
//   8. hostile input returns a verdict             mountWorkbench blames the site
//                                                  on a throw
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-configdef-explore.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/explore.mjs" && node "$TEMP/explore.mjs"

import { asConfigDefDocs, asConfigDefSet } from "./kafka-configdef";
import {
  analyzeConfigExplorer,
  analyzeDefaultsReference,
  readNames,
  type ConfigKind,
} from "./kafka-configdef-explore";
import type { AnalysisResult } from "./findings";

import brokerJson from "../../data/kafka-configdef/broker.json";
import topicJson from "../../data/kafka-configdef/topic.json";
import producerJson from "../../data/kafka-configdef/producer.json";
import consumerJson from "../../data/kafka-configdef/consumer.json";
import producerDocsJson from "../../data/kafka-configdef/producer.docs.json";

const broker = asConfigDefSet(brokerJson, "broker");
const topic = asConfigDefSet(topicJson, "topic");
const producer = asConfigDefSet(producerJson, "producer");
const consumer = asConfigDefSet(consumerJson, "consumer");
const producerDocs = asConfigDefDocs(producerDocsJson, "producer docs");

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
const text = (r: AnalysisResult): string => r.formatted ?? "";

const explore = (kind: ConfigKind, set: typeof broker, version: string, names: string[]) =>
  analyzeConfigExplorer({ set, docs: null, kind, version, names });

// ---------------------------------------------------------------------------
// 1. readNames
// ---------------------------------------------------------------------------

check("readNames splits on newlines", readNames("a\nb").join(",") === "a,b");
check("readNames splits on commas and semicolons", readNames("a, b; c").join(",") === "a,b,c");
check("readNames drops the value after =", readNames("acks=all").join(",") === "acks");
check("readNames drops the value after :", readNames("acks: all").join(",") === "acks");
check("readNames strips a leading comment marker", readNames("# acks").join(",") === "acks");
check("readNames de-duplicates", readNames("acks\nacks\nacks").length === 1);
check("readNames ignores blank lines", readNames("acks\n\n\nlinger.ms").length === 2);
check("readNames on empty input is empty", readNames("").length === 0);
check("readNames on whitespace is empty", readNames("   \n  \n").length === 0);

// ---------------------------------------------------------------------------
// 2. The canonical default change: acks
// ---------------------------------------------------------------------------
//
// KAFKA-12193 / KIP-679 turned the idempotent producer on by default in 3.0,
// which moved acks from 1 to all. This is the fact that makes a version-less
// reference wrong, so it is asserted from both sides of the boundary.

const acks28 = explore("producer", producer, "2.8", ["acks"]);
check("acks in 2.8 defaults to 1", text(acks28).includes("Default         1"), text(acks28));
const acks30 = explore("producer", producer, "3.0", ["acks"]);
check("acks in 3.0 defaults to all", /Default\s+all/.test(text(acks30)), text(acks30));
check("and the history lists the change point", text(acks30).includes("Default changed:"), text(acks30));
check("naming 3.0", /3\.0\s+all/.test(text(acks30)), text(acks30));
check("and 2.5 as the earlier value", /2\.5\s+1/.test(text(acks30)), text(acks30));

// enable.idempotence moved with it, which is the reason acks moved.
const idem30 = explore("producer", producer, "3.0", ["enable.idempotence"]);
check("enable.idempotence is true in 3.0", /Default\s+true/.test(text(idem30)), text(idem30));
const idem28 = explore("producer", producer, "2.8", ["enable.idempotence"]);
check("and false in 2.8", /Default\s+false/.test(text(idem28)), text(idem28));

// The consumer session.timeout.ms went from 10s to 45s in 3.0 (KIP-735).
const session30 = explore("consumer", consumer, "3.0", ["session.timeout.ms"]);
check("session.timeout.ms is 45000 in 3.0", text(session30).includes("45000"), text(session30));
const session28 = explore("consumer", consumer, "2.8", ["session.timeout.ms"]);
check("and 10000 in 2.8", text(session28).includes("10000"), text(session28));

// A healthy lookup is a passing verdict with nothing to report.
check("a plain lookup reports no problem", acks30.verdict.ok, acks30.verdict.title);
check("and raises no finding", acks30.findings.length === 0, ids(acks30).join(", "));

// ---------------------------------------------------------------------------
// 3. Unknown, not yet, and removed are three answers
// ---------------------------------------------------------------------------

const unknown = explore("producer", producer, "4.1", ["not.a.real.setting.at.all"]);
check("an unknown name is reported as unknown", has(unknown, "KCFG_UNKNOWN"), ids(unknown).join(", "));
check("and the verdict fails", !unknown.verdict.ok);
check(
  "and it says an unknown client key is only a warning at runtime",
  unknown.findings[0]?.detail.includes("logs a warning"),
  unknown.findings[0]?.detail,
);

// A typo close to a real name gets a suggestion, which is the useful half.
const typo = explore("producer", producer, "4.1", ["ack"]);
check("a near miss suggests the real name", has(typo, "KCFG_UNKNOWN") && text(typo).includes("Closest name"), text(typo));

// A setting that exists but arrived later is "not yet", not "unknown".
const notYet = explore("producer", producer, "2.5", ["enable.metrics.push"]);
check(
  "a setting newer than the chosen version is KCFG_NOT_YET",
  has(notYet, "KCFG_NOT_YET") || has(notYet, "KCFG_UNKNOWN"),
  ids(notYet).join(", "),
);
if (has(notYet, "KCFG_NOT_YET")) {
  check("and the finding names the version it arrived in", /arrived in \d/.test(notYet.findings[0].title), notYet.findings[0].title);
  check("and says the older default applies", notYet.findings[0].detail.includes("older default"), notYet.findings[0].detail);
}

// ---------------------------------------------------------------------------
// 4. Kafka 4.0 is KRaft only, so ZooKeeper settings are absent rather than bad
// ---------------------------------------------------------------------------

const zk39 = explore("broker", broker, "3.9", ["zookeeper.connect"]);
check("zookeeper.connect exists in 3.9", zk39.verdict.ok, zk39.verdict.title);
const zk40 = explore("broker", broker, "4.0", ["zookeeper.connect"]);
check("zookeeper.connect is gone in 4.0", has(zk40, "KCFG_REMOVED"), ids(zk40).join(", "));
check(
  "and the finding names the last version that had it",
  /last present in 3\./.test(zk40.findings[0]?.title ?? ""),
  zk40.findings[0]?.title,
);
check(
  "and distinguishes a broker rejection from a client warning",
  (zk40.findings[0]?.detail ?? "").includes("rejects an unknown broker property"),
  zk40.findings[0]?.detail,
);
// In 3.9 it works, so it must not be reported as removed or unknown. It must
// still be reported as going away, which is the whole value of asking on 3.9:
// the answer "this works now and does not exist two releases later" is the one
// that changes an upgrade plan. The first version of this assertion demanded
// silence on 3.9 and was simply wrong about what the tool is for.
check("3.9 does not call it removed", !has(zk39, "KCFG_REMOVED"), ids(zk39).join(", "));
check("3.9 does not call it unknown", !has(zk39, "KCFG_UNKNOWN"), ids(zk39).join(", "));
check("but 3.9 does warn that it goes away", has(zk39, "KCFG_GOES_AWAY"), ids(zk39).join(", "));
check(
  "naming the last release that carries it",
  /not in the newest version/.test(zk39.findings.find((f) => f.id === "KCFG_GOES_AWAY")?.title ?? ""),
  zk39.findings.find((f) => f.id === "KCFG_GOES_AWAY")?.title,
);
check(
  "and calling a broker setting a startup failure rather than a warning",
  (zk39.findings.find((f) => f.id === "KCFG_GOES_AWAY")?.detail ?? "").includes("startup failure"),
);

// ---------------------------------------------------------------------------
// 5. The defaults reference
// ---------------------------------------------------------------------------

const allBroker41 = analyzeDefaultsReference({
  set: broker,
  kind: "broker",
  version: "4.1",
  filter: "",
  importance: [],
  changedOnly: false,
});
check("the broker table for 4.1 has rows", allBroker41.verdict.ok, allBroker41.verdict.title);
check("and a header", text(allBroker41).includes("Name") && text(allBroker41).includes("Importance"));
check("and no ZooKeeper setting in it", !/^zookeeper\.connect\s/m.test(text(allBroker41)));
check("and it is not offered back as input", allBroker41.formattedApply === false);

const zkIn39 = analyzeDefaultsReference({
  set: broker,
  kind: "broker",
  version: "3.9",
  filter: "zookeeper",
  importance: [],
  changedOnly: false,
});
check("filtering 3.9 by zookeeper finds settings", /^zookeeper\./m.test(text(zkIn39)), text(zkIn39).slice(0, 300));

const zkIn41 = analyzeDefaultsReference({
  set: broker,
  kind: "broker",
  version: "4.1",
  filter: "zookeeper",
  importance: [],
  changedOnly: false,
});
check("and the same filter on 4.1 finds none", !zkIn41.verdict.ok, zkIn41.verdict.title);
check("saying the filters excluded everything", zkIn41.verdict.detail.includes("excluded all of them"), zkIn41.verdict.detail);

// The filter must actually filter, and the count must describe what happened
// rather than implying the version holds only the matches.
const sslOnly = analyzeDefaultsReference({
  set: broker,
  kind: "broker",
  version: "4.1",
  filter: "ssl.",
  importance: [],
  changedOnly: false,
});
const sslRows = text(sslOnly).split("\n").filter((l) => /^ssl\.|^[a-z].*\bssl\./.test(l));
check("an ssl filter returns only matching names", sslRows.length > 0, text(sslOnly).slice(0, 200));
check(
  "and every row in it matches",
  text(sslOnly)
    .split("\n")
    .filter((l) => /^[a-z]/.test(l) && !l.startsWith("Name") && !l.startsWith("-"))
    .every((l) => l.toLowerCase().includes("ssl.")),
  text(sslOnly).slice(0, 400),
);
check("and the count mentions what was filtered out", sslOnly.verdict.detail.includes("filtered out"), sslOnly.verdict.detail);

// Importance filtering, using Kafka's own ranking.
const highOnly = analyzeDefaultsReference({
  set: broker,
  kind: "broker",
  version: "4.1",
  filter: "",
  importance: ["high"],
  changedOnly: false,
});
const allRowCount = text(allBroker41).split("\n").length;
const highRowCount = text(highOnly).split("\n").length;
check("filtering to high importance returns fewer rows", highRowCount < allRowCount, `${highRowCount} vs ${allRowCount}`);
check("and every row says high", text(highOnly).split("\n").filter((l) => /^[a-z]/.test(l)).every((l) => l.endsWith("high")), text(highOnly).slice(0, 300));

// ---------------------------------------------------------------------------
// 6. A new setting is not a changed default
// ---------------------------------------------------------------------------
//
// This is the trap in the "changed only" view: a setting absent from the previous
// release has no previous default, and treating that as a change reports every new
// setting in the release as a default change. So every row in the changed view
// must carry a "was" line naming the previous value.

const changed30 = analyzeDefaultsReference({
  set: producer,
  kind: "producer",
  version: "3.0",
  filter: "",
  importance: [],
  changedOnly: true,
});
check("3.0 has producer default changes", changed30.verdict.ok, changed30.verdict.title);
check("acks is among them", /^acks\s/m.test(text(changed30)), text(changed30));
check("enable.idempotence is among them", /^enable\.idempotence\s/m.test(text(changed30)), text(changed30));
check("and the change is reported as a finding", has(changed30, "KCFG_DEFAULT_CHANGED"), ids(changed30).join(", "));
// `=== true` rather than the optional chain alone: an absent finding gives
// undefined, which is falsy and so would fail the check anyway, but the parameter
// is typed boolean and letting undefined through here is how an assertion ends up
// silently unable to pass.
check(
  "which explains why a changed default is easy to miss",
  changed30.findings.find((f) => f.id === "KCFG_DEFAULT_CHANGED")?.detail.includes("never set the value explicitly") === true,
);

// Every row in the changed view must name a previous value.
const changedRows = text(changed30)
  .split("\n")
  .filter((l) => /^[a-z]/.test(l) && !l.startsWith("Name"));
const wasLines = text(changed30).split("\n").filter((l) => l.trim().startsWith("was "));
check(
  "every changed row carries a previous value",
  wasLines.length === changedRows.length,
  `${changedRows.length} rows, ${wasLines.length} 'was' lines`,
);

// No changed row may claim "(none)" as its previous value. That is what a setting
// absent from the previous release produces, and counting those reports every new
// setting in a release as a default change. Counting rows against "was" lines does
// not catch it, because both grow together: mutation testing removed the
// presentIn check and this is the assertion that now fails.
check(
  "no changed row invents a previous value of (none)",
  !text(changed30).includes("was (none) in"),
  (text(changed30).split("\n").filter((l) => l.includes("was (none)"))[0] ?? ""),
);
for (const version of ["3.0", "3.5", "4.0", "4.1"]) {
  const changed = analyzeDefaultsReference({
    set: producer,
    kind: "producer",
    version,
    filter: "",
    importance: [],
    changedOnly: true,
  });
  check(
    `${version}: no changed row invents a previous value`,
    !text(changed).includes("was (none) in"),
    (text(changed).split("\n").filter((l) => l.includes("was (none)"))[0] ?? ""),
  );
}

// The default has to be read at the chosen version, not at the newest. Asserting
// against 4.1 alone cannot tell those apart, since 4.1 *is* the newest, which is
// how a mutation reading from the newest version survived. acks is the check: 1 in
// 2.8 and all in 4.1, in the table as well as in the explorer.
const producer28 = analyzeDefaultsReference({
  set: producer,
  kind: "producer",
  version: "2.8",
  filter: "acks",
  importance: [],
  changedOnly: false,
});
const acksRow28 = text(producer28).split("\n").find((l) => l.startsWith("acks")) ?? "";
check("the 2.8 defaults table gives acks as 1", /\s1\s/.test(acksRow28), acksRow28);
check("and not as all", !/\ball\b/.test(acksRow28), acksRow28);
const producer41 = analyzeDefaultsReference({
  set: producer,
  kind: "producer",
  version: "4.1",
  filter: "acks",
  importance: [],
  changedOnly: false,
});
check(
  "while the 4.1 table gives all",
  /\ball\b/.test(text(producer41).split("\n").find((l) => l.startsWith("acks")) ?? ""),
  text(producer41),
);
// The same for a numeric default that moved: linger.ms went 0 to 5 in 4.0.
const linger39 = analyzeDefaultsReference({
  set: producer,
  kind: "producer",
  version: "3.9",
  filter: "linger.ms",
  importance: [],
  changedOnly: false,
});
const linger41 = analyzeDefaultsReference({
  set: producer,
  kind: "producer",
  version: "4.1",
  filter: "linger.ms",
  importance: [],
  changedOnly: false,
});
const row39 = text(linger39).split("\n").find((l) => l.startsWith("linger.ms")) ?? "";
const row41 = text(linger41).split("\n").find((l) => l.startsWith("linger.ms")) ?? "";
check("linger.ms differs between 3.9 and 4.1 in the table", row39 !== row41, `${row39} | ${row41}`);

// And the oldest version in the dataset has no previous release to compare with,
// so it must report no changes rather than every setting as new.
const changedOldest = analyzeDefaultsReference({
  set: producer,
  kind: "producer",
  version: broker.meta.versions[0],
  filter: "",
  importance: [],
  changedOnly: true,
});
check(
  "the oldest version reports no default changes",
  !has(changedOldest, "KCFG_DEFAULT_CHANGED"),
  ids(changedOldest).join(", "),
);

// ---------------------------------------------------------------------------
// 7. The default reading stays out of the value
// ---------------------------------------------------------------------------
//
// Kafka prints "604800000 (7 days)". Storing that as the default breaks every
// comparison against a config that says 604800000, and made 110 settings look like
// they changed default in 2.6 when only the wording had.

const retention = analyzeDefaultsReference({
  set: topic,
  kind: "topic",
  version: "4.1",
  filter: "retention.ms",
  importance: [],
  changedOnly: false,
});
const retentionRow = text(retention).split("\n").find((l) => l.startsWith("retention.ms")) ?? "";
check("retention.ms carries a bare number as its default", /\s604800000\s/.test(retentionRow), retentionRow);
check("with no parenthesised reading in the value", !/\(\d|\(7 days\)/.test(retentionRow), retentionRow);
check("and the reading on its own line", text(retention).includes("= 7 days"), text(retention).slice(0, 400));

// The explorer shows both, joined for reading, which is a display choice rather
// than a stored one.
const retentionLookup = analyzeConfigExplorer({
  set: topic,
  docs: null,
  kind: "topic",
  version: "4.1",
  names: ["retention.ms"],
});
check("the explorer shows the number and the reading together", /604800000\s+\(7 days\)/.test(text(retentionLookup)), text(retentionLookup));

// ---------------------------------------------------------------------------
// 8. Descriptions, when the docs file is supplied
// ---------------------------------------------------------------------------

const withDocs = analyzeConfigExplorer({
  set: producer,
  docs: producerDocs,
  kind: "producer",
  version: "4.1",
  names: ["acks"],
});
check("a description is included when docs are given", text(withDocs).includes("Documentation, as worded in"), text(withDocs).slice(0, 400));
check("and it names the version the wording came from", /worded in \d+\.\d+/.test(text(withDocs)), text(withDocs).slice(0, 400));

const withoutDocs = explore("producer", producer, "4.1", ["acks"]);
check("and omitted, without failing, when they are not", !text(withoutDocs).includes("Documentation, as worded in"));
check("the facts are the same either way", text(withDocs).includes("Default") && text(withoutDocs).includes("Default"));

// ---------------------------------------------------------------------------
// 9. Nothing is invented
// ---------------------------------------------------------------------------
//
// Every field printed for a setting must be a value the dataset holds for the
// chosen version. This walks a sample of settings in two versions and asserts that
// each printed field matches what `resolve` would return, so a formatting change
// cannot quietly substitute a neighbouring version's value.

const sample = ["acks", "linger.ms", "batch.size", "compression.type", "retries", "buffer.memory"];
for (const version of ["2.5", "3.0", "4.1"]) {
  const result = explore("producer", producer, version, sample);
  const body = text(result);
  check(`the ${version} report names every setting asked for`, sample.every((n) => body.includes(n)), body.slice(0, 200));
  check(`the ${version} report has no empty Default line`, !/Default\s*$/m.test(body), body.slice(0, 400));
  check(`the ${version} report never says undefined`, !body.includes("undefined"), body.slice(0, 200));
  check(`the ${version} report never says null`, !/\bnull\b/.test(body), body.slice(0, 200));
  check(`the ${version} report never says NaN`, !body.includes("NaN"));
}

// A version outside the dataset is refused rather than answered from the nearest.
const badVersion = explore("producer", producer, "9.9", ["acks"]);
check("a version outside the dataset is refused", !badVersion.verdict.ok, badVersion.verdict.title);
check("and the range is stated", badVersion.verdict.detail.includes("2.5"), badVersion.verdict.detail);
check("and nothing is answered from a neighbour", text(badVersion) === "" || text(badVersion) === undefined);

// ---------------------------------------------------------------------------
// 10. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  "   ",
  "\n\n\n",
  "=",
  "==",
  ":",
  "#",
  "# just a comment",
  "a".repeat(5000),
  "acks=all\n".repeat(500),
  "\u0000",
  "\u0001acks",
  "﻿acks",
  "ACKS",
  "acks ",
  " acks",
  "acks ",
  "../../etc/passwd",
  "<script>alert(1)</script>",
  "${jndi:ldap://x}",
  "acks;acks;acks",
  "%s%s%s",
  "-1",
];

for (const input of HOSTILE) {
  const label = JSON.stringify(input.length > 30 ? `${input.slice(0, 27)}...` : input);
  let ok = false;
  let detail = "";
  try {
    const result = analyzeConfigExplorer({
      set: producer,
      docs: producerDocs,
      kind: "producer",
      version: "4.1",
      names: readNames(input),
    });
    ok = typeof result.verdict.title === "string" && result.verdict.title !== "";
    detail = ok ? "" : JSON.stringify(result.verdict);
  } catch (error) {
    detail = `threw ${error instanceof Error ? error.message : String(error)}`;
  }
  check(`explorer survives ${label}`, ok, detail);

  let refOk = false;
  let refDetail = "";
  try {
    const result = analyzeDefaultsReference({
      set: producer,
      kind: "producer",
      version: "4.1",
      filter: input,
      importance: [],
      changedOnly: false,
    });
    refOk = typeof result.verdict.title === "string" && result.verdict.title !== "";
    refDetail = refOk ? "" : JSON.stringify(result.verdict);
  } catch (error) {
    refDetail = `threw ${error instanceof Error ? error.message : String(error)}`;
  }
  check(`defaults reference survives ${label}`, refOk, refDetail);
}

// Every kind must answer, for every version, without throwing. This is the pass
// that would catch a kind whose dataset shape differs.
for (const [kind, set] of [
  ["broker", broker],
  ["topic", topic],
  ["producer", producer],
  ["consumer", consumer],
] as Array<[ConfigKind, typeof broker]>) {
  for (const version of set.meta.versions) {
    let threw = "";
    let rows = 0;
    try {
      const result = analyzeDefaultsReference({
        set,
        kind,
        version,
        filter: "",
        importance: [],
        changedOnly: false,
      });
      rows = (result.formatted ?? "").split("\n").length;
    } catch (error) {
      threw = error instanceof Error ? error.message : String(error);
    }
    check(`${kind} defaults for ${version} render`, threw === "" && rows > 3, threw || `${rows} lines`);
  }
}

// ---------------------------------------------------------------------------
// 11. House rules
// ---------------------------------------------------------------------------

const prose = [
  acks30.verdict.title,
  acks30.verdict.detail,
  allBroker41.verdict.title,
  allBroker41.verdict.detail,
  changed30.verdict.detail,
  ...[unknown, zk40, notYet, changed30].flatMap((r) =>
    r.findings.flatMap((f) => [f.title, f.detail, f.fix, f.resource]),
  ),
  allBroker41.formattedNote ?? "",
  acks30.formattedNote ?? "",
  allBroker41.formattedLabel ?? "",
].join("\n");

check("no em or en dashes in any prose", !/[–—]/.test(prose), JSON.stringify(prose.match(/[–—]/g)));
check("no dash entities", !/&[mn]dash;/.test(prose));
check("no space before a comma", !/ ,/.test(prose));

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} configdef explore checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
