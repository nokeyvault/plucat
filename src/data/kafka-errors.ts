// Kafka protocol error codes, for the reference page.
//
// The single most important thing on this page is that **a retriable error in the
// log is not a fault**. NOT_LEADER_OR_FOLLOWER and LEADER_NOT_AVAILABLE appear
// every time a partition changes leader, which happens on every rolling restart and
// every preferred-leader election, and the client retries and succeeds. Almost every
// search result for those names treats them as a problem to fix. They are the Kafka
// equivalent of exit code 143.
//
// Grouped by what you do about it rather than by number, because the number is what
// you arrive with and the action is what you leave with. Not the whole `Errors` enum:
// it carries well over a hundred entries, most of which only ever appear inside the
// broker, and a list padded to completeness buries the thirty that actually reach a
// client log.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KAFKA_ERROR_GROUPS: ReferenceGroup[] = [
  {
    title: "Retriable, and normal during a leader change",
    blurb:
      "These are the ones that fill a log during a rolling restart and mean nothing on their own. The client refreshes metadata and retries, and the produce or fetch succeeds. They only matter if they persist, or if a produce ultimately fails with a TimeoutException after exhausting delivery.timeout.ms.",
    entries: [
      {
        code: "6",
        name: "NOT_LEADER_OR_FOLLOWER, called NOT_LEADER_FOR_PARTITION before 2.6",
        meaning:
          "The client sent a produce or fetch to a broker that is no longer the leader for that partition. Its metadata is stale, which is the expected state for a few hundred milliseconds after any leader election: a broker restart, a preferred leader election, or a partition reassignment. The client refreshes metadata and retries automatically.",
        action:
          "Nothing, if it clears within a second or two and no produce failed. If it persists, the client cannot reach the new leader: check that every listener the broker advertises is routable from the client, because a broker advertising an internal address to an external client produces exactly this in a loop.",
        command: `# what the client thinks the leadership is
kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --topic orders

# what the broker advertises, which is what the client will use
kafka-configs.sh --bootstrap-server broker:9092 \\
  --describe --entity-type brokers --entity-name 1 \\
  | grep advertised.listeners`,
      },
      {
        code: "5",
        name: "LEADER_NOT_AVAILABLE",
        meaning:
          "The partition currently has no leader at all. During an election that is a normal transient state. It also happens on the very first produce to a topic that auto-creation has just brought into existence, because the metadata request returns before the leader is assigned.",
        action:
          "Nothing if transient. If it persists for a partition, every replica is out of sync or offline: check unclean.leader.election.enable, because with it false, which is the default and the right value, a partition with no in-sync replica stays leaderless rather than losing data.",
        command: `kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --under-replicated-partitions

# a partition with Leader: none and empty Isr is stuck
# deliberately: no replica is in sync, so promoting one
# would lose acknowledged writes`,
      },
      {
        code: "7",
        name: "REQUEST_TIMED_OUT",
        meaning:
          "The broker did not complete the request within the client's request.timeout.ms. For a produce with acks=all this usually means the followers did not acknowledge in time rather than that the leader was slow, so the cause is on the replication path.",
        action:
          "Look at whether followers are keeping up before raising the timeout. A raised timeout on a saturated cluster converts a fast failure into a slow one.",
        command: `# is replication the problem
kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --under-replicated-partitions`,
      },
      {
        code: "14",
        name: "COORDINATOR_LOAD_IN_PROGRESS",
        meaning:
          "The group or transaction coordinator is still reading __consumer_offsets or __transaction_state into memory. It happens after a broker restart and lasts as long as it takes to load that partition, which is proportional to how much offset history is in it.",
        action:
          "Wait. If it takes minutes rather than seconds, __consumer_offsets has accumulated more than it should: check that offsets.retention.minutes is not enormous and that log compaction on that topic is actually running.",
      },
      {
        code: "15",
        name: "COORDINATOR_NOT_AVAILABLE",
        meaning:
          "The broker that coordinates this group or transactional id is down, or __consumer_offsets has an unavailable partition. Which broker coordinates a group is decided by hashing the group id onto a partition of __consumer_offsets, so one offline broker takes out the groups that hash to its partitions and no others.",
        action:
          "Check that __consumer_offsets is fully available. Its replication factor is set by offsets.topic.replication.factor at creation time and cannot be raised afterwards without a reassignment, and a single-broker development cluster leaves it at 1 forever.",
        command: `kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --topic __consumer_offsets | head -3

# ReplicationFactor: 1 here is the usual reason a
# production group loses its coordinator permanently`,
      },
      {
        code: "16",
        name: "NOT_COORDINATOR",
        meaning:
          "This broker is not the coordinator for that group or transactional id. Normal immediately after the coordinator moves; the client rediscovers it and retries.",
        action: "Nothing, unless it persists.",
      },
      {
        code: "27",
        name: "REBALANCE_IN_PROGRESS",
        meaning:
          "The group is rebalancing, so this member's offset commit or fetch cannot be served. The client rejoins. In the cooperative protocol this is part of the normal two-round handover rather than a failure.",
        action:
          "Nothing on its own. If the group is rebalancing constantly, that is a different problem: see max.poll.interval.ms and the rebalance duration estimator on this site.",
      },
      {
        code: "13",
        name: "NETWORK_EXCEPTION",
        meaning:
          "The connection was lost before a response arrived. Retriable, and for a produce without idempotence it is the error that can duplicate a record: the write may have succeeded and only the response was lost.",
        action:
          "Turn on enable.idempotence, which is the default from 3.0. Without it, retrying after a network exception is what produces duplicates, and no amount of consumer-side care fixes that.",
      },
      {
        code: "89",
        name: "THROTTLING_QUOTA_EXCEEDED",
        meaning:
          "An admin operation was rejected because the client exceeded a controller mutation quota. Distinct from ordinary produce and fetch throttling, which does not fail the request: it delays the response instead, silently, so a throttled producer looks slow rather than broken.",
        action:
          "Back off and retry. If you are creating or deleting topics in a loop, that is what the quota exists for.",
      },
    ],
  },
  {
    title: "Not retriable: the config or the request is wrong",
    blurb:
      "The client will not retry these and should not. Each one names a specific mistake, and the fix is a change to a config, a topic or the code rather than a wait.",
    entries: [
      {
        code: "10",
        name: "MESSAGE_TOO_LARGE, seen as RecordTooLargeException",
        meaning:
          "The record or batch is bigger than the broker will accept. Four separate limits can produce it and they are not the same setting: the producer's max.request.size, the broker's message.max.bytes, the topic's max.message.bytes, and the consumer's fetch.max.bytes on the way back. Raising one and not the others moves the failure rather than fixing it.",
        action:
          "Raise all of them, in this order: topic max.message.bytes, broker message.max.bytes and replica.fetch.max.bytes together, then the producer's max.request.size. Missing replica.fetch.max.bytes is the subtle one: the produce then succeeds and the followers cannot replicate it, so the partition goes under-replicated and stays there.",
        command: `kafka-configs.sh --bootstrap-server broker:9092 \\
  --entity-type topics --entity-name orders \\
  --alter --add-config max.message.bytes=2097152

# and on every broker, or followers cannot fetch it:
#   message.max.bytes=2097152
#   replica.fetch.max.bytes=2097152`,
      },
      {
        code: "3",
        name: "UNKNOWN_TOPIC_OR_PARTITION",
        meaning:
          "The topic does not exist, or the principal is not authorized to describe it. Kafka deliberately returns the same code for both, so that an unauthorized client cannot use error codes to discover which topics exist.",
        action:
          "Check the topic exists first, then check the ACL. With auto.create.topics.enable true a produce creates it instead, which is usually worse: the topic arrives with the broker default partition count and replication factor.",
        command: `kafka-topics.sh --bootstrap-server broker:9092 --list | grep orders

# if it exists, this is an authorization result in disguise
kafka-acls.sh --bootstrap-server broker:9092 \\
  --list --principal User:app`,
      },
      {
        code: "29",
        name: "TOPIC_AUTHORIZATION_FAILED",
        meaning:
          "Authentication succeeded and authorization did not. The principal has no matching ALLOW for this operation on this topic, or a DENY matched, which beats every ALLOW however specific.",
        action:
          "Check the exact principal the broker derived, not the one you think you sent: the principal builder and any SSL name mapping can change it. The ACL matrix viewer on this site takes kafka-acls output directly.",
        command: `kafka-acls.sh --bootstrap-server broker:9092 \\
  --list --topic orders`,
      },
      {
        code: "30",
        name: "GROUP_AUTHORIZATION_FAILED",
        meaning:
          "The principal can read the topic and has no READ on the GROUP resource. Joining a group, committing offsets and fetching committed offsets are all authorized against the group, so this fails at the first poll after a successful authentication and reads as a topic problem.",
        action: "Add a GROUP READ binding, usually as a PREFIXED pattern since group ids carry suffixes.",
        command: `kafka-acls.sh --bootstrap-server broker:9092 \\
  --add --allow-principal User:app \\
  --operation Read --group orders- --resource-pattern-type prefixed`,
      },
      {
        code: "31",
        name: "CLUSTER_AUTHORIZATION_FAILED",
        meaning:
          "A cluster-scoped operation was refused. Before Kafka 3.0 the common cause was an idempotent producer with no IDEMPOTENT_WRITE grant on the cluster; from 3.0 onward WRITE on any topic implies it, so on a newer cluster this points at something else, usually an admin operation.",
        action:
          "On brokers before 3.0, grant IDEMPOTENT_WRITE on CLUSTER. On 3.0 and later, look at which admin API was called.",
      },
      {
        code: "19",
        name: "NOT_ENOUGH_REPLICAS",
        meaning:
          "The produce used acks=all and fewer than min.insync.replicas are in sync, so the write was refused before being written. This is the intended behaviour of that pair and not a bug: the cluster is choosing to reject writes rather than accept ones it cannot guarantee.",
        action:
          "Fix the under-replicated partition. Lowering min.insync.replicas to make writes succeed trades exactly the durability you configured it for, so do that only as a deliberate, temporary decision.",
        command: `kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --under-min-isr-partitions`,
      },
      {
        code: "20",
        name: "NOT_ENOUGH_REPLICAS_AFTER_APPEND",
        meaning:
          "Worse than 19, and the distinction matters: the record was appended to the leader's log and then the ISR shrank below min.insync.replicas before enough followers acknowledged. The write is in the leader's log and is not acknowledged, so it may or may not survive a leader change.",
        action:
          "Treat as ambiguous rather than failed. This is precisely why enable.idempotence exists: a retry after this error is deduplicated by the broker instead of producing a second copy.",
      },
      {
        code: "1",
        name: "OFFSET_OUT_OF_RANGE",
        meaning:
          "The consumer asked for an offset the partition no longer has, or does not have yet. Almost always the first: the consumer was down or lagging long enough for retention to delete the records it was about to read. What happens next is decided by auto.offset.reset, and both options lose something.",
        action:
          "Decide deliberately rather than leaving the default. auto.offset.reset=latest silently skips everything that was deleted; earliest reprocesses the whole retained topic, which for a large topic can take hours and will re-emit every downstream effect. Neither is safe by default, which is why the setting has no good default.",
        command: `# how far behind is it, and how much is left
kafka-consumer-groups.sh --bootstrap-server broker:9092 \\
  --describe --group orders-consumer`,
      },
      {
        code: "17",
        name: "INVALID_TOPIC_EXCEPTION",
        meaning:
          "The topic name is not legal: empty, longer than 249 characters, containing something outside a-z A-Z 0-9 . _ and -, or exactly . or ..",
        action: "Fix the name. The topic name validator on this site also reports the . against _ collision, which is a separate trap.",
      },
      {
        code: "37",
        name: "INVALID_PARTITIONS",
        meaning:
          "The partition count is not acceptable, most often because a topic alteration tried to reduce it. Kafka cannot decrease partitions: the ordering guarantee is per partition, and removing one would have to move its records somewhere, which changes their key-to-partition mapping.",
        action:
          "Create a new topic with the count you want and migrate. Plan the count up front, which is what the partition calculator on this site is for.",
      },
      {
        code: "38",
        name: "INVALID_REPLICATION_FACTOR",
        meaning:
          "The replication factor exceeds the number of brokers. Two replicas of one partition cannot share a broker, so the factor is a hard ceiling at the broker count rather than a preference.",
        action: "Add brokers or lower the factor. A three-broker cluster cannot have replication factor 4 in any configuration.",
      },
      {
        code: "40",
        name: "INVALID_CONFIG",
        meaning:
          "A config value was rejected by ConfigDef validation. Unlike an unknown key, which a client only warns about, an invalid value for a known key fails the request outright.",
        action:
          "The error names the setting. The config explorer on this site gives the valid values for a specific release, which is the part that changes between versions.",
      },
      {
        code: "35",
        name: "UNSUPPORTED_VERSION",
        meaning:
          "The client asked for an API version this broker does not implement, or the broker asked for one the client does not. Kafka negotiates this per API through ApiVersions, so it means the required feature genuinely does not exist on the other side rather than that the handshake failed.",
        action:
          "Check the client and broker versions against each other. Kafka 4.0 removed support for clients older than 2.1 entirely, which turns what used to be a graceful degradation into this error.",
      },
      {
        code: "87",
        name: "INVALID_RECORD",
        meaning:
          "The broker rejected a record in the batch, most often because a topic with cleanup.policy=compact received a record with a null key. Compaction is keyed by definition, so a null key has nothing to compact on.",
        action: "Give every record a key on a compacted topic, or use cleanup.policy=delete.",
      },
    ],
  },
  {
    title: "Transactions and the idempotent producer",
    blurb:
      "These reach application code as exceptions that mean the producer instance is finished, not that the operation should be retried. Getting that wrong is how a transactional application ends up in a loop.",
    entries: [
      {
        code: "45",
        name: "OUT_OF_ORDER_SEQUENCE_NUMBER",
        meaning:
          "The broker received a sequence number it did not expect for this producer id and partition. It means a batch was lost between two that arrived, and with idempotence on the broker refuses rather than accepting a gap. Commonly caused by delivery.timeout.ms expiring on one batch while later batches succeed.",
        action:
          "Not retriable at the batch level, and the producer cannot recover its ordering guarantee. Recreate the producer. Raising delivery.timeout.ms removes the usual cause.",
      },
      {
        code: "90",
        name: "PRODUCER_FENCED, and 47 INVALID_PRODUCER_EPOCH",
        meaning:
          "Another producer instance with the same transactional.id started, so this one is fenced out permanently. That is the whole point of transactional.id: exactly one live producer per id, so a zombie from a previous deployment cannot keep writing.",
        action:
          "Close this producer and stop. Do not retry and do not create a new producer with the same id in the same process. If it happens without a deployment, two instances share a transactional.id, which means the id is derived from something that is not unique per instance.",
      },
      {
        code: "48",
        name: "INVALID_TXN_STATE",
        meaning:
          "A transactional call was made in the wrong order: sending before beginTransaction, committing without an open transaction, or using a producer whose transaction already aborted.",
        action:
          "This is a code bug rather than a cluster condition. The exactly-once config generator on this site emits the call sequence alongside the configuration for that reason.",
      },
      {
        code: "51",
        name: "CONCURRENT_TRANSACTIONS",
        meaning:
          "A transaction is still being completed for this transactional.id. Retriable, and normal briefly after a commit.",
        action: "Retry with backoff. The client does this itself.",
      },
      {
        code: "59",
        name: "UNKNOWN_PRODUCER_ID",
        meaning:
          "The broker has no state for this producer id. On older brokers it happened when retention deleted every record a producer had written, discarding the sequence state with it. Later versions keep that state separately, so on a current cluster this points at the transactional id having been expired by transactional.id.expiration.ms.",
        action:
          "Recreate the producer. If it recurs on an idle producer, transactional.id.expiration.ms is shorter than the gap between transactions.",
      },
      {
        code: "82",
        name: "FENCED_INSTANCE_ID",
        meaning:
          "Another consumer joined with the same group.instance.id, so this static member is fenced. Same principle as a fenced producer: static membership assumes one live instance per id.",
        action:
          "Two instances share a group.instance.id. Derive it from something genuinely unique and stable per instance, such as a StatefulSet ordinal rather than a pod name that a restart reuses.",
      },
    ],
  },
  {
    title: "Group membership",
    blurb:
      "These come back to a consumer during a rebalance and are handled by rejoining. They become interesting when they repeat, because a group that cannot stop rebalancing produces them continuously.",
    entries: [
      {
        code: "25",
        name: "UNKNOWN_MEMBER_ID",
        meaning:
          "The coordinator does not recognise this member. It expired the session, or the group was reset. The consumer rejoins with an empty member id.",
        action:
          "If it repeats, sessions are expiring: either heartbeats are not being sent, which points at a blocked poll loop, or session.timeout.ms is too tight for the network.",
      },
      {
        code: "22",
        name: "ILLEGAL_GENERATION",
        meaning:
          "The member is acting on a generation that has been superseded, so a rebalance completed without it. Any offset commit for the old generation is refused, which is correct: the partitions may already belong to someone else.",
        action:
          "Rejoin. In application code this surfaces as CommitFailedException, and the fix is almost always to process less per poll rather than to catch and retry the commit.",
      },
      {
        code: "81",
        name: "GROUP_MAX_SIZE_REACHED",
        meaning:
          "The group already has group.max.size members, 2147483647 by default but often lowered. The joining consumer is refused outright rather than the group growing.",
        action:
          "Either raise group.max.size or accept that the group is full. A group with more members than partitions has idle consumers anyway, and they still slow every rebalance.",
      },
      {
        code: "24",
        name: "INVALID_GROUP_ID",
        meaning:
          "The group id is empty or absent where one is required. An empty group.id used to mean a consumer with no group and was deprecated for exactly this ambiguity.",
        action: "Set group.id explicitly, or use assign() rather than subscribe() if you genuinely want no group.",
      },
      {
        code: "68",
        name: "NON_EMPTY_GROUP",
        meaning:
          "An attempt to delete a group that still has members. Kafka refuses rather than evicting them.",
        action: "Stop the consumers first, then delete.",
      },
    ],
  },
  {
    title: "Authentication and storage",
    blurb:
      "Two small groups worth keeping apart from authorization: these fail before any ACL is consulted, or come from the broker's own disks.",
    entries: [
      {
        code: "58",
        name: "SASL_AUTHENTICATION_FAILED",
        meaning:
          "Authentication itself failed, before authorization. Kafka deliberately gives no detail to the client about why, so a wrong username and a wrong password are indistinguishable from outside.",
        action:
          "The broker log has the reason and the client never will. For SCRAM, check the credential exists for the mechanism you are using: SCRAM-SHA-256 and SCRAM-SHA-512 credentials are stored separately and are not interchangeable.",
        command: `kafka-configs.sh --bootstrap-server broker:9092 \\
  --describe --entity-type users --entity-name app

# SCRAM-SHA-512 present and SCRAM-SHA-256 absent is a
# working credential the client cannot use`,
      },
      {
        code: "33",
        name: "UNSUPPORTED_SASL_MECHANISM",
        meaning:
          "The broker does not have that mechanism enabled on that listener. Mechanisms are per listener, so a mechanism can work on one port and not another on the same broker.",
        action: "Check sasl.enabled.mechanisms and the listener-prefixed override for the listener you are connecting to.",
      },
      {
        code: "56",
        name: "KAFKA_STORAGE_ERROR",
        meaning:
          "The broker could not read or write a log directory. With multiple log.dirs, a single failed directory takes only the partitions on it offline and leaves the broker running, which is a partial failure rather than a clean one.",
        action:
          "Check the broker's log directory state. A broker that is up with offline partitions is easy to miss in a health check that only asks whether the process is running.",
        command: `kafka-log-dirs.sh --bootstrap-server broker:9092 \\
  --describe --broker-list 1 | jq '.brokers[].logDirs[].error'`,
      },
      {
        code: "2",
        name: "CORRUPT_MESSAGE",
        meaning:
          "A CRC check failed, so the bytes on disk or on the wire are not the bytes that were written. Kafka checksums every batch, which is why this is detected rather than silently served.",
        action:
          "Usually hardware or a filesystem problem on that broker. The CRC32C calculator on this site can confirm a checksum against a captured batch.",
      },
    ],
  },
];
