# Kafka Exactly-Once Config Generator

> Half of it is worse than none. Generate the complete set of configuration exactly-once needs: the broker settings, the producer, the consumer, and the part that cannot be configured at all.

- Canonical page: https://www.cloudopstoolkit.com/kafka-exactly-once-config-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Configuring only the producer half

**Why it goes wrong.** Transactions without read_committed consumers means aborted records are still read. Half of exactly-once is worse than none, because it costs the throughput and delivers nothing.

**Instead.** Configure both sides, or do not claim the guarantee.

### Sharing one transactional.id across instances

**Why it goes wrong.** It fences the previous holder, so two instances with the same id continuously fence each other and neither makes progress.

**Instead.** One stable transactional.id per instance, stable across restarts.

### Setting transaction.timeout.ms above the broker's maximum

**Why it goes wrong.** transaction.max.timeout.ms on the broker caps it, and a producer asking for more is rejected at initialisation.

**Instead.** Keep the producer value at or below the broker maximum.

## Others in Kafka

- [Kafka Delivery Semantics](https://www.cloudopstoolkit.com/kafka-delivery-semantics.md): At-most-once, at-least-once and exactly-once, with the settings that actually produce each.
- [Kafka Streams Config Generator](https://www.cloudopstoolkit.com/kafka-streams-config-generator.md): Generate a Kafka Streams config. application.id is the group id, the internal topic prefix and the state directory all at once.
- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka mTLS Config Generator](https://www.cloudopstoolkit.com/kafka-mtls-config-generator.md): Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
