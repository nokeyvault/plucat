# Redis CLIENT LIST Analyzer

> Find the connection hurting you. Read Redis CLIENT LIST output to find MONITOR sessions, slow consumers with large output buffers, and connection leaks.

- Canonical page: https://www.cloudopstoolkit.com/redis-client-list-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A forgotten MONITOR

Every command the server runs is being streamed to this client

```
id=9 addr=10.0.0.9:4444 age=90000 idle=0 flags=O db=0 omem=0 cmd=monitor
```

Produces: `REDIS-CLIENT-MONITOR`

### A slow subscriber

Output the client has not read, which will end in a disconnect

```
id=4 addr=10.0.0.6:59235 age=100 idle=0 flags=N db=0 omem=41943040 cmd=subscribe
```

Produces: `REDIS-CLIENT-OMEM`

## Common mistakes

### Leaving a MONITOR session running

**Why it goes wrong.** It receives every command the server executes, at a large sustained cost on the one thread.

**Instead.** CLIENT KILL it, and use SLOWLOG instead.

### Raising client-output-buffer-limit to stop disconnects

**Why it goes wrong.** The disconnect is the symptom. Raising the limit moves the failure into the server's memory, which is outside maxmemory.

**Instead.** Fix why the client is not reading.

### Opening a connection per request

**Why it goes wrong.** Connections share one execution thread, so more of them add contention rather than capacity.

**Instead.** Use a pool sized for concurrency.

### Setting a server-side timeout to clear idle connections

**Why it goes wrong.** Pooled clients hold idle connections on purpose. Closing them causes reconnect churn.

**Instead.** Leave them unless the count is growing.

## Others in Redis

- [Redis Client Config Generator](https://www.cloudopstoolkit.com/redis-client-config-generator.md): Generate Redis client settings for redis-py, ioredis, Lettuce or go-redis, with the timeouts that stop a partition hanging a thread forever.
- [Redis INFO Analyzer](https://www.cloudopstoolkit.com/redis-info-analyzer.md): Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.
- [Redis SLOWLOG Analyzer](https://www.cloudopstoolkit.com/redis-slowlog-analyzer.md): Paste SLOWLOG GET output to group slow commands by type, rank them by total blocking time, and get the known cause for each.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.
- [Redis Bigkeys Output Analyzer](https://www.cloudopstoolkit.com/redis-bigkeys-analyzer.md): Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
