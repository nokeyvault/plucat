# Redis SLOWLOG Analyzer

> What blocked everyone else. Paste SLOWLOG GET output to group slow commands by type, rank them by total blocking time, and get the known cause for each.

- Canonical page: https://www.cloudopstoolkit.com/redis-slowlog-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### KEYS in production

The command that blocks the whole server while it walks the keyspace

```
1) 1) (integer) 14
   2) (integer) 1700000000
   3) (integer) 152000
   4) 1) "KEYS"
      2) "user:*"
   5) "10.0.0.7:53892"
```

Produces: `SLOWLOG-KEYS`

### A large collection

HGETALL against a hash big enough to matter, with the cheaper alternative

```
1) 1) (integer) 22
   2) (integer) 1700000100
   3) (integer) 48000
   4) 1) "HGETALL"
      2) "session:index"
```

Produces: `SLOWLOG-HGETALL`

## Common mistakes

### Concluding nothing is slow because the log is short

**Why it goes wrong.** It is a ring buffer of slowlog-max-len entries, 128 by default. On a busy instance that can be a few seconds of history.

**Instead.** Raise slowlog-max-len, and lower slowlog-log-slower-than while investigating.

### Assuming the recorded time is what the client experienced

**Why it goes wrong.** It measures execution only, not reading the request or writing the reply. A command returning a large result takes far longer in wall-clock terms, and that time also blocks the server.

**Instead.** Compare against client-side latency. A gap between them points at result size or network.

### Expecting lua-time-limit to stop a long script

**Why it goes wrong.** It only controls when the server starts answering others with BUSY. The script keeps running, and once it has written anything the only exit is SHUTDOWN NOSAVE.

**Instead.** Keep scripts short and bounded. Do not use them for bulk work.

## Others in Redis

- [Redis INFO Analyzer](https://www.cloudopstoolkit.com/redis-info-analyzer.md): Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.
- [Redis Bigkeys Output Analyzer](https://www.cloudopstoolkit.com/redis-bigkeys-analyzer.md): Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.
- [Redis CLIENT LIST Analyzer](https://www.cloudopstoolkit.com/redis-client-list-analyzer.md): Read Redis CLIENT LIST output to find MONITOR sessions, slow consumers with large output buffers, and connection leaks.
- [Redis LATENCY Report Analyzer](https://www.cloudopstoolkit.com/redis-latency-analyzer.md): Read Redis LATENCY LATEST output and see what caused each spike, including why an empty report usually means the monitor was never enabled.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
