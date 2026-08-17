# Redis Client Config Generator

> Timeouts on both sides, and a sane pool. Generate Redis client settings for redis-py, ioredis, Lettuce or go-redis, with the timeouts that stop a partition hanging a thread forever.

- Canonical page: https://www.cloudopstoolkit.com/redis-client-config-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Without TLS

The password crosses the network in the clear, because AUTH is an ordinary command

```
library: redis-py
tls: false
```

Produces: `REDIS-GEN-CLIENT-PLAINTEXT`

### A large pool

More connections share the same single-threaded executor

```
library: go-redis
pool-size: 200
```

Produces: `REDIS-GEN-CLIENT-POOL`

## Common mistakes

### Leaving the socket timeout unset

**Why it goes wrong.** A dropped connection blocks the calling thread until the kernel's TCP timeout, which can be minutes. In a thread pool that takes the whole service down.

**Instead.** Set both a connect and a command timeout.

### Raising the pool size to fix latency

**Why it goes wrong.** Redis runs commands on one thread, so extra connections add contention rather than capacity.

**Instead.** Use pipelining, and size the pool for concurrency.

### Putting the password in source

**Why it goes wrong.** It ends up in version control history, and deleting the line later does not remove it from history.

**Instead.** Read it from the environment or a secret store.

### Assuming the library defaults are conservative

**Why it goes wrong.** go-redis defaults to ten connections per CPU and ioredis retries twenty times per request. Neither is what most people expect.

**Instead.** Set the values explicitly.

## Others in Redis

- [Redis Connection Pool Calculator](https://www.cloudopstoolkit.com/redis-connection-pool-calculator.md): Size a client connection pool against maxclients and against what a single-threaded server can actually do.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
