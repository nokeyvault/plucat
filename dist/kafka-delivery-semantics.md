# Kafka Delivery Semantics

> Exactly-once has a consumer half. At-most-once, at-least-once and exactly-once, with the settings that actually produce each.

- Canonical page: https://www.cloudopstoolkit.com/kafka-delivery-semantics/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Enabling idempotence and calling it exactly-once

**Why it goes wrong.** Idempotence deduplicates producer retries within a session. Exactly-once across a read-process-write cycle needs transactions AND a consumer with isolation.level=read_committed.

**Instead.** Configure both halves, or say at-least-once.

### Leaving isolation.level at read_uncommitted

**Why it goes wrong.** The consumer then reads aborted transactional records as though they were committed, which defeats the producer-side work entirely.

**Instead.** Set read_committed on every consumer of a transactional topic.

### Assuming exactly-once extends past Kafka

**Why it goes wrong.** The guarantee covers Kafka to Kafka. A sink writing to a database is at-least-once unless that write is idempotent too.

**Instead.** Make the external write idempotent, usually with a natural key.

## Others in Kafka

- [Kafka Exactly-Once Config Generator](https://www.cloudopstoolkit.com/kafka-exactly-once-config-generator.md): Generate the complete set of configuration exactly-once needs: the broker settings, the producer, the consumer, and the part that cannot be configured at all.
- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka Streams Config Generator](https://www.cloudopstoolkit.com/kafka-streams-config-generator.md): Generate a Kafka Streams config. application.id is the group id, the internal topic prefix and the state directory all at once.
- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
