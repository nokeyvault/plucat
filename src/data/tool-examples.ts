// Worked examples for tool pages.
//
// These live here rather than in page frontmatter for one reason: a data file
// can be imported by a harness and page frontmatter cannot. That is what makes
// `expectFinding` enforceable, and `expectFinding` is the whole point.
//
// An example without it is a sample. An example with it is a claim that the
// tool still behaves a particular way, checked on every run. When a threshold
// moves or a rule id is renamed, the example stops demonstrating what its label
// says and `__check-examples.ts` fails instead of the page quietly lying.
//
// See TOOL-PAGE-PATTERN.md for the rules these follow. The short version:
// short, real, one thing each, and at least one per tool must show a PROBLEM.

export interface ToolExample {
  /** Button label. A few words. */
  label: string;
  /** One line: what this demonstrates. Not what it contains. */
  shows: string;
  /** The text loaded into the tool's input. */
  input: string;
  /**
   * A finding id this input MUST produce. Omit only for examples whose point is
   * that nothing is wrong, which should be the minority.
   */
  expectFinding?: string;
}

/** The most lines an example may have. See the pattern doc for why. */
export const MAX_EXAMPLE_LINES = 20;

export const TOOL_EXAMPLES: Record<string, ToolExample[]> = {
  // --- batch one -----------------------------------------------------------

  "redis-hash-slot-calculator": [
    {
      label: "A tag that works",
      shows: "Two keys sharing a hash tag land in the same slot, which is what makes a multi-key command over them legal",
      input: "{user1000}:profile\n{user1000}:sessions\n{user1000}:cart",
    },
    {
      label: "Braces that do nothing",
      shows: "Empty braces are not a tag, so the whole key is hashed and the co-location the author expected does not happen",
      input: "{}user:1000:profile\n{}user:1000:sessions",
      expectFinding: "REDIS-TAG-INERT",
    },
    {
      label: "Untagged siblings",
      shows: "Keys that look related are spread across slots, so MGET over them is rejected",
      input: "user:1000:profile\nuser:1000:sessions\nuser:1000:cart",
      expectFinding: "REDIS-CROSSSLOT",
    },
  ],

  "redis-hash-tag-tester": [
    {
      label: "CROSSSLOT",
      shows: "The command will be rejected, and what to change so it is not",
      input: "cart:1000\ncart:1000:items\ncart:1000:total",
      expectFinding: "REDIS-CROSSSLOT",
    },
    {
      label: "Co-located by design",
      shows: "A shared tag guarantees these stay together across any resharding",
      input: "{cart:1000}\n{cart:1000}:items\n{cart:1000}:total",
    },
  ],

  "resp-protocol-decoder": [
    {
      label: "A SET command",
      shows: "What a client puts on the socket: an array of bulk strings, length prefixed",
      input: "*3\\r\\n$3\\r\\nSET\\r\\n$5\\r\\nmykey\\r\\n$7\\r\\nmyvalue\\r\\n",
    },
    {
      label: "A WRONGTYPE error",
      shows: "An error reply decoded and explained, rather than merely displayed",
      input: "-WRONGTYPE Operation against a key holding the wrong kind of value\\r\\n",
      expectFinding: "REDIS-REPLY-WRONGTYPE",
    },
    {
      label: "A truncated capture",
      shows: "A bulk string whose length prefix disagrees with the bytes that follow, located to the byte",
      input: "*2\\r\\n$3\\r\\nfoo\\r\\n$10\\r\\nshort\\r\\n",
      expectFinding: "RESP-PARSE",
    },
  ],

  "resp3-decoder": [
    {
      label: "A RESP3 map",
      shows: "What a RESP2 client would have received instead: a flat array it has to pair up itself",
      input: "%2\\r\\n$6\\r\\nserver\\r\\n$5\\r\\nredis\\r\\n$7\\r\\nversion\\r\\n$5\\r\\n7.2.4\\r\\n",
      expectFinding: "REDIS-RESP3",
    },
    {
      label: "Identical on both",
      shows: "A reply using no RESP3 types, which decodes the same whether or not the client sent HELLO 3",
      input: "*2\\r\\n$3\\r\\nfoo\\r\\n:42\\r\\n",
    },
  ],

  "redis-command-to-resp": [
    {
      label: "Quoted argument",
      shows: "A value containing a space is one argument, and the byte count reflects it",
      input: 'SET greeting "hello world"',
    },
    {
      label: "Unclosed quote",
      shows: "The quoting mistake behind most wrong number of arguments errors",
      input: 'SET greeting "hello world',
      expectFinding: "REDIS-QUOTE",
    },
  ],

  "redis-glob-pattern-tester": [
    {
      label: "A prefix match",
      shows: "A single star crosses colons, because Redis keys have no path structure",
      input: "user:1000:profile\nuser:1000:session\nadmin:1:profile\ncache:user:1000",
    },
    {
      label: "KEYS * on production",
      shows: "The pattern that walks the entire keyspace and blocks the server while it does",
      input: "user:1000:profile\nsession:abc\ncache:xyz",
      expectFinding: "REDIS-GLOB-0",
    },
  ],

  "redis-url-parser": [
    {
      label: "One missing s",
      shows: "A plaintext scheme carrying a password, which is the typo that sends credentials in the clear",
      input: "redis://default:s3cret@redis.example.com:6380/2",
      expectFinding: "REDIS-URL-0",
    },
    {
      label: "TLS with a database",
      shows: "The path component is a database index, not a path",
      input: "rediss://cache.example.com:6380/3",
    },
  ],

  "redis-memory-unit-converter": [
    {
      label: "The g versus gb trap",
      shows: "A decimal suffix where the binary one was meant, quantified in bytes",
      input: "1g\n1gb",
      expectFinding: "REDIS-MEM-DECIMAL",
    },
    {
      label: "Common maxmemory values",
      shows: "What each redis.conf value actually resolves to",
      input: "512mb\n2gb\n100mb\n1073741824",
    },
  ],

  "redis-ttl-converter": [
    {
      label: "The two sentinels",
      shows: "-1 and -2 are replies, not durations, and mean very different things",
      input: "3600\n-1\n-2",
      expectFinding: "REDIS-TTL-NOKEY",
    },
    {
      label: "Human durations",
      shows: "A duration converted to the EXPIRE and PEXPIRE calls that set it",
      input: "3d\n90m\n12h",
    },
  ],

  "redis-stream-id-parser": [
    {
      label: "Seconds instead of milliseconds",
      shows: "An ID a thousand times too small, which sorts before every real entry",
      input: "1700000000-0",
      expectFinding: "REDIS-STREAMID-SECONDS",
    },
    {
      label: "The special forms",
      shows: "Why passing 0 to XREADGROUP re-reads the pending list forever",
      input: "1700000000000-0\n$\n>\n*\n-",
      expectFinding: "REDIS-STREAMID-NEW",
    },
  ],

  // --- batch two -----------------------------------------------------------

  "redis-conf-validator": [
    {
      label: "Set twice",
      shows: "Redis silently uses the last one, so the edit above it does nothing",
      input: "maxmemory 1gb\nappendonly yes\nmaxmemory 2gb",
      expectFinding: "CONF-DUPLICATE",
    },
    {
      label: "An invalid policy",
      shows: "A value that stops the server starting, named exactly",
      input: "maxmemory 1gb\nmaxmemory-policy allkeys-mru",
      expectFinding: "CONF-POLICY",
    },
  ],

  "redis-config-linter": [
    {
      label: "Exposed with no password",
      shows: "The configuration behind essentially every public Redis compromise",
      input: "bind 0.0.0.0\nprotected-mode no\nport 6379",
      expectFinding: "REDIS-BIND-ALL",
    },
    {
      label: "A cache that refuses writes",
      shows: "noeviction is the default, so this arrives by omission rather than by choice",
      input: "requirepass hunter2\nmaxmemory 2gb",
      expectFinding: "REDIS-NOEVICTION",
    },
    {
      label: "Persistence off",
      shows: "A restart loses everything, which is fine for a cache and not stated anywhere",
      input: 'requirepass hunter2\nmaxmemory 2gb\nmaxmemory-policy allkeys-lru\nappendonly no\nsave ""',
      expectFinding: "REDIS-NO-PERSISTENCE",
    },
  ],

  "redis-conf-to-config-set": [
    {
      label: "Live and restart-only",
      shows: "Which directives can be applied now, and which are commented out because they cannot",
      input: "maxmemory 2gb\nmaxmemory-policy allkeys-lru\nport 6380",
      expectFinding: "CONF-RESTART",
    },
  ],

  "redis-acl-decoder": [
    {
      label: "An application user",
      shows: "What each rule contributes, and what the user ends up able to do",
      input: "user app on >s3cret ~app:* +@read +@write",
    },
    {
      label: "Order reverses the meaning",
      shows: "A rule set that reads as restrictive and grants everything",
      input: "user ops on >s3cret ~* -@dangerous +@all",
      expectFinding: "ACL-ORDER",
    },
  ],

  "redis-acl-validator": [
    {
      label: "nopass",
      shows: "Any password authenticates, including an empty one",
      input: "user metrics on nopass ~metrics:* +@read",
      expectFinding: "ACL-NOPASS",
    },
    {
      label: "Commands but no keys",
      shows: "Every command and no key access, which fails with an error naming the key",
      input: "user worker on >pw +@all",
      expectFinding: "ACL-NOKEYS",
    },
  ],

  "redis-info-analyzer": [
    {
      label: "Swapping",
      shows: "A fragmentation ratio below 1, the worst signal in INFO",
      input:
        "# Memory\nused_memory:3221225472\nmaxmemory:4294967296\nmem_fragmentation_ratio:0.72\n# Stats\nkeyspace_hits:12000\nkeyspace_misses:48000\nevicted_keys:91043",
      expectFinding: "INFO-MEMORY-FRAGMENTATION-RATIO",
    },
    {
      label: "Writes refused",
      shows: "A failed background save, which makes Redis reject every write with MISCONF",
      input: "# Persistence\nrdb_last_bgsave_status:err\n# Memory\nused_memory:1000000\nmaxmemory:0",
      expectFinding: "INFO-LAST-BACKGROUND-SAVE",
    },
    {
      label: "A healthy instance",
      shows: "What normal looks like, so the concerning values above are recognisable",
      input:
        "# Server\nredis_version:7.2.4\n# Memory\nused_memory:1073741824\nmaxmemory:4294967296\nmem_fragmentation_ratio:1.08\n# Stats\nkeyspace_hits:98000\nkeyspace_misses:2000\nevicted_keys:0",
      expectFinding: "INFO-CUMULATIVE",
    },
  ],

  "redis-slowlog-analyzer": [
    {
      label: "KEYS in production",
      shows: "The command that blocks the whole server while it walks the keyspace",
      input:
        '1) 1) (integer) 14\n   2) (integer) 1700000000\n   3) (integer) 152000\n   4) 1) "KEYS"\n      2) "user:*"\n   5) "10.0.0.7:53892"',
      expectFinding: "SLOWLOG-KEYS",
    },
    {
      label: "A large collection",
      shows: "HGETALL against a hash big enough to matter, with the cheaper alternative",
      input:
        '1) 1) (integer) 22\n   2) (integer) 1700000100\n   3) (integer) 48000\n   4) 1) "HGETALL"\n      2) "session:index"',
      expectFinding: "SLOWLOG-HGETALL",
    },
  ],

  "redis-cluster-nodes-parser": [
    {
      label: "A healthy cluster",
      shows: "Three primaries covering all 16,384 slots, with the replica situation called out",
      input:
        "07c37df 10.0.0.4:6379@16379 slave e7d1eec 0 1426238317239 4 connected\n67ed2db 10.0.0.2:6379@16379 master - 0 1426238316232 2 connected 5461-10922\n292f8b3 10.0.0.3:6379@16379 master - 0 1426238318243 3 connected 10923-16383\ne7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-5460",
      expectFinding: "CLUSTER-NO-REPLICA",
    },
    {
      label: "A missing slot",
      shows: "One unassigned slot, which stops the whole cluster serving",
      input:
        "67ed2db 10.0.0.2:6379@16379 master - 0 1426238316232 2 connected 5461-10922\n292f8b3 10.0.0.3:6379@16379 master - 0 1426238318243 3 connected 10924-16383\ne7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-5460",
      expectFinding: "CLUSTER-GAPS",
    },
    {
      label: "A failed node",
      shows: "A node a quorum agreed is down, and what that costs if it held slots",
      input:
        "67ed2db 10.0.0.2:6379@16379 master,fail - 0 1426238316232 2 disconnected 8192-16383\ne7d1eec 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-8191",
      expectFinding: "CLUSTER-FAIL",
    },
  ],

  "redis-cluster-slot-visualizer": [
    {
      label: "An uneven split",
      shows: "One primary holding most of the slots, and how far from even that is",
      input:
        "a1b2c3d 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-15000\ne4f5a6b 10.0.0.2:6379@16379 master - 0 0 2 connected 15001-16383",
      expectFinding: "CLUSTER-SKEW",
    },
    {
      label: "An even split",
      shows: "What a rebalanced cluster looks like, which is still not proof of even load",
      input:
        "a1b2c3d 10.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-8191\ne4f5a6b 10.0.0.2:6379@16379 master - 0 0 2 connected 8192-16383",
      expectFinding: "CLUSTER-NO-REPLICA",
    },
  ],

  "redis-keyspace-notification-flags": [
    {
      label: "Publishes nothing",
      shows: "Event classes selected with no channel to publish them on, which is silent",
      input: "A",
      expectFinding: "NOTIFY-NO-CHANNEL",
    },
    {
      label: "The usual value",
      shows: "What KEA actually covers, and the two event types it leaves out",
      input: 'notify-keyspace-events "KEA"',
      expectFinding: "NOTIFY-A-INCOMPLETE",
    },
    {
      label: "Expiry events only",
      shows: "A narrow selection, with the warning that expired events are not a timer",
      input: "Ex",
      expectFinding: "NOTIFY-EXPIRED-LATE",
    },
  ],

  // --- batch two: the highest-intent pages across the other categories -----

  "dockerfile-linter": [
    {
      label: "A secret baked into the image",
      shows: "ENV values are in the image layers forever, readable by anyone who can pull it",
      input: 'FROM alpine:3.19\nENV AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI\nCMD ["/bin/sh"]',
      expectFinding: "DOCKER_SECRET_IN_IMAGE",
    },
    {
      label: ":latest and root",
      shows: "An unpinned base and no USER, which is the default state of most first-draft Dockerfiles",
      input: "FROM node:latest\nRUN npm install\nCMD npm start",
      expectFinding: "DOCKER_UNPINNED_BASE",
    },
  ],

  "iam-policy-analyzer": [
    {
      label: "Action * on Resource *",
      shows: "Full administrative access, which is what a policy written to unblock a deploy usually becomes",
      input: '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"*","Resource":"*"}]}',
      expectFinding: "IAM_ADMIN",
    },
    {
      label: "A service wildcard",
      shows: "s3:* looks scoped because the resource is, but it includes DeleteBucket and PutBucketPolicy",
      input: '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"s3:*","Resource":"arn:aws:s3:::my-bucket/*"}]}',
      expectFinding: "IAM_SERVICE_WILDCARD",
    },
  ],

  "jwt-decoder": [
    {
      label: "alg: none",
      shows: "A token asking to be trusted with no signature at all",
      input: "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.",
      expectFinding: "JWT_ALG_NONE",
    },
    {
      label: "An expired token",
      shows: "The exp claim read as a date, which is the check people do by eye and get wrong",
      input: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiZXhwIjoxNTE2MjM5MDIyfQ.abc",
      expectFinding: "JWT_EXPIRED",
    },
  ],

  "cron-expression-parser": [
    {
      label: "Day-of-month AND day-of-week",
      shows: "Setting both fields means OR, not AND, so this runs far more often than intended",
      input: "0 0 1 * 1",
      expectFinding: "CRON_DOM_AND_DOW_OR",
    },
    {
      label: "Every minute",
      shows: "What * * * * * actually costs on a CronJob with a slow container",
      input: "* * * * *",
      expectFinding: "CRON_EVERY_MINUTE",
    },
  ],

  "cidr-calculator": [
    {
      label: "Host bits set",
      shows: "10.0.0.5/24 is not a network address, and tools disagree about what it means",
      input: "10.0.0.5/24",
      expectFinding: "CIDR_HOST_BITS_SET",
    },
    {
      label: "One range inside another",
      shows: "An overlap that a route table or security group will resolve by specificity, not by order",
      input: "10.0.0.0/16\n10.0.1.0/24",
      expectFinding: "CIDR_NESTED",
    },
  ],

  "csp-evaluator": [
    {
      label: "unsafe-inline",
      shows: "The directive that makes the rest of the policy close to decorative against XSS",
      input: "default-src 'self'; script-src 'self' 'unsafe-inline'",
      expectFinding: "CSP_UNSAFE_INLINE",
    },
    {
      label: "No default-src",
      shows: "Directives that do not fall back, so everything unlisted is unrestricted",
      input: "script-src 'self'",
      expectFinding: "CSP_NO_OBJECT_SRC",
    },
  ],

  "terraform-scanner": [
    {
      label: "SSH open to the world",
      shows: "0.0.0.0/0 on port 22, found before it reaches an apply",
      input: 'resource "aws_security_group_rule" "all" {\n  type = "ingress"\n  cidr_blocks = ["0.0.0.0/0"]\n  from_port = 22\n  to_port = 22\n}',
      expectFinding: "AWS_SG_SENSITIVE_PORT_OPEN",
    },
    {
      label: "Formatting drift",
      shows: "What terraform fmt would change, without running terraform",
      input: 'resource "aws_s3_bucket" "logs" {\n  bucket   = "my-logs"\n  acl = "private"\n}',
      expectFinding: "TF_FMT_ALIGN",
    },
  ],

  "kubernetes-label-validator": [
    {
      label: "Value over 63 characters",
      shows: "The limit that rejects an apply with an error naming the label, not the length",
      input: "app.kubernetes.io/name: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectFinding: "K8S_LABEL_VALUE_TOO_LONG",
    },
    {
      label: "An invalid key prefix",
      shows: "The prefix before the slash must be a DNS subdomain, so capitals are rejected",
      input: "My-App/tier: frontend",
      expectFinding: "K8S_LABEL_KEY_PREFIX_INVALID",
    },
  ],

  "kubernetes-name-validator": [
    {
      label: "A capital letter",
      shows: "Resource names are DNS labels, so My-Service is rejected at apply time",
      input: "My-Service",
      expectFinding: "K8S_NAME_UPPERCASE",
    },
    {
      label: "Over 63 characters",
      shows: "The segment limit, which bites when a generated name adds a suffix",
      input: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectFinding: "K8S_NAME_SEGMENT_OVER_63",
    },
  ],

  "kubernetes-quantity-parser": [
    {
      label: "The m suffix on memory",
      shows: "memory: 100m is 0.1 BYTES, not 100 megabytes, and Kubernetes accepts it",
      input: "memory: 100m",
      expectFinding: "K8S_QTY_MEMORY_MILLI",
    },
    {
      label: "M against Mi",
      shows: "512M is 512,000,000 bytes and 512Mi is 536,870,912",
      input: "512M\n512Mi",
      expectFinding: "K8S_QTY_DECIMAL_SUFFIX",
    },
  ],

  "kubernetes-qos-class-calculator": [
    {
      label: "BestEffort",
      shows: "No requests or limits anywhere, so this pod is evicted first under pressure",
      input: "apiVersion: v1\nkind: Pod\nmetadata:\n  name: debug\nspec:\n  containers:\n    - name: shell\n      image: busybox:1.36",
      expectFinding: "QOS_BESTEFFORT",
    },
    {
      label: "Burstable",
      shows: "A limit above the request, and what that means for eviction order",
      input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: api:1\n          resources:\n            requests:\n              cpu: 100m\n              memory: 128Mi\n            limits:\n              memory: 256Mi",
      expectFinding: "QOS_MEM_HEADROOM",
    },
  ],

  "kafka-producer-config-linter": [
    {
      label: "Idempotence without acks=all",
      shows: "A combination Kafka rejects at startup, with the reason",
      input: "enable.idempotence=true\nacks=1",
      expectFinding: "KPROD_IDEMPOTENCE_NEEDS_ACKS_ALL",
    },
    {
      label: "acks=1",
      shows: "Acknowledged by the leader alone, so a leader failure loses the write",
      input: "acks=1\nretries=2147483647\nenable.idempotence=false",
      expectFinding: "KPROD_ACKS_LEADER",
    },
  ],

  "kafka-replication-safety-checker": [
    {
      label: "Unclean leader election",
      shows: "Availability chosen over durability, which silently discards acknowledged writes",
      input: "replication.factor=3\nmin.insync.replicas=2\nunclean.leader.election.enable=true",
      expectFinding: "KAFKA_REPL_UNCLEAN_ELECTION",
    },
    {
      label: "min.insync.replicas equal to the replication factor",
      shows: "Any single broker restart stops writes entirely",
      input: "replication.factor=3\nmin.insync.replicas=3\nacks=all",
      expectFinding: "KAFKA_REPL_MIN_ISR_EQUALS_RF",
    },
  ],

  "kafka-partitioner-calculator": [
    {
      label: "Adding partitions",
      shows: "Why increasing the partition count breaks per-key ordering for existing keys",
      input: "partitions: 6 -> 12\n\norder-1\norder-2\norder-3",
      expectFinding: "KAFKA_PARTITION_RESIZE_BREAKS_ORDER",
    },
    {
      label: "Null keys",
      shows: "Records with no key do not hash, they round-robin, so they have no ordering guarantee",
      input: "partitions: 6\n\nnull\nnull\norder-1",
      expectFinding: "KAFKA_PARTITION_NULL_KEY",
    },
  ],

  "kafka-topic-name-validator": [
    {
      label: "Dot and underscore collision",
      shows: "Kafka's metric names treat . and _ as the same character, so these two topics collide",
      input: "my.topic_name\nmy_topic.name",
      expectFinding: "KAFKA_TOPIC_COLLISION",
    },
    {
      label: "Over the length limit",
      shows: "The 249 character ceiling, which exists because the topic name becomes a directory",
      input: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      expectFinding: "KAFKA_TOPIC_TOO_LONG",
    },
  ],

  "avro-schema-validator": [
    {
      label: "A default that does not match the union",
      shows: "A default must match the FIRST branch of a union, so this schema is invalid",
      input: '{"type":"record","name":"U","fields":[{"name":"x","type":["null","string"],"default":"a"}]}',
      expectFinding: "AVRO_BAD_DEFAULT",
    },
    {
      label: "A field with no default",
      shows: "What blocks a backward-compatible schema evolution later",
      input: '{"type":"record","name":"User","fields":[{"name":"id","type":"string"}]}',
      expectFinding: "AVRO_NO_DEFAULT",
    },
  ],

  "unix-timestamp-converter": [
    {
      label: "The 2038 problem",
      shows: "A timestamp past the signed 32-bit limit, and what still breaks on it",
      input: "2147483648",
      expectFinding: "TS_2038",
    },
    {
      label: "Seconds against milliseconds",
      shows: "The same instant in both units, and how the digit count tells them apart",
      input: "1700000000\n1700000000000",
      expectFinding: "TS_UNIT_SECONDS",
    },
  ],

  "aws-arn-decoder": [
    {
      label: "A malformed ARN",
      shows: "A missing colon, located rather than reported as generally invalid",
      input: "arn:aws:s3:my-bucket/key\narn:aws:iam::123456789012:role/AppRole",
      expectFinding: "ARN_NOT_AN_ARN",
    },
    {
      label: "Real ARNs broken down",
      shows: "Partition, service, region, account and resource, including why S3 has no region",
      input: "arn:aws:iam::123456789012:role/AppRole\narn:aws:s3:::my-bucket/*\narn:aws:lambda:eu-west-1:123456789012:function:processor",
    },
  ],

  "docker-compose-to-kubernetes": [
    {
      label: "privileged: true",
      shows: "A container with full host access, which has no safe Kubernetes equivalent",
      input: 'services:\n  web:\n    image: nginx:latest\n    privileged: true\n    ports:\n      - "80:80"',
      expectFinding: "COMPOSE_PRIVILEGED",
    },
    {
      label: "A password in environment",
      shows: "A value that must become a Secret rather than being copied into the manifest",
      input: "services:\n  db:\n    image: postgres\n    environment:\n      POSTGRES_PASSWORD: hunter2",
      expectFinding: "COMPOSE_ENV_SECRET",
    },
  ],

  "docker-run-to-kubernetes": [
    {
      label: "--privileged with a host mount",
      shows: "The flags that translate into a pod nobody should apply",
      input: "docker run -d --privileged -p 8080:80 -v /:/host nginx:latest",
      expectFinding: "DOCKER_PRIVILEGED",
    },
    {
      label: "A secret in -e",
      shows: "An environment value that belongs in a Secret, and the restart policy that has no direct equivalent",
      input: "docker run -e DB_PASSWORD=hunter2 --restart always myapp:1.2",
      expectFinding: "DOCKER_ENV_SECRET",
    },
  ],

  // --- batch three ----------------------------------------------------------

  "kafka-unit-converter": [
    { label: "A week of retention", shows: "The millisecond values Kafka config actually takes, read back as durations", input: "retention.ms=604800000\nsegment.bytes=1073741824", expectFinding: "KAFKA_UNIT_DURATION" },
    { label: "A suspiciously small retention", shows: "100 ms of retention, which is a units mistake rather than a policy", input: "retention.ms=100\nmax.message.bytes=1000000000", expectFinding: "KAFKA_UNIT_SIZE" },
  ],

  "kafka-jaas-config-decoder": [
    { label: "A password in the JAAS string", shows: "The credential that ends up in every config file and process listing", input: 'org.apache.kafka.common.security.plain.PlainLoginModule required username="admin" password="admin-secret";', expectFinding: "KAFKA_JAAS_LITERAL_SECRET" },
    { label: "A module with no password", shows: "A JAAS line that will fail to authenticate, and why the error is unhelpful", input: 'org.apache.kafka.common.security.scram.ScramLoginModule required username="app";', expectFinding: "KAFKA_JAAS_NO_PASSWORD" },
  ],

  "kafka-consumer-config-linter": [
    { label: "Auto-commit on", shows: "The default that acknowledges messages the application has not finished processing", input: "group.id=my-group\nenable.auto.commit=true\nmax.poll.interval.ms=300000\nauto.offset.reset=latest", expectFinding: "KAFKA_CONSUMER_AUTO_COMMIT_ENABLED" },
    { label: "No group.id", shows: "A consumer with no group, which cannot commit offsets or participate in a rebalance", input: "enable.auto.commit=true\nmax.poll.records=5000\nsession.timeout.ms=45000", expectFinding: "KAFKA_CONSUMER_NO_GROUP_ID" },
  ],

  "kafka-streams-topology-viewer": [
    { label: "A filter topology", shows: "Sub-topologies, sources and sinks read out of describe() output", input: "Topologies:\n   Sub-topology: 0\n    Source: KSTREAM-SOURCE-0000000000 (topics: [input])\n      --> KSTREAM-FILTER-0000000001\n    Processor: KSTREAM-FILTER-0000000001 (stores: [])\n      --> KSTREAM-SINK-0000000002\n      <-- KSTREAM-SOURCE-0000000000\n    Sink: KSTREAM-SINK-0000000002 (topic: output)\n      <-- KSTREAM-FILTER-0000000001", expectFinding: "KST002" },
    { label: "A stateful topology", shows: "An aggregation, its state store, and the changelog topic it creates on the cluster", input: "Topologies:\n   Sub-topology: 0\n    Source: KSTREAM-SOURCE-0000000000 (topics: [orders])\n      --> KSTREAM-AGGREGATE-0000000001\n    Processor: KSTREAM-AGGREGATE-0000000001 (stores: [order-totals])\n      <-- KSTREAM-SOURCE-0000000000" },
  ],

  "kafka-connect-pipeline-visualizer": [
    { label: "Debezium with an SMT", shows: "The connector, its transform chain and where records go", input: '{"name":"pg-source","config":{"connector.class":"io.debezium.connector.postgresql.PostgresConnector","tasks.max":"1","transforms":"unwrap","transforms.unwrap.type":"io.debezium.transforms.ExtractNewRecordState"}}', expectFinding: "KCP002" },
    { label: "A sink with a dead letter queue", shows: "Where failed records go, and the settings that decide whether they are kept at all", input: '{"name":"s3-sink","config":{"connector.class":"io.confluent.connect.s3.S3SinkConnector","tasks.max":"4","topics":"orders","errors.tolerance":"all","errors.deadletterqueue.topic.name":"dlq"}}' },
  ],

  "confluent-wire-format-decoder": [
    { label: "A valid wire-format record", shows: "The magic byte, the four-byte schema id, and where the Avro payload starts", input: "00000000010c48656c6c6f", expectFinding: "CW_SCHEMA_NOT_RESOLVED" },
    { label: "A non-zero magic byte", shows: "The single most common cause of a deserializer failing on the first byte", input: "0100000001", expectFinding: "CW_MAGIC_BYTE_NOT_ZERO" },
  ],

  "kafka-crc32c-calculator": [
    { label: "CRC32C against CRC32", shows: "Kafka uses CRC32C (Castagnoli) since 0.11, and the two differ for the same bytes", input: "hello world", expectFinding: "KAFKA_CRC_CRC32C" },
    { label: "A longer payload", shows: "The same two checksums over a realistic record value", input: '{"orderId":1001,"status":"shipped","total":42.5}' },
  ],

  "kafka-message-decoder": [
    { label: "A base64 JSON payload", shows: "What a consumer actually received, decoded through the encodings Kafka tooling prints", input: "eyJpZCI6MTIzfQ==", expectFinding: "KAFKA_PAYLOAD_JSON" },
    { label: "A plain JSON value", shows: "A payload that is already readable, and what the tool says about its shape", input: '{"orderId":1001,"status":"shipped"}' },
  ],

  "kubernetes-api-deprecation-checker": [
    { label: "extensions/v1beta1 Ingress", shows: "An API version removed in 1.22, and what it became", input: "apiVersion: extensions/v1beta1\nkind: Ingress\nmetadata:\n  name: web", expectFinding: "K8S_API_REMOVED" },
    { label: "A current manifest", shows: "What a manifest already on supported API versions looks like", input: "apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: web" },
  ],

  "kubernetes-secret-decoder": [
    { label: "An Opaque Secret", shows: "base64 is encoding, not encryption, and anyone with get on the namespace can read it", input: "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\ntype: Opaque\ndata:\n  password: aHVudGVyMg==", expectFinding: "SECRET_BASE64_IS_NOT_ENCRYPTION" },
    { label: "A TLS Secret", shows: "The two keys a kubernetes.io/tls Secret must have, and what happens if either is missing", input: "apiVersion: v1\nkind: Secret\nmetadata:\n  name: web-tls\ntype: kubernetes.io/tls\ndata:\n  tls.crt: LS0tLS1CRUdJTg==\n  tls.key: LS0tLS1CRUdJTg==" },
  ],

  "kubernetes-service-account-token-decoder": [
    { label: "A legacy token", shows: "A token with no expiry, which is a permanent credential in a Secret", input: "eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJpc3MiOiJrdWJlcm5ldGVzL3NlcnZpY2VhY2NvdW50Iiwia3ViZXJuZXRlcy5pby9zZXJ2aWNlYWNjb3VudC9uYW1lc3BhY2UiOiJkZWZhdWx0Iiwic3ViIjoic3lzdGVtOnNlcnZpY2VhY2NvdW50OmRlZmF1bHQ6ZGVmYXVsdCJ9.sig", expectFinding: "SA_LEGACY_TOKEN_NEVER_EXPIRES" },
    { label: "A bound token", shows: "A projected token with an audience and an expiry, which is the modern default", input: "eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJhdWQiOlsiaHR0cHM6Ly9rdWJlcm5ldGVzLmRlZmF1bHQuc3ZjIl0sImV4cCI6MTc5OTk5OTk5OSwiaXNzIjoiaHR0cHM6Ly9rdWJlcm5ldGVzLmRlZmF1bHQuc3ZjIiwic3ViIjoic3lzdGVtOnNlcnZpY2VhY2NvdW50OmRlZmF1bHQ6YXBpIn0.sig" },
  ],

  "kubernetes-manifest-visualizer": [
    { label: "A Service selecting nothing", shows: "A selector that matches no pod labels, which is a working Service with no endpoints", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    metadata:\n      labels:\n        app: api\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: api\nspec:\n  selector:\n    app: nope", expectFinding: "TOPO_SERVICE_NO_PODS" },
    { label: "A matching pair", shows: "The same two objects wired correctly, for comparison", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    metadata:\n      labels:\n        app: api\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: api\nspec:\n  selector:\n    app: api" },
  ],

  "kubernetes-service-checker": [
    { label: "Selector does not match", shows: "The commonest reason a Service returns connection refused with nothing in the logs", input: "apiVersion: v1\nkind: Service\nmetadata:\n  name: api\nspec:\n  selector:\n    app: api\n  ports:\n    - port: 80\n      targetPort: 8080\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    metadata:\n      labels:\n        app: web", expectFinding: "SVC_NO_ENDPOINTS" },
    { label: "A working Service", shows: "Selector and pod labels agreeing, which is what the failing case should look like", input: "apiVersion: v1\nkind: Service\nmetadata:\n  name: api\nspec:\n  selector:\n    app: api\n  ports:\n    - port: 80\n      targetPort: 8080\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    metadata:\n      labels:\n        app: api" },
  ],

  "kubernetes-network-policy-viewer": [
    { label: "A default deny", shows: "An empty podSelector with Ingress in policyTypes, which denies all inbound traffic", input: "apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: deny\nspec:\n  podSelector: {}\n  policyTypes:\n    - Ingress", expectFinding: "NETPOL_DENY_ALL" },
    { label: "An allow rule", shows: "Traffic permitted from one set of pods, and why adding this cannot carve an exception out of a deny", input: "apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: allow-api\nspec:\n  podSelector:\n    matchLabels:\n      app: db\n  ingress:\n    - from:\n        - podSelector:\n            matchLabels:\n              app: api" },
  ],

  "kubernetes-rbac-viewer": [
    { label: "cluster-admin in all but name", shows: "Wildcards on groups, resources and verbs, which is every permission there is", input: 'apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: admin\nrules:\n  - apiGroups: ["*"]\n    resources: ["*"]\n    verbs: ["*"]', expectFinding: "RBAC_UNBOUND_ROLE" },
    { label: "A scoped Role", shows: "Read-only access to one resource, which is what most application accounts need", input: 'apiVersion: rbac.authorization.k8s.io/v1\nkind: Role\nmetadata:\n  name: reader\n  namespace: app\nrules:\n  - apiGroups: [""]\n    resources: ["configmaps"]\n    verbs: ["get", "list"]' },
  ],

  "kubeconfig-viewer": [
    { label: "TLS verification disabled",  shows: "insecure-skip-tls-verify, plus the reminder that a kubeconfig is a live credential", input: "apiVersion: v1\nkind: Config\nclusters:\n  - name: prod\n    cluster:\n      server: https://1.2.3.4\n      insecure-skip-tls-verify: true\ncontexts:\n  - name: prod\n    context:\n      cluster: prod\n      user: admin\ncurrent-context: prod\nusers:\n  - name: admin\n    user:\n      token: abc", expectFinding: "KUBECONFIG_INSECURE_TLS" },
    { label: "A CA-verified cluster", shows: "The same file with certificate-authority-data set, which is the fix for a TLS error", input: "apiVersion: v1\nkind: Config\nclusters:\n  - name: prod\n    cluster:\n      server: https://api.example.com\n      certificate-authority-data: LS0tLS1CRUdJTg==\ncontexts:\n  - name: prod\n    context:\n      cluster: prod\n      user: dev\n      namespace: app\ncurrent-context: prod" },
  ],

  "json-validator": [
    { label: "A duplicate key", shows: "Valid JSON that silently keeps only the last value, which no parser warns about", input: '{"a": 1, "a": 2}', expectFinding: "JSON_DUPLICATE_KEY" },
    { label: "A trailing comma", shows: "The error located to a line and column rather than reported generally", input: '{"a": 1,}' },
  ],

  "env-to-configmap": [
    { label: "A credential in .env", shows: "A value that must become a Secret rather than a ConfigMap, detected by name", input: "DB_PASSWORD=hunter2\nDEBUG=true\nAPI_URL=https://api.example.com", expectFinding: "ENV_CREDENTIAL_DETECTED" },
    { label: "Values needing care", shows: "Quotes, spaces and a dollar sign, none of which Kubernetes interpolates", input: 'GREETING="hello world"\nPATH_PREFIX=/api/v1\nCOST=$100\nEMPTY=' },
  ],

  "container-image-reference-parser": [
    { label: "Registry or Docker Hub user",  shows: "myregistry/app is a Hub namespace and myregistry.io/app is a registry, decided by the dot", input: "myregistry/app:1.0\nmyregistry.io/app:1.0\nnginx", expectFinding: "IMG_HUB_NAMESPACE_NOT_REGISTRY" },
    { label: "An implicit :latest", shows: "A reference with no tag, which resolves to latest and is not reproducible", input: "nginx\npostgres", expectFinding: "IMG_IMPLICIT_LATEST" },
  ],

  "ingress-to-gateway-api": [
    { label: "An nginx rewrite annotation", shows: "Which annotations have a Gateway API equivalent and which do not translate", input: "apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: web\n  annotations:\n    nginx.ingress.kubernetes.io/rewrite-target: /\nspec:\n  rules:\n    - host: example.com\n      http:\n        paths:\n          - path: /api\n            pathType: Prefix\n            backend:\n              service:\n                name: api\n                port:\n                  number: 80", expectFinding: "GW_REWRITE_SEMANTICS" },
    { label: "A plain Ingress", shows: "A host and path with no controller annotations, which translates cleanly", input: "apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: web\nspec:\n  ingressClassName: nginx\n  rules:\n    - host: example.com\n      http:\n        paths:\n          - path: /\n            pathType: Prefix\n            backend:\n              service:\n                name: web\n                port:\n                  number: 80" },
  ],

  // --- batch four -----------------------------------------------------------

  "avro-binary-decoder": [
    { label: "Ambiguous encoding", shows: "Bytes that could be raw Avro or Confluent wire format, and why the tool refuses to guess", input: "0c48656c6c6f", expectFinding: "AVRO_AMBIGUOUS_ENCODING" },
    { label: "A record payload", shows: "An int and a string decoded against the schema, field by field", input: "9601 0a 68 65 6c 6c 6f" },
  ],

  "avro-to-json-converter": [
    { label: "An unwrapped union", shows: "Plain JSON that the console producer rejects, because Avro JSON wraps union values in their type", input: "{\"id\":1,\"email\":\"a@b.com\"}", expectFinding: "AVRO_WRAPPED_OUTPUT" },
    { label: "Already in Avro JSON", shows: "The same record with the union wrapped, which is what Avro tooling expects", input: "{\"id\":1,\"email\":{\"string\":\"a@b.com\"}}" },
  ],

  "yaml-validator": [
    { label: "The Norway problem", shows: "Unquoted yes and NO become booleans, and a version number loses precision", input: "on: yes\nversion: 1.0\ncountry: NO", expectFinding: "YAML_IMPLICIT_BOOLEAN" },
    { label: "Inconsistent indentation", shows: "A list indented two ways, which parses as something other than it looks like", input: "a: 1\nb:\n - x\n  - y", expectFinding: "YAML_INDENT_STEP" },
  ],

  "yaml-json-converter": [
    { label: "A tab in the indentation", shows: "YAML forbids tabs for indentation, and the error is usually reported far from the tab", input: "name: api\nports:\n\t- 80", expectFinding: "YAML_TAB_INDENT" },
    { label: "A clean document", shows: "Structure converted both ways, with types preserved", input: "name: api\nreplicas: 3\nports:\n  - 80" },
  ],

  "kubernetes-yaml-validator": [
    { label: "A default-secure audit", shows: "A working Deployment and everything a hardened cluster will reject about it", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: api:latest", expectFinding: "K8S_ALLOW_PRIV_ESC" },
    { label: "No namespace", shows: "A manifest that applies to whichever namespace happens to be current", input: "apiVersion: v1\nkind: Service\nmetadata:\n  name: api\nspec:\n  selector:\n    app: api\n  ports:\n    - port: 80", expectFinding: "K8S_NO_NAMESPACE" },
  ],

  "s3-bucket-policy-analyzer": [
    { label: "A public bucket", shows: "Principal * on GetObject, which is how an S3 bucket becomes readable by the internet", input: "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":\"*\",\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::b/*\"}]}", expectFinding: "S3_PUBLIC_READ" },
    { label: "No TLS enforcement", shows: "A policy that permits plaintext requests, because nothing denies aws:SecureTransport false", input: "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"AWS\":\"arn:aws:iam::123456789012:root\"},\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::b/*\"}]}", expectFinding: "S3_NO_TLS_ENFORCEMENT" },
  ],

  "base64-encode-decode": [
    { label: "URL-safe base64", shows: "The - and _ variant with no padding, which a standard decoder rejects", input: "aGVsbG8_d29ybGQ", expectFinding: "B64_URL_SAFE" },
    { label: "Standard base64", shows: "Ordinary padded base64 decoded back to text", input: "aGVsbG8gd29ybGQ=" },
  ],

  "kustomize-build": [
    { label: "A kustomization with no resources file", shows: "What kustomize build would do, and what it cannot resolve without the referenced files", input: "resources:\n  - deployment.yaml\nnamePrefix: prod-\ncommonLabels:\n  env: prod", expectFinding: "KZM001" },
    { label: "Patches and generators", shows: "The order transformations apply in, which is fixed and not the order you write them", input: "resources:\n  - base\nimages:\n  - name: api\n    newTag: 1.2.3\nconfigMapGenerator:\n  - name: settings\n    literals:\n      - LOG_LEVEL=debug" },
  ],

  "protobuf-binary-decoder": [
    { label: "Schemaless decode", shows: "Every reading the wire format admits for these bytes, because a field tag alone does not fix the type", input: "089601120548656c6c6f", expectFinding: "PX021" },
    { label: "A nested message", shows: "A length-delimited field that could be a string, bytes or a sub-message", input: "0a0508961612 03616263" },
  ],

  "kafka-properties-to-yaml": [
    { label: "A JAAS line", shows: "A value containing quotes and a semicolon, which YAML must quote to survive", input: "bootstrap.servers=broker:9092\nsecurity.protocol=SASL_SSL\nsasl.jaas.config=org.apache.kafka.common.security.plain.PlainLoginModule required username=\"a\" password=\"b\";", expectFinding: "KAFKA_YAML_QUOTED" },
    { label: "Plain settings", shows: "Dotted keys kept flat, because Kafka reads them as literal strings rather than nested", input: "num.partitions=6\ndefault.replication.factor=3\nmin.insync.replicas=2" },
  ],

  "kafka-timestamp-converter": [
    { label: "The -1 sentinel", shows: "Kafka's no-timestamp value, which is not a date and must not be converted as one", input: "1700000000000\n1700000000\n-1", expectFinding: "KAFKA_TS_SENTINEL" },
    { label: "Four possible units", shows: "The same digits read as seconds, milliseconds, microseconds and nanoseconds", input: "1700000000000000" },
  ],

  "kafka-streams-topic-predictor": [
    { label: "Internal topics", shows: "The changelog and repartition topics a Streams application creates on the cluster", input: "order-totals\nKSTREAM-AGGREGATE-STATE-STORE-0000000003", expectFinding: "KSTREAMS_TOPIC_COMPACT" },
    { label: "A repartition", shows: "A key-changing operation before an aggregation, and the topic it forces", input: "KSTREAM-KEY-SELECT-0000000002-repartition" },
  ],

  "kafka-oauth-token-decoder": [
    { label: "An expired token", shows: "The exp claim checked against now, plus the scopes Kafka will map to an ACL principal", input: "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzdmMtYXBpIiwic2NvcGUiOiJyZWFkIHdyaXRlIiwiZXhwIjoxNzAwMDAwMDAwfQ.sig", expectFinding: "KOAUTH_EXPIRED" },
    { label: "Which claim is the principal", shows: "sasl.oauthbearer.sub.claim.name decides the principal, and it is not always sub", input: "eyJhbGciOiJSUzI1NiJ9.eyJjbGllbnRfaWQiOiJhcHAtMSIsInNjb3BlIjoicmVhZCIsImV4cCI6MTc5OTk5OTk5OX0.sig" },
  ],

  "kafka-record-header-viewer": [
    { label: "Tracing headers", shows: "W3C traceparent and content-type recognised, with their byte cost against the message limit", input: "traceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\ncontent-type: application/json", expectFinding: "KHDR_RECOGNISED" },
    { label: "Many small headers", shows: "Header overhead adds up, and it counts against max.message.bytes like any other bytes", input: "app: orders\nversion: 3\nregion: eu-west-1\nretry-count: 0\nsource: api" },
  ],

  "kafka-topic-regex-tester": [
    { label: "A subscription pattern", shows: "Which topics a regex subscription matches, and when the consumer notices a new one", input: "orders.created\norders.shipped\norders-legacy\ninventory.updated", expectFinding: "KREGEX_METADATA_DELAY" },
    { label: "An unescaped dot", shows: "A dot matches any character, so orders.created also matches ordersXcreated", input: "orders.created\nordersXcreated\norders-created" },
  ],

  "kafka-group-id-validator": [
    { label: "An empty group id", shows: "A blank line, which is a real and distinct mistake rather than nothing", input: "my-consumer-group\nMy Group\n", expectFinding: "KGID_EMPTY" },
    { label: "Which partition holds the offsets", shows: "The __consumer_offsets partition a group hashes to, which decides its coordinator", input: "orders-consumer\npayments-consumer\ninventory-consumer" },
  ],

  "kafka-connect-config-validator": [
    { label: "More tasks than partitions", shows: "tasks.max above the topic's partition count, so the extra tasks do nothing", input: "{\"connector.class\":\"io.confluent.connect.jdbc.JdbcSinkConnector\",\"tasks.max\":\"12\",\"topics\":\"orders\"}", expectFinding: "KCONN_TASKS_OVER_PARTITIONS" },
    { label: "A source connector", shows: "The settings a source needs, and the ones only a sink uses", input: "{\"name\":\"pg-source\",\"connector.class\":\"io.debezium.connector.postgresql.PostgresConnector\",\"tasks.max\":\"1\",\"database.hostname\":\"pg\"}" },
  ],

  "kafka-smt-predicate-tester": [
    { label: "Dropping tombstones", shows: "A predicate wired to a transform, and what happens to records that do not match", input: "predicates=isTombstone\npredicates.isTombstone.type=org.apache.kafka.connect.transforms.predicates.RecordIsTombstone\ntransforms=drop\ntransforms.drop.predicate=isTombstone", expectFinding: "SMT001" },
    { label: "A negated predicate", shows: "negate inverts the match, which is the usual source of an inverted transform chain", input: "predicates=isOrders\npredicates.isOrders.type=org.apache.kafka.connect.transforms.predicates.TopicNameMatches\npredicates.isOrders.pattern=orders.*\ntransforms=mask\ntransforms.mask.predicate=isOrders\ntransforms.mask.negate=true" },
  ],

  "kubernetes-yaml-splitter": [
    { label: "Two objects with the same name", shows: "A duplicate that apply will silently resolve to whichever came last", input: "apiVersion: v1\nkind: Service\nmetadata:\n  name: api\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: api", expectFinding: "K8S_SPLIT_DUPLICATE" },
    { label: "A multi-document file", shows: "One file split into the files kubectl apply -f would treat separately", input: "apiVersion: v1\nkind: Service\nmetadata:\n  name: api\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api" },
  ],

  "kafka-acl-viewer": [
    { label: "A consumer with no group ACL", shows: "READ on the topic but nothing on the group, so the consumer fails to join", input: "Current ACLs for resource `ResourcePattern(resourceType=TOPIC, name=orders, patternType=LITERAL)`:\n\t(principal=User:app, host=*, operation=READ, permissionType=ALLOW)", expectFinding: "KACL_CONSUMER_NO_GROUP" },
    { label: "No host restriction", shows: "An ACL allowing any host, which is the default and rarely reconsidered", input: "Current ACLs for resource `ResourcePattern(resourceType=TOPIC, name=events, patternType=PREFIXED)`:\n\t(principal=User:svc, host=*, operation=WRITE, permissionType=ALLOW)" },
  ],

  // --- batch five -----------------------------------------------------------

  "avro-schema-to-sample-data": [
    { label: "Sample records", shows: "Data shaped by the schema, for a producer test that does not need real data", input: "{\"type\":\"record\",\"name\":\"User\",\"fields\":[{\"name\":\"id\",\"type\":\"int\"},{\"name\":\"email\",\"type\":[\"null\",\"string\"],\"default\":null}]}", expectFinding: "AVRO_SAMPLE_IS_SHAPE" },
    { label: "A schema with a union", shows: "How an optional field appears in Avro JSON, wrapped in its type", input: "{\"type\":\"record\",\"name\":\"E\",\"fields\":[{\"name\":\"ts\",\"type\":\"long\"},{\"name\":\"tag\",\"type\":[\"null\",\"string\"],\"default\":null}]}" },
  ],

  "json-schema-to-avro": [
    { label: "An integer that must be a long", shows: "JSON Schema integer has no width, so it maps to long rather than int", input: "{\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"integer\"},\"name\":{\"type\":\"string\"}},\"required\":[\"id\"]}", expectFinding: "JS_INTEGER_LONG" },
    { label: "Optional fields", shows: "A property not in required becomes a nullable union with a null default", input: "{\"type\":\"object\",\"properties\":{\"id\":{\"type\":\"integer\"},\"note\":{\"type\":\"string\"}},\"required\":[\"id\"]}" },
  ],

  "json-to-avro-schema": [
    { label: "Inferred from samples", shows: "A number with no decimal part is inferred as int, which overflows above two billion", input: "{\"id\":1,\"name\":\"a\"}\n{\"id\":2,\"name\":null}", expectFinding: "AVRO_INT_FROM_JSON" },
    { label: "A field missing from one sample", shows: "Fields absent in any sample become nullable, because the inference cannot assume", input: "{\"id\":1,\"email\":\"a@b.com\"}\n{\"id\":2}" },
  ],

  "helm-chart-validator": [
    { label: "A minimal Chart.yaml", shows: "The fields Helm requires, and the ones it silently accepts as missing", input: "apiVersion: v1\nname: web\nversion: 1.0.0", expectFinding: "HC030" },
    { label: "An apiVersion v2 chart", shows: "Dependencies moved into Chart.yaml in v2, which changes what requirements.yaml means", input: "apiVersion: v2\nname: web\nversion: 1.0.0\ntype: application\ndependencies:\n  - name: redis\n    version: 17.x.x\n    repository: https://charts.bitnami.com/bitnami" },
  ],

  "helm-values-diff": [
    { label: "What an upgrade changes", shows: "The values that differ between two files, including ones removed entirely", input: "replicas: 3\nimage:\n  tag: \"2.0\"", expectFinding: "HVD001" },
    { label: "A nested override", shows: "A deep key changed, shown by path rather than as a line diff", input: "replicas: 1\nimage:\n  tag: \"1.0\"\nresources:\n  limits:\n    memory: 512Mi" },
  ],

  "kafka-config-to-strimzi": [
    { label: "Broker config as a Kafka CR", shows: "server.properties translated into the Strimzi resource, with what Strimzi manages itself", input: "num.partitions=6\nmin.insync.replicas=2\nlog.retention.hours=168", expectFinding: "KSTRIMZI_CERTS" },
    { label: "Settings Strimzi refuses", shows: "Listener and storage settings the operator owns, which cannot be set in config", input: "listeners=PLAINTEXT://:9092\nlog.dirs=/var/lib/kafka\nnum.partitions=12" },
  ],

  "zookeeper-to-kraft-converter": [
    { label: "A ZooKeeper broker config", shows: "What converts, what has no KRaft equivalent, and why this is a migration not a conversion", input: "zookeeper.connect=zk:2181\nbroker.id=1\nlog.dirs=/var/lib/kafka", expectFinding: "KMIG_NO_EQUIVALENT" },
    { label: "Controller quorum", shows: "The settings a KRaft cluster needs that a ZooKeeper one never had", input: "broker.id=1\nlog.dirs=/var/lib/kafka\nnum.partitions=6" },
  ],

  "kafka-consumer-assignment-visualizer": [
    { label: "More consumers than partitions", shows: "Consumers that will sit idle, because a partition goes to exactly one member and the topic has six", input: "consumer-1\nconsumer-2\nconsumer-3\nconsumer-4\nconsumer-5\nconsumer-6\nconsumer-7\nconsumer-8", expectFinding: "KGASSIGN_IDLE" },
    { label: "An even assignment", shows: "Three consumers over six partitions, which is what range and roundrobin agree on", input: "consumer-1\nconsumer-2\nconsumer-3" },
  ],

  "kafka-partition-assignment-visualizer": [
    { label: "Leader skew and shrunk ISR", shows: "Every leader on one broker, plus a partition below its replication factor", input: "Topic: orders\tPartition: 0\tLeader: 1\tReplicas: 1,2,3\tIsr: 1,2\nTopic: orders\tPartition: 1\tLeader: 1\tReplicas: 1,2\tIsr: 1", expectFinding: "KASSIGN_LEADER_SKEW" },
    { label: "A healthy topic", shows: "Leaders spread and every ISR full, for comparison", input: "Topic: orders\tPartition: 0\tLeader: 1\tReplicas: 1,2,3\tIsr: 1,2,3\nTopic: orders\tPartition: 1\tLeader: 2\tReplicas: 2,3,1\tIsr: 2,3,1\nTopic: orders\tPartition: 2\tLeader: 3\tReplicas: 3,1,2\tIsr: 3,1,2" },
  ],

  "kubernetes-node-affinity-tester": [
    { label: "A pod that cannot schedule", shows: "Required affinity naming a zone no node has, which is Pending with no obvious cause", input: "affinity:\n  nodeAffinity:\n    requiredDuringSchedulingIgnoredDuringExecution:\n      nodeSelectorTerms:\n        - matchExpressions:\n            - key: zone\n              operator: In\n              values: [eu-west-1c]", expectFinding: "NA001" },
    { label: "Preferred affinity", shows: "A preference that does not block scheduling, only influences it", input: "affinity:\n  nodeAffinity:\n    preferredDuringSchedulingIgnoredDuringExecution:\n      - weight: 100\n        preference:\n          matchExpressions:\n            - key: type\n              operator: In\n              values: [on-demand]" },
  ],

  "kubernetes-schema-validator": [
    { label: "A removed API", shows: "PodSecurityPolicy, gone in 1.25, checked against the target version", input: "apiVersion: policy/v1beta1\nkind: PodSecurityPolicy\nmetadata:\n  name: restricted", expectFinding: "AV001" },
    { label: "A current manifest", shows: "A manifest already on a supported version for the chosen target", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api" },
  ],

  "kubernetes-resource-calculator": [
    { label: "Requests but no memory limit", shows: "A container that can grow until the node evicts something, including itself", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 3\n  template:\n    spec:\n      containers:\n        - name: app\n          resources:\n            requests:\n              cpu: 100m\n              memory: 128Mi", expectFinding: "K8S_RES_NO_MEM_LIMIT" },
    { label: "Total across replicas", shows: "What the scheduler must find, which is requests times replicas", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 10\n  template:\n    spec:\n      containers:\n        - name: app\n          resources:\n            requests:\n              cpu: 500m\n              memory: 1Gi\n            limits:\n              cpu: 500m\n              memory: 1Gi" },
  ],

  "kubernetes-rollout-timing": [
    { label: "A slow rollout", shows: "maxUnavailable zero with a long readiness delay, which makes twenty replicas take a while", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 20\n  strategy:\n    type: RollingUpdate\n    rollingUpdate:\n      maxSurge: 1\n      maxUnavailable: 0\n  template:\n    spec:\n      containers:\n        - name: app\n          readinessProbe:\n            initialDelaySeconds: 30\n            periodSeconds: 10", expectFinding: "K8STIME_NO_PRESTOP" },
    { label: "A faster strategy", shows: "The same rollout with surge raised, and what it costs in peak capacity", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  replicas: 20\n  strategy:\n    rollingUpdate:\n      maxSurge: 25%\n      maxUnavailable: 25%\n  template:\n    spec:\n      containers:\n        - name: app" },
  ],

  "kubernetes-label-selector-tester": [
    { label: "Selector against template labels", shows: "A selector that matches nothing, which is a Deployment that creates pods it does not own", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  selector:\n    matchLabels:\n      app: api\n  template:\n    metadata:\n      labels:\n        app: web", expectFinding: "SEL_TEMPLATE_MISMATCH" },
    { label: "matchExpressions", shows: "In, NotIn and Exists evaluated against real labels", input: "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\nspec:\n  selector:\n    matchLabels:\n      app: api\n    matchExpressions:\n      - key: tier\n        operator: In\n        values: [backend]\n  template:\n    metadata:\n      labels:\n        app: api\n        tier: backend" },
  ],

  "kubernetes-taint-toleration-tester": [
    { label: "A pod with no toleration", shows: "A tainted node and a pod that cannot land on it, which presents as Pending", input: "apiVersion: v1\nkind: Node\nmetadata:\n  name: gpu-1\nspec:\n  taints:\n    - key: dedicated\n      value: gpu\n      effect: NoSchedule\n---\napiVersion: v1\nkind: Pod\nmetadata:\n  name: app\nspec:\n  containers:\n    - name: app\n      image: app:1", expectFinding: "POD_UNSCHEDULABLE" },
    { label: "A matching toleration", shows: "The same pair with a toleration that matches key, value and effect", input: "apiVersion: v1\nkind: Node\nmetadata:\n  name: gpu-1\nspec:\n  taints:\n    - key: dedicated\n      value: gpu\n      effect: NoSchedule\n---\napiVersion: v1\nkind: Pod\nmetadata:\n  name: app\nspec:\n  tolerations:\n    - key: dedicated\n      operator: Equal\n      value: gpu\n      effect: NoSchedule" },
  ],

  "kubectl-jsonpath-tester": [
    { label: "A range expression", shows: "kubectl's JSONPath dialect, which is not the same as the JSONPath everyone else uses", input: "{range .items[*]}{.metadata.name}{\"\\n\"}{end}\n{\"apiVersion\":\"v1\",\"kind\":\"List\",\"items\":[{\"metadata\":{\"name\":\"a\"}},{\"metadata\":{\"name\":\"b\"}}]}", expectFinding: "JSONPATH_SHELL_QUOTING" },
    { label: "A filter", shows: "Selecting by a field value, and why the quoting differs between shells", input: "{.items[?(@.status.phase==\"Running\")].metadata.name}\n{\"items\":[{\"metadata\":{\"name\":\"a\"},\"status\":{\"phase\":\"Running\"}},{\"metadata\":{\"name\":\"b\"},\"status\":{\"phase\":\"Pending\"}}]}" },
  ],

  "kubernetes-secret-encoder": [
    { label: "Encoding a credential", shows: "The manifest, plus the reminder that base64 protects nothing", input: "password: hunter2\napi-key: abc123", expectFinding: "SE900" },
    { label: "A TLS pair", shows: "The two keys a kubernetes.io/tls Secret must carry", input: "tls.crt: PEM CONTENT HERE\ntls.key: PEM CONTENT HERE" },
  ],

  "protobuf-to-avro-schema": [
    { label: "A proto3 message", shows: "The Avro record it becomes, and where the two type systems do not line up", input: "syntax = \"proto3\";\nmessage User {\n  int32 id = 1;\n  string email_address = 2;\n}", expectFinding: "PA012" },
    { label: "An enum and a repeated field", shows: "How proto enums and repeated fields map, including the zero-value rule", input: "syntax = \"proto3\";\nenum Status {\n  UNKNOWN = 0;\n  ACTIVE = 1;\n}\nmessage Order {\n  Status status = 1;\n  repeated string tags = 2;\n}" },
  ],

  "protobuf-to-json-converter": [
    { label: "Field name casing", shows: "Protobuf JSON uses lowerCamelCase by default, so email_address becomes emailAddress", input: "{\"id\":1,\"email_address\":\"a@b.com\"}", expectFinding: "PJ012" },
    { label: "Default values omitted", shows: "Proto3 JSON leaves scalar defaults out entirely, which is not the same as null", input: "{\"id\":0,\"emailAddress\":\"\"}" },
  ],

  "hash-generator": [
    { label: "Hashing a password", shows: "Why a general-purpose hash is the wrong tool for a password, whatever the algorithm", input: "password123", expectFinding: "HASH_NOT_FOR_PASSWORDS" },
    { label: "MD5 and SHA-1", shows: "Both still computed, both broken for anything an attacker can influence", input: "hello world", expectFinding: "HASH_MD5_BROKEN" },
  ],

  // --- redis capacity calculators -----------------------------------------

  "redis-memory-calculator": [
    { label: "A hash under the threshold", shows: "Twenty fields per key, which stays in the compact encoding", input: "type: hash\nkeys: 1000000\nfields: 20\nfield-bytes: 12\nvalue-bytes: 32" },
    { label: "Past the threshold", shows: "The same keys with 200 fields, which switches to a hashtable", input: "type: hash\nkeys: 1000000\nfields: 200\nfield-bytes: 12\nvalue-bytes: 32", expectFinding: "REDIS-CAP-ENCODING" },
  ],

  "redis-key-memory-calculator": [
    { label: "Small values", shows: "An 8 byte value under a 30 byte key, where overhead is most of the cost", input: "keys: 1000000\nkey-bytes: 30\nvalue-bytes: 8", expectFinding: "REDIS-CAP-SMALLVALUE" },
    { label: "Larger values", shows: "A 1 KB value, where the data dominates and overhead is noise", input: "keys: 1000000\nkey-bytes: 30\nvalue-bytes: 1024" },
  ],

  "redis-encoding-threshold-calculator": [
    { label: "At the default threshold", shows: "A hash near 128 fields, showing the cost either side of the cliff", input: "type: hash\nkeys: 1000000\nelements: 100\nvalue-bytes: 32", expectFinding: "REDIS-CAP-CLIFF" },
    { label: "Already past it", shows: "A collection that is already using the pointer-based encoding", input: "type: hash\nkeys: 1000000\nelements: 500\nvalue-bytes: 32", expectFinding: "REDIS-CAP-OVER" },
  ],

  "redis-bitmap-memory-calculator": [
    { label: "A sparse bitmap", shows: "Five thousand bits set across a million offsets, where a set is far smaller", input: "highest-bit: 1000000\nset-bits: 5000", expectFinding: "REDIS-BITMAP-SPARSE" },
    { label: "Daily active users", shows: "One bitmap per day for a month, at a realistic density", input: "highest-bit: 1000000\nset-bits: 400000\nkeys: 30", expectFinding: "REDIS-BITMAP-DENSE" },
  ],

  "redis-hyperloglog-calculator": [
    { label: "Ten million uniques", shows: "Where the saving against a set is enormous", input: "cardinality: 10000000", expectFinding: "REDIS-HLL-FIXED" },
    { label: "A small cardinality", shows: "Where a set is exact and barely larger, so the approximation buys nothing", input: "cardinality: 500", expectFinding: "REDIS-HLL-APPROX" },
  ],

  "redis-cluster-sizing-calculator": [
    { label: "A large dataset", shows: "400 GB across 64 GB nodes with one replica each", input: "dataset: 400gb\nnode-memory: 64gb\nreplicas: 1", expectFinding: "REDIS-CLUSTER-HEADROOM" },
    { label: "No replicas", shows: "The same cluster with no failover, which is a cluster that cannot survive a node loss", input: "dataset: 400gb\nnode-memory: 64gb\nreplicas: 0", expectFinding: "REDIS-CLUSTER-NOREPLICA" },
  ],

  "redis-persistence-size-calculator": [
    { label: "A write-heavy instance", shows: "Where the AOF grows quickly and rewrites are frequent", input: "dataset: 20gb\nwrites-per-second: 20000\nbytes-per-write: 200", expectFinding: "REDIS-PERSIST-FORK" },
    { label: "A read-heavy instance", shows: "The same dataset with light writes, where the AOF barely grows", input: "dataset: 20gb\nwrites-per-second: 200\nbytes-per-write: 150", expectFinding: "REDIS-PERSIST-PEAK" },
  ],

  "redis-replication-bandwidth-calculator": [
    { label: "A backlog that is too small", shows: "High write rate against the 1 MB default, which covers under a second", input: "writes-per-second: 50000\nbytes-per-write: 200\nrepl-backlog-size: 1mb\ndataset: 30gb", expectFinding: "REDIS-REPL-BACKLOG" },
    { label: "A sized backlog", shows: "The same write rate with a backlog covering several minutes", input: "writes-per-second: 50000\nbytes-per-write: 200\nrepl-backlog-size: 3gb\ndataset: 30gb", expectFinding: "REDIS-REPL-FULLSYNC" },
  ],

  "redis-connection-pool-calculator": [
    { label: "An oversized pool", shows: "Enough connections to approach maxclients, which refuses new ones at the limit", input: "app-instances: 500\npool-size: 20\nmaxclients: 10000", expectFinding: "REDIS-POOL-MAXCLIENTS" },
    { label: "A reasonable pool", shows: "Fewer connections, with the throughput a single one sustains", input: "app-instances: 20\npool-size: 10\nmaxclients: 10000", expectFinding: "REDIS-POOL-SINGLETHREAD" },
  ],

  "redis-pipeline-calculator": [
    { label: "A hundred thousand commands", shows: "Over a typical network round trip, where pipelining is transformative", input: "commands: 100000\nrtt-ms: 0.5\npipeline-depth: 200", expectFinding: "REDIS-PIPE-RTT" },
    { label: "Too large a batch", shows: "A batch big enough to risk the client output buffer limit", input: "commands: 1000000\nrtt-ms: 0.5\npipeline-depth: 50000", expectFinding: "REDIS-PIPE-MEMORY" },
  ],

  "redis-cache-hit-rate-calculator": [
    { label: "A high hit rate", shows: "Where the backend sees very little, and a small drop changes that sharply", input: "requests-per-second: 50000\nhit-rate: 99\nbackend-latency-ms: 40", expectFinding: "REDIS-CACHE-NONLINEAR" },
    { label: "A degraded cache", shows: "The same traffic at 80%, which is four times the backend load of 95%", input: "requests-per-second: 50000\nhit-rate: 80\nbackend-latency-ms: 40", expectFinding: "REDIS-CACHE-STAMPEDE" },
  ],

  "redis-eviction-simulator": [
    { label: "The default policy", shows: "noeviction, which refuses writes at the limit while reads keep working", input: "maxmemory: 4gb\ndataset: 3gb", expectFinding: "REDIS-EVICT-NOEVICTION" },
    { label: "volatile with no TTLs", shows: "A policy that cannot evict anything, so it behaves exactly like noeviction", input: "maxmemory: 4gb\ndataset: 3gb\nmaxmemory-policy: volatile-lru\nkeys-with-ttl-percent: 0", expectFinding: "REDIS-EVICT-VOLATILE" },
  ],

  "redis-cost-estimator": [
    { label: "A six node cluster", shows: "With realistic egress, which is often a large share of the bill", input: "nodes: 6\nnode-hourly: 0.25\negress-gib-month: 2000\negress-per-gib: 0.09", expectFinding: "REDIS-COST-EGRESS" },
    { label: "Compute only", shows: "The same cluster with no cross-zone traffic, for comparison", input: "nodes: 6\nnode-hourly: 0.25\negress-gib-month: 0", expectFinding: "REDIS-COST-RATES" },
  ],
  "redis-conf-generator": [
    {
      label: "Bound to every interface",
      shows: "The one that turns a data leak into remote code execution",
      input: "role: cache\nbind: 0.0.0.0\nmaxmemory: 4gb",
      expectFinding: "REDIS-GEN-BIND",
    },
    {
      label: "A cache that refuses writes",
      shows: "noeviction on a cache, which is the default and is wrong",
      input: "role: cache\nmaxmemory-policy: noeviction\nmaxmemory: 2gb",
      expectFinding: "REDIS-GEN-NOEVICT",
    },
    {
      label: "A datastore with no AOF",
      shows: "Snapshots alone lose every write since the last one",
      input: "role: datastore\nappendonly: no\nmaxmemory: 8gb",
      expectFinding: "REDIS-GEN-NOAOF",
    },
    {
      label: "A policy that does not exist",
      shows: "A typo that stops the server starting, named exactly",
      input: "role: cache\nmaxmemory-policy: allkeys-mru",
      expectFinding: "REDIS-GEN-POLICY",
    },
  ],
  "redis-acl-generator": [
    {
      label: "A read-only reporting user",
      shows: "Grants come before revocations, which is what makes it restrictive",
      input: "username: reporting\nkey-pattern: metrics:*\naccess: read",
      expectFinding: "REDIS-GEN-ACL-ORDER",
    },
    {
      label: "An admin that is not a superuser",
      shows: "+@all then -@dangerous, in that order and not the other",
      input: "username: ops\nkey-pattern: *\naccess: admin",
      expectFinding: "REDIS-GEN-ACL-HASH",
    },
  ],
  "redis-maxmemory-config-generator": [
    {
      label: "A policy that may evict nothing",
      shows: "volatile-lru with no TTLs behaves exactly like noeviction",
      input: "machine-memory: 16gb\nmaxmemory-policy: volatile-lru",
      expectFinding: "REDIS-GEN-VOLATILE",
    },
    {
      label: "A small machine",
      shows: "The headroom matters more, not less, as the machine gets smaller",
      input: "machine-memory: 2gb\nrole: cache",
      expectFinding: "REDIS-GEN-HEADROOM",
    },
  ],
  "redis-persistence-config-generator": [
    {
      label: "Nothing written to disk",
      shows: "The right answer for a pure cache, and data loss for anything else",
      input: "durability: none\nrole: cache",
      expectFinding: "REDIS-GEN-NONE",
    },
    {
      label: "Every write waits for an fsync",
      shows: "The strongest durability, and roughly an order of magnitude slower",
      input: "durability: strict\nrole: datastore",
      expectFinding: "REDIS-GEN-FSYNC-ALWAYS",
    },
  ],
  "redis-lua-script-generator": [
    {
      label: "A counter with a ceiling",
      shows: "The TTL is set on the first write only, so the window does not slide",
      input: "operation: atomic-counter",
      expectFinding: "REDIS-GEN-LUA-TTL",
    },
    {
      label: "Delete only if unchanged",
      shows: "The comparison and the delete happen with nothing in between",
      input: "operation: compare-and-delete",
      expectFinding: "REDIS-GEN-LUA-KEYS",
    },
  ],
  "redis-tls-config-generator": [
    {
      label: "Both ports open during a migration",
      shows: "Unmigrated clients keep using plaintext, silently",
      input: "tls-port: 6379\nallow-plaintext: yes",
      expectFinding: "REDIS-GEN-TLS-BOTH",
    },
    {
      label: "TLS without client certificates",
      shows: "Encrypted, but the client is still not identified",
      input: "tls-port: 6379\nclient-certificates: no",
      expectFinding: "REDIS-GEN-TLS-NOAUTH",
    },
  ],
  "redis-sentinel-config-generator": [
    {
      label: "Two sentinels",
      shows: "Losing one leaves no majority, so failover can never be authorised",
      input: "master-name: mymaster\nsentinels: 2",
      expectFinding: "REDIS-GEN-SENTINEL-TOOFEW",
    },
    {
      label: "An even number",
      shows: "Four buys nothing over three and makes a split vote possible",
      input: "master-name: mymaster\nsentinels: 4",
      expectFinding: "REDIS-GEN-SENTINEL-EVEN",
    },
  ],
  "redis-cluster-config-generator": [
    {
      label: "Two primaries",
      shows: "Below three, no majority exists, so failover cannot happen",
      input: "primaries: 2\nreplicas-per-primary: 1",
      expectFinding: "REDIS-GEN-CLUSTER-MIN",
    },
    {
      label: "No replicas",
      shows: "Losing one primary stops the whole cluster under the default setting",
      input: "primaries: 3\nreplicas-per-primary: 0",
      expectFinding: "REDIS-GEN-CLUSTER-NOREPLICA",
    },
  ],
  "redis-docker-compose-generator": [
    {
      label: "Cluster mode locally",
      shows: "Nodes advertise an address a client outside Compose cannot reach",
      input: "topology: cluster\nversion: 7.4",
      expectFinding: "REDIS-GEN-COMPOSE-CLUSTER",
    },
    {
      label: "A standalone instance",
      shows: "Bound to localhost, with a named volume so down is not destructive",
      input: "topology: standalone\npersistence: yes",
      expectFinding: "REDIS-GEN-COMPOSE-EXPOSED",
    },
  ],
  "redis-client-config-generator": [
    {
      label: "Without TLS",
      shows: "The password crosses the network in the clear, because AUTH is an ordinary command",
      input: "library: redis-py\ntls: no",
      expectFinding: "REDIS-GEN-CLIENT-PLAINTEXT",
    },
    {
      label: "A large pool",
      shows: "More connections share the same single-threaded executor",
      input: "library: go-redis\npool-size: 200",
      expectFinding: "REDIS-GEN-CLIENT-POOL",
    },
  ],
  "redis-memory-stats-analyzer": [
    {
      label: "Swapping, not fragmentation",
      shows: "A ratio below 1.0, which is the more urgent problem and the better-looking number",
      input: "total.allocated\n536870912\nfragmentation\n0.85",
      expectFinding: "REDIS-MEM-SWAP",
    },
    {
      label: "Real fragmentation",
      shows: "Above 1.5 the allocator is holding memory the dataset is not using",
      input: "total.allocated\n1073741824\nfragmentation\n2.10\nfragmentation.bytes\n400000000",
      expectFinding: "REDIS-MEM-FRAG",
    },
    {
      label: "Overhead dominating",
      shows: "Most of the memory is bookkeeping, which means too many tiny keys",
      input: "total.allocated\n1000000000\noverhead.total\n700000000\nkeys.count\n5000000\nkeys.bytes-per-key\n60",
      expectFinding: "REDIS-MEM-OVERHEAD",
    },
  ],
  "redis-bigkeys-analyzer": [
    {
      label: "Element counts, not memory",
      shows: "A two million item list, and why that number does not answer a memory question",
      input: "Biggest     list found '\"queue:jobs\"' has 2000000 items",
      expectFinding: "REDIS-BIG-COLLECTION",
    },
    {
      label: "A large string",
      shows: "Every read copies the whole value into a client output buffer",
      input: "Biggest   string found '\"cache:page\"' has 20971520 bytes",
      expectFinding: "REDIS-BIG-STRING",
    },
  ],
  "redis-client-list-analyzer": [
    {
      label: "A forgotten MONITOR",
      shows: "Every command the server runs is being streamed to this client",
      input: "id=9 addr=10.0.0.9:4444 age=90000 idle=0 flags=O db=0 omem=0 cmd=monitor",
      expectFinding: "REDIS-CLIENT-MONITOR",
    },
    {
      label: "A slow subscriber",
      shows: "Output the client has not read, which will end in a disconnect",
      input: "id=4 addr=10.0.0.6:59235 age=100 idle=0 flags=N db=0 omem=41943040 cmd=subscribe",
      expectFinding: "REDIS-CLIENT-OMEM",
    },
  ],
  "redis-latency-analyzer": [
    {
      label: "A 1.5 second command",
      shows: "One thread, so this is dead time for every other client",
      input: "1) 1) \"command\"\n   2) (integer) 1699000000\n   3) (integer) 250\n   4) (integer) 1500",
      expectFinding: "REDIS-LAT-COMMAND",
    },
    {
      label: "Nothing recorded",
      shows: "The report is empty, which usually means the monitor was never switched on",
      input: "(empty array)",
      expectFinding: "REDIS-LAT-THRESHOLD",
    },
  ],
  "redis-keyspace-analyzer": [
    {
      label: "One family dominating",
      shows: "Three quarters of the sample under one prefix, which is where growth comes from",
      input: "session:a\nsession:b\nsession:c\ncache:x",
      expectFinding: "REDIS-KEYSPACE-DOMINANT",
    },
    {
      label: "Keys with no namespace",
      shows: "Keys that cannot be counted, found or expired as a group",
      input: "alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\niota\nkappa\nsession:1",
      expectFinding: "REDIS-KEYSPACE-FLAT",
    },
  ],
  "redis-set-command-builder": [
    {
      label: "The default that clears a TTL",
      shows: "No expiry and no KEEPTTL, so an existing expiry is discarded",
      input: "key: session:abc\nvalue: hello",
      expectFinding: "REDIS-SET-TTL-LOST",
    },
    {
      label: "A lock",
      shows: "SET NX with an expiry, and why releasing it needs more than DEL",
      input: "key: lock:orders\nvalue: token-123\nmode: only-if-new\nexpiry: seconds\nttl-seconds: 30",
      expectFinding: "REDIS-SET-NX-LOCK",
    },
  ],
  "redis-zrange-builder": [
    {
      label: "A reversed range",
      shows: "The higher bound comes first, which is what REV requires",
      input: "key: leaderboard\nby: score\nmin: 100\nmax: 500\nreverse: yes",
      expectFinding: "REDIS-ZRANGE-REV",
    },
    {
      label: "LIMIT on an index range",
      shows: "A combination Redis rejects, because index ranges already take start and stop",
      input: "key: leaderboard\nby: index\nmin: 0\nmax: -1\nlimit: 0 10",
      expectFinding: "REDIS-ZRANGE-LIMIT",
    },
  ],
  "redis-scan-planner": [
    {
      label: "A COUNT that will stall the server",
      shows: "Each call is one operation on the single thread, so a huge COUNT is a pause",
      input: "keyspace-size: 10000000\ncount: 50000",
      expectFinding: "REDIS-SCAN-COUNT",
    },
    {
      label: "Scanning a cluster",
      shows: "SCAN answers for one node, not for the cluster",
      input: "keyspace-size: 5000000\ncount: 500\ncluster: yes",
      expectFinding: "REDIS-SCAN-CLUSTER",
    },
  ],
  "redis-key-name-validator": [
    {
      label: "Every key in one slot",
      shows: "A constant hash tag puts the whole keyspace on a single node",
      input: "{app}:user:1\n{app}:user:2\n{app}:user:3\n{app}:user:4\n{app}:user:5\n{app}:user:6",
      expectFinding: "REDIS-KEY-HOTSLOT",
    },
    {
      label: "A key with a space",
      shows: "Legal, and painful in every shell and every log",
      input: "user:1\na key with spaces\nsession:abc",
      expectFinding: "REDIS-KEY-WHITESPACE",
    },
  ],
  "redis-cluster-compatibility-checker": [
    {
      label: "Keys in different slots",
      shows: "A multi-key command that fails with CROSSSLOT once sharded",
      input: "MGET user:1:name user:2:email",
      expectFinding: "REDIS-CC-CROSSSLOT",
    },
    {
      label: "The same command, hash-tagged",
      shows: "The keys share a slot, so this one works on a cluster",
      input: "MGET user:{42}:name user:{42}:email",
      expectFinding: "REDIS-CC-SAMESLOT",
    },
  ],

  // --- MCP -----------------------------------------------------------------


  "mcp-server-config-validator": [
    {
      label: "Servers under no recognised key",
      shows: "The file parses, the client finds nothing, and no error appears anywhere",
      input: '{\n  "filesystem": {\n    "command": "npx",\n    "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me"]\n  }\n}',
      expectFinding: "MCP-VAL-NO-KEY",
    },
    {
      label: "docker run -it",
      shows: "The -t is habit from interactive shells and it corrupts the framing by echoing input back",
      input: '{\n  "mcpServers": {\n    "db": {\n      "command": "docker",\n      "args": ["run", "-it", "--rm", "my/mcp-server"]\n    }\n  }\n}',
      expectFinding: "MCP-VAL-DOCKER-TTY",
    },
    {
      label: "args written as a string",
      shows: "One argument containing a space, not two arguments",
      input: '{\n  "mcpServers": {\n    "a": { "command": "npx", "args": "-y @scope/server" }\n  }\n}',
      expectFinding: "MCP-VAL-ARGS-NOT-ARRAY",
    },
  ],

  "mcp-jsonrpc-message-validator": [
    {
      label: "A null id",
      shows: "Legal JSON-RPC 2.0 and forbidden by MCP, so a generic validator passes it",
      input: '{"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}}',
      expectFinding: "MCP-RPC-ID-NULL",
    },
    {
      label: "args instead of arguments",
      shows: "The tool runs with no arguments at all and reports a missing required field, which reads as a schema problem",
      input: '{"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "read_file", "args": {"path": "/tmp/a"}}}',
      expectFinding: "MCP-RPC-CALL-ARGS-KEY",
    },
    {
      label: "A batch array",
      shows: "Valid under revision 2025-03-26 and removed in 2025-06-18, so it now fails as a parse error rather than a version error",
      input: '[{"jsonrpc": "2.0", "id": 1, "method": "ping"},\n {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}]',
      expectFinding: "MCP-RPC-BATCH",
    },
  ],

  "mcp-stdio-session-debugger": [
    {
      label: "A log line on stdout",
      shows: "One banner in the middle of the stream desynchronises the reader for everything after it",
      input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}\nServer running on stdio\n{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}',
      expectFinding: "MCP-STDIO-POLLUTION",
    },
    {
      label: "A request nobody answered",
      shows: "The usual cause is a handler that threw inside an async function, rejecting a promise nobody awaited",
      input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}\n{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"slow","arguments":{}}}',
      expectFinding: "MCP-STDIO-UNANSWERED",
    },
    {
      label: "An id reused after being answered",
      shows: "MCP requires ids unique for the session, not merely unique among the requests still open",
      input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}}\n{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}',
      expectFinding: "MCP-STDIO-ID-REUSED",
    },
  ],

  "mcp-capability-negotiation-checker": [
    {
      label: "A server that declares nothing",
      shows: "It implements tools and gets an empty tool list in every client, because a client does not call tools/list for an undeclared capability",
      input: '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"s","version":"1.0"}}}',
      expectFinding: "MCP-CAP-SERVER-EMPTY",
    },
    {
      label: "The server answered an older revision",
      shows: "Negotiation working as designed, and the client now has to decide whether it can actually speak that revision",
      input: '[{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"c","version":"1"}}},\n {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{"tools":{}},"serverInfo":{"name":"s","version":"1"}}}]',
      expectFinding: "MCP-CAP-VERSION-MISMATCH",
    },
    {
      label: "listChanged as a promise",
      shows: "Declaring it tells clients to cache the list and wait for a notification, so never sending one leaves them stale forever",
      input: '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"s","version":"1"}}}',
      expectFinding: "MCP-CAP-LISTCHANGED",
    },
  ],

  "mcp-tool-schema-validator": [
    {
      label: "The Anthropic spelling",
      shows: "input_schema is camelCased inputSchema in MCP, and the client reads a tool with no schema at all",
      input: '{\n  "name": "read_file",\n  "input_schema": {\n    "type": "object",\n    "properties": { "path": { "type": "string" } }\n  }\n}',
      expectFinding: "MCP-SCHEMA-SNAKE-CASE",
    },
    {
      label: "Constraints that get dropped",
      shows: "maximum and maxLength are accepted and then not applied, so your tool receives values that violate them",
      input: '{\n  "type": "object",\n  "properties": {\n    "name": { "type": "string", "description": "The name.", "maxLength": 40 },\n    "count": { "type": "integer", "description": "How many.", "maximum": 100 }\n  },\n  "required": ["name"]\n}',
      expectFinding: "MCP-SCHEMA-WEAK-KEYWORDS",
    },
    {
      label: "A recursive schema",
      shows: "Fine where the schema is advisory, and rejected outright under strict structured output",
      input: '{\n  "type": "object",\n  "properties": {\n    "value": { "type": "string", "description": "This node." },\n    "child": { "$ref": "#" }\n  },\n  "required": ["value"]\n}',
      expectFinding: "MCP-SCHEMA-RECURSIVE",
    },
  ],

  "mcp-tool-definition-linter": [
    {
      label: "Two tools a model cannot tell apart",
      shows: "With the same vocabulary in both descriptions there is nothing to choose on, so it picks by name similarity",
      input: '{"tools": [\n  {"name": "get_user", "description": "Fetch a user record from the database by identifier. Call this when you need user details.", "inputSchema": {"type": "object", "properties": {}}},\n  {"name": "fetch_user", "description": "Fetch a user record from the database by identifier. Call this when you need user details.", "inputSchema": {"type": "object", "properties": {}}}\n]}',
      expectFinding: "MCP-LINT-AMBIGUOUS-PAIR",
    },
    {
      label: "A description with no trigger",
      shows: "Stating capability without stating when to call it under-triggers, and the lift comes from the tool's own description",
      input: '{"tools": [\n  {"name": "get_weather", "description": "Returns the current weather for a city as a JSON object.", "inputSchema": {"type": "object", "properties": {"city": {"type": "string", "description": "City name."}}}}\n]}',
      expectFinding: "MCP-LINT-NO-TRIGGER",
    },
    {
      label: "Two tools with one name",
      shows: "Most clients keep the last and drop the first without reporting it, so a tool silently stops existing",
      input: '{"tools": [\n  {"name": "search", "description": "Search the docs. Call this when asked how something works.", "inputSchema": {"type": "object", "properties": {}}},\n  {"name": "search", "description": "Search the issue tracker. Call this when asked about bugs.", "inputSchema": {"type": "object", "properties": {}}}\n]}',
      expectFinding: "MCP-LINT-DUPLICATE",
    },
  ],

  "mcp-resource-uri-validator": [
    {
      label: "A glob, not a template",
      shows: "The asterisk is a literal asterisk, so this addresses exactly one resource whose name contains one",
      input: "file:///logs/*.log",
      expectFinding: "MCP-URI-GLOB",
    },
    {
      label: "Reserved expansion",
      shows: "{+var} deliberately does not escape slashes, which is what lets a value contribute path structure and what lets it traverse",
      input: "file:///project/{+path}/{name}.log\npath=logs/2026\nname=app",
      expectFinding: "MCP-URI-RESERVED-EXPANSION",
    },
    {
      label: "Two slashes in a file URI",
      shows: "file://etc/hosts parses etc as a HOST; the empty authority in file:/// is what makes the rest a path",
      input: "file://etc/hosts",
      expectFinding: "MCP-URI-FILE-SLASHES",
    },
  ],

  // --- AI infrastructure ---------------------------------------------------

  "llm-sse-stream-decoder": [
    {
      label: "An answer that was cut off",
      shows: "The text reads as finished and the stop reason says otherwise, which is the only place that fact appears",
      input: 'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5"}}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"The three main causes are"}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}',
      expectFinding: "LLM-SSE-INCOMPLETE",
    },
    {
      label: "A tool call cut off mid-argument",
      shows: "Tool input arrives as partial_json fragments, and an incomplete concatenation is what a dropped stream looks like",
      input: 'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5"}}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"get_weather","input":{}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"loc"}}',
      expectFinding: "LLM-SSE-TOOL-JSON-INCOMPLETE",
    },
    {
      label: "The cached usage split",
      shows: "input_tokens is the uncached remainder, so reading it alone under-reports the prompt by however well the cache is working",
      input: 'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5","usage":{"input_tokens":120,"cache_read_input_tokens":18400,"cache_creation_input_tokens":0}}}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Done."}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}',
      expectFinding: "LLM-SSE-USAGE-SPLIT",
    },
  ],

  "llm-tool-definition-converter": [
    {
      label: "MCP annotations have nowhere to go",
      shows: "readOnlyHint and its siblings are how a client decides what needs confirmation, and no other format has them",
      input: 'to: anthropic\n{\n  "name": "delete_file",\n  "description": "Delete a file. Use this when the user asks to remove one.",\n  "inputSchema": { "type": "object", "properties": { "path": { "type": "string" } } },\n  "annotations": { "destructiveHint": true, "idempotentHint": false }\n}',
      expectFinding: "LLM-TOOL-ANNOTATIONS-LOST",
    },
    {
      label: "strict without the conditions it requires",
      shows: "Strict mode needs additionalProperties: false on every object, and the request is rejected rather than the call",
      input: 'to: openai\n{\n  "name": "book",\n  "description": "Book a seat. Call this once the user confirms.",\n  "strict": true,\n  "input_schema": {\n    "type": "object",\n    "properties": { "seat": { "type": "string" } },\n    "required": ["seat"]\n  }\n}',
      expectFinding: "LLM-TOOL-STRICT-ADDITIONAL",
    },
  ],

  "llm-json-schema-strict-checker": [
    {
      label: "The two most common rejections",
      shows: "additionalProperties: false is required on every object, and every property must appear in required",
      input: '{\n  "type": "object",\n  "properties": {\n    "city": { "type": "string", "description": "City name." },\n    "units": { "type": "string", "description": "Units." }\n  },\n  "required": ["city"]\n}',
      expectFinding: "LLM-STRICT-ADDITIONAL-PROPERTIES",
    },
    {
      label: "A bound that is refused rather than ignored",
      shows: "The same keyword is silently dropped in a non-strict request and rejects the request outright in a strict one",
      input: '{\n  "type": "object",\n  "additionalProperties": false,\n  "properties": {\n    "days": { "type": "integer", "description": "How many days.", "maximum": 14 }\n  },\n  "required": ["days"]\n}',
      expectFinding: "LLM-STRICT-REJECTED-KEYWORDS",
    },
    {
      label: "Recursion cannot be compiled",
      shows: "A self-reference has no bounded shape, so there is no grammar to build from it",
      input: '{\n  "type": "object",\n  "additionalProperties": false,\n  "properties": {\n    "name": { "type": "string", "description": "This node." },\n    "child": { "$ref": "#" }\n  },\n  "required": ["name", "child"]\n}',
      expectFinding: "LLM-STRICT-RECURSIVE",
    },
  ],





  // --- Cost & compliance ---------------------------------------------------


  "cloud-tagging-policy-validator": [
    {
      label: "Two capitalisations of one key",
      shows: "Tag keys are case-sensitive, so every report grouped by one silently omits the resources carrying the other",
      input: '{\n  "tags": {\n    "cc": { "tag_key": { "@@assign": "CostCenter" } },\n    "cc_legacy": { "tag_key": { "@@assign": "costcenter" } }\n  }\n}',
      expectFinding: "CLOUD-TAG-CASE-COLLISION",
    },
    {
      label: "Defined but not enforced",
      shows: "Without enforced_for the policy is a compliance report, not a control: non-compliant resources are created successfully",
      input: '{\n  "tags": {\n    "owner": { "tag_key": { "@@assign": "Owner" } }\n  }\n}',
      expectFinding: "CLOUD-TAG-NOT-ENFORCED",
    },
    {
      label: "An allow-list that allows both",
      shows: "Permitting prod and Prod splits the dimension for the rest of time, which is what the allow-list existed to prevent",
      input: '{\n  "tags": {\n    "env": {\n      "tag_key": { "@@assign": "Environment" },\n      "tag_value": { "@@assign": ["prod", "Prod", "staging"] }\n    }\n  }\n}',
      expectFinding: "CLOUD-TAG-VALUE-CASE-VARIANTS",
    },
  ],
};
