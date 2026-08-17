# Kafka Streams Config Generator

> application.id is four things at once. Generate a Kafka Streams config. application.id is the group id, the internal topic prefix and the state directory all at once.

- Canonical page: https://www.cloudopstoolkit.com/kafka-streams-config-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Treating application.id as a name

**Why it goes wrong.** It is the consumer group id, the internal topic prefix, the state directory name and the transactional id prefix. Changing it orphans every internal topic and rebuilds all state.

**Instead.** Choose it once and treat it as permanent.

### Running with the default state directory in a container

**Why it goes wrong.** It defaults to a temporary path, so every restart rebuilds state from the changelog, which on a large store is slow and hammers the cluster.

**Instead.** Mount a persistent volume and point state.dir at it.

### Setting num.standby.replicas to zero and expecting fast failover

**Why it goes wrong.** With no standby, a failed instance's state is rebuilt from the changelog before processing resumes.

**Instead.** Set at least one standby where recovery time matters.

## Others in Kafka

- [Kafka Exactly-Once Config Generator](https://www.cloudopstoolkit.com/kafka-exactly-once-config-generator.md): Generate the complete set of configuration exactly-once needs: the broker settings, the producer, the consumer, and the part that cannot be configured at all.
- [Kafka Delivery Semantics](https://www.cloudopstoolkit.com/kafka-delivery-semantics.md): At-most-once, at-least-once and exactly-once, with the settings that actually produce each.
- [Kafka Streams Internal Topic Predictor](https://www.cloudopstoolkit.com/kafka-streams-topic-predictor.md): Predict the changelog and repartition topics a Kafka Streams application will create, from its application.
- [Kafka Streams Topology Viewer](https://www.cloudopstoolkit.com/kafka-streams-topology-viewer.md): Paste Kafka Streams topology.describe() output and see its shape. The number that matters is the sub-topology count, not the nodes.
- [Kafka MirrorMaker 2 Config Generator](https://www.cloudopstoolkit.com/mirrormaker2-config-generator.md): Generate a MirrorMaker 2 configuration, and see what your topics are called on the other side.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
