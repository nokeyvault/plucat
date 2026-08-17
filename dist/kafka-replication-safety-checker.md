# Kafka Replication Safety Checker

> How many brokers can you lose. Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.

- Canonical page: https://www.cloudopstoolkit.com/kafka-replication-safety-checker/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Unclean leader election

Availability chosen over durability, which silently discards acknowledged writes

```
replication.factor=3
min.insync.replicas=2
unclean.leader.election.enable=true
```

Produces: `KAFKA_REPL_UNCLEAN_ELECTION`

### min.insync.replicas equal to the replication factor

Any single broker restart stops writes entirely

```
replication.factor=3
min.insync.replicas=3
acks=all
```

Produces: `KAFKA_REPL_MIN_ISR_EQUALS_RF`

## Common mistakes

### Setting min.insync.replicas equal to the replication factor

**Why it goes wrong.** With RF=3 and min.isr=3, one broker restarting stops writes entirely. There is no headroom for routine maintenance.

**Instead.** min.isr = RF - 1. With RF=3 that is 2, which tolerates one broker down.

### Leaving unclean.leader.election.enable=true

**Why it goes wrong.** It allows an out-of-sync replica to become leader, which discards acknowledged writes to restore availability.

**Instead.** Leave it false unless availability genuinely outranks durability, and document the choice.

### Setting min.insync.replicas without acks=all

**Why it goes wrong.** min.isr is only consulted for acks=all writes. With acks=1 it does nothing at all, which is why the setting appears not to work.

**Instead.** The two settings are a pair. Neither works alone.

## Others in Kafka

- [Kafka Topic Config Generator](https://www.cloudopstoolkit.com/kafka-topic-config-generator.md): Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.
- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka Config Upgrade Checker](https://www.cloudopstoolkit.com/kafka-config-upgrade-checker.md): Pick the Kafka version you run and the one you are moving to, and see which settings are removed, renamed or change their default.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.
- [Kafka Delivery Semantics](https://www.cloudopstoolkit.com/kafka-delivery-semantics.md): At-most-once, at-least-once and exactly-once, with the settings that actually produce each.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
