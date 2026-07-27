// Harness for the Kafka producer config linter.
//
// The rules this pins are the ones where being wrong is worse than being silent:
// a startup failure reported as a warning, a durability default assumed instead
// of reported, and a credential echoed back into the page. Each check below
// exists because the assertion can fail: the mutations that were tried against
// this file are listed at the bottom.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-producer-lint.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/kpl.mjs" && node "$TEMP/kpl.mjs"

import { analyzeKafkaProducerConfig } from "./kafka-producer-lint";
import type { AnalysisResult, Severity } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(`${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string): boolean => ids(r).includes(id);
const at = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const countOf = (r: AnalysisResult, severity: Severity): number =>
  r.findings.filter((f) => f.severity === severity).length;

/** The minimum a producer needs so the required-setting rules stay quiet. */
const BASE = `bootstrap.servers=broker1:9092,broker2:9092
key.serializer=org.apache.kafka.common.serialization.StringSerializer
value.serializer=org.apache.kafka.common.serialization.StringSerializer`;

// --- 1. enable.idempotence with acks=1 is a startup failure -------------------
//
// Not a durability warning. The KafkaProducer constructor throws, so the verdict
// has to fail and the finding has to be critical and lens validity.

const idemAcks1 = analyzeKafkaProducerConfig(`${BASE}
enable.idempotence=true
acks=1`);

check("idempotence + acks=1  is reported", has(idemAcks1, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL"), ids(idemAcks1));
check(
  "idempotence + acks=1  is a validity failure, not a warning",
  at(idemAcks1, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL")?.severity === "critical" &&
    at(idemAcks1, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL")?.lens === "validity",
  at(idemAcks1, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL"),
);
check(
  "idempotence + acks=1  the verdict says the producer does not start",
  !idemAcks1.verdict.ok && /will not start/i.test(idemAcks1.verdict.title),
  idemAcks1.verdict,
);
check(
  "idempotence + acks=1  points at the acks line",
  at(idemAcks1, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL")?.line === 5,
  at(idemAcks1, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL")?.line,
);

const idemAcks0 = analyzeKafkaProducerConfig(`${BASE}\nenable.idempotence=true\nacks=0`);
check(
  "idempotence + acks=0  is the same startup failure",
  has(idemAcks0, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL") && !idemAcks0.verdict.ok,
  ids(idemAcks0),
);

// acks=all with explicit idempotence is the supported pair, so the rule must not
// fire on it. This is the assertion that stops the check being written as
// "idempotence is set and acks is set".
const idemAcksAll = analyzeKafkaProducerConfig(`${BASE}\nenable.idempotence=true\nacks=all`);
check(
  "idempotence + acks=all  is not a startup failure",
  !has(idemAcksAll, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL") && idemAcksAll.verdict.ok,
  ids(idemAcksAll),
);
check(
  "idempotence + acks=-1  is accepted as all",
  analyzeKafkaProducerConfig(`${BASE}\nenable.idempotence=true\nacks=-1`).verdict.ok,
);

// retries=0 with explicit idempotence is the third member of that family.
const idemRetries0 = analyzeKafkaProducerConfig(`${BASE}\nenable.idempotence=true\nacks=all\nretries=0`);
check(
  "idempotence + retries=0  is a startup failure",
  has(idemRetries0, "KPROD_IDEMPOTENCE_NEEDS_RETRIES") && !idemRetries0.verdict.ok,
  ids(idemRetries0),
);

// --- 2. reordering: the finding people most need ------------------------------

const reorder = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=false
max.in.flight.requests.per.connection=5`);

check("in-flight > 1 without idempotence  is reported", has(reorder, "KPROD_REORDERING_RISK"), ids(reorder));
check(
  "in-flight > 1 without idempotence  is high, and about reliability",
  at(reorder, "KPROD_REORDERING_RISK")?.severity === "high" &&
    at(reorder, "KPROD_REORDERING_RISK")?.lens === "reliability",
  at(reorder, "KPROD_REORDERING_RISK"),
);
check(
  "in-flight > 1 without idempotence  says partitioning by key does not save you",
  /key/i.test(at(reorder, "KPROD_REORDERING_RISK")?.detail ?? ""),
  at(reorder, "KPROD_REORDERING_RISK")?.detail,
);

const ordered = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=true
max.in.flight.requests.per.connection=5`);
check(
  "in-flight = 5 WITH idempotence  is not reported as a reordering risk",
  !has(ordered, "KPROD_REORDERING_RISK"),
  ids(ordered),
);

// Ordering is also safe with idempotence off if nothing can be retried out of
// order, so max.in.flight=1 must not fire either.
const oneInFlight = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=false
max.in.flight.requests.per.connection=1`);
check(
  "in-flight = 1 without idempotence  is not a reordering risk",
  !has(oneInFlight, "KPROD_REORDERING_RISK"),
  ids(oneInFlight),
);

// With idempotence absent the answer depends on the client version, so the
// finding is still made but it must say so rather than asserting reordering.
const reorderVersion = analyzeKafkaProducerConfig(`${BASE}\nacks=all`);
check(
  "in-flight default with idempotence absent  is reported as version-dependent",
  has(reorderVersion, "KPROD_REORDERING_RISK") &&
    /pre-3\.0|3\.0/.test(at(reorderVersion, "KPROD_REORDERING_RISK")?.title ?? ""),
  at(reorderVersion, "KPROD_REORDERING_RISK"),
);

// max.in.flight above 5 with idempotence left at the 3.0 default is a startup
// failure on 3.0 and a working config on 2.8. The verdict has to name the split.
const inflight10 = analyzeKafkaProducerConfig(`${BASE}
acks=all
max.in.flight.requests.per.connection=10`);
check(
  "in-flight = 10 with the 3.0 default  is a startup failure on 3.0 and later",
  has(inflight10, "KPROD_IDEMPOTENCE_INFLIGHT_LIMIT") &&
    !inflight10.verdict.ok &&
    /3\.0/.test(inflight10.verdict.title),
  { ids: ids(inflight10), verdict: inflight10.verdict },
);
check(
  "in-flight = 10 with idempotence explicitly off  is not a startup failure",
  !has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=false\nmax.in.flight.requests.per.connection=10`),
    "KPROD_IDEMPOTENCE_INFLIGHT_LIMIT",
  ),
);

// --- 3. the absent acks default is ambiguous, not assumed --------------------

const noAcks = analyzeKafkaProducerConfig(BASE);
check("acks absent  is reported", has(noAcks, "KPROD_ACKS_UNSET"), ids(noAcks));
check(
  "acks absent  names both defaults rather than picking one",
  /1/.test(at(noAcks, "KPROD_ACKS_UNSET")?.detail ?? "") &&
    /all/.test(at(noAcks, "KPROD_ACKS_UNSET")?.detail ?? "") &&
    /3\.0/.test(at(noAcks, "KPROD_ACKS_UNSET")?.detail ?? ""),
  at(noAcks, "KPROD_ACKS_UNSET")?.detail,
);
check(
  "acks absent  does not assume acks=1",
  !has(noAcks, "KPROD_ACKS_LEADER") && !has(noAcks, "KPROD_ACKS_NONE"),
  ids(noAcks),
);
check(
  "acks absent  does not assume acks=all either",
  !has(noAcks, "KPROD_ACKS_ALL_NEEDS_MIN_ISR"),
  ids(noAcks),
);
check(
  "idempotence absent  is reported as version-dependent too",
  has(noAcks, "KPROD_IDEMPOTENCE_UNSET"),
  ids(noAcks),
);

// The 3.0 silent downgrade: acks=1 with no explicit enable.idempotence starts
// fine and quietly loses the guarantee. It must NOT be reported as a startup
// failure, because it is not one.
const silent = analyzeKafkaProducerConfig(`${BASE}\nacks=1`);
check(
  "acks=1 without explicit idempotence  is the silent 3.0 downgrade",
  has(silent, "KPROD_IDEMPOTENCE_SILENTLY_DISABLED") &&
    !has(silent, "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL") &&
    silent.verdict.ok,
  { ids: ids(silent), verdict: silent.verdict },
);
check("acks=1  is still reported as leader-only durability", has(silent, "KPROD_ACKS_LEADER"), ids(silent));

const acks0 = analyzeKafkaProducerConfig(`${BASE}\nacks=0\nenable.idempotence=false`);
check(
  "acks=0  is critical and says the callback cannot report the loss",
  at(acks0, "KPROD_ACKS_NONE")?.severity === "critical" &&
    /callback/i.test(at(acks0, "KPROD_ACKS_NONE")?.detail ?? ""),
  at(acks0, "KPROD_ACKS_NONE"),
);

// --- 4. batching: a large batch.size with linger.ms=0 does nothing -----------

const bigBatch = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=true
batch.size=1048576
linger.ms=0`);
check(
  "batch.size raised with linger.ms=0  is reported",
  has(bigBatch, "KPROD_BATCH_SIZE_WITHOUT_LINGER"),
  ids(bigBatch),
);
check(
  "batch.size raised with linger.ms=0  points at the batch.size line",
  at(bigBatch, "KPROD_BATCH_SIZE_WITHOUT_LINGER")?.line === 6,
  at(bigBatch, "KPROD_BATCH_SIZE_WITHOUT_LINGER")?.line,
);
check(
  "batch.size raised with linger.ms absent  is the same finding, since the default is 0",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nbatch.size=1048576`),
    "KPROD_BATCH_SIZE_WITHOUT_LINGER",
  ),
);
check(
  "batch.size raised WITH a linger  is not reported",
  !has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nbatch.size=1048576\nlinger.ms=20`),
    "KPROD_BATCH_SIZE_WITHOUT_LINGER",
  ),
);
check(
  "linger.ms=0 on its own  is reported as small batches",
  has(analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nlinger.ms=0`), "KPROD_LINGER_ZERO"),
);
check(
  "compression absent  is reported, and says compression is per batch",
  /batch/i.test(at(noAcks, "KPROD_NO_COMPRESSION")?.detail ?? ""),
  at(noAcks, "KPROD_NO_COMPRESSION")?.detail,
);

// --- 5. delivery.timeout.ms is the real bound -------------------------------
//
// Two halves, and they behave differently. Set explicitly and too small, the
// client throws. Left absent, the client raises it silently, which is not a
// failure and must not be reported as one.

const deliveryTooLow = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=true
linger.ms=100
request.timeout.ms=30000
delivery.timeout.ms=5000`);
check(
  "delivery.timeout.ms below linger + request  is a startup failure",
  has(deliveryTooLow, "KPROD_DELIVERY_TIMEOUT_TOO_LOW") && !deliveryTooLow.verdict.ok,
  { ids: ids(deliveryTooLow), verdict: deliveryTooLow.verdict },
);
check(
  "delivery.timeout.ms failure shows the arithmetic",
  /30100/.test(at(deliveryTooLow, "KPROD_DELIVERY_TIMEOUT_TOO_LOW")?.detail ?? ""),
  at(deliveryTooLow, "KPROD_DELIVERY_TIMEOUT_TOO_LOW")?.detail,
);
check(
  "delivery.timeout.ms equal to linger + request  is accepted",
  !has(
    analyzeKafkaProducerConfig(
      `${BASE}\nacks=all\nenable.idempotence=true\nlinger.ms=100\nrequest.timeout.ms=30000\ndelivery.timeout.ms=30100`,
    ),
    "KPROD_DELIVERY_TIMEOUT_TOO_LOW",
  ),
);

const deliveryRaised = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=true
linger.ms=200000`);
check(
  "linger above the delivery.timeout.ms default  is the silent-raise case, not a failure",
  has(deliveryRaised, "KPROD_DELIVERY_TIMEOUT_RAISED") &&
    !has(deliveryRaised, "KPROD_DELIVERY_TIMEOUT_TOO_LOW") &&
    deliveryRaised.verdict.ok,
  { ids: ids(deliveryRaised), verdict: deliveryRaised.verdict },
);

const failFast = analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=false\nretries=0`);
check(
  "retries=0 for fail-fast  is reported as not being the bound",
  has(failFast, "KPROD_RETRIES_ZERO_IS_NOT_FAIL_FAST"),
  ids(failFast),
);
// Reordering needs a retry to reorder anything. Five in flight with retries=0
// cannot produce it, and a reordering rule that only looks at the in-flight
// count would say it can.
check(
  "retries=0 with 5 in flight  is not a reordering risk",
  !has(failFast, "KPROD_REORDERING_RISK"),
  ids(failFast),
);
check(
  "a hand-set retries count  is reported as capped by delivery.timeout.ms",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nretries=2147483647\nlinger.ms=20`),
    "KPROD_RETRIES_CAPPED_BY_TIMEOUT",
  ) === false &&
    has(
      analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nretries=10\nlinger.ms=20`),
      "KPROD_RETRIES_CAPPED_BY_TIMEOUT",
    ),
);

// --- 6. a credential is found, and never echoed -----------------------------
//
// The password is placed immediately next to the key an unrelated rule points a
// caret at, because buildExcerpt's default context of two lines would have
// pulled it into that rule's evidence. Asserting only on the credential finding
// would have missed that entirely.

const SECRET = "S3cret-PaSSw0rd-xyz";
const withCredential = analyzeKafkaProducerConfig(`${BASE}
acks=all
enable.idempotence=true
security.protocol=SASL_PLAINTEXT
sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="svc" \\
  password="${SECRET}";
sasl.mechanism=PLAIN
ssl.keystore.password=${SECRET}
ssl.truststore.password=changeit`);

check(
  "an inline JAAS password  is reported",
  has(withCredential, "KPROD_CREDENTIAL_IN_FILE"),
  ids(withCredential),
);
check(
  "the credential value  never reaches the output",
  !JSON.stringify(withCredential).includes(SECRET),
  withCredential.findings.filter((f) => JSON.stringify(f).includes(SECRET)),
);
check(
  "the credential finding  says nothing was uploaded",
  /uploaded/i.test(at(withCredential, "KPROD_CREDENTIAL_IN_FILE")?.detail ?? ""),
  at(withCredential, "KPROD_CREDENTIAL_IN_FILE")?.detail,
);
check(
  "the credential finding  tells them to rotate rather than to delete the line",
  /rotate|reissue/i.test(at(withCredential, "KPROD_CREDENTIAL_IN_FILE")?.fix ?? ""),
  at(withCredential, "KPROD_CREDENTIAL_IN_FILE")?.fix,
);
check(
  "keystore and jaas passwords  are both found",
  withCredential.findings.filter((f) => f.id === "KPROD_CREDENTIAL_IN_FILE").length === 2,
  withCredential.findings.filter((f) => f.id === "KPROD_CREDENTIAL_IN_FILE").map((f) => f.resource),
);
check(
  "a truststore password of changeit  is not reported as an exposure",
  !withCredential.findings.some((f) => f.resource === "ssl.truststore.password" && f.severity !== "low"),
  withCredential.findings.filter((f) => f.resource === "ssl.truststore.password"),
);
check(
  "SASL_PLAINTEXT with PLAIN  is reported as sending the password in the clear",
  has(withCredential, "KPROD_SASL_UNENCRYPTED"),
  ids(withCredential),
);
check(
  "a templated password  is not reported at all",
  !has(
    analyzeKafkaProducerConfig(`${BASE}\nssl.keystore.password=\${KEYSTORE_PASSWORD}`),
    "KPROD_CREDENTIAL_IN_FILE",
  ),
);
check(
  "sasl.* with no security.protocol  is reported as authentication not being used",
  has(analyzeKafkaProducerConfig(`${BASE}\nsasl.mechanism=PLAIN`), "KPROD_SASL_NOT_ENABLED"),
);

// --- 7. the false-positive gate ---------------------------------------------
//
// A producer configured the way the durability guidance says to configure one.
// Nothing critical, nothing high, and a passing verdict. This is the check that
// catches a rule that fires on everything.

const durable = analyzeKafkaProducerConfig(`# ordering matters on this topic
bootstrap.servers=kafka-1:9092,kafka-2:9092,kafka-3:9092
key.serializer=org.apache.kafka.common.serialization.StringSerializer
value.serializer=org.apache.kafka.common.serialization.ByteArraySerializer
acks=all
enable.idempotence=true
max.in.flight.requests.per.connection=5
retries=2147483647
delivery.timeout.ms=120000
request.timeout.ms=30000
linger.ms=20
batch.size=65536
compression.type=lz4
buffer.memory=67108864
max.block.ms=10000
client.id=orders-producer`);

check("a well-configured producer  passes", durable.verdict.ok, durable.verdict);
check(
  "a well-configured producer  has no critical findings",
  countOf(durable, "critical") === 0,
  durable.findings.filter((f) => f.severity === "critical"),
);
check(
  "a well-configured producer  has no high findings either",
  countOf(durable, "high") === 0,
  durable.findings.filter((f) => f.severity === "high"),
);
check(
  "a well-configured producer  is still told what the file cannot show",
  has(durable, "KPROD_ACKS_ALL_NEEDS_MIN_ISR") && /min\.insync\.replicas/.test(durable.verdict.detail),
  { ids: ids(durable), detail: durable.verdict.detail },
);
check(
  "a well-configured producer  gets no unknown-setting noise",
  !has(durable, "KPROD_UNKNOWN_SETTING"),
  durable.findings.filter((f) => f.id === "KPROD_UNKNOWN_SETTING").map((f) => f.resource),
);

// --- 8. values with the wrong shape -----------------------------------------

const units = analyzeKafkaProducerConfig(`${BASE}\nacks=all\nlinger.ms=10ms`);
check(
  "linger.ms=10ms  is a startup failure, not a linger of 10",
  has(units, "KPROD_VALUE_NOT_A_NUMBER") && !units.verdict.ok,
  { ids: ids(units), verdict: units.verdict },
);
check(
  "linger.ms=10ms  puts a caret under the value",
  (at(units, "KPROD_VALUE_NOT_A_NUMBER")?.evidence ?? "").includes("^"),
  at(units, "KPROD_VALUE_NOT_A_NUMBER")?.evidence,
);
check(
  "an enormous retries  is refused for not fitting an int",
  has(analyzeKafkaProducerConfig(`${BASE}\nretries=99999999999999`), "KPROD_VALUE_OUT_OF_INT_RANGE"),
);
check(
  "max.in.flight=0  is below the validated minimum",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nmax.in.flight.requests.per.connection=0`),
    "KPROD_VALUE_BELOW_MINIMUM",
  ),
);
check(
  "enable.idempotence=yes  is a startup failure, not a silent false",
  has(analyzeKafkaProducerConfig(`${BASE}\nenable.idempotence=yes`), "KPROD_VALUE_NOT_A_BOOLEAN"),
);
check(
  "acks=ALL  is rejected on case, and the fix names the spelling",
  /all/.test(at(analyzeKafkaProducerConfig(`${BASE}\nacks=ALL`), "KPROD_VALUE_NOT_ALLOWED")?.title ?? ""),
  at(analyzeKafkaProducerConfig(`${BASE}\nacks=ALL`), "KPROD_VALUE_NOT_ALLOWED"),
);
check("acks=2  is rejected", has(analyzeKafkaProducerConfig(`${BASE}\nacks=2`), "KPROD_VALUE_NOT_ALLOWED"));
check(
  "compression.type=zip  is rejected",
  has(analyzeKafkaProducerConfig(`${BASE}\ncompression.type=zip`), "KPROD_VALUE_NOT_ALLOWED"),
);
check(
  "compression.type=zstd  carries the broker 2.1 constraint",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\ncompression.type=zstd`),
    "KPROD_ZSTD_REQUIRES_NEW_BROKER",
  ),
);

// --- 9. the required settings and the bootstrap list ------------------------

check(
  "no serializers  is a startup failure",
  analyzeKafkaProducerConfig("bootstrap.servers=b:9092").findings.filter(
    (f) => f.id === "KPROD_MISSING_SERIALIZER",
  ).length === 2,
);
check(
  "no bootstrap.servers  is a startup failure",
  has(analyzeKafkaProducerConfig("key.serializer=x\nvalue.serializer=y"), "KPROD_NO_BOOTSTRAP"),
);
check(
  "a bootstrap entry with no port  is a startup failure",
  has(analyzeKafkaProducerConfig("bootstrap.servers=broker1\nkey.serializer=x\nvalue.serializer=y"), "KPROD_BOOTSTRAP_NO_PORT"),
);
check(
  "a listener-style bootstrap URL  is a startup failure",
  has(
    analyzeKafkaProducerConfig("bootstrap.servers=PLAINTEXT://broker1:9092\nkey.serializer=x\nvalue.serializer=y"),
    "KPROD_BOOTSTRAP_HAS_SCHEME",
  ),
);
check(
  "an IPv6 literal in brackets  is accepted",
  !has(
    analyzeKafkaProducerConfig("bootstrap.servers=[::1]:9092\nkey.serializer=x\nvalue.serializer=y"),
    "KPROD_BOOTSTRAP_NO_PORT",
  ),
);
check(
  "a templated bootstrap list  is not second-guessed",
  !has(
    analyzeKafkaProducerConfig("bootstrap.servers=${KAFKA_BROKERS}\nkey.serializer=x\nvalue.serializer=y"),
    "KPROD_BOOTSTRAP_NO_PORT",
  ),
);
check(
  "one bootstrap entry  is a low finding, not silence and not alarm",
  at(analyzeKafkaProducerConfig(`bootstrap.servers=broker1:9092\nkey.serializer=x\nvalue.serializer=y`), "KPROD_BOOTSTRAP_SINGLE")
    ?.severity === "low",
);

// --- 10. transactions -------------------------------------------------------

const txn = analyzeKafkaProducerConfig(`${BASE}\nacks=all\ntransactional.id=orders-1`);
check("transactional.id  brings its own notes", has(txn, "KPROD_TXN_NOTES"), ids(txn));
check(
  "transactional.id  implies idempotence, so no version ambiguity is reported",
  !has(txn, "KPROD_IDEMPOTENCE_UNSET") && !has(txn, "KPROD_REORDERING_RISK"),
  ids(txn),
);
check(
  "transactional.id with acks=1  is a startup failure",
  has(analyzeKafkaProducerConfig(`${BASE}\nacks=1\ntransactional.id=t1`), "KPROD_TRANSACTIONS_NEED_ACKS_ALL"),
);
check(
  "transactional.id with idempotence off  is a startup failure",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=false\ntransactional.id=t1`),
    "KPROD_TRANSACTIONS_NEED_IDEMPOTENCE",
  ),
);
check(
  "a transaction timeout above the broker maximum  is reported",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\ntransactional.id=t1\ntransaction.timeout.ms=1800000`),
    "KPROD_TXN_TIMEOUT_ABOVE_BROKER_MAX",
  ),
);

// --- 11. memory and request size --------------------------------------------

check(
  "buffer.memory below max.request.size  is reported",
  has(
    analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nbuffer.memory=65536\nmax.request.size=1048576`),
    "KPROD_BUFFER_SMALLER_THAN_BATCH",
  ),
);
check(
  "max.block.ms unset  names the 60 second stall in send()",
  /60/.test(at(noAcks, "KPROD_MAX_BLOCK_DEFAULT")?.title ?? ""),
  at(noAcks, "KPROD_MAX_BLOCK_DEFAULT"),
);
check(
  "max.request.size raised  names the broker and topic limits",
  /max\.message\.bytes/.test(
    at(
      analyzeKafkaProducerConfig(`${BASE}\nacks=all\nenable.idempotence=true\nmax.request.size=10485760\nbuffer.memory=67108864`),
      "KPROD_MAX_REQUEST_SIZE_ABOVE_BROKER",
    )?.detail ?? "",
  ),
);

// --- 12. file hygiene -------------------------------------------------------

const dupes = analyzeKafkaProducerConfig(`${BASE}\nacks=all\nlinger.ms=5\nacks=1`);
check("a duplicate key  is reported", has(dupes, "KPROD_DUPLICATE_KEY"), ids(dupes));
check(
  "a duplicate key  is judged on the value that wins",
  has(dupes, "KPROD_ACKS_LEADER") && !has(dupes, "KPROD_ACKS_ALL_NEEDS_MIN_ISR"),
  ids(dupes),
);
check(
  "a misspelled key  is reported with the key it meant",
  /acks/.test(at(analyzeKafkaProducerConfig(`${BASE}\nack=all`), "KPROD_UNKNOWN_SETTING")?.title ?? ""),
  at(analyzeKafkaProducerConfig(`${BASE}\nack=all`), "KPROD_UNKNOWN_SETTING"),
);
check(
  "a misspelled key  is high, because the setting it stands in for kept its default",
  at(analyzeKafkaProducerConfig(`${BASE}\nack=all`), "KPROD_UNKNOWN_SETTING")?.severity === "high",
);
check(
  "min.insync.replicas in a producer file  is named as a broker setting",
  /broker/.test(
    at(analyzeKafkaProducerConfig(`${BASE}\nacks=all\nmin.insync.replicas=2`), "KPROD_NOT_A_PRODUCER_SETTING")
      ?.detail ?? "",
  ) &&
    /acks=all/.test(
      at(analyzeKafkaProducerConfig(`${BASE}\nacks=all\nmin.insync.replicas=2`), "KPROD_NOT_A_PRODUCER_SETTING")
        ?.detail ?? "",
    ),
  at(analyzeKafkaProducerConfig(`${BASE}\nacks=all\nmin.insync.replicas=2`), "KPROD_NOT_A_PRODUCER_SETTING"),
);
check(
  "a consumer setting in a producer file  is reported",
  has(analyzeKafkaProducerConfig(`${BASE}\ngroup.id=orders`), "KPROD_NOT_A_PRODUCER_SETTING"),
);
check(
  "an ssl.* key this table does not list  is left alone",
  !has(
    analyzeKafkaProducerConfig(`${BASE}\nssl.endpoint.identification.algorithm=https`),
    "KPROD_UNKNOWN_SETTING",
  ),
);

// --- 13. the contract: a verdict, never a throw ------------------------------

const hostile: Array<[string, string]> = [
  ["empty", ""],
  ["whitespace", "   \n\t\n  "],
  ["comments only", "# nothing here\n! or here"],
  ["one word", "acks"],
  ["separator only", "="],
  ["no key", "=all"],
  ["a lone backslash", "\\"],
  ["an unterminated continuation", "acks=all\\"],
  ["a JSON document", `{"acks":"all","linger.ms":0}`],
  ["a YAML manifest", "apiVersion: v1\nkind: ConfigMap\ndata:\n  acks: all"],
  ["an HCL block", 'resource "kafka_topic" "a" {\n  acks = "all"\n}'],
  ["a null byte in a value", "acks=\u0000"],
  ["a negative everything", "acks=-9\nlinger.ms=-1\nbatch.size=-1\nbuffer.memory=-1\nretries=-1"],
  ["floats where ints go", "linger.ms=1.5\nbatch.size=1e6\nretries=0x10"],
  ["numbers past double precision", "linger.ms=99999999999999999999\nbuffer.memory=99999999999999999999"],
  ["every key duplicated", "acks=all\nacks=1\nacks=0\nacks=all"],
  ["a key with no value", "acks=\nlinger.ms=\nenable.idempotence="],
  ["an enormous single value", `acks=${"a".repeat(100000)}`],
  ["an enormous key", `${"k".repeat(100000)}=1`],
  ["50000 lines", Array.from({ length: 50000 }, (_, i) => `key.${i}=${i}`).join("\n")],
  ["50000 duplicate lines", Array.from({ length: 50000 }, () => "acks=all").join("\n")],
  ["CRLF endings", "acks=all\r\nlinger.ms=5\r\n"],
  ["CR endings", "acks=all\rlinger.ms=5\r"],
  ["unicode keys and values", "ключ=значение\nacks=všechno"],
  ["a continuation chain", "a=\\\n\\\n\\\nb"],
  ["a JAAS line with no password", "sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required;"],
];

for (const [label, src] of hostile) {
  try {
    const r = analyzeKafkaProducerConfig(src);
    check(
      `hostile: ${label}  returns a verdict`,
      typeof r.verdict?.ok === "boolean" && Array.isArray(r.findings),
      r,
    );
    check(
      `hostile: ${label}  every finding is complete`,
      r.findings.every(
        (f) =>
          typeof f.id === "string" &&
          f.id !== "" &&
          typeof f.title === "string" &&
          f.title !== "" &&
          typeof f.detail === "string" &&
          typeof f.fix === "string" &&
          f.fix !== "" &&
          (f.line === undefined || (Number.isInteger(f.line) && f.line > 0)),
      ),
      r.findings.filter((f) => f.fix === "" || f.title === ""),
    );
  } catch (err) {
    check(`hostile: ${label}  returns a verdict`, false, err instanceof Error ? err.message : String(err));
  }
}

// A big file has to stay usable, not only not throw. Anything over a second here
// means a rule went quadratic over the entries, which the 50000-line case above
// would otherwise pass silently.
const bigStart = Date.now();
analyzeKafkaProducerConfig(Array.from({ length: 50000 }, (_, i) => `key.${i}=${i}`).join("\n"));
const bigMs = Date.now() - bigStart;
check(`50000 lines finishes promptly (${bigMs} ms)`, bigMs < 4000, bigMs);

// --- result -----------------------------------------------------------------
//
// Eight mutations were applied to kafka-producer-lint.ts one at a time and all
// eight failed this harness. The first all-green run proved nothing on its own,
// and mutation 4 was genuinely uncovered until the assertion above it was added:
//
//   1. in-flight limit narrowed to `idempotence === "on"`: the 3.0 upgrade
//      failure stopped being reported at all.
//   2. absent acks resolved to "leader", the pre-3.0 default: 4 checks failed,
//      including the one that says the ambiguity must not be resolved.
//   3. buildExcerpt's default context of 2 restored: the password on the line
//      below security.protocol came back in that rule's evidence.
//   4. the reordering rule's `retries !== 0` guard removed: it fired on a
//      producer that cannot retry and therefore cannot reorder. NOT CAUGHT on
//      the first attempt, which is why "retries=0 with 5 in flight" exists.
//   5. `deliverySet` dropped from the delivery.timeout.ms inequality, so the
//      silent-raise case was reported as a ConfigException.
//   6. the batch.size rule keyed on linger.ms being written rather than on its
//      value: both the absent-linger and the has-a-linger cases inverted.
//   7. the JAAS finding's evidence changed to print the value: caught by the
//      assertion that the secret appears nowhere in the result.
//   8. the numeric test loosened from anchored to unanchored, so `10ms` parsed
//      as 10: the startup failure became a linger of 10 ms.

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka producer lint checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
