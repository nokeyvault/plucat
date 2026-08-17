# Kafka Broker and KRaft Config Generator

> The internal topics that break a one-broker cluster. Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.

- Canonical page: https://www.cloudopstoolkit.com/kafka-broker-config-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Running one broker with default internal topic settings

**Why it goes wrong.** __consumer_offsets and the transaction log default to a replication factor of three. On a single broker they cannot be created and consumers fail with a confusing error.

**Instead.** Set offsets.topic.replication.factor and transaction.state.log.replication.factor to 1 for a single-broker setup.

### Setting min.insync.replicas equal to the replication factor

**Why it goes wrong.** One broker restarting then stops all acks=all writes. There is no headroom for routine maintenance.

**Instead.** min.isr = RF - 1.

### Leaving auto.create.topics.enable on

**Why it goes wrong.** A typo in a topic name silently creates a topic with default partitions and replication, which then looks like data loss.

**Instead.** Turn it off outside development.

## Others in Kafka

- [Kafka ZooKeeper to KRaft Config Converter](https://www.cloudopstoolkit.com/zookeeper-to-kraft-converter.md): Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.
- [Kafka Docker Compose Generator (KRaft)](https://www.cloudopstoolkit.com/kafka-docker-compose-generator.md): A Kafka KRaft Docker Compose file with the dual-listener setup that makes brokers reachable from inside the network and from your host.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
