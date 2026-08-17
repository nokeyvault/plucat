# Redis ACL Validator

> Find the rule that does nothing. Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.

- Canonical page: https://www.cloudopstoolkit.com/redis-acl-validator/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### nopass

Any password authenticates, including an empty one

```
user metrics on nopass ~metrics:* +@read
```

Produces: `ACL-NOPASS`

### Commands but no keys

Every command and no key access, which fails with an error naming the key

```
user worker on >pw +@all
```

Produces: `ACL-NOKEYS`

## Common mistakes

### Putting the password in with `>`

**Why it goes wrong.** That takes clear text, which then lives in the config file, in shell history, and in any log that captured the command. Redis stores it hashed; everything upstream of Redis saw it.

**Instead.** Use `#<sha256hex>`. ACL GETUSER shows existing hashes so you can convert without the original.

### Using -@slow to restrict a user

**Why it goes wrong.** @slow means every command not in @fast, which includes a great many ordinary ones. It is far more restrictive than it sounds and breaks applications in ways that look unrelated.

**Instead.** Name the categories you want: +@read +@write +@keyspace.

### Upgrading to 7.0 with pub/sub users

**Why it goes wrong.** acl-pubsub-default changed from allchannels to resetchannels, so users that worked on 6.x lose channel access on upgrade.

**Instead.** Grant `&pattern` explicitly rather than relying on the default.

## Others in Redis

- [Redis Production Config Linter](https://www.cloudopstoolkit.com/redis-config-linter.md): Check a redis.conf against the failures that actually happen: no password on an exposed bind, no maxmemory, and noeviction on a cache.
- [redis.conf Validator](https://www.cloudopstoolkit.com/redis-conf-validator.md): Parse a redis.conf and find what stops Redis starting or silently does nothing, like a directive set twice where only the last counts.
- [Redis ACL Rule Decoder](https://www.cloudopstoolkit.com/redis-acl-decoder.md): Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.
- [Redis ACL Generator](https://www.cloudopstoolkit.com/redis-acl-generator.md): Generate a Redis ACL SETUSER rule with key patterns and command categories, in the order that makes it restrictive rather than a superuser.
- [Redis Key Name Validator](https://www.cloudopstoolkit.com/redis-key-name-validator.md): Check Redis key names for whitespace, control characters, inconsistent separators and hash tags that put the whole keyspace in one slot.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
