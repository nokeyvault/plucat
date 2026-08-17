# Postgres EXPLAIN Plan Reader

> Node times are per loop. Read a Postgres EXPLAIN plan and find where the time went. Node times are per loop, so this multiplies them out and names the bad estimates.

- Canonical page: https://www.cloudopstoolkit.com/postgres-explain-reader/
- Category: Postgres
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The node that hid behind its loop count

The Index Scan shows 1.598 ms and ran 2,000 times, so it accounted for 3.2 seconds. The Seq Scan shows 45 ms and looks worse. Reading the printed numbers as totals sends you to the wrong node.

```
Nested Loop  (cost=0.42..8234.19 rows=1 width=64) (actual time=0.031..1612.443 rows=980 loops=1)
  ->  Seq Scan on orders  (cost=0.00..4521.00 rows=1000 width=32) (actual time=0.010..45.221 rows=980 loops=1)
        Filter: (status = 'open'::text)
        Rows Removed by Filter: 199020
  ->  Index Scan using idx_items_order on items  (cost=0.42..3.70 rows=1 width=32) (actual time=0.800..1.598 rows=1 loops=2000)
        Index Cond: (order_id = orders.id)
Planning Time: 0.180 ms
Execution Time: 1615.220 ms
```

Produces: `PG-EXPLAIN-LOOPS`

### A sort that went to disk

external merge means the sort did not fit in work_mem. That is usually an order of magnitude slower, and it also means the row estimate was low enough that the planner sized the sort wrongly.

```
Sort  (cost=10450.00..10700.00 rows=100000 width=64) (actual time=820.100..960.220 rows=980000 loops=1)
  Sort Key: created_at DESC
  Sort Method: external merge  Disk: 215360kB
  ->  Seq Scan on events  (cost=0.00..3200.00 rows=100000 width=64) (actual time=0.020..210.400 rows=980000 loops=1)
Planning Time: 0.140 ms
Execution Time: 1020.880 ms
```

Produces: `PG-EXPLAIN-SPILLED`

### EXPLAIN with no ANALYZE

Costs are arbitrary units and rows are guesses. A plan can look excellent and run badly, and this output cannot tell you which is happening.

```
Hash Join  (cost=1200.00..8400.00 rows=50000 width=96)
  Hash Cond: (o.customer_id = c.id)
  ->  Seq Scan on orders o  (cost=0.00..4521.00 rows=200000 width=64)
  ->  Hash  (cost=800.00..800.00 rows=32000 width=32)
        ->  Seq Scan on customers c  (cost=0.00..800.00 rows=32000 width=32)
```

Produces: `PG-EXPLAIN-NO-ANALYZE`

## Common mistakes

### Reading a node's `actual time` as its total

**Why it goes wrong.** It is per loop. A node showing 0.8 ms at `loops=2000` accounted for 1.6 seconds, which is usually the answer, while the node showing 45 ms at `loops=1` accounted for 45.

**Instead.** Multiply time by loops on every node before comparing them.

### Treating a bad row estimate as a cosmetic detail

**Why it goes wrong.** The planner chooses every join method and order from the estimate. When it expects one row and gets a thousand it picks the wrong shape for the whole query, so the slow node is a symptom rather than the cause.

**Instead.** `ANALYZE` the table, raise the statistics target on the column, and use `CREATE STATISTICS` for correlated columns.

### Assuming a sequential scan is always the problem

**Why it goes wrong.** It is the right plan when it returns most of the table. What makes it wrong is the ratio: `Rows Removed by Filter` far exceeding rows returned means the whole table was read to discard nearly all of it.

**Instead.** Compare rows returned against rows removed. Index the filtered column, or use a partial index on exactly that condition.

### Raising `work_mem` globally after seeing a spill to disk

**Why it goes wrong.** It is charged per sort node across every connection, so a global increase multiplies into the memory worst case for the whole server.

**Instead.** `SET LOCAL work_mem` inside the transaction that needs it, and fix the low row estimate that made the planner size the sort wrongly.

### Reading `EXPLAIN` without `ANALYZE` and concluding anything about time

**Why it goes wrong.** The costs are arbitrary units and the rows are guesses. A plan can look excellent and run badly, and that output cannot tell you which.

**Instead.** `EXPLAIN (ANALYZE, BUFFERS)`, inside a transaction you roll back if the statement writes.

## Related, and why

| Tool | Why |
|---|---|
| [Postgres Connection Pool Calculator](https://www.cloudopstoolkit.com/postgres-connection-pool-calculator.md) | once you know how many sorts your plan has, because that count multiplies work_mem across every connection |

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
