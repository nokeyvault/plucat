# Kafka Disk and Retention Calculator

> retention.bytes is per partition. Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.

- Canonical page: https://www.cloudopstoolkit.com/kafka-storage-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Reading retention.bytes as a topic limit

**Why it goes wrong.** It is per partition. A topic with 12 partitions and retention.bytes of 1 GB holds up to 12 GB per replica.

**Instead.** Multiply by partitions, then by the replication factor.

### Sizing disks to the retention figure

**Why it goes wrong.** Compaction, segment rolling and a broker being down all need headroom, and a full disk takes the broker offline hard.

**Instead.** Leave substantial free space. Kafka does not degrade gracefully on a full disk.

### Ignoring compression when estimating

**Why it goes wrong.** Retention limits apply to the stored, compressed bytes, so the number of records held depends on how well the data compresses.

**Instead.** Measure the ratio on real data rather than assuming.

## Others in Kafka

- [Kafka Cluster Sizing Calculator](https://www.cloudopstoolkit.com/kafka-cluster-sizing-calculator.md): Size a Kafka cluster on network, disk and the replication floor at once, and see which binds.
- [Kafka Segment and Index Sizing](https://www.cloudopstoolkit.com/kafka-segment-size-calculator.md): Work out when a Kafka segment actually rolls, and why retention.ms is a lower bound rather than a promise about deletion.
- [Kafka Cost Estimator](https://www.cloudopstoolkit.com/kafka-cost-estimator.md): What a Kafka cluster costs a month at rates you supply, split into storage, cross-zone replication and consumer egress.
- [Kafka Retention and Unit Converter](https://www.cloudopstoolkit.com/kafka-unit-converter.md): Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.
- [Kafka Topic Config Generator](https://www.cloudopstoolkit.com/kafka-topic-config-generator.md): Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
