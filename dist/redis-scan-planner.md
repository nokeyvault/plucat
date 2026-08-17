# Redis SCAN Iteration Planner

> COUNT is a hint, not a page size. Plan a Redis SCAN iteration with COUNT, MATCH and TYPE, and understand the duplicate guarantee that breaks naive key counting.

- Canonical page: https://www.cloudopstoolkit.com/redis-scan-planner/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A COUNT that will stall the server

Each call is one operation on the single thread, so a huge COUNT is a pause

```
keyspace-size: 10000000
count: 50000
```

Produces: `REDIS-SCAN-COUNT`

### Scanning a cluster

SCAN answers for one node, not for the cluster

```
keyspace-size: 5000000
count: 500
cluster: yes
```

Produces: `REDIS-SCAN-CLUSTER`

## Common mistakes

### Counting keys by summing SCAN batch lengths

**Why it goes wrong.** SCAN can return the same key more than once, so the total overcounts.

**Instead.** Deduplicate on the client, or use DBSIZE.

### Stopping when a batch comes back empty

**Why it goes wrong.** An empty batch with a non-zero cursor is normal, especially with MATCH.

**Instead.** Stop only when the returned cursor is 0.

### Raising COUNT to make a selective MATCH cheaper for the server

**Why it goes wrong.** It does make each call more productive, but it also makes each call longer, and MATCH never reduces the work done.

**Instead.** Balance it; a few hundred is usually right.

### Scanning one node of a cluster

**Why it goes wrong.** You see only the slots that node owns.

**Instead.** Iterate every primary and combine.

## Others in Redis

- [Redis Glob Pattern Tester](https://www.cloudopstoolkit.com/redis-glob-pattern-tester.md): Test a KEYS or SCAN MATCH pattern against real key names, using Redis's own matcher.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis Hash Slot Calculator](https://www.cloudopstoolkit.com/redis-hash-slot-calculator.md): CRC16 of the key, masked to 16,384 slots, exactly as Redis Cluster routes it.
- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
