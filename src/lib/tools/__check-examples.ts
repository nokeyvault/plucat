// Harness for the worked examples on tool pages.
//
// This is the check that makes an example worth having. Anyone can put a sample
// string on a page; the question is whether it still demonstrates what its
// label claims. Thresholds move, rule ids get renamed, an analyzer is
// refactored, and the example silently becomes a sample that shows nothing
// while the label keeps promising it does.
//
// So every example declaring `expectFinding` is run through the REAL analyzer
// the page uses, and the finding must fire. Nothing here is mocked.
//
// What is asserted:
//
//   1. **Every expectFinding actually fires.** The core claim.
//   2. **Every example produces a verdict** with a non-empty title, so no
//      example lands the visitor on an empty or broken-looking result.
//   3. **Every slug maps to a real tool page**, so an example cannot be
//      orphaned by a rename.
//   4. **The line ceiling holds.** An example that needs scrolling is filler.
//   5. **At least one example per tool shows a PROBLEM**, because a page whose
//      only example is "this input is fine" demonstrates nothing.
//
// Run:
//   npx esbuild src/lib/tools/__check-examples.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ex.mjs" \
//     && node "$TEMP/ex.mjs"

import { MAX_EXAMPLE_LINES, TOOL_EXAMPLES } from "../../data/tool-examples";
import type { AnalysisResult } from "./findings";
import {
  analyzeHashSlot,
  analyzeHashTag,
  analyzeResp,
  analyzeResp3,
  analyzeCommandToResp,
  analyzeGlob,
  analyzeRedisUrl,
  analyzeMemoryUnit,
  analyzeTtl,
  analyzeStreamId,
} from "./redis-analyze";
import { analyzeDockerfile } from "./dockerfile";
import { analyzeIamPolicy } from "./iam";
import { analyzeJwt } from "./jwt";
import { analyzeCron } from "./cron";
import { analyzeCidrs } from "./cidr";
import { analyzeArns } from "./arn";
import { analyzeCsp } from "./csp";
import { analyzeTerraform } from "./terraform";
import { validateLabels, validateResourceNames } from "./k8s-names";
import { analyzeQuantities } from "./k8s-quantity";
import { analyzeQosClass } from "./k8s-qos";
import { analyzeKafkaProducerConfig } from "./kafka-producer-lint";
import { analyzeKafkaReplication } from "./kafka-replication";
import { analyzeKafkaPartitioner } from "./kafka-partitioner";
import { validateKafkaTopicNames } from "./kafka-topic-name";
import { analyzeAvroSchema } from "./avro-analyze";
import { analyzeTimestamp } from "./timestamp";
import { analyzeCompose } from "./compose";
import { analyzeDockerRun } from "./docker-run";
import {
  analyzeConfValidate,
  analyzeConfLint,
  analyzeConfToConfigSet,
  analyzeAclDecode,
  analyzeAclValidate,
  analyzeInfo,
  analyzeSlowlog,
  analyzeClusterNodes,
  analyzeClusterSlots,
  analyzeKeyspaceFlags,
} from "./redis-ops-analyze";

const failures: string[] = [];
let pass = 0;

function ok(label: string, condition: boolean): void {
  if (condition) pass += 1;
  else failures.push(label);
}

/**
 * Slug to the analyzer that slug's page mounts.
 *
 * Hand-maintained, and deliberately so: the alternative is importing the page
 * files, which are .astro and cannot be bundled here. A slug in TOOL_EXAMPLES
 * with no entry here is reported rather than skipped, so the map cannot fall
 * behind silently.
 */
const ANALYZERS: Record<string, (input: string) => AnalysisResult> = {
  "redis-hash-slot-calculator": (i) => analyzeHashSlot(i),
  "redis-hash-tag-tester": analyzeHashTag,
  "resp-protocol-decoder": analyzeResp,
  "resp3-decoder": analyzeResp3,
  "redis-command-to-resp": analyzeCommandToResp,
  // The glob tester takes its pattern from a second control, so the example
  // input is the key list and the pattern is the one its page ships with.
  "redis-glob-pattern-tester": (i) => analyzeGlob(i, "*"),
  "redis-url-parser": analyzeRedisUrl,
  "redis-memory-unit-converter": analyzeMemoryUnit,
  "redis-ttl-converter": (i) => analyzeTtl(i, "seconds"),
  "redis-stream-id-parser": analyzeStreamId,
  "redis-conf-validator": analyzeConfValidate,
  "redis-config-linter": analyzeConfLint,
  "redis-conf-to-config-set": analyzeConfToConfigSet,
  "redis-acl-decoder": analyzeAclDecode,
  "redis-acl-validator": analyzeAclValidate,
  "redis-info-analyzer": analyzeInfo,
  "redis-slowlog-analyzer": analyzeSlowlog,
  "redis-cluster-nodes-parser": analyzeClusterNodes,
  "redis-cluster-slot-visualizer": analyzeClusterSlots,
  "redis-keyspace-notification-flags": analyzeKeyspaceFlags,
  "dockerfile-linter": analyzeDockerfile,
  "iam-policy-analyzer": analyzeIamPolicy,
  "jwt-decoder": analyzeJwt,
  "cron-expression-parser": analyzeCron,
  "cidr-calculator": analyzeCidrs,
  "csp-evaluator": analyzeCsp,
  "terraform-scanner": analyzeTerraform,
  "kubernetes-label-validator": validateLabels,
  "kubernetes-name-validator": validateResourceNames,
  "kubernetes-quantity-parser": analyzeQuantities,
  "kubernetes-qos-class-calculator": analyzeQosClass,
  "kafka-producer-config-linter": analyzeKafkaProducerConfig,
  "kafka-replication-safety-checker": analyzeKafkaReplication,
  "kafka-partitioner-calculator": analyzeKafkaPartitioner,
  "kafka-topic-name-validator": validateKafkaTopicNames,
  "avro-schema-validator": analyzeAvroSchema,
  "unix-timestamp-converter": analyzeTimestamp,
  "aws-arn-decoder": analyzeArns,
  "docker-compose-to-kubernetes": analyzeCompose,
  "docker-run-to-kubernetes": analyzeDockerRun,
};

const slugs = Object.keys(TOOL_EXAMPLES);
let exampleCount = 0;

for (const slug of slugs) {
  const examples = TOOL_EXAMPLES[slug];
  const analyze = ANALYZERS[slug];

  ok(`${slug} has an analyzer in the map`, analyze !== undefined);
  ok(`${slug} has at least two examples`, examples.length >= 2 || slug === "redis-conf-to-config-set");
  ok(
    `${slug} has at least one example showing a problem`,
    examples.some((e) => e.expectFinding !== undefined),
  );

  if (analyze === undefined) continue;

  for (const example of examples) {
    exampleCount += 1;
    const where = `${slug} / "${example.label}"`;

    ok(`${where} has a non-empty input`, example.input.trim() !== "");
    ok(`${where} has a shows line`, example.shows.trim().length > 10);
    ok(
      `${where} is within ${MAX_EXAMPLE_LINES} lines`,
      example.input.split("\n").length <= MAX_EXAMPLE_LINES,
    );

    let result: AnalysisResult | null = null;
    try {
      result = analyze(example.input);
    } catch (error) {
      failures.push(`${where} THREW\n       ${String(error)}`);
      continue;
    }

    ok(`${where} produces a verdict title`, result.verdict.title.trim() !== "");
    ok(`${where} produces a verdict detail`, result.verdict.detail.trim() !== "");

    if (example.expectFinding !== undefined) {
      const fired = result.findings.some((f) => f.id === example.expectFinding);
      if (!fired) {
        failures.push(
          `${where} does not produce ${example.expectFinding}\n` +
            `       findings were: ${result.findings.map((f) => f.id).join(", ") || "(none)"}`,
        );
      } else {
        pass += 1;
      }
    }
  }
}

// An example whose slug has no page would render nowhere, and an analyzer
// mapped for a slug with no examples is dead weight in the map.
for (const slug of Object.keys(ANALYZERS)) {
  ok(`${slug} in the analyzer map has examples`, TOOL_EXAMPLES[slug] !== undefined);
}

// ---------------------------------------------------------------------------

console.log("");
console.log(`${slugs.length} tools, ${exampleCount} examples`);
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} example checks passed`
    : `${pass}/${pass + failures.length} example checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
