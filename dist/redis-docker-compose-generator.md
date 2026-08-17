# Redis Docker Compose Generator

> Local Redis that is not on the internet. Generate a Docker Compose file for Redis with a named volume and a port bound to localhost rather than to every interface on the host.

- Canonical page: https://www.cloudopstoolkit.com/redis-docker-compose-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Cluster mode locally

Nodes advertise an address a client outside Compose cannot reach

```
topology: cluster
version: 7.4
```

Produces: `REDIS-GEN-COMPOSE-CLUSTER`

### A standalone instance

Bound to localhost, with a named volume so down is not destructive

```
topology: standalone
persistence: true
```

Produces: `REDIS-GEN-COMPOSE-EXPOSED`

## Common mistakes

### Publishing 6379 without an address

**Why it goes wrong.** Docker publishes to every interface and writes its own firewall rules, so the host firewall does not stop it. An unauthenticated Redis on a reachable address is remote code execution.

**Instead.** Bind it to 127.0.0.1, or do not publish it.

### Relying on an anonymous volume

**Why it goes wrong.** docker compose down removes it, and down is a routine command.

**Instead.** Use a named volume.

### Treating container start as readiness

**Why it goes wrong.** Dependent services connect before Redis answers, producing intermittent failures on the first request.

**Instead.** Add a healthcheck that runs redis-cli ping.

### Using the development file in production

**Why it goes wrong.** It has no password, no TLS and no resource limits, because those cannot be generated meaningfully.

**Instead.** Treat it as a starting point and add all three.

## Others in Redis

- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis ACL Generator](https://www.cloudopstoolkit.com/redis-acl-generator.md): Generate a Redis ACL SETUSER rule with key patterns and command categories, in the order that makes it restrictive rather than a superuser.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis Lua Script Generator](https://www.cloudopstoolkit.com/redis-lua-script-generator.md): Generate a Redis Lua script for a common atomic operation, with every key passed through KEYS so it still routes correctly on a cluster.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
