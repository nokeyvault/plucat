# Kafka Rebalance Duration Estimator

> What a rolling restart really costs. How long a consumer group rebalance takes, split into detecting the departure, waiting for the slowest member to poll, and assigning.

- Canonical page: https://www.cloudopstoolkit.com/kafka-rebalance-time-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Restarting brokers faster than the cluster recovers

**Why it goes wrong.** Each restart leaves partitions under-replicated until the replica catches up. Restarting the next broker before then can drop below min.insync.replicas and stop writes.

**Instead.** Wait for UnderReplicatedPartitions to return to zero between brokers.

### Ignoring controlled shutdown

**Why it goes wrong.** Without it, leadership fails over reactively and clients see errors. With it, leadership moves before the broker stops.

**Instead.** Leave controlled.shutdown.enable on and allow time for it.

### Estimating from broker count alone

**Why it goes wrong.** The cost is dominated by the data each broker must re-replicate, which depends on partition count and retention, not on how many brokers there are.

**Instead.** Estimate from bytes to move and the replication throughput available.

## Others in Kafka

- [Kafka Consumer Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-consumer-assignment-visualizer.md): Which partitions each consumer would get, under RangeAssignor, RoundRobinAssignor and CooperativeStickyAssignor, computed with Kafka's real algorithms.
- [Kafka Partition Reassignment Generator](https://www.cloudopstoolkit.com/kafka-reassignment-json-generator.md): Generate the reassignment JSON and the three commands that go with it, including the throttle.
- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.
- [Kafka Partition Count Calculator](https://www.cloudopstoolkit.com/kafka-partition-calculator.md): Choose a partition count from target throughput, per-partition throughput and consumer group size, and see which of the three actually binds.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
