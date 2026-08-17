# Kafka Docker Compose Generator (KRaft)

> Reachable from inside and outside. A Kafka KRaft Docker Compose file with the dual-listener setup that makes brokers reachable from inside the network and from your host.

- Canonical page: https://www.cloudopstoolkit.com/kafka-docker-compose-generator/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Advertising a single listener

**Why it goes wrong.** A broker reachable from inside the compose network is not reachable from the host, because the advertised host differs. Clients connect, get the advertised address and fail on the second call.

**Instead.** Define two listeners with different advertised addresses, one internal and one for the host.

### Leaving internal topic replication at the default

**Why it goes wrong.** __consumer_offsets defaults to a replication factor of three and cannot be created on a one-broker cluster.

**Instead.** Set the offsets and transaction log replication factors to 1.

### Using the container name as the advertised host for external clients

**Why it goes wrong.** It resolves inside the compose network and nowhere else, so anything on the host fails with an unresolvable address.

**Instead.** Advertise localhost with the mapped port for the external listener.

## Others in Kafka

- [Kafka Broker and KRaft Config Generator](https://www.cloudopstoolkit.com/kafka-broker-config-generator.md): Generate a Kafka server.properties, including the internal topic replication factors that stop a single-broker cluster working.
- [Kafka ZooKeeper to KRaft Config Converter](https://www.cloudopstoolkit.com/zookeeper-to-kraft-converter.md): Convert a Kafka ZooKeeper server.properties to KRaft, sorted into what carries across, what is renamed and what has no equivalent.
- [Kafka Config Upgrade Checker](https://www.cloudopstoolkit.com/kafka-config-upgrade-checker.md): Pick the Kafka version you run and the one you are moving to, and see which settings are removed, renamed or change their default.
- [Kafka Connect Source Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-source-generator.md): Generate the JSON for a Kafka Connect source connector, with the task count you will actually get rather than the one you asked for.
- [Kafka Connect Sink Connector Generator](https://www.cloudopstoolkit.com/kafka-connect-sink-generator.md): Generate the JSON for a Kafka Connect sink connector with a dead letter queue that is actually diagnosable.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
