# Kafka Streams Internal Topic Predictor

> Create them before Streams does. Predict the changelog and repartition topics a Kafka Streams application will create, from its application.

- Canonical page: https://www.cloudopstoolkit.com/kafka-streams-topic-predictor/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Internal topics

The changelog and repartition topics a Streams application creates on the cluster

```
order-totals
KSTREAM-AGGREGATE-STATE-STORE-0000000003
```

Produces: `KSTREAMS_TOPIC_COMPACT`

### A repartition

A key-changing operation before an aggregation, and the topic it forces

```
KSTREAM-KEY-SELECT-0000000002-repartition
```

Produces: `undefined`

## Common mistakes

### Assuming internal topics are cleaned up

**Why it goes wrong.** Changelog and repartition topics survive the application. Deleting the app leaves them on the cluster with their retention.

**Instead.** Run the application reset tool, then delete the internal topics deliberately.

### Ignoring changelog retention

**Why it goes wrong.** A changelog is compacted, so it keeps the latest value per key forever. On a large keyspace that is real and permanent disk.

**Instead.** Size for it, and set a retention where the store is a windowed one.

### Changing the application id casually

**Why it goes wrong.** It is part of every internal topic name, so changing it orphans the old topics and rebuilds every store from scratch.

**Instead.** Treat it as permanent.

## Others in Kafka

- [Kafka Streams Topology Viewer](https://www.cloudopstoolkit.com/kafka-streams-topology-viewer.md): Paste Kafka Streams topology.describe() output and see its shape. The number that matters is the sub-topology count, not the nodes.
- [Kafka CLI Command Builder](https://www.cloudopstoolkit.com/kcat-command-builder.md): Build the exact kcat, kafka-topics.sh or kafka-consumer-groups.sh command. kcat is librdkafka, so the property names are not Kafka's.
- [Kafka Streams Config Generator](https://www.cloudopstoolkit.com/kafka-streams-config-generator.md): Generate a Kafka Streams config. application.id is the group id, the internal topic prefix and the state directory all at once.
- [Kafka Topic Name Validator](https://www.cloudopstoolkit.com/kafka-topic-name-validator.md): Check Kafka topic names for the offending character, the 249 limit, and the dot-versus-underscore collision that breaks JMX metrics.
- [Kafka Topic Config Generator](https://www.cloudopstoolkit.com/kafka-topic-config-generator.md): Generate Kafka topic config. min.insync.replicas is the setting that provides durability; the replication factor alone does not.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
