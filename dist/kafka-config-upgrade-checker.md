# Kafka Config Upgrade Checker

> What breaks when you upgrade Kafka. Pick the Kafka version you run and the one you are moving to, and see which settings are removed, renamed or change their default.

- Canonical page: https://www.cloudopstoolkit.com/kafka-config-upgrade-checker/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Upgrading brokers and clients at the same time

**Why it goes wrong.** The documented order is brokers first, then inter.broker.protocol.version, then clients. Doing it together turns one rollback into two.

**Instead.** Follow the documented sequence and pause between steps.

### Leaving inter.broker.protocol.version pinned after the upgrade

**Why it goes wrong.** The cluster runs on the old protocol indefinitely and none of the new features work, which then looks like the upgrade failed.

**Instead.** Raise it as a separate deliberate step once every broker is on the new version.

### Assuming a removed setting fails loudly

**Why it goes wrong.** Some removed settings are ignored rather than rejected, so the broker starts and behaves differently from the config you wrote.

**Instead.** Check for removals against the target version before the upgrade.

## Others in Kafka

- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.
- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.
- [Kafka ZooKeeper to KRaft Config Converter](https://www.cloudopstoolkit.com/zookeeper-to-kraft-converter.md): Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.
- [Kafka Docker Compose Generator (KRaft)](https://www.cloudopstoolkit.com/kafka-docker-compose-generator.md): A Kafka KRaft Docker Compose file with the dual-listener setup that makes brokers reachable from inside the network and from your host.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
