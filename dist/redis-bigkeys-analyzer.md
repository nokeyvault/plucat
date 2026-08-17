# Redis Bigkeys Output Analyzer

> Elements are not bytes. Read redis-cli --bigkeys or --memkeys output, and see why the biggest key by element count is often not the one using the most memory.

- Canonical page: https://www.cloudopstoolkit.com/redis-bigkeys-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Element counts, not memory

A two million item list, and why that number does not answer a memory question

```
Biggest     list found '"queue:jobs"' has 2000000 items
```

Produces: `REDIS-BIG-COLLECTION`

### A large string

Every read copies the whole value into a client output buffer

```
Biggest   string found '"cache:page"' has 20971520 bytes
```

Produces: `REDIS-BIG-STRING`

## Common mistakes

### Chasing the biggest --bigkeys key for a memory problem

**Why it goes wrong.** It reports element count for collections. A key with fewer, larger elements can use much more memory.

**Instead.** Run --memkeys, or MEMORY USAGE on the specific keys.

### Deleting a huge collection with DEL

**Why it goes wrong.** DEL is O(N) for collections and blocks the single thread for the whole free.

**Instead.** Use UNLINK, which frees it on a background thread.

### Running it against the primary during peak

**Why it goes wrong.** It walks the entire keyspace issuing commands per key, which is sustained extra load.

**Instead.** Run it against a replica.

### Treating the summary as a complete picture

**Why it goes wrong.** It names only the largest key per type. Many medium keys can matter more in total and never appear.

**Instead.** Use a prefix breakdown for aggregate shape.

## Others in Redis

- [Redis Glob Pattern Tester](https://www.cloudopstoolkit.com/redis-glob-pattern-tester.md): Test a KEYS or SCAN MATCH pattern against real key names, using Redis's own matcher.
- [Redis INFO Analyzer](https://www.cloudopstoolkit.com/redis-info-analyzer.md): Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.
- [Redis SLOWLOG Analyzer](https://www.cloudopstoolkit.com/redis-slowlog-analyzer.md): Paste SLOWLOG GET output to group slow commands by type, rank them by total blocking time, and get the known cause for each.
- [Redis MEMORY STATS Analyzer](https://www.cloudopstoolkit.com/redis-memory-stats-analyzer.md): Read Redis MEMORY STATS output and find what is using memory, including the fragmentation ratio below 1.0 that means swapping.
- [Redis CLIENT LIST Analyzer](https://www.cloudopstoolkit.com/redis-client-list-analyzer.md): Read Redis CLIENT LIST output to find MONITOR sessions, slow consumers with large output buffers, and connection leaks.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
