# Kafka OAuth Bearer Token Decoder

> Will Kafka accept it, and can it refresh. Decode a Kafka SASL/OAUTHBEARER token and check the claims Kafka reads, including which one supplies the principal for ACLs.

- Canonical page: https://www.cloudopstoolkit.com/kafka-oauth-token-decoder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An expired token

The exp claim checked against now, plus the scopes Kafka will map to an ACL principal

```
eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzdmMtYXBpIiwic2NvcGUiOiJyZWFkIHdyaXRlIiwiZXhwIjoxNzAwMDAwMDAwfQ.sig
```

Produces: `KOAUTH_EXPIRED`

### Which claim is the principal

sasl.oauthbearer.sub.claim.name decides the principal, and it is not always sub

```
eyJhbGciOiJSUzI1NiJ9.eyJjbGllbnRfaWQiOiJhcHAtMSIsInNjb3BlIjoicmVhZCIsImV4cCI6MTc5OTk5OTk5OX0.sig
```

Produces: `undefined`

## Common mistakes

### Assuming the principal comes from sub

**Why it goes wrong.** sasl.oauthbearer.sub.claim.name decides it, and many providers put the identity in client_id or azp instead.

**Instead.** Set the claim name to match the token your provider issues.

### Expecting Kafka to check scopes

**Why it goes wrong.** Kafka uses the token to establish a principal. Authorisation is ACLs, evaluated separately.

**Instead.** Grant ACLs to the principal. Scopes alone permit nothing.

### Not handling token expiry in the client

**Why it goes wrong.** The client must refresh before exp or the connection fails mid-stream, often under load when it matters.

**Instead.** Use a callback handler that refreshes ahead of expiry.

## Related, and why

| Tool | Why |
|---|---|
| [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md) | if the token has nothing to do with Kafka, because that reads any JWT without looking for the claims a broker needs |

## Others in Kafka

- [Kafka JAAS Config Decoder](https://www.cloudopstoolkit.com/kafka-jaas-config-decoder.md): Decode a Kafka sasl.jaas.config value without printing the password back, and find the missing semicolon that stops SASL working.
- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.
- [Kafka Producer Config Generator](https://www.cloudopstoolkit.com/kafka-producer-config-generator.md): Generate a Kafka producer config with no password field, on purpose. Covers acks, idempotence and the retry settings that reorder records.
- [Kafka SASL JAAS Generator](https://www.cloudopstoolkit.com/kafka-sasl-jaas-generator.md): The same Kafka SASL login module written four ways: client properties, a JAAS file, a broker KafkaServer stanza and Kubernetes.
- [Kafka Confluent Wire Format Decoder](https://www.cloudopstoolkit.com/confluent-wire-format-decoder.md): Decode the five bytes in front of a Kafka payload: the magic byte, the big-endian schema id, and where the Avro actually starts.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
