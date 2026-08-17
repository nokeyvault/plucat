# Kafka Connect Config Validator

> The mistakes that raise no error. Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.

- Canonical page: https://www.cloudopstoolkit.com/kafka-connect-config-validator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### More tasks than partitions

tasks.max above the topic's partition count, so the extra tasks do nothing

```
{"connector.class":"io.confluent.connect.jdbc.JdbcSinkConnector","tasks.max":"12","topics":"orders"}
```

Produces: `KCONN_TASKS_OVER_PARTITIONS`

### A source connector

The settings a source needs, and the ones only a sink uses

```
{"name":"pg-source","connector.class":"io.debezium.connector.postgresql.PostgresConnector","tasks.max":"1","database.hostname":"pg"}
```

Produces: `undefined`

## Common mistakes

### Setting tasks.max above the available parallelism

**Why it goes wrong.** A sink cannot use more tasks than the topic has partitions, and a source is limited by what it can split.

**Instead.** Match tasks.max to partitions for a sink.

### Omitting the name field

**Why it goes wrong.** A connector posted without a name is rejected, and the error is about the request body rather than the field.

**Instead.** Include name at the top level, outside config, when posting to the REST API.

### Leaving errors.tolerance at none

**Why it goes wrong.** One bad record stops the connector entirely, which for a stream of mixed data is an outage.

**Instead.** Set errors.tolerance: all with a dead letter queue, so bad records are kept rather than dropped.

## Others in Kafka

- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.
- [Kafka Connect SMT Predicate Tester](https://www.cloudopstoolkit.com/kafka-smt-predicate-tester.md): Describe a record, paste your predicate config, and get told which transforms actually run.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
