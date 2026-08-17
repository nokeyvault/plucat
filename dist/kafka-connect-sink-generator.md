# Kafka Connect Sink Connector Generator

> A dead letter queue with no context headers is a pile of records. Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.

- Canonical page: https://www.cloudopstoolkit.com/kafka-connect-sink-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Enabling a dead letter queue without the context headers

**Why it goes wrong.** errors.deadletterqueue.context.headers.enable defaults to false, so failed records arrive with no indication of what failed or why. The queue becomes a pile of records nobody can act on.

**Instead.** Turn the context headers on. They carry the topic, partition, offset and the exception.

### Setting errors.tolerance to all with no dead letter queue

**Why it goes wrong.** Bad records are dropped silently. This is data loss configured on purpose and usually by accident.

**Instead.** Pair tolerance with a dead letter queue, always.

### Setting tasks.max above the topic's partition count

**Why it goes wrong.** A sink cannot use more tasks than there are partitions, so the extra tasks idle and the number misleads whoever reads it.

**Instead.** Match tasks.max to partitions.

## Others in Kafka

- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect Worker Config Generator](https://www.cloudopstoolkit.com/kafka-connect-worker-generator.md): Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
