# Kafka Producer Config Linter

> Will it start, and will it lose a record?. Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.

- Canonical page: https://www.cloudopstoolkit.com/kafka-producer-config-linter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Idempotence without acks=all

A combination Kafka rejects at startup, with the reason

```
enable.idempotence=true
acks=1
```

Produces: `KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL`

### acks=1

Acknowledged by the leader alone, so a leader failure loses the write

```
acks=1
retries=2147483647
enable.idempotence=false
```

Produces: `KPROD_ACKS_LEADER`

## Common mistakes

### Enabling idempotence with acks=1

**Why it goes wrong.** Kafka rejects the combination at startup. Idempotence requires acks=all, because the guarantee depends on the full ISR acknowledging.

**Instead.** Set acks=all, or turn idempotence off deliberately.

### Using acks=1 for data that matters

**Why it goes wrong.** The leader acknowledges before replicating. A leader failure immediately after the ack loses the write with no error anywhere.

**Instead.** acks=all with min.insync.replicas=2 on a replication factor of 3.

### Setting retries high without max.in.flight bounded

**Why it goes wrong.** With retries and more than one in-flight request, a retried batch can be written after a later one, silently reordering records within a partition.

**Instead.** Enable idempotence, which handles this, or set max.in.flight.requests.per.connection=1.

## Others in Kafka

- [Kafka Delivery Semantics](https://www.cloudopstoolkit.com/kafka-delivery-semantics.md): At-most-once, at-least-once and exactly-once, with the settings that actually produce each.
- [Kafka Consumer Config Linter](https://www.cloudopstoolkit.com/kafka-consumer-config-linter.md): Check a Kafka consumer config for the rebalance and offset problems: auto-commit losing records, and max.poll.interval.ms timing out.
- [Kafka Exactly-Once Config Generator](https://www.cloudopstoolkit.com/kafka-exactly-once-config-generator.md): Generate the complete set of configuration exactly-once needs: the broker settings, the producer, the consumer, and the part that cannot be configured at all.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
