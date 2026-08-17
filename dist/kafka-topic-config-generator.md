# Kafka Topic Config Generator

> min.insync.replicas is the one that matters. Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.

- Canonical page: https://www.cloudopstoolkit.com/kafka-topic-config-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Setting replication factor without min.insync.replicas

**Why it goes wrong.** RF alone decides how many copies exist, not how many must acknowledge. With min.isr at 1 an acks=all write can be acknowledged by the leader alone.

**Instead.** min.insync.replicas is the setting that provides the durability.

### Setting min.insync.replicas equal to the replication factor

**Why it goes wrong.** One broker down then stops all writes to that topic.

**Instead.** min.isr = RF - 1.

### Choosing cleanup.policy=compact for an event stream

**Why it goes wrong.** Compaction keeps the latest value per key and discards the history, which for an event log is silent data loss.

**Instead.** compact for state, delete for events, and compact,delete only when you mean both.

## Others in Kafka

- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.
- [Kafka Topic Name Validator](https://www.cloudopstoolkit.com/kafka-topic-name-validator.md): Check Kafka topic names for the offending character, the 249 limit, and the dot-versus-underscore collision that breaks JMX metrics.
- [Kafka Retention and Unit Converter](https://www.cloudopstoolkit.com/kafka-unit-converter.md): Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.
- [Kafka Streams Internal Topic Predictor](https://www.cloudopstoolkit.com/kafka-streams-topic-predictor.md): Predict the changelog and repartition topics a Kafka Streams application will create, from its application.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
