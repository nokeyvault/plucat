# Redis Key Name Validator

> Legal is not the same as workable. Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.

- Canonical page: https://www.cloudopstoolkit.com/redis-key-name-validator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Every key in one slot

A constant hash tag puts the whole keyspace on a single node

```
{app}:user:1
{app}:user:2
{app}:user:3
{app}:user:4
{app}:user:5
{app}:user:6
```

Produces: `REDIS-KEY-HOTSLOT`

### A key with a space

Legal, and painful in every shell and every log

```
user:1
a key with spaces
session:abc
```

Produces: `REDIS-KEY-WHITESPACE`

## Common mistakes

### Using one hash tag for every key

**Why it goes wrong.** It forces the whole keyspace into one slot on one node, so the cluster cannot balance.

**Instead.** Tag by the group that must stay together, such as a tenant id.

### Building a key from unsanitised user input

**Why it goes wrong.** A newline or a null byte produces a key nobody can see in any diagnostic.

**Instead.** Strip control characters, or hash the variable part.

### Assuming {} makes a hash tag

**Why it goes wrong.** An empty brace pair is not a tag, and neither is an unclosed brace. The whole key is hashed instead.

**Instead.** Put a real value between the braces.

### Mixing colons, dots and dashes as separators

**Why it goes wrong.** Prefix patterns written for one convention silently miss the others.

**Instead.** Pick one separator and use it everywhere.

## Others in Redis

- [Redis Hash Tag Tester](https://www.cloudopstoolkit.com/redis-hash-tag-tester.md): Check whether Redis keys are genuinely co-located before using them in one MGET, transaction or Lua script, or Redis answers CROSSSLOT.
- [redis.conf Validator](https://www.cloudopstoolkit.com/redis-conf-validator.md): Parse a redis.conf and find what stops Redis starting or silently does nothing, like a directive set twice where only the last counts.
- [Redis ACL Validator](https://www.cloudopstoolkit.com/redis-acl-validator.md): Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.
- [Redis Keyspace Prefix Analyzer](https://www.cloudopstoolkit.com/redis-keyspace-analyzer.md): Group a list of Redis keys by prefix to find which family dominates the keyspace and which ones are missing an expiry.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
