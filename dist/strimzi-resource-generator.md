# Strimzi Kafka Resource Generator

> Without the cluster label, nothing happens. Generate Strimzi Kafka, KafkaTopic and KafkaUser resources. Without the strimzi.io/cluster label the operator ignores them silently.

- Canonical page: https://www.cloudopstoolkit.com/strimzi-resource-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Omitting the cluster label on a KafkaTopic or KafkaUser

**Why it goes wrong.** Without strimzi.io/cluster the operator does not associate the resource with a cluster and simply ignores it. Nothing happens and nothing is logged as an error.

**Instead.** Set the label on every KafkaTopic and KafkaUser.

### Setting broker config the operator manages

**Why it goes wrong.** Listeners, storage, rack and several others are owned by the operator. Values set in config are rejected or overwritten.

**Instead.** Use the CR's own sections for those.

### Editing topics with kafka-topics instead of the CR

**Why it goes wrong.** The topic operator reconciles from the KafkaTopic resource, so a manual change is reverted on the next reconcile.

**Instead.** Change the CR. It is the source of truth once the operator is running.

## Others in Kafka

- [Kafka .properties to YAML Converter](https://www.cloudopstoolkit.com/kafka-properties-to-yaml.md): Turn a Kafka .properties file into YAML for a ConfigMap or Strimzi, with dotted keys kept flat because Kafka reads them literally.
- [Kafka Config to Strimzi](https://www.cloudopstoolkit.com/kafka-config-to-strimzi.md): Turn a Kafka server.properties into Strimzi resources, splitting the settings the operator owns from the ones you still set.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
