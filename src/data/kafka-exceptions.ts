// Kafka Java client exceptions, for the reference page.
//
// The protocol error code reference answers "the broker said 6". This one answers
// "my application threw TimeoutException", which is a different question with a
// different set of causes: several of the most common exceptions here have no
// protocol error behind them at all.
//
// The one worth knowing: **TimeoutException from send() usually has nothing to do
// with the network**. It is thrown when the accumulator cannot find room in
// buffer.memory within max.block.ms, and the second cause is metadata for the topic
// never arriving. Both look like a broker being slow and neither is.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KAFKA_EXCEPTION_GROUPS: ReferenceGroup[] = [
  {
    title: "The three that account for most reports",
    blurb:
      "Each one has more than one cause, and the causes have different fixes. That is the whole reason this page exists: the exception name alone is not enough to act on, and the most popular answer online is usually the least common cause.",
    entries: [
      {
        code: "TimeoutException",
        name: "from producer.send() or a Future.get()",
        meaning:
          "Three distinct causes wear this name. Most often the record could not be placed in the accumulator within max.block.ms, because buffer.memory is full: that happens when the producer is generating records faster than the brokers accept them, and it is back pressure rather than a timeout in the usual sense. Second, metadata for the topic never arrived within max.block.ms, which is what you get for a topic that does not exist with auto-creation off. Third, the batch was sent and delivery.timeout.ms expired before it was acknowledged, which is the only one of the three that is actually about the brokers.",
        action:
          "Read the message text, which differs for each. Expiring N record(s) means delivery.timeout.ms: the brokers are the problem. Failed to allocate memory means buffer.memory: either slow down or raise it, and check batch.size times your partition count against it. Topic not present in metadata means the topic or the ACL.",
        command: `# batch.size x partitions must fit in buffer.memory,
# or send() blocks and then throws under load.
# 1000 partitions x 1 MiB batch.size = 1 GiB
# against a 32 MiB default.`,
      },
      {
        code: "CommitFailedException",
        name: "from commitSync()",
        meaning:
          "The consumer was removed from the group before it committed, so the commit was refused because the partitions may already belong to another member. Nearly always caused by processing taking longer than max.poll.interval.ms between two calls to poll(), which evicts the consumer. The commit failing is the symptom; the eviction is the event.",
        action:
          "Reduce max.poll.records so a batch finishes well inside the interval, rather than raising max.poll.interval.ms. Raising it usually just makes the loop slower to detect: the consumer is evicted, reprocesses the same records, takes just as long, and is evicted again. Catching and retrying the commit cannot work, because the partitions are gone.",
        command: `# a batch that must finish inside max.poll.interval.ms
max.poll.records=100
max.poll.interval.ms=300000

# 100 records x 3s of processing = 300s, which is
# exactly the limit and therefore already too close`,
      },
      {
        code: "RecordTooLargeException",
        name: "producer side, or on the consumer",
        meaning:
          "On the producer it means the record exceeded max.request.size locally, before anything was sent, or the broker rejected it against message.max.bytes or the topic's max.message.bytes. On the consumer it means a single record is larger than fetch.max.bytes or max.partition.fetch.bytes, which stalls that partition permanently: the consumer cannot skip it and cannot fetch it.",
        action:
          "Four limits have to agree, and replica.fetch.max.bytes is the one people miss. Without it the produce succeeds and the followers cannot replicate the batch, so the partition goes under-replicated and stays there with no producer-side symptom at all.",
        command: `# all four, or the failure just moves
producer   max.request.size
broker     message.max.bytes
broker     replica.fetch.max.bytes
topic      max.message.bytes
consumer   fetch.max.bytes`,
      },
    ],
  },
  {
    title: "Producer",
    blurb:
      "Several of these mean the producer instance is finished rather than that the call should be retried, and treating them as retriable is how an application ends up in a loop.",
    entries: [
      {
        code: "ProducerFencedException",
        meaning:
          "Another producer with the same transactional.id has started, so this one is fenced permanently. This is the guarantee working: exactly one live producer per transactional.id, so a zombie from a previous deployment cannot keep writing.",
        action:
          "Close the producer and stop. Do not create another with the same id in this process. If it happens without a deployment, two instances are sharing a transactional.id.",
      },
      {
        code: "OutOfOrderSequenceException",
        meaning:
          "The broker saw a gap in the idempotent producer's sequence numbers, meaning a batch was lost between two that arrived. The usual cause is delivery.timeout.ms expiring on one batch while later ones succeed.",
        action:
          "The producer cannot recover its ordering guarantee: recreate it. Raising delivery.timeout.ms removes the usual cause, and this is one of the arguments for leaving retries at its effective infinity rather than lowering it.",
      },
      {
        code: "UnsupportedForMessageFormatException",
        meaning:
          "The operation needs a newer message format than the topic uses. Transactions and idempotence need format v2, so a topic still on an older log.message.format.version cannot carry them.",
        action:
          "Raise log.message.format.version. Kafka 4.0 removed the older formats entirely, so this cannot occur there.",
      },
      {
        code: "InvalidTxnStateException",
        meaning:
          "A transactional method was called in the wrong order: sending before beginTransaction, committing with no transaction open, or continuing to use a producer whose transaction aborted.",
        action:
          "A code bug rather than a cluster condition. The full call sequence, including sendOffsetsToTransaction for a consume-transform-produce loop, is emitted by the exactly-once config generator on this site.",
      },
      {
        code: "BufferExhaustedException",
        meaning:
          "A subclass of TimeoutException, thrown when the accumulator has no room and max.block.ms is zero: the producer refuses to block at all rather than waiting.",
        action:
          "This is what a non-blocking producer looks like under back pressure. Either handle it as back pressure in the application or allow some blocking.",
      },
    ],
  },
  {
    title: "Consumer",
    blurb:
      "Two of these are not errors at all, which is worth knowing before writing a catch block that treats them as failures.",
    entries: [
      {
        code: "WakeupException",
        meaning:
          "Thrown out of a blocking call because another thread called consumer.wakeup(). It is the intended shutdown mechanism for a poll loop, since KafkaConsumer is not thread safe and cannot simply be closed from elsewhere. Not an error.",
        action:
          "Catch it outside the loop and close the consumer there. Catching it inside the loop and continuing defeats the only clean way to stop a consumer.",
      },
      {
        code: "InterruptException",
        meaning:
          "Kafka's own unchecked wrapper around InterruptedException, thrown when the thread is interrupted during a blocking call. Also not an error in itself.",
        action:
          "Treat as a shutdown signal and preserve the interrupt status. Kafka wraps it because its API is not checked-exception based, not because it is a Kafka fault.",
      },
      {
        code: "RebalanceInProgressException",
        meaning:
          "A commit or an operation was attempted while the group is rebalancing. In the cooperative protocol this is part of normal operation rather than a failure, since the handover takes two rounds.",
        action: "Let the client rejoin. Do not treat it as a data-loss condition.",
      },
      {
        code: "NoOffsetForPartitionException",
        meaning:
          "The consumer has no committed offset for a partition and auto.offset.reset is none, so there is nothing to reset to and the consumer refuses to guess.",
        action:
          "This is auto.offset.reset=none doing its job. Decide explicitly whether a new consumer should start at the beginning or the end, because both choices lose something: latest skips the backlog and earliest reprocesses it.",
      },
      {
        code: "InvalidGroupIdException",
        meaning:
          "A group operation was attempted with no group.id. Usually a consumer that uses assign() rather than subscribe() and then calls commitSync(), which needs a group to commit to.",
        action:
          "Either set group.id, or track offsets yourself. A manually assigned consumer with no group is a legitimate design and it cannot use the offset commit API.",
      },
    ],
  },
  {
    title: "Authentication, authorization and configuration",
    blurb:
      "These fail before any record moves, and the distinction between the first two is the one that costs the most time.",
    entries: [
      {
        code: "SaslAuthenticationException",
        meaning:
          "Authentication failed. The client is deliberately told nothing about why, so a wrong username and a wrong password are identical from outside. Not retriable: the client stops rather than looping on a credential that will not work.",
        action:
          "The reason is only in the broker log. For SCRAM, check the credential exists for the exact mechanism: SCRAM-SHA-256 and SCRAM-SHA-512 are stored separately and a client configured for one cannot use the other.",
      },
      {
        code: "SslAuthenticationException",
        meaning:
          "The TLS handshake failed: an untrusted certificate, an expired one, a hostname that does not match, or a missing client certificate where the broker requires one.",
        action:
          "Check the certificate's validity window and its SANs against the address the client dials. ssl.endpoint.identification.algorithm=https means the hostname must match a SAN, and turning that off to make a connection work removes the protection TLS was for. The certificate decoder on this site reads the SANs and the dates.",
      },
      {
        code: "TopicAuthorizationException",
        meaning:
          "Authentication succeeded, authorization did not, for a topic. The exception names the topics involved, which the protocol error code does not.",
        action:
          "Check the principal the broker actually derived rather than the one you sent: an SSL principal mapping rule can rewrite it.",
      },
      {
        code: "GroupAuthorizationException",
        meaning:
          "READ on the topic without READ on the GROUP. The consumer authenticates, starts, and fails at the first poll, so it reads as a topic problem and is not one.",
        action: "Add the GROUP grant, usually as a PREFIXED pattern.",
      },
      {
        code: "ConfigException",
        meaning:
          "A configuration value failed ConfigDef validation at client construction. Distinct from an unknown key, which is only logged at WARN and then ignored: an invalid value for a known key stops the client from starting at all.",
        action:
          "The message names the setting and the acceptable values. Note the asymmetry, because it is the source of a whole class of silent bugs: a misspelled setting name is a warning, a bad value is fatal.",
      },
      {
        code: "IllegalStateException",
        name: "from the consumer",
        meaning:
          "Usually subscribe() and assign() used on the same consumer, or a commit for a partition the consumer does not own. Kafka treats the two assignment modes as mutually exclusive for the lifetime of the consumer.",
        action: "Pick one mode. A consumer cannot mix group subscription with manual assignment.",
      },
    ],
  },
  {
    title: "Cluster and connection",
    blurb: "Retriable by nature, and the client handles most of them without the application seeing anything.",
    entries: [
      {
        code: "NotLeaderOrFollowerException",
        meaning:
          "Stale metadata after a leader change. The client refreshes and retries, so this normally never reaches application code. Seeing it in a log during a rolling restart is expected.",
        action:
          "Nothing, unless it persists, in which case the client cannot reach the new leader: check advertised.listeners against what the client can actually route to.",
      },
      {
        code: "NetworkException",
        meaning:
          "The connection dropped before a response arrived. Retriable, and without idempotence it is the error that can duplicate a record, because the write may have succeeded and only the acknowledgement was lost.",
        action: "Leave enable.idempotence on, which is the default from 3.0. It is what makes the retry safe.",
      },
      {
        code: "UnknownTopicOrPartitionException",
        meaning:
          "The topic does not exist, or the principal cannot describe it. Kafka returns the same thing for both on purpose, so error codes cannot be used to enumerate topics.",
        action: "Check existence first, then the ACL. They are indistinguishable from the client side.",
      },
      {
        code: "KafkaStorageException",
        meaning:
          "The broker could not read or write a log directory. With several log.dirs one failure takes only some partitions offline and leaves the broker up, which a process-liveness health check will not notice.",
        action: "Check log directory state per broker, not just whether the broker is running.",
      },
      {
        code: "InterruptedException",
        name: "wrapped, or from Streams",
        meaning:
          "In Kafka Streams a StreamsException wrapping something else is the usual shape, and the cause is what matters rather than the wrapper.",
        action: "Unwrap it. The outer StreamsException carries almost no information on its own.",
      },
    ],
  },
];
