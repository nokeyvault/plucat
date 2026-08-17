# Kafka Key to Partition Mapper

> Which partition does this key land on?. Work out which Kafka partition a key lands on. murmur2 over the UTF-8 bytes, and why adding partitions breaks ordering for existing keys.

- Canonical page: https://www.cloudopstoolkit.com/kafka-key-partition-mapper/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Adding partitions

Why increasing the partition count breaks per-key ordering for existing keys

```
partitions: 6 -> 12

order-1
order-2
order-3
```

Produces: `KAFKA_PARTITION_RESIZE_BREAKS_ORDER`

### Null keys

Records with no key do not hash, they round-robin, so they have no ordering guarantee

```
partitions: 6

null
null
order-1
```

Produces: `KAFKA_PARTITION_NULL_KEY`

## Common mistakes

### Adding partitions to a keyed topic

**Why it goes wrong.** Partition assignment is hash(key) mod partitions, so changing the count remaps existing keys and breaks per-key ordering permanently for records already written.

**Instead.** Size partitions ahead of growth, or create a new topic and migrate if ordering matters.

### Expecting ordering from null-keyed records

**Why it goes wrong.** Records with no key are distributed round-robin, so there is no ordering guarantee between them at all.

**Instead.** Supply a key for anything whose order matters relative to other records.

### Assuming every client hashes keys the same way

**Why it goes wrong.** The Java client uses murmur2. librdkafka defaults to a CRC32 based partitioner, so the same key can land on a different partition from a different language.

**Instead.** Set the partitioner explicitly where producers in different languages write to one topic.

## Others in Kafka

- [Kafka ksqlDB Query Builder](https://www.cloudopstoolkit.com/ksqldb-query-builder.md): Build a ksqlDB statement with the rules attached to the choices that trigger them.
- [Kafka Partition Count Calculator](https://www.cloudopstoolkit.com/kafka-partition-calculator.md): Choose a partition count from target throughput, per-partition throughput and consumer group size, and see which of the three actually binds.
- [Kafka Partition Reassignment Generator](https://www.cloudopstoolkit.com/kafka-reassignment-json-generator.md): Generate the reassignment JSON and the three commands that go with it, including the throttle.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.
- [Kafka Partition Assignment Visualizer](https://www.cloudopstoolkit.com/kafka-partition-assignment-visualizer.md): See how partition replicas and leadership sit across your brokers, from a reassignment JSON or kafka-topics --describe output.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
