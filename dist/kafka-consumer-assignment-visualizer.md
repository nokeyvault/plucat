# Kafka Consumer Assignment Visualizer

> The three assignors disagree. Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.

- Canonical page: https://www.cloudopstoolkit.com/kafka-consumer-assignment-visualizer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### More consumers than partitions

Consumers that will sit idle, because a partition goes to exactly one member and the topic has six

```
consumer-1
consumer-2
consumer-3
consumer-4
consumer-5
consumer-6
consumer-7
consumer-8
```

Produces: `KGASSIGN_IDLE`

### An even assignment

Three consumers over six partitions, which is what range and roundrobin agree on

```
consumer-1
consumer-2
consumer-3
```

Produces: `undefined`

## Common mistakes

### Running more consumers than partitions

**Why it goes wrong.** A partition goes to exactly one consumer in a group, so the extras idle and add rebalance cost.

**Instead.** Scale consumers up to the partition count, no further.

### Assuming assignors agree

**Why it goes wrong.** range, roundrobin, sticky and cooperative-sticky produce different assignments, and range in particular skews across multiple topics.

**Instead.** Set partition.assignment.strategy deliberately.

### Ignoring the rebalance protocol

**Why it goes wrong.** The eager protocol stops every consumer on any membership change. Cooperative only moves the partitions that need moving.

**Instead.** Use cooperative-sticky unless something prevents it.

## Others in Kafka

- [Kafka Rebalance Duration Estimator](https://www.cloudopstoolkit.com/kafka-rebalance-time-calculator.md): How long a consumer group rebalance takes, split into detecting the departure, waiting for the slowest member to poll, and assigning.
- [Kafka Partition Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-partition-assignment-visualizer.md): See how partition replicas and leadership sit across your brokers, from a reassignment JSON or kafka-topics --describe output.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.
- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
