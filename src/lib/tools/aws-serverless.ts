// Three tools about the serverless pieces developers reach for first.
//
//   analyzeLambdaConfig      - memory is the CPU dial, reserved concurrency of
//                              zero is a full stop rather than a default, and a
//                              function in a VPC with no NAT and no endpoint
//                              cannot reach AWS itself.
//   calculateVisibilityTimeout - a message's retention is measured from its
//                              ORIGINAL enqueue time, so a dead letter queue
//                              with the same retention as its source deletes
//                              arrivals immediately.
//   testEventBridgePattern   - a real matcher, because the rule that catches
//                              everybody is that a pattern's leaf value must
//                              be an array, and a plain string silently
//                              matches nothing.
//
// Environment variable values are never echoed. Names and lengths only, per
// the rule in README.md, because a Lambda configuration is where people keep
// the credential they should not have.

import { type AnalysisResult, type Finding } from "./findings";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const badJson = (e: unknown, what: string): AnalysisResult => ({
  verdict: {
    ok: false,
    title: "Not valid JSON",
    detail: `${e instanceof Error ? e.message : String(e)}. ${what}`,
  },
  findings: [],
});

// ---------------------------------------------------------------------------
// 1. Lambda configuration
// ---------------------------------------------------------------------------

/**
 * Runtimes past their end of support. AWS stops security patches, then blocks
 * updates to the function, then blocks invocation. Checked against the AWS
 * runtime support policy on this date; treat it as a prompt to look rather
 * than as an authority.
 */
const RUNTIMES_CHECKED = "2026-07-30";
const DEPRECATED_RUNTIMES: Record<string, string> = {
  "nodejs12.x": "nodejs22.x",
  "nodejs14.x": "nodejs22.x",
  "nodejs16.x": "nodejs22.x",
  "nodejs18.x": "nodejs22.x",
  "python3.7": "python3.13",
  "python3.8": "python3.13",
  "python3.9": "python3.13",
  "ruby2.7": "ruby3.3",
  "java8": "java21",
  "java8.al2": "java21",
  "dotnet6": "dotnet8",
  "dotnet7": "dotnet8",
  "dotnetcore3.1": "dotnet8",
  "go1.x": "provided.al2023",
  provided: "provided.al2023",
};

/** One full vCPU is allocated at this much memory. */
const VCPU_AT_MB = 1769;

/** API Gateway's default integration timeout, in seconds. */
const APIGW_TIMEOUT = 29;

/** Environment variable names whose value should never be in a Lambda config. */
const SECRET_NAME = /(pass(word|wd)?|secret|token|api[-_]?key|credential|private[-_]?key|access[-_]?key)/i;

interface LambdaConfig {
  FunctionName?: string;
  Runtime?: string;
  Timeout?: number;
  MemorySize?: number;
  Architectures?: string[];
  Environment?: { Variables?: Record<string, string> };
  VpcConfig?: { SubnetIds?: string[]; SecurityGroupIds?: string[]; VpcId?: string };
  DeadLetterConfig?: { TargetArn?: string };
  EphemeralStorage?: { Size?: number };
  ReservedConcurrentExecutions?: number;
  TracingConfig?: { Mode?: string };
  Layers?: unknown[];
  PackageType?: string;
}

export const analyzeLambdaConfig = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "analyze",
      "Paste the output of aws lambda get-function-configuration. Environment variable values are never shown or exported.",
    );
  }

  let doc: Obj;
  try {
    doc = JSON.parse(src) as Obj;
  } catch (e) {
    return badJson(e, "Expected the JSON from aws lambda get-function-configuration.");
  }

  // get-function returns { Configuration: {...} }, get-function-configuration
  // returns the configuration itself. Accept both, since nobody remembers.
  const cfg: LambdaConfig = isObj(doc.Configuration)
    ? (doc.Configuration as LambdaConfig)
    : (doc as LambdaConfig);

  const name = typeof cfg.FunctionName === "string" ? cfg.FunctionName : "the function";
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  const memory = typeof cfg.MemorySize === "number" ? cfg.MemorySize : null;
  const timeout = typeof cfg.Timeout === "number" ? cfg.Timeout : null;
  const runtime = typeof cfg.Runtime === "string" ? cfg.Runtime : null;
  const arch = Array.isArray(cfg.Architectures) ? String(cfg.Architectures[0]) : null;
  const reserved = cfg.ReservedConcurrentExecutions;

  rows.push(`Function   ${name}`);
  if (runtime !== null) rows.push(`Runtime    ${runtime}`);
  if (arch !== null) rows.push(`Arch       ${arch}`);
  if (memory !== null) {
    rows.push(
      `Memory     ${memory} MB, about ${(memory / VCPU_AT_MB).toFixed(2)} vCPU`,
    );
  }
  if (timeout !== null) rows.push(`Timeout    ${timeout} s`);
  if (reserved !== undefined) rows.push(`Reserved   ${String(reserved)}`);

  if (runtime !== null && DEPRECATED_RUNTIMES[runtime] !== undefined) {
    add({
      id: "AWS_LAMBDA_DEPRECATED_RUNTIME",
      severity: "high",
      lens: "security",
      title: `${runtime} is past end of support`,
      resource: name,
      detail:
        "A deprecated runtime stops receiving security patches first, then AWS blocks configuration updates, then it blocks invocation. Each of those lands on a different date, so the function keeps working right up until it does not.",
      fix: `Move to ${DEPRECATED_RUNTIMES[runtime]}. Runtime support checked on ${RUNTIMES_CHECKED}, so confirm the current dates in the AWS runtime support policy.`,
    });
  }

  // Memory is the CPU dial. This is the single most useful thing to know about
  // Lambda pricing, and it is not where anybody looks for it.
  if (memory !== null && memory <= 512) {
    add({
      id: "AWS_LAMBDA_MEMORY_IS_THE_CPU_DIAL",
      severity: "info",
      lens: "cost",
      title: `${memory} MB is about ${(memory / VCPU_AT_MB).toFixed(2)} of a vCPU`,
      resource: name,
      detail: `Lambda allocates CPU in proportion to memory, with a full vCPU at ${VCPU_AT_MB} MB. A function that is CPU-bound rather than memory-bound often costs LESS at higher memory, because it finishes proportionally faster and billing is memory multiplied by duration.`,
      fix: "Measure at 512, 1024 and 1769 MB before choosing. AWS Lambda Power Tuning does this as a state machine, and the answer is frequently not the smallest setting.",
    });
  }

  if (memory !== null && (memory < 128 || memory > 10240)) {
    add({
      id: "AWS_LAMBDA_MEMORY_OUT_OF_RANGE",
      severity: "high",
      lens: "validity",
      title: `${memory} MB is outside the allowed 128 to 10240 MB`,
      resource: name,
      detail: "The API rejects the update.",
      fix: "Choose a value between 128 and 10240 MB.",
    });
  }

  if (timeout !== null && timeout > 900) {
    add({
      id: "AWS_LAMBDA_TIMEOUT_OVER_MAXIMUM",
      severity: "high",
      lens: "validity",
      title: `${timeout} seconds is over the 900 second maximum`,
      resource: name,
      detail: "Fifteen minutes is a hard ceiling on Lambda and cannot be raised.",
      fix: "Split the work, or run it on Fargate or Batch, which have no such limit.",
    });
  }

  if (timeout !== null && timeout > APIGW_TIMEOUT) {
    add({
      id: "AWS_LAMBDA_TIMEOUT_EXCEEDS_API_GATEWAY",
      severity: "medium",
      lens: "reliability",
      title: `${timeout} seconds is longer than API Gateway waits`,
      resource: name,
      detail: `API Gateway's default integration timeout is ${APIGW_TIMEOUT} seconds. Past it the caller gets a 504 while the function carries on running and being billed to completion, so the retry that follows starts a second copy of work the first one is still doing.`,
      fix: "If this is not behind API Gateway, ignore it. If it is, make the call asynchronous and return a job id, or raise the integration timeout, which needs a service quota increase.",
    });
  }

  if (reserved === 0) {
    add({
      id: "AWS_LAMBDA_RESERVED_CONCURRENCY_ZERO",
      severity: "critical",
      lens: "reliability",
      title: "Reserved concurrency of zero throttles every invocation",
      resource: name,
      detail:
        "This is the documented way to switch a function off, and it is also what a script writes when a variable was empty. Every invocation is rejected with a throttle, and asynchronous invocations are retried and then dropped.",
      fix: "Remove the reservation entirely to use the account's shared pool, which is not the same as setting it to zero.",
    });
  } else if (typeof reserved === "number" && reserved > 0) {
    add({
      id: "AWS_LAMBDA_RESERVED_CONCURRENCY_IS_A_CEILING_AND_A_FLOOR",
      severity: "info",
      lens: "reliability",
      title: `Reserved concurrency of ${reserved} is taken out of the account pool`,
      resource: name,
      detail:
        "It guarantees this function that much concurrency and caps it there, and it removes that much from the shared pool every other function in the region draws on. It is not provisioned concurrency, which is a separate setting that keeps environments warm.",
      fix: "Check the account's unreserved concurrency before adding more. AWS requires at least 100 to remain unreserved.",
    });
  }

  // The VPC trap.
  const subnets = cfg.VpcConfig?.SubnetIds ?? [];
  if (subnets.length > 0) {
    add({
      id: "AWS_LAMBDA_IN_VPC_HAS_NO_INTERNET",
      severity: "medium",
      lens: "reliability",
      title: "A function in a VPC reaches nothing outside it without help",
      resource: name,
      detail:
        "That includes the AWS APIs. Calls to S3, DynamoDB, Secrets Manager and even Lambda itself hang until the function times out, with no error that mentions networking. A public subnet does not fix it, because a Lambda network interface has no public address.",
      fix: "Put it in private subnets with a NAT gateway, or add VPC endpoints for the services it calls. Gateway endpoints for S3 and DynamoDB are free; interface endpoints are not.",
    });
    if (subnets.length < 2) {
      add({
        id: "AWS_LAMBDA_SINGLE_SUBNET",
        severity: "medium",
        lens: "reliability",
        title: "Only one subnet, so one availability zone",
        resource: name,
        detail:
          "If that zone is impaired the function stops entirely, and it is also a smaller pool of addresses for the network interfaces Lambda creates.",
        fix: "List at least two subnets in different availability zones.",
      });
    }
  }

  // Environment variables. Names and lengths only, never values.
  const vars = cfg.Environment?.Variables ?? {};
  const varNames = Object.keys(vars);
  const suspicious = varNames.filter((k) => SECRET_NAME.test(k));
  if (varNames.length > 0) {
    rows.push(
      `Env vars   ${varNames
        .map((k) => `${k} (${String(vars[k] ?? "").length} chars, not shown)`)
        .join(", ")}`,
    );
  }
  if (suspicious.length > 0) {
    add({
      id: "AWS_LAMBDA_SECRET_IN_ENVIRONMENT",
      severity: "high",
      lens: "security",
      title: `${suspicious.join(", ")} looks like a secret held in the configuration`,
      resource: name,
      detail:
        "Lambda environment variables are returned in full by lambda:GetFunctionConfiguration, which is part of every read-only role, and they appear in CloudFormation drift output and in the console without a reveal step. The values are not shown here and are not in the export.",
      fix: "Store the value in Secrets Manager or Parameter Store and keep only its name in the environment. Fetch it outside the handler so it is cached for the life of the execution environment.",
    });
  }

  if (cfg.DeadLetterConfig?.TargetArn === undefined) {
    add({
      id: "AWS_LAMBDA_NO_FAILURE_DESTINATION",
      severity: "medium",
      lens: "reliability",
      title: "Asynchronous failures are discarded without a trace",
      resource: name,
      detail:
        "An asynchronous invocation is retried twice and then dropped. Without a dead letter queue or an on-failure destination, the event is gone and the only evidence is a metric.",
      fix: "Set an on-failure destination, which carries the response as well as the event. A dead letter queue is the older mechanism and carries only the event.",
    });
  }

  if (arch === "x86_64") {
    add({
      id: "AWS_LAMBDA_NOT_ON_GRAVITON",
      severity: "info",
      lens: "cost",
      title: "arm64 is cheaper per millisecond than x86_64",
      resource: name,
      detail:
        "For an interpreted runtime the switch is usually a one-line change, and performance is comparable or better. The exception is a package with a compiled native dependency, which has to be built for the architecture.",
      fix: 'Set Architectures to ["arm64"] and run the tests. Check any binary dependency first.',
    });
  }

  const ephemeral = cfg.EphemeralStorage?.Size;
  if (typeof ephemeral === "number" && ephemeral > 512) {
    rows.push(`/tmp       ${ephemeral} MB`);
  }

  if (cfg.TracingConfig?.Mode !== "Active") {
    add({
      id: "AWS_LAMBDA_NO_TRACING",
      severity: "low",
      lens: "reliability",
      title: "X-Ray tracing is off",
      resource: name,
      detail:
        "Without it, a slow invocation shows one duration and no breakdown, so the time spent waiting on a downstream call is indistinguishable from the time spent computing.",
      fix: 'Set TracingConfig Mode to "Active". It needs the AWSXRayDaemonWriteAccess permissions on the execution role.',
    });
  }

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title: `${name} read`,
      detail:
        "Environment variable values are reported by length only and never appear in the output or the export.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Configuration",
  };
};

// ---------------------------------------------------------------------------
// 2. SQS visibility timeout
// ---------------------------------------------------------------------------

/** AWS's recommended multiple of the function timeout, for a Lambda consumer. */
const VISIBILITY_MULTIPLE = 6;

/** The SQS ceiling, in seconds. Twelve hours. */
const MAX_VISIBILITY = 43200;

/**
 * Read `key: value` from a line. Anchored to the start of a line on purpose:
 * without it, the key `timeout` matches inside `visibility timeout: 180` and
 * the tool reads one number as two different settings.
 */
const num = (src: string, keys: string[]): number | null => {
  for (const key of keys) {
    const re = new RegExp(`^\\s*["']?${key}["']?\\s*[:=]\\s*"?(\\d+)`, "im");
    const m = re.exec(src);
    if (m !== null) return Number(m[1]);
  }
  return null;
};

const flag = (src: string, key: string): boolean =>
  new RegExp(`^\\s*["']?${key}["']?\\s*[:=]\\s*"?(true|yes)`, "im").test(src);

export const calculateVisibilityTimeout = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      "Describe the queue and its consumer, one per line, for example: function timeout: 30, batch size: 10, visibility timeout: 30, retention: 345600.",
    );
  }

  const fnTimeout = num(src, ["function timeout", "lambda timeout", "handler timeout", "timeout"]);
  const visibility = num(src, ["visibility timeout", "visibility", "VisibilityTimeout"]);
  const batch = num(src, ["batch size", "BatchSize"]);
  const retention = num(src, ["retention", "MessageRetentionPeriod"]);
  const dlqRetention = num(src, ["dlq retention", "dead letter retention"]);
  const maxReceive = num(src, ["maxReceiveCount", "max receive count", "max receives"]);
  const waitTime = num(src, ["wait time", "ReceiveMessageWaitTimeSeconds", "long polling"]);
  const fifo = /\bfifo\b/i.test(src);
  const partialFailures = flag(src, "ReportBatchItemFailures") || /partial batch/i.test(src);

  if (fnTimeout === null && visibility === null) {
    return {
      verdict: {
        ok: false,
        title: "Nothing recognisable in that",
        detail:
          "Expected at least a function timeout or a visibility timeout. Lines look like `function timeout: 30` or `visibility timeout: 180`.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  const recommended = fnTimeout === null ? null : fnTimeout * VISIBILITY_MULTIPLE;

  if (fnTimeout !== null) rows.push(`Function timeout    ${fnTimeout} s`);
  if (batch !== null) rows.push(`Batch size          ${batch}`);
  if (visibility !== null) rows.push(`Visibility timeout  ${visibility} s`);
  if (recommended !== null) {
    rows.push(`Recommended         ${recommended} s (${VISIBILITY_MULTIPLE} x the function timeout)`);
  }
  if (retention !== null) rows.push(`Retention           ${retention} s`);
  if (maxReceive !== null) rows.push(`maxReceiveCount     ${maxReceive}`);

  if (fnTimeout !== null && visibility !== null && visibility < fnTimeout) {
    add({
      id: "AWS_SQS_VISIBILITY_BELOW_FUNCTION_TIMEOUT",
      severity: "critical",
      lens: "reliability",
      title: `A ${visibility} second visibility timeout on a ${fnTimeout} second function delivers every message twice`,
      resource: "the queue",
      detail:
        "The message becomes visible again while the first consumer is still working on it, so a second consumer picks it up. Nothing errors, nothing is throttled, and the symptom is duplicated side effects that look like an application bug.",
      fix: `Set the visibility timeout to at least ${fnTimeout} seconds, and preferably ${recommended}.`,
    });
  } else if (recommended !== null && visibility !== null && visibility < recommended) {
    add({
      id: "AWS_SQS_VISIBILITY_BELOW_RECOMMENDED",
      severity: "medium",
      lens: "reliability",
      title: `${visibility} seconds is below the recommended ${recommended}`,
      resource: "the queue",
      detail: `AWS recommends ${VISIBILITY_MULTIPLE} times the function timeout for a Lambda event source mapping, which leaves room for the retries Lambda performs inside a single visibility window before the message is released.`,
      fix: `Set it to ${recommended} seconds.`,
    });
  }

  if (recommended !== null && recommended > MAX_VISIBILITY) {
    add({
      id: "AWS_SQS_RECOMMENDED_OVER_MAXIMUM",
      severity: "high",
      lens: "validity",
      title: `The recommended ${recommended} seconds is over the twelve hour maximum`,
      resource: "the queue",
      detail:
        "SQS caps the visibility timeout at 43200 seconds, so a long-running consumer cannot be covered by the timeout alone.",
      fix: "Extend the timeout while working with ChangeMessageVisibility, which is what a heartbeat in a long consumer is for.",
    });
  }

  if (visibility !== null && visibility > MAX_VISIBILITY) {
    add({
      id: "AWS_SQS_VISIBILITY_OVER_MAXIMUM",
      severity: "high",
      lens: "validity",
      title: `${visibility} seconds is over the twelve hour maximum`,
      resource: "the queue",
      detail: "SQS rejects anything above 43200 seconds.",
      fix: "Use 43200 or less, and extend with ChangeMessageVisibility if the work runs longer.",
    });
  }

  if (maxReceive === null) {
    add({
      id: "AWS_SQS_NO_REDRIVE_POLICY",
      severity: "high",
      lens: "reliability",
      title: "Without a redrive policy a failing message is retried forever",
      resource: "the queue",
      detail:
        "It comes back every visibility timeout until the retention period runs out, which is four days by default. Every one of those receives is billed, and every one invokes the consumer, so a single poison message can keep a function busy for days.",
      fix: "Add a redrive policy with a dead letter queue and a maxReceiveCount of about 5.",
    });
  }

  // The retention rule almost nobody knows.
  if (retention !== null && dlqRetention !== null && dlqRetention <= retention) {
    add({
      id: "AWS_SQS_DLQ_RETENTION_TOO_SHORT",
      severity: "high",
      lens: "reliability",
      title: "Messages will be deleted from the dead letter queue on arrival",
      resource: "the dead letter queue",
      detail:
        "A message keeps its ORIGINAL enqueue timestamp when it is moved to a dead letter queue. One that spent the source queue's whole retention failing is already at the limit, so a dead letter queue with the same retention discards it immediately and the queue that exists to catch failures is empty.",
      fix: `Set the dead letter queue's retention to the maximum of 1209600 seconds, fourteen days. Anything at or below the source's ${retention} is not a safety net.`,
    });
  } else if (retention !== null && dlqRetention === null && maxReceive !== null) {
    add({
      id: "AWS_SQS_DLQ_RETENTION_UNSTATED",
      severity: "info",
      lens: "reliability",
      title: "Check the dead letter queue's retention against the source's",
      resource: "the dead letter queue",
      detail:
        "A message carries its original enqueue timestamp into the dead letter queue, so if both queues have the same retention, anything that failed for the full period is deleted the moment it arrives.",
      fix: "Set the dead letter queue to fourteen days regardless of what the source is set to.",
    });
  }

  if (waitTime === 0 || waitTime === null) {
    add({
      id: "AWS_SQS_SHORT_POLLING",
      severity: "medium",
      lens: "cost",
      title: "Short polling costs more and can miss messages that are there",
      resource: "the queue",
      detail:
        "With a wait time of zero, SQS samples a subset of its servers, so a receive can come back empty while the queue is not. Every empty receive is a billed request, and a poller in a loop makes a great many of them.",
      fix: "Set ReceiveMessageWaitTimeSeconds to 20. It reduces both the cost and the latency, which is unusual.",
    });
  }

  if (batch !== null && batch > 1 && !partialFailures) {
    add({
      id: "AWS_SQS_NO_PARTIAL_BATCH_FAILURE",
      severity: "medium",
      lens: "reliability",
      title: `One bad message in a batch of ${batch} retries all ${batch}`,
      resource: "the event source mapping",
      detail:
        "Without partial batch responses, a batch either succeeds or fails whole. The messages that were already processed come back and are processed again, which turns a single poison message into repeated duplicate work.",
      fix: "Set FunctionResponseTypes to ReportBatchItemFailures on the event source mapping and return batchItemFailures from the handler. The handler has to return the identifiers, not just the flag.",
    });
  }

  if (fifo) {
    add({
      id: "AWS_SQS_FIFO_HEAD_OF_LINE_BLOCKING",
      severity: "high",
      lens: "reliability",
      title: "On a FIFO queue one poison message blocks its whole message group",
      resource: "the queue",
      detail:
        "Ordering is the guarantee, so nothing behind a failing message in the same group is delivered until it succeeds or is moved aside. A group keyed on a customer id therefore stops that customer entirely.",
      fix: "Keep a redrive policy with a low maxReceiveCount so the blockage clears, and choose the message group id so that a failure affects the smallest group it can.",
    });
  }

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title:
        recommended === null
          ? "Queue settings read"
          : `Set the visibility timeout to ${recommended} seconds`,
      detail:
        recommended === null
          ? "Add a function timeout line to get a recommended visibility timeout."
          : `${VISIBILITY_MULTIPLE} times the ${fnTimeout} second function timeout, which is what AWS recommends for a Lambda event source mapping.`,
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Settings",
  };
};

// ---------------------------------------------------------------------------
// 3. EventBridge pattern matching
// ---------------------------------------------------------------------------

const NUMERIC_OPS = new Set(["=", "!=", "<", "<=", ">", ">="]);

/** Result of matching one leaf, with the reason when it fails. */
interface LeafResult {
  matched: boolean;
  why: string;
}

const numericMatch = (spec: unknown[], value: unknown): LeafResult => {
  if (typeof value !== "number") {
    return { matched: false, why: `numeric needs a number, and the event has ${typeof value}` };
  }
  for (let i = 0; i < spec.length; i += 2) {
    const op = spec[i];
    const operand = spec[i + 1];
    if (typeof op !== "string" || !NUMERIC_OPS.has(op) || typeof operand !== "number") {
      return { matched: false, why: `numeric takes pairs of an operator and a number` };
    }
    const held =
      op === "=" ? value === operand
      : op === "!=" ? value !== operand
      : op === "<" ? value < operand
      : op === "<=" ? value <= operand
      : op === ">" ? value > operand
      : value >= operand;
    if (!held) return { matched: false, why: `${value} is not ${op} ${operand}` };
  }
  return { matched: true, why: "" };
};

/** Glob with `*` only, which is what EventBridge's wildcard operator supports. */
const wildcardMatch = (pattern: string, value: string): boolean => {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(value);
};

const contentMatch = (spec: Obj, value: unknown, present: boolean): LeafResult => {
  const [op] = Object.keys(spec);
  const operand = spec[op];

  switch (op) {
    case "exists":
      return operand === present
        ? { matched: true, why: "" }
        : { matched: false, why: `exists: ${String(operand)} but the field is ${present ? "present" : "absent"}` };
    case "prefix":
      if (typeof operand === "string") {
        return typeof value === "string" && value.startsWith(operand)
          ? { matched: true, why: "" }
          : { matched: false, why: `does not start with ${operand}` };
      }
      break;
    case "suffix":
      if (typeof operand === "string") {
        return typeof value === "string" && value.endsWith(operand)
          ? { matched: true, why: "" }
          : { matched: false, why: `does not end with ${operand}` };
      }
      break;
    case "equals-ignore-case":
      if (typeof operand === "string") {
        return typeof value === "string" && value.toLowerCase() === operand.toLowerCase()
          ? { matched: true, why: "" }
          : { matched: false, why: `is not ${operand} ignoring case` };
      }
      break;
    case "wildcard":
      if (typeof operand === "string") {
        return typeof value === "string" && wildcardMatch(operand, value)
          ? { matched: true, why: "" }
          : { matched: false, why: `does not match the wildcard ${operand}` };
      }
      break;
    case "anything-but": {
      const list = Array.isArray(operand) ? operand : [operand];
      // anything-but can also wrap prefix, which is the documented nesting.
      if (isObj(operand) && typeof operand.prefix === "string") {
        return typeof value === "string" && value.startsWith(operand.prefix)
          ? { matched: false, why: `starts with ${operand.prefix}, which anything-but excludes` }
          : { matched: true, why: "" };
      }
      return list.includes(value as never)
        ? { matched: false, why: `is one of the excluded values` }
        : { matched: true, why: "" };
    }
    case "numeric":
      return Array.isArray(operand)
        ? numericMatch(operand, value)
        : { matched: false, why: "numeric takes an array" };
    case "cidr":
      return {
        matched: false,
        why: "cidr is matched by EventBridge itself and is not evaluated here",
      };
    default:
      return { matched: false, why: `${op} is not an EventBridge content filter` };
  }
  return { matched: false, why: `${op} takes a string` };
};

/** One reason a match failed, with the path it failed at. */
interface Failure {
  path: string;
  why: string;
}

const matchValue = (
  pattern: unknown,
  value: unknown,
  present: boolean,
  path: string,
  failures: Failure[],
): boolean => {
  // A leaf in a pattern is an array of alternatives. Any one matching is enough.
  if (Array.isArray(pattern)) {
    // An array in the EVENT matches if any of its elements does, so each
    // alternative is tried against every element as well as against the array
    // itself. `resources` is an array on every AWS event, and a pattern that
    // did not do this would fail on the commonest field there is.
    const candidates = Array.isArray(value) ? value : [value];
    const reasons: string[] = [];

    for (const alt of pattern) {
      for (const candidate of candidates) {
        if (isObj(alt)) {
          const r = contentMatch(alt, candidate, present);
          if (r.matched) return true;
          reasons.push(r.why);
        } else if (alt === candidate) {
          return true;
        }
      }
    }

    failures.push({
      path,
      why:
        reasons.length > 0
          ? [...new Set(reasons)].join("; ")
          : `none of the ${pattern.length} alternative${pattern.length === 1 ? "" : "s"} matched ${
              present ? JSON.stringify(value) : "an absent field"
            }`,
    });
    return false;
  }

  if (isObj(pattern)) {
    // $or takes an array of whole sub-patterns.
    if (Array.isArray(pattern.$or)) {
      for (const branch of pattern.$or) {
        const scratch: Failure[] = [];
        if (matchValue(branch, value, present, path, scratch)) return true;
      }
      failures.push({ path, why: "no $or branch matched" });
      return false;
    }

    // An event array matches if ANY element satisfies the sub-pattern, which is
    // how `resources` and `detail.records` are usually written.
    if (Array.isArray(value)) {
      for (const item of value) {
        const scratch: Failure[] = [];
        if (matchValue(pattern, item, true, path, scratch)) return true;
      }
      failures.push({ path, why: "no element of the array matched" });
      return false;
    }

    let all = true;
    for (const [key, sub] of Object.entries(pattern)) {
      const child = isObj(value) ? value[key] : undefined;
      const childPresent = isObj(value) && key in value;
      if (!matchValue(sub, child, childPresent, path === "" ? key : `${path}.${key}`, failures)) {
        all = false;
      }
    }
    return all;
  }

  // A bare scalar in a pattern. EventBridge rejects this outright, and the
  // rejection is the single most common EventBridge mistake there is.
  failures.push({
    path,
    why: `the pattern value is a bare ${typeof pattern}, and EventBridge requires an array here`,
  });
  return false;
};

/** Pull two JSON documents out of a labelled paste, or one combined object. */
const splitDocuments = (src: string): { pattern: string; event: string } | null => {
  const labelled =
    /(?:^|\n)\s*pattern\s*:?\s*\n([\s\S]*?)\n\s*event\s*:?\s*\n([\s\S]*)$/i.exec(src);
  if (labelled !== null) return { pattern: labelled[1], event: labelled[2] };
  return null;
};

export const testEventBridgePattern = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      'Paste a pattern and an event, each under a "pattern:" and an "event:" line, or one object with pattern and event keys.',
    );
  }

  let pattern: unknown;
  let event: unknown;

  const split = splitDocuments(src);
  if (split !== null) {
    try {
      pattern = JSON.parse(split.pattern);
      event = JSON.parse(split.event);
    } catch (e) {
      return badJson(e, "Both the pattern and the event have to be valid JSON.");
    }
  } else {
    let doc: unknown;
    try {
      doc = JSON.parse(src);
    } catch (e) {
      return badJson(
        e,
        'Expected either a "pattern:" block and an "event:" block, or one object with pattern and event keys.',
      );
    }
    if (!isObj(doc) || doc.pattern === undefined || doc.event === undefined) {
      return {
        verdict: {
          ok: false,
          title: "Nothing to compare",
          detail:
            'Give both documents. Either a "pattern:" line followed by the pattern and an "event:" line followed by the event, or one object with pattern and event keys.',
        },
        findings: [],
      };
    }
    pattern = doc.pattern;
    event = doc.event;
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const failures: Failure[] = [];
  const matched = matchValue(pattern, event, true, "", failures);

  // The bare-scalar mistake gets its own finding, because the failure reason
  // alone reads like the values simply differed.
  const bareScalars = failures.filter((f) => f.why.includes("bare"));
  for (const f of bareScalars) {
    add({
      id: "AWS_EVENTBRIDGE_VALUE_NOT_AN_ARRAY",
      severity: "critical",
      lens: "validity",
      title: `${f.path} is not wrapped in an array`,
      resource: f.path,
      detail:
        'Every leaf value in an event pattern is a list of alternatives, so "detail-type": "Object Created" matches nothing while "detail-type": ["Object Created"] matches. PutRule accepts the pattern either way in some paths, so the rule exists and never fires.',
      fix: `Write it as an array: ${f.path.split(".").pop()}: [ ... ].`,
    });
  }

  for (const f of failures.filter((x) => !x.why.includes("bare"))) {
    add({
      id: "AWS_EVENTBRIDGE_NO_MATCH_AT",
      severity: "info",
      lens: "validity",
      title: `${f.path === "" ? "the event" : f.path}: ${f.why}`,
      resource: f.path === "" ? "the event" : f.path,
      detail: "This is one of the places the pattern and the event disagree.",
      fix: "Either widen the pattern here or check that the event really has the shape you expect.",
    });
  }

  if (matched) {
    add({
      id: "AWS_EVENTBRIDGE_CASE_SENSITIVE",
      severity: "info",
      lens: "reliability",
      title: "Matching is exact and case sensitive",
      resource: "the pattern",
      detail:
        "There is no partial or fuzzy matching. A pattern that works on one event will silently stop matching if a producer changes the case or adds a prefix to a value.",
      fix: "Use prefix, wildcard or equals-ignore-case where a value is not under your control.",
    });
  }

  return {
    verdict: {
      ok: matched,
      title: matched ? "The pattern matches this event" : "The pattern does not match this event",
      detail: matched
        ? "Every key in the pattern was found in the event with a matching value. Keys the event has and the pattern does not are ignored, which is the point."
        : `${failures.length} place${failures.length === 1 ? "" : "s"} where they disagree, listed below.`,
    },
    findings,
  };
};
