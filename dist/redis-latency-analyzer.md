# Redis LATENCY Report Analyzer

> An empty report may mean nothing was recorded. Read Redis LATENCY LATEST output and see what caused each spike, including why an empty report usually means the monitor was never enabled.

- Canonical page: https://www.cloudopstoolkit.com/redis-latency-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A 1.5 second command

One thread, so this is dead time for every other client

```
1) 1) "command"
   2) (integer) 1699000000
   3) (integer) 250
   4) (integer) 1500
```

Produces: `REDIS-LAT-COMMAND`

### Nothing recorded

The report is empty, which usually means the monitor was never switched on

```
(empty array)
```

Produces: `REDIS-LAT-THRESHOLD`

## Common mistakes

### Reading an empty report as a healthy server

**Why it goes wrong.** The monitor is disabled by default, so an empty report is also what a server with constant stalls produces.

**Instead.** CONFIG SET latency-monitor-threshold 100 first.

### Setting the threshold at runtime only

**Why it goes wrong.** CONFIG SET is lost on restart, so the monitoring quietly stops after the next one.

**Instead.** Put it in redis.conf as well.

### Treating a fork event as something to tune

**Why it goes wrong.** Fork cost scales with mapped memory and is inherent to saving. There is no setting that removes it.

**Instead.** Move saves to a replica, or reduce memory per instance.

### Using LATENCY to find which command was slow

**Why it goes wrong.** It names the subsystem, not the command.

**Instead.** Use SLOWLOG for the specific command and its arguments.

## Others in Redis

- [Redis Pipeline Calculator](https://www.cloudopstoolkit.com/redis-pipeline-calculator.md): Compare sequential Redis commands against pipelined batches. The saving is network round trips, not server work.
- [Redis INFO Analyzer](https://www.cloudopstoolkit.com/redis-info-analyzer.md): Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.
- [Redis SLOWLOG Analyzer](https://www.cloudopstoolkit.com/redis-slowlog-analyzer.md): Paste SLOWLOG GET output to group slow commands by type, rank them by total blocking time, and get the known cause for each.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.
- [Redis Bigkeys Output Analyzer](https://www.cloudopstoolkit.com/redis-bigkeys-analyzer.md): Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
