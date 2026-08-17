# Kafka ACL Permission Matrix Viewer

> DENY beats every ALLOW. Turn kafka-acls output into a principal-by-resource matrix, with denials kept separate because a DENY beats every ALLOW.

- Canonical page: https://www.cloudopstoolkit.com/kafka-acl-viewer/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A consumer with no group ACL

READ on the topic but nothing on the group, so the consumer fails to join

```
Current ACLs for resource `ResourcePattern(resourceType=TOPIC, name=orders, patternType=LITERAL)`:
	(principal=User:app, host=*, operation=READ, permissionType=ALLOW)
```

Produces: `KACL_CONSUMER_NO_GROUP`

### No host restriction

An ACL allowing any host, which is the default and rarely reconsidered

```
Current ACLs for resource `ResourcePattern(resourceType=TOPIC, name=events, patternType=PREFIXED)`:
	(principal=User:svc, host=*, operation=WRITE, permissionType=ALLOW)
```

Produces: `undefined`

## Common mistakes

### Granting topic READ without group READ

**Why it goes wrong.** A consumer needs READ on the topic AND READ on its consumer group. With only the first it fails to join, with an error about the group.

**Instead.** Grant both.

### Leaving host as *

**Why it goes wrong.** The default allows the principal from anywhere. It is rarely reconsidered and is the easiest ACL tightening available.

**Instead.** Restrict host where the client network is known.

### Expecting DENY to be a filter

**Why it goes wrong.** In Kafka a DENY always wins over an ALLOW for the same resource, exactly like IAM. It is not a precedence hint.

**Instead.** Use DENY for guardrails, and scope ALLOW properly.

## Others in Kafka

- [Kafka ACL Generator](https://www.cloudopstoolkit.com/kafka-acl-generator.md): Generate Kafka ACLs, including the grant people forget: a consumer needs READ on the group as well as on the topic, or it cannot join.
- [Kafka Record Header Viewer](https://www.cloudopstoolkit.com/kafka-record-header-viewer.md): Decode Kafka record headers and see what each costs on the wire, including the varint lengths the broker writes.
- [Kafka Streams Topology Viewer](https://www.cloudopstoolkit.com/kafka-streams-topology-viewer.md): Paste Kafka Streams topology.describe() output and see its shape. The number that matters is the sub-topology count, not the nodes.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.
- [Kafka Consumer Group Id Validator](https://www.cloudopstoolkit.com/kafka-group-id-validator.md): Work out which __consumer_offsets partition a group id hashes to, and therefore which broker coordinates it, using Kafka's own String.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
