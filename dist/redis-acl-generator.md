# Redis ACL Generator

> A user that can do exactly one job. Generate a Redis ACL SETUSER rule with key patterns and command categories, in the order that makes it restrictive rather than a superuser.

- Canonical page: https://www.cloudopstoolkit.com/redis-acl-generator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### A read-only reporting user

Grants come before revocations, which is what makes it restrictive

```
username: reporting
key-pattern: metrics:*
access: read
```

Produces: `REDIS-GEN-ACL-ORDER`

### An admin that is not a superuser

+@all then -@dangerous, in that order and not the other

```
username: ops
key-pattern: *
access: admin
```

Produces: `REDIS-GEN-ACL-HASH`

## Common mistakes

### Writing -@dangerous before +@all

**Why it goes wrong.** Rules apply left to right, so the revocation happens to a user with no permissions and the grant then hands back everything. The result is a superuser that reads like a restricted account.

**Instead.** Grant first, revoke second.

### Using the > form with a clear-text password

**Why it goes wrong.** The password ends up in the config file, in shell history and in any log that captured the command.

**Instead.** Use the # form with a SHA-256 hash.

### Granting a key pattern but no commands

**Why it goes wrong.** The user authenticates and then fails every call, which looks like a network or client fault rather than a permissions one.

**Instead.** Grant both, and test with the real application.

### Assuming ~pattern covers pub/sub channels

**Why it goes wrong.** Channels use &pattern and are tracked separately. From Redis 7 the default is no channels at all.

**Instead.** Add &pattern explicitly if the user subscribes.

## Others in Redis

- [Redis ACL Rule Decoder](https://www.cloudopstoolkit.com/redis-acl-decoder.md): Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.
- [Redis ACL Validator](https://www.cloudopstoolkit.com/redis-acl-validator.md): Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.
- [Redis Config File Generator](https://www.cloudopstoolkit.com/redis-conf-generator.md): Generate a commented redis.conf for a cache or a datastore, with the eviction and persistence choices explained and no password in the file.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Persistence Config Generator](https://www.cloudopstoolkit.com/redis-persistence-config-generator.md): Generate Redis AOF and RDB settings from how much data loss you can accept, with the memory and disk the rewrite actually needs.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
