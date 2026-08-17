# Kafka Connect Pipeline Visualizer

> The order things really run in. See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.

- Canonical page: https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Debezium with an SMT

The connector, its transform chain and where records go

```
{"name":"pg-source","config":{"connector.class":"io.debezium.connector.postgresql.PostgresConnector","tasks.max":"1","transforms":"unwrap","transforms.unwrap.type":"io.debezium.transforms.ExtractNewRecordState"}}
```

Produces: `KCP002`

### A sink with a dead letter queue

Where failed records go, and the settings that decide whether they are kept at all

```
{"name":"s3-sink","config":{"connector.class":"io.confluent.connect.s3.S3SinkConnector","tasks.max":"4","topics":"orders","errors.tolerance":"all","errors.deadletterqueue.topic.name":"dlq"}}
```

Produces: `undefined`

## Common mistakes

### Setting tasks.max higher than the source can split

**Why it goes wrong.** A JDBC source with one table produces one task no matter what tasks.max says. The extra capacity is not used and the number is misleading.

**Instead.** Match tasks.max to the real parallelism: partitions for a sink, tables or partitions for a source.

### Chaining transforms without checking order

**Why it goes wrong.** SMTs apply in the order named in the transforms list, and an ExtractNewRecordState after a field-level transform operates on a different record shape than expected.

**Instead.** Name them in the order they should run, and test with a real record.

### Running a converter that does not match the data

**Why it goes wrong.** A JsonConverter reading Avro produces a deserialization error on every record, and the connector fails fast rather than skipping.

**Instead.** Match key and value converters to what is actually on the topic, which are separate settings.

## Others in Kafka

- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.
- [Kafka Connect SMT Predicate Tester](https://www.cloudopstoolkit.com/kafka-smt-predicate-tester.md): Describe a record, paste your predicate config, and get told which transforms actually run.
- [Kafka Connect Worker Config Generator](https://www.cloudopstoolkit.com/kafka-connect-worker-generator.md): Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
