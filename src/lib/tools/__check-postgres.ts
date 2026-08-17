// Harness for postgres.ts.
//
// Two hand-worked arithmetic claims carry these tools, and both are asserted
// against numbers computed on paper rather than recorded from the code:
//
//   1. work_mem is charged PER SORT NODE. 200 connections x 4 MB x 3 nodes is
//      2,400 MB, not 800 MB. Sizing on the second number is the whole reason
//      the tool exists, so the test states the first.
//   2. An EXPLAIN node's time is PER LOOP. 0.8 ms at loops=2000 is 1,600 ms.
//      A reader that shows the per-loop figure as the total points the
//      investigation at the wrong node.

import { planConnectionPool, readExplain, parseExplain } from "./postgres";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

const pool = (o: Record<string, string | number | boolean>): AnalysisResult =>
  planConnectionPool(Object.entries(o).map(([k, v]) => `${k}: ${v}`).join("\n"));

ok("empty input is not an error", planConnectionPool("").findings.length === 0);

// --- the work_mem arithmetic, worked by hand ---------------------------------
//
// 16384 MB RAM, 200 connections, work_mem 4 MB, 3 sort nodes.
//   shared_buffers  4096   (25% default)
//   backends         200 x 7  = 1400
//   sorts            200 x 4 x 3 = 2400
//   maintenance       64 x 3  = 192
//   worst case                = 8088 MB, which fits in 16384.
{
  const r = pool({ "ram-mb": 16384, cores: 8, "max-connections": 200, "work-mem-mb": 4, "sort-nodes": 3 });
  ok("the sort term is 200 x 4 x 3 = 2400 MB", (r.formatted ?? "").includes("200 x 4 MB x 3 nodes = 2.3 GB"));
  ok("the worst case is about 8.1 GB", (r.formatted ?? "").includes("worst case        7.9 GB") || (r.formatted ?? "").includes("worst case        8.0 GB"));
  silent("a configuration that fits", r, "PG-POOL-OOM");
}
// The same config with ONE sort node instead of three fits far more easily,
// which is the point: the multiplier is the setting people miss.
{
  // 12 GB RAM, 400 connections, work_mem 8 MB.
  //   shared_buffers 3072, backends 400 x 7 = 2800, maintenance 192.
  //   1 sort node:  400 x 8 x 1 =  3200  ->  9264 MB, fits in 12288.
  //   4 sort nodes: 400 x 8 x 4 = 12800  -> 18864 MB, does not.
  // The first version of this used 8 GB, where BOTH cases overflow, so the
  // assertion claimed the sort count was decisive on a pair where it was not.
  const base = { "ram-mb": 12288, cores: 8, "max-connections": 400, "work-mem-mb": 8 };
  const four = pool({ ...base, "sort-nodes": 4 });
  const one = pool({ ...base, "sort-nodes": 1 });
  fires("400 connections x 8 MB x 4 nodes on 12 GB", four, "PG-POOL-OOM");
  silent("the same connections with one sort node", one, "PG-POOL-OOM");
  ok("so the sort node count alone decides it",
    ids(four).includes("PG-POOL-OOM") && !ids(one).includes("PG-POOL-OOM"));
}

// --- connections against cores ------------------------------------------------
fires("200 connections on 4 cores", pool({ cores: 4, "max-connections": 200, "ram-mb": 32768, "work-mem-mb": 2, "sort-nodes": 1 }), "PG-POOL-TOO-MANY");
silent("40 connections on 8 cores", pool({ cores: 8, "max-connections": 40, "ram-mb": 32768, "work-mem-mb": 4, "sort-nodes": 2 }), "PG-POOL-TOO-MANY");

// --- client demand against max_connections ------------------------------------
{
  const r = pool({ "max-connections": 100, "app-instances": 10, "pool-per-instance": 20, "ram-mb": 32768, cores: 16, "work-mem-mb": 2, "sort-nodes": 1 });
  fires("10 instances x 20 connections against max 100", r, "PG-POOL-DEMAND-EXCEEDS");
  ok("and the fix names a per-instance number", (r.findings.find((x) => x.id === "PG-POOL-DEMAND-EXCEEDS")?.fix ?? "").includes("cut the per-instance pool"));
}
// PgBouncer decouples the two, so the finding must not fire.
silent("the same demand behind PgBouncer",
  pool({ "max-connections": 100, "app-instances": 10, "pool-per-instance": 20, pgbouncer: "yes", "ram-mb": 32768, cores: 16, "work-mem-mb": 2, "sort-nodes": 1 }),
  "PG-POOL-DEMAND-EXCEEDS");
fires("PgBouncer in use", pool({ pgbouncer: "yes", "ram-mb": 32768, cores: 16, "max-connections": 100, "work-mem-mb": 2, "sort-nodes": 1 }), "PG-PGBOUNCER-MODE");
silent("no PgBouncer", pool({ "ram-mb": 32768, cores: 16, "max-connections": 40, "work-mem-mb": 2, "sort-nodes": 1, "app-instances": 1, "pool-per-instance": 10 }), "PG-PGBOUNCER-MODE");

fires("shared_buffers at half of RAM", pool({ "ram-mb": 16384, "shared-buffers-mb": 8192, cores: 16, "max-connections": 50, "work-mem-mb": 2, "sort-nodes": 1 }), "PG-SHARED-BUFFERS-HIGH");
silent("shared_buffers at a quarter", pool({ "ram-mb": 16384, "shared-buffers-mb": 4096, cores: 16, "max-connections": 50, "work-mem-mb": 2, "sort-nodes": 1 }), "PG-SHARED-BUFFERS-HIGH");

fires("work_mem x nodes over 256 MB", pool({ "work-mem-mb": 128, "sort-nodes": 4, "ram-mb": 65536, cores: 16, "max-connections": 20 }), "PG-WORK-MEM-HIGH");
silent("a modest work_mem", pool({ "work-mem-mb": 4, "sort-nodes": 3, "ram-mb": 65536, cores: 16, "max-connections": 20 }), "PG-WORK-MEM-HIGH");

// --- EXPLAIN parsing ----------------------------------------------------------

const PLAN = `Nested Loop  (cost=0.42..8234.19 rows=1 width=64) (actual time=0.031..1612.443 rows=980 loops=1)
  ->  Seq Scan on orders  (cost=0.00..4521.00 rows=1000 width=32) (actual time=0.010..45.221 rows=980 loops=1)
        Filter: (status = 'open'::text)
        Rows Removed by Filter: 199020
  ->  Index Scan using idx_items_order on items  (cost=0.42..3.70 rows=1 width=32) (actual time=0.800..1.598 rows=1 loops=2000)
        Index Cond: (order_id = orders.id)
Planning Time: 0.180 ms
Execution Time: 1615.220 ms`;

ok("empty input is not an error", readExplain("").findings.length === 0);
ok("a non-plan is reported", readExplain("hello world").verdict.title.includes("does not look like"));

{
  const nodes = parseExplain(PLAN);
  ok("three nodes are found", nodes.length === 3);
  ok("the root is the Nested Loop", nodes[0].label === "Nested Loop");
  ok("the Seq Scan is found", nodes[1].label.startsWith("Seq Scan on orders"));
  ok("loops are read", nodes[2].loops === 2000);
  ok("per-loop time is read", nodes[2].actualMs === 1.598);
  ok("estimated rows are read", nodes[1].estRows === 1000);
  ok("actual rows are read", nodes[1].actualRows === 980);
  ok("a detail line attaches to the node above it", nodes[1].rowsRemovedByFilter === 199020);
}

// The loops trap: 1.598 ms x 2000 loops = 3196 ms, not 1.598 ms.
{
  const r = readExplain(PLAN);
  fires("a plan with a looped node", r, "PG-EXPLAIN-LOOPS");
  const detail = r.findings.find((x) => x.id === "PG-EXPLAIN-LOOPS");
  ok("and the total is per-loop time times loops", (detail?.title ?? "").includes("3196.0 ms"));
  ok("and it names the per-loop figure too", (detail?.title ?? "").includes("1.6 ms"));
  ok("the panel has a TOTAL column", (r.formatted ?? "").includes("TOTAL"));
  ok("and the panel shows the multiplied total", (r.formatted ?? "").includes("3196.00"));
}

// A wasteful sequential scan: 199,020 discarded to return 980.
fires("a Seq Scan discarding most rows", readExplain(PLAN), "PG-EXPLAIN-SEQ-SCAN-FILTER");

// A bad estimate: 1 row estimated, 980 actual.
fires("an estimate out by 980x", readExplain(PLAN), "PG-EXPLAIN-BAD-ESTIMATE");

// EXPLAIN without ANALYZE has no actual times at all.
{
  const estimateOnly = `Seq Scan on orders  (cost=0.00..4521.00 rows=1000 width=32)`;
  const r = readExplain(estimateOnly);
  fires("a plan with no actuals", r, "PG-EXPLAIN-NO-ANALYZE");
  silent("a plan with no actuals", r, "PG-EXPLAIN-LOOPS");
  ok("and the panel shows estimates instead", (r.formatted ?? "").includes("estimated rows"));
}
silent("a plan with actuals", readExplain(PLAN), "PG-EXPLAIN-NO-ANALYZE");

// A spill to disk.
{
  const spill = `Sort  (cost=100..200 rows=5000 width=32) (actual time=50.1..60.2 rows=5000 loops=1)
  Sort Key: created_at
  Sort Method: external merge  Disk: 21536kB`;
  fires("a sort that spilled", readExplain(spill), "PG-EXPLAIN-SPILLED");
  const inMemory = `Sort  (cost=100..200 rows=50 width=32) (actual time=0.1..0.2 rows=50 loops=1)
  Sort Method: quicksort  Memory: 27kB`;
  silent("a sort in memory", readExplain(inMemory), "PG-EXPLAIN-SPILLED");
}

// Planning dominating execution.
{
  const slowPlan = `Seq Scan on t  (cost=0.00..1.00 rows=1 width=4) (actual time=0.005..0.006 rows=1 loops=1)
Planning Time: 12.400 ms
Execution Time: 0.030 ms`;
  fires("planning slower than execution", readExplain(slowPlan), "PG-EXPLAIN-PLANNING-DOMINATES");
  silent("execution slower than planning", readExplain(PLAN), "PG-EXPLAIN-PLANNING-DOMINATES");
}

{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const rs = [pool({ cores: 8 }), readExplain(PLAN)];
  ok("no em or en dashes anywhere in the output", !dashes.test(rs.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n")));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} postgres checks pass`);
