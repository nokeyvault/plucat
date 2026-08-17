# Kafka Config to Strimzi

> Half of it belongs elsewhere. Turn a Kafka server.properties into Strimzi resources, splitting the settings the operator owns from the ones you still set.

- Canonical page: https://www.cloudopstoolkit.com/kafka-config-to-strimzi/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Broker config as a Kafka CR

server.properties translated into the Strimzi resource, with what Strimzi manages itself

```
num.partitions=6
min.insync.replicas=2
log.retention.hours=168
```

Produces: `KSTRIMZI_CERTS`

### Settings Strimzi refuses

Listener and storage settings the operator owns, which cannot be set in config

```
listeners=PLAINTEXT://:9092
log.dirs=/var/lib/kafka
num.partitions=12
```

Produces: `undefined`

## Common mistakes

### Setting listeners in the Kafka CR config

**Why it goes wrong.** Strimzi owns listeners, storage and rack. Settings it manages are rejected or overwritten.

**Instead.** Use the CR's own listeners section.

### Expecting the operator to keep your topic settings

**Why it goes wrong.** Topics are separate KafkaTopic resources. Broker defaults do not retroactively change existing topics.

**Instead.** Manage topics as their own resources.

### Migrating certificates by copying files

**Why it goes wrong.** Strimzi generates and rotates its own CA and certificates. Hand-placed files are replaced.

**Instead.** Let the operator manage them, or supply a custom CA the documented way.

## Others in Kafka

- [Kafka .properties to YAML Converter](https://www.cloudopstoolkit.com/kafka-properties-to-yaml.md): Turn a Kafka .properties file into YAML for a ConfigMap or Strimzi, with dotted keys kept flat because Kafka reads them literally.
- [Strimzi Kafka Resource Generator](https://www.cloudopstoolkit.com/strimzi-resource-generator.md): Generate Strimzi Kafka, KafkaTopic and KafkaUser resources. Without the strimzi.io/cluster label the operator ignores them silently.
- [Kafka Connect Worker Config Generator](https://www.cloudopstoolkit.com/kafka-connect-worker-generator.md): Generate a Kafka Connect worker config. Security has to be set three times, or the source and sink tasks fail to connect.
- [Kafka Retention and Unit Converter](https://www.cloudopstoolkit.com/kafka-unit-converter.md): Paste Kafka settings and see each duration and size converted, with the unit that setting actually takes.
- [Kafka Timestamp Converter](https://www.cloudopstoolkit.com/kafka-timestamp-converter.md): Convert Kafka record timestamps, which are milliseconds since the epoch, from whichever unit you have.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
