# Redis tools

The Redis candidate list with measured status. Nothing in this set has been
started, and `redis` is not yet a category in the registry.

**`commands.json` is the single dataset.** Redis ships full machine-readable
command metadata: arity, key specs, ACL categories, since-version and
complexity strings. Scrape it once into a versioned JSON file and it drives
the command reference, the Big-O table, every command builder, the version
checker and the cluster-safety checker. Same play as Kafka's ConfigDef: one
dataset, ten pages.

**Memory estimation must be version-aware and labelled a range.** Encoding
thresholds and jemalloc size-class rounding decide the real number, and 7.0
replaced ziplist with listpack, so the figures differ by version.

**Valkey is the same situation as OpenTofu**: the fork split the search
intent, and a comparison page plus a compatibility note costs almost nothing.

**53 done, 29 ready to build, 0 blocked on a decision, 0 declined, 82 total.**

Status is measured, not typed: a tool counts as done only when
`src/pages/<slug>.astro` exists AND the registry carries the slug as `live`.
Anything where those two disagree is flagged BROKEN, because that combination
has already shipped here once as six registry entries pointing at no page, so
the hub and the sitemap linked to nothing.

Regenerate rather than editing a row by hand:

```bash
node scripts/roadmap-status.mjs
```

### Converters (7 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | RESP protocol encoder / decoder | `/resp-protocol-decoder/` | hand-written, no dependency. + simple string, - error, : integer, $ bulk, * array, plus RESP3's % map, ~ set, , double, _ null. An hour of work and there is no good browser tool |
| **done** | Redis command to RESP bytes | `/redis-command-to-resp/` |  |
| **done** | Redis connection URL parser | `/redis-url-parser/` |  |
| **done** | redis.conf to CONFIG SET commands | `/redis-conf-to-config-set/` |  |
| **done** | Memory unit converter (b/kb/mb/gb vs KiB/MiB) | `/redis-memory-unit-converter/` |  |
| **done** | TTL converter (s / ms / human-readable) | `/redis-ttl-converter/` |  |
| **done** | Keyspace notification flag builder / decoder | `/redis-keyspace-notification-flags/` |  |
| pending | Redis config to Helm values / K8s manifest | `/redis-config-to-kubernetes/` |  |
| pending | Sentinel to Cluster migration planner | `/redis-sentinel-to-cluster/` |  |

### Encoders / Decoders (5 of 7 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | RESP2 to RESP3 reply decoder | `/resp3-decoder/` |  |
| **done** | CRC16 hash slot calculator | `/redis-hash-slot-calculator/` | HASH_SLOT = CRC16(key) mod 16384, XMODEM variant, poly 0x1021, init 0x0000. If the key contains {...} with non-empty content only that substring is hashed, and that rule is what people come looking for. Show the raw slot and the hash-tagged slot side by side. ~40 lines, exactly correct |
| pending | Lua script SHA1 calculator (for EVALSHA) | `/redis-script-sha1-calculator/` | crypto.subtle, no library |
| **done** | ACL rule decoder / explainer | `/redis-acl-decoder/` |  |
| pending | Bitmap / bitfield viewer | `/redis-bitmap-viewer/` |  |
| **done** | Stream ID parser (ms-seq) | `/redis-stream-id-parser/` |  |
| **done** | CLUSTER NODES output parser | `/redis-cluster-nodes-parser/` |  |

### Generators (10 of 12 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | redis.conf generator | `/redis-conf-generator/` |  |
| **done** | ACL rule generator (ACL SETUSER) | `/redis-acl-generator/` |  |
| **done** | Sentinel config generator | `/redis-sentinel-config-generator/` |  |
| **done** | Cluster config generator | `/redis-cluster-config-generator/` |  |
| **done** | Docker Compose generator (standalone / cluster / sentinel) | `/redis-docker-compose-generator/` |  |
| **done** | TLS config generator | `/redis-tls-config-generator/` |  |
| **done** | Persistence config generator (RDB + AOF) | `/redis-persistence-config-generator/` |  |
| **done** | Eviction / maxmemory config generator | `/redis-maxmemory-config-generator/` |  |
| **done** | Client config generator (redis-py / ioredis / Lettuce / go-redis) | `/redis-client-config-generator/` |  |
| **done** | Lua script scaffold generator | `/redis-lua-script-generator/` |  |
| pending | Rate limiter script generator | `/redis-rate-limiter-generator/` |  |
| pending | Distributed lock snippet generator | `/redis-distributed-lock-generator/` | ship the Redlock caveats on the page, not as a footnote. A lock generator that does not mention the contested safety argument is the kind of tool that causes an outage |

### Validators / Linters (5 of 8 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | redis.conf validator | `/redis-conf-validator/` |  |
| **done** | Production config linter | `/redis-config-linter/` |  |
| **done** | Key naming convention validator | `/redis-key-name-validator/` |  |
| **done** | ACL rule validator | `/redis-acl-validator/` |  |
| **done** | Cluster-unsafe command checker | `/redis-cluster-compatibility-checker/` |  |
| pending | Lua script linter | `/redis-lua-script-linter/` |  |
| pending | Command availability checker (by version) | `/redis-command-version-checker/` |  |
| pending | Deprecated command / config checker | `/redis-deprecation-checker/` |  |

### Calculators / Planners (13 of 13 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Memory usage estimator (per data type and encoding) | `/redis-memory-calculator/` | must be version-aware and honest. Overhead depends on encoding, which flips on hash-max-listpack-entries and friends, and 7.0 replaced ziplist with listpack. Version selector, show which encoding the inputs land in, and label the output a range not a figure |
| **done** | Key count to memory calculator | `/redis-key-memory-calculator/` |  |
| **done** | Hash / Set / ZSet encoding threshold calculator | `/redis-encoding-threshold-calculator/` | the page that explains why a million small hashes suddenly ate 8 GB |
| **done** | Bitmap memory calculator | `/redis-bitmap-memory-calculator/` |  |
| **done** | HyperLogLog size and error calculator | `/redis-hyperloglog-calculator/` |  |
| **done** | Cluster sizing calculator | `/redis-cluster-sizing-calculator/` |  |
| **done** | RDB / AOF disk sizing calculator | `/redis-persistence-size-calculator/` |  |
| **done** | Replication bandwidth calculator | `/redis-replication-bandwidth-calculator/` |  |
| **done** | Connection pool sizing calculator | `/redis-connection-pool-calculator/` |  |
| **done** | Pipeline vs round-trip latency calculator | `/redis-pipeline-calculator/` |  |
| **done** | Eviction impact simulator | `/redis-eviction-simulator/` |  |
| **done** | Cache hit rate to backend load calculator | `/redis-cache-hit-rate-calculator/` |  |
| **done** | Managed Redis cost estimator | `/redis-cost-estimator/` | bring-your-own-rates, same shape as the Kafka cost tool |

### Viewers / Analyzers (8 of 9 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | INFO output analyzer | `/redis-info-analyzer/` | the highest-traffic page in the set. Compute the derived numbers nobody remembers: hit ratio from keyspace_hits/misses, fragmentation from mem_fragmentation_ratio and flag that under 1 means swapping, evicted_keys, rdb_last_bgsave_status, connected_clients vs maxclients, replication lag. Ship with a canned sample so the page is never an empty box |
| **done** | SLOWLOG analyzer | `/redis-slowlog-analyzer/` |  |
| **done** | MEMORY STATS / MEMORY DOCTOR analyzer | `/redis-memory-stats-analyzer/` |  |
| **done** | --bigkeys / --memkeys analyzer | `/redis-bigkeys-analyzer/` |  |
| **done** | CLIENT LIST analyzer | `/redis-client-list-analyzer/` |  |
| **done** | LATENCY report analyzer | `/redis-latency-analyzer/` |  |
| **done** | Cluster slot distribution visualizer | `/redis-cluster-slot-visualizer/` |  |
| **done** | Keyspace analyzer (prefix breakdown) | `/redis-keyspace-analyzer/` |  |
| pending | redis.conf diff | `/redis-config-diff/` | the ManifestDiff component again |

### Testers / Builders (5 of 11 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| **done** | Glob pattern tester (KEYS / SCAN MATCH) | `/redis-glob-pattern-tester/` | NOT POSIX glob. Redis implements its own stringmatchlen: *, ?, [...], [^...], ranges and backslash escapes, but no ** and no brace expansion. Port the function, do not reach for minimatch |
| pending | Lua script tester (in-browser Lua VM) | `/redis-lua-script-tester/` | Needs `fengari`, **approved 2026-07-27**. Run npm i first |
| **done** | Hash tag tester ({user1}:profile co-location) | `/redis-hash-tag-tester/` |  |
| **done** | SET options builder (EX/PX/NX/XX/KEEPTTL/GET) | `/redis-set-command-builder/` |  |
| **done** | Sorted set range query builder | `/redis-zrange-builder/` |  |
| pending | Stream command builder (XADD / XREADGROUP / XAUTOCLAIM) | `/redis-stream-command-builder/` |  |
| pending | redis-cli command builder | `/redis-cli-command-builder/` |  |
| pending | redis-benchmark command builder | `/redis-benchmark-command-builder/` |  |
| **done** | SCAN iteration planner | `/redis-scan-planner/` |  |
| pending | Expiry and active expiration simulator | `/redis-expiry-simulator/` |  |
| pending | Consumer group / pending entries simulator | `/redis-consumer-group-simulator/` |  |

### Reference pages (0 of 13 done)

| Status | Tool | Slug | Notes |
|---|---|---|---|
| pending | Error reply reference | `/redis-error-reference/` |  |
| pending | Command reference by version | `/redis-command-reference/` |  |
| pending | Time complexity (Big-O) table | `/redis-command-complexity-reference/` |  |
| pending | Eviction policy reference | `/redis-eviction-policies/` |  |
| pending | INFO field reference | `/redis-info-field-reference/` |  |
| pending | Data type selection guide | `/redis-data-type-guide/` |  |
| pending | Memory optimization guide | `/redis-memory-optimization/` |  |
| pending | Persistence guide (RDB vs AOF vs both) | `/redis-persistence-guide/` |  |
| pending | Cluster vs Sentinel vs standalone | `/redis-cluster-vs-sentinel/` |  |
| pending | Keyspace notification reference | `/redis-keyspace-notifications/` |  |
| pending | redis.conf directive reference | `/redis-conf-reference/` |  |
| pending | CLI cheat sheet | `/redis-cli-cheat-sheet/` |  |
| pending | Redis vs Valkey comparison | `/redis-vs-valkey/` |  |
