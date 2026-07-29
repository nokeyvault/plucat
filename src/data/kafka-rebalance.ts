// Consumer rebalance troubleshooting, for the reference page.
//
// The single most important thing here is that **most rebalance pain is a
// poll-loop problem, not a Kafka problem**. A consumer that is alive, connected
// and sending heartbeats still gets removed from the group when it takes longer
// than `max.poll.interval.ms` between calls to `poll()`, because the heartbeat
// thread and the processing thread are separate since 0.10.1 and only one of
// them proves the consumer is making progress.
//
// Grouped by the symptom you arrive with rather than by the setting, because the
// setting is what you leave with. The commonest arrival is a log line saying the
// group is rebalancing, which is not itself a fault: a rebalance on startup and
// on shutdown is how the protocol works.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KAFKA_REBALANCE_GROUPS: ReferenceGroup[] = [
  {
    title: "The consumer was removed while it was still running",
    blurb:
      "The commonest case by a wide margin, and the one whose log message is most misleading. The consumer is alive and heartbeating, and it is still evicted, because heartbeats prove liveness and only poll() proves progress. Since 0.10.1 those are two different threads and two different timeouts.",
    entries: [
      {
        code: "max.poll.interval.ms exceeded",
        name: "Member consumer-1 sending LeaveGroup request due to consumer poll timeout has expired",
        meaning:
          "The consumer took longer than max.poll.interval.ms, five minutes by default, between two calls to poll(). The heartbeat thread kept telling the coordinator the process was alive the whole time, so this is not a network problem and not a GC pause: the processing of one batch simply took too long. The consumer removes itself, the group rebalances, and the records it was working on are handed to somebody else and processed again.",
        action:
          "Reduce max.poll.records so a batch takes less time, or raise max.poll.interval.ms if the work genuinely is slow. Reducing the batch is almost always the better answer, because it also reduces how much is reprocessed when this does happen. If the work is unboundedly slow, such as an HTTP call with no timeout, no value of max.poll.interval.ms is correct and the call needs a timeout of its own.",
        command: `# how long a batch actually takes, from the consumer's own metrics
kafka.consumer:type=consumer-fetch-manager-metrics,client-id=*
  records-lag-max
kafka.consumer:type=consumer-coordinator-metrics,client-id=*
  last-poll-seconds-ago`,
      },
      {
        code: "session.timeout.ms exceeded",
        name: "Member is not a valid member of the group, or Attempt to heartbeat failed since group is rebalancing",
        meaning:
          "No heartbeat reached the coordinator within session.timeout.ms, 45 seconds by default since 3.0 and 10 seconds before it. This one really is liveness: the process was stopped, the network was partitioned, or the JVM was in a stop-the-world pause for longer than the timeout. It is a different failure from the poll timeout above and the fix is a different setting.",
        action:
          "Check for GC pauses first, because a long full GC is the commonest cause of a genuine heartbeat gap. heartbeat.interval.ms should stay at roughly a third of session.timeout.ms: raising the session timeout without raising the heartbeat interval only delays detection, and raising the heartbeat interval past a third of the session timeout means a single dropped heartbeat can evict the consumer.",
        command: `# GC pauses, which are the usual cause
jstat -gcutil <pid> 1000

# the two settings that have to move together
session.timeout.ms=45000
heartbeat.interval.ms=15000`,
      },
      {
        code: "Static membership",
        name: "group.instance.id",
        meaning:
          "Setting group.instance.id makes a consumer a static member. It keeps its partition assignment across a restart, and a restart within session.timeout.ms causes no rebalance at all. This is what makes a rolling deploy of a large consumer group survivable rather than a sequence of full rebalances.",
        action:
          "Set a stable, unique group.instance.id per instance, which a StatefulSet ordinal or a pod name gives you for free. Raise session.timeout.ms to comfortably exceed a normal restart, because that is the window in which no rebalance happens. Be aware of the trade: a static member that dies for real is not detected until the session timeout expires, so detection is deliberately slower.",
        command: `group.instance.id=consumer-\${POD_ORDINAL}
session.timeout.ms=120000`,
      },
    ],
  },
  {
    title: "The group rebalances constantly and never settles",
    blurb:
      "A group that is always rebalancing processes almost nothing, because every rebalance stops consumption for its duration. The cause is nearly always one member failing repeatedly rather than the group as a whole being unstable.",
    entries: [
      {
        code: "One slow member, whole group stalls",
        meaning:
          "With the default eager rebalancing every member gives up every partition at the start of a rebalance and waits for the whole group to re-join. So a single consumer that keeps exceeding max.poll.interval.ms stops the entire group, over and over. The other members are healthy and idle, which is why the logs look like a group-wide problem.",
        action:
          "Find the member that is leaving rather than tuning the group. The coordinator's log names it in the LeaveGroup line. Then switch to CooperativeStickyAssignor, which lets members keep the partitions they are not losing, so one failing consumer no longer stops the other nine.",
        command: `partition.assignment.strategy=\\
  org.apache.kafka.clients.consumer.CooperativeStickyAssignor

# the upgrade is two rolling restarts, not one:
# 1. deploy with [CooperativeSticky, Range] on every instance
# 2. deploy with [CooperativeSticky] alone`,
      },
      {
        code: "Rebalance on every deploy",
        meaning:
          "Without static membership, stopping an instance triggers a rebalance and starting it triggers another. A rolling deploy of ten instances therefore causes twenty rebalances, each one stopping consumption across the whole group under the eager protocol.",
        action:
          "Static membership plus cooperative rebalancing together make this a non-event. Alternatively raise group.initial.rebalance.delay.ms on the broker so that instances starting up in quick succession are batched into one rebalance rather than triggering one each, which is what that setting exists for.",
        command: `# broker side, batches startup joins
group.initial.rebalance.delay.ms=3000`,
      },
      {
        code: "Consumers outnumber partitions",
        meaning:
          "A partition is assigned to exactly one consumer in a group, so a group with more members than the topic has partitions leaves the surplus members idle forever. They are not broken and they are not doing anything, and adding more of them cannot help.",
        action:
          "Count the partitions. If throughput is the problem and the consumers are idle, the answer is more partitions, not more consumers. Increasing a topic's partition count is safe for a keyless topic and changes key-to-partition mapping for a keyed one, which matters if ordering per key is relied on.",
        command: `kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --topic orders | head -1

kafka-consumer-groups.sh --bootstrap-server broker:9092 \\
  --describe --group my-group`,
      },
    ],
  },
  {
    title: "Rebalances that are correct and still cost you",
    blurb:
      "Not every rebalance is a fault. These are the ones that are working as designed, and are worth understanding because the cost is real and the log line looks identical to a failure.",
    entries: [
      {
        code: "Eager against cooperative",
        name: "RangeAssignor and RoundRobinAssignor against CooperativeStickyAssignor",
        meaning:
          "Eager rebalancing revokes every partition from every member and reassigns from scratch, so consumption stops group-wide for the whole rebalance. Cooperative rebalancing revokes only the partitions that are actually moving, so members that keep their partitions never stop. On a large group the difference is between seconds of total stoppage and none.",
        action:
          "Move to CooperativeStickyAssignor. The upgrade needs two rolling restarts and cannot be done in one: first deploy every instance with both the cooperative and the old assignor listed, then deploy again with only the cooperative one. Skipping the intermediate step leaves the group unable to agree on a protocol.",
      },
      {
        code: "Regex subscription and metadata changes",
        meaning:
          "A consumer subscribed by pattern re-evaluates the pattern every metadata refresh, and a rebalance is triggered whenever the set of matching topics changes. On a cluster where topics are created routinely, that is a rebalance triggered by somebody else's deployment.",
        action:
          "Subscribe to an explicit list where the set is known. Where a pattern is genuinely needed, make it as narrow as possible and raise metadata.max.age.ms so the pattern is re-evaluated less often, accepting slower discovery of new topics as the trade.",
      },
      {
        code: "Partition count increased",
        meaning:
          "Adding partitions to a subscribed topic triggers a rebalance so the new partitions can be assigned. This is correct and unavoidable, and it is worth doing at a quiet moment rather than under load.",
        action:
          "Nothing to fix. Be aware that adding partitions to a keyed topic changes which partition a key lands on, so records for one key exist in two partitions from that moment and per-key ordering across the boundary is not preserved.",
      },
    ],
  },
  {
    title: "The settings, and how they relate to each other",
    blurb:
      "Four timeouts govern this and they are frequently changed one at a time, which usually moves the failure rather than fixing it. These are the relationships that have to hold.",
    entries: [
      {
        code: "heartbeat.interval.ms",
        meaning:
          "How often the background thread tells the coordinator this consumer is alive. Default 3 seconds.",
        action:
          "Keep it at about a third of session.timeout.ms. Higher and a single missed heartbeat can evict the consumer; much lower and it is pure chatter.",
      },
      {
        code: "session.timeout.ms",
        meaning:
          "How long the coordinator waits without a heartbeat before declaring the member dead. Default 45 seconds since 3.0, and 10 seconds before that, which is why an upgraded cluster suddenly tolerates longer GC pauses.",
        action:
          "Must sit between the broker's group.min.session.timeout.ms and group.max.session.timeout.ms, which default to 6 seconds and 30 minutes. A consumer configured outside that range is rejected at join with an error naming the bound.",
      },
      {
        code: "max.poll.interval.ms",
        meaning:
          "How long the consumer may go between poll() calls before removing itself. Default 5 minutes. This is the one that catches slow processing, and it is independent of the heartbeat.",
        action:
          "Set it against the worst case for one batch, not the average. Then set max.poll.records so the worst case is actually bounded, because an unbounded batch makes any value of this setting a guess.",
      },
      {
        code: "max.poll.records",
        meaning:
          "How many records one poll() returns. Default 500. It is the only lever that directly bounds how long a batch takes, and therefore the only one that makes max.poll.interval.ms a real guarantee rather than a hope.",
        action:
          "Divide max.poll.interval.ms by the per-record worst-case processing time and set this below the result, with margin. Lowering it is nearly always safer than raising the interval.",
        command: `# a batch must finish well inside the interval
max.poll.records * worst_case_ms_per_record
  <  max.poll.interval.ms`,
      },
    ],
  },
];
