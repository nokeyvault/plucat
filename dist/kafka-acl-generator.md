# Kafka ACL Generator

> The grant you forgot is on another resource type. Generate Kafka ACLs, including the grant people forget: a consumer needs READ on the group as well as on the topic, or it cannot join.

- Canonical page: https://www.cloudopstoolkit.com/kafka-acl-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Granting on the topic and forgetting the group

**Why it goes wrong.** A consumer needs READ on the topic AND READ on its consumer group. With only the first it fails to join, and the error names the group.

**Instead.** Grant both. A producer with transactions also needs WRITE on the transactional id.

### Using LITERAL where PREFIXED was meant

**Why it goes wrong.** A literal ACL covers exactly one name. A service writing to a topic per tenant needs a prefixed pattern or an ACL per topic forever.

**Instead.** Use PREFIXED for anything with a naming convention.

### Leaving host as *

**Why it goes wrong.** The default permits the principal from anywhere on the network. It is the cheapest tightening available and is almost never applied.

**Instead.** Restrict host where the client network is known.

## Others in Kafka

- [Kafka ACL Permission Matrix Viewer](https://www.cloudopstoolkit.com/kafka-acl-viewer.md): Turn kafka-acls output into a principal-by-resource matrix, with denials kept separate because a DENY beats every ALLOW.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.
- [Kafka Partition Reassignment Generator](https://www.cloudopstoolkit.com/kafka-reassignment-json-generator.md): Generate the reassignment JSON and the three commands that go with it, including the throttle.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
