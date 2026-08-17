# Redis Connection URL Parser

> The path is the database number. Break a redis:// or rediss:// URL into its parts and flag what is wrong with it.

- Canonical page: https://www.cloudopstoolkit.com/redis-url-parser/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### One missing s

A plaintext scheme carrying a password, which is the typo that sends credentials in the clear

```
redis://default:s3cret@redis.example.com:6380/2
```

Produces: `REDIS-URL-0`

### TLS with a database

The path component is a database index, not a path

```
rediss://cache.example.com:6380/3
```

Produces: `undefined`

## Common mistakes

### Typing `redis://` when TLS was intended

**Why it goes wrong.** The TLS scheme is `rediss://` with two s. The typo is invisible, produces a working connection, and sends the password across the network in the clear.

**Instead.** Check the scheme has two s wherever a password is present.

### Putting a raw password containing @ or / in the URL

**Why it goes wrong.** Unencoded, the URL parses into something else entirely rather than failing, so the client connects to the wrong host or database with no error.

**Instead.** Percent-encode the password, or supply it separately where the client allows it.

### Reading the path as a path

**Why it goes wrong.** It is the database index. `redis://host/2` means database 2, and Redis Cluster supports database 0 only, so any other index cannot work against a cluster.

**Instead.** Leave it off unless you mean a specific database.

## Others in Redis

- [Redis TLS Config Generator](https://www.cloudopstoolkit.com/redis-tls-config-generator.md): Generate Redis TLS settings including replication and the cluster bus, and close the plaintext port, which setting tls-port alone does not do.
- [Redis Connection Pool Calculator](https://www.cloudopstoolkit.com/redis-connection-pool-calculator.md): Size a client connection pool against maxclients and against what a single-threaded server can actually do.
- [Redis Client Config Generator](https://www.cloudopstoolkit.com/redis-client-config-generator.md): Generate Redis client settings for redis-py, ioredis, Lettuce or go-redis, with the timeouts that stop a partition hanging a thread forever.
- [Redis RESP Protocol Decoder](https://www.cloudopstoolkit.com/resp-protocol-decoder.md): Decode RESP2 and RESP3 into the structure redis-cli would print, with byte offsets.
- [Redis Stream ID Parser](https://www.cloudopstoolkit.com/redis-stream-id-parser.md): Parse stream IDs into a timestamp and a sequence, and explain the special forms.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
