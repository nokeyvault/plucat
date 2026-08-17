# Kafka Connect Worker Config Generator

> Security three times, or the tasks fail. Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.

- Canonical page: https://www.cloudopstoolkit.com/kafka-connect-worker-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Configuring security once

**Why it goes wrong.** A worker needs it three times: for the worker's own client, with a producer. prefix for sink tasks, and with a consumer. prefix for source tasks. Missing any one leaves those tasks failing to connect.

**Instead.** Set all three prefixes.

### Running distributed mode with a unique group.id per worker

**Why it goes wrong.** Workers with different group ids form separate one-node clusters that silently do not share connectors.

**Instead.** The group.id must be identical across the workers in a cluster, and distinct from any consumer group.

### Using a replication factor of 1 for the internal topics

**Why it goes wrong.** config.storage, offset.storage and status.storage hold the cluster's entire state. Losing them loses every connector configuration.

**Instead.** Set them to at least 3 in production, and remember config.storage must have exactly one partition.

## Others in Kafka

- [Kafka Connect Pipeline Visualizer](https://www.cloudopstoolkit.com/kafka-connect-pipeline-visualizer.md): See a Kafka Connect pipeline in execution order, which is the transforms list rather than the order the properties appear in the file.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka Connect Config Validator](https://www.cloudopstoolkit.com/kafka-connect-config-validator.md): Check a Kafka Connect config for what Connect accepts and you did not mean, like a Filter with no predicate dropping every record.
- [Kafka Config to Strimzi](https://www.cloudopstoolkit.com/kafka-config-to-strimzi.md): Turn a Kafka server.properties into Strimzi resources, splitting the settings the operator owns from the ones you still set.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
