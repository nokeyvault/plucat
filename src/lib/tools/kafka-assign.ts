// Two assignment visualizers: partition replicas across brokers, and partitions
// across the members of a consumer group.
//
// Both answer the same shape of question, which is why they share a module: an
// assignment is even or it is not, and a table of numbers hides that while a
// picture does not. Both also implement Kafka's actual algorithms rather than
// something plausible, because the point is to predict what the cluster will do.
//
// The partition side reads a real reassignment JSON or a kafka-topics --describe
// output. The consumer side computes what each of Kafka's three built-in assignors
// would produce, which is the only way to see that they disagree.

import type { Diagram, DiagramSegment, DiagramTone } from "./diagram";
import type { AnalysisResult, Finding } from "./findings";

const TONES: DiagramTone[] = ["brand", "sky", "violet", "emerald"];

const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

// ---------------------------------------------------------------------------
// 1. Partition replica assignment
// ---------------------------------------------------------------------------

export interface PartitionAssignment {
  topic: string;
  partition: number;
  /** In order. The first entry is the preferred leader, which matters. */
  replicas: number[];
  /** From a --describe paste, when it carried one. */
  isr?: number[];
  leader?: number;
}

/**
 * Assignments from either of the two things people have.
 *
 * A reassignment JSON is what kafka-reassign-partitions takes and produces. A
 * `kafka-topics --describe` output is what someone looking at a live cluster has.
 * Both are accepted because the question is the same either way.
 */
export function parseAssignments(src: string): { assignments: PartitionAssignment[]; unparsed: string[] } {
  const trimmed = src.trim();
  const unparsed: string[] = [];

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { partitions?: unknown };
      const list = Array.isArray(parsed.partitions) ? parsed.partitions : [];
      const assignments: PartitionAssignment[] = [];
      for (const entry of list) {
        if (entry === null || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const topic = typeof record.topic === "string" ? record.topic : null;
        const partition = typeof record.partition === "number" ? record.partition : null;
        const replicas = Array.isArray(record.replicas)
          ? record.replicas.filter((r): r is number => typeof r === "number")
          : [];
        if (topic === null || partition === null || replicas.length === 0) continue;
        assignments.push({ topic, partition, replicas });
      }
      return { assignments, unparsed };
    } catch (error) {
      return { assignments: [], unparsed: [`not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
    }
  }

  // kafka-topics --describe, whose partition lines look like:
  //   Topic: orders  Partition: 0  Leader: 1  Replicas: 1,2,3  Isr: 1,2,3
  const assignments: PartitionAssignment[] = [];
  const numbers = (value: string | undefined): number[] =>
    (value ?? "")
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((n) => Number.isFinite(n));

  for (const line of trimmed.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    // The topic-level summary line has no Partition:, so it is skipped rather than
    // reported: it is part of a valid paste.
    if (/^Topic:/.test(text) && !/Partition:/.test(text)) continue;

    const topic = /Topic:\s*(\S+)/.exec(text)?.[1];
    const partition = /Partition:\s*(\d+)/.exec(text)?.[1];
    const replicas = /Replicas:\s*([\d,]+)/.exec(text)?.[1];
    if (topic === undefined || partition === undefined || replicas === undefined) {
      unparsed.push(text.slice(0, 90));
      continue;
    }
    const leader = /Leader:\s*(-?\d+)/.exec(text)?.[1];
    const isr = /Isr:\s*([\d,]*)/.exec(text)?.[1];
    assignments.push({
      topic,
      partition: Number(partition),
      replicas: numbers(replicas),
      isr: isr === undefined ? undefined : numbers(isr),
      leader: leader === undefined ? undefined : Number(leader),
    });
  }

  return { assignments, unparsed };
}

export interface PartitionAssignInput {
  src: string;
  /** Broker id to rack, as `1=eu-west-1a` lines. Empty to skip rack analysis. */
  racks: Map<number, string>;
}

export interface PartitionAssignResult {
  brokers: number[];
  /** Replicas held per broker. */
  replicaLoad: Map<number, number>;
  /** Preferred leaderships per broker, which is the first replica in each list. */
  leaderLoad: Map<number, number>;
  /** Leaderships as they actually are, when a --describe paste supplied them. */
  actualLeaderLoad: Map<number, number> | null;
  replicationFactors: number[];
  /** Partitions whose replicas are not spread across the racks available. */
  rackViolations: PartitionAssignment[];
  /** Partitions with a replica listed twice, which Kafka rejects. */
  duplicateReplicas: PartitionAssignment[];
  /** Partitions whose leader is not their preferred leader. */
  notPreferred: PartitionAssignment[];
  /** Partitions with fewer in-sync replicas than replicas. */
  underReplicated: PartitionAssignment[];
}

export function computePartitionAssignment(
  assignments: PartitionAssignment[],
  racks: Map<number, string>,
): PartitionAssignResult {
  const replicaLoad = new Map<number, number>();
  const leaderLoad = new Map<number, number>();
  const actualLeaderLoad = new Map<number, number>();
  let sawActualLeader = false;

  const rackViolations: PartitionAssignment[] = [];
  const duplicateReplicas: PartitionAssignment[] = [];
  const notPreferred: PartitionAssignment[] = [];
  const underReplicated: PartitionAssignment[] = [];
  const replicationFactors: number[] = [];

  const rackCount = new Set([...racks.values()]).size;

  for (const assignment of assignments) {
    replicationFactors.push(assignment.replicas.length);

    for (const broker of assignment.replicas) {
      replicaLoad.set(broker, (replicaLoad.get(broker) ?? 0) + 1);
    }
    // The first replica is the preferred leader. Kafka's preferred leader election
    // moves leadership back to it, so the spread of first replicas is what
    // leadership settles to regardless of where it happens to be now.
    const preferred = assignment.replicas[0];
    if (preferred !== undefined) leaderLoad.set(preferred, (leaderLoad.get(preferred) ?? 0) + 1);

    if (assignment.leader !== undefined && assignment.leader >= 0) {
      sawActualLeader = true;
      actualLeaderLoad.set(assignment.leader, (actualLeaderLoad.get(assignment.leader) ?? 0) + 1);
      if (assignment.leader !== preferred) notPreferred.push(assignment);
    }

    if (new Set(assignment.replicas).size !== assignment.replicas.length) {
      duplicateReplicas.push(assignment);
    }

    if (rackCount > 1) {
      const used = new Set(
        assignment.replicas.map((broker) => racks.get(broker)).filter((rack): rack is string => rack !== undefined),
      );
      // A partition should span as many racks as it can: min(replicationFactor,
      // rackCount). Fewer means a single rack failure can take the partition below
      // min.insync.replicas, or take it out entirely.
      if (used.size < Math.min(assignment.replicas.length, rackCount)) {
        rackViolations.push(assignment);
      }
    }

    if (assignment.isr !== undefined && assignment.isr.length < assignment.replicas.length) {
      underReplicated.push(assignment);
    }
  }

  const brokers = [...new Set([...replicaLoad.keys()])].sort((a, b) => a - b);

  return {
    brokers,
    replicaLoad,
    leaderLoad,
    actualLeaderLoad: sawActualLeader ? actualLeaderLoad : null,
    replicationFactors,
    rackViolations,
    duplicateReplicas,
    notPreferred,
    underReplicated,
  };
}

/**
 * Spread as a ratio of the busiest broker to the quietest, 1 being perfect.
 *
 * Infinity means a broker carries none at all while another carries some, which is
 * the *worst* case rather than an unmeasurable one. The first version of this
 * treated it as unmeasurable and the callers guarded on `Number.isFinite`, which
 * meant the single most extreme imbalance, one broker leading every partition,
 * produced no finding at all. Callers must use `skewIsBad` rather than comparing
 * the number themselves.
 */
const skew = (load: Map<number, number>, brokers: number[]): number => {
  if (brokers.length === 0) return 1;
  const values = brokers.map((broker) => load.get(broker) ?? 0);
  const max = Math.max(...values);
  const min = Math.min(...values);
  return min === 0 ? (max === 0 ? 1 : Infinity) : max / min;
};

/** Whether a skew is worth reporting. Infinity counts, and is the worst of them. */
const skewIsBad = (value: number): boolean => !Number.isFinite(value) || value > 1.5;

/** A skew for prose, since "Infinityx" is not a sentence. */
const skewText = (value: number): string =>
  Number.isFinite(value) ? `${value.toFixed(2)}x` : "entirely on some brokers and not at all on others";

export function analyzePartitionAssignment(input: PartitionAssignInput): AnalysisResult {
  const { assignments, unparsed } = parseAssignments(input.src);

  if (assignments.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No partition assignments found",
        detail:
          "Paste a reassignment JSON, the kind kafka-reassign-partitions takes, or the output of kafka-topics --describe. Both are accepted and the analysis is the same.",
      },
      findings: unparsed.length === 0 ? [] : [
        {
          id: "KASSIGN_UNPARSED",
          severity: "high",
          lens: "validity",
          title: "Nothing in the input could be read as a partition assignment",
          resource: "input",
          detail: `First unreadable line: ${unparsed[0]}`,
          fix: "Paste kafka-topics --describe output unmodified, or a reassignment JSON with a partitions array.",
        },
      ],
    };
  }

  const r = computePartitionAssignment(assignments, input.racks);
  const findings: Finding[] = [];
  const lines: string[] = [];

  const topics = [...new Set(assignments.map((a) => a.topic))];
  const replicaSkew = skew(r.replicaLoad, r.brokers);
  const leaderSkew = skew(r.leaderLoad, r.brokers);

  lines.push(`${plural(assignments.length, "partition")} across ${plural(r.brokers.length, "broker")}`);
  lines.push("=".repeat(52));
  lines.push("");
  lines.push(`${"Broker".padEnd(8)}  ${"Replicas".padEnd(9)}  ${"Preferred".padEnd(10)}  ${r.actualLeaderLoad === null ? "" : "Leading now"}  Rack`);
  lines.push(`${"-".repeat(8)}  ${"-".repeat(9)}  ${"-".repeat(10)}  ${r.actualLeaderLoad === null ? "" : "-".repeat(11)}  ----`);
  for (const broker of r.brokers) {
    const replicas = r.replicaLoad.get(broker) ?? 0;
    const preferred = r.leaderLoad.get(broker) ?? 0;
    const actual = r.actualLeaderLoad?.get(broker) ?? 0;
    lines.push(
      `${String(broker).padEnd(8)}  ${String(replicas).padEnd(9)}  ${String(preferred).padEnd(10)}  ` +
        `${r.actualLeaderLoad === null ? "" : String(actual).padEnd(11)}  ${input.racks.get(broker) ?? "(none given)"}`,
    );
  }

  lines.push("");
  lines.push(`Topics                ${topics.join(", ")}`);
  lines.push(`Replication factors   ${[...new Set(r.replicationFactors)].sort((a, b) => a - b).join(", ")}`);
  lines.push(`Replica spread        ${skewText(replicaSkew)}`);
  lines.push(`Leadership spread     ${skewText(leaderSkew)}`);

  // --- findings ---

  if (r.duplicateReplicas.length > 0) {
    findings.push({
      id: "KASSIGN_DUPLICATE_REPLICA",
      severity: "critical",
      lens: "validity",
      title: `${plural(r.duplicateReplicas.length, "partition")} list the same broker twice`,
      resource: `${r.duplicateReplicas[0].topic}-${r.duplicateReplicas[0].partition}`,
      detail:
        "Two replicas of one partition cannot live on the same broker, and Kafka rejects a reassignment that says otherwise. It buys no durability either: both copies would be lost together.",
      fix: "Give each partition distinct broker ids. The reassignment JSON generator on this site produces a spread that cannot do this.",
    });
  }

  // Leadership skew is the one that matters and the one a replica-count check
  // misses entirely: replicas can be perfectly even while every first replica is
  // the same broker, which puts all the read and write traffic on it.
  if (skewIsBad(leaderSkew) && r.brokers.length > 1) {
    findings.push({
      id: "KASSIGN_LEADER_SKEW",
      severity: "high",
      lens: "reliability",
      title: Number.isFinite(leaderSkew)
        ? `Preferred leadership is ${leaderSkew.toFixed(2)}x heavier on the busiest broker than the quietest`
        : "Preferred leadership sits entirely on some brokers and not at all on others",
      resource: "leadership",
      detail:
        "Every produce and every consumer fetch for a partition goes to its leader, so leadership is the load. Replica counts can be perfectly even while leadership is not, because leadership follows the first entry in each replica list, and a preferred leader election moves it back to exactly that spread. A cluster balanced by replica count and unbalanced by leadership fails at its busiest broker.",
      fix: "Rotate the first replica across brokers rather than only distributing the sets. Run kafka-leader-election with the preferred strategy after a reassignment, since leadership does not move on its own.",
    });
  } else if (skewIsBad(replicaSkew) && r.brokers.length > 1) {
    findings.push({
      id: "KASSIGN_REPLICA_SKEW",
      severity: "medium",
      lens: "cost",
      title: Number.isFinite(replicaSkew)
        ? `Replicas are ${replicaSkew.toFixed(2)}x heavier on the busiest broker than the quietest`
        : "Some brokers hold replicas and others hold none",
      resource: "replicas",
      detail:
        "Replica count drives disk and replication traffic rather than client traffic. Uneven is survivable and means the busiest broker fills its disk first, which is the failure that stops writes rather than slowing them.",
      fix: "Rebalance with a reassignment. The disk and retention calculator on this site sizes what each broker needs.",
    });
  }

  if (r.rackViolations.length > 0) {
    findings.push({
      id: "KASSIGN_RACK",
      severity: "high",
      lens: "reliability",
      title: `${plural(r.rackViolations.length, "partition")} do not spread across the racks available`,
      resource: `${r.rackViolations[0].topic}-${r.rackViolations[0].partition}`,
      detail:
        "With broker.rack set, Kafka spreads replicas across racks when it creates a topic, but a manual reassignment can undo that and nothing recomputes it. A partition whose replicas share a rack loses every copy when that rack does, and with min.insync.replicas=2 it stops accepting writes as soon as the rack goes rather than degrading.",
      fix: "Reassign so each partition uses as many distinct racks as its replication factor allows. Rack awareness is per topic creation, not a standing invariant the cluster maintains.",
    });
  }

  if (r.underReplicated.length > 0) {
    findings.push({
      id: "KASSIGN_UNDER_REPLICATED",
      severity: "high",
      lens: "reliability",
      title: `${plural(r.underReplicated.length, "partition")} have fewer in-sync replicas than replicas`,
      resource: `${r.underReplicated[0].topic}-${r.underReplicated[0].partition}`,
      detail:
        "A replica outside the ISR is not counted for acks=all and cannot be elected leader without unclean election. If the count drops below min.insync.replicas the partition stops accepting writes, which is the intended behaviour and looks like a producer failure.",
      fix: "Find why the followers are behind before changing any setting: usually the leader is saturated or the follower is doing something else. Lowering min.insync.replicas to restore writes trades exactly the durability it was set for.",
    });
  }

  if (r.notPreferred.length > 0) {
    findings.push({
      id: "KASSIGN_NOT_PREFERRED",
      severity: "medium",
      lens: "reliability",
      title: `${plural(r.notPreferred.length, "partition")} are led by something other than their preferred leader`,
      resource: `${r.notPreferred[0].topic}-${r.notPreferred[0].partition}`,
      detail:
        "Normal after a broker restart: leadership moved and does not move back on its own unless auto.leader.rebalance.enable is on, which it is by default but which only acts on its own schedule. Until it does, the actual leadership spread is what the cluster is carrying, and it can be much worse than the preferred spread.",
      fix: "Run kafka-leader-election with the preferred strategy, or wait for the automatic rebalance. Compare the two leadership columns above to see how much difference it would make.",
    });
  }

  const factors = new Set(r.replicationFactors);
  if (factors.size > 1) {
    findings.push({
      id: "KASSIGN_MIXED_RF",
      severity: "medium",
      lens: "reliability",
      title: `Replication factors are not uniform: ${[...factors].sort((a, b) => a - b).join(", ")}`,
      resource: "replication factor",
      detail:
        "Different partitions of the same topic with different replication factors is legal and almost never intended. It usually means a reassignment was applied to some partitions and not others, which leaves the topic's durability defined by its weakest partition rather than its stated factor.",
      fix: "Reassign the short partitions up to the intended factor.",
    });
  }
  if (factors.has(1)) {
    findings.push({
      id: "KASSIGN_RF_ONE",
      severity: "critical",
      lens: "reliability",
      title: "Some partitions have a single replica",
      resource: "replication factor",
      detail:
        "One replica means one broker restart takes the partition offline and one disk failure loses it permanently. acks=all cannot help: there is nothing to replicate to, so an acknowledged write is on exactly one disk.",
      fix: "Reassign to at least 3 replicas with min.insync.replicas=2, which tolerates one broker being down while keeping writes durable.",
    });
  }

  if (unparsed.length > 0) {
    findings.push({
      id: "KASSIGN_UNPARSED",
      severity: "low",
      lens: "validity",
      title: `${plural(unparsed.length, "line")} could not be read and were skipped`,
      resource: "input",
      detail: `Skipped rather than guessed at. First one: ${unparsed[0]}`,
      fix: "Header and summary lines in a --describe paste are expected here and can be ignored.",
    });
  }

  const serious = findings.filter((f) => f.severity !== "info" && f.severity !== "low");

  return {
    verdict: {
      ok: serious.length === 0,
      title: `${plural(assignments.length, "partition")} across ${plural(r.brokers.length, "broker")}, leadership ${skewText(leaderSkew)}`,
      detail:
        serious.length === 0
          ? "Replicas and preferred leadership are both spread evenly enough, no partition shares a rack unnecessarily, and no partition lists a broker twice."
          : "Leadership spread is the figure that matters most: every produce and fetch goes to a leader, so a cluster even on replicas and uneven on leadership fails at its busiest broker.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Load per broker",
    formattedNote:
      "Preferred leadership is the first entry in each replica list, which is where a preferred leader election puts leadership back. When a --describe paste supplies the current leaders, both are shown so the gap between them is visible.",
    formattedApply: false,
    diagram: partitionAssignmentDiagram(assignments, input.racks),
  };
}

export function partitionAssignmentDiagram(
  assignments: PartitionAssignment[],
  racks: Map<number, string>,
): Diagram | undefined {
  const r = computePartitionAssignment(assignments, racks);
  if (r.brokers.length === 0) return undefined;

  const segments: DiagramSegment[] = r.brokers.map((broker, i) => ({
    label: `broker ${broker}: ${r.replicaLoad.get(broker) ?? 0}`,
    size: r.replicaLoad.get(broker) ?? 0,
    tone: TONES[i % TONES.length],
    title: `${plural(r.replicaLoad.get(broker) ?? 0, "replica")}, ${plural(r.leaderLoad.get(broker) ?? 0, "preferred leadership")}${
      racks.has(broker) ? `, rack ${racks.get(broker)}` : ""
    }`,
  }));

  const maxLeader = Math.max(1, ...r.brokers.map((b) => r.leaderLoad.get(b) ?? 0));

  return {
    start: "0",
    end: `${plural(assignments.length * (r.replicationFactors[0] ?? 1), "replica")}`,
    segments: segments.filter((s) => s.size > 0),
    // Leadership on its own axis, because it is a different quantity from replica
    // count and the whole point is that the two can disagree.
    tracks: {
      axisStart: 0,
      axisSize: maxLeader,
      rows: r.brokers.map((broker, i) => ({
        label: `broker ${broker} leads`,
        spans: [
          {
            start: 0,
            size: r.leaderLoad.get(broker) ?? 0,
            tone: TONES[i % TONES.length],
            title: `${plural(r.leaderLoad.get(broker) ?? 0, "partition")} where broker ${broker} is the preferred leader`,
          },
        ],
      })),
    },
    caption: `The bar is replicas per broker; the rows are preferred leaderships. Even bars with uneven rows is the case a replica-count check misses.`,
  };
}

// ---------------------------------------------------------------------------
// 2. Consumer group assignment
// ---------------------------------------------------------------------------

export type Assignor = "range" | "roundrobin" | "sticky";

export interface GroupAssignInput {
  /** Member ids, in the order the coordinator would see them. */
  members: string[];
  /** Topic to partition count. */
  topics: Map<string, number>;
  assignor: Assignor;
}

export interface MemberAssignment {
  member: string;
  /** `topic-partition` strings, in assignment order. */
  partitions: string[];
}

/**
 * RangeAssignor.
 *
 * Per topic, members are sorted and each takes a contiguous block. Kafka's
 * implementation gives the first `partitions % members` members one extra
 * partition each. The consequence that surprises people is that it is per topic,
 * so with several topics of the same size the same member gets the first block of
 * every one: subscribe to five 3-partition topics with 3 members and member 0
 * holds partition 0 of all five.
 */
export const assignRange = (members: string[], topics: Map<string, number>): MemberAssignment[] => {
  const sorted = [...members].sort();
  const result = new Map<string, string[]>(sorted.map((m) => [m, []]));

  for (const [topic, count] of [...topics.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const per = Math.floor(count / sorted.length);
    const extra = count % sorted.length;
    let next = 0;
    for (const [i, member] of sorted.entries()) {
      const take = per + (i < extra ? 1 : 0);
      for (let k = 0; k < take; k += 1) {
        result.get(member)?.push(`${topic}-${next}`);
        next += 1;
      }
    }
  }
  return sorted.map((member) => ({ member, partitions: result.get(member) ?? [] }));
};

/**
 * RoundRobinAssignor.
 *
 * Every topic partition across all subscribed topics is laid out in one list and
 * dealt round robin to sorted members. Spreads better than range across multiple
 * topics, and moves nearly everything on any membership change, because the deal
 * shifts by one.
 */
export const assignRoundRobin = (members: string[], topics: Map<string, number>): MemberAssignment[] => {
  const sorted = [...members].sort();
  const result = new Map<string, string[]>(sorted.map((m) => [m, []]));
  const all: string[] = [];
  for (const [topic, count] of [...topics.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    for (let p = 0; p < count; p += 1) all.push(`${topic}-${p}`);
  }
  for (const [i, partition] of all.entries()) {
    result.get(sorted[i % sorted.length])?.push(partition);
  }
  return sorted.map((member) => ({ member, partitions: result.get(member) ?? [] }));
};

/**
 * StickyAssignor and CooperativeStickyAssignor, on a first assignment.
 *
 * With no previous assignment to preserve, sticky aims for maximum balance: it
 * deals partitions to whichever member currently holds fewest. On a first
 * assignment that produces the same shape as round robin; the difference appears
 * on the *second* assignment, where sticky keeps members on the partitions they
 * already had and round robin does not. That is what this tool can and cannot show,
 * and the report says so rather than implying stickiness is visible here.
 */
export const assignSticky = (members: string[], topics: Map<string, number>): MemberAssignment[] => {
  const sorted = [...members].sort();
  const result = new Map<string, string[]>(sorted.map((m) => [m, []]));
  const all: string[] = [];
  for (const [topic, count] of [...topics.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    for (let p = 0; p < count; p += 1) all.push(`${topic}-${p}`);
  }
  for (const partition of all) {
    // Fewest first, and the lowest member id breaks a tie, which keeps the result
    // deterministic rather than dependent on Map iteration order.
    let chosen = sorted[0];
    for (const member of sorted) {
      if ((result.get(member)?.length ?? 0) < (result.get(chosen)?.length ?? 0)) chosen = member;
    }
    result.get(chosen)?.push(partition);
  }
  return sorted.map((member) => ({ member, partitions: result.get(member) ?? [] }));
};

const ASSIGNORS: Record<Assignor, (m: string[], t: Map<string, number>) => MemberAssignment[]> = {
  range: assignRange,
  roundrobin: assignRoundRobin,
  sticky: assignSticky,
};

const ASSIGNOR_CLASS: Record<Assignor, string> = {
  range: "org.apache.kafka.clients.consumer.RangeAssignor",
  roundrobin: "org.apache.kafka.clients.consumer.RoundRobinAssignor",
  sticky: "org.apache.kafka.clients.consumer.CooperativeStickyAssignor",
};

export function analyzeGroupAssignment(input: GroupAssignInput): AnalysisResult {
  const members = input.members.filter((m) => m.trim() !== "");
  const totalPartitions = [...input.topics.values()].reduce((sum, n) => sum + n, 0);

  if (members.length === 0 || input.topics.size === 0) {
    return {
      verdict: {
        ok: false,
        title: "Give at least one member and one topic",
        detail:
          "Enter one member per line, and the topics with their partition counts as `orders=12` lines. The three built-in assignors produce different assignments from the same input, which is the point of comparing them.",
      },
      findings: [],
    };
  }

  const chosen = ASSIGNORS[input.assignor](members, input.topics);
  const findings: Finding[] = [];
  const lines: string[] = [];

  const counts = chosen.map((a) => a.partitions.length);
  const max = Math.max(...counts);
  const min = Math.min(...counts);
  const idle = chosen.filter((a) => a.partitions.length === 0);

  lines.push(`${ASSIGNOR_CLASS[input.assignor]}`);
  lines.push("=".repeat(Math.min(72, ASSIGNOR_CLASS[input.assignor].length)));
  lines.push("");
  const width = Math.max(6, ...members.map((m) => m.length));
  for (const assignment of chosen) {
    lines.push(
      `${assignment.member.padEnd(width)}  ${String(assignment.partitions.length).padStart(3)}  ${
        assignment.partitions.length === 0 ? "(nothing)" : assignment.partitions.join(" ")
      }`,
    );
  }

  // The comparison is the product: the same group under all three, so the choice
  // can be made on the numbers rather than on a default.
  lines.push("");
  lines.push("Same group under each assignor");
  lines.push("------------------------------");
  for (const name of ["range", "roundrobin", "sticky"] as Assignor[]) {
    const result = ASSIGNORS[name](members, input.topics);
    const sizes = result.map((a) => a.partitions.length);
    const idleHere = sizes.filter((n) => n === 0).length;
    lines.push(
      `${name.padEnd(12)}  spread ${Math.min(...sizes)} to ${Math.max(...sizes)}` +
        `${idleHere > 0 ? `, ${plural(idleHere, "idle member")}` : ""}`,
    );
  }

  // --- findings ---

  if (idle.length > 0) {
    findings.push({
      id: "KGASSIGN_IDLE",
      severity: "high",
      lens: "cost",
      title: `${plural(idle.length, "member")} would be assigned nothing`,
      resource: idle[0].member,
      detail: `There are ${totalPartitions} partitions and ${members.length} members, so ${idle.length} cannot receive any. An idle member still joins every rebalance and still counts toward the join barrier, so it adds rebalance time and consumes nothing. Partitions are the ceiling on consumer parallelism and cannot be reduced later.`,
      fix: `Run ${totalPartitions} consumers or fewer, or add partitions. The partition calculator on this site sizes the count against consumer count as well as throughput.`,
    });
  }

  if (max > min * 2 && min > 0) {
    findings.push({
      id: "KGASSIGN_UNEVEN",
      severity: "medium",
      lens: "cost",
      title: `The busiest member has ${max} partitions and the quietest has ${min}`,
      resource: "assignment",
      detail:
        "With RangeAssignor this is expected rather than a bug: it assigns per topic, so remainders accumulate on the same early members instead of averaging out. Across several topics of similar size the first member ends up with the first partition of every one.",
      fix: "RoundRobinAssignor or CooperativeStickyAssignor spread better across multiple topics. The comparison above shows what each would give for this exact group.",
    });
  }

  if (input.assignor === "range" && input.topics.size > 1) {
    findings.push({
      id: "KGASSIGN_RANGE_MULTITOPIC",
      severity: "medium",
      lens: "cost",
      title: `RangeAssignor with ${plural(input.topics.size, "topic")} concentrates the low partitions on the first members`,
      resource: "partition.assignment.strategy",
      detail:
        "Range works per topic and starts from the first member every time. Subscribe to several topics of the same size and the first member holds partition 0 of all of them, which matters when partition 0 is hot: a keyed topic with a skewed key space puts that skew on one consumer repeatedly.",
      fix: "Use CooperativeStickyAssignor, which balances across the whole subscription and also revokes only what moves during a rebalance.",
    });
  }

  if (input.assignor === "sticky") {
    findings.push({
      id: "KGASSIGN_STICKY_FIRST",
      severity: "info",
      lens: "validity",
      title: "Stickiness is not visible in a first assignment",
      resource: "partition.assignment.strategy",
      detail:
        "With no previous assignment to preserve, the sticky assignors aim purely for balance and produce the same shape as round robin. Their advantage appears on the second assignment, where they keep members on the partitions they already had and round robin does not, which for a stateful consumer is the difference between keeping a warm cache and rebuilding it.",
      fix: "Nothing to change. This tool shows the balance, not the stickiness, and the balance is only half of why the sticky assignors are the right default.",
    });
  }

  if (input.assignor === "roundrobin" || input.assignor === "range") {
    findings.push({
      id: "KGASSIGN_EAGER",
      severity: "medium",
      lens: "reliability",
      title: `${input.assignor === "range" ? "RangeAssignor" : "RoundRobinAssignor"} uses the eager protocol, so every rebalance stops the whole group`,
      resource: "partition.assignment.strategy",
      detail:
        "Eager rebalancing revokes every partition from every member before reassigning, including partitions that end up back with the same consumer. CooperativeStickyAssignor revokes only what actually moves and pays for it with a second round.",
      fix: "Move to CooperativeStickyAssignor. The switch needs a rolling restart with both assignors listed before the old one is removed, which the consumer config generator on this site emits, and the rebalance duration estimator quantifies what it saves.",
    });
  }

  const serious = findings.filter((f) => f.severity !== "info");

  return {
    verdict: {
      ok: serious.length === 0,
      title: `${plural(totalPartitions, "partition")} across ${plural(members.length, "member")}, ${min} to ${max} each`,
      detail:
        serious.length === 0
          ? "Every member has work and the spread is even. The comparison below shows what the other two assignors would produce for the same group."
          : "The three assignors give different answers for the same group, so the spread below is a consequence of the strategy rather than of the numbers.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Assignment",
    formattedNote:
      "Kafka's own algorithms: range assigns contiguous blocks per topic, round robin deals every partition across all topics in turn, and sticky fills the emptiest member. Member ids are sorted, as the coordinator sorts them, so the result is what the group would actually get.",
    formattedApply: false,
    diagram: groupAssignmentDiagram(input),
  };
}

export function groupAssignmentDiagram(input: GroupAssignInput): Diagram | undefined {
  const members = input.members.filter((m) => m.trim() !== "");
  if (members.length === 0 || input.topics.size === 0) return undefined;

  const chosen = ASSIGNORS[input.assignor](members, input.topics);
  const total = chosen.reduce((sum, a) => sum + a.partitions.length, 0);
  if (total === 0) return undefined;

  const segments: DiagramSegment[] = chosen.map((assignment, i) => ({
    label: `${assignment.member}: ${assignment.partitions.length}`,
    size: assignment.partitions.length,
    tone: TONES[i % TONES.length],
    title:
      assignment.partitions.length === 0
        ? `${assignment.member} is assigned nothing`
        : `${assignment.member}: ${assignment.partitions.join(" ")}`,
  }));

  const maxSize = Math.max(1, ...chosen.map((a) => a.partitions.length));

  return {
    start: "0",
    end: plural(total, "partition"),
    segments: segments.filter((s) => s.size > 0),
    // One row per assignor, so the three strategies line up on a shared axis and
    // the difference is a spatial fact rather than three tables to compare.
    tracks: {
      axisStart: 0,
      axisSize: maxSize,
      rows: (["range", "roundrobin", "sticky"] as Assignor[]).flatMap((name) => {
        const result = ASSIGNORS[name](members, input.topics);
        return [
          {
            label: name,
            spans: result.map((assignment, i) => ({
              start: 0,
              size: assignment.partitions.length,
              tone: TONES[i % TONES.length],
              title: `${name}: ${assignment.member} gets ${plural(assignment.partitions.length, "partition")}`,
            })),
          },
        ];
      }),
    },
    caption: `${plural(members.length, "member")} under ${input.assignor}. The rows are the three assignors on one axis: a longer row means one member carries more.`,
  };
}
