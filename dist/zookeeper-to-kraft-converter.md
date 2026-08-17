# Kafka ZooKeeper to KRaft Config Converter

> The authorizer class nobody changes. Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.

- Canonical page: https://www.cloudopstoolkit.com/zookeeper-to-kraft-converter/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A ZooKeeper broker config

What converts, what has no KRaft equivalent, and why this is a migration not a conversion

```
zookeeper.connect=zk:2181
broker.id=1
log.dirs=/var/lib/kafka
```

Produces: `KMIG_NO_EQUIVALENT`

### Controller quorum

The settings a KRaft cluster needs that a ZooKeeper one never had

```
broker.id=1
log.dirs=/var/lib/kafka
num.partitions=6
```

Produces: `undefined`

## Common mistakes

### Treating the config conversion as the migration

**Why it goes wrong.** Converting settings is the easy part. The metadata itself has to move, which is a documented multi-step procedure with a dual-write phase.

**Instead.** Follow the migration procedure. This page only shows the config side.

### Forgetting to format the storage directory

**Why it goes wrong.** KRaft needs kafka-storage.sh format with a cluster id before the first start, which ZooKeeper never required.

**Instead.** Format before starting, and keep the cluster id.

### Assuming every setting has an equivalent

**Why it goes wrong.** Several ZooKeeper-era settings have no KRaft counterpart and are simply gone.

**Instead.** Read the ones flagged as having no equivalent rather than translating them.

## Others in Kafka

- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.
- [Kafka .properties to YAML Converter](https://www.cloudopstoolkit.com/kafka-properties-to-yaml.md): Turn a Kafka .properties file into YAML for a ConfigMap or Strimzi, with dotted keys kept flat because Kafka reads them literally.
- [Kafka Docker Compose Generator (KRaft)](https://www.cloudopstoolkit.com/kafka-docker-compose-generator.md): A Kafka KRaft Docker Compose file with the dual-listener setup that makes brokers reachable from inside the network and from your host.
- [Kafka Config Upgrade Checker](https://www.cloudopstoolkit.com/kafka-config-upgrade-checker.md): Pick the Kafka version you run and the one you are moving to, and see which settings are removed, renamed or change their default.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
