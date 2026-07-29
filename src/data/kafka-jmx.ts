// Kafka JMX metrics, for the reference page.
//
// Kafka exposes several hundred MBeans and about fifteen of them answer the
// questions people actually have. A list padded to completeness is worse than no
// list, because the fifteen disappear into it.
//
// The single most important thing here is that **UnderReplicatedPartitions and
// UnderMinIsrPartitionCount mean completely different things**, and the second
// is the one that stops writes. An under-replicated partition is still accepting
// produces; an under-min-ISR partition with acks=all is not.
//
// Grouped by the question each metric answers, because the MBean name is what
// you leave with and the question is what you arrive with.

import type { ReferenceGroup } from "../components/ReferenceTable.astro";

export const KAFKA_JMX_GROUPS: ReferenceGroup[] = [
  {
    title: "Is the cluster healthy right now",
    blurb:
      "Four metrics answer this, and only one of them should ever be alerted on at a value other than zero. If you take nothing else from this page, take the difference between the first two.",
    entries: [
      {
        code: "UnderReplicatedPartitions",
        name: "kafka.server:type=ReplicaManager,name=UnderReplicatedPartitions",
        meaning:
          "Partitions whose ISR is smaller than the replication factor. A follower is behind or offline. Writes are still being accepted, including with acks=all, as long as the ISR still meets min.insync.replicas. This is the metric people alert on and it is the less urgent of the two.",
        action:
          "Expect a non-zero value during any rolling restart, and expect it to return to zero within replica.lag.time.max.ms of the broker coming back. Alert on it being non-zero for longer than that, not on it being non-zero.",
      },
      {
        code: "UnderMinIsrPartitionCount",
        name: "kafka.server:type=ReplicaManager,name=UnderMinIsrPartitionCount",
        meaning:
          "Partitions whose ISR has fallen below min.insync.replicas. This is the one that matters: a producer using acks=all gets NOT_ENOUGH_REPLICAS and the write is refused. Production has stopped for those partitions, even though every broker is up and the topic looks fine.",
        action:
          "Alert on any non-zero value, immediately. This is the difference between degraded and down, and it is invisible in UnderReplicatedPartitions when the replication factor and min.insync.replicas are close together.",
        command: `# which partitions, not just how many
kafka-topics.sh --bootstrap-server broker:9092 \\
  --describe --under-min-isr-partitions`,
      },
      {
        code: "OfflinePartitionsCount",
        name: "kafka.controller:type=KafkaController,name=OfflinePartitionsCount",
        meaning:
          "Partitions with no leader at all. Neither produce nor consume works for them. Only the active controller reports a meaningful value, so a dashboard summing this across brokers is wrong.",
        action:
          "Alert on any non-zero value. A brief spike during a controlled leader election is normal; anything sustained means replicas are genuinely unavailable.",
      },
      {
        code: "ActiveControllerCount",
        name: "kafka.controller:type=KafkaController,name=ActiveControllerCount",
        meaning:
          "One per broker, and the sum across the cluster must be exactly 1. Zero means no controller and no metadata changes can happen at all. More than one means split brain.",
        action:
          "Alert on the SUM across brokers not equalling 1. Alerting per broker is meaningless, because every healthy broker except one reports 0 legitimately.",
      },
    ],
  },
  {
    title: "Is a broker keeping up",
    blurb:
      "Request handler and network thread idle ratios are the two numbers that say whether a broker has headroom, and they are the two most often missing from a dashboard.",
    entries: [
      {
        code: "RequestHandlerAvgIdlePercent",
        name: "kafka.server:type=KafkaRequestHandlerPool,name=RequestHandlerAvgIdlePercent",
        meaning:
          "The fraction of time the request handler threads are idle, between 0 and 1. These threads do the actual work of a request once it has been read. Below about 0.3 the broker is saturated and latency climbs sharply.",
        action:
          "Alert below 0.3. The fix is more threads via num.io.threads, or less work: the usual hidden cause is a topic with far more partitions than it needs, since every partition is per-request work.",
      },
      {
        code: "NetworkProcessorAvgIdlePercent",
        name: "kafka.network:type=SocketServer,name=NetworkProcessorAvgIdlePercent",
        meaning:
          "The same measure for the threads that read and write sockets. A low value here with a healthy handler idle ratio points at the network layer rather than at the work: many small requests, or TLS overhead.",
        action:
          "Alert below 0.3. Raise num.network.threads, and look at whether clients are batching: a producer with linger.ms=0 and a small batch size generates many more requests than one that batches.",
      },
      {
        code: "RequestQueueSize",
        name: "kafka.network:type=RequestChannel,name=RequestQueueSize",
        meaning:
          "Requests waiting for a handler thread. A queue that is consistently non-empty means requests are arriving faster than they can be served, which is the same story the idle ratio tells and is often easier to see.",
        action:
          "Watch it alongside the idle percentages rather than on its own. It is capped by queued.max.requests, and hitting that cap means the broker stops reading from sockets, which clients see as a stall rather than an error.",
      },
      {
        code: "TotalTimeMs",
        name: "kafka.network:type=RequestMetrics,name=TotalTimeMs,request=Produce|FetchConsumer|FetchFollower",
        meaning:
          "End-to-end broker-side time per request type, with percentiles. The value is in the breakdown rather than the total: RequestQueueTimeMs means the broker is saturated, LocalTimeMs means disk, RemoteTimeMs means waiting for followers to acknowledge.",
        action:
          "When produce latency rises, read the components before changing anything. A high RemoteTimeMs is a replication problem and no amount of broker CPU will help it.",
        command: `kafka.network:type=RequestMetrics,name=RequestQueueTimeMs,request=Produce
kafka.network:type=RequestMetrics,name=LocalTimeMs,request=Produce
kafka.network:type=RequestMetrics,name=RemoteTimeMs,request=Produce
kafka.network:type=RequestMetrics,name=ResponseSendTimeMs,request=Produce`,
      },
    ],
  },
  {
    title: "Producer side",
    blurb:
      "Exported by the client, not the broker, so these need the application's own JMX. Three of them explain nearly every producer complaint.",
    entries: [
      {
        code: "record-error-rate",
        name: "kafka.producer:type=producer-metrics,client-id=*",
        meaning:
          "Records that failed permanently, after retries were exhausted. Any non-zero value here means data was dropped or an exception was raised in the application, depending on how the send callback is written.",
        action:
          "Alert on any non-zero value. Pair it with record-retry-rate: retries climbing while errors stay at zero is a cluster having a rough time and a producer coping, which is worth knowing before it stops coping.",
      },
      {
        code: "buffer-available-bytes",
        name: "kafka.producer:type=producer-metrics,client-id=*",
        meaning:
          "How much of buffer.memory is left. When it reaches zero, send() blocks for up to max.block.ms and then throws. That blocking is invisible in every other metric and shows up in the application as unexplained latency.",
        action:
          "Alert when it drops toward zero. It means the producer cannot send as fast as the application is producing, and the cause is upstream: broker saturation, or a network limit, or acks=all with a slow follower.",
      },
      {
        code: "record-queue-time-avg",
        name: "kafka.producer:type=producer-metrics,client-id=*",
        meaning:
          "How long a record waits in the accumulator before being sent. It is close to linger.ms when batching is working and much larger when the producer is backed up.",
        action:
          "Compare it against linger.ms. Substantially larger means the producer is not keeping up, and raising batch.size usually helps more than raising buffer.memory, which only delays the same wall.",
      },
    ],
  },
  {
    title: "Consumer side",
    blurb:
      "Also client-exported. The lag metric here is cheaper and more precise than anything polled from outside.",
    entries: [
      {
        code: "records-lag-max",
        name: "kafka.consumer:type=consumer-fetch-manager-metrics,client-id=*",
        meaning:
          "The consumer's own worst-partition lag, known for free from the last fetch response. It needs no admin call and it is per-partition, so it shows the skew a group total hides.",
        action:
          "Prefer this to an external lag exporter. Alert on the time equivalent rather than the record count, because a record threshold has to be retuned every time throughput changes.",
      },
      {
        code: "rebalance-rate-per-hour",
        name: "kafka.consumer:type=consumer-coordinator-metrics,client-id=*",
        meaning:
          "How often the group rebalances. Every rebalance stops consumption, and under the default eager protocol it stops it for every member.",
        action:
          "Alert on anything sustained above a handful per hour. Pair it with failed-rebalance-rate-per-hour, which distinguishes a group that is churning from one that cannot complete a rebalance at all.",
      },
      {
        code: "last-poll-seconds-ago",
        name: "kafka.consumer:type=consumer-coordinator-metrics,client-id=*",
        meaning:
          "Time since the last poll(). This is the number that max.poll.interval.ms is compared against, so watching it is how you see an eviction coming rather than reading about it afterwards.",
        action:
          "Alert when it approaches max.poll.interval.ms. That is the only warning you get before the consumer removes itself from the group.",
      },
      {
        code: "fetch-latency-avg",
        name: "kafka.consumer:type=consumer-fetch-manager-metrics,client-id=*",
        meaning:
          "How long a fetch takes. On a low-throughput topic this sits at fetch.max.wait.ms, because the broker is waiting for fetch.min.bytes that never arrives, and that is normal rather than a fault.",
        action:
          "Interpret it against fetch.min.bytes before treating it as latency. A value pinned at fetch.max.wait.ms means the setting, not the cluster.",
      },
    ],
  },
  {
    title: "Two traps in how these are collected",
    blurb:
      "Both cost more debugging time than any single metric on this page.",
    entries: [
      {
        code: "Per-topic metrics multiply",
        meaning:
          "BrokerTopicMetrics exists per topic as well as in aggregate, so a cluster with thousands of topics exports hundreds of thousands of time series. Scraping all of them costs real broker CPU and has taken clusters down on its own.",
        action:
          "Filter at the exporter rather than at the storage layer. The JMX Prometheus exporter's whitelist is evaluated before the MBean is read, which is what makes the difference.",
        command: `# jmx_exporter, filter before reading
whitelistObjectNames:
  - "kafka.server:type=ReplicaManager,*"
  - "kafka.controller:type=KafkaController,*"
  - "kafka.network:type=RequestMetrics,request=Produce,*"`,
      },
      {
        code: "Yammer against Kafka metrics",
        meaning:
          "Broker metrics come from two libraries. The older Yammer ones expose Count, MeanRate, OneMinuteRate and the percentiles; the newer Kafka ones expose a plain Value. A dashboard that reads Value from a Yammer meter gets nothing, silently.",
        action:
          "Check which attribute an MBean actually has before wiring it up. A panel showing no data is far more often the wrong attribute name than a broker that is not reporting.",
      },
    ],
  },
];
