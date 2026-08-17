// Postgres connection pool sizing, and reading an EXPLAIN plan.
//
// Two tools, one module, because both answer the same underlying question: what
// is this database actually going to do with the work you are giving it.
//
// **The pool arithmetic has one trap that dominates everything else.**
// `work_mem` is not per connection. It is per SORT OR HASH NODE, and a single
// query can have several. A query with three sorts and a hash join can use four
// times `work_mem` on its own, so the worst case is
// `max_connections x work_mem x nodes_per_query`, not `max_connections x
// work_mem`. Sizing on the second number is how a server with apparently
// generous headroom gets OOM-killed under load.
//
// The second is that a Postgres connection is a PROCESS, not a thread. Each one
// costs several megabytes before it does any work, and past a few hundred the
// scheduler spends more time switching than working. More connections makes a
// loaded database slower, which is the opposite of the instinct.
//
// **The EXPLAIN reader's trap is `loops`.** The time and row counts printed on a
// node are PER LOOP. A node showing 0.8 ms with loops=2000 took 1.6 seconds, and
// that is where the query went. Reading the number as a total is the single most
// common misreading of a plan, and it points the investigation at the wrong node.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = (p.get(key) ?? "").trim();
  if (raw === "") return fallback;
  const n = Number(raw.replace(/[, _]/g, ""));
  return Number.isFinite(n) ? n : fallback;
};
const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const v = (p.get(k) ?? "").trim().toLowerCase();
  return v === "" ? d : /^(yes|true|1)$/.test(v);
};
const int = (n: number): string => Math.round(n).toLocaleString("en-US");
const mb = (n: number): string => `${Math.round(n).toLocaleString("en-US")} MB`;
const gb = (n: number): string => `${(n / 1024).toFixed(1)} GB`;

// --- 1. connection pool sizing ------------------------------------------------

/** Per-backend cost before any query work, in MB. Measured range is 5 to 10. */
const BACKEND_BASE_MB = 7;

export function planConnectionPool(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to size", detail: "Describe the server and the workload." }, findings: [] };
  }

  const p = parseParams(input);
  const ramMb = Math.max(256, num(p, "ram-mb", 16384));
  const cores = Math.max(1, num(p, "cores", 8));
  const maxConnections = Math.max(1, num(p, "max-connections", 200));
  const workMemMb = Math.max(1, num(p, "work-mem-mb", 4));
  const sortNodes = Math.max(1, num(p, "sort-nodes", 3));
  const sharedBuffersMb = num(p, "shared-buffers-mb", Math.round(ramMb * 0.25));
  const maintenanceWorkMemMb = Math.max(1, num(p, "maintenance-work-mem-mb", 64));
  const autovacuumWorkers = Math.max(1, num(p, "autovacuum-workers", 3));
  const appInstances = Math.max(1, num(p, "app-instances", 4));
  const poolPerInstance = Math.max(1, num(p, "pool-per-instance", 20));
  const usesPgbouncer = yes(p, "pgbouncer", false);

  const findings: Finding[] = [];

  // The worst case, which is the number that matters for OOM.
  const backendBase = maxConnections * BACKEND_BASE_MB;
  const sortWorst = maxConnections * workMemMb * sortNodes;
  const maintenance = maintenanceWorkMemMb * autovacuumWorkers;
  const worstCase = sharedBuffersMb + backendBase + sortWorst + maintenance;
  const headroom = ramMb - worstCase;

  // What the application will actually open.
  const clientDemand = appInstances * poolPerInstance;

  if (worstCase > ramMb) {
    findings.push(f(
      "PG-POOL-OOM", "critical", "reliability",
      `Worst case is ${gb(worstCase)} against ${gb(ramMb)} of RAM`,
      "max_connections",
      `The dominant term is work_mem: ${int(maxConnections)} connections times ${mb(workMemMb)} times ${sortNodes} sort or hash nodes is ${gb(sortWorst)} on its own. work_mem is allocated PER NODE, not per connection, so a query with several sorts multiplies it, and nothing enforces a total.`,
      `Either lower max_connections to about ${int(Math.floor((ramMb - sharedBuffersMb - maintenance) / (BACKEND_BASE_MB + workMemMb * sortNodes)))}, or lower work_mem and raise it per session only for the queries that need it: SET LOCAL work_mem inside a transaction.`,
      `${mb(sharedBuffersMb)} shared_buffers + ${gb(backendBase)} backends + ${gb(sortWorst)} sorts + ${mb(maintenance)} maintenance`,
    ));
  } else if (headroom < ramMb * 0.15) {
    findings.push(f(
      "PG-POOL-TIGHT", "high", "reliability",
      `Only ${gb(headroom)} spare in the worst case, ${((headroom / ramMb) * 100).toFixed(0)}% of RAM`,
      "max_connections",
      "The operating system needs page cache to make shared_buffers effective, and Postgres relies on it heavily. A worst case that fits exactly leaves nothing for the filesystem cache, so read performance falls off well before memory runs out.",
      "Aim to leave a quarter of RAM outside the worst case.",
    ));
  }

  // Connections against cores: the real throughput limit.
  const cpuBound = cores * 2 + 1;
  if (maxConnections > cores * 8) {
    findings.push(f(
      "PG-POOL-TOO-MANY", "high", "cost",
      `${int(maxConnections)} connections on ${int(cores)} cores`,
      "max_connections",
      "A Postgres connection is an operating system process, not a thread. Past roughly two to four per core the server is not doing more work, it is switching between processes that are all waiting, and throughput falls while latency rises. This is why raising max_connections in response to connection errors usually makes the outage worse.",
      `For a CPU-bound workload the useful ceiling is around ${int(cpuBound)} active connections. Keep max_connections as a safety limit and control real concurrency in a pooler.`,
      `${(maxConnections / cores).toFixed(1)} connections per core`,
    ));
  }

  if (clientDemand > maxConnections && !usesPgbouncer) {
    findings.push(f(
      "PG-POOL-DEMAND-EXCEEDS", "critical", "reliability",
      `${int(appInstances)} instances times ${int(poolPerInstance)} connections is ${int(clientDemand)}, above max_connections of ${int(maxConnections)}`,
      "pool",
      "Application pools open their maximum eagerly under load, so the last instances to start get FATAL: sorry, too many clients already. It presents as a partial outage that moves between instances, and it gets worse as you scale out, which is the opposite of what scaling out is for.",
      `Either cut the per-instance pool to ${Math.max(1, Math.floor((maxConnections - 5) / appInstances))}, or put PgBouncer in front so instance count and backend count stop being the same number.`,
      `${int(clientDemand)} client connections against ${int(maxConnections)} server slots`,
    ));
  }

  if (clientDemand > cpuBound * 2 && !usesPgbouncer) {
    findings.push(f(
      "PG-POOL-NEEDS-POOLER", "high", "cost",
      `${int(clientDemand)} client connections for a server that can usefully run about ${int(cpuBound)} at once`,
      "pool",
      "Every idle connection still costs a process and its memory. A pooler in transaction mode lets hundreds of clients share a few dozen backends, because a client only holds one for the duration of a transaction rather than for the life of the connection.",
      "PgBouncer in transaction mode. Note what that breaks: session-level state does not survive, so SET, advisory locks, LISTEN and NOTIFY, and server-side prepared statements on older clients all need attention before switching.",
    ));
  }

  if (usesPgbouncer) {
    findings.push(f(
      "PG-PGBOUNCER-MODE", "info", "reliability",
      "PgBouncer in transaction mode does not preserve session state",
      "pgbouncer",
      "A client gets a different backend per transaction, so anything session-scoped is lost or leaks to another client: SET without LOCAL, advisory locks, LISTEN and NOTIFY, temporary tables, and server-side prepared statements unless the client and PgBouncer both support their reuse.",
      "Use SET LOCAL inside a transaction, take advisory locks transaction-scoped, and keep a separate session-mode pool for the few connections that genuinely need session state.",
    ));
  }

  if (sharedBuffersMb > ramMb * 0.4) {
    findings.push(f(
      "PG-SHARED-BUFFERS-HIGH", "medium", "cost",
      `shared_buffers is ${((sharedBuffersMb / ramMb) * 100).toFixed(0)}% of RAM`,
      "shared_buffers",
      "Postgres relies on the operating system page cache as a second tier, so a very large shared_buffers means the same pages are cached twice and the OS has less room to cache anything else. It also lengthens checkpoints.",
      "25% of RAM is the usual starting point, up to about 40% on a dedicated server with a well understood workload.",
    ));
  }

  if (workMemMb * sortNodes > 256) {
    findings.push(f(
      "PG-WORK-MEM-HIGH", "high", "reliability",
      `A single query could use ${mb(workMemMb * sortNodes)} of work_mem`,
      "work_mem",
      "work_mem applies per sort or hash node. A plan with several of them multiplies it, and a parallel query multiplies again per worker, so the real ceiling for one statement is higher than this figure.",
      "Keep the global work_mem small and raise it for the specific reports that need it with SET LOCAL inside their transaction.",
    ));
  }

  const panel = [
    `Server            ${gb(ramMb)} RAM, ${int(cores)} cores`,
    "",
    `shared_buffers    ${mb(sharedBuffersMb)}`,
    `backends          ${int(maxConnections)} x ${mb(BACKEND_BASE_MB)} = ${gb(backendBase)}`,
    `work_mem worst    ${int(maxConnections)} x ${mb(workMemMb)} x ${sortNodes} nodes = ${gb(sortWorst)}`,
    `maintenance       ${int(autovacuumWorkers)} x ${mb(maintenanceWorkMemMb)} = ${mb(maintenance)}`,
    `${"-".repeat(18)}${"-".repeat(20)}`,
    `worst case        ${gb(worstCase)}`,
    `spare             ${gb(headroom)}`,
    "",
    `useful concurrency  about ${int(cpuBound)} active connections on ${int(cores)} cores`,
    `client demand       ${int(appInstances)} instances x ${int(poolPerInstance)} = ${int(clientDemand)}`,
    `pooler              ${usesPgbouncer ? "PgBouncer in front" : "none, so clients connect directly"}`,
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that will take the database down`
        : `Worst case ${gb(worstCase)} of ${gb(ramMb)}, with ${gb(headroom)} spare`,
      detail: `work_mem is the dominant term at ${gb(sortWorst)}, because it is charged per sort node and not per connection.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Memory budget",
  };
}

export const POOL_SECTIONS: SpecSection[] = [
  {
    legend: "The server",
    fields: [
      { name: "ram-mb", label: "RAM, MB", type: "number", min: 256, value: 16384 },
      { name: "cores", label: "CPU cores", type: "number", min: 1, value: 8 },
    ],
  },
  {
    legend: "postgresql.conf",
    fields: [
      { name: "max-connections", label: "max_connections", type: "number", min: 1, value: 200 },
      {
        name: "work-mem-mb", label: "work_mem, MB", type: "number", min: 1, value: 4,
        hint: "Allocated PER SORT OR HASH NODE, not per connection. This is the setting that causes OOM.",
      },
      {
        name: "sort-nodes", label: "Sort or hash nodes in your heaviest query", type: "number", min: 1, value: 3,
        hint: "Count them in EXPLAIN. Each one can take a full work_mem, and a parallel query takes one per worker as well.",
      },
      { name: "shared-buffers-mb", label: "shared_buffers, MB", type: "number", min: 1, placeholder: "25% of RAM" },
      { name: "maintenance-work-mem-mb", label: "maintenance_work_mem, MB", type: "number", min: 1, value: 64 },
      { name: "autovacuum-workers", label: "autovacuum_max_workers", type: "number", min: 1, value: 3 },
    ],
  },
  {
    legend: "The application",
    fields: [
      { name: "app-instances", label: "Application instances", type: "number", min: 1, value: 4 },
      {
        name: "pool-per-instance", label: "Pool size per instance", type: "number", min: 1, value: 20,
        hint: "Pools open their maximum under load, so multiply this by the instance count and compare against max_connections.",
      },
      { name: "pgbouncer", label: "PgBouncer in front", type: "checkbox", checked: false },
    ],
  },
];

// --- 2. the EXPLAIN reader ----------------------------------------------------

export interface PlanNode {
  depth: number;
  label: string;
  /** Estimated rows, from `rows=` in the cost section. */
  estRows?: number;
  /** Actual rows PER LOOP, from the actual section. */
  actualRows?: number;
  /** Actual time per loop, in ms. */
  actualMs?: number;
  loops?: number;
  rowsRemovedByFilter?: number;
  /** A sort or hash that spilled to disk. */
  spilled?: string;
  raw: string;
}

/**
 * Parse the TEXT format of EXPLAIN, which is what people paste.
 *
 * Indentation gives the tree. Every line beginning with `->` after leading
 * whitespace is a child node; the first line is the root. JSON format would be
 * easier to parse and is not what anybody copies out of psql.
 */
export const parseExplain = (input: string): PlanNode[] => {
  const nodes: PlanNode[] = [];
  for (const line of input.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "") continue;

    const isNode = /^->/.test(trimmed) || (nodes.length === 0 && /\(cost=/.test(trimmed));
    if (isNode) {
      const indent = line.length - line.trimStart().length;
      const label = trimmed.replace(/^->\s*/, "").split("(")[0].trim();
      const est = /rows=(\d+)/.exec(trimmed);
      const actual = /actual time=([\d.]+)\.\.([\d.]+) rows=(\d+) loops=(\d+)/.exec(trimmed);
      nodes.push({
        depth: indent,
        label,
        estRows: est === null ? undefined : Number(est[1]),
        actualMs: actual === null ? undefined : Number(actual[2]),
        actualRows: actual === null ? undefined : Number(actual[3]),
        loops: actual === null ? undefined : Number(actual[4]),
        raw: trimmed,
      });
      continue;
    }

    // Detail lines attach to the node above them.
    const current = nodes[nodes.length - 1];
    if (current === undefined) continue;
    const removed = /Rows Removed by (?:Filter|Index Recheck): (\d+)/.exec(trimmed);
    if (removed !== null) current.rowsRemovedByFilter = Number(removed[1]);
    const disk = /(Sort Method: \S+ Disk|Disk: \d+kB|Buckets: \d+ +Batches: (?!1\b)\d+)/.exec(trimmed);
    if (disk !== null) current.spilled = disk[1];
  }
  return nodes;
};

export function readExplain(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to read", detail: "Paste the output of EXPLAIN (ANALYZE, BUFFERS)." }, findings: [] };
  }

  const nodes = parseExplain(input);
  if (nodes.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "That does not look like an EXPLAIN plan",
        detail: "Paste the text output of EXPLAIN or EXPLAIN ANALYZE, including the cost estimates in brackets.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const hasActuals = nodes.some((n) => n.actualMs !== undefined);

  if (!hasActuals) {
    findings.push(f(
      "PG-EXPLAIN-NO-ANALYZE", "high", "validity",
      "This is EXPLAIN without ANALYZE, so every number is an estimate",
      "plan",
      "The planner's row counts come from statistics that may be stale or wrong, and the costs are arbitrary units rather than time. A plan can look excellent and run badly, and there is no way to tell from this output which is happening.",
      "Run EXPLAIN (ANALYZE, BUFFERS) to get real times and real row counts. It executes the query, so use a transaction you roll back for anything that writes.",
    ));
  }

  // The loops trap: total time is per-loop time times loops.
  const looped = nodes
    .filter((n) => (n.loops ?? 1) > 1 && n.actualMs !== undefined)
    .map((n) => ({ node: n, total: (n.actualMs ?? 0) * (n.loops ?? 1) }))
    .sort((a, b) => b.total - a.total);
  if (looped.length > 0) {
    const worst = looped[0];
    findings.push(f(
      "PG-EXPLAIN-LOOPS", "high", "cost",
      `${worst.node.label} ran ${int(worst.node.loops ?? 1)} times, so its real total is ${worst.total.toFixed(1)} ms rather than ${(worst.node.actualMs ?? 0).toFixed(1)} ms`,
      worst.node.label,
      "Times and row counts on a node are PER LOOP. Multiplying by loops is the step people skip, and skipping it points the investigation at whichever node happens to show the largest per-loop number rather than at the one consuming the time.",
      "Multiply every looped node by its loop count before comparing. A node under a Nested Loop with thousands of loops is usually the answer, and the fix is an index that turns the inner side into a single lookup or a plan that hashes instead.",
      worst.node.raw.slice(0, 120),
    ));
  }

  // Estimates badly wrong: the planner is working from bad statistics.
  const misestimated = nodes.filter((n) => {
    if (n.estRows === undefined || n.actualRows === undefined) return false;
    const actualTotal = n.actualRows * (n.loops ?? 1);
    const estTotal = n.estRows * (n.loops ?? 1);
    if (actualTotal < 100 && estTotal < 100) return false;
    const ratio = Math.max(actualTotal, 1) / Math.max(estTotal, 1);
    return ratio > 10 || ratio < 0.1;
  });
  if (misestimated.length > 0) {
    const w = misestimated[0];
    findings.push(f(
      "PG-EXPLAIN-BAD-ESTIMATE", "high", "reliability",
      `${misestimated.length} node${misestimated.length === 1 ? "" : "s"} where the estimate is out by more than 10x, worst at ${w.label}`,
      w.label,
      `The planner estimated ${int(w.estRows ?? 0)} rows and got ${int(w.actualRows ?? 0)}. Every join method and order downstream is chosen from that number, so a bad estimate does not make one node slow, it makes the planner pick the wrong shape for the whole query.`,
      "ANALYZE the table. If it recurs, raise the statistics target on the column, and use CREATE STATISTICS for correlated columns, which is the usual cause when two predicates on the same table multiply out to a far smaller estimate than reality.",
      w.raw.slice(0, 120),
    ));
  }

  // A sequential scan discarding most of what it read.
  const wastefulScans = nodes.filter((n) =>
    /Seq Scan/.test(n.label) && (n.rowsRemovedByFilter ?? 0) > 1000
    && (n.rowsRemovedByFilter ?? 0) > (n.actualRows ?? 0) * 10);
  if (wastefulScans.length > 0) {
    const w = wastefulScans[0];
    findings.push(f(
      "PG-EXPLAIN-SEQ-SCAN-FILTER", "high", "cost",
      `${w.label} read and discarded ${int(w.rowsRemovedByFilter ?? 0)} rows to return ${int(w.actualRows ?? 0)}`,
      w.label,
      "The filter is being applied after reading the rows, which means every page of the table is fetched. A sequential scan is the right plan when it returns most of the table and the wrong one when it throws nearly all of it away.",
      "Index the filtered column. If the predicate is selective but unusual, a partial index on exactly that condition is smaller and faster than a full one.",
      w.raw.slice(0, 120),
    ));
  }

  // A sort or hash that spilled to disk.
  const spilled = nodes.filter((n) => n.spilled !== undefined);
  if (spilled.length > 0) {
    findings.push(f(
      "PG-EXPLAIN-SPILLED", "high", "cost",
      `${spilled.length} node${spilled.length === 1 ? "" : "s"} spilled to disk: ${spilled.map((n) => n.label).join(", ")}`,
      spilled[0].label,
      "The operation did not fit in work_mem, so it wrote to temporary files. That is usually an order of magnitude slower than the in-memory path, and it also means the row estimate was low enough that the planner sized the operation wrongly.",
      "Raise work_mem for this statement specifically with SET LOCAL inside a transaction rather than globally, because work_mem is charged per sort node and a global increase multiplies across every connection.",
      spilled.map((n) => n.spilled).join("; "),
    ));
  }

  // Nested loops over a large outer side.
  const nestedLoops = nodes.filter((n) => /Nested Loop/.test(n.label) && (n.actualRows ?? 0) * (n.loops ?? 1) > 10000);
  if (nestedLoops.length > 0) {
    findings.push(f(
      "PG-EXPLAIN-NESTED-LOOP", "medium", "cost",
      `A Nested Loop is producing ${int((nestedLoops[0].actualRows ?? 0) * (nestedLoops[0].loops ?? 1))} rows`,
      nestedLoops[0].label,
      "A nested loop runs the inner side once per outer row. It is the fastest join for a handful of rows and the slowest by a wide margin for many, and the planner chooses it from the row estimate, so a bad estimate on the outer side produces exactly this.",
      "Fix the estimate first: this is usually a symptom rather than the cause. If the estimate is right, a hash join is the shape you want, which needs enough work_mem to hold the smaller side.",
    ));
  }

  // `Execution Time` and, on Postgres 9.x, `Total runtime`. An earlier version
  // wrote this as `(?:Execution|Total runtime)[ T]ime:`, which looks like it
  // covers both and matches NEITHER: after "Execution" the input is " Time",
  // and `[ T]ime` consumes one character then requires "ime". The finding built
  // on it could never fire, and the negative assertion beside it passed for the
  // same wrong reason.
  const totalTime = /(?:Execution Time|Total runtime): ([\d.]+) ms/.exec(input);
  const planTime = /Planning [Tt]ime: ([\d.]+) ms/.exec(input);
  if (planTime !== null && totalTime !== null && Number(planTime[1]) > Number(totalTime[1])) {
    findings.push(f(
      "PG-EXPLAIN-PLANNING-DOMINATES", "medium", "cost",
      `Planning took ${planTime[1]} ms and execution took ${totalTime[1]} ms`,
      "planning",
      "For a query this fast the planner is the cost. That usually means a very large number of partitions or joins, and it is paid on every execution unless the statement is prepared.",
      "Use a prepared statement so the plan is reused, and check whether partition pruning is happening at plan time rather than at execution.",
    ));
  }

  const panel: string[] = [];
  if (planTime !== null) panel.push(`Planning time   ${planTime[1]} ms`);
  if (totalTime !== null) panel.push(`Execution time  ${totalTime[1]} ms`);
  panel.push("");
  panel.push(hasActuals ? "node                                  per loop   loops        TOTAL" : "node                                       estimated rows");
  for (const n of nodes) {
    const indent = " ".repeat(Math.min(n.depth, 20));
    const name = `${indent}${n.label}`.slice(0, 36).padEnd(36);
    if (hasActuals && n.actualMs !== undefined) {
      const loops = n.loops ?? 1;
      panel.push(`${name}  ${n.actualMs.toFixed(2).padStart(8)}  ${String(loops).padStart(5)}  ${(n.actualMs * loops).toFixed(2).padStart(10)}`);
    } else {
      panel.push(`${name}  ${int(n.estRows ?? 0).padStart(14)}`);
    }
  }

  const criticals = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${nodes.length} nodes, ${criticals} worth investigating`
        : `${nodes.length} nodes, nothing obviously wrong`,
      detail: hasActuals
        ? "Totals in the last column are per-loop time multiplied by loops, which is the number to compare nodes on."
        : "Estimates only. Run EXPLAIN (ANALYZE, BUFFERS) for real times.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Plan",
  };
}
