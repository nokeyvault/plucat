# Kafka SASL JAAS Generator

> One login module, four syntaxes. The same Kafka SASL login module written four ways: client properties, a JAAS file, a broker KafkaServer stanza and Kubernetes.

- Canonical page: https://www.cloudopstoolkit.com/kafka-sasl-jaas-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Mixing the four syntaxes

**Why it goes wrong.** The same login module is written differently in a JAAS file, in sasl.jaas.config, in a Java system property and in Kubernetes. Copying between them without translating produces a parse error at best.

**Instead.** Generate for the target, and note that sasl.jaas.config must end with a semicolon inside its quoted value.

### Using PLAIN over a plaintext listener

**Why it goes wrong.** The password crosses the network essentially in the clear.

**Instead.** SASL_SSL, or SCRAM which never transmits the password.

### Putting the JAAS file path in a shared image

**Why it goes wrong.** Anyone with the image has the credential, and it survives every redeploy.

**Instead.** Mount it at runtime from a secret.

## Others in Kafka

- [Kafka JAAS Config Decoder](https://www.cloudopstoolkit.com/kafka-jaas-config-decoder.md): Decode a Kafka sasl.jaas.config value without printing the password back, and find the missing semicolon that stops SASL working.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka OAuth Bearer Token Decoder](https://www.cloudopstoolkit.com/kafka-oauth-token-decoder.md): Decode a Kafka SASL/OAUTHBEARER token and check the claims Kafka reads, including which one supplies the principal for ACLs.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
