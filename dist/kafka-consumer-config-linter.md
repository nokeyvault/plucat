# Kafka Consumer Config Linter

> Why the group rebalances, and where the records went. Check a Kafka consumer config for the rebalance and offset problems: auto-commit losing records, and max.poll.interval.ms timing out.

- Canonical page: https://www.cloudopstoolkit.com/kafka-consumer-config-linter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Auto-commit on

The default that acknowledges messages the application has not finished processing

```
group.id=my-group
enable.auto.commit=true
max.poll.interval.ms=300000
auto.offset.reset=latest
```

Produces: `KAFKA_CONSUMER_AUTO_COMMIT_ENABLED`

### No group.id

A consumer with no group, which cannot commit offsets or participate in a rebalance

```
enable.auto.commit=true
max.poll.records=5000
session.timeout.ms=45000
```

Produces: `KAFKA_CONSUMER_NO_GROUP_ID`

## Common mistakes

### Leaving enable.auto.commit at its default

**Why it goes wrong.** It commits on a timer, so offsets advance for records the application has not finished processing. A crash then skips them, silently.

**Instead.** Commit manually after processing, or accept at-most-once and say so in the code.

### Raising max.poll.records without raising max.poll.interval.ms

**Why it goes wrong.** More records per poll means longer between polls. Exceed the interval and the broker considers the consumer dead and rebalances, mid-batch, repeatedly.

**Instead.** Size the two together: worst-case per-record time times max.poll.records must fit inside the interval.

### Relying on auto.offset.reset as a policy

**Why it goes wrong.** It only applies when there is no committed offset, so it fires on a brand new group or after retention removed the committed position. latest silently skips a backlog; earliest silently reprocesses everything.

**Instead.** Set it deliberately and monitor for it firing, because when it does something else has already gone wrong.

## Others in Kafka

- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.
- [Kafka Consumer Lag Catch-Up Calculator](https://www.cloudopstoolkit.com/kafka-consumer-lag-calculator.md): Work out how long a Kafka consumer backlog takes to clear, and whether it clears at all.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.
- [Kafka Consumer Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-consumer-assignment-visualizer.md): Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
