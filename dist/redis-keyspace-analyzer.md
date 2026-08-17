# Redis Keyspace Prefix Analyzer

> Which key family is growing. Group a list of Redis keys by prefix to find which family dominates the keyspace and which ones are missing an expiry.

- Canonical page: https://www.cloudopstoolkit.com/redis-keyspace-analyzer/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### One family dominating

Three quarters of the sample under one prefix, which is where growth comes from

```
session:a
session:b
session:c
cache:x
```

Produces: `REDIS-KEYSPACE-DOMINANT`

### Keys with no namespace

Keys that cannot be counted, found or expired as a group

```
alpha
beta
gamma
delta
epsilon
zeta
eta
theta
iota
kappa
session:1
```

Produces: `REDIS-KEYSPACE-FLAT`

## Common mistakes

### Using KEYS * to get the list

**Why it goes wrong.** It blocks the server for the whole scan, which on a large keyspace is a visible outage.

**Instead.** Use redis-cli --scan.

### Counting keys by summing SCAN batch sizes

**Why it goes wrong.** SCAN can return the same key more than once, so the sum overcounts.

**Instead.** Deduplicate, or use DBSIZE for a count.

### Assuming a big prefix means a memory problem

**Why it goes wrong.** This counts keys, not bytes. A small family of large values can use far more memory.

**Instead.** Cross-check with --memkeys.

### Treating one scan as a census

**Why it goes wrong.** It is a sample spread over the time the scan took, on one node.

**Instead.** Repeat it, and scan every node on a cluster.

## Others in Redis

- [Redis Keyspace Notification Flags](https://www.cloudopstoolkit.com/redis-keyspace-notification-flags.md): Decode a Redis notify-keyspace-events string. A on its own publishes nothing, because it selects event classes but no channel.
- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis Key Name Validator](https://www.cloudopstoolkit.com/redis-key-name-validator.md): Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.
- [Redis INFO Analyzer](https://www.cloudopstoolkit.com/redis-info-analyzer.md): Paste INFO output and get the derived values: hit ratio, memory against maxmemory, and whether the fragmentation ratio means swapping.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
