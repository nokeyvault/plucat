# Redis ACL Rule Decoder

> What does this user actually get?. Read an ACL rule set the way Redis does, left to right, and see what each rule contributes.

- Canonical page: https://www.cloudopstoolkit.com/redis-acl-decoder/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An application user

What each rule contributes, and what the user ends up able to do

```
user app on >s3cret ~app:* +@read +@write
```

Produces: `undefined`

### Order reverses the meaning

A rule set that reads as restrictive and grants everything

```
user ops on >s3cret ~* -@dangerous +@all
```

Produces: `ACL-ORDER`

## Common mistakes

### Writing `-@dangerous +@all`

**Why it goes wrong.** Rules apply strictly left to right, so `+@all` overwrites the revocation and the user has every command. ACL GETUSER shows the resulting permissions rather than the mistake.

**Instead.** `+@all -@dangerous`. Grant first, subtract after.

### Granting commands without a key pattern

**Why it goes wrong.** Keys and commands are independent axes. The user can run everything and touch nothing, and the NOPERM error names the key, which sends people looking in the wrong place.

**Instead.** Add `~pattern` alongside the command rules.

### Reading nopass as no access

**Why it goes wrong.** It means ANY password authenticates, including an empty one. It is unrestricted access for anyone who can reach the port.

**Instead.** `off` disables a user. `nopass` opens it.

## Others in Redis

- [Redis ACL Generator](https://www.cloudopstoolkit.com/redis-acl-generator.md): Generate a Redis ACL SETUSER rule with key patterns and command categories, in the order that makes it restrictive rather than a superuser.
- [Redis ACL Validator](https://www.cloudopstoolkit.com/redis-acl-validator.md): Audit Redis ACL rules for the ones that do nothing, like a revocation overwritten by a later +@all, which grants everything.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis RESP2 vs RESP3 Reply Decoder](https://www.cloudopstoolkit.com/resp3-decoder.md): Decode a Redis reply and see which parts need RESP3, and what a RESP2 client would have received instead after a library upgrade.
- [Redis Keyspace Notification Flags](https://www.cloudopstoolkit.com/redis-keyspace-notification-flags.md): Decode a Redis notify-keyspace-events string. A on its own publishes nothing, because it selects event classes but no channel.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
