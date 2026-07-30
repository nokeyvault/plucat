// Harness for aws-serverless.ts.
//
// The EventBridge matcher is the part that needs real coverage, because it is
// an implementation rather than a checklist: a wrong answer there is worse
// than no tool at all. Every documented content filter is asserted in both
// directions, and the bare-scalar case is asserted separately from a genuine
// mismatch, since telling them apart is the whole value of the tool.
//
// The Lambda analyzer holds environment variables, so every assertion about it
// includes a leak check on a fragment of the value as well as the whole one.

import {
  analyzeLambdaConfig,
  calculateVisibilityTimeout,
  testEventBridgePattern,
} from "./aws-serverless";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];

const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);

const surface = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.verdict.excerpt ?? "",
    r.formatted ?? "",
    r.formattedLabel ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.title, f.resource, f.detail, f.fix, f.evidence ?? ""]),
  ].join("\n");

// ---------------------------------------------------------------------------
// 1. Lambda configuration
// ---------------------------------------------------------------------------

const lambda = (extra: Record<string, unknown> = {}) =>
  analyzeLambdaConfig(
    JSON.stringify({
      FunctionName: "api-handler",
      Runtime: "nodejs22.x",
      Timeout: 10,
      MemorySize: 1024,
      Architectures: ["arm64"],
      TracingConfig: { Mode: "Active" },
      DeadLetterConfig: { TargetArn: "arn:aws:sqs:eu-west-1:111122223333:dlq" },
      ...extra,
    }),
  );

ok("empty input is not an error", analyzeLambdaConfig("").findings.length === 0);
ok("bad JSON is reported", analyzeLambdaConfig("{").verdict.title === "Not valid JSON");

// get-function wraps the configuration; get-function-configuration does not.
ok(
  "the wrapped shape from get-function is unwrapped",
  analyzeLambdaConfig(
    JSON.stringify({ Configuration: { FunctionName: "wrapped", Runtime: "nodejs22.x" } }),
  ).verdict.title.startsWith("wrapped"),
);

// The one that must never leak.
{
  const r = lambda({
    Environment: {
      Variables: {
        DB_PASSWORD: "hunter2-very-secret-value",
        LOG_LEVEL: "debug",
      },
    },
  });
  const out = surface(r);
  fires("a password-shaped variable", r, "AWS_LAMBDA_SECRET_IN_ENVIRONMENT");
  ok("the value is not echoed", !out.includes("hunter2-very-secret-value"));
  ok("nor a fragment of it, which an excerpt would leak", !out.includes("hunter2"));
  ok("but the name is named", out.includes("DB_PASSWORD"));
  ok("and the length is given", out.includes("25 chars"));
  ok("an innocent variable is still listed by name", out.includes("LOG_LEVEL"));
  ok("and its value is also withheld", !out.includes("debug"));
}
silent(
  "a configuration with no secret-shaped names",
  lambda({ Environment: { Variables: { LOG_LEVEL: "info", REGION: "eu-west-1" } } }),
  "AWS_LAMBDA_SECRET_IN_ENVIRONMENT",
);
// Every name in the pattern, since one alternative dropping would be invisible.
for (const key of [
  "API_KEY",
  "apikey",
  "STRIPE_SECRET",
  "AUTH_TOKEN",
  "DB_PASSWD",
  "PRIVATE_KEY",
  "AWS_ACCESS_KEY_ID",
  "SERVICE_CREDENTIALS",
]) {
  fires(
    `${key} is recognised as secret-shaped`,
    lambda({ Environment: { Variables: { [key]: "x" } } }),
    "AWS_LAMBDA_SECRET_IN_ENVIRONMENT",
  );
}

// Runtimes.
fires("nodejs16.x", lambda({ Runtime: "nodejs16.x" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("python3.8", lambda({ Runtime: "python3.8" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("nodejs18.x", lambda({ Runtime: "nodejs18.x" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("go1.x", lambda({ Runtime: "go1.x" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("python3.9", lambda({ Runtime: "python3.9" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("java8.al2", lambda({ Runtime: "java8.al2" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("dotnet6", lambda({ Runtime: "dotnet6" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
fires("ruby2.7", lambda({ Runtime: "ruby2.7" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
silent("nodejs22.x", lambda({ Runtime: "nodejs22.x" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
silent("python3.13", lambda({ Runtime: "python3.13" }), "AWS_LAMBDA_DEPRECATED_RUNTIME");
ok(
  "the replacement runtime is named, not just the deprecation",
  (find(lambda({ Runtime: "nodejs16.x" }), "AWS_LAMBDA_DEPRECATED_RUNTIME")?.fix ?? "").includes(
    "nodejs22.x",
  ),
);
ok(
  "and the table is dated so it can be checked",
  (find(lambda({ Runtime: "nodejs16.x" }), "AWS_LAMBDA_DEPRECATED_RUNTIME")?.fix ?? "").includes(
    "2026-07-30",
  ),
);

// Memory as the CPU dial. The arithmetic has to be right or the advice inverts.
{
  const r = lambda({ MemorySize: 128 });
  fires("128 MB", r, "AWS_LAMBDA_MEMORY_IS_THE_CPU_DIAL");
  ok(
    "128 MB is reported as about 0.07 vCPU",
    (find(r, "AWS_LAMBDA_MEMORY_IS_THE_CPU_DIAL")?.title ?? "").includes("0.07"),
  );
  ok(
    "and the full vCPU point is named",
    (find(r, "AWS_LAMBDA_MEMORY_IS_THE_CPU_DIAL")?.detail ?? "").includes("1769"),
  );
}
silent("1024 MB", lambda({ MemorySize: 1024 }), "AWS_LAMBDA_MEMORY_IS_THE_CPU_DIAL");
fires("512 MB is still on the boundary", lambda({ MemorySize: 512 }), "AWS_LAMBDA_MEMORY_IS_THE_CPU_DIAL");
ok(
  "the panel converts memory to vCPU",
  (lambda({ MemorySize: 1769 }).formatted ?? "").includes("1.00 vCPU"),
);
fires("64 MB", lambda({ MemorySize: 64 }), "AWS_LAMBDA_MEMORY_OUT_OF_RANGE");
fires("20480 MB", lambda({ MemorySize: 20480 }), "AWS_LAMBDA_MEMORY_OUT_OF_RANGE");
silent("128 MB is the floor, not below it", lambda({ MemorySize: 128 }), "AWS_LAMBDA_MEMORY_OUT_OF_RANGE");
silent("10240 MB is the ceiling", lambda({ MemorySize: 10240 }), "AWS_LAMBDA_MEMORY_OUT_OF_RANGE");

// Timeouts.
fires("a 30 second timeout", lambda({ Timeout: 30 }), "AWS_LAMBDA_TIMEOUT_EXCEEDS_API_GATEWAY");
silent("29 seconds exactly", lambda({ Timeout: 29 }), "AWS_LAMBDA_TIMEOUT_EXCEEDS_API_GATEWAY");
fires("901 seconds", lambda({ Timeout: 901 }), "AWS_LAMBDA_TIMEOUT_OVER_MAXIMUM");
silent("900 seconds exactly", lambda({ Timeout: 900 }), "AWS_LAMBDA_TIMEOUT_OVER_MAXIMUM");

// Reserved concurrency. Zero is a full stop, not an absence.
{
  const r = lambda({ ReservedConcurrentExecutions: 0 });
  fires("reserved concurrency of zero", r, "AWS_LAMBDA_RESERVED_CONCURRENCY_ZERO");
  ok(
    "and it is critical, since the function is switched off",
    find(r, "AWS_LAMBDA_RESERVED_CONCURRENCY_ZERO")?.severity === "critical",
  );
  silent(
    "and the pool note does not also fire",
    r,
    "AWS_LAMBDA_RESERVED_CONCURRENCY_IS_A_CEILING_AND_A_FLOOR",
  );
}
fires(
  "a positive reservation",
  lambda({ ReservedConcurrentExecutions: 50 }),
  "AWS_LAMBDA_RESERVED_CONCURRENCY_IS_A_CEILING_AND_A_FLOOR",
);
silent("no reservation at all", lambda(), "AWS_LAMBDA_RESERVED_CONCURRENCY_ZERO");
silent(
  "and no pool note either",
  lambda(),
  "AWS_LAMBDA_RESERVED_CONCURRENCY_IS_A_CEILING_AND_A_FLOOR",
);

// VPC.
{
  const r = lambda({ VpcConfig: { SubnetIds: ["subnet-a", "subnet-b"], SecurityGroupIds: ["sg-1"] } });
  fires("a function in a VPC", r, "AWS_LAMBDA_IN_VPC_HAS_NO_INTERNET");
  silent("with two subnets", r, "AWS_LAMBDA_SINGLE_SUBNET");
}
fires(
  "one subnet",
  lambda({ VpcConfig: { SubnetIds: ["subnet-a"], SecurityGroupIds: ["sg-1"] } }),
  "AWS_LAMBDA_SINGLE_SUBNET",
);
silent("no VPC at all", lambda(), "AWS_LAMBDA_IN_VPC_HAS_NO_INTERNET");
silent(
  "and an empty subnet list is not a VPC",
  lambda({ VpcConfig: { SubnetIds: [] } }),
  "AWS_LAMBDA_IN_VPC_HAS_NO_INTERNET",
);

// Everything else.
fires("no dead letter config", analyzeLambdaConfig('{"FunctionName":"f"}'), "AWS_LAMBDA_NO_FAILURE_DESTINATION");
silent("a dead letter target", lambda(), "AWS_LAMBDA_NO_FAILURE_DESTINATION");
fires("x86_64", lambda({ Architectures: ["x86_64"] }), "AWS_LAMBDA_NOT_ON_GRAVITON");
silent("arm64", lambda(), "AWS_LAMBDA_NOT_ON_GRAVITON");
fires("tracing off", lambda({ TracingConfig: { Mode: "PassThrough" } }), "AWS_LAMBDA_NO_TRACING");
silent("tracing active", lambda(), "AWS_LAMBDA_NO_TRACING");
ok(
  "the verdict says values are withheld",
  lambda().verdict.detail.includes("length only"),
);

// ---------------------------------------------------------------------------
// 2. SQS visibility timeout
// ---------------------------------------------------------------------------

const sqs = calculateVisibilityTimeout;

ok("empty input is not an error", sqs("").findings.length === 0);
ok(
  "nothing recognisable is said so",
  sqs("hello there").verdict.title === "Nothing recognisable in that",
);

// The headline arithmetic: six times the function timeout.
{
  const r = sqs("function timeout: 30\nvisibility timeout: 180\nmaxReceiveCount: 5\nwait time: 20");
  ok("30 second function recommends 180", r.verdict.title.includes("180 seconds"));
  silent("and 180 is not below the recommendation", r, "AWS_SQS_VISIBILITY_BELOW_RECOMMENDED");
  silent("nor below the function timeout", r, "AWS_SQS_VISIBILITY_BELOW_FUNCTION_TIMEOUT");
}
ok(
  "a 60 second function recommends 360",
  sqs("function timeout: 60").verdict.title.includes("360 seconds"),
);

// The key parse bug this tool would otherwise have: `timeout` matching inside
// `visibility timeout`. If it did, this input would report a function timeout
// of 180 and recommend 1080.
{
  const r = sqs("visibility timeout: 180\nmaxReceiveCount: 5\nwait time: 20");
  ok(
    "a visibility timeout alone is not read as a function timeout",
    !r.verdict.title.includes("1080"),
  );
  ok("and no recommendation is invented", r.verdict.title === "Queue settings read");
}

// Below the function timeout is the duplicate-delivery case.
{
  const r = sqs("function timeout: 60\nvisibility timeout: 30\nmaxReceiveCount: 5\nwait time: 20");
  fires("visibility under the function timeout", r, "AWS_SQS_VISIBILITY_BELOW_FUNCTION_TIMEOUT");
  ok(
    "and it is critical, because the symptom looks like an application bug",
    find(r, "AWS_SQS_VISIBILITY_BELOW_FUNCTION_TIMEOUT")?.severity === "critical",
  );
  silent("and the softer finding does not also fire", r, "AWS_SQS_VISIBILITY_BELOW_RECOMMENDED");
}
// Equal is not below, so it is the softer finding.
{
  const r = sqs("function timeout: 60\nvisibility timeout: 60\nmaxReceiveCount: 5\nwait time: 20");
  silent("visibility equal to the function timeout", r, "AWS_SQS_VISIBILITY_BELOW_FUNCTION_TIMEOUT");
  fires("but still below the recommendation", r, "AWS_SQS_VISIBILITY_BELOW_RECOMMENDED");
}

fires(
  "a function timeout that needs more than twelve hours of visibility",
  sqs("function timeout: 9000\nvisibility timeout: 43200\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_RECOMMENDED_OVER_MAXIMUM",
);
fires(
  "a visibility timeout over twelve hours",
  sqs("function timeout: 30\nvisibility timeout: 50000\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_VISIBILITY_OVER_MAXIMUM",
);
silent(
  "exactly twelve hours",
  sqs("function timeout: 30\nvisibility timeout: 43200\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_VISIBILITY_OVER_MAXIMUM",
);

fires("no maxReceiveCount", sqs("function timeout: 30\nwait time: 20"), "AWS_SQS_NO_REDRIVE_POLICY");
silent(
  "a maxReceiveCount",
  sqs("function timeout: 30\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_NO_REDRIVE_POLICY",
);

// The retention rule.
{
  const r = sqs(
    "function timeout: 30\nmaxReceiveCount: 5\nwait time: 20\nretention: 345600\ndlq retention: 345600",
  );
  fires("a dead letter queue with the same retention", r, "AWS_SQS_DLQ_RETENTION_TOO_SHORT");
  ok(
    "and the original enqueue timestamp is the reason given",
    (find(r, "AWS_SQS_DLQ_RETENTION_TOO_SHORT")?.detail ?? "").includes("ORIGINAL enqueue"),
  );
}
silent(
  "a longer dead letter retention",
  sqs(
    "function timeout: 30\nmaxReceiveCount: 5\nwait time: 20\nretention: 345600\ndlq retention: 1209600",
  ),
  "AWS_SQS_DLQ_RETENTION_TOO_SHORT",
);
fires(
  "a shorter dead letter retention is worse still",
  sqs(
    "function timeout: 30\nmaxReceiveCount: 5\nwait time: 20\nretention: 345600\ndlq retention: 60",
  ),
  "AWS_SQS_DLQ_RETENTION_TOO_SHORT",
);
fires(
  "a redrive policy with no stated dead letter retention",
  sqs("function timeout: 30\nmaxReceiveCount: 5\nwait time: 20\nretention: 345600"),
  "AWS_SQS_DLQ_RETENTION_UNSTATED",
);

// Polling and batching.
fires("no wait time", sqs("function timeout: 30\nmaxReceiveCount: 5"), "AWS_SQS_SHORT_POLLING");
fires("a wait time of zero", sqs("function timeout: 30\nmaxReceiveCount: 5\nwait time: 0"), "AWS_SQS_SHORT_POLLING");
silent(
  "a wait time of 20",
  sqs("function timeout: 30\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_SHORT_POLLING",
);
fires(
  "a batch of 10 with no partial failure reporting",
  sqs("function timeout: 30\nbatch size: 10\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_NO_PARTIAL_BATCH_FAILURE",
);
silent(
  "a batch of 1",
  sqs("function timeout: 30\nbatch size: 1\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_NO_PARTIAL_BATCH_FAILURE",
);
silent(
  "a batch of 10 with ReportBatchItemFailures",
  sqs(
    "function timeout: 30\nbatch size: 10\nmaxReceiveCount: 5\nwait time: 20\nReportBatchItemFailures: true",
  ),
  "AWS_SQS_NO_PARTIAL_BATCH_FAILURE",
);

fires(
  "a FIFO queue",
  sqs("fifo\nfunction timeout: 30\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_FIFO_HEAD_OF_LINE_BLOCKING",
);
silent(
  "a standard queue",
  sqs("function timeout: 30\nmaxReceiveCount: 5\nwait time: 20"),
  "AWS_SQS_FIFO_HEAD_OF_LINE_BLOCKING",
);

// ---------------------------------------------------------------------------
// 3. EventBridge pattern matching
// ---------------------------------------------------------------------------

const match = (pattern: unknown, event: unknown) =>
  testEventBridgePattern(`pattern:\n${JSON.stringify(pattern)}\nevent:\n${JSON.stringify(event)}`);

const matches = (label: string, pattern: unknown, event: unknown) =>
  ok(`${label} matches`, match(pattern, event).verdict.ok);
const misses = (label: string, pattern: unknown, event: unknown) =>
  ok(`${label} does not match`, !match(pattern, event).verdict.ok);

const EVENT = {
  version: "0",
  "detail-type": "Object Created",
  source: "aws.s3",
  account: "111122223333",
  region: "eu-west-1",
  resources: ["arn:aws:s3:::my-bucket"],
  detail: {
    bucket: { name: "my-bucket" },
    object: { key: "uploads/report.pdf", size: 4096 },
    reason: "PutObject",
  },
};

ok("empty input is not an error", testEventBridgePattern("").findings.length === 0);
ok(
  "one document alone is refused",
  testEventBridgePattern('{"source": ["aws.s3"]}').verdict.title === "Nothing to compare",
);
ok(
  "a combined object with pattern and event keys is accepted",
  testEventBridgePattern(
    JSON.stringify({ pattern: { source: ["aws.s3"] }, event: EVENT }),
  ).verdict.ok,
);
ok(
  "bad JSON in the labelled form is reported",
  testEventBridgePattern("pattern:\n{oops\nevent:\n{}").verdict.title === "Not valid JSON",
);

// The basics.
matches("a source that is present", { source: ["aws.s3"] }, EVENT);
misses("a source that is not", { source: ["aws.ec2"] }, EVENT);
matches("one of several alternatives", { source: ["aws.ec2", "aws.s3"] }, EVENT);
matches("two keys that both hold", { source: ["aws.s3"], "detail-type": ["Object Created"] }, EVENT);
misses("two keys where one does not", { source: ["aws.s3"], "detail-type": ["Object Deleted"] }, EVENT);
matches("a nested key", { detail: { bucket: { name: ["my-bucket"] } } }, EVENT);
misses("a nested key with the wrong value", { detail: { bucket: { name: ["other"] } } }, EVENT);
misses("a key the event does not have", { missing: ["x"] }, EVENT);

// Keys the event has and the pattern does not are ignored. That is the whole
// model, and getting it backwards would make almost every pattern fail.
matches("a pattern that mentions only one of many keys", { region: ["eu-west-1"] }, EVENT);

// The mistake everybody makes.
{
  const r = match({ source: "aws.s3" }, EVENT);
  ok("a bare string does not match", !r.verdict.ok);
  fires("a bare string", r, "AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY");
  ok(
    "and it is critical, because the rule is created and never fires",
    find(r, "AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY")?.severity === "critical",
  );
  ok(
    "and the path is named",
    (find(r, "AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY")?.title ?? "").includes("source"),
  );
}
// A genuine mismatch is a different finding from a malformed pattern.
silent("a real mismatch", match({ source: ["aws.ec2"] }, EVENT), "AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY");
fires("a real mismatch", match({ source: ["aws.ec2"] }, EVENT), "AWS_EVENTBRIDGE_NO_MATCH_AT");
ok(
  "the mismatch names the path it failed at",
  (find(match({ detail: { reason: ["CopyObject"] } }, EVENT), "AWS_EVENTBRIDGE_NO_MATCH_AT")
    ?.resource ?? "") === "detail.reason",
);
fires(
  "a bare number is the same mistake",
  match({ detail: { object: { size: 4096 } } }, EVENT),
  "AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY",
);

// prefix and suffix.
matches("prefix", { detail: { object: { key: [{ prefix: "uploads/" }] } } }, EVENT);
misses("a prefix that does not hold", { detail: { object: { key: [{ prefix: "archive/" }] } } }, EVENT);
matches("suffix", { detail: { object: { key: [{ suffix: ".pdf" }] } } }, EVENT);
misses("a suffix that does not hold", { detail: { object: { key: [{ suffix: ".png" }] } } }, EVENT);
// Both are anchored. A value that merely contains the string is not a match,
// and there is no "contains" operator in EventBridge to reach for instead.
misses(
  "a prefix that appears mid-string",
  { detail: { object: { key: [{ prefix: "report" }] } } },
  EVENT,
);
misses(
  "a suffix that appears mid-string",
  { detail: { object: { key: [{ suffix: "report" }] } } },
  EVENT,
);

// equals-ignore-case, which exists precisely because matching is case sensitive.
misses("an exact match with the wrong case", { source: ["AWS.S3"] }, EVENT);
matches("equals-ignore-case", { source: [{ "equals-ignore-case": "AWS.S3" }] }, EVENT);
misses("equals-ignore-case with a different value", { source: [{ "equals-ignore-case": "aws.ec2" }] }, EVENT);

// wildcard.
matches("a wildcard in the middle", { detail: { object: { key: [{ wildcard: "uploads/*.pdf" }] } } }, EVENT);
misses("a wildcard that does not hold", { detail: { object: { key: [{ wildcard: "*.png" }] } } }, EVENT);
// A wildcard is anchored at both ends, so a bare fragment does not match.
misses("an unanchored fragment", { detail: { object: { key: [{ wildcard: "report" }] } } }, EVENT);
matches("the same fragment with stars", { detail: { object: { key: [{ wildcard: "*report*" }] } } }, EVENT);
// Regex metacharacters in a wildcard are literal, not operators.
misses("a dot is literal, not any character", { source: [{ wildcard: "aws.s." }] }, EVENT);

// anything-but.
matches("anything-but a value that is not there", { source: [{ "anything-but": ["aws.ec2"] }] }, EVENT);
misses("anything-but the value that is", { source: [{ "anything-but": ["aws.s3"] }] }, EVENT);
matches(
  "anything-but a prefix that does not hold",
  { detail: { object: { key: [{ "anything-but": { prefix: "tmp/" } }] } } },
  EVENT,
);
misses(
  "anything-but a prefix that does",
  { detail: { object: { key: [{ "anything-but": { prefix: "uploads/" } }] } } },
  EVENT,
);

// numeric.
matches("numeric greater than", { detail: { object: { size: [{ numeric: [">", 1024] }] } } }, EVENT);
misses("numeric greater than a larger number", { detail: { object: { size: [{ numeric: [">", 8192] }] } } }, EVENT);
matches("a numeric range", { detail: { object: { size: [{ numeric: [">=", 4096, "<", 8192] }] } } }, EVENT);
misses("a range that excludes it", { detail: { object: { size: [{ numeric: [">", 4096] }] } } }, EVENT);
// Every pair has to hold, not just the first. A range whose lower bound is
// satisfied and whose upper bound is not is the case that catches a matcher
// which stops after the first comparison.
misses(
  "a range whose upper bound excludes it",
  { detail: { object: { size: [{ numeric: [">", 1024, "<", 2048] }] } } },
  EVENT,
);
matches("numeric equal", { detail: { object: { size: [{ numeric: ["=", 4096] }] } } }, EVENT);
misses("numeric against a string field", { source: [{ numeric: [">", 1] }] }, EVENT);

// exists, which is the only operator that reads an absent field.
matches("exists true on a present field", { detail: { reason: [{ exists: true }] } }, EVENT);
misses("exists true on an absent field", { detail: { missing: [{ exists: true }] } }, EVENT);
matches("exists false on an absent field", { detail: { missing: [{ exists: false }] } }, EVENT);
misses("exists false on a present field", { detail: { reason: [{ exists: false }] } }, EVENT);

// $or takes whole sub-patterns rather than values.
matches(
  "$or where the second branch holds",
  { $or: [{ source: ["aws.ec2"] }, { source: ["aws.s3"] }] },
  EVENT,
);
misses("$or where neither does", { $or: [{ source: ["aws.ec2"] }, { source: ["aws.rds"] }] }, EVENT);
matches(
  "$or over different keys",
  { $or: [{ region: ["us-east-1"] }, { "detail-type": ["Object Created"] }] },
  EVENT,
);

// An array in the EVENT matches if any element does.
matches("an element of an array field", { resources: ["arn:aws:s3:::my-bucket"] }, EVENT);
misses("an element that is not there", { resources: ["arn:aws:s3:::other"] }, EVENT);
matches(
  "a content filter against an array field",
  { resources: [{ prefix: "arn:aws:s3:::" }] },
  EVENT,
);
// An object sub-pattern against an array of objects checks each element.
matches(
  "an object sub-pattern inside an array",
  { detail: { records: { id: ["a"] } } },
  { detail: { records: [{ id: "b" }, { id: "a" }] } },
);
misses(
  "an object sub-pattern matching no element",
  { detail: { records: { id: ["c"] } } },
  { detail: { records: [{ id: "b" }, { id: "a" }] } },
);

// An unknown operator is a mistake, not a silent pass.
misses("an operator that does not exist", { source: [{ "starts-with": "aws" }] }, EVENT);
ok(
  "and it says which operator",
  surface(match({ source: [{ "starts-with": "aws" }] }, EVENT)).includes("starts-with"),
);
// cidr is honestly declined rather than approximated.
{
  const r = match({ detail: { ip: [{ cidr: "10.0.0.0/8" }] } }, { detail: { ip: "10.1.2.3" } });
  ok("cidr does not claim a match", !r.verdict.ok);
  ok("and says it is not evaluated here", surface(r).includes("not evaluated here"));
}

// The note on a successful match.
fires("a matching pattern", match({ source: ["aws.s3"] }, EVENT), "AWS_EVENTBRIDGE_CASE_SENSITIVE");
silent("a failing one", match({ source: ["aws.ec2"] }, EVENT), "AWS_EVENTBRIDGE_CASE_SENSITIVE");
ok(
  "the verdict says extra event keys are ignored",
  match({ source: ["aws.s3"] }, EVENT).verdict.detail.includes("ignored"),
);
ok(
  "and a failure counts the disagreements",
  match({ source: ["aws.ec2"] }, EVENT).verdict.detail.includes("1 place"),
);
ok(
  "two disagreements read as plural",
  match({ source: ["aws.ec2"], region: ["us-east-1"] }, EVENT).verdict.detail.includes("2 places"),
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} aws serverless checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${checks}/${checks} aws serverless checks passed`);
