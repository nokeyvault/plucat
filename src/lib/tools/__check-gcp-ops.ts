// Harness for gcp-resource.ts and gcp-serverless.ts.
//
// The name parser is checked on the RESOLVED fields rather than on whether it
// returned something, because the four name forms all produce a plausible
// object from a wrong parse: a self link whose API version segments are counted
// as collection/id pairs still yields pairs, just the wrong ones.
//
// The Cloud Run half has one assertion that carries more weight than the rest.
// The annotation is `cpu-THROTTLING`, so `"false"` means CPU is always
// allocated. Reading it as an allocation flag inverts the finding, and the
// inverted version is the reassuring one: it reports "always allocated" on the
// default configuration, which is exactly the case the tool exists to catch.
// That direction is asserted explicitly.

import {
  parseGcpResourceName, parseGcpName, locationKind, pairs,
  DEFAULT_SERVICE_ACCOUNTS, MULTI_REGIONS,
} from "./gcp-resource";
import {
  analyzeCloudRunService, parseCloudRunService, minCpuForMemory, parseMemory, parseCpu,
  analyzePubSubSubscription, parseSubscription, parseDuration,
  CLOUD_RUN_DEFAULTS, PUBSUB_DEFAULTS,
} from "./gcp-serverless";
import {
  analyzeBucket, parseBucket, decodeSignedUrl, parseSignedUrl,
  CLASS_MINIMUM_DAYS, V4_MAX_EXPIRY_SECONDS,
} from "./gcp-storage";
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

// =============================================================================
// gcp-resource.ts
// =============================================================================

ok("empty input is not an error", parseGcpResourceName("").findings.length === 0);

// --- location shapes ---------------------------------------------------------------
ok("us-central1 is a region", locationKind("us-central1") === "region");
ok("us-central1-a is a zone", locationKind("us-central1-a") === "zone");
ok("europe-west4-b is a zone", locationKind("europe-west4-b") === "zone");
ok("global is global", locationKind("global") === "global");
ok("us is a multi-region", locationKind("us") === "multi-region");
ok("eu is a multi-region", locationKind("eu") === "multi-region");
ok("us-east-1 is not a GCP location", locationKind("us-east-1") === undefined);
ok("nonsense is not a location", locationKind("somewhere") === undefined);
ok("every multi-region is lowercase", [...MULTI_REGIONS].every((m) => m === m.toLowerCase()));

// --- collection/id pairing ------------------------------------------------------------
{
  const p = pairs("projects/p/zones/z/instances/i");
  ok("three pairs come out of six segments", p.length === 3);
  ok("and they alternate collection then id", p[1][0] === "zones" && p[1][1] === "z");
  // A trailing collection is a collection reference, which is legal and means
  // all of them. Dropping it would lose the difference between a resource and
  // its collection.
  const trailing = pairs("projects/p/instances");
  ok("a trailing collection keeps an empty id", trailing.length === 2 && trailing[1][1] === "");
}

// --- the four forms, on the resolved fields --------------------------------------------
{
  const r = parseGcpName("projects/my-app/zones/us-central1-a/instances/web-1");
  ok("a relative name is recognised", r.form === "relative");
  ok("with its project", r.project === "my-app");
  ok("its location", r.location === "us-central1-a" && r.locationKind === "zone");
  ok("and the resource itself", r.collection === "instances" && r.id === "web-1");
  ok("and no service, because a relative name carries none", r.service === undefined);
}
{
  const r = parseGcpName("//compute.googleapis.com/projects/p/zones/us-central1-a/instances/i");
  ok("a full name is recognised", r.form === "full");
  ok("and carries the service host", r.service === "compute.googleapis.com");
  ok("with the same project as the relative form", r.project === "p");
}
{
  // The self link is where a naive parser goes wrong: /compute/v1/ in front of
  // the resource path would be read as a collection/id pair, shifting every
  // later pair by one and producing "v1" as a project.
  const r = parseGcpName("https://www.googleapis.com/compute/v1/projects/p/zones/us-central1-a/instances/i");
  ok("a self link is recognised", r.form === "selfLink");
  ok("the API version is not read as a collection", r.project === "p");
  ok("and the resource is still the last pair", r.collection === "instances" && r.id === "i");
  ok("the host is the service", r.service === "www.googleapis.com");
  // And the API version segments are gone entirely rather than merely not
  // shifting the project: a pair of ["compute", "v1"] in the segment list is a
  // collection that does not exist.
  ok("the API and version are not segments", r.segments[0][0] === "projects");
  ok("so the segment count matches the relative form", r.segments.length === 3);
}
{
  const r = parseGcpName("app@my-app-prod.iam.gserviceaccount.com");
  ok("a service account email is recognised", r.form === "serviceAccount");
  ok("and the project comes from the DOMAIN, not the local part", r.project === "my-app-prod");
  ok("and it is an ID rather than a number", r.projectIsNumber === false);
}
{
  const r = parseGcpName("764086051850-compute@developer.gserviceaccount.com");
  ok("the default Compute account is a service account", r.form === "serviceAccount");
  // developer.gserviceaccount.com has no project in the domain, so the project
  // comes from the local part, and it is a NUMBER. That asymmetry is the whole
  // confusing corner.
  ok("its project is the NUMBER out of the local part", r.project === "764086051850");
  ok("and it is recognised as a number rather than an ID", r.projectIsNumber === true);
  // The -compute suffix is not part of the project. Keeping it would give a
  // string that is neither an ID nor a number and matches nothing.
  ok("the suffix is not part of it", !(r.project ?? "").includes("compute"));
}
{
  const r = parseGcpName("my-project:my_dataset.my_table");
  ok("a BigQuery reference is recognised", r.form === "bigquery");
  ok("with its project", r.project === "my-project");
  ok("and the table as the resource", r.collection === "tables" && r.id === "my_table");
  const dataset = parseGcpName("my-project:my_dataset");
  ok("a dataset with no table is recognised", dataset.collection === "datasets");
}
{
  const r = parseGcpName("gs://my-bucket/some/path");
  ok("a gs URI is recognised", r.form === "bucket");
  ok("the bucket is the resource", r.id === "my-bucket");
  ok("and it carries no project, because a bucket name has none", r.project === undefined);
}
ok("nonsense is unknown", parseGcpName("this is not a name").form === "unknown");

// --- project number against project ID -----------------------------------------------------
ok("all digits is a number", parseGcpName("projects/764086051850/topics/t").projectIsNumber === true);
ok("a hyphenated id is not", parseGcpName("projects/my-app-prod/topics/t").projectIsNumber === false);
fires("a project number", parseGcpResourceName("projects/764086051850/topics/t"), "GCPNAME-PROJECT-NUMBER");
silent("a project id", parseGcpResourceName("projects/my-app/topics/t"), "GCPNAME-PROJECT-NUMBER");

// --- zone against region, both directions -----------------------------------------------------
fires("a region under zones/", parseGcpResourceName("projects/p/zones/us-central1/instances/i"), "GCPNAME-REGION-IN-ZONE");
silent("a zone under zones/", parseGcpResourceName("projects/p/zones/us-central1-a/instances/i"), "GCPNAME-REGION-IN-ZONE");
fires("a zone under regions/", parseGcpResourceName("projects/p/regions/us-central1-a/subnetworks/s"), "GCPNAME-ZONE-IN-REGION");
silent("a region under regions/", parseGcpResourceName("projects/p/regions/us-central1/subnetworks/s"), "GCPNAME-ZONE-IN-REGION");
fires("a location that is neither", parseGcpResourceName("projects/p/zones/us-east-1a/instances/i"), "GCPNAME-UNKNOWN-LOCATION");
{
  // locations/ is the generic collection used by newer APIs, and it takes a
  // region OR a multi-region, so neither of the two swap findings applies to it.
  const r = parseGcpResourceName("projects/p/locations/us-central1/services/api");
  silent("locations/ with a region", r, "GCPNAME-REGION-IN-ZONE");
  silent("locations/ with a region", r, "GCPNAME-ZONE-IN-REGION");
}

// --- service accounts ---------------------------------------------------------------------------
ok("four default service accounts are listed", DEFAULT_SERVICE_ACCOUNTS.length === 4);
fires("the default Compute account", parseGcpResourceName("764086051850-compute@developer.gserviceaccount.com"), "GCPNAME-DEFAULT-SA");
fires("the default App Engine account", parseGcpResourceName("my-app@appspot.gserviceaccount.com"), "GCPNAME-DEFAULT-SA");
silent("a user-managed account", parseGcpResourceName("app@my-app.iam.gserviceaccount.com"), "GCPNAME-DEFAULT-SA");
fires("an account on the wrong domain", parseGcpResourceName("app@my-app.gserviceaccount.com"), "GCPNAME-SA-DOMAIN");
silent("an account on the right domain", parseGcpResourceName("app@my-app.iam.gserviceaccount.com"), "GCPNAME-SA-DOMAIN");
{
  const compute = DEFAULT_SERVICE_ACCOUNTS.find((sa) => sa.suffix.includes("developer"));
  const appengine = DEFAULT_SERVICE_ACCOUNTS.find((sa) => sa.suffix.includes("appspot"));
  ok("the Compute default is built from the number", compute?.usesNumber === true);
  ok("and the App Engine default from the ID", appengine?.usesNumber === false);
}

// --- panel ----------------------------------------------------------------------------------------
{
  const one = parseGcpResourceName("projects/p/zones/us-central1-a/instances/i");
  ok("a single name gets a breakdown", (one.formatted ?? "").includes("Collection  instances"));
  const many = parseGcpResourceName("projects/p/zones/us-central1-a/instances/i\nprojects/q/topics/t");
  ok("several names get a table and no breakdown", !(many.formatted ?? "").includes("Collection  "));
  ok("and the table lists both", (many.formatted ?? "").includes("topics/t"));
}

// =============================================================================
// gcp-serverless.ts, Cloud Run
// =============================================================================

ok("512Mi parses", parseMemory("512Mi") === 512);
ok("2Gi parses", parseMemory("2Gi") === 2048);
ok("a bare number is MiB", parseMemory("512") === 512);
ok("nonsense is undefined", parseMemory("big") === undefined);
ok("1 CPU parses", parseCpu("1") === 1);
ok("500m is half a CPU", parseCpu("500m") === 0.5);
ok("2 CPU parses", parseCpu(2) === 2);

ok("512 MiB needs 1 CPU", minCpuForMemory(512) === 1);
ok("4 GiB needs 1 CPU", minCpuForMemory(4096) === 1);
ok("4 GiB and one MiB needs 2", minCpuForMemory(4097) === 2);
ok("8 GiB needs 2", minCpuForMemory(8192) === 2);
ok("16 GiB needs 4", minCpuForMemory(16384) === 4);
ok("32 GiB needs 8", minCpuForMemory(32768) === 8);

const service = (over: Record<string, unknown> = {}, annotations: Record<string, string> = {}) =>
  analyzeCloudRunService(JSON.stringify({
    metadata: { name: "api" },
    spec: {
      template: {
        metadata: { annotations },
        spec: {
          containerConcurrency: 80,
          timeoutSeconds: 300,
          containers: [{ resources: { limits: { cpu: "1", memory: "512Mi" } } }],
          ...over,
        },
      },
    },
  }));

ok("empty input is a refusal", analyzeCloudRunService("").verdict.ok === false);
ok("unparseable JSON is a refusal", analyzeCloudRunService("{oops").verdict.ok === false);

// --- THE finding, and the direction that would invert it ---------------------------------------------
{
  // The annotation is cpu-THROTTLING. "false" means CPU is always allocated.
  const throttled = service();
  fires("the default, with no annotation", throttled, "RUN-CPU-THROTTLED");
  const always = service({}, { "run.googleapis.com/cpu-throttling": "false" });
  silent("cpu-throttling false", always, "RUN-CPU-THROTTLED");
  ok("and the parser agrees", parseCloudRunService({
    spec: { template: { metadata: { annotations: { "run.googleapis.com/cpu-throttling": "false" } }, spec: {} } },
  })?.cpuAlwaysAllocated === true);
  // "true" is the explicit form of the default, and must NOT read as allocated.
  fires("cpu-throttling true", service({}, { "run.googleapis.com/cpu-throttling": "true" }), "RUN-CPU-THROTTLED");
  ok("the verdict says which it is", throttled.verdict.title.includes("throttled"));
  ok("and the other way round too", always.verdict.title.includes("always allocated"));
}

// --- concurrency and memory ---------------------------------------------------------------------------
{
  const r = service();
  fires("80 concurrent on 512 MiB", r, "RUN-CONCURRENCY-MEMORY");
  ok("and the per-request figure is memory divided by concurrency",
    (r.findings.find((x) => x.id === "RUN-CONCURRENCY-MEMORY")?.evidence ?? "").includes("512 MiB / 80"));
  silent("concurrency 1", service({ containerConcurrency: 1 }), "RUN-CONCURRENCY-MEMORY");
  ok("the default concurrency is 80", CLOUD_RUN_DEFAULTS.concurrency === 80);
}
fires("4 GiB on 1 CPU is fine, 8 GiB is not", service({ containers: [{ resources: { limits: { cpu: "1", memory: "8Gi" } } }] }), "RUN-CPU-MEMORY-PAIR");
silent("4 GiB on 1 CPU", service({ containers: [{ resources: { limits: { cpu: "1", memory: "4Gi" } } }] }), "RUN-CPU-MEMORY-PAIR");
fires("half a CPU with concurrency 80", service({ containers: [{ resources: { limits: { cpu: "500m", memory: "512Mi" } } }] }), "RUN-FRACTIONAL-CPU");
silent("half a CPU with concurrency 1", service({ containerConcurrency: 1, containers: [{ resources: { limits: { cpu: "500m", memory: "512Mi" } } }] }), "RUN-FRACTIONAL-CPU");

// --- scaling and timeouts ---------------------------------------------------------------------------------
fires("min instances 0", service(), "RUN-COLD-START");
{
  const warm = service({}, { "autoscaling.knative.dev/minScale": "2" });
  silent("min instances 2", warm, "RUN-COLD-START");
  // Warm and throttled is the combination that does not do what people expect.
  fires("min instances with CPU throttled", warm, "RUN-MIN-INSTANCES-THROTTLED");
  silent("min instances with CPU always allocated",
    service({}, { "autoscaling.knative.dev/minScale": "2", "run.googleapis.com/cpu-throttling": "false" }),
    "RUN-MIN-INSTANCES-THROTTLED");
}
fires("max instances 1000", service({}, { "autoscaling.knative.dev/maxScale": "1000" }), "RUN-MAX-INSTANCES-HIGH");
silent("max instances 100", service({}, { "autoscaling.knative.dev/maxScale": "100" }), "RUN-MAX-INSTANCES-HIGH");
fires("a timeout over the maximum", service({ timeoutSeconds: 4000 }), "RUN-TIMEOUT-RANGE");
silent("a timeout at the maximum", service({ timeoutSeconds: CLOUD_RUN_DEFAULTS.maxTimeoutSeconds }), "RUN-TIMEOUT-RANGE");
fires("a 30 minute timeout", service({ timeoutSeconds: 1800 }), "RUN-LONG-TIMEOUT");
silent("a 5 minute timeout", service(), "RUN-LONG-TIMEOUT");
fires("no service account", service(), "RUN-DEFAULT-SA");
silent("a named service account", service({ serviceAccountName: "api@p.iam.gserviceaccount.com" }), "RUN-DEFAULT-SA");

// =============================================================================
// gcp-serverless.ts, Pub/Sub
// =============================================================================

ok("600s parses", parseDuration("600s") === 600);
ok("7d parses", parseDuration("7d") === 604800);
ok("a bare number is seconds", parseDuration("30") === 30);
ok("nonsense is undefined", parseDuration("soon") === undefined);

const subscription = (over: Record<string, unknown> = {}) =>
  analyzePubSubSubscription(JSON.stringify({
    name: "projects/p/subscriptions/s",
    topic: "projects/p/topics/t",
    ackDeadlineSeconds: 60,
    messageRetentionDuration: "604800s",
    ...over,
  }));

ok("empty input is a refusal", analyzePubSubSubscription("").verdict.ok === false);
ok("unparseable JSON is a refusal", analyzePubSubSubscription("{oops").verdict.ok === false);

// --- the ack deadline -------------------------------------------------------------------------------------
ok("the default is 10 seconds", PUBSUB_DEFAULTS.ackDeadlineSeconds === 10);
fires("the default ack deadline", subscription({ ackDeadlineSeconds: 10 }), "PUBSUB-DEFAULT-ACK-DEADLINE");
silent("a 60 second ack deadline", subscription(), "PUBSUB-DEFAULT-ACK-DEADLINE");
fires("an ack deadline over the maximum", subscription({ ackDeadlineSeconds: 900 }), "PUBSUB-ACK-DEADLINE-RANGE");
silent("an ack deadline at the maximum", subscription({ ackDeadlineSeconds: PUBSUB_DEFAULTS.maxAckDeadlineSeconds }), "PUBSUB-ACK-DEADLINE-RANGE");
{
  // The parser must not read a missing deadline as zero, which would report the
  // range error on a subscription that simply omitted the field.
  const s = parseSubscription({ name: "n", topic: "t" });
  ok("a missing ack deadline falls back to the default", s?.ackDeadlineSeconds === PUBSUB_DEFAULTS.ackDeadlineSeconds);
}

// --- dead letter, and the two IAM grants nothing creates ------------------------------------------------------
{
  const dlq = subscription({ deadLetterPolicy: { deadLetterTopic: "projects/p/topics/dead", maxDeliveryAttempts: 5 } });
  fires("a dead letter policy", dlq, "PUBSUB-DLQ-PERMISSIONS");
  silent("a dead letter policy", dlq, "PUBSUB-NO-DLQ");
  ok("and the grant target names the project NUMBER",
    (dlq.findings.find((x) => x.id === "PUBSUB-DLQ-PERMISSIONS")?.fix ?? "").includes("PROJECT_NUMBER"));
}
fires("no dead letter policy", subscription(), "PUBSUB-NO-DLQ");
fires("four delivery attempts", subscription({ deadLetterPolicy: { deadLetterTopic: "t", maxDeliveryAttempts: 4 } }), "PUBSUB-DELIVERY-ATTEMPTS-RANGE");
silent("five delivery attempts", subscription({ deadLetterPolicy: { deadLetterTopic: "t", maxDeliveryAttempts: 5 } }), "PUBSUB-DELIVERY-ATTEMPTS-RANGE");
fires("101 delivery attempts", subscription({ deadLetterPolicy: { deadLetterTopic: "t", maxDeliveryAttempts: 101 } }), "PUBSUB-DELIVERY-ATTEMPTS-RANGE");

// --- push ------------------------------------------------------------------------------------------------------
fires("an http push endpoint with no token", subscription({ pushConfig: { pushEndpoint: "http://example.com/hook" } }), "PUBSUB-PUSH-INSECURE");
fires("an https push endpoint with no token", subscription({ pushConfig: { pushEndpoint: "https://example.com/hook" } }), "PUBSUB-PUSH-NO-OIDC");
silent("an https push endpoint with a token", subscription({ pushConfig: { pushEndpoint: "https://example.com/hook", oidcToken: { serviceAccountEmail: "a@p.iam.gserviceaccount.com" } } }), "PUBSUB-PUSH-NO-OIDC");
fires("any push endpoint", subscription({ pushConfig: { pushEndpoint: "https://example.com/hook", oidcToken: {} } }), "PUBSUB-PUSH-DEADLINE");
silent("a pull subscription", subscription(), "PUBSUB-PUSH-DEADLINE");
{
  // An empty pushConfig is what a PULL subscription returns, and reading it as
  // push would fire three findings on every pull subscription there is.
  const s = parseSubscription({ name: "n", topic: "t", pushConfig: {} });
  ok("an empty pushConfig is still pull", s?.pushEndpoint === undefined);
  // And an EMPTY STRING endpoint is pull too. Some tooling emits that rather
  // than omitting the field, and reading it as push fires three push findings
  // on a subscription that has none.
  const blank = parseSubscription({ name: "n", topic: "t", pushConfig: { pushEndpoint: "" } });
  ok("an empty pushEndpoint string is still pull", blank?.pushEndpoint === undefined);
  silent("an empty pushEndpoint string", analyzePubSubSubscription(JSON.stringify({ name: "n", topic: "t", ackDeadlineSeconds: 60, pushConfig: { pushEndpoint: "" } })), "PUBSUB-PUSH-NO-OIDC");
}

// --- ordering, exactly once and the rest --------------------------------------------------------------------------
fires("message ordering on", subscription({ enableMessageOrdering: true }), "PUBSUB-ORDERING");
silent("message ordering off", subscription(), "PUBSUB-ORDERING");
fires("exactly once on", subscription({ enableExactlyOnceDelivery: true }), "PUBSUB-EXACTLY-ONCE");
silent("exactly once on", subscription({ enableExactlyOnceDelivery: true }), "PUBSUB-AT-LEAST-ONCE");
fires("exactly once off", subscription(), "PUBSUB-AT-LEAST-ONCE");
fires("a filter", subscription({ filter: 'attributes.type = "order"' }), "PUBSUB-FILTER-IMMUTABLE");
silent("no filter", subscription(), "PUBSUB-FILTER-IMMUTABLE");
fires("an hour of retention", subscription({ messageRetentionDuration: "3600s" }), "PUBSUB-SHORT-RETENTION");
silent("seven days of retention", subscription(), "PUBSUB-SHORT-RETENTION");
fires("an expiration policy", subscription({ expirationPolicy: { ttl: "2678400s" } }), "PUBSUB-EXPIRATION");
silent("no expiration policy", subscription(), "PUBSUB-EXPIRATION");

// --- panels and house style -------------------------------------------------------------------------------------
{
  const run = service();
  ok("the Cloud Run panel names the CPU mode", (run.formatted ?? "").includes("throttled between requests"));
  const sub = subscription({ deadLetterPolicy: { deadLetterTopic: "projects/p/topics/dead", maxDeliveryAttempts: 5 } });
  ok("the Pub/Sub panel names the dead letter topic", (sub.formatted ?? "").includes("projects/p/topics/dead"));

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const results = [
    run,
    service({}, { "run.googleapis.com/cpu-throttling": "false", "autoscaling.knative.dev/minScale": "2" }),
    sub,
    subscription({ ackDeadlineSeconds: 10, pushConfig: { pushEndpoint: "http://x/hook" } }),
    parseGcpResourceName("projects/764086051850/zones/us-central1/instances/i"),
    parseGcpResourceName("gs://bucket"),
  ];
  const all = results.flatMap((x) => [
    x.formatted ?? "", x.verdict.title, x.verdict.detail,
    ...x.findings.flatMap((y) => [y.title, y.detail, y.fix, y.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
  ok("nothing renders undefined", !/undefined/.test(all));
  ok("nothing renders NaN", !/NaN/.test(all));
  ok("every result carries a panel", results.every((x) => (x.formatted ?? "").trim() !== ""));
}


// =============================================================================
// gcp-storage.ts
// =============================================================================
//
// The bucket half turns on a fact that is easy to invert: uniform bucket-level
// access being OFF is the finding, because that is when per-object ACLs apply
// as well as IAM and the console shows only one of them.

const bucket = (over: Record<string, unknown> = {}) =>
  analyzeBucket(JSON.stringify({
    name: "b", storageClass: "STANDARD",
    iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" },
    versioning: { enabled: true },
    softDeletePolicy: { retentionDurationSeconds: 604800 },
    logging: { logBucket: "logs" },
    ...over,
  }));

ok("empty input is a refusal", analyzeBucket("").verdict.ok === false);
ok("unparseable JSON is a refusal", analyzeBucket("{oops").verdict.ok === false);

fires("uniform access off", bucket({ iamConfiguration: { uniformBucketLevelAccess: { enabled: false }, publicAccessPrevention: "enforced" } }), "BUCKET-NO-UNIFORM-ACCESS");
silent("uniform access on", bucket(), "BUCKET-NO-UNIFORM-ACCESS");
{
  // An absent uniformBucketLevelAccess block is OFF, not on. Reading a missing
  // key as enabled would report the permissive state as safe.
  const bare = parseBucket({ name: "b" });
  ok("a missing uniform access block is off", bare?.uniformBucketLevelAccess === false);
  ok("and public access prevention defaults to inherited", bare?.publicAccessPrevention === "inherited");
}
fires("public access prevention inherited", bucket({ iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "inherited" } }), "BUCKET-NO-PUBLIC-PREVENTION");
silent("public access prevention enforced", bucket(), "BUCKET-NO-PUBLIC-PREVENTION");

// --- public grants, from IAM and from ACLs -----------------------------------------------
fires("allUsers in a binding", bucket({ bindings: [{ role: "roles/storage.objectViewer", members: ["allUsers"] }] }), "BUCKET-PUBLIC-GRANT");
fires("allAuthenticatedUsers in a binding", bucket({ bindings: [{ role: "roles/storage.objectViewer", members: ["allAuthenticatedUsers"] }] }), "BUCKET-PUBLIC-GRANT");
silent("a named user", bucket({ bindings: [{ role: "roles/storage.objectViewer", members: ["user:a@b.com"] }] }), "BUCKET-PUBLIC-GRANT");
{
  // An ACL grant is invisible from the IAM policy, which is the whole reason
  // uniform bucket-level access exists, so it is reported separately.
  fires("a public ACL entry", bucket({ acl: [{ entity: "allUsers", role: "READER" }] }), "BUCKET-PUBLIC-ACL");
  silent("a named ACL entry", bucket({ acl: [{ entity: "user-a@b.com", role: "READER" }] }), "BUCKET-PUBLIC-ACL");
  // And a WRITE role says so, because public read and public write are not the
  // same finding at all.
  const write = bucket({ bindings: [{ role: "roles/storage.objectAdmin", members: ["allUsers"] }] });
  ok("a public write role says the public can write",
    (write.findings.find((x) => x.id === "BUCKET-PUBLIC-GRANT")?.detail ?? "").includes("WRITE"));
}

fires("versioning off", bucket({ versioning: { enabled: false } }), "BUCKET-NO-VERSIONING");
silent("versioning on", bucket(), "BUCKET-NO-VERSIONING");
fires("no soft delete", bucket({ softDeletePolicy: undefined }), "BUCKET-NO-SOFT-DELETE");
silent("a soft delete policy", bucket(), "BUCKET-NO-SOFT-DELETE");
fires("a locked retention policy", bucket({ retentionPolicy: { retentionPeriod: "2592000", isLocked: true } }), "BUCKET-RETENTION-LOCKED");
silent("an unlocked one", bucket({ retentionPolicy: { retentionPeriod: "2592000", isLocked: false } }), "BUCKET-RETENTION-LOCKED");
fires("requester pays", bucket({ billing: { requesterPays: true } }), "BUCKET-REQUESTER-PAYS");
silent("no requester pays", bucket(), "BUCKET-REQUESTER-PAYS");
fires("no logging", bucket({ logging: undefined }), "BUCKET-NO-LOGGING");
silent("logging configured", bucket(), "BUCKET-NO-LOGGING");

// --- storage class minimums, the same shape as Azure's and different numbers ------------------
ok("nearline is 30 days", CLASS_MINIMUM_DAYS.NEARLINE === 30);
ok("coldline is 90", CLASS_MINIMUM_DAYS.COLDLINE === 90);
ok("archive is 365", CLASS_MINIMUM_DAYS.ARCHIVE === 365);
fires("a nearline bucket", bucket({ storageClass: "NEARLINE" }), "BUCKET-CLASS-MINIMUM");
silent("a standard bucket", bucket(), "BUCKET-CLASS-MINIMUM");
ok("a lowercase class still matches", parseBucket({ name: "b", storageClass: "nearline" })?.storageClass === "NEARLINE");

// --- signed URLs -------------------------------------------------------------------------------
const V4 = "https://storage.googleapis.com/my-bucket/reports/q3.pdf"
  + "?X-Goog-Algorithm=GOOG4-RSA-SHA256"
  + "&X-Goog-Credential=signer%40my-project.iam.gserviceaccount.com%2F20260817%2Fauto%2Fstorage%2Fgoog4_request"
  + "&X-Goog-Date=20260817T120000Z&X-Goog-Expires=3600&X-Goog-SignedHeaders=host&X-Goog-Signature=abc";

ok("empty input is a refusal", decodeSignedUrl("").verdict.ok === false);
ok("a plain URL is not a signed one", decodeSignedUrl("https://example.com/a").verdict.ok === false);
{
  const u = parseSignedUrl(V4);
  ok("a V4 URL is recognised", u?.version === "v4");
  ok("the bucket comes out of the path", u?.bucket === "my-bucket");
  ok("and the object is the rest of it", u?.object === "reports/q3.pdf");
  // The signer and the date are in the credential, in the clear, which is what
  // makes a leaked URL traceable without any key.
  ok("the signer parses", u?.signer === "signer@my-project.iam.gserviceaccount.com");
  ok("the credential date parses", u?.credentialDate === "20260817");
  ok("the expiry is a DURATION", u?.expiresSeconds === 3600);
  ok("and there is no absolute expiry, because V4 has none", u?.expiresAt === undefined);
}
{
  // The bucket can be in the HOST instead of the path, and reading the path's
  // first segment then gives the object rather than the bucket.
  const u = parseSignedUrl(V4.replace("storage.googleapis.com/my-bucket/", "my-bucket.storage.googleapis.com/"));
  ok("a virtual hosted bucket parses", u?.bucket === "my-bucket");
  ok("and the object does not lose its first segment", u?.object === "reports/q3.pdf");
}
{
  // V2 carries an ABSOLUTE epoch second where V4 carries a duration, so a
  // reader written for one gives 1970 or the far future for the other.
  const v2 = "https://storage.googleapis.com/b/o?GoogleAccessId=a@b.com&Expires=1700000000&Signature=abc";
  const u = parseSignedUrl(v2);
  ok("a V2 URL is recognised", u?.version === "v2");
  ok("its expiry is absolute", u?.expiresAt?.getTime() === 1700000000 * 1000);
  ok("and not a duration", u?.expiresSeconds === undefined);
  fires("a V2 URL", decodeSignedUrl(v2), "SIGNED-URL-V2");
  fires("a V2 URL from 2023", decodeSignedUrl(v2), "SIGNED-URL-EXPIRED");
}
fires("every signed URL", decodeSignedUrl(V4), "SIGNED-URL-BEARER");
fires("every V4 URL with a credential", decodeSignedUrl(V4), "SIGNED-URL-SIGNER");
silent("a one hour URL", decodeSignedUrl(V4), "SIGNED-URL-LONG-EXPIRY");
fires("a two day URL", decodeSignedUrl(V4.replace("X-Goog-Expires=3600", "X-Goog-Expires=172800")), "SIGNED-URL-LONG-EXPIRY");
{
  ok("the V4 maximum is seven days", V4_MAX_EXPIRY_SECONDS === 604800);
  silent("exactly seven days", decodeSignedUrl(V4.replace("X-Goog-Expires=3600", `X-Goog-Expires=${V4_MAX_EXPIRY_SECONDS}`)), "SIGNED-URL-OVER-MAX");
  fires("one second over", decodeSignedUrl(V4.replace("X-Goog-Expires=3600", `X-Goog-Expires=${V4_MAX_EXPIRY_SECONDS + 1}`)), "SIGNED-URL-OVER-MAX");
}
fires("a URL with no host in the signed headers", decodeSignedUrl(V4.replace("X-Goog-SignedHeaders=host", "X-Goog-SignedHeaders=content-type")), "SIGNED-URL-NO-HOST");
silent("a URL with host signed", decodeSignedUrl(V4), "SIGNED-URL-NO-HOST");
fires("a truncated URL", decodeSignedUrl(V4.replace("&X-Goog-Signature=abc", "")), "SIGNED-URL-NO-SIGNATURE");
silent("a complete URL", decodeSignedUrl(V4), "SIGNED-URL-NO-SIGNATURE");

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} gcp-resource, gcp-serverless and gcp-storage checks pass`);
