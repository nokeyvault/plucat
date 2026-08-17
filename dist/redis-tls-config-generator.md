# Redis TLS Config Generator

> Encrypted, and the old port actually closed. Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.

- Canonical page: https://www.cloudopstoolkit.com/redis-tls-config-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Both ports open during a migration

Unmigrated clients keep using plaintext, silently

```
tls-port: 6379
allow-plaintext: true
```

Produces: `REDIS-GEN-TLS-BOTH`

### TLS without client certificates

Encrypted, but the client is still not identified

```
tls-port: 6379
client-certificates: false
```

Produces: `REDIS-GEN-TLS-NOAUTH`

## Common mistakes

### Setting tls-port and thinking the migration is done

**Why it goes wrong.** The plaintext port stays open until port is set to 0, and a client using it looks exactly like one that is not.

**Instead.** Set port 0 once every client has moved.

### Leaving tls-replication off

**Why it goes wrong.** The replication link stays unencrypted, so the whole dataset crosses the network in the clear on every full resync.

**Instead.** Set tls-replication yes and tls-cluster yes.

### Pointing tls-ca-cert-file at a public CA bundle

**Why it goes wrong.** That would trust any certificate signed by any public CA, which is every certificate on the internet.

**Instead.** Point it at the CA that signed your client certificates.

### Not tracking certificate expiry

**Why it goes wrong.** Expiry is a cluster-wide authentication outage that arrives without warning.

**Instead.** Automate renewal and alert well before the date.

## Others in Redis

- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.
- [Redis Sentinel Config Generator](https://www.cloudopstoolkit.com/redis-sentinel-config-generator.md): Generate a Redis Sentinel config with a quorum that works, and the majority rule that decides whether a failover can happen at all.
- [Redis Cluster Config Generator](https://www.cloudopstoolkit.com/redis-cluster-config-generator.md): Generate a Redis Cluster config with the slot layout, the replica count, and the bus port that is a separate firewall rule from the client port.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
