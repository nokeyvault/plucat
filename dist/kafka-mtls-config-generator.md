# Kafka mTLS Config Generator

> The certificate is the identity. Generate the keytool and openssl commands for a Kafka mTLS client, plus the config, with no password in it.

- Canonical page: https://www.cloudopstoolkit.com/kafka-mtls-config-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Assuming mTLS gives authorisation

**Why it goes wrong.** The certificate establishes an identity. What that identity may do is ACLs, evaluated separately, and by default an authenticated principal can do nothing.

**Instead.** Grant ACLs to the principal derived from the certificate.

### Ignoring ssl.principal.mapping.rules

**Why it goes wrong.** Without mapping, the principal is the entire distinguished name including OU and O, so an ACL written for CN=app does not match.

**Instead.** Set the mapping rules, and check the resulting principal in the broker log.

### Forgetting the certificates expire

**Why it goes wrong.** Client and broker certificates expire on a date nobody diaried, and the failure is a cluster-wide authentication outage.

**Instead.** Track expiry and automate renewal before it becomes an incident.

## Others in Kafka

- [Kafka Protobuf JSON Converter](https://www.cloudopstoolkit.com/protobuf-to-json-converter.md): Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka Schema Registry Config Generator](https://www.cloudopstoolkit.com/schema-registry-config-generator.md): Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.
- [Kafka Exactly-Once Config Generator](https://www.cloudopstoolkit.com/kafka-exactly-once-config-generator.md): Generate the complete set of configuration exactly-once needs: the broker settings, the producer, the consumer, and the part that cannot be configured at all.
- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
