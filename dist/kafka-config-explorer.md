# Kafka Config Explorer by Version

> The answer depends on the release. Look up a Kafka setting in a specific release: type, default, valid values and update mode, because defaults move between versions.

- Canonical page: https://www.cloudopstoolkit.com/kafka-config-explorer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Reading a default from the current documentation for an older cluster

**Why it goes wrong.** Defaults change between releases, sometimes significantly. message.format.version, the compression default and several timeouts have all moved.

**Instead.** Select the version you actually run. That is the whole point of the version selector.

### Assuming a setting exists in every version

**Why it goes wrong.** Settings are added and removed. Anything ZooKeeper-related is simply gone in 4.0, which is KRaft only.

**Instead.** Check the since and removed information rather than assuming.

### Confusing a broker setting with a topic override

**Why it goes wrong.** Many settings exist at both levels with different names, such as log.retention.ms and retention.ms. The topic value wins and the broker value looks ignored.

**Instead.** Check which level you are setting, and note that a topic override survives a broker change.

## Others in Kafka

- [Kafka Default Config Reference](https://www.cloudopstoolkit.com/kafka-default-config-reference.md): Every Kafka default for a release you choose, filterable by name and importance, or narrowed to just the defaults that changed from the previous release.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka mTLS Config Generator](https://www.cloudopstoolkit.com/kafka-mtls-config-generator.md): Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
