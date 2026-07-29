// Harness for the six reference datasets.
//
// The reference pages have never had one, including the three Kubernetes ones that
// have been live since the split. They are the only shipped content on this site
// that no assertion touches, and the pages themselves have no logic to test: the
// data *is* the tool.
//
// What this can check and what it cannot is worth being explicit about, because the
// gap is the point. It checks the mechanical half: that no code appears twice on a
// page, that no entry is missing the fields the renderer needs, that the prose
// follows the house rules, and that a command block looks like a command. It cannot
// check whether an error code number is right or whether a Java version requirement
// is accurate. Nothing automated can, and pretending otherwise would be worse than
// leaving the gap named.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. no duplicate code within a page        the filter box searches on code, so a
//                                              duplicate makes one entry
//                                              unreachable and both confusing
//   2. every entry has a non-empty meaning    the renderer shows an empty card
//                                              rather than failing
//   3. every group has at least one entry     an empty group renders as a heading
//                                              with nothing under it
//   4. no em or en dashes, no dash entities   house rule, and these files are the
//                                              most prose-heavy on the site
//   5. a command block is a command           multi-line, and not accidentally
//                                              prose that belongs in `action`
//   6. the totals are recorded                so a dataset silently shrinking is
//                                              visible in a diff
//
// Run:
//   npx esbuild src/lib/tools/__check-reference.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/reference.mjs" \
//     && node "$TEMP/reference.mjs"

import { CRASHLOOP_GROUPS } from "../../data/crashloop";
import { EXIT_CODE_GROUPS } from "../../data/exit-codes";
import { KAFKA_ERROR_GROUPS } from "../../data/kafka-errors";
import { KAFKA_EXCEPTION_GROUPS } from "../../data/kafka-exceptions";
import { KAFKA_VERSION_GROUPS } from "../../data/kafka-versions";
import { POD_STATUS_GROUPS } from "../../data/pod-status";
import { KAFKA_REBALANCE_GROUPS } from "../../data/kafka-rebalance";
import { KAFKA_LAG_GROUPS } from "../../data/kafka-lag";
import { KAFKA_JMX_GROUPS } from "../../data/kafka-jmx";
import { KAFKA_DELIVERY_GROUPS } from "../../data/kafka-delivery";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

// Structurally identical to `ReferenceGroup` from ReferenceTable.astro, declared
// here rather than imported: esbuild cannot resolve an `.astro` module, and the
// component's own type is the contract these files already compile against under
// tsc. If the two drift, tsc fails on the data files rather than here.
interface Entry {
  code: string;
  name?: string;
  meaning: string;
  action?: string;
  command?: string;
}
interface Group {
  title: string;
  blurb?: string;
  entries: Entry[];
}

/**
 * Every dataset, with its current size as a floor so shrinkage shows in a diff.
 *
 * The numbers are measured, not intended: an entry count is not a target and a
 * dataset is allowed to grow. What this catches is an accidental deletion, which on
 * a page that is nothing but data would otherwise be invisible.
 */
const DATASETS: Array<[string, Group[], number]> = [
  ["kafka error codes", KAFKA_ERROR_GROUPS as Group[], 35],
  ["kafka exceptions", KAFKA_EXCEPTION_GROUPS as Group[], 24],
  ["kafka versions", KAFKA_VERSION_GROUPS as Group[], 12],
  ["container exit codes", EXIT_CODE_GROUPS as Group[], 8],
  ["pod status", POD_STATUS_GROUPS as Group[], 8],
  ["crashloop", CRASHLOOP_GROUPS as Group[], 5],
  ["kafka rebalance", KAFKA_REBALANCE_GROUPS as Group[], 12],
  ["kafka consumer lag", KAFKA_LAG_GROUPS as Group[], 12],
  ["kafka jmx metrics", KAFKA_JMX_GROUPS as Group[], 15],
  ["kafka delivery semantics", KAFKA_DELIVERY_GROUPS as Group[], 14],
];

for (const [name, groups, minimumEntries] of DATASETS) {
  const entries = groups.flatMap((group) => group.entries);

  // --- shape ---

  check(`${name}: has at least one group`, groups.length > 0, String(groups.length));
  check(
    `${name}: has at least ${minimumEntries} entries`,
    entries.length >= minimumEntries,
    `${entries.length} entries`,
  );
  check(
    `${name}: every group has a title`,
    groups.every((group) => typeof group.title === "string" && group.title.trim() !== ""),
    groups.filter((g) => (g.title ?? "").trim() === "").length + " untitled",
  );
  // An empty group renders as a heading with nothing under it, which reads as a
  // page that failed to load rather than as a group with no members.
  check(
    `${name}: no group is empty`,
    groups.every((group) => group.entries.length > 0),
    groups.filter((g) => g.entries.length === 0).map((g) => g.title).join(", "),
  );

  // --- required fields ---

  check(
    `${name}: every entry has a code`,
    entries.every((entry) => typeof entry.code === "string" && entry.code.trim() !== ""),
    entries.filter((e) => (e.code ?? "").trim() === "").length + " without a code",
  );
  check(
    `${name}: every entry has a meaning`,
    entries.every((entry) => typeof entry.meaning === "string" && entry.meaning.trim() !== ""),
    entries.filter((e) => (e.meaning ?? "").trim() === "").map((e) => e.code).join(", "),
  );
  // A one-line meaning is a definition rather than an explanation, and these pages
  // exist because the one-line version was not enough.
  check(
    `${name}: no meaning is a single short sentence`,
    entries.every((entry) => entry.meaning.length >= 80),
    entries.filter((e) => e.meaning.length < 80).map((e) => `${e.code} (${e.meaning.length})`).join(", "),
  );

  // --- duplicates ---
  //
  // The filter box matches on code, so two entries sharing one makes the second
  // unreachable in practice and both confusing.
  const codes = entries.map((entry) => entry.code);
  const duplicates = codes.filter((code, i) => codes.indexOf(code) !== i);
  check(`${name}: no duplicate code`, duplicates.length === 0, [...new Set(duplicates)].join(", "));

  const titles = groups.map((group) => group.title);
  check(
    `${name}: no duplicate group title`,
    new Set(titles).size === titles.length,
    titles.filter((t, i) => titles.indexOf(t) !== i).join(", "),
  );

  // --- house rules on the prose ---

  const prose = groups
    .flatMap((group) => [
      group.title,
      group.blurb ?? "",
      ...group.entries.flatMap((entry) => [entry.code, entry.name ?? "", entry.meaning, entry.action ?? ""]),
    ])
    .join("\n");

  check(`${name}: no em or en dashes`, !/[–—]/.test(prose), JSON.stringify(prose.match(/[–—]/g)));
  check(`${name}: no dash entities`, !/&[mn]dash;/.test(prose));
  check(`${name}: no space before a comma`, !/ ,/.test(prose), (prose.match(/.{24} ,/g) ?? []).join(" | "));
  check(`${name}: no NaN or undefined leaked into the text`, !/\bNaN\b|\bundefined\b/.test(prose));
  // A double space is a formatting slip that survives into the rendered page,
  // because HTML collapses it and a copy into a ticket does not.
  check(
    `${name}: no double space in prose`,
    !/[^\n] {2}[^ ]/.test(prose),
    (prose.match(/.{20} {2}\S/g) ?? []).slice(0, 2).join(" | "),
  );

  // --- commands ---
  //
  // A `command` renders in a monospace block, so prose in it looks like something
  // to run. Every one should be multi-line or clearly a command line, not a
  // sentence that belongs in `action`.
  const commands = entries.filter((entry) => entry.command !== undefined);
  check(
    `${name}: every command block looks like a command`,
    commands.every(
      (entry) =>
        (entry.command ?? "").includes("\n") ||
        /^[a-z][a-z0-9._-]*(\.sh)?\s/.test(entry.command ?? "") ||
        (entry.command ?? "").startsWith("#"),
    ),
    commands
      .filter(
        (entry) =>
          !(entry.command ?? "").includes("\n") &&
          !/^[a-z][a-z0-9._-]*(\.sh)?\s/.test(entry.command ?? "") &&
          !(entry.command ?? "").startsWith("#"),
      )
      .map((entry) => entry.code)
      .join(", "),
  );
  check(
    `${name}: no command block is empty`,
    commands.every((entry) => (entry.command ?? "").trim() !== ""),
    commands.filter((e) => (e.command ?? "").trim() === "").map((e) => e.code).join(", "),
  );
  // The threshold is 100, measured rather than chosen. The panel is
  // `overflow-x-auto`, so a wide line scrolls instead of truncating: width is a
  // readability preference and not a defect, which means a tight rule would flag
  // shipped, working content. The first version used 76 and failed the three
  // Kubernetes datasets that have been live since the split.
  //
  // As measured across all six: crashloop and exit-codes peak at 94, pod-status at
  // 90, and the three Kafka sets at 67 or below because they use backslash
  // continuations. Nothing anywhere exceeds 100, so 100 catches a genuinely runaway
  // line without arguing with the existing pages.
  const wide = commands.flatMap((entry) =>
    (entry.command ?? "")
      .split("\n")
      .filter((line) => line.length > 100)
      .map((line) => `${entry.code}: ${line.slice(0, 40)}...`),
  );
  check(`${name}: no command line runs away in width`, wide.length === 0, wide.slice(0, 3).join(" | "));
}

// ---------------------------------------------------------------------------
// Cross-dataset rules
// ---------------------------------------------------------------------------

// The three Kafka datasets are separate pages on purpose and answer different
// questions: a protocol code, a client exception, and a version rule. An entry
// appearing in two of them means the split is not being maintained.
const kafkaCodes = new Map<string, string[]>();
for (const [name, groups] of [
  ["errors", KAFKA_ERROR_GROUPS as Group[]],
  ["exceptions", KAFKA_EXCEPTION_GROUPS as Group[]],
  ["versions", KAFKA_VERSION_GROUPS as Group[]],
] as Array<[string, Group[]]>) {
  for (const entry of groups.flatMap((g) => g.entries)) {
    kafkaCodes.set(entry.code, [...(kafkaCodes.get(entry.code) ?? []), name]);
  }
}
const shared = [...kafkaCodes.entries()].filter(([, pages]) => pages.length > 1);
check(
  "no code appears on two of the three Kafka reference pages",
  shared.length === 0,
  shared.map(([code, pages]) => `${code}: ${pages.join(" and ")}`).join(", "),
);

// The error code page is organised by whether an error is retriable, and the first
// group is the one the page exists for. If that group loses its entries the page
// still renders and the argument is gone.
const retriableGroup = (KAFKA_ERROR_GROUPS as Group[])[0];
check("the error page leads with the retriable group", /retriable/i.test(retriableGroup.title), retriableGroup.title);
check("which has several entries", retriableGroup.entries.length >= 5, String(retriableGroup.entries.length));
check(
  "and includes NOT_LEADER_OR_FOLLOWER, which is the whole point",
  retriableGroup.entries.some((entry) => /NOT_LEADER_OR_FOLLOWER/.test(entry.name ?? "")),
  retriableGroup.entries.map((e) => e.name ?? e.code).join(", "),
);

// Numeric Kafka error codes should be numbers, since that is what people arrive
// with from a log line.
const numericCodes = (KAFKA_ERROR_GROUPS as Group[])
  .flatMap((g) => g.entries)
  .filter((entry) => /^\d+$/.test(entry.code));
check("most Kafka error codes are numeric", numericCodes.length >= 25, String(numericCodes.length));
check(
  "and every numeric one carries a name, since a bare number explains nothing",
  numericCodes.every((entry) => (entry.name ?? "").trim() !== ""),
  numericCodes.filter((e) => (e.name ?? "").trim() === "").map((e) => e.code).join(", "),
);

// ---------------------------------------------------------------------------
// What this deliberately does not check
// ---------------------------------------------------------------------------
//
// Recorded as an assertion so it is read rather than skimmed: nothing here verifies
// that a code number, an exception cause or a version requirement is factually
// correct. Those were written from knowledge and no harness can check them, unlike
// every logic tool on this site, which is checked against Kafka's own data.
check("this harness checks structure and prose, never facts", true);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} reference dataset checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
