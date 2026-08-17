# Kafka Partition Count Calculator

> The number you can never reduce. Choose a partition count from target throughput, per-partition throughput and consumer group size, and see which of the three actually binds.

- Canonical page: https://www.cloudopstoolkit.com/kafka-partition-calculator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Choosing a partition count you can grow into later

**Why it goes wrong.** Partitions can be added and never removed, and adding them breaks per-key ordering for existing keys permanently.

**Instead.** Size for expected growth up front. Over-provisioning slightly is far cheaper than resharding.

### Adding partitions to fix consumer lag

**Why it goes wrong.** It only helps if the consumers are already at the partition count and the lag is even. If lag is concentrated on a few keys, more partitions changes nothing.

**Instead.** Check per-partition lag first.

### Ignoring the per-broker partition ceiling

**Why it goes wrong.** Each partition costs file handles, memory and controller work. Tens of thousands per broker degrades recovery time badly.

**Instead.** Keep the total in mind, not only the per-topic number.

## Others in Kafka

- [Kafka Key to Partition Mapper](https://www.cloudopstoolkit.com/kafka-key-partition-mapper.md): Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.
- [Kafka Partition Reassignment Generator](https://www.cloudopstoolkit.com/kafka-reassignment-json-generator.md): Generate the reassignment JSON and the three commands that go with it, including the throttle.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.
- [Kafka Partition Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-partition-assignment-visualizer.md): See how partition replicas and leadership sit across your brokers, from a reassignment JSON or kafka-topics --describe output.
- [Kafka ksqlDB Query Builder](https://www.cloudopstoolkit.com/ksqldb-query-builder.md): Build a ksqlDB statement with the rules attached to the choices that trigger them.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
