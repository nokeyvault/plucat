# Kafka .properties to YAML Converter

> Dotted keys stay flat. Turn a Kafka .properties file into YAML for a ConfigMap or Strimzi, with dotted keys kept flat because Kafka reads them literally.

- Canonical page: https://www.cloudopstoolkit.com/kafka-properties-to-yaml/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A JAAS line

A value containing quotes and a semicolon, which YAML must quote to survive

```
bootstrap.servers=broker:9092
security.protocol=SASL_SSL
sasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username="a" password="b";
```

Produces: `KAFKA_YAML_QUOTED`

### Plain settings

Dotted keys kept flat, because Kafka reads them as literal strings rather than nested

```
num.partitions=6
default.replication.factor=3
min.insync.replicas=2
```

Produces: `undefined`

## Common mistakes

### Nesting dotted keys in YAML

**Why it goes wrong.** Kafka reads bootstrap.servers as one literal key. Nesting it under bootstrap: servers: produces a key Kafka never looks up.

**Instead.** Keep the keys flat and quoted.

### Leaving a JAAS value unquoted

**Why it goes wrong.** It contains spaces, quotes and a semicolon, all of which change meaning in YAML.

**Instead.** Quote the whole value, and escape the inner quotes.

### Putting a password in a ConfigMap

**Why it goes wrong.** Anyone with get on the namespace reads it, and it appears in describe output.

**Instead.** Use a Secret and reference it, or a config provider that resolves at startup.

## Others in Kafka

- [Kafka Config to Strimzi](https://www.cloudopstoolkit.com/kafka-config-to-strimzi.md): Turn a Kafka server.properties into Strimzi resources, splitting the settings the operator owns from the ones you still set.
- [Kafka ZooKeeper to KRaft Config Converter](https://www.cloudopstoolkit.com/zookeeper-to-kraft-converter.md): Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.
- [Strimzi Kafka Resource Generator](https://www.cloudopstoolkit.com/strimzi-resource-generator.md): Generate Strimzi Kafka, KafkaTopic and KafkaUser resources. Without the strimzi.io/cluster label the operator ignores them silently.
- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
