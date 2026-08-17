# redis.conf to CONFIG SET

> Which of these can you change without a restart?. Turn a redis.conf into the CONFIG SET commands that apply it to a running server, with the restart-only directives commented out rather than silently included.

- Canonical page: https://www.cloudopstoolkit.com/redis-conf-to-config-set/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Live and restart-only

Which directives can be applied now, and which are commented out because they cannot

```
maxmemory 2gb
maxmemory-policy allkeys-lru
port 6380
```

Produces: `CONF-RESTART`

## Common mistakes

### Applying a fix with CONFIG SET and stopping there

**Why it goes wrong.** It changes memory only. The next restart, for any reason, reverts it. The classic version is a limit raised during an incident and undone weeks later by an unrelated deploy.

**Instead.** Follow with CONFIG REWRITE, or make the same edit in the file.

### Running CONFIG SET appendonly yes at peak

**Why it goes wrong.** It starts an AOF rewrite immediately, which forks the process. On a large dataset that is a memory spike and a latency event.

**Instead.** Do it during a quiet period, and watch used_memory_rss while it runs.

## Others in Redis

- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis SET Command Builder](https://www.cloudopstoolkit.com/redis-set-command-builder.md): Build a Redis SET command with EX, NX, XX, KEEPTTL and GET, and see which combinations need Redis 7 and which silently drop an expiry.
- [redis.conf Validator](https://www.cloudopstoolkit.com/redis-conf-validator.md): Parse a redis.conf and find what stops Redis starting or silently does nothing, like a directive set twice where only the last counts.
- [Redis Production Config Linter](https://www.cloudopstoolkit.com/redis-config-linter.md): Check a redis.conf against the failures that actually happen: no password on an exposed bind, no maxmemory, and noeviction on a cache.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
