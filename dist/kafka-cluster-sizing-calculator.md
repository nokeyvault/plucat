# Kafka Cluster Sizing Calculator

> The traffic no client metric shows. Size a Kafka cluster on network, disk and the replication floor at once, and see which binds.

- Canonical page: https://www.cloudopstoolkit.com/kafka-cluster-sizing-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Sizing from producer throughput alone

**Why it goes wrong.** Replication multiplies write traffic by the replication factor, and every consumer group multiplies read traffic. A cluster carrying 100 MB/s of produce can be moving a gigabyte.

**Instead.** Include replication and consumer fan-out in the network budget.

### Ignoring the page cache

**Why it goes wrong.** Kafka reads from the page cache when consumers are caught up and from disk when they are not. A cluster sized on disk throughput alone looks fine until one consumer falls behind.

**Instead.** Leave most of the machine's memory to the OS, and size disk for the lagging case.

### Planning storage without the replication factor

**Why it goes wrong.** Retention is per partition and per replica. A topic with 1 TB of retention and RF 3 occupies 3 TB across the cluster.

**Instead.** Multiply by RF, then add headroom for a broker being down.

## Others in Kafka

- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.
- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.
- [Kafka Cost Estimator](https://www.cloudopstoolkit.com/kafka-cost-estimator.md): What a Kafka cluster costs a month at rates you supply, split into storage, cross-zone replication and consumer egress.
- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
