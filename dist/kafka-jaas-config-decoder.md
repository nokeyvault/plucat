# Kafka JAAS Config Decoder

> The line that stops SASL working. Decode a Kafka sasl.jaas.config value without printing the password back, and find the missing semicolon that stops SASL working.

- Canonical page: https://www.cloudopstoolkit.com/kafka-jaas-config-decoder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A password in the JAAS string

The credential that ends up in every config file and process listing

```
org.apache.kafka.common.security.plain.PlainLoginModule required username="admin" password="admin-secret";
```

Produces: `KAFKA_JAAS_LITERAL_SECRET`

### A module with no password

A JAAS line that will fail to authenticate, and why the error is unhelpful

```
org.apache.kafka.common.security.scram.ScramLoginModule required username="app";
```

Produces: `KAFKA_JAAS_NO_PASSWORD`

## Common mistakes

### Putting the password inline in sasl.jaas.config

**Why it goes wrong.** It lands in the properties file, in process listings, in container inspect output and in any log that dumps configuration.

**Instead.** Use a KafkaClient section in a separate JAAS file with restricted permissions, or a config provider that resolves the value at startup.

### Forgetting the trailing semicolon

**Why it goes wrong.** A JAAS entry must end with a semicolon. Without it the parse fails with a message about the login module rather than about punctuation.

**Instead.** End every entry with a semicolon, inside the quoted value.

### Using PlainLoginModule over a plaintext listener

**Why it goes wrong.** SASL/PLAIN sends the password essentially in the clear. It is only safe wrapped in TLS, which means SASL_SSL rather than SASL_PLAINTEXT.

**Instead.** Use SASL_SSL, or SCRAM which does not transmit the password itself.

## Others in Kafka

- [Kafka SASL JAAS Generator](https://www.cloudopstoolkit.com/kafka-sasl-jaas-generator.md): The same Kafka SASL login module written four ways: client properties, a JAAS file, a broker KafkaServer stanza and Kubernetes.
- [Kafka OAuth Bearer Token Decoder](https://www.cloudopstoolkit.com/kafka-oauth-token-decoder.md): Decode a Kafka SASL/OAUTHBEARER token and check the claims Kafka reads, including which one supplies the principal for ACLs.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
