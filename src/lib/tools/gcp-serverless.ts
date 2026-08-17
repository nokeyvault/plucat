// Cloud Run services and Pub/Sub subscriptions, read for the settings that
// change behaviour rather than the ones that change limits.
//
// **Cloud Run throttles the CPU to near zero between requests.** Unless CPU is
// always allocated, everything that happens after the response is sent stops:
// a background goroutine, an async log flush, a metrics exporter, a deferred
// write. It does not fail, it pauses, and it resumes when the next request
// arrives on that instance, which can be minutes later or never. The symptom is
// work that completes on a busy service and vanishes on a quiet one.
//
// **Concurrency is per instance and memory is per instance too.** The default
// is 80 concurrent requests sharing one memory limit, so sizing memory from what
// one request needs undersizes it by up to eighty times. This is the other half
// of every Cloud Run out-of-memory report.
//
// **A Pub/Sub ack deadline is a promise, and the client library extends it for
// you up to a limit you probably have not set.** Past that limit the message is
// redelivered while the first attempt is still running, so the work happens
// twice and neither copy knows about the other. Duplicate delivery in Pub/Sub is
// usually this rather than a broker fault.
//
// **A dead letter topic needs two IAM grants that nothing checks.** The
// subscription's service agent must be able to publish to the dead letter topic
// AND to subscribe on the subscription itself. Without both, the dead letter
// policy is configured, visible in the console, and silently inert: messages
// redeliver forever instead.
//
// Nothing here calls Google. It reads the configuration you paste.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// =============================================================================
// 1. Cloud Run
// =============================================================================

/** Defaults the service applies when a field is absent. */
export const CLOUD_RUN_DEFAULTS = {
  concurrency: 80,
  timeoutSeconds: 300,
  maxTimeoutSeconds: 3600,
  memoryMib: 512,
  cpu: 1,
  maxInstances: 100,
  minInstances: 0,
};

/**
 * Minimum CPU for a given memory allocation.
 *
 * Cloud Run refuses a deployment where the two do not pair, and the message
 * names the CPU rather than the memory that forced it, so the field people
 * change is the wrong one.
 */
export const minCpuForMemory = (memoryMib: number): number => {
  if (memoryMib > 24 * 1024) return 8;
  if (memoryMib > 8 * 1024) return 4;
  if (memoryMib > 4 * 1024) return 2;
  return 1;
};

/** "512Mi", "2Gi", "1024M" and a bare number of MiB. */
export const parseMemory = (value: unknown): number | undefined => {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return undefined;
  const m = /^(\d+(?:\.\d+)?)\s*(Mi|Gi|M|G)?$/.exec(value.trim());
  if (m === null) return undefined;
  const n = Number(m[1]);
  const unit = m[2] ?? "Mi";
  if (unit === "Gi" || unit === "G") return n * 1024;
  return n;
};

/** "1", "2", "500m" for a fractional CPU. */
export const parseCpu = (value: unknown): number | undefined => {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return undefined;
  const m = /^(\d+(?:\.\d+)?)(m)?$/.exec(value.trim());
  if (m === null) return undefined;
  return m[2] === "m" ? Number(m[1]) / 1000 : Number(m[1]);
};

export interface CloudRunConfig {
  name: string;
  cpu: number;
  memoryMib: number;
  concurrency: number;
  timeoutSeconds: number;
  minInstances: number;
  maxInstances: number;
  cpuAlwaysAllocated: boolean;
  startupCpuBoost: boolean;
  /** True when the service allows unauthenticated invocations. */
  publiclyInvokable: boolean;
  port?: number;
  serviceAccount?: string;
}

const annotation = (source: Record<string, unknown>, key: string): string | undefined => {
  const meta = isRecord(source.metadata) ? source.metadata : {};
  const annotations = isRecord(meta.annotations) ? meta.annotations : {};
  const value = annotations[key];
  return typeof value === "string" ? value : undefined;
};

/**
 * A Cloud Run service, from the Knative YAML-as-JSON the API returns or from
 * the flattened shape `gcloud run services describe --format=json` prints.
 *
 * The settings that matter live in three different places depending on the
 * shape: container resources, template annotations, and top-level fields. A
 * reader that knows only one place silently gets defaults for the rest, which
 * for CPU allocation means reporting the safe answer when the unsafe one is
 * configured.
 */
export const parseCloudRunService = (doc: unknown): CloudRunConfig | null => {
  if (!isRecord(doc)) return null;
  const spec = isRecord(doc.spec) ? doc.spec : doc;
  const template = isRecord(spec.template) ? spec.template : spec;
  const templateSpec = isRecord(template.spec) ? template.spec : template;
  const containers = Array.isArray(templateSpec.containers) ? templateSpec.containers : [];
  const container = isRecord(containers[0]) ? containers[0] : {};
  const resources = isRecord(container.resources) ? container.resources : {};
  const limits = isRecord(resources.limits) ? resources.limits : {};

  const meta = isRecord(doc.metadata) ? doc.metadata : {};

  const cpuAnnotation = annotation(template, "run.googleapis.com/cpu-throttling");
  const boost = annotation(template, "run.googleapis.com/startup-cpu-boost");
  const minScale = annotation(template, "autoscaling.knative.dev/minScale");
  const maxScale = annotation(template, "autoscaling.knative.dev/maxScale");

  const port = isRecord(container.ports) ? undefined
    : Array.isArray(container.ports) && isRecord(container.ports[0])
      ? Number(container.ports[0].containerPort)
      : undefined;

  return {
    name: String(meta.name ?? doc.name ?? "service"),
    cpu: parseCpu(limits.cpu ?? doc.cpu) ?? CLOUD_RUN_DEFAULTS.cpu,
    memoryMib: parseMemory(limits.memory ?? doc.memory) ?? CLOUD_RUN_DEFAULTS.memoryMib,
    concurrency: Number(templateSpec.containerConcurrency ?? doc.concurrency ?? CLOUD_RUN_DEFAULTS.concurrency),
    timeoutSeconds: Number(templateSpec.timeoutSeconds ?? doc.timeout ?? CLOUD_RUN_DEFAULTS.timeoutSeconds),
    minInstances: Number(minScale ?? doc.minInstances ?? CLOUD_RUN_DEFAULTS.minInstances),
    maxInstances: Number(maxScale ?? doc.maxInstances ?? CLOUD_RUN_DEFAULTS.maxInstances),
    // The annotation is cpu-THROTTLING, so "false" means CPU is always
    // allocated. Reading it as "cpu-allocation" inverts the whole finding, and
    // the safe-looking direction is the wrong one.
    cpuAlwaysAllocated: cpuAnnotation === "false",
    startupCpuBoost: boost === "true",
    publiclyInvokable: doc.publiclyInvokable === true || doc.allowUnauthenticated === true,
    port: Number.isFinite(port) ? port : undefined,
    serviceAccount: typeof templateSpec.serviceAccountName === "string"
      ? templateSpec.serviceAccountName
      : typeof doc.serviceAccount === "string" ? doc.serviceAccount : undefined,
  };
};

export function analyzeCloudRunService(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste a Cloud Run service, from gcloud run services describe --format=json or the Knative YAML converted to JSON." },
      findings: [],
    };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (e) {
    return {
      verdict: { ok: false, title: "Not valid JSON", detail: (e as Error).message },
      findings: [],
    };
  }

  const s = parseCloudRunService(doc);
  if (s === null) {
    return {
      verdict: { ok: false, title: "Not a Cloud Run service", detail: "Expected an object with a spec.template, or the flattened shape gcloud prints." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const memoryPerRequest = s.concurrency > 0 ? s.memoryMib / s.concurrency : s.memoryMib;

  // --- THE finding ----------------------------------------------------------------
  if (!s.cpuAlwaysAllocated) {
    findings.push(f(
      "RUN-CPU-THROTTLED", "high", "reliability",
      "CPU is throttled between requests, so nothing runs after the response is sent",
      "cpu-throttling",
      "This is the default and it is not a performance setting, it is a change to what your code can do. Between requests the instance gets close to zero CPU, so a background goroutine, a deferred write, an async log flush or a metrics exporter stops mid-work and resumes only when the next request lands on that same instance, which may be minutes away or never. Nothing fails and nothing is logged. The symptom is work that completes under load and disappears when traffic is quiet.",
      "If anything happens outside a request, set CPU always allocated: gcloud run services update --no-cpu-throttling. It costs more, and it is the difference between the work happening and not. Otherwise finish everything before returning the response.",
    ));
  }

  // --- concurrency and memory -------------------------------------------------------
  if (s.concurrency > 1) {
    findings.push(f(
      "RUN-CONCURRENCY-MEMORY", s.memoryMib <= 512 && s.concurrency >= 40 ? "high" : "info", "reliability",
      `${s.concurrency} concurrent requests share ${s.memoryMib} MiB, which is ${memoryPerRequest.toFixed(0)} MiB each`,
      "containerConcurrency",
      "Memory and CPU are per INSTANCE, not per request. At the default concurrency of 80 an instance handling its full load has eighty requests inside one memory limit, so sizing memory from what a single request needs undersizes it by up to eighty times. The container is killed and restarted with a 503, and the logs show the kill rather than the cause.",
      "Either raise memory to cover the concurrency, or lower concurrency so each request has room. Concurrency 1 is the Lambda-shaped model and costs the most; the point of Cloud Run is that it does not have to be.",
      `${s.memoryMib} MiB / ${s.concurrency} = ${memoryPerRequest.toFixed(0)} MiB`,
    ));
  }

  const needed = minCpuForMemory(s.memoryMib);
  if (s.cpu < needed) {
    findings.push(f(
      "RUN-CPU-MEMORY-PAIR", "critical", "validity",
      `${s.memoryMib} MiB of memory requires at least ${needed} CPU and ${s.cpu} is configured`,
      "resources",
      "Cloud Run enforces a pairing between the two, and rejects the deployment. The error names the CPU, so the field people change is the CPU when the memory is what forced it.",
      `Set cpu to ${needed}, or lower memory below the threshold that requires it.`,
      `${s.cpu} CPU with ${s.memoryMib} MiB`,
    ));
  }
  if (s.cpu < 1 && s.concurrency > 1) {
    findings.push(f(
      "RUN-FRACTIONAL-CPU", "high", "reliability",
      `${s.cpu} CPU with a concurrency of ${s.concurrency}`,
      "resources",
      "Below one CPU the instance is sharing a fraction of a core between every concurrent request, so latency under load is dominated by scheduling rather than by your code. Fractional CPU is for services that are almost always idle, and concurrency above one contradicts that.",
      "Use a full CPU, or set concurrency to 1 and accept more instances.",
    ));
  }

  // --- scaling ------------------------------------------------------------------------
  if (s.minInstances === 0) {
    findings.push(f(
      "RUN-COLD-START", "info", "reliability",
      "min-instances is 0, so a request after an idle period pays a cold start",
      "minScale",
      "The instance is torn down when traffic stops, and the next request waits for the container to start, the runtime to boot and any warm-up to run. For a small service that is under a second and for a large runtime with a connection pool it is several. It is the right default for anything that can absorb it.",
      "Set min-instances to 1 for a latency-sensitive service. It is billed at a reduced idle rate rather than free, and CPU throttling applies to those idle instances too unless CPU is always allocated.",
    ));
  } else if (!s.cpuAlwaysAllocated) {
    findings.push(f(
      "RUN-MIN-INSTANCES-THROTTLED", "medium", "reliability",
      `min-instances is ${s.minInstances} and CPU is still throttled, so the warm instances cannot do anything while idle`,
      "minScale",
      "Keeping instances warm removes the container start, and with CPU throttled they are warm and frozen: no background refresh, no cache warming, no connection keepalive. Anything the instance was kept alive to do between requests does not happen.",
      "Pair min-instances with CPU always allocated when the point is work between requests. If the point is only to skip the container start, throttled is cheaper and correct.",
    ));
  }

  if (s.maxInstances >= 1000) {
    findings.push(f(
      "RUN-MAX-INSTANCES-HIGH", "medium", "cost",
      `max-instances is ${s.maxInstances}`,
      "maxScale",
      "The ceiling is what stands between a traffic spike, or a retry storm, and a bill. It also protects whatever the service talks to: a thousand instances opening database connections will exhaust the pool long before Cloud Run notices anything is wrong.",
      "Set it from what the downstream can take rather than from what Cloud Run allows, and alert on reaching it.",
    ));
  }

  // --- timeout ---------------------------------------------------------------------------
  if (s.timeoutSeconds > CLOUD_RUN_DEFAULTS.maxTimeoutSeconds) {
    findings.push(f(
      "RUN-TIMEOUT-RANGE", "critical", "validity",
      `timeout is ${s.timeoutSeconds} seconds and the maximum is ${CLOUD_RUN_DEFAULTS.maxTimeoutSeconds}`,
      "timeoutSeconds",
      "The deployment is rejected. Sixty minutes is the ceiling for a request, and work that needs longer is not a request.",
      "Move the long work to a Cloud Run job or a task queue, and have the request start it and return.",
    ));
  } else if (s.timeoutSeconds > 900) {
    findings.push(f(
      "RUN-LONG-TIMEOUT", "medium", "reliability",
      `A ${s.timeoutSeconds} second request timeout`,
      "timeoutSeconds",
      "Cloud Run will hold the request that long. Everything in front of it will not: a global load balancer has its own timeout, a browser gives up, and a client library defaults to far less. So the request is cancelled upstream while the instance keeps working and keeps being billed, and the retry starts a second copy.",
      "Match the timeouts along the whole path, or make the work asynchronous and poll for the result.",
    ));
  }

  if (s.publiclyInvokable) {
    findings.push(f(
      "RUN-PUBLIC", "medium", "security",
      "The service allows unauthenticated invocations",
      "invoker",
      "allUsers on run.invoker means the URL is callable by anyone who finds it, and Cloud Run URLs are predictable enough to be found. That is correct for a public website and wrong for an internal API, and the two are one flag apart at deploy time.",
      "For anything internal, remove allUsers and grant run.invoker to the specific service accounts that call it. Put ingress on internal-only as well if it should not be reachable from the internet at all.",
    ));
  }

  if (s.serviceAccount === undefined) {
    findings.push(f(
      "RUN-DEFAULT-SA", "high", "security",
      "No service account, so the service runs as the default Compute Engine account",
      "serviceAccountName",
      "That account is granted Editor on the project unless the automatic grant was disabled, which means the service can change almost anything in the project. It is also shared with every other workload that did not name one, so an audit log entry cannot say which service did something.",
      "Create a service account per service and grant it only what it needs. It is the single highest-value change on this list.",
    ));
  }

  const panel = [
    `${s.name}`,
    "",
    `  CPU                ${s.cpu}${s.cpuAlwaysAllocated ? ", always allocated" : ", throttled between requests"}`,
    `  Memory             ${s.memoryMib} MiB, ${memoryPerRequest.toFixed(0)} MiB per concurrent request`,
    `  Concurrency        ${s.concurrency}`,
    `  Timeout            ${s.timeoutSeconds}s`,
    `  Instances          ${s.minInstances} to ${s.maxInstances}`,
    `  Startup CPU boost  ${s.startupCpuBoost ? "on" : "off"}`,
    `  Service account    ${s.serviceAccount ?? "(default Compute Engine)"}`,
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} setting${criticals === 1 ? "" : "s"} that will not deploy`
        : s.cpuAlwaysAllocated
          ? `${s.name}: CPU always allocated, ${s.concurrency} concurrent per instance`
          : `${s.name}: CPU throttled between requests, ${s.concurrency} concurrent per instance`,
      detail: "Read from the configuration. What this cannot see is what the container does between requests, which is what decides whether CPU throttling matters to you.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Service",
  };
}

// =============================================================================
// 2. Pub/Sub subscriptions
// =============================================================================

export const PUBSUB_DEFAULTS = {
  ackDeadlineSeconds: 10,
  maxAckDeadlineSeconds: 600,
  messageRetentionDays: 7,
  maxMessageRetentionDays: 31,
  minDeliveryAttempts: 5,
  maxDeliveryAttempts: 100,
};

export interface PubSubSubscription {
  name: string;
  topic: string;
  ackDeadlineSeconds: number;
  /** Seconds, from a duration string such as "604800s". */
  messageRetentionSeconds: number;
  retainAckedMessages: boolean;
  pushEndpoint?: string;
  pushHasOidc: boolean;
  deadLetterTopic?: string;
  maxDeliveryAttempts?: number;
  enableExactlyOnceDelivery: boolean;
  enableMessageOrdering: boolean;
  filter?: string;
  hasRetryPolicy: boolean;
  expirationPolicySeconds?: number;
}

/** "600s", "7d" and a bare number of seconds. */
export const parseDuration = (value: unknown): number | undefined => {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return undefined;
  const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)?$/.exec(value.trim());
  if (m === null) return undefined;
  const n = Number(m[1]);
  const unit = m[2] ?? "s";
  return unit === "d" ? n * 86400 : unit === "h" ? n * 3600 : unit === "m" ? n * 60 : n;
};

export const parseSubscription = (doc: unknown): PubSubSubscription | null => {
  if (!isRecord(doc)) return null;
  const push = isRecord(doc.pushConfig) ? doc.pushConfig : {};
  const dlq = isRecord(doc.deadLetterPolicy) ? doc.deadLetterPolicy : undefined;
  const expiration = isRecord(doc.expirationPolicy) ? doc.expirationPolicy : undefined;

  const name = String(doc.name ?? "subscription");
  if (doc.topic === undefined && doc.ackDeadlineSeconds === undefined && doc.name === undefined) return null;

  return {
    name,
    topic: String(doc.topic ?? "(none)"),
    ackDeadlineSeconds: Number(doc.ackDeadlineSeconds ?? PUBSUB_DEFAULTS.ackDeadlineSeconds),
    messageRetentionSeconds: parseDuration(doc.messageRetentionDuration)
      ?? PUBSUB_DEFAULTS.messageRetentionDays * 86400,
    retainAckedMessages: doc.retainAckedMessages === true,
    pushEndpoint: typeof push.pushEndpoint === "string" && push.pushEndpoint !== ""
      ? push.pushEndpoint : undefined,
    pushHasOidc: isRecord(push.oidcToken),
    deadLetterTopic: dlq !== undefined && typeof dlq.deadLetterTopic === "string"
      ? dlq.deadLetterTopic : undefined,
    maxDeliveryAttempts: dlq !== undefined && dlq.maxDeliveryAttempts !== undefined
      ? Number(dlq.maxDeliveryAttempts) : undefined,
    enableExactlyOnceDelivery: doc.enableExactlyOnceDelivery === true,
    enableMessageOrdering: doc.enableMessageOrdering === true,
    filter: typeof doc.filter === "string" && doc.filter !== "" ? doc.filter : undefined,
    hasRetryPolicy: isRecord(doc.retryPolicy),
    expirationPolicySeconds: expiration !== undefined ? parseDuration(expiration.ttl) : undefined,
  };
};

export function analyzePubSubSubscription(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste a subscription, from gcloud pubsub subscriptions describe --format=json." },
      findings: [],
    };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (e) {
    return { verdict: { ok: false, title: "Not valid JSON", detail: (e as Error).message }, findings: [] };
  }

  const s = parseSubscription(doc);
  if (s === null) {
    return {
      verdict: { ok: false, title: "Not a subscription", detail: "Expected an object with a name and a topic, which is what gcloud pubsub subscriptions describe prints." },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // --- THE finding: the ack deadline ------------------------------------------------
  if (s.ackDeadlineSeconds <= PUBSUB_DEFAULTS.ackDeadlineSeconds) {
    findings.push(f(
      "PUBSUB-DEFAULT-ACK-DEADLINE", "high", "reliability",
      `The ack deadline is ${s.ackDeadlineSeconds} seconds, which is the default`,
      "ackDeadlineSeconds",
      "Ten seconds is enough for almost nothing. Past it the message is redelivered while the first attempt is still running, so the work happens twice and neither copy knows about the other. Client libraries extend the deadline automatically as long as processing continues, but only up to their own maximum extension, which is a setting most people have never touched. Duplicate delivery in Pub/Sub is usually this rather than a broker fault.",
      "Set the deadline to comfortably above the p99 of your processing time, up to the 600 second maximum. Then set the library's maxExtension as well, because that is the limit that actually applies.",
    ));
  } else if (s.ackDeadlineSeconds > PUBSUB_DEFAULTS.maxAckDeadlineSeconds) {
    findings.push(f(
      "PUBSUB-ACK-DEADLINE-RANGE", "critical", "validity",
      `The ack deadline is ${s.ackDeadlineSeconds} seconds and the maximum is ${PUBSUB_DEFAULTS.maxAckDeadlineSeconds}`,
      "ackDeadlineSeconds",
      "The API rejects it, so this subscription does not exist as written.",
      "Use 600 or less. Work that needs longer should ack immediately and track its own state rather than holding the message.",
    ));
  }

  // --- the dead letter policy that does nothing ---------------------------------------
  if (s.deadLetterTopic !== undefined) {
    findings.push(f(
      "PUBSUB-DLQ-PERMISSIONS", "high", "reliability",
      "A dead letter topic needs two IAM grants, and neither is created for you",
      "deadLetterPolicy",
      "The Pub/Sub service agent for the project must have roles/pubsub.publisher on the dead letter topic AND roles/pubsub.subscriber on this subscription. Without both the policy is configured, shown in the console, and inert: messages redeliver forever instead of being moved. Nothing reports it, because the policy itself is valid.",
      "Grant both to service-PROJECT_NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com. Note the project NUMBER, not the ID. Then subscribe something to the dead letter topic, or messages arrive there and expire unread.",
      s.deadLetterTopic,
    ));

    const attempts = s.maxDeliveryAttempts;
    if (attempts !== undefined
      && (attempts < PUBSUB_DEFAULTS.minDeliveryAttempts || attempts > PUBSUB_DEFAULTS.maxDeliveryAttempts)) {
      findings.push(f(
        "PUBSUB-DELIVERY-ATTEMPTS-RANGE", "critical", "validity",
        `maxDeliveryAttempts is ${attempts} and the range is ${PUBSUB_DEFAULTS.minDeliveryAttempts} to ${PUBSUB_DEFAULTS.maxDeliveryAttempts}`,
        "deadLetterPolicy",
        "The API rejects anything outside it. Five is the floor because Pub/Sub does not guarantee an exact count, and a lower number would dead-letter messages that were only unlucky.",
        `Use a value between ${PUBSUB_DEFAULTS.minDeliveryAttempts} and ${PUBSUB_DEFAULTS.maxDeliveryAttempts}.`,
      ));
    }
  } else {
    findings.push(f(
      "PUBSUB-NO-DLQ", "medium", "reliability",
      "No dead letter topic, so a message that always fails redelivers until it expires",
      "deadLetterPolicy",
      `A poison message is retried for the whole retention period, ${(s.messageRetentionSeconds / 86400).toFixed(0)} days here, consuming the same resources every time and delaying everything behind it if ordering is on. Then it is dropped with no record of what it was.`,
      "Add a dead letter topic with maxDeliveryAttempts, grant the two IAM roles it needs, and subscribe something to it. A dead letter topic nobody reads is a slower way to lose the message.",
    ));
  }

  // --- push -----------------------------------------------------------------------------
  if (s.pushEndpoint !== undefined) {
    if (!s.pushHasOidc && !/^https:\/\//.test(s.pushEndpoint)) {
      findings.push(f(
        "PUBSUB-PUSH-INSECURE", "critical", "security",
        "A push endpoint over plain HTTP with no OIDC token",
        "pushConfig",
        "The message body crosses the network in clear, and the endpoint has no way to tell a Pub/Sub delivery from anyone else posting to the same URL. Anything reachable can inject messages.",
        "Use HTTPS and configure an OIDC token, then verify the token's audience and issuer at the endpoint. Pub/Sub signs the delivery so the endpoint can prove where it came from.",
      ));
    } else if (!s.pushHasOidc) {
      findings.push(f(
        "PUBSUB-PUSH-NO-OIDC", "high", "security",
        "The push endpoint has no OIDC token, so it cannot verify the caller",
        "pushConfig",
        "Without one the endpoint accepts a POST from anybody who knows the URL, and a Pub/Sub push URL is not a secret: it appears in configuration, in Terraform state and in the console.",
        "Add an oidcToken with a service account, and check the token at the endpoint rather than trusting the request shape.",
      ));
    }
    findings.push(f(
      "PUBSUB-PUSH-DEADLINE", "info", "reliability",
      `A push endpoint must return a 2xx within the ${s.ackDeadlineSeconds} second ack deadline`,
      "pushConfig",
      "With push there is no client library extending the deadline for you: the HTTP response IS the ack. Slow processing means the delivery is treated as failed and retried, and the endpoint ends up running the same work several times over.",
      "Return quickly and do the work asynchronously, or use pull, where the library extends the deadline while processing continues.",
    ));
  }

  // --- ordering and exactly-once -------------------------------------------------------
  if (s.enableMessageOrdering) {
    findings.push(f(
      "PUBSUB-ORDERING", "medium", "reliability",
      "Message ordering is enabled, which is per ordering key and costs throughput",
      "enableMessageOrdering",
      "Ordering only applies to messages published WITH an ordering key, and only within that key, so a publisher that does not set one gets no ordering at all while the subscription pays for it. Within a key, delivery is serialised: one slow message blocks every later message with the same key, and a message that keeps failing blocks that key until it dead-letters.",
      "Confirm the publisher sets ordering keys, and choose keys with enough cardinality that one stuck message does not stop a meaningful share of the traffic.",
    ));
  }
  if (s.enableExactlyOnceDelivery) {
    findings.push(f(
      "PUBSUB-EXACTLY-ONCE", "info", "reliability",
      "Exactly-once delivery changes what an ack means",
      "enableExactlyOnceDelivery",
      "With it on, ack and nack return a result you have to check rather than being fire and forget, and the minimum ack deadline becomes 60 seconds. It removes redelivery of an acknowledged message; it does not remove the need for the handler to be idempotent, because a failure after the work and before the ack still happens.",
      "Check the ack response in the handler. Keep the work idempotent regardless.",
    ));
  } else {
    findings.push(f(
      "PUBSUB-AT-LEAST-ONCE", "info", "reliability",
      "Delivery is at least once, so the handler has to be idempotent",
      "delivery",
      "Duplicates are expected rather than exceptional: a redelivery after a deadline, a retry after a nack, or the same message reaching two instances. Any handler that is not idempotent will eventually do something twice.",
      "Key the work on the message's own id, or on an idempotency key in the payload, and make repeating it harmless.",
    ));
  }

  if (s.filter !== undefined) {
    findings.push(f(
      "PUBSUB-FILTER-IMMUTABLE", "info", "validity",
      "A subscription filter cannot be changed after creation",
      "filter",
      "The filter is fixed for the life of the subscription. Changing what a service consumes means creating a new subscription and moving the consumer, and messages that do not match are acknowledged automatically and are not delivered to anyone.",
      "Treat the filter as part of the subscription's identity. Name the subscription after what it selects, so the next person can tell them apart.",
    ));
  }

  const retentionDays = s.messageRetentionSeconds / 86400;
  if (retentionDays < 1) {
    findings.push(f(
      "PUBSUB-SHORT-RETENTION", "high", "reliability",
      `Message retention is ${(s.messageRetentionSeconds / 3600).toFixed(1)} hours`,
      "messageRetentionDuration",
      "Retention is how long you have to fix a broken consumer before the backlog is deleted rather than delayed. Under a day means an outage that starts on a Friday evening has lost data by Saturday morning.",
      "Seven days is the default and is usually right. The maximum is 31.",
    ));
  }

  if (s.expirationPolicySeconds !== undefined && s.expirationPolicySeconds > 0) {
    findings.push(f(
      "PUBSUB-EXPIRATION", "medium", "reliability",
      `The subscription itself is deleted after ${(s.expirationPolicySeconds / 86400).toFixed(0)} days of inactivity`,
      "expirationPolicy",
      "This is the default and it deletes the SUBSCRIPTION, not the messages. A consumer that is down longer than this comes back to find nothing to connect to, and every message published while it was gone is unrecoverable because the subscription that would have held them no longer exists.",
      "Set the expiration policy TTL to empty for anything that matters. The default of 31 days is a cleanup mechanism for abandoned subscriptions, not a retention policy.",
    ));
  }

  const panel = [
    s.name,
    "",
    `  Topic              ${s.topic}`,
    `  Ack deadline       ${s.ackDeadlineSeconds}s${s.ackDeadlineSeconds === PUBSUB_DEFAULTS.ackDeadlineSeconds ? "   (the default)" : ""}`,
    `  Retention          ${retentionDays.toFixed(1)} days`,
    `  Delivery           ${s.pushEndpoint !== undefined ? `push to ${s.pushEndpoint}` : "pull"}`,
    `  Dead letter        ${s.deadLetterTopic ?? "(none)"}${s.maxDeliveryAttempts !== undefined ? `, after ${s.maxDeliveryAttempts} attempts` : ""}`,
    `  Ordering           ${s.enableMessageOrdering ? "on, per ordering key" : "off"}`,
    `  Exactly once       ${s.enableExactlyOnceDelivery ? "on" : "off, so at least once"}`,
    `  Filter             ${s.filter ?? "(none)"}`,
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} setting${criticals === 1 ? "" : "s"} the API will reject`
        : `${s.name}: ${s.ackDeadlineSeconds}s ack deadline, ${s.deadLetterTopic !== undefined ? "dead letter configured" : "no dead letter topic"}`,
      detail: "Read from the subscription. The two things that decide whether it works are outside it: the IAM grants a dead letter policy needs, and the maxExtension your client library applies to the ack deadline.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Subscription",
  };
}
