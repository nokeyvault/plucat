# Kafka tools

The full Kafka candidate list with measured status, so a session that dies
mid-build can be picked up without guessing what landed.

**Nothing on this list is blocked on a decision any more.** The nineteen
items that were have all been resolved, on 2026-07-27, and the reasoning is
in the Kafka decisions section of TOOLS-ROADMAP.md. In summary:

- **`avsc`, `protobufjs`, `snappyjs`, `lz4js` and `fzstd` are approved.**
  Install before building the rows that name them. `fflate` was dropped:
  browsers have native `CompressionStream` for gzip and deflate. `elkjs` was
  declined in favour of an in-house `DiagramGraph` primitive.
- **Hosting does not constrain any of this.** The target is Hostinger shared
  hosting, which only serves files. A dependency becomes a static chunk at
  build time and Astro splits per page, so it ships only where imported.
- **The credential and pricing items are built in a different shape**, not
  declined: config-provider references instead of inline passwords, and
  bring-your-own-rates instead of a bundled price table.
- **Four rows are declined**: three of the four `*.sh` command builders fold
  into one page with a tool selector, and the CLI cheat sheet is superseded
  by that page.

The shared `.properties` parser (`src/lib/tools/kafka-properties.ts`, 61
assertions) is built and is what every config tool here reads through.

**The versioned ConfigDef dataset is built**, on 2026-07-28, which is what
the rows marked "wants the versioned ConfigDef dataset" were waiting for.
930 settings across seven kinds and sixteen versions, 2.5 to 4.1, scraped
from Kafka's own generated documentation by
`scripts/scrape-kafka-configdef.mjs` into `src/data/kafka-configdef/`, read
through `src/lib/tools/kafka-configdef.ts`, with 246 assertions in
`__check-kafka-configdef.ts`. Facts and descriptions are separate files per
kind, so a linter imports 17 kB rather than 500 kB.

It answers what a setting's type, default, valid values and importance are
**in a given version**, when any of those changed, and when the setting
arrived or stopped existing. That last part is the deprecated-config
checker: 4.0 is KRaft only, so the ZooKeeper settings do not exist there
rather than merely being discouraged.

**79 done, 0 ready to build, 0 blocked on a decision, 6 declined, 85 total.**

Status is measured, not typed: a tool counts as done only when
`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.
Anything where those two disagree is flagged BROKEN, because that combination
has already shipped here once as six registry entries pointing at no page, so
the hub and the sitemap linked to nothing.

Regenerate rather than editing a row by hand:

```bash
node scripts/roadmap-status.mjs
```

### Converters (12 of 12 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Avro to JSON converter | `/avro-to-json-converter/` | shipped 2026-07-29 as the Avro JSON converter, both directions. The Avro JSON encoding differs from plain JSON in exactly one thing, union wrapping, and that is what the console producer rejects a hand-written line for. Binary decoding is the separate row below |
| **done** | Avro schema to sample JSON data | `/avro-schema-to-sample-data/` | built 2026-07-29 without avsc. The schema model, the binary codec and Confluent's resolution rules are hand-written in `avro-schema.ts`, `avro-binary.ts` and `avro-compat.ts`, because the compatibility checker needed them written by hand whatever else was imported. See the Avro entry under the judgement calls in the engine README |
| **done** | JSON to Avro schema inferrer | `/json-to-avro-schema/` |  |
| **done** | JSON Schema to Avro converter | `/json-schema-to-avro/` |  |
| **done** | Protobuf to JSON converter | `/protobuf-to-json-converter/` | Needs `protobufjs`, **approved 2026-07-27**. Run npm i first |
| **done** | Protobuf to Avro schema | `/protobuf-to-avro-schema/` | Needs `protobufjs`, **approved 2026-07-27**. Run npm i first |
| **done** | .properties to YAML converter | `/kafka-properties-to-yaml/` |  |
| **done** | Kafka config to Strimzi CRD | `/kafka-config-to-strimzi/` |  |
| **done** | Kafka config to Docker Compose (KRaft) | `/kafka-docker-compose-generator/` |  |
| **done** | ZooKeeper to KRaft config migrator | `/zookeeper-to-kraft-converter/` |  |
| **done** | Kafka timestamp converter | `/kafka-timestamp-converter/` |  |
| **done** | Retention unit converter | `/kafka-unit-converter/` | shipped 2026-07-28 as the unit converter, covering durations and sizes together. Kafka expresses one concept in ms, minutes and hours depending on the setting, and the wrong-unit cases are flagged rather than only converted |

### Encoders and decoders (8 of 8 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Message payload decoder (base64/hex) | `/kafka-message-decoder/` |  |
| **done** | Confluent wire format decoder | `/confluent-wire-format-decoder/` |  |
| **done** | Avro binary decoder | `/avro-binary-decoder/` | hand-written codec. Avro binary carries no type information, so the wrong schema decodes rather than failing: the leftover byte count is the verdict |
| **done** | Protobuf binary decoder | `/protobuf-binary-decoder/` | Needs `protobufjs`, **approved 2026-07-27**. Run npm i first |
| **done** | Record header viewer | `/kafka-record-header-viewer/` |  |
| **done** | JAAS config decoder and formatter | `/kafka-jaas-config-decoder/` |  |
| **done** | OAuth bearer token decoder | `/kafka-oauth-token-decoder/` |  |
| **done** | CRC32C checksum calculator | `/kafka-crc32c-calculator/` |  |

### Generators (19 of 19 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Producer config generator | `/kafka-producer-config-generator/` |  |
| **done** | Consumer config generator | `/kafka-consumer-config-generator/` |  |
| **done** | Topic config generator | `/kafka-topic-config-generator/` |  |
| **done** | Broker and KRaft config generator | `/kafka-broker-config-generator/` |  |
| **done** | client.properties generator (SASL/SSL) | `/kafka-client-properties-generator/` |  |
| **done** | SASL/SCRAM JAAS generator | `/kafka-sasl-jaas-generator/` | **Decided.** BUILD credential-free: emit a `${file:...}` FileConfigProvider reference plus the keytool and openssl commands, never a password |
| **done** | mTLS keystore/truststore config generator | `/kafka-mtls-config-generator/` | **Decided.** BUILD credential-free, same approach as the JAAS generator |
| **done** | ACL generator (kafka-acls.sh) | `/kafka-acl-generator/` |  |
| **done** | Quota config generator | `/kafka-quota-generator/` |  |
| **done** | Partition reassignment JSON generator | `/kafka-reassignment-json-generator/` |  |
| **done** | Connect worker config generator | `/kafka-connect-worker-generator/` | not on the original list and added because the worker config is where Connect security actually goes wrong: it needs the same block unprefixed, with a producer prefix and with a consumer prefix, and setting only the first gives a worker that starts and fails every task |
| **done** | Connect source config generator | `/kafka-connect-source-generator/` |  |
| **done** | Connect sink config generator | `/kafka-connect-sink-generator/` |  |
| **done** | Connect SMT builder | `/kafka-connect-smt-builder/` |  |
| **done** | MirrorMaker 2 config generator | `/mirrormaker2-config-generator/` |  |
| **done** | Schema Registry config generator | `/schema-registry-config-generator/` |  |
| **done** | Kafka Streams config generator | `/kafka-streams-config-generator/` |  |
| **done** | Strimzi KafkaTopic and KafkaUser generator | `/strimzi-resource-generator/` |  |
| **done** | Exactly-once config generator | `/kafka-exactly-once-config-generator/` |  |

### Validators and linters (9 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Topic name validator | `/kafka-topic-name-validator/` |  |
| **done** | Consumer group id validator | `/kafka-group-id-validator/` | may fold into the topic name validator rather than being a thin second page |
| **done** | Avro schema validator | `/avro-schema-validator/` | built 2026-07-29 without avsc. The schema model, the binary codec and Confluent's resolution rules are hand-written in `avro-schema.ts`, `avro-binary.ts` and `avro-compat.ts`, because the compatibility checker needed them written by hand whatever else was imported. See the Avro entry under the judgement calls in the engine README |
| **done** | Schema compatibility checker | `/schema-compatibility-checker/` | shipped 2026-07-29, and it was the reason the whole Avro group is hand-written: avsc does not implement Confluent's resolution rules at all, so they were written from the specification. All seven levels including the transitive ones, with the path into the schema the registry leaves out |
| **done** | Producer config linter | `/kafka-producer-config-linter/` |  |
| **done** | Consumer config linter | `/kafka-consumer-config-linter/` |  |
| **done** | Replication safety checker | `/kafka-replication-safety-checker/` |  |
| **done** | Deprecated config checker by version | `/kafka-config-upgrade-checker/` | shipped 2026-07-28 as the config upgrade checker, which is the same job stated as a question people ask: what breaks when I upgrade. Reads the versioned ConfigDef dataset, and separates the removals that are silently ignored from the ones that stop a broker booting |
| **done** | Connect config validator | `/kafka-connect-config-validator/` |  |

### Calculators and planners (9 of 11 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Partition count calculator | `/kafka-partition-calculator/` |  |
| **done** | Disk and retention sizing calculator | `/kafka-storage-calculator/` |  |
| **done** | Cluster sizing calculator | `/kafka-cluster-sizing-calculator/` |  |
| **done** | Consumer lag to time-to-catch-up | `/kafka-consumer-lag-calculator/` |  |
| declined | Throughput and bandwidth calculator | `/kafka-throughput-calculator/` | **Declined.** folded into the cluster sizing calculator on 2026-07-28, which already computes ingress, replication at RF-1, consumer egress, per-broker in and out, the NIC budget and which of network, disk or the replication floor binds. A second page over the same arithmetic is exactly the fragmentation this row's own earlier note warned about. Reopen if a genuinely distinct question turns up |
| declined | Replication traffic calculator | `/kafka-replication-traffic-calculator/` | **Declined.** folded into the cluster sizing calculator on 2026-07-28, which returns replicationBytesPerSec and flags the cross-zone share. The money half is now the cost estimator, which prices that traffic at the visitor's own rates |
| **done** | Batch size and linger.ms tuning simulator | `/kafka-batching-calculator/` |  |
| **done** | Compression ratio comparator | `/kafka-compression-comparison/` | Needs `snappyjs, lz4js, fzstd. fflate dropped: native CompressionStream covers gzip`, **approved 2026-07-27**. Run npm i first |
| **done** | Segment and index sizing calculator | `/kafka-segment-size-calculator/` |  |
| **done** | Rebalance duration estimator | `/kafka-rebalance-time-calculator/` |  |
| **done** | Managed Kafka cost estimator | `/kafka-cost-estimator/` | **Decided.** BUILD bring-your-own-rates: no bundled price table, so nothing rots. The visitor enters their rates and the page shows what dominates |

### Viewers and analyzers (8 of 8 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Partition assignment visualizer | `/kafka-partition-assignment-visualizer/` |  |
| **done** | Consumer group assignment visualizer | `/kafka-consumer-assignment-visualizer/` |  |
| **done** | Streams topology viewer | `/kafka-streams-topology-viewer/` | **Waiting on** the in-house DiagramGraph primitive, decided instead of elkjs. Serves this plus the Kubernetes topology visualizer |
| **done** | Connect pipeline visualizer | `/kafka-connect-pipeline-visualizer/` | **Waiting on** the in-house DiagramGraph primitive, decided instead of elkjs. Serves this plus the Kubernetes topology visualizer |
| **done** | Avro schema diff | `/avro-schema-diff/` | shipped 2026-07-29. Pairs fields by name and states the direction each change breaks, which is a different traversal from the compatibility check and a different question |
| **done** | Kafka config diff | `/kafka-config-diff/` |  |
| **done** | Broker config explorer by version | `/kafka-config-explorer/` | wants the versioned ConfigDef dataset |
| **done** | ACL permission matrix viewer | `/kafka-acl-viewer/` |  |

### Testers and builders (6 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Partitioner calculator (murmur2) | `/kafka-partitioner-calculator/` |  |
| **done** | Topic regex subscription tester | `/kafka-topic-regex-tester/` | Kafka uses Java regex and JS RegExp differs. Flag the mismatches rather than silently diverging, as the JSONPath tester does |
| **done** | Streams internal topic name predictor | `/kafka-streams-topic-predictor/` |  |
| **done** | kcat command builder | `/kcat-command-builder/` | **Decided.** BUILD as ONE page with a tool selector, covering all four commands. This row is that page |
| declined | kafka-topics.sh command builder | `/kafka-topics-command-builder/` | **Declined.** folded into the single kcat command builder page, per the one-builder decision |
| declined | kafka-consumer-groups.sh command builder | `/kafka-consumer-groups-command-builder/` | **Declined.** folded into the single kcat command builder page, per the one-builder decision |
| declined | kafka-configs.sh command builder | `/kafka-configs-command-builder/` | **Declined.** folded into the single kcat command builder page, per the one-builder decision |
| **done** | ksqlDB query builder | `/ksqldb-query-builder/` |  |
| **done** | Connect SMT predicate tester | `/kafka-smt-predicate-tester/` |  |

### Reference pages (8 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Protocol error code reference | `/kafka-error-code-reference/` |  |
| **done** | Common exception reference | `/kafka-exception-reference/` |  |
| **done** | Consumer rebalance troubleshooting guide | `/kafka-rebalance-troubleshooting/` |  |
| **done** | Consumer lag troubleshooting guide | `/kafka-consumer-lag-troubleshooting/` |  |
| **done** | JMX metrics reference | `/kafka-jmx-metrics-reference/` |  |
| **done** | Default config reference by version | `/kafka-default-config-reference/` | wants the versioned ConfigDef dataset |
| **done** | Client and broker compatibility matrix | `/kafka-version-compatibility-matrix/` |  |
| declined | CLI cheat sheet | `/kafka-cli-cheat-sheet/` | **Declined.** superseded by the single CLI command builder, which produces the exact command rather than a list to adapt |
| **done** | Delivery semantics explained | `/kafka-delivery-semantics/` |  |
