# Kafka Partition Assignment Visualizer

> Leadership is the load, not replicas. See how partition replicas and leadership sit across your brokers, from a reassignment JSON or kafka-topics --describe output.

- Canonical page: https://www.cloudopstoolkit.com/kafka-partition-assignment-visualizer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Leader skew and shrunk ISR

Every leader on one broker, plus a partition below its replication factor

```
Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2
Topic: orders	Partition: 1	Leader: 1	Replicas: 1,2	Isr: 1
```

Produces: `KASSIGN_LEADER_SKEW`

### A healthy topic

Leaders spread and every ISR full, for comparison

```
Topic: orders	Partition: 0	Leader: 1	Replicas: 1,2,3	Isr: 1,2,3
Topic: orders	Partition: 1	Leader: 2	Replicas: 2,3,1	Isr: 2,3,1
Topic: orders	Partition: 2	Leader: 3	Replicas: 3,1,2	Isr: 3,1,2
```

Produces: `undefined`

## Common mistakes

### Leaving every leader on one broker

**Why it goes wrong.** Leaders take all the client traffic. Concentrated leaders mean one broker saturated and the rest idle.

**Instead.** Run the preferred leader election, and check auto.leader.rebalance.enable.

### Ignoring a shrunk ISR

**Why it goes wrong.** A partition with fewer in-sync replicas than min.insync.replicas rejects acks=all writes, and the producer error names the topic rather than the cause.

**Instead.** Alert on UnderMinIsrPartitionCount.

### Assigning replicas without rack awareness

**Why it goes wrong.** Without broker.rack, replicas can land in one failure domain and a single rack loss takes the partition offline.

**Instead.** Set broker.rack and reassign.

## Others in Kafka

- [Kafka Consumer Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-consumer-assignment-visualizer.md): Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.
- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.
- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.
- [Kafka Partition Reassignment Generator](https://www.cloudopstoolkit.com/kafka-reassignment-json-generator.md): Generate the reassignment JSON and the three commands that go with it, including the throttle.
- [Kafka Partition Count Calculator](https://www.cloudopstoolkit.com/kafka-partition-calculator.md): Choose a partition count from target throughput, per-partition throughput and consumer group size, and see which of the three actually binds.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
