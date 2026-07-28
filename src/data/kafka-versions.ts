// Kafka client and broker compatibility, for the reference page.
//
// The rule most people carry is "Kafka is backwards compatible", and it stopped
// being unconditionally true in 4.0. Two changes matter more than everything else
// here: **4.0 removed ZooKeeper mode entirely**, so there is no direct upgrade from
// a ZooKeeper cluster to 4.0, and **4.0 dropped support for clients older than
// 2.1**, which turns a previously graceful degradation into a hard failure.
//
// Only facts that change a decision. A table of every release with its date is
// available from Kafka and answers nothing.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KAFKA_VERSION_GROUPS: ReferenceGroup[] = [
  {
    title: "The two hard boundaries",
    blurb:
      "Everything else on this page is a detail next to these. Both land in 4.0, and both mean an upgrade that used to be a rolling restart now needs a plan.",
    entries: [
      {
        code: "4.0 removes ZooKeeper",
        name: "KIP-500, completed",
        meaning:
          "Kafka 4.0 runs only in KRaft mode. There is no ZooKeeper option, no bridge release built into it, and no direct path from a ZooKeeper cluster to 4.0. The migration itself happens on a 3.x release: you move to a version that supports KRaft migration, complete the migration there while still on 3.x, and only then upgrade to 4.0. Attempting to jump leaves you with brokers that will not start.",
        action:
          "Get to KRaft on 3.x first, verify the cluster is fully migrated and out of migration mode, then upgrade to 4.0 as a normal version step. Every ZooKeeper-related broker setting stops existing in 4.0 rather than being deprecated, so a config carried across fails at startup rather than warning.",
        command: `# in 4.0 these settings do not exist at all
zookeeper.connect
zookeeper.connection.timeout.ms
zookeeper.session.timeout.ms

# the config upgrade checker on this site reads a
# server.properties against two releases and lists
# every setting that stops existing between them`,
      },
      {
        code: "4.0 drops old clients",
        name: "KIP-896",
        meaning:
          "Kafka 4.0 brokers no longer support clients older than 2.1. Before this, an old client talking to a new broker negotiated down through ApiVersions and worked; now the required protocol versions are simply absent and the client fails with UnsupportedVersionException. This is the one that breaks things nobody was thinking about: a forgotten service, a vendor appliance, or a library pinned years ago.",
        action:
          "Inventory your clients before the broker upgrade, not after. The brokers can tell you: request metrics are broken down by client software name and version, so you can find the old ones while they still work.",
        command: `# brokers expose per-client-version request metrics
kafka.server:type=ClientMetrics,name=ConnectionCount,\\
  clientSoftwareName=*,clientSoftwareVersion=*

# find the stragglers before they become an outage`,
      },
    ],
  },
  {
    title: "Which direction of mismatch is safe",
    blurb:
      "Kafka's compatibility is not symmetric, and the asymmetry has changed over time. These are the rules worth knowing before mixing versions deliberately, which every rolling upgrade does.",
    entries: [
      {
        code: "New broker, old client",
        meaning:
          "Supported, with a floor. A broker serves clients back to a minimum version, and from 4.0 that floor is 2.1. Below the floor the client fails rather than degrading. Above it, the client simply does not use features it does not know about.",
        action:
          "This is the direction a broker upgrade exercises, so it is the one to test first: upgrade a broker in a test cluster and point the oldest client you own at it.",
      },
      {
        code: "New client, old broker",
        meaning:
          "Supported since 0.10.2, which is when ApiVersions negotiation arrived, and this is the direction people assume is riskier when it is usually safer. A newer client asks what the broker supports and uses only that. It will fail if you ask for a feature the broker genuinely lacks: transactions against a pre-0.11 broker, or an admin API that did not exist yet.",
        action:
          "Upgrade clients before brokers when you can. It removes the old-client floor from the broker upgrade entirely and is the ordering Kafka's own upgrade notes recommend.",
      },
      {
        code: "inter.broker.protocol.version",
        name: "the two-phase rolling upgrade",
        meaning:
          "During an upgrade the brokers run mixed versions, so the protocol they speak to each other has to stay at the old version until every broker is new. That is what inter.broker.protocol.version pins. Raising it is a one-way door: once brokers speak the newer protocol you cannot roll back to the older release, because the old code cannot read what the new code wrote.",
        action:
          "Two rolling restarts, and the gap between them is your rollback window. First restart upgrades the binaries with inter.broker.protocol.version pinned to the old release; verify; second restart removes the pin. In KRaft this is metadata.version, managed as a feature rather than a config, and raised with the feature tooling.",
        command: `# phase 1: new binaries, old protocol, rollback possible
inter.broker.protocol.version=3.8

# phase 2: remove the line, restart again. No rollback
# after this point.

# KRaft equivalent
kafka-features.sh --bootstrap-server broker:9092 describe
kafka-features.sh --bootstrap-server broker:9092 \\
  upgrade --metadata 4.0`,
      },
      {
        code: "log.message.format.version",
        name: "gone in 4.0",
        meaning:
          "Older clusters could hold records in message format v0 or v1, and the broker down-converted for old consumers, at real CPU cost and losing zero-copy. Kafka 4.0 supports only format v2, which has been the default since 0.11.",
        action:
          "If any topic still carries an older format, that has to be resolved before 4.0. Down-conversion was also a hidden performance cliff: a single old consumer could force it for everyone reading that topic.",
      },
    ],
  },
  {
    title: "Java, Scala and Streams",
    blurb:
      "Runtime requirements move independently of the protocol, and they have caught out more upgrades than the protocol has.",
    entries: [
      {
        code: "Java 8 removed in 4.0",
        meaning:
          "Kafka 4.0 requires Java 11 for clients and Kafka Streams, and Java 17 for brokers, Connect and the tools. Java 8 support ended entirely. The client and broker requirements differ, which is easy to miss: an application on Java 11 can use the 4.0 client while being unable to run a 4.0 broker.",
        action:
          "Check the runtime of every application embedding the client, not just the brokers. A library upgrade that silently requires a newer Java fails at class-load time with an UnsupportedClassVersionError rather than anything Kafka-shaped.",
      },
      {
        code: "Scala 2.12 removed in 4.0",
        meaning:
          "Only Scala 2.13 builds ship for 4.0. This matters for anything depending on the broker or the old Scala clients as a library rather than running them as a service.",
        action: "Move to the 2.13 artifacts before 4.0.",
      },
      {
        code: "Streams state and upgrades",
        meaning:
          "Kafka Streams keeps its own state stores and changelog topics, and its upgrade path is separate from the broker's. A rolling upgrade across some versions needs upgrade.from set for the first restart so the old rebalance protocol is used while instances are mixed. Skipping it can make instances fail to form a single group.",
        action:
          "Read the Streams upgrade guide for the exact version pair, set upgrade.from for the first rolling restart, then remove it and restart again. This is a two-phase upgrade for the same reason the brokers have one.",
        command: `# first rolling restart only
upgrade.from=3.4

# then remove the line and roll again`,
      },
    ],
  },
  {
    title: "Client library versions are not Kafka versions",
    blurb:
      "Most Kafka clients in the world are not the Java one, and their version numbers have nothing to do with the broker's. This is where a compatibility question is usually really being asked.",
    entries: [
      {
        code: "librdkafka and its wrappers",
        name: "confluent-kafka-python, node-rdkafka, confluent-kafka-go",
        meaning:
          "These all wrap librdkafka, whose version is independent of Kafka's. librdkafka negotiates its protocol version the same way the Java client does, so a recent librdkafka works against old brokers and, subject to the 4.0 floor, old librdkafka works against new ones. What differs is feature availability: transactional support, KIP-848 consumer protocol support and the like arrive in librdkafka on its own schedule.",
        action:
          "When checking a client against the 4.0 floor, find the Kafka protocol level the library implements rather than comparing version numbers. A librdkafka from before 2019 is the kind of thing the 2.1 floor removes.",
      },
      {
        code: "kafka-python and pure-Python clients",
        meaning:
          "Several pure-Python clients implement a fixed, older protocol level and have had long gaps in maintenance. They are the most common thing to discover on the wrong side of the 4.0 client floor.",
        action:
          "Check the protocol version the library actually implements. If it predates 2.1, a 4.0 broker will refuse it and no configuration changes that.",
      },
      {
        code: "Schema Registry and Connect",
        meaning:
          "Both are separate products with their own versions, and both talk to Kafka as clients. Confluent Platform version numbers do not track Apache Kafka's, and a Connect worker is subject to the same client floor as anything else.",
        action:
          "Treat every Connect worker and Schema Registry node as a client in the inventory. They are easy to forget precisely because they feel like infrastructure.",
      },
    ],
  },
];
