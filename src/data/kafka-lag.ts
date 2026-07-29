// Consumer lag troubleshooting, for the reference page.
//
// The most important thing here is that **lag is a number of records, not a
// duration**, and the two are not interchangeable. A lag of a million on a topic
// receiving ten records a second is thirty hours behind; the same lag on a topic
// receiving a hundred thousand a second is ten seconds behind. Alerting on the
// record count alone is why lag alerts are mostly noise.
//
// The second is that **lag going up is not always the consumer's fault**. It is
// a difference between two rates, and the producer's rate is half of it.
//
// Grouped by what the shape of the lag graph tells you, because the shape is the
// diagnosis and the absolute number rarely is.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KAFKA_LAG_GROUPS: ReferenceGroup[] = [
  {
    title: "Read the shape before reading the number",
    blurb:
      "Lag is the difference between the log end offset and the committed offset. What it is doing over time tells you far more than what it is, and four shapes cover almost everything.",
    entries: [
      {
        code: "Flat and non-zero",
        meaning:
          "The consumer is keeping up exactly, and running a constant distance behind. This is the normal healthy state for a batching consumer and it is not a problem. The steady value is roughly the batch size times the number of batches in flight.",
        action:
          "Nothing. Alert on the trend and on the time-lag equivalent, not on the absolute record count, or this shape will page somebody every night.",
      },
      {
        code: "Rising steadily",
        meaning:
          "The consumer is slower than the producer. The gap grows at the difference between the two rates, so a consumer running at 90% of the incoming rate accumulates lag forever, slowly, and never recovers on its own.",
        action:
          "Compare the two rates before touching anything: if the producer rate went up, the consumer was never the problem. If it did not, the consumer got slower, and the usual causes are a downstream dependency slowing down or a deployment that added work per record.",
        command: `# consumer rate, from its own metrics
kafka.consumer:type=consumer-fetch-manager-metrics,client-id=*
  records-consumed-rate

# incoming rate, from the broker
kafka.server:type=BrokerTopicMetrics,name=MessagesInPerSec,topic=orders`,
      },
      {
        code: "Sawtooth, rising then dropping to zero",
        meaning:
          "The consumer catches up and falls behind repeatedly. Usually a scheduled burst from the producer, or a consumer that stops for a while and then drains. A rebalance produces exactly this shape too, because consumption stops for its duration and then the backlog is drained.",
        action:
          "Check the rebalance rate first. If the drops line up with rebalances the lag is a symptom and the rebalance is the problem. If they line up with a batch job on the producer side, the shape is expected and the question is only whether the peak is acceptable.",
        command: `kafka.consumer:type=consumer-coordinator-metrics,client-id=*
  rebalance-rate-per-hour
  failed-rebalance-rate-per-hour`,
      },
      {
        code: "Vertical jump",
        meaning:
          "Lag went from near zero to enormous in one step, which a slow consumer cannot do. Either the consumer stopped entirely, or the offset moved. The second is much more common than people expect: an offset reset, a new group id, or a topic recreated with the same name all produce a vertical jump.",
        action:
          "Check whether the group still has members before assuming a backlog. A group with no active members reports the whole topic as lag, which looks like a catastrophic backlog and is actually nothing consuming at all.",
        command: `kafka-consumer-groups.sh --bootstrap-server broker:9092 \\
  --describe --group my-group

# CONSUMER-ID empty on every row means nothing is consuming`,
      },
    ],
  },
  {
    title: "The consumer is slower than it should be",
    blurb:
      "Once the producer side is ruled out, these are the causes in roughly the order they turn out to be responsible.",
    entries: [
      {
        code: "Processing is synchronous and downstream is slow",
        meaning:
          "The poll loop spends its time waiting on a database, an HTTP call or a disk. Kafka is idle and the consumer is blocked. This is the single commonest cause and it does not show up in any Kafka metric, because from Kafka's point of view nothing is wrong.",
        action:
          "Measure the time inside the loop before tuning anything Kafka-side. If a downstream call takes 50 ms and there are 500 records in a batch, one poll takes 25 seconds however Kafka is configured. Batch the downstream call, or parallelise processing while keeping commits in order.",
      },
      {
        code: "Not enough consumers, or too few partitions",
        meaning:
          "A partition is consumed by exactly one member of a group, so parallelism is capped at the partition count. Adding consumers past that number changes nothing at all: they sit idle holding no assignment.",
        action:
          "Compare the member count with the partition count. If members equal partitions and lag is still growing, more partitions is the only way to add parallelism, and that is a topic change rather than a deployment.",
        command: `kafka-consumer-groups.sh --bootstrap-server broker:9092 \\
  --describe --group my-group | awk '{print $1, $2, $3, $7}'`,
      },
      {
        code: "One partition is hot",
        meaning:
          "Total lag looks bad and it is concentrated on one or two partitions. The cause is key skew: a single key, or a small set of them, carrying most of the traffic. The consumer of that partition is saturated while the others are idle, and adding consumers cannot help because the partition cannot be split.",
        action:
          "Look at lag per partition rather than the total. If it is skewed, the fix is on the producer side: a compound key, or a custom partitioner. It is not a consumer problem and no consumer setting will help.",
        command: `# per-partition lag, which the total hides
kafka-consumer-groups.sh --bootstrap-server broker:9092 \\
  --describe --group my-group \\
  | sort -k6 -n -r | head`,
      },
      {
        code: "Fetch settings starving the consumer",
        meaning:
          "fetch.min.bytes with fetch.max.wait.ms makes the broker wait for a full batch before responding. On a low-throughput topic that adds up to fetch.max.wait.ms of latency per fetch, for no benefit. On a high-throughput one, a max.partition.fetch.bytes that is too small means many small fetches instead of few large ones.",
        action:
          "Leave fetch.min.bytes at 1 unless throughput is high enough that the batching genuinely helps. Raise max.partition.fetch.bytes when records are large, and remember it has to be at least as large as the biggest record or the consumer stalls on that record forever.",
        command: `fetch.min.bytes=1
fetch.max.wait.ms=500
max.partition.fetch.bytes=1048576`,
      },
      {
        code: "Rebalances eating the time",
        meaning:
          "Every rebalance stops consumption, and under the default eager protocol it stops it for every member of the group. A group rebalancing every few minutes spends a large fraction of its time doing nothing, and the lag graph shows it as a sawtooth.",
        action:
          "Fix the rebalances rather than the lag. The lag is downstream of them and will not improve while the group is unstable.",
      },
    ],
  },
  {
    title: "Lag that is not really lag",
    blurb:
      "Four cases where the number is large and the consumer is fine. Each has cost somebody an afternoon.",
    entries: [
      {
        code: "The group has no members",
        meaning:
          "A group with nothing running reports every uncommitted record as lag, so a stopped consumer looks identical to a hopelessly backlogged one. The CONSUMER-ID column is empty in that case, which is the only thing that distinguishes them.",
        action:
          "Check for members before treating it as a backlog. This is the single commonest false alarm in lag monitoring.",
      },
      {
        code: "Transactional producer, read_committed consumer",
        meaning:
          "A consumer with isolation.level=read_committed cannot advance past an open transaction, so lag includes everything after the oldest in-flight transaction. A long-running transaction therefore shows as lag that the consumer is powerless to reduce.",
        action:
          "Look for a stuck transaction rather than a slow consumer. transaction.timeout.ms bounds how long this can last, and a producer that crashed mid-transaction holds the boundary until it expires.",
        command: `kafka-transactions.sh --bootstrap-server broker:9092 list
kafka-transactions.sh --bootstrap-server broker:9092 \\
  describe --transactional-id my-producer-1`,
      },
      {
        code: "Lag on a compacted topic",
        meaning:
          "Compaction removes records from the middle of the log, so the difference between the end offset and the committed offset counts offsets that no longer exist. The consumer can be fully caught up and still report lag, permanently.",
        action:
          "Do not alert on absolute lag for a compacted topic. Alert on the consumer's own time-since-last-record instead, which is the only meaningful measure there.",
      },
      {
        code: "Offsets committed but records not processed",
        meaning:
          "The mirror image, and the dangerous one. With enable.auto.commit the consumer commits on a timer, so records can be committed before they are processed. Lag reads as zero while records are being lost on every restart.",
        action:
          "Zero lag is not evidence of correctness. If the processing has to be at-least-once, commit manually after the work, and understand that auto-commit gives at-most-once whatever the lag graph says.",
        command: `enable.auto.commit=false
# then, after the work has actually succeeded:
consumer.commitSync();`,
      },
    ],
  },
  {
    title: "Measuring it properly",
    blurb:
      "Two numbers matter and only one of them is what most dashboards show.",
    entries: [
      {
        code: "records-lag-max",
        meaning:
          "The consumer's own view of its worst partition's lag, exported over JMX. It is the cheapest measure and it needs no admin call, because the consumer already knows the log end offset from its last fetch response.",
        action:
          "Prefer this to polling the admin API from a sidecar. It is per-consumer and per-partition, so it also shows skew that a group total hides.",
        command: `kafka.consumer:type=consumer-fetch-manager-metrics,\\
  client-id=*,topic=*,partition=*
  records-lag
  records-lag-max`,
      },
      {
        code: "Time lag",
        meaning:
          "How far behind in seconds, rather than in records. Computed by comparing the timestamp of the last consumed record with now. This is what a service-level objective is actually written against, and it is the number a person can reason about.",
        action:
          "Alert on this rather than on record count. A record-count threshold has to be retuned every time throughput changes, and a time threshold does not.",
      },
    ],
  },
];
