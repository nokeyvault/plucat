# Kafka client.properties Generator

> The file every CLI tool asks for. Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.

- Canonical page: https://www.cloudopstoolkit.com/kafka-client-properties-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Putting the password directly in the properties file

**Why it goes wrong.** It lands in the file, in process listings, in container inspection and in any log that records configuration.

**Instead.** Use a config provider, or a JAAS file with restricted permissions.

### Using SASL_PLAINTEXT with the PLAIN mechanism

**Why it goes wrong.** SASL/PLAIN sends the password essentially in the clear. Without TLS it is readable on the wire.

**Instead.** SASL_SSL, or SCRAM which never transmits the password itself.

### Reusing a broker properties file for a client

**Why it goes wrong.** Broker and client settings look similar and are different files with different keys. A client reading a broker config silently ignores most of it.

**Instead.** Generate the client file separately.

## Others in Kafka

- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka CLI Command Builder](https://www.cloudopstoolkit.com/kcat-command-builder.md): Build the exact kcat, kafka-topics.sh or kafka-consumer-groups.sh command. kcat is librdkafka, so the property names are not Kafka's.
- [Kafka SASL JAAS Generator](https://www.cloudopstoolkit.com/kafka-sasl-jaas-generator.md): The same Kafka SASL login module written four ways: client properties, a JAAS file, a broker KafkaServer stanza and Kubernetes.
- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
