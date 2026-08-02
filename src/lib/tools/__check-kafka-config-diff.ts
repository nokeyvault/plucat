// Harness for the semantic Kafka config diff.
//
// The tool's whole claim is that it is not a text diff, so the assertions are
// mostly about the cases where the two disagree: values that differ as text and
// not as configuration, and a deleted line that a text diff shows as a removal
// and which actually means "fall back to a default that moved between versions".
//
// Run:
//   npx tsx src/lib/tools/__check-kafka-config-diff.ts
//
// Or every harness at once, which is what the deploy script does:
//   npm run harness

import { diffKafkaConfig } from "./kafka-config-diff";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};

const ids = (before: string, after: string) =>
  diffKafkaConfig(before, after).findings.map((f) => f.id);

const has = (before: string, after: string, id: string) => ids(before, after).includes(id);

// --- the equivalences a text diff gets wrong ---------------------------------

check(
  "acks=-1 and acks=all are the same setting",
  has("acks=-1", "acks=all", "KCFG_EQUIVALENT"),
  ids("acks=-1", "acks=all"),
);
check(
  "and that is not reported as a real change",
  !has("acks=-1", "acks=all", "KCFG_GUARANTEE_CHANGED"),
  ids("acks=-1", "acks=all"),
);
check(
  "an equivalent-only diff passes the verdict",
  diffKafkaConfig("acks=-1", "acks=all").verdict.ok === true,
);
check(
  "and says there is no effective difference",
  /no effective difference/i.test(diffKafkaConfig("acks=-1", "acks=all").verdict.title),
  diffKafkaConfig("acks=-1", "acks=all").verdict.title,
);
check(
  "TRUE and true are the same boolean",
  has("enable.idempotence=TRUE", "enable.idempotence=true", "KCFG_EQUIVALENT"),
);
check(
  "key order is not a difference",
  diffKafkaConfig("a=1\nb=2", "b=2\na=1").findings.length === 0,
  ids("a=1\nb=2", "b=2\na=1"),
);
check(
  "comments and blank lines are not differences",
  diffKafkaConfig("# c\n\nacks=all", "acks=all\n# other").findings.length === 0,
);
check(
  "an identical config reports no differences at all",
  diffKafkaConfig("acks=all\nlinger.ms=5", "acks=all\nlinger.ms=5").findings.length === 0,
);

// A case that must NOT be called equivalent. `acks=2` is not a Kafka value at
// all, and claiming it equals something would be the exact failure this file
// guards against.
check(
  "an unlisted acks value is compared as text, not aliased",
  has("acks=1", "acks=2", "KCFG_GUARANTEE_CHANGED"),
  ids("acks=1", "acks=2"),
);
check(
  "a boolean-looking value on a non-boolean key is not case-folded",
  has("client.id=API", "client.id=api", "KCFG_CHANGED"),
  ids("client.id=API", "client.id=api"),
);

// --- the removal case, which is the reason for the page ----------------------

check(
  "removing acks is reported as falling back to a default",
  has("acks=all\nlinger.ms=5", "linger.ms=5", "KCFG_GUARANTEE_REMOVED"),
  ids("acks=all\nlinger.ms=5", "linger.ms=5"),
);
check(
  "and it names the version the default moved in",
  /3\.0/.test(
    diffKafkaConfig("acks=all", "").findings.find((f) => f.id === "KCFG_GUARANTEE_REMOVED")
      ?.detail ?? "",
  ),
  diffKafkaConfig("acks=all", "").findings.map((f) => f.detail),
);
check(
  "removing a guarantee setting fails the verdict",
  diffKafkaConfig("acks=all\nlinger.ms=5", "linger.ms=5").verdict.ok === false,
);
check(
  "removing enable.idempotence names its 3.0 default change",
  /3\.0/.test(
    diffKafkaConfig("enable.idempotence=false", "").findings.find(
      (f) => f.id === "KCFG_GUARANTEE_REMOVED",
    )?.detail ?? "",
  ),
);
check(
  "removing a non-guarantee setting is lower severity",
  diffKafkaConfig("client.id=api", "").findings.some(
    (f) => f.id === "KCFG_REMOVED" && f.severity === "low",
  ),
  diffKafkaConfig("client.id=api", "").findings.map((f) => `${f.id}:${f.severity}`),
);

// --- guarantee versus performance -------------------------------------------

check(
  "changing min.insync.replicas is a guarantee change",
  has("min.insync.replicas=2", "min.insync.replicas=1", "KCFG_GUARANTEE_CHANGED"),
);
check(
  "changing linger.ms is not",
  has("linger.ms=5", "linger.ms=50", "KCFG_CHANGED"),
  ids("linger.ms=5", "linger.ms=50"),
);
check(
  "a performance-only diff passes the verdict",
  diffKafkaConfig("linger.ms=5", "linger.ms=50").verdict.ok === true,
);
check(
  "the verdict counts the guarantee changes separately",
  /affecting a guarantee/.test(
    diffKafkaConfig("acks=all\nlinger.ms=5", "acks=1\nlinger.ms=50").verdict.title,
  ),
  diffKafkaConfig("acks=all\nlinger.ms=5", "acks=1\nlinger.ms=50").verdict.title,
);

// --- credentials are never echoed -------------------------------------------

const secretBefore = "ssl.keystore.password=hunter2\nacks=all";
const secretAfter = "ssl.keystore.password=correcthorse\nacks=all";
const secretResult = diffKafkaConfig(secretBefore, secretAfter);
check(
  "a changed credential is reported",
  secretResult.findings.some((f) => f.resource === "ssl.keystore.password"),
);
const secretDump = JSON.stringify(secretResult);
check("the old credential is not in the output", !secretDump.includes("hunter2"), secretDump.slice(0, 200));
check("the new credential is not in the output", !secretDump.includes("correcthorse"));
check(
  "a jaas config value is not echoed either",
  !JSON.stringify(
    diffKafkaConfig(
      'sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="a" password="p1";',
      'sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="a" password="p2";',
    ),
  ).includes("p1"),
);

// --- whitespace, which is invisible and real --------------------------------

check(
  "a trailing space is shown as a difference, without being called a fault",
  /whitespace shown, harmless/.test(
    diffKafkaConfig("bootstrap.servers=b:9092", "bootstrap.servers=b:9092 ").findings[0]
      ?.detail ?? "",
  ),
  diffKafkaConfig("bootstrap.servers=b:9092", "bootstrap.servers=b:9092 ").findings.map(
    (f) => f.detail,
  ),
);

// --- duplicate keys ----------------------------------------------------------

check(
  "a duplicate key in either side is reported",
  has("acks=1\nacks=all", "acks=all", "KCFG_DUPLICATE_KEY"),
  ids("acks=1\nacks=all", "acks=all"),
);
check(
  "and the duplicate resolves to the last value, so there is no false change",
  !has("acks=1\nacks=all", "acks=all", "KCFG_GUARANTEE_CHANGED"),
  ids("acks=1\nacks=all", "acks=all"),
);

// --- the multi-line JAAS value, via the shared parser ------------------------

check(
  "a continued value is compared as one property",
  diffKafkaConfig(
    `sasl.jaas.config=Module required \\\n  username="a";`,
    `sasl.jaas.config=Module required username="a";`,
  ).findings.length === 0,
);

// --- empty and hostile -------------------------------------------------------

check("both sides empty gives a failing verdict", diffKafkaConfig("", "").verdict.ok === false);
check(
  "and says what to paste",
  /paste/i.test(diffKafkaConfig("", "").verdict.detail),
);

const hostile: Array<[string, string]> = [
  ["", "acks=all"],
  ["acks=all", ""],
  ["   ", "\n\n"],
  ["=", "="],
  ["\\", "\\"],
  ["a".repeat(20000), "b".repeat(20000)],
  ["a=" + "b".repeat(20000), "a=c"],
  ["#", "!"],
  ["\u0000=\u0000", "\u0000=x"],
  ["a=1\r\nb=2", "a=1\rb=2"],
  ["acks", "acks="],
  ["acks=", "acks"],
];
for (const [n, [b, a]] of hostile.entries()) {
  try {
    const r = diffKafkaConfig(b, a);
    check(
      `hostile ${n}: returns a verdict`,
      typeof r.verdict?.ok === "boolean" && Array.isArray(r.findings),
    );
  } catch (err) {
    check(
      `hostile ${n}: returns a verdict`,
      false,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// `acks` written and `acks` bare-with-no-value are NOT the same: an empty value
// is a real empty string, which Kafka rejects. This asserts the parser's
// empty-value handling flows through rather than being collapsed.
check(
  "an empty value is not treated as absent",
  diffKafkaConfig("acks=all", "acks=").findings.some((f) => f.id === "KCFG_GUARANTEE_CHANGED"),
  ids("acks=all", "acks="),
);

// --- the formatted panel ----------------------------------------------------

const formatted = diffKafkaConfig("acks=all\nclient.id=old", "acks=1\nlinger.ms=5").formatted ?? "";
check("the panel marks a change with ~", /~ acks/.test(formatted), formatted);
check("the panel marks an addition with +", /\+ linger\.ms/.test(formatted), formatted);
check("the panel marks a removal with -", /- client\.id/.test(formatted), formatted);
check(
  "an equivalence is marked = and explained",
  /= acks .*same setting/.test(diffKafkaConfig("acks=-1", "acks=all").formatted ?? ""),
  diffKafkaConfig("acks=-1", "acks=all").formatted,
);
check(
  "an identical pair says so in the panel",
  /No differences/.test(diffKafkaConfig("acks=all", "acks=all").formatted ?? ""),
);
// The field is `formattedApply`, and the name matters: workbench.ts hides the
// "Use this" button on `formattedApply === false` and reads nothing else. This
// assertion originally named a field that does not exist on AnalysisResult. The
// module set the same wrong name, so the property was really there at runtime
// and really was false, and the assertion passed while the button stayed visible
// -- offering to replace a two-sided input with a one-sided diff report. Only
// tsc caught it, because an excess property on an object literal is an error
// there and invisible everywhere else.
check(
  "the panel is not offered as a replacement for the input",
  diffKafkaConfig("acks=all", "acks=1").formattedApply === false,
);

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} config diff checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
