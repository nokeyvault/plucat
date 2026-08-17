# Kafka MirrorMaker 2 Config Generator

> It renames every topic by default. Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.

- Canonical page: https://www.cloudopstoolkit.com/mirrormaker2-config-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Not expecting topics to be renamed

**Why it goes wrong.** The default replication policy prefixes every topic with the source cluster alias, so orders becomes primary.orders on the target. Consumers pointed at the old name find nothing.

**Instead.** Either expect the prefix or set a custom replication policy, knowing that an identity policy makes loops possible.

### Enabling bidirectional replication with the identity policy

**Why it goes wrong.** Without the prefix there is nothing to stop a record replicating back and forth indefinitely.

**Instead.** Keep the default policy for active-active, or implement loop prevention deliberately.

### Assuming offsets translate automatically

**Why it goes wrong.** Offset translation needs the checkpoint connector enabled and the consumer to use the translation, otherwise a failover starts from the wrong position.

**Instead.** Enable checkpoints and use RemoteClusterUtils, or accept reprocessing.

## Others in Kafka

- [Kafka Cluster Sizing Calculator](https://www.cloudopstoolkit.com/kafka-cluster-sizing-calculator.md): Size a Kafka cluster on network, disk and the replication floor at once, and see which binds.
- [Kafka Cost Estimator](https://www.cloudopstoolkit.com/kafka-cost-estimator.md): What a Kafka cluster costs a month at rates you supply, split into storage, cross-zone replication and consumer egress.
- [Kafka Replication Safety Checker](https://www.cloudopstoolkit.com/kafka-replication-safety-checker.md): Work out exactly how many broker failures a topic survives before writes are refused and before an acknowledged write is lost, from replication.
- [Kafka mTLS Config Generator](https://www.cloudopstoolkit.com/kafka-mtls-config-generator.md): Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.
- [Kafka Schema Registry Config Generator](https://www.cloudopstoolkit.com/schema-registry-config-generator.md): Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
