# Kafka Streams Topology Viewer

> Count the repartitions. Paste Kafka Streams topology.describe() output and see its shape. The number that matters is the sub-topology count, not the nodes.

- Canonical page: https://www.cloudopstoolkit.com/kafka-streams-topology-viewer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A filter topology

Sub-topologies, sources and sinks read out of describe() output

```
Topologies:
   Sub-topology: 0
    Source: KSTREAM-SOURCE-0000000000 (topics: [input])
      --> KSTREAM-FILTER-0000000001
    Processor: KSTREAM-FILTER-0000000001 (stores: [])
      --> KSTREAM-SINK-0000000002
      <-- KSTREAM-SOURCE-0000000000
    Sink: KSTREAM-SINK-0000000002 (topic: output)
      <-- KSTREAM-FILTER-0000000001
```

Produces: `KST002`

### A stateful topology

An aggregation, its state store, and the changelog topic it creates on the cluster

```
Topologies:
   Sub-topology: 0
    Source: KSTREAM-SOURCE-0000000000 (topics: [orders])
      --> KSTREAM-AGGREGATE-0000000001
    Processor: KSTREAM-AGGREGATE-0000000001 (stores: [order-totals])
      <-- KSTREAM-SOURCE-0000000000
```

Produces: `undefined`

## Common mistakes

### Assuming sub-topologies share a thread

**Why it goes wrong.** Each sub-topology is scheduled independently, and tasks are assigned per sub-topology. A repartition splits one topology into two that no longer share state or ordering.

**Instead.** Read the sub-topology boundaries as the real parallelism unit.

### Ignoring the repartition topics

**Why it goes wrong.** Any key-changing operation followed by an aggregation creates an internal repartition topic, which is real network traffic, real disk and real retention on the cluster.

**Instead.** Check what the topology creates before deploying it. The topic predictor on this site lists them.

### Treating a state store as ephemeral

**Why it goes wrong.** Stores are backed by changelog topics that are compacted and kept forever by default. Deleting the application without cleanup leaves them on the cluster.

**Instead.** Run the reset tool, and delete the internal topics deliberately.

## Others in Kafka

- [Kafka Streams Internal Topic Predictor](https://www.cloudopstoolkit.com/kafka-streams-topic-predictor.md): Predict the changelog and repartition topics a Kafka Streams application will create, from its application.
- [Kafka Streams Config Generator](https://www.cloudopstoolkit.com/kafka-streams-config-generator.md): Generate a Kafka Streams config. application.id is the group id, the internal topic prefix and the state directory all at once.
- [Kafka Record Header Viewer](https://www.cloudopstoolkit.com/kafka-record-header-viewer.md): Decode Kafka record headers and see what each costs on the wire, including the varint lengths the broker writes.
- [Kafka ACL Permission Matrix Viewer](https://www.cloudopstoolkit.com/kafka-acl-viewer.md): Turn kafka-acls output into a principal-by-resource matrix, with denials kept separate because a DENY beats every ALLOW.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
