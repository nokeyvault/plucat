# Postgres Connection Pool Calculator

> work_mem is per sort, not per connection. Size a Postgres connection pool against real memory. work_mem is charged per sort node rather than per connection, which is the term that causes OOM.

- Canonical page: https://www.cloudopstoolkit.com/postgres-connection-pool-calculator/
- Category: Postgres
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### The sort multiplier that causes the OOM

400 connections at 8 MB looks like 3.2 GB. With four sort nodes in the heaviest query it is 12.8 GB, and that is the number the server actually has to survive.

```
ram-mb: 12288
cores: 8
max-connections: 400
work-mem-mb: 8
sort-nodes: 4
app-instances: 4
pool-per-instance: 20
pgbouncer: false
```

Produces: `PG-POOL-OOM`

### More clients than the server has slots

Pools open their maximum under load, so the newest instances get FATAL: sorry, too many clients already. It gets worse as you scale out, which is the opposite of what scaling out is for.

```
ram-mb: 32768
cores: 16
max-connections: 100
work-mem-mb: 2
sort-nodes: 1
app-instances: 10
pool-per-instance: 20
pgbouncer: false
```

Produces: `PG-POOL-DEMAND-EXCEEDS`

### Far more connections than cores

A connection is a process. Past a few per core the server is switching between backends that are all waiting, so throughput falls while latency rises.

```
ram-mb: 32768
cores: 4
max-connections: 200
work-mem-mb: 2
sort-nodes: 1
app-instances: 2
pool-per-instance: 20
pgbouncer: false
```

Produces: `PG-POOL-TOO-MANY`

### Behind PgBouncer

Transaction mode decouples client count from backend count. The price is that session state does not survive, which has to be decided before the switch rather than during the incident that forced it.

```
ram-mb: 32768
cores: 16
max-connections: 100
work-mem-mb: 4
sort-nodes: 2
app-instances: 10
pool-per-instance: 20
pgbouncer: true
```

Produces: `PG-PGBOUNCER-MODE`

## Common mistakes

### Sizing memory as `max_connections` times `work_mem`

**Why it goes wrong.** `work_mem` is allocated per sort or hash NODE. A query with three sorts takes it three times, and a parallel query takes one per worker on top, so the real worst case is several times the figure that gets budgeted.

**Instead.** Multiply by the number of sort and hash nodes in your heaviest plan. Count them in `EXPLAIN`.

### Raising `max_connections` when clients get connection errors

**Why it goes wrong.** A connection is a process. Past a few per core the server is switching between backends that are all waiting, so throughput falls and latency rises. This reliably makes the outage worse.

**Instead.** Put a pooler in front and keep `max_connections` as a safety limit rather than as a capacity setting.

### Forgetting that application pools multiply by instance count

**Why it goes wrong.** Twenty connections per instance across ten instances is two hundred, opened eagerly under load. Past `max_connections` the newest instances get `FATAL: sorry, too many clients already`, so the failure moves around and worsens as you scale out.

**Instead.** Multiply instances by pool size and compare against `max_connections` before scaling out.

### Switching to PgBouncer transaction mode without checking session state

**Why it goes wrong.** A client gets a different backend per transaction, so `SET` without `LOCAL`, advisory locks, `LISTEN`, temporary tables and server-side prepared statements all break or leak between clients.

**Instead.** Use `SET LOCAL`, take advisory locks transaction-scoped, and keep a small session-mode pool for anything that genuinely needs session state.

### Setting `shared_buffers` to most of RAM

**Why it goes wrong.** Postgres relies on the operating system page cache as a second tier, so a very large `shared_buffers` caches the same pages twice and starves the filesystem cache. It also lengthens checkpoints.

**Instead.** 25% of RAM as a starting point, up to about 40% on a dedicated server with a well understood workload.

## Related, and why

| Tool | Why |
|---|---|
| [Postgres EXPLAIN Plan Reader](https://www.cloudopstoolkit.com/postgres-explain-reader.md) | to count the sort nodes in your heaviest query, which is the input that moves this calculation most |

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
