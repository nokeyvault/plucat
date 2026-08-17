# Kafka Consumer Lag Catch-Up Calculator

> Whether it ever clears, not just when. Work out how long a Kafka consumer backlog takes to clear, and whether it clears at all.

- Canonical page: https://www.cloudopstoolkit.com/kafka-consumer-lag-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Reading lag as a duration

**Why it goes wrong.** Lag is a count of records. Whether it is a second or an hour depends on the consume rate, which the number does not carry.

**Instead.** Divide by the consumption rate. That gives time to drain, which is the useful figure.

### Alerting on a lag threshold

**Why it goes wrong.** A constant lag of 10,000 on a fast topic is healthy. A lag of 100 that never clears is not. The absolute number says little.

**Instead.** Alert on the trend and on time-to-drain, not the raw count.

### Ignoring whether the lag ever clears

**Why it goes wrong.** Lag that grows during peak and drains overnight is capacity working as designed. Lag that never returns to zero means the consumer is permanently slower than the producer.

**Instead.** Check the shape over a full cycle before adding consumers.

## Others in Kafka

- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.
- [Kafka Consumer Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-consumer-assignment-visualizer.md): Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.
- [Kafka Consumer Config Linter](https://www.cloudopstoolkit.com/kafka-consumer-config-linter.md): Check a Kafka consumer config for the rebalance and offset problems: auto-commit losing records, and max.poll.interval.ms timing out.
- [Kafka CLI Command Builder](https://www.cloudopstoolkit.com/kcat-command-builder.md): Build the exact kcat, kafka-topics.sh or kafka-consumer-groups.sh command. kcat is librdkafka, so the property names are not Kafka's.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
