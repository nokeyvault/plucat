# Kafka Cost Estimator

> Your rates, so nothing goes stale. What a Kafka cluster costs a month at rates you supply, split into storage, cross-zone replication and consumer egress.

- Canonical page: https://www.cloudopstoolkit.com/kafka-cost-estimator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Estimating from produce volume alone

**Why it goes wrong.** Replication multiplies stored bytes by the replication factor and consumer fan-out multiplies egress. Both dwarf the raw produce figure.

**Instead.** Include RF for storage and the consumer group count for network.

### Forgetting cross-AZ traffic

**Why it goes wrong.** On most clouds replication and consumption across availability zones is billed per gigabyte, and for a busy cluster it can exceed the instance cost.

**Instead.** Model it explicitly, and consider rack awareness with follower fetching.

### Using a bundled price table

**Why it goes wrong.** Rates differ by region, commitment and negotiated discount, and any table shipped in a tool is stale within months.

**Instead.** Enter your own rates. That is why this page asks for them.

## Others in Kafka

- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka Disk and Retention Calculator](https://www.cloudopstoolkit.com/kafka-storage-calculator.md): Work out the disk a Kafka topic needs from its throughput, retention and replication factor, and the retention.
- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.
- [Kafka Cluster Sizing Calculator](https://www.cloudopstoolkit.com/kafka-cluster-sizing-calculator.md): Size a Kafka cluster on network, disk and the replication floor at once, and see which binds.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
