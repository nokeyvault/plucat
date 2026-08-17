# Kafka Default Config Reference

> What moved under a config you never edited. Every Kafka default for a release you choose, filterable by name and importance, or narrowed to just the defaults that changed from the previous release.

- Canonical page: https://www.cloudopstoolkit.com/kafka-default-config-reference/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Reading a default without checking the version

**Why it goes wrong.** Defaults move between releases, and a setting you never edited can change behaviour on upgrade. That is the most common source of surprise after an upgrade.

**Instead.** Select your version. The whole dataset is versioned for this reason.

### Assuming an unset config equals the documented default

**Why it goes wrong.** A broker command line argument or a dynamic config can override it while the file says nothing.

**Instead.** Check kafka-configs --describe for what is actually in effect.

### Copying a default into your config file to be explicit

**Why it goes wrong.** It pins the value across future upgrades, so an improved default never reaches you and the pin is invisible in review.

**Instead.** Leave defaults unset unless you are deliberately overriding them.

## Others in Kafka

- [Kafka Config Explorer by Version](https://www.cloudopstoolkit.com/kafka-config-explorer.md): Look up a Kafka setting in a specific release: type, default, valid values and update mode, because defaults move between versions.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.
- [Kafka Producer Config Linter](https://www.cloudopstoolkit.com/kafka-producer-config-linter.md): Check a Kafka producer config for the settings that lose records: acks=1, idempotence without acks=all, and silent batch reordering.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka mTLS Config Generator](https://www.cloudopstoolkit.com/kafka-mtls-config-generator.md): Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
