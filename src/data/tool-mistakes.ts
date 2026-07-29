// Common mistakes, per tool.
//
// Most of this content already existed inside ToolExplainer prose. Promoting it
// to a named block is largely presentation: somebody scanning a page for "what
// am I getting wrong" was not finding the answer, because it was in the third
// paragraph of a section called something else.
//
// The shape is fixed on purpose. A mistake that cannot be written as
// "what people do / why it is wrong / what to do instead" is usually not a
// mistake, it is a preference, and it does not belong here.
//
// See TOOL-PAGE-PATTERN.md.

export interface ToolMistake {
  /** What people actually do. Written as the action, not as advice. */
  mistake: string;
  /** Why it is wrong, and what the symptom looks like. */
  why: string;
  /** The concrete alternative. */
  instead: string;
}

export const TOOL_MISTAKES: Record<string, ToolMistake[]> = {
  "redis-hash-slot-calculator": [
    {
      mistake: "Writing `{}` as a hash tag",
      why: "Empty braces are not a tag. Redis hashes the whole key including the braces, so keys the author believes are co-located are spread across slots.",
      instead: "A tag needs at least one byte between the braces. `{user1000}:profile`, never `{}user1000:profile`.",
    },
    {
      mistake: "Assuming an even slot split means an even key split",
      why: "Slots are the unit of assignment, not of work. A tag used by a large tenant puts all of that tenant's keys in one slot, and no rebalance can separate them.",
      instead: "Choose the tag so it partitions the data, usually per user or per tenant, not per batch or per job.",
    },
    {
      mistake: "Reading the node column as the real topology",
      why: "Slot-to-node assignment lives in the cluster and changes with every resharding. Nothing computed in a browser can know it.",
      instead: "Use CLUSTER NODES or CLUSTER SLOTS for the actual mapping. The node column here only illustrates distribution.",
    },
  ],

  "redis-hash-tag-tester": [
    {
      mistake: "Relying on two untagged keys that happen to share a slot",
      why: "CRC16 has only 16,384 outputs, so collisions happen. The command works today and breaks the day somebody renames a key, with no warning.",
      instead: "If co-location is a requirement rather than luck, make it a hash tag.",
    },
    {
      mistake: "Expecting CROSSSLOT to depend on which node the keys are on",
      why: "It is a slot check, not a node check. Two slots on the same node today still fail, because the answer has to survive a resharding that has not happened yet.",
      instead: "Give the keys a shared tag, or issue one command per key.",
    },
    {
      mistake: "Tagging by operation instead of by entity",
      why: "A tag like `{batch1}` co-locates keys that only belong together briefly, and they stay clustered forever, producing a hot slot nothing can spread.",
      instead: "Tag the thing the keys are about: the user, the tenant, the order.",
    },
  ],

  "resp-protocol-decoder": [
    {
      mistake: "Treating the bulk length as a character count",
      why: "It counts BYTES. A value holding `é` is `$2` and one holding an emoji is `$4`. A decoder using string length works until the first non-ASCII value, then desynchronises the whole stream.",
      instead: "Encode to UTF-8 first and count the bytes.",
    },
    {
      mistake: "Accepting a bare LF as a terminator",
      why: "RESP terminates every part with CRLF. A capture that lost its CR will decode in a lenient parser and be rejected by a real client, so the lenient parser hides the actual bug.",
      instead: "Treat a bare LF as an error and report where it is, which is what this tool does.",
    },
    {
      mistake: "Escaping data inside a bulk string",
      why: "There is nothing to escape. Bulk strings are length prefixed, so any byte is legal inside them including CR, LF and NUL.",
      instead: "Send the bytes as they are and set the length correctly.",
    },
  ],

  "resp3-decoder": [
    {
      mistake: "Assuming a client upgrade cannot change reply shapes",
      why: "RESP3 is negotiated per connection with HELLO 3. The same command returns a flat array on RESP2 and a real map on RESP3, so code indexing by position breaks.",
      instead: "Check whether your client sends HELLO 3, and read replies by key rather than by index where the protocol allows it.",
    },
    {
      mistake: "Relying on the order of a set reply",
      why: "SMEMBERS on RESP2 returns an array, which implies an order that does not exist. On RESP3 it is a set and the client may hand you an unordered collection.",
      instead: "Sort explicitly if order matters. It never came from Redis.",
    },
  ],

  "redis-command-to-resp": [
    {
      mistake: "Leaving a value with spaces unquoted",
      why: "`SET k hello world` is four arguments and an error. redis-cli splits on whitespace outside quotes, which is where wrong number of arguments comes from.",
      instead: 'Quote it: `SET k "hello world"`.',
    },
    {
      mistake: "Using the inline command form in a client",
      why: "It cannot carry a value containing a space, a newline or a null byte, and it cannot express an empty argument. It exists for telnet, not for clients.",
      instead: "Send the array-of-bulk-strings form, which has none of those limits.",
    },
  ],

  "redis-glob-pattern-tester": [
    {
      mistake: "Using `**` expecting it to cross a separator",
      why: "Redis collapses consecutive stars, so `**` is exactly `*`. Redis keys have no path structure for a recursive star to descend.",
      instead: "Use a single `*`, which already crosses colons.",
    },
    {
      mistake: "Writing `{a,b}` as alternation",
      why: "Redis has no brace expansion; those are five literal characters. In cluster mode braces mean a hash tag, so the pattern can accidentally interact with routing.",
      instead: "Run two SCAN calls, or use a character class if the alternatives are single characters.",
    },
    {
      mistake: "Running KEYS on a production instance",
      why: "KEYS walks the entire keyspace in one blocking operation. On a large instance that is a stall for every other client, caused by a command that looks read-only and harmless.",
      instead: "SCAN with MATCH, which returns a cursor and does bounded work per call.",
    },
  ],

  "redis-url-parser": [
    {
      mistake: "Typing `redis://` when TLS was intended",
      why: "The TLS scheme is `rediss://` with two s. The typo is invisible, produces a working connection, and sends the password across the network in the clear.",
      instead: "Check the scheme has two s wherever a password is present.",
    },
    {
      mistake: "Putting a raw password containing @ or / in the URL",
      why: "Unencoded, the URL parses into something else entirely rather than failing, so the client connects to the wrong host or database with no error.",
      instead: "Percent-encode the password, or supply it separately where the client allows it.",
    },
    {
      mistake: "Reading the path as a path",
      why: "It is the database index. `redis://host/2` means database 2, and Redis Cluster supports database 0 only, so any other index cannot work against a cluster.",
      instead: "Leave it off unless you mean a specific database.",
    },
  ],

  "redis-memory-unit-converter": [
    {
      mistake: "Writing `maxmemory 1g` meaning one gibibyte",
      why: "A suffix without `b` is decimal. 1g is 1,000,000,000 bytes and 1gb is 1,073,741,824, so the config gives about seven percent less than the capacity plan assumed.",
      instead: "Write `1gb`. The symptom otherwise is eviction starting earlier than expected, discovered weeks later.",
    },
    {
      mistake: "Setting a container memory limit equal to maxmemory",
      why: "maxmemory bounds the dataset as Redis accounts for it. Replication buffers, client output buffers, the AOF rewrite buffer and allocator fragmentation all sit outside it, so resident size is reliably larger.",
      instead: "Leave headroom. maxmemory at roughly 60 to 70 percent of the container limit is a common starting point.",
    },
    {
      mistake: "Using `maxmemory -1` for unlimited",
      why: "That is a parse error, not a synonym for unlimited. Redis refuses to start.",
      instead: "`maxmemory 0` means no limit, and is the default on a 64-bit build.",
    },
  ],

  "redis-ttl-converter": [
    {
      mistake: "Treating -1 and -2 as durations",
      why: "They are sentinels. -1 means the key exists with no expiry and -2 means it does not exist, so a dashboard averaging TTLs quietly folds negative numbers into the mean.",
      instead: "Filter them out and count them separately. They answer a different question from a remaining lifetime.",
    },
    {
      mistake: "Refreshing a value with a plain SET",
      why: "SET clears an existing expiry. A refresh path written this way silently makes keys permanent, which shows up as a cache that stops evicting and grows.",
      instead: "SET ... KEEPTTL to preserve it, or SET ... EX to set both atomically.",
    },
    {
      mistake: "Setting the key and its expiry in two commands",
      why: "If the process dies between them the key exists with no TTL, forever. It is also two round trips.",
      instead: "SET key value EX seconds does both atomically in one call.",
    },
  ],

  "redis-stream-id-parser": [
    {
      mistake: "Building an ID from a seconds timestamp",
      why: "The first half is milliseconds. A seconds value is a thousand times too small, so it sorts before every real entry and XRANGE from it returns the whole stream.",
      instead: "Multiply by 1000, or let the server generate the ID with `*`.",
    },
    {
      mistake: "Passing 0 to XREADGROUP expecting new messages",
      why: "Any ID other than `>` returns that consumer's PENDING entries, so the consumer re-reads its own unacknowledged messages forever and never sees anything new.",
      instead: "Use `>` for new messages. Use 0 deliberately, and only to recover the pending list.",
    },
    {
      mistake: "Generating IDs client-side to control ordering",
      why: "Every ID has to beat the stream's current top or XADD is rejected, and coordinating that across producers is not worth doing.",
      instead: "XADD with `*` and let the server handle both the clock and the sequence.",
    },
  ],

  "redis-conf-validator": [
    {
      mistake: "Editing a directive that appears twice in the file",
      why: "Redis uses the last occurrence and ignores earlier ones silently. An edit made above another copy has no effect and looks like Redis ignored it.",
      instead: "Search the whole file for the directive before changing it.",
    },
    {
      mistake: "Splitting config lines on whitespace when reading them",
      why: "Values can be quoted. `save \"\"` disables snapshotting entirely, and a naive split reads it as something else.",
      instead: "Respect the quoting, which is the same splitter Redis uses for inline commands.",
    },
    {
      mistake: "Putting an include at the top and expecting it to win",
      why: "Includes are processed positionally, so a file included at the top is overridden by everything below it, and one at the end overrides everything above.",
      instead: "Place the include according to which side you want to win, and say so in a comment.",
    },
  ],

  "redis-config-linter": [
    {
      mistake: "Adding a bind line without setting a password",
      why: "protected-mode only refuses outside connections while there is no password and no bind. Adding a bind removes that guard, and an unauthenticated Redis on a network is remote code execution, not just a data leak.",
      instead: "Set requirepass or ACL users before changing bind or protected-mode.",
    },
    {
      mistake: "Running a cache on the default eviction policy",
      why: "noeviction is the default and refuses writes at the limit while reads keep working. For a cache that is an outage arriving by omission.",
      instead: "allkeys-lru or allkeys-lfu for a cache. Keep noeviction only where the data must not be dropped.",
    },
    {
      mistake: "Choosing a volatile- policy without TTLs on the keys",
      why: "Those policies only evict keys that have a TTL. With no TTLs there is nothing eligible, so they behave exactly like noeviction and the failure looks like a broken policy.",
      instead: "Confirm keys actually get a TTL, or use the allkeys- variant.",
    },
  ],

  "redis-conf-to-config-set": [
    {
      mistake: "Applying a fix with CONFIG SET and stopping there",
      why: "It changes memory only. The next restart, for any reason, reverts it. The classic version is a limit raised during an incident and undone weeks later by an unrelated deploy.",
      instead: "Follow with CONFIG REWRITE, or make the same edit in the file.",
    },
    {
      mistake: "Running CONFIG SET appendonly yes at peak",
      why: "It starts an AOF rewrite immediately, which forks the process. On a large dataset that is a memory spike and a latency event.",
      instead: "Do it during a quiet period, and watch used_memory_rss while it runs.",
    },
  ],

  "redis-acl-decoder": [
    {
      mistake: "Writing `-@dangerous +@all`",
      why: "Rules apply strictly left to right, so `+@all` overwrites the revocation and the user has every command. ACL GETUSER shows the resulting permissions rather than the mistake.",
      instead: "`+@all -@dangerous`. Grant first, subtract after.",
    },
    {
      mistake: "Granting commands without a key pattern",
      why: "Keys and commands are independent axes. The user can run everything and touch nothing, and the NOPERM error names the key, which sends people looking in the wrong place.",
      instead: "Add `~pattern` alongside the command rules.",
    },
    {
      mistake: "Reading nopass as no access",
      why: "It means ANY password authenticates, including an empty one. It is unrestricted access for anyone who can reach the port.",
      instead: "`off` disables a user. `nopass` opens it.",
    },
  ],

  "redis-acl-validator": [
    {
      mistake: "Putting the password in with `>`",
      why: "That takes clear text, which then lives in the config file, in shell history, and in any log that captured the command. Redis stores it hashed; everything upstream of Redis saw it.",
      instead: "Use `#<sha256hex>`. ACL GETUSER shows existing hashes so you can convert without the original.",
    },
    {
      mistake: "Using -@slow to restrict a user",
      why: "@slow means every command not in @fast, which includes a great many ordinary ones. It is far more restrictive than it sounds and breaks applications in ways that look unrelated.",
      instead: "Name the categories you want: +@read +@write +@keyspace.",
    },
    {
      mistake: "Upgrading to 7.0 with pub/sub users",
      why: "acl-pubsub-default changed from allchannels to resetchannels, so users that worked on 6.x lose channel access on upgrade.",
      instead: "Grant `&pattern` explicitly rather than relying on the default.",
    },
  ],

  "redis-info-analyzer": [
    {
      mistake: "Reading a single INFO sample as a rate",
      why: "keyspace_hits, expired_keys, evicted_keys and the rest count from startup. On an instance up for a month, a collapse an hour ago is averaged away to nothing.",
      instead: "Take two samples a minute apart and subtract. The difference is the rate.",
    },
    {
      mistake: "Ignoring a fragmentation ratio below 1",
      why: "Below 1 means the OS has swapped part of the dataset to disk. Redis is single threaded, so a page fault stalls every client. It is the worst number in INFO and it looks like a small one.",
      instead: "Fix the memory pressure or disable swap for the process. Tuning Redis will not help.",
    },
    {
      mistake: "Treating evicted_keys and expired_keys as the same thing",
      why: "Expired means a TTL elapsed, which was intended. Evicted means memory pressure removed a key that had not expired, which for a datastore is silent data loss.",
      instead: "Alert on evicted_keys separately, and at a threshold of zero for anything that is not a cache.",
    },
  ],

  "redis-slowlog-analyzer": [
    {
      mistake: "Concluding nothing is slow because the log is short",
      why: "It is a ring buffer of slowlog-max-len entries, 128 by default. On a busy instance that can be a few seconds of history.",
      instead: "Raise slowlog-max-len, and lower slowlog-log-slower-than while investigating.",
    },
    {
      mistake: "Assuming the recorded time is what the client experienced",
      why: "It measures execution only, not reading the request or writing the reply. A command returning a large result takes far longer in wall-clock terms, and that time also blocks the server.",
      instead: "Compare against client-side latency. A gap between them points at result size or network.",
    },
    {
      mistake: "Expecting lua-time-limit to stop a long script",
      why: "It only controls when the server starts answering others with BUSY. The script keeps running, and once it has written anything the only exit is SHUTDOWN NOSAVE.",
      instead: "Keep scripts short and bounded. Do not use them for bulk work.",
    },
  ],

  "redis-cluster-nodes-parser": [
    {
      mistake: "Matching the flags field against `master`",
      why: "The node you asked carries `myself,master`, so a whole-string comparison fails on exactly one line in every output: the one describing the node you connected to.",
      instead: "Split the field on commas and check membership.",
    },
    {
      mistake: "Counting bracketed slots as coverage",
      why: "`[slot-<-id]` and `[slot->-id]` are migrating, not owned. Counting them makes a half-finished resharding look like a healthy cluster.",
      instead: "Count only bare slots and ranges, and report migration separately.",
    },
    {
      mistake: "Opening the client port and not the bus port",
      why: "Nodes gossip on the client port plus 10000. Blocking it while allowing the client port gives a cluster where every node believes every other is down, while clients connect fine.",
      instead: "Open both ports between all nodes.",
    },
  ],

  "redis-cluster-slot-visualizer": [
    {
      mistake: "Rebalancing slots to fix uneven memory",
      why: "Slots are not keys and not bytes. One slot can hold one small string or a hash with millions of fields, so two nodes with identical slot counts can differ by an order of magnitude.",
      instead: "Compare used_memory per node from INFO first, then decide whether slot movement is the right lever.",
    },
    {
      mistake: "Adding a node and expecting it to take traffic",
      why: "A new primary joins with zero slots and stays idle until slots are moved to it. It is not a load balancer pool.",
      instead: "Run redis-cli --cluster rebalance after adding, during a quiet period.",
    },
  ],

  "redis-keyspace-notification-flags": [
    {
      mistake: "Setting `notify-keyspace-events A` and waiting for events",
      why: "A selects event classes but no channel, so nothing is ever published. The configuration is valid and accepted, and the result is total silence with nothing to debug.",
      instead: "Add K or E, or both. `KEA` is the usual value.",
    },
    {
      mistake: "Expecting A to include everything",
      why: "A expands to g$lshzxetd and deliberately excludes `n` for new-key and `m` for key-miss events, because both are very high volume.",
      instead: "Add `m` or `n` explicitly, after checking what volume that means for your workload.",
    },
    {
      mistake: "Using expired events as a scheduler",
      why: "The event fires when the key is actually removed, lazily on access or via a sampling cycle, not when the TTL passes. A key nobody touches can wait a long time.",
      instead: "A sorted set keyed by expiry that you poll gives you control over the precision.",
    },
    {
      mistake: "Relying on notifications not to be missed",
      why: "They are ordinary pub/sub. A message published while no subscriber is connected is discarded, with no buffer, no replay and no acknowledgement.",
      instead: "Use a stream with a consumer group, which has both acknowledgement and replay.",
    },
  ],

  // --- batch two ------------------------------------------------------------

  "dockerfile-linter": [
    { mistake: "Putting a credential in ENV or ARG", why: "Both end up in the image layers and in `docker history`. Deleting the file in a later layer does not remove it, because layers are additive.", instead: "Use BuildKit secret mounts for build time, and inject runtime values from the orchestrator." },
    { mistake: "Using :latest as a base", why: "The build is not reproducible, and a rebuild months later can pull a different major version. It also defeats any image scanning that pins to a digest.", instead: "Pin to a specific tag, and to a digest where the registry supports it." },
    { mistake: "Leaving the container running as root", why: "Without a USER directive the process is root inside the container, which matters the moment a volume is mounted or a kernel escape exists.", instead: "Create a user and switch to it before CMD." },
  ],

  "iam-policy-analyzer": [
    { mistake: "Granting s3:* because the resource is scoped", why: "The service wildcard includes DeleteBucket, PutBucketPolicy and PutBucketAcl. Scoping the resource does not stop the bucket being made public.", instead: "List the actions the application calls. CloudTrail shows exactly which those are." },
    { mistake: "Reading Deny as a filter", why: "An explicit Deny always wins and cannot be overridden by any Allow, in any policy, including a resource policy. It is not a precedence hint.", instead: "Use Deny for guardrails you never want bypassed, and scope Allow properly for everything else." },
    { mistake: "Assuming a wildcard resource is fine on a read-only action", why: "Read-only across every resource still exposes every secret, parameter and bucket the account holds.", instead: "Scope the resource ARN even for reads." },
  ],

  "jwt-decoder": [
    { mistake: "Trusting a decoded payload", why: "Decoding is not verification. Anyone can craft a token with any claims; only checking the signature against the expected key makes them meaningful.", instead: "Verify the signature server-side, and reject alg: none outright." },
    { mistake: "Putting personal data in the payload", why: "A JWT is base64, not encrypted. Anything in it is readable by anyone holding the token, including browser extensions and proxy logs.", instead: "Carry an opaque subject id and look the rest up server-side." },
    { mistake: "Relying on exp alone for logout", why: "A token stays valid until it expires. There is no way to revoke one without server-side state.", instead: "Keep expiry short and pair with a refresh token you can revoke." },
  ],

  "cron-expression-parser": [
    { mistake: "Setting both day-of-month and day-of-week", why: "When both are restricted, cron ORs them rather than ANDing. `0 0 1 * 1` runs on the 1st AND every Monday, not on Mondays that fall on the 1st.", instead: "Leave one field as * , or use two separate schedules." },
    { mistake: "Assuming a CronJob runs in your timezone", why: "Kubernetes CronJobs ran in the kube-controller-manager's timezone, usually UTC, until the timeZone field arrived in 1.27.", instead: "Set spec.timeZone on 1.27 or later, and write the schedule in UTC otherwise." },
    { mistake: "Scheduling every minute for a job that takes longer", why: "With the default concurrencyPolicy of Allow, runs overlap and pile up until the node runs out of resources.", instead: "Set concurrencyPolicy: Forbid, and make the interval longer than the worst-case run." },
  ],

  "cidr-calculator": [
    { mistake: "Writing a CIDR with host bits set", why: "10.0.0.5/24 is not a network address. Some tools silently mask it to 10.0.0.0/24, some reject it, and some treat it as a host route.", instead: "Write the network address, 10.0.0.0/24, and let the tool tell you the usable range." },
    { mistake: "Expecting AWS to give you all the addresses", why: "AWS reserves five addresses in every subnet: network, VPC router, DNS, future use, and broadcast. A /28 gives eleven usable addresses, not sixteen.", instead: "Size subnets with the five reserved addresses subtracted." },
    { mistake: "Overlapping ranges across VPCs you may later peer", why: "VPC peering and transit gateways refuse overlapping CIDRs, and the discovery usually happens at the moment two teams need to connect.", instead: "Allocate from one plan up front, even for environments that seem unrelated." },
  ],

  "csp-evaluator": [
    { mistake: "Keeping 'unsafe-inline' in script-src", why: "It permits exactly the injection CSP exists to stop, so the rest of the policy is close to decorative against XSS.", instead: "Use a nonce or a hash. 'strict-dynamic' with a nonce is the modern shape." },
    { mistake: "Setting only script-src", why: "Directives without a value do not fall back to script-src, only to default-src. Without default-src, object-src, base-uri and form-action are unrestricted.", instead: "Set default-src 'none' and open up only what the page needs." },
    { mistake: "Forgetting base-uri", why: "An injected <base> tag rewrites every relative URL on the page, including script sources, which routes around a script-src allowlist.", instead: "Set base-uri 'self' or 'none'." },
  ],

  "terraform-scanner": [
    { mistake: "Opening a management port to 0.0.0.0/0 temporarily", why: "Temporary rules outlive the reason for them, and scanners find port 22 within minutes of it opening.", instead: "Use a bastion or SSM Session Manager. If a rule must be temporary, give it an expiry in the ticket and a follow-up." },
    { mistake: "Putting credentials in a provider block", why: "They end up in version control and in state. Terraform state stores them in plain text regardless of where they came from.", instead: "Use the provider's own credential chain: environment, profile or instance role." },
    { mistake: "Treating terraform validate as a security check", why: "It checks syntax and internal consistency. It has no opinion about whether a bucket is public.", instead: "Run a security scanner as a separate step. This page does the same rules without installing one." },
  ],

  "kubernetes-label-validator": [
    { mistake: "Using a label value longer than 63 characters", why: "The limit applies to the value, and a common source is a Git branch name or a full image reference pasted into a label.", instead: "Truncate deliberately, or move the long value to an annotation, which allows far more." },
    { mistake: "Putting a URL or an image reference in a label", why: "Label values cannot contain slashes or colons. Annotations can, and are the intended home for anything not used as a selector.", instead: "Labels are for selecting. Annotations are for everything else." },
    { mistake: "Changing a label that a Deployment selects on", why: "spec.selector on a Deployment is immutable after creation. Changing it requires deleting and recreating the Deployment.", instead: "Choose selector labels once, and keep changeable metadata in non-selector labels." },
  ],

  "kubernetes-name-validator": [
    { mistake: "Using a capital letter or an underscore", why: "Most resource names are DNS labels: lowercase alphanumerics and hyphens only. An underscore is the most common rejection.", instead: "Lowercase with hyphens. Convert underscores when translating from Docker Compose service names." },
    { mistake: "Assuming one rule covers every kind", why: "Some kinds use a DNS subdomain, which allows dots, and some use a DNS label, which does not. A name valid for one is rejected for another.", instead: "Check against the kind you are actually creating." },
    { mistake: "Naming close to the 63 character limit", why: "Controllers append suffixes. A Deployment name becomes a ReplicaSet name plus a hash, which becomes a Pod name plus another, and the limit applies at each step.", instead: "Leave roughly 15 characters of headroom." },
  ],

  "kubernetes-quantity-parser": [
    { mistake: "Writing memory: 100m", why: "The m suffix means milli, so this requests one tenth of a BYTE. Kubernetes accepts it, the pod schedules anywhere, and it is then OOM killed immediately.", instead: "Use Mi or Gi for memory. The m suffix is only meaningful for CPU." },
    { mistake: "Using M where Mi was meant", why: "M is 1,000,000 and Mi is 1,048,576. Across a large deployment the difference is real capacity.", instead: "Use the binary suffixes for memory, matching how every monitoring tool reports it." },
    { mistake: "Setting a CPU limit expecting a guarantee", why: "A CPU limit is a throttle, not a reservation. The request is what the scheduler guarantees; the limit only caps the ceiling and causes throttling under load.", instead: "Set requests to what the workload needs. Be cautious with CPU limits, which cause throttling even when the node is idle." },
  ],

  "kubernetes-qos-class-calculator": [
    { mistake: "Leaving resources unset on a production pod", why: "That is BestEffort, which is the first thing evicted under node pressure and gets the lowest CPU share under contention.", instead: "Set requests at minimum. Requests alone give Burstable, which is a large improvement." },
    { mistake: "Aiming for Guaranteed everywhere", why: "It requires limits equal to requests for every container including init containers, which wastes capacity for workloads that burst.", instead: "Reserve Guaranteed for latency-sensitive workloads. Burstable is correct for most things." },
    { mistake: "Forgetting that QoS is computed, not declared", why: "There is no qosClass field to set. It is derived from every container's requests and limits, so one sidecar without them changes the whole pod's class.", instead: "Set resources on every container, sidecars included." },
  ],

  "kafka-producer-config-linter": [
    { mistake: "Enabling idempotence with acks=1", why: "Kafka rejects the combination at startup. Idempotence requires acks=all, because the guarantee depends on the full ISR acknowledging.", instead: "Set acks=all, or turn idempotence off deliberately." },
    { mistake: "Using acks=1 for data that matters", why: "The leader acknowledges before replicating. A leader failure immediately after the ack loses the write with no error anywhere.", instead: "acks=all with min.insync.replicas=2 on a replication factor of 3." },
    { mistake: "Setting retries high without max.in.flight bounded", why: "With retries and more than one in-flight request, a retried batch can be written after a later one, silently reordering records within a partition.", instead: "Enable idempotence, which handles this, or set max.in.flight.requests.per.connection=1." },
  ],

  "kafka-replication-safety-checker": [
    { mistake: "Setting min.insync.replicas equal to the replication factor", why: "With RF=3 and min.isr=3, one broker restarting stops writes entirely. There is no headroom for routine maintenance.", instead: "min.isr = RF - 1. With RF=3 that is 2, which tolerates one broker down." },
    { mistake: "Leaving unclean.leader.election.enable=true", why: "It allows an out-of-sync replica to become leader, which discards acknowledged writes to restore availability.", instead: "Leave it false unless availability genuinely outranks durability, and document the choice." },
    { mistake: "Setting min.insync.replicas without acks=all", why: "min.isr is only consulted for acks=all writes. With acks=1 it does nothing at all, which is why the setting appears not to work.", instead: "The two settings are a pair. Neither works alone." },
  ],

  "kafka-partitioner-calculator": [
    { mistake: "Adding partitions to a keyed topic", why: "Partition assignment is hash(key) mod partitions, so changing the count remaps existing keys and breaks per-key ordering permanently for records already written.", instead: "Size partitions ahead of growth, or create a new topic and migrate if ordering matters." },
    { mistake: "Expecting ordering from null-keyed records", why: "Records with no key are distributed round-robin, so there is no ordering guarantee between them at all.", instead: "Supply a key for anything whose order matters relative to other records." },
    { mistake: "Assuming every client hashes keys the same way", why: "The Java client uses murmur2. librdkafka defaults to a CRC32 based partitioner, so the same key can land on a different partition from a different language.", instead: "Set the partitioner explicitly where producers in different languages write to one topic." },
  ],

  "kafka-topic-name-validator": [
    { mistake: "Mixing dots and underscores in topic names", why: "Kafka's metric names replace both with the same character, so my.topic_name and my_topic.name collide in JMX and one silently overwrites the other's metrics.", instead: "Pick one separator for the whole cluster and stay with it." },
    { mistake: "Naming a topic after a path", why: "The topic name becomes a directory name on every broker, so length and characters are constrained by the filesystem as well as by Kafka.", instead: "Keep names short and flat. 249 characters is the hard ceiling and far shorter is better." },
    { mistake: "Using a name that differs only by case", why: "Topic names are case sensitive to Kafka but the log directories may not be on a case-insensitive filesystem.", instead: "Use lowercase throughout." },
  ],

  "avro-schema-validator": [
    { mistake: "Giving a union a default that does not match its first branch", why: "Avro requires the default to match the FIRST type in the union. [\"null\",\"string\"] must default to null, not to a string.", instead: "Order the union so the default type comes first, usually null." },
    { mistake: "Adding a field with no default", why: "A reader using the old schema cannot supply a value, so the change is not backward compatible and the registry rejects it.", instead: "Give every new field a default, and null with a null union is the usual choice." },
    { mistake: "Renaming a field", why: "Avro matches fields by name, so a rename is a delete plus an add. Old data loses the value entirely.", instead: "Add an alias instead, which Avro resolves during schema resolution." },
  ],

  "unix-timestamp-converter": [
    { mistake: "Reading a seconds timestamp as milliseconds", why: "It lands in January 1970, which looks like an uninitialised value and gets investigated as a bug rather than a unit mismatch.", instead: "Count the digits. Ten is seconds, thirteen is milliseconds, for any date in this era." },
    { mistake: "Storing a time in a signed 32-bit field", why: "It overflows on 19 January 2038. This is not only old C code: some databases and file formats still use it.", instead: "Store 64-bit, and test with a date past 2038 rather than assuming." },
    { mistake: "Treating a Unix timestamp as timezone-free", why: "It is UTC by definition, but almost every display converts to local time somewhere in the stack, which is where an off-by-hours bug enters.", instead: "Keep UTC end to end and convert only at the point of display." },
  ],

  "aws-arn-decoder": [
    { mistake: "Expecting every ARN to have a region and an account", why: "S3 bucket ARNs have neither, because bucket names are globally unique. IAM ARNs have an account but no region.", instead: "Read the empty segments as meaningful rather than as a formatting error." },
    { mistake: "Using a wildcard account in a trust policy", why: "arn:aws:iam::*:role/* trusts every AWS account in existence, which is one of the few genuinely catastrophic IAM mistakes.", instead: "Name the account, and add an ExternalId condition for third-party access." },
    { mistake: "Confusing the bucket ARN with the object ARN", why: "arn:aws:s3:::bucket grants bucket-level actions and arn:aws:s3:::bucket/* grants object-level ones. A policy needs both for most workflows.", instead: "List both ARNs, with the actions each supports." },
  ],

  "docker-compose-to-kubernetes": [
    { mistake: "Expecting privileged: true to translate", why: "There is no safe equivalent. The nearest Kubernetes setting is securityContext.privileged, which grants the same full host access and most clusters block it by policy.", instead: "Work out which capability was actually needed and grant only that." },
    { mistake: "Copying environment values straight into a manifest", why: "A password in Compose becomes a password in a Deployment, in version control, visible to anyone with get on the namespace.", instead: "Move it to a Secret and reference it with secretKeyRef." },
    { mistake: "Assuming depends_on becomes ordering", why: "Kubernetes has no equivalent. Pods start in parallel and a dependency that is not ready produces crash loops until it is.", instead: "Use readiness probes and let the application retry, or an init container that waits." },
  ],

  "docker-run-to-kubernetes": [
    { mistake: "Translating -v / to a hostPath volume", why: "It works and it gives the pod the node's filesystem. Anything that escapes the container owns the node.", instead: "Use a PersistentVolumeClaim, or a ConfigMap for configuration. A hostPath is a last resort with a written reason." },
    { mistake: "Expecting --restart always to map to something", why: "Kubernetes restartPolicy has no direct equivalent, because restarting is what a Deployment does by default. The flag has no meaning in a manifest.", instead: "Drop it. A Deployment restarts failed containers already." },
    { mistake: "Keeping -p host:container as a hostPort", why: "hostPort binds the node's port and limits the pod to one replica per node, which is almost never what was meant.", instead: "Use a Service. NodePort or LoadBalancer depending on how it should be reached." },
  ],

  // --- batch three ----------------------------------------------------------

  "kafka-unit-converter": [
    { mistake: "Assuming a Kafka duration is in seconds", why: "Almost every duration in Kafka config is MILLISECONDS. retention.ms=3600 is one hour of retention in seconds and 3.6 seconds in reality.", instead: "Read the suffix. .ms is milliseconds, .seconds is seconds, and there are few of the latter." },
    { mistake: "Setting retention.bytes expecting a topic-wide limit", why: "It is PER PARTITION. A topic with 12 partitions and retention.bytes=1GB can hold 12GB.", instead: "Divide by the partition count when sizing." },
    { mistake: "Setting max.message.bytes on the broker only", why: "The topic-level override wins, and the producer's max.request.size and the consumer's fetch.max.bytes must both allow it too. Any one of them rejects the message.", instead: "Change all three together, and test with a message at the new size." },
  ],

  "kafka-jaas-config-decoder": [
    { mistake: "Putting the password inline in sasl.jaas.config", why: "It lands in the properties file, in process listings, in container inspect output and in any log that dumps configuration.", instead: "Use a KafkaClient section in a separate JAAS file with restricted permissions, or a config provider that resolves the value at startup." },
    { mistake: "Forgetting the trailing semicolon", why: "A JAAS entry must end with a semicolon. Without it the parse fails with a message about the login module rather than about punctuation.", instead: "End every entry with a semicolon, inside the quoted value." },
    { mistake: "Using PlainLoginModule over a plaintext listener", why: "SASL/PLAIN sends the password essentially in the clear. It is only safe wrapped in TLS, which means SASL_SSL rather than SASL_PLAINTEXT.", instead: "Use SASL_SSL, or SCRAM which does not transmit the password itself." },
  ],

  "kafka-consumer-config-linter": [
    { mistake: "Leaving enable.auto.commit at its default", why: "It commits on a timer, so offsets advance for records the application has not finished processing. A crash then skips them, silently.", instead: "Commit manually after processing, or accept at-most-once and say so in the code." },
    { mistake: "Raising max.poll.records without raising max.poll.interval.ms", why: "More records per poll means longer between polls. Exceed the interval and the broker considers the consumer dead and rebalances, mid-batch, repeatedly.", instead: "Size the two together: worst-case per-record time times max.poll.records must fit inside the interval." },
    { mistake: "Relying on auto.offset.reset as a policy", why: "It only applies when there is no committed offset, so it fires on a brand new group or after retention removed the committed position. latest silently skips a backlog; earliest silently reprocesses everything.", instead: "Set it deliberately and monitor for it firing, because when it does something else has already gone wrong." },
  ],

  "kafka-streams-topology-viewer": [
    { mistake: "Assuming sub-topologies share a thread", why: "Each sub-topology is scheduled independently, and tasks are assigned per sub-topology. A repartition splits one topology into two that no longer share state or ordering.", instead: "Read the sub-topology boundaries as the real parallelism unit." },
    { mistake: "Ignoring the repartition topics", why: "Any key-changing operation followed by an aggregation creates an internal repartition topic, which is real network traffic, real disk and real retention on the cluster.", instead: "Check what the topology creates before deploying it. The topic predictor on this site lists them." },
    { mistake: "Treating a state store as ephemeral", why: "Stores are backed by changelog topics that are compacted and kept forever by default. Deleting the application without cleanup leaves them on the cluster.", instead: "Run the reset tool, and delete the internal topics deliberately." },
  ],

  "kafka-connect-pipeline-visualizer": [
    { mistake: "Setting tasks.max higher than the source can split", why: "A JDBC source with one table produces one task no matter what tasks.max says. The extra capacity is not used and the number is misleading.", instead: "Match tasks.max to the real parallelism: partitions for a sink, tables or partitions for a source." },
    { mistake: "Chaining transforms without checking order", why: "SMTs apply in the order named in the transforms list, and an ExtractNewRecordState after a field-level transform operates on a different record shape than expected.", instead: "Name them in the order they should run, and test with a real record." },
    { mistake: "Running a converter that does not match the data", why: "A JsonConverter reading Avro produces a deserialization error on every record, and the connector fails fast rather than skipping.", instead: "Match key and value converters to what is actually on the topic, which are separate settings." },
  ],

  "confluent-wire-format-decoder": [
    { mistake: "Feeding the whole payload to an Avro decoder", why: "The first five bytes are a magic byte and a schema id, not Avro. Decoding from byte zero fails or, worse, decodes into nonsense.", instead: "Skip five bytes. Every Confluent deserializer does this for you, which is why raw decoding surprises people." },
    { mistake: "Assuming a non-zero first byte means corruption", why: "It usually means the data was never written by a Confluent serializer: plain Avro, JSON or Protobuf all start with something else.", instead: "Check what produced the topic before debugging the bytes." },
    { mistake: "Treating the schema id as a version", why: "It is a globally unique registry id, not a per-subject version number. Two subjects can be at version 1 with completely different ids.", instead: "Look the id up in the registry to get the subject and version." },
  ],

  "kafka-crc32c-calculator": [
    { mistake: "Using CRC32 where Kafka uses CRC32C", why: "Kafka moved to CRC32C (Castagnoli) with the v2 record batch format in 0.11. The polynomials differ, so the checksums differ for the same bytes.", instead: "Use CRC32C for anything touching modern Kafka batches." },
    { mistake: "Computing the CRC over the whole batch", why: "The batch CRC covers the bytes AFTER the CRC field, not the whole batch. Including the header bytes gives a value that will never match.", instead: "Start from the attributes field, which is where the broker starts." },
  ],

  "kafka-message-decoder": [
    { mistake: "Assuming a payload is UTF-8 because it looks like text", why: "Avro and Protobuf payloads contain readable substrings, so a payload can look like broken text while being perfectly valid binary.", instead: "Check the first bytes. A Confluent payload starts with a zero magic byte and a schema id." },
    { mistake: "Reading console-consumer output as the raw bytes", why: "kafka-console-consumer applies a deserializer, by default a string one, so anything not valid UTF-8 is replaced with substitution characters before you see it.", instead: "Use a ByteArrayDeserializer with base64 output when the bytes matter." },
  ],

  "kubernetes-api-deprecation-checker": [
    { mistake: "Waiting for the deprecation warning to become an error", why: "A removed API returns a hard error at apply time, and the removal lands in a minor upgrade. A cluster upgrade then fails a deploy that worked the day before.", instead: "Check manifests against the target version BEFORE upgrading, which is what this page is for." },
    { mistake: "Assuming Helm charts are already updated", why: "A chart pinned to an old version can carry a removed apiVersion, and helm template shows it only when rendered.", instead: "Render the chart and check the output, not the values file." },
    { mistake: "Trusting kubectl convert", why: "It was removed as a built-in in 1.20 and the plugin does not cover every conversion, particularly where fields have no equivalent.", instead: "Read the migration notes for the specific resource. Some conversions genuinely change behaviour." },
  ],

  "kubernetes-secret-decoder": [
    { mistake: "Treating a Secret as encrypted", why: "It is base64, which is encoding. Anyone with get on Secrets in the namespace reads the value, and by default it is stored unencrypted in etcd.", instead: "Enable encryption at rest, restrict RBAC on Secrets specifically, and use an external secret store for anything high value." },
    { mistake: "Committing a Secret manifest to Git", why: "base64 is not obfuscation. A repository scanner and a casual reader both recover the value.", instead: "Use Sealed Secrets, SOPS or an external operator so what is committed is genuinely encrypted." },
    { mistake: "Using stringData and data interchangeably", why: "stringData takes plain text and is write-only; data takes base64. Putting base64 in stringData double-encodes it, and the application receives the base64 string.", instead: "Pick one. stringData is easier to get right by hand." },
  ],

  "kubernetes-service-account-token-decoder": [
    { mistake: "Using a legacy Secret-based token", why: "It never expires. Anyone who obtains it holds that service account's permissions until the Secret is deleted, and nothing rotates it.", instead: "Use projected bound tokens, the default since 1.24, which are short-lived and audience-bound." },
    { mistake: "Reading permissions out of the token", why: "The token identifies the service account and carries no permissions. What it can do is decided by RoleBindings evaluated at request time.", instead: "Use kubectl auth can-i --as=system:serviceaccount:ns:name to see the real answer." },
    { mistake: "Mounting the default service account token everywhere", why: "Every pod gets it unless told otherwise, so a compromised container can talk to the API server as that account.", instead: "Set automountServiceAccountToken: false unless the pod actually calls the API." },
  ],

  "kubernetes-manifest-visualizer": [
    { mistake: "Assuming a Service and a Deployment named the same are connected", why: "They are joined by labels, not by name. A Service selecting app: api matches nothing if the pod template says app: web, and both objects are valid.", instead: "Compare the Service selector against the POD TEMPLATE labels, not the Deployment's own labels." },
    { mistake: "Reading targetPort as the Service port", why: "port is what clients connect to and targetPort is the container port. Swapping them gives a Service that accepts connections and forwards them nowhere.", instead: "targetPort must match containerPort, or a named port on the container." },
  ],

  "kubernetes-service-checker": [
    { mistake: "Debugging DNS when the endpoints are empty", why: "A Service with no matching pods resolves fine and refuses connections. The symptom looks like networking and the cause is a label typo.", instead: "kubectl get endpoints <service> first. Empty means the selector matched nothing." },
    { mistake: "Expecting a Service to route to a not-ready pod", why: "Only pods passing their readiness probe are added to endpoints. A failing probe removes the pod silently, which looks like intermittent failure.", instead: "Check readiness before checking anything else in the network path." },
    { mistake: "Using a headless Service by accident", why: "clusterIP: None gives DNS records per pod and no load balancing or virtual IP. Set unintentionally, clients connect to one pod forever.", instead: "Leave clusterIP unset unless you specifically want per-pod DNS." },
  ],

  "kubernetes-network-policy-viewer": [
    { mistake: "Expecting a policy to work with no CNI support", why: "NetworkPolicy objects are accepted by the API server whether or not the CNI implements them. On a plugin without support they are stored and completely ignored.", instead: "Confirm the CNI enforces them. Calico, Cilium and Antrea do; some managed defaults do not." },
    { mistake: "Reading an empty podSelector as selecting nothing", why: "podSelector: {} selects EVERY pod in the namespace. Combined with an empty ingress rule it is a namespace-wide default deny.", instead: "Read {} as all, and use it deliberately for default-deny policies." },
    { mistake: "Adding an allow policy expecting it to override a deny", why: "Policies are additive and there is no deny rule and no precedence. Traffic is allowed if ANY policy allows it, so you cannot carve an exception out of a deny.", instead: "Narrow the deny instead, or select a different set of pods." },
  ],

  "kubernetes-rbac-viewer": [
    { mistake: "Granting a wildcard verb to save time", why: "verbs: [\"*\"] includes delete, deletecollection and impersonate. Impersonate in particular lets the holder act as any user, which is privilege escalation with extra steps.", instead: "List the verbs. get, list and watch cover most read use." },
    { mistake: "Using a ClusterRoleBinding where a RoleBinding was meant", why: "A ClusterRoleBinding grants the role in EVERY namespace. The distinction is one word and the blast radius is the whole cluster.", instead: "RoleBinding for namespace scope, and check which one you wrote." },
    { mistake: "Forgetting that secrets are readable by list", why: "get on a named Secret is narrow; list on Secrets returns every Secret's contents in the response. They are very different grants.", instead: "Avoid list on Secrets. Use get with resourceNames where possible." },
  ],

  "kubeconfig-viewer": [
    { mistake: "Sharing a kubeconfig to help someone debug", why: "It is a live credential. Anything the file can do, whoever holds it can do, and there is usually no expiry and no audit trail tying it back to a person.", instead: "Give them their own credential. Never paste a kubeconfig into a chat or a ticket." },
    { mistake: "Setting insecure-skip-tls-verify to get past a certificate error", why: "It disables verification entirely, so any machine-in-the-middle can impersonate the API server and collect the token in the same file.", instead: "Add the cluster CA with certificate-authority-data. The error is usually a missing CA, not a broken one." },
    { mistake: "Leaving current-context pointing at production", why: "Every kubectl command with no explicit context goes there. This is how a delete lands in the wrong cluster.", instead: "Use a prompt that shows the context, and set the namespace per context so a bare command is scoped." },
  ],

  "json-validator": [
    { mistake: "Assuming a duplicate key is an error", why: "It is valid JSON. Parsers keep the last value silently, so a config with a key written twice uses the second and the first looks authoritative.", instead: "Check for duplicates explicitly. No parser will tell you." },
    { mistake: "Writing a trailing comma", why: "JSON does not allow it, unlike JavaScript. It is the most common hand-editing error and the message is usually about an unexpected token.", instead: "Use JSON5 or YAML if you want trailing commas, and keep strict JSON for interchange." },
    { mistake: "Relying on key order", why: "Objects are unordered by specification. Most parsers preserve insertion order in practice, but nothing guarantees it across languages.", instead: "Use an array if order is meaningful." },
  ],

  "env-to-configmap": [
    { mistake: "Putting a credential in a ConfigMap", why: "ConfigMaps are not access-controlled the way Secrets are, are readable by anyone with get in the namespace, and appear in kubectl describe output in full.", instead: "Split the file: non-secret values to a ConfigMap, credentials to a Secret." },
    { mistake: "Expecting .env quoting rules to carry over", why: "Docker Compose, dotenv libraries and shells all differ on quotes, escapes and interpolation. Kubernetes does none of it: the value is literal.", instead: "Check any value containing quotes, spaces or a dollar sign after conversion." },
    { mistake: "Assuming a ConfigMap change reaches the pod", why: "Values injected with envFrom are read at container start. Editing the ConfigMap does nothing until the pod restarts, unlike a mounted volume which updates eventually.", instead: "Restart the workload, or mount as a volume if live updates matter." },
  ],

  "container-image-reference-parser": [
    { mistake: "Assuming the first path component is a registry", why: "It is only a registry if it contains a dot or a colon, or is exactly localhost. So myregistry/app resolves to Docker Hub and myregistry.io/app does not.", instead: "Add a dot, or write the registry explicitly." },
    { mistake: "Using a tag as if it were immutable", why: "A tag is a pointer and can be moved. Two pulls of the same tag on different days can give different images, which defeats a rollback.", instead: "Pin by digest for anything reproducible. The tag stays for humans." },
    { mistake: "Using a capital letter in a repository path", why: "Path components must be lowercase. A capital is rejected by the registry with an error that does not mention case.", instead: "Lowercase the whole path. Only the tag allows mixed case." },
  ],

  "ingress-to-gateway-api": [
    { mistake: "Expecting controller annotations to translate", why: "Annotations like rewrite-target are nginx-specific extensions with no place in the Gateway API spec. Some map to a filter, some have no equivalent at all.", instead: "Check each annotation individually. The ones with no equivalent need a rethink, not a translation." },
    { mistake: "Assuming a HTTPRoute attaches automatically", why: "A route must reference a Gateway through parentRefs, and the Gateway must allow the route's namespace. Both sides have to agree or the route is ignored silently.", instead: "Set parentRefs, and check allowedRoutes on the Gateway listener." },
    { mistake: "Treating GatewayClass as optional", why: "A Gateway with no GatewayClass matching an installed controller is accepted and never programmed. There is no error, only a Gateway that never gets an address.", instead: "Confirm the GatewayClass exists and its controller is running before debugging routes." },
  ],

  // --- batch four -----------------------------------------------------------

  "avro-binary-decoder": [
    { mistake: "Feeding Confluent-framed bytes to a raw Avro decoder", why: "The first five bytes are a magic byte and a schema id. Decoding from byte zero either fails or produces nonsense that looks like corruption.", instead: "Strip five bytes, or let the tool detect the framing." },
    { mistake: "Assuming Avro binary is self-describing", why: "It is not. The bytes carry no field names and no types; without the writer schema they are unreadable.", instead: "Keep the schema with the data, or use a registry." },
    { mistake: "Reading a long as if it were fixed width", why: "Avro encodes integers as zigzag varints, so a value's byte length depends on its magnitude.", instead: "Decode with the schema rather than by offset." },
  ],

  "avro-to-json-converter": [
    { mistake: "Writing a union value unwrapped", why: "Avro JSON wraps a non-null union value in its type name. Plain JSON is rejected by the console producer with a message about the union.", instead: "Wrap it: {\"string\":\"value\"}, or null for the null branch." },
    { mistake: "Assuming Avro JSON is ordinary JSON", why: "Bytes are encoded as ISO-8859-1 strings and unions are wrapped. Round-tripping through a normal JSON tool corrupts both.", instead: "Use the Avro JSON encoding when talking to Avro tooling, and plain JSON everywhere else." },
    { mistake: "Omitting a field that has a default", why: "Avro JSON requires every field to be present, defaults included. Defaults apply to schema resolution, not to the encoding.", instead: "Write every field." },
  ],

  "yaml-validator": [
    { mistake: "Leaving yes, no, on and off unquoted", why: "YAML 1.1 reads them as booleans, so country: NO becomes false. This is the Norway problem and it is still live in most parsers.", instead: "Quote any string that could be read as a boolean." },
    { mistake: "Writing a version as an unquoted number", why: "1.0 becomes the number 1 and 1.10 becomes 1.1. Version numbers are strings.", instead: "Quote them." },
    { mistake: "Mixing tabs and spaces", why: "YAML forbids tabs for indentation entirely, and the parse error is often reported on a later line.", instead: "Spaces only. Configure the editor to convert." },
  ],

  "yaml-json-converter": [
    { mistake: "Expecting YAML comments to survive", why: "JSON has no comments, so a round trip through JSON deletes every one of them silently.", instead: "Convert one way only, or keep the YAML as the source of truth." },
    { mistake: "Assuming key order is preserved", why: "JSON objects are unordered by specification, and some converters sort keys.", instead: "Use an array if order matters." },
    { mistake: "Converting a large integer", why: "Numbers beyond 2^53 lose precision in JSON. An ID written as a bare number can come back changed.", instead: "Quote large integers so they stay strings." },
  ],

  "kubernetes-yaml-validator": [
    { mistake: "Omitting the namespace", why: "The manifest applies to whichever namespace kubectl currently points at, which is how something lands in the wrong one.", instead: "Set metadata.namespace, or apply with -n explicitly." },
    { mistake: "Leaving allowPrivilegeEscalation unset", why: "It defaults to true, so a process can gain privileges through setuid binaries. Restricted Pod Security admission rejects it.", instead: "Set securityContext.allowPrivilegeEscalation: false." },
    { mistake: "Using :latest in a Deployment", why: "The image is not pinned, so a rollout can pull something different and a rollback cannot reproduce the old one.", instead: "Pin a tag, and a digest where you can." },
  ],

  "s3-bucket-policy-analyzer": [
    { mistake: "Using Principal * to make a bucket public", why: "It grants to everyone on the internet, including unauthenticated requests. Almost every S3 leak is this line.", instead: "Use a specific principal, or CloudFront with origin access control for public content." },
    { mistake: "Forgetting to deny plaintext requests", why: "Without a Deny on aws:SecureTransport false, the bucket accepts HTTP.", instead: "Add an explicit Deny with that condition." },
    { mistake: "Confusing the bucket ARN with the object ARN", why: "arn:aws:s3:::bucket covers bucket-level actions and arn:aws:s3:::bucket/* covers objects. ListBucket needs the first, GetObject the second.", instead: "List both, with the right actions on each." },
  ],

  "base64-encode-decode": [
    { mistake: "Using standard base64 in a URL", why: "+ and / are not URL-safe and get percent-encoded or mangled by proxies.", instead: "Use the URL-safe alphabet with - and _, which is what JWTs use." },
    { mistake: "Assuming base64 is encryption", why: "It is an encoding with no key. Anyone can decode it instantly.", instead: "Encrypt if the content is sensitive. Base64 only makes bytes transport-safe." },
    { mistake: "Rejecting unpadded input", why: "URL-safe base64 usually drops the = padding, and a strict decoder fails on it.", instead: "Pad to a multiple of four before decoding, or use a decoder that tolerates it." },
  ],

  "kustomize-build": [
    { mistake: "Expecting patches to apply in the order written", why: "Kustomize has a fixed transformer order: generators, then transformers, then patches, then name and label transformers. Your file order does not change it.", instead: "Read the ordering rather than inferring it from the file." },
    { mistake: "Using commonLabels on an existing Deployment", why: "It adds labels to spec.selector too, which is immutable. The apply fails and the fix is to recreate the Deployment.", instead: "Use labels with includeSelectors: false, or set the selector once and never change it." },
    { mistake: "Referencing a resource file that is not committed", why: "kustomize build fails on a missing path, and in CI that surfaces as a build error rather than a missing file.", instead: "Keep resources relative and committed." },
  ],

  "protobuf-binary-decoder": [
    { mistake: "Assuming a field tag identifies the type", why: "The wire type distinguishes varint from length-delimited and nothing more. A length-delimited field could be a string, bytes, a packed array or a nested message.", instead: "Decode with the .proto, or read every possible interpretation, which is what this page shows." },
    { mistake: "Expecting an unknown field to be an error", why: "Protobuf ignores unknown fields by design, which is what makes it forward compatible. A typo in a field number is silently dropped.", instead: "Check the field numbers against the schema." },
    { mistake: "Reading a negative int32 as a small number", why: "A negative value encoded as int32 uses ten bytes, because it is sign-extended. sint32 uses zigzag and is much smaller.", instead: "Use sint32 or sint64 for values that are often negative." },
  ],

  "kafka-properties-to-yaml": [
    { mistake: "Nesting dotted keys in YAML", why: "Kafka reads bootstrap.servers as one literal key. Nesting it under bootstrap: servers: produces a key Kafka never looks up.", instead: "Keep the keys flat and quoted." },
    { mistake: "Leaving a JAAS value unquoted", why: "It contains spaces, quotes and a semicolon, all of which change meaning in YAML.", instead: "Quote the whole value, and escape the inner quotes." },
    { mistake: "Putting a password in a ConfigMap", why: "Anyone with get on the namespace reads it, and it appears in describe output.", instead: "Use a Secret and reference it, or a config provider that resolves at startup." },
  ],

  "kafka-timestamp-converter": [
    { mistake: "Converting -1 as a date", why: "It is Kafka's sentinel for no timestamp, and it is also what offsetsForTimes returns when no record matches.", instead: "Treat it as a sentinel. Converting gives December 1969." },
    { mistake: "Reading seconds as milliseconds", why: "The result lands in 1970, which looks like an uninitialised value and gets investigated as a bug.", instead: "Count the digits. Thirteen is milliseconds." },
    { mistake: "Assuming a record timestamp is the event time", why: "With the default CreateTime it is whatever the producer set, which can be wrong or in the future. With LogAppendTime the broker overwrites it.", instead: "Check message.timestamp.type on the topic before trusting it." },
  ],

  "kafka-streams-topic-predictor": [
    { mistake: "Assuming internal topics are cleaned up", why: "Changelog and repartition topics survive the application. Deleting the app leaves them on the cluster with their retention.", instead: "Run the application reset tool, then delete the internal topics deliberately." },
    { mistake: "Ignoring changelog retention", why: "A changelog is compacted, so it keeps the latest value per key forever. On a large keyspace that is real and permanent disk.", instead: "Size for it, and set a retention where the store is a windowed one." },
    { mistake: "Changing the application id casually", why: "It is part of every internal topic name, so changing it orphans the old topics and rebuilds every store from scratch.", instead: "Treat it as permanent." },
  ],

  "kafka-oauth-token-decoder": [
    { mistake: "Assuming the principal comes from sub", why: "sasl.oauthbearer.sub.claim.name decides it, and many providers put the identity in client_id or azp instead.", instead: "Set the claim name to match the token your provider issues." },
    { mistake: "Expecting Kafka to check scopes", why: "Kafka uses the token to establish a principal. Authorisation is ACLs, evaluated separately.", instead: "Grant ACLs to the principal. Scopes alone permit nothing." },
    { mistake: "Not handling token expiry in the client", why: "The client must refresh before exp or the connection fails mid-stream, often under load when it matters.", instead: "Use a callback handler that refreshes ahead of expiry." },
  ],

  "kafka-record-header-viewer": [
    { mistake: "Forgetting headers count toward the message size", why: "Headers are part of the record and count against max.message.bytes. Many small headers on a small value is mostly headers.", instead: "Include them when sizing." },
    { mistake: "Putting large values in headers", why: "Headers are not compressed independently and are read by every consumer, including ones that ignore them.", instead: "Keep them small. Put payload in the value." },
    { mistake: "Assuming header keys are unique", why: "The record header API is a list, not a map, so the same key can appear more than once and clients differ on which wins.", instead: "Read all of them, or ensure the producer writes each key once." },
  ],

  "kafka-topic-regex-tester": [
    { mistake: "Leaving a dot unescaped", why: "In a regex a dot matches any character, so orders.created also matches ordersXcreated.", instead: "Escape it as orders\\\\.created." },
    { mistake: "Expecting a new topic to be picked up immediately", why: "A pattern subscription re-evaluates on a metadata refresh, controlled by metadata.max.age.ms, which defaults to five minutes.", instead: "Lower it if faster discovery matters, and accept the extra metadata traffic." },
    { mistake: "Using a pattern that matches internal topics", why: "A broad pattern can match __consumer_offsets or changelog topics, which a consumer should never read.", instead: "Anchor the pattern, and exclude names starting with two underscores." },
  ],

  "kafka-group-id-validator": [
    { mistake: "Using a group id with spaces or unusual characters", why: "It becomes part of metrics and file paths, and the same dot-versus-underscore collision as topic names applies.", instead: "Stick to lowercase, hyphens and dots, and be consistent about which." },
    { mistake: "Sharing one group id across unrelated consumers", why: "They will rebalance against each other and split partitions, so each sees only some of the messages.", instead: "One group id per logical consumer application." },
    { mistake: "Changing the group id to reset offsets", why: "A new group starts from auto.offset.reset, which usually means reprocessing everything or skipping the backlog.", instead: "Use kafka-consumer-groups --reset-offsets on the existing group." },
  ],

  "kafka-connect-config-validator": [
    { mistake: "Setting tasks.max above the available parallelism", why: "A sink cannot use more tasks than the topic has partitions, and a source is limited by what it can split.", instead: "Match tasks.max to partitions for a sink." },
    { mistake: "Omitting the name field", why: "A connector posted without a name is rejected, and the error is about the request body rather than the field.", instead: "Include name at the top level, outside config, when posting to the REST API." },
    { mistake: "Leaving errors.tolerance at none", why: "One bad record stops the connector entirely, which for a stream of mixed data is an outage.", instead: "Set errors.tolerance: all with a dead letter queue, so bad records are kept rather than dropped." },
  ],

  "kafka-smt-predicate-tester": [
    { mistake: "Assuming a predicate filters records", why: "It does not. A predicate decides whether the TRANSFORM applies; records that do not match pass through unchanged.", instead: "Use the Filter transform with a predicate to actually drop records." },
    { mistake: "Forgetting negate", why: "negate: true inverts the predicate, and it is easy to read a chain as doing the opposite of what it does.", instead: "Check every predicate for negate before reasoning about the chain." },
    { mistake: "Ordering transforms wrongly", why: "They apply in the order named in the transforms list, and a predicate evaluates against the record as it is at that point, not the original.", instead: "Name them in execution order and test with a real record." },
  ],

  "kubernetes-yaml-splitter": [
    { mistake: "Leaving two objects with the same kind and name", why: "kubectl apply processes documents in order and the last one wins, silently.", instead: "Split and check for duplicates before applying." },
    { mistake: "Using --- inside a literal block", why: "A --- inside a block scalar is content, not a separator, and a naive splitter breaks the document.", instead: "Split with a YAML parser, not a string split." },
    { mistake: "Assuming apply order matches file order", why: "kubectl does not sort by dependency. A Deployment referencing a ConfigMap defined later in the same file still applies first.", instead: "Apply in dependency order, or rely on the controller retrying." },
  ],

  "kafka-acl-viewer": [
    { mistake: "Granting topic READ without group READ", why: "A consumer needs READ on the topic AND READ on its consumer group. With only the first it fails to join, with an error about the group.", instead: "Grant both." },
    { mistake: "Leaving host as *", why: "The default allows the principal from anywhere. It is rarely reconsidered and is the easiest ACL tightening available.", instead: "Restrict host where the client network is known." },
    { mistake: "Expecting DENY to be a filter", why: "In Kafka a DENY always wins over an ALLOW for the same resource, exactly like IAM. It is not a precedence hint.", instead: "Use DENY for guardrails, and scope ALLOW properly." },
  ],

  // --- batch five -----------------------------------------------------------

  "avro-schema-to-sample-data": [
    { mistake: "Using generated data as a fixture", why: "It is shaped by the schema and means nothing. Assertions written against it test the generator.", instead: "Use it to exercise a pipeline, not to verify behaviour." },
    { mistake: "Forgetting the union wrapping", why: "Sample data in Avro JSON wraps union values in their type. Feeding it to a plain JSON consumer fails.", instead: "Pick the output format that matches what will read it." },
    { mistake: "Assuming defaults fill optional fields", why: "Avro JSON requires every field present. A default applies to schema resolution, not encoding.", instead: "Fill optional fields when the consumer expects them." },
  ],

  "json-schema-to-avro": [
    { mistake: "Expecting integer to become int", why: "JSON Schema integer has no width, so the safe mapping is long. Choosing int silently overflows above two billion.", instead: "Constrain with maximum if you want int, and say so." },
    { mistake: "Assuming a JSON Schema union maps cleanly", why: "oneOf and anyOf are not Avro unions. Avro unions are ordered and resolved by position.", instead: "Simplify the schema first, or hand-write the union." },
    { mistake: "Skipping the namespace", why: "Avro records without a namespace collide in a registry as soon as two subjects share a record name.", instead: "Set a namespace on every generated schema." },
  ],

  "json-to-avro-schema": [
    { mistake: "Inferring from one sample", why: "A field absent in the sample is absent from the schema, and a null is inferred as null-only.", instead: "Give several samples covering the real variation." },
    { mistake: "Accepting int for an id", why: "A number with no decimal part infers as int, which overflows at 2,147,483,647. Ids reach that.", instead: "Widen to long for anything that counts up." },
    { mistake: "Trusting inferred nullability", why: "A field present in every sample is inferred required, which breaks the first time it is absent.", instead: "Mark optional fields explicitly rather than relying on the samples." },
  ],

  "helm-chart-validator": [
    { mistake: "Mixing apiVersion v1 and v2 conventions", why: "Dependencies live in requirements.yaml for v1 and in Chart.yaml for v2. A v2 chart with requirements.yaml silently ignores it.", instead: "Set apiVersion: v2 and put dependencies in Chart.yaml." },
    { mistake: "Using a version that is not semver", why: "Helm requires semver for version. A value like 1.0 is rejected on package.", instead: "Use three components." },
    { mistake: "Confusing version and appVersion", why: "version is the chart's, appVersion is the application's. Bumping only appVersion means the chart never changes for Helm.", instead: "Bump version on every chart change." },
  ],

  "helm-values-diff": [
    { mistake: "Reading a values diff as a manifest diff", why: "Values feed templates. A changed value may produce no manifest change, or change ten resources.", instead: "Diff the rendered output when it matters." },
    { mistake: "Assuming an absent key means default", why: "A key removed from values falls back to the chart default, which may differ from the previous explicit value.", instead: "Compare against the chart's values.yaml, not only against the previous file." },
    { mistake: "Editing values without checking types", why: "A tag written as 1.0 unquoted becomes a number and renders as 1.", instead: "Quote version-like values." },
  ],

  "kafka-config-to-strimzi": [
    { mistake: "Setting listeners in the Kafka CR config", why: "Strimzi owns listeners, storage and rack. Settings it manages are rejected or overwritten.", instead: "Use the CR's own listeners section." },
    { mistake: "Expecting the operator to keep your topic settings", why: "Topics are separate KafkaTopic resources. Broker defaults do not retroactively change existing topics.", instead: "Manage topics as their own resources." },
    { mistake: "Migrating certificates by copying files", why: "Strimzi generates and rotates its own CA and certificates. Hand-placed files are replaced.", instead: "Let the operator manage them, or supply a custom CA the documented way." },
  ],

  "zookeeper-to-kraft-converter": [
    { mistake: "Treating the config conversion as the migration", why: "Converting settings is the easy part. The metadata itself has to move, which is a documented multi-step procedure with a dual-write phase.", instead: "Follow the migration procedure. This page only shows the config side." },
    { mistake: "Forgetting to format the storage directory", why: "KRaft needs kafka-storage.sh format with a cluster id before the first start, which ZooKeeper never required.", instead: "Format before starting, and keep the cluster id." },
    { mistake: "Assuming every setting has an equivalent", why: "Several ZooKeeper-era settings have no KRaft counterpart and are simply gone.", instead: "Read the ones flagged as having no equivalent rather than translating them." },
  ],

  "kafka-consumer-assignment-visualizer": [
    { mistake: "Running more consumers than partitions", why: "A partition goes to exactly one consumer in a group, so the extras idle and add rebalance cost.", instead: "Scale consumers up to the partition count, no further." },
    { mistake: "Assuming assignors agree", why: "range, roundrobin, sticky and cooperative-sticky produce different assignments, and range in particular skews across multiple topics.", instead: "Set partition.assignment.strategy deliberately." },
    { mistake: "Ignoring the rebalance protocol", why: "The eager protocol stops every consumer on any membership change. Cooperative only moves the partitions that need moving.", instead: "Use cooperative-sticky unless something prevents it." },
  ],

  "kafka-partition-assignment-visualizer": [
    { mistake: "Leaving every leader on one broker", why: "Leaders take all the client traffic. Concentrated leaders mean one broker saturated and the rest idle.", instead: "Run the preferred leader election, and check auto.leader.rebalance.enable." },
    { mistake: "Ignoring a shrunk ISR", why: "A partition with fewer in-sync replicas than min.insync.replicas rejects acks=all writes, and the producer error names the topic rather than the cause.", instead: "Alert on UnderMinIsrPartitionCount." },
    { mistake: "Assigning replicas without rack awareness", why: "Without broker.rack, replicas can land in one failure domain and a single rack loss takes the partition offline.", instead: "Set broker.rack and reassign." },
  ],

  "kubernetes-node-affinity-tester": [
    { mistake: "Using required affinity for a preference", why: "requiredDuringScheduling means the pod stays Pending forever if nothing matches. There is no fallback.", instead: "Use preferred unless the pod genuinely cannot run elsewhere." },
    { mistake: "Expecting affinity to re-evaluate", why: "IgnoredDuringExecution means a running pod stays put even when the node stops matching.", instead: "Nothing re-evaluates. Evict deliberately if placement must change." },
    { mistake: "Confusing nodeSelector with nodeAffinity", why: "nodeSelector is exact-match only and cannot express In, NotIn or Exists.", instead: "Use nodeAffinity for anything beyond equality." },
  ],

  "kubernetes-schema-validator": [
    { mistake: "Validating against the running version instead of the target", why: "The point is to catch what breaks on upgrade. Checking against today's version finds nothing.", instead: "Set the target to the version you are moving to." },
    { mistake: "Assuming a deprecated API still works", why: "Deprecated and removed are different. A removed API is a hard error at apply time.", instead: "Check the removal version, not the deprecation notice." },
    { mistake: "Only checking your own manifests", why: "Charts, operators and vendored YAML carry old apiVersions too.", instead: "Render everything that gets applied, then check the output." },
  ],

  "kubernetes-resource-calculator": [
    { mistake: "Omitting a memory limit", why: "Memory is incompressible. Without a limit a container grows until the kernel OOM kills something on the node, not necessarily itself.", instead: "Always set a memory limit. Equal to the request gives Guaranteed." },
    { mistake: "Setting a CPU limit to guarantee CPU", why: "The request is the guarantee; the limit is a throttle that applies even when the node is idle.", instead: "Set requests carefully and be cautious with CPU limits." },
    { mistake: "Sizing from one replica", why: "The scheduler must find requests times replicas, and a request that fits once may not fit ten times.", instead: "Size against the total and the largest node." },
  ],

  "kubernetes-rollout-timing": [
    { mistake: "Setting maxUnavailable to zero without surge", why: "With both at zero nothing can move and the rollout stalls. With surge one it proceeds one pod at a time.", instead: "Allow either surge or unavailability, and expect the rollout to take replicas times readiness time." },
    { mistake: "Forgetting the preStop hook", why: "Without one, a pod stops accepting traffic and is killed before endpoints propagate, dropping in-flight requests.", instead: "Add a preStop sleep of a few seconds." },
    { mistake: "Ignoring initialDelaySeconds in the estimate", why: "Every replica waits it out. Thirty seconds times twenty replicas at maxSurge one is ten minutes.", instead: "Lower the delay and use a startup probe for slow-starting apps." },
  ],

  "kubernetes-label-selector-tester": [
    { mistake: "Changing a Deployment's selector", why: "spec.selector is immutable. Changing it requires deleting and recreating the Deployment, which is downtime.", instead: "Choose it once. Put changeable metadata in non-selector labels." },
    { mistake: "Letting selector and template labels drift", why: "A selector matching nothing creates pods the Deployment does not own, so it creates more forever.", instead: "They must agree. The selector must be a subset of the template labels." },
    { mistake: "Assuming a Service selector works like a Deployment's", why: "A Service selector is equality-only and has no matchExpressions.", instead: "Keep Service selectors simple." },
  ],

  "kubernetes-taint-toleration-tester": [
    { mistake: "Expecting a toleration to attract a pod", why: "A toleration only permits a pod on a tainted node. It does not prefer that node.", instead: "Pair it with nodeAffinity or a nodeSelector to actually place the pod." },
    { mistake: "Mismatching the effect", why: "A toleration for NoSchedule does not cover NoExecute. An existing pod is evicted by the second.", instead: "Match the effect, or leave it empty to tolerate all." },
    { mistake: "Using Exists with no key", why: "key empty with operator Exists tolerates EVERY taint, including the unreachable ones that exist to evict.", instead: "Name the key unless you truly mean all." },
  ],

  "kubectl-jsonpath-tester": [
    { mistake: "Assuming kubectl JSONPath is standard JSONPath", why: "kubectl implements its own dialect: range/end, no filters in some versions, and different quoting. Expressions from other tools often fail.", instead: "Test against kubectl's dialect, which is what this page uses." },
    { mistake: "Quoting wrongly for the shell", why: "Single quotes work in bash and not in PowerShell, and the expression itself contains braces the shell may expand.", instead: "Wrap in single quotes on bash and double on PowerShell, escaping inner quotes." },
    { mistake: "Expecting JSON output", why: "JSONPath output is text. Nested structures print in a Go format that is not JSON.", instead: "Use -o json with jq when you need JSON out." },
  ],

  "kubernetes-secret-encoder": [
    { mistake: "Believing the output is protected", why: "base64 is encoding. Anyone reading the manifest reads the value.", instead: "Encrypt before committing, with Sealed Secrets or SOPS." },
    { mistake: "Committing the generated manifest", why: "The whole point of the encoding is transport, not secrecy. A repository scanner recovers it instantly.", instead: "Generate at deploy time, or commit only encrypted output." },
    { mistake: "Adding a trailing newline to the value", why: "Encoding a value with a newline gives a credential with a newline, and the failure is an authentication error with no clue.", instead: "Trim before encoding. echo -n rather than echo." },
  ],

  "protobuf-to-avro-schema": [
    { mistake: "Expecting proto3 optionality to survive", why: "Proto3 scalars have no null. A field left unset is the zero value, which is not the same as an Avro null union.", instead: "Decide per field whether absence means null or zero, and encode that deliberately." },
    { mistake: "Mapping enums directly", why: "Proto enums require a zero value and allow unknown values through. Avro enums are closed and reject anything unlisted.", instead: "Map to a string, or include a default symbol." },
    { mistake: "Ignoring field numbers", why: "Protobuf identifies fields by number and Avro by name and position. A rename is safe in protobuf and breaking in Avro.", instead: "Keep names stable when both formats are in play." },
  ],

  "protobuf-to-json-converter": [
    { mistake: "Expecting snake_case in the JSON", why: "Canonical protobuf JSON uses lowerCamelCase, so email_address becomes emailAddress. Most libraries accept both on input and emit camel.", instead: "Configure the printer if you need original names, and be consistent." },
    { mistake: "Reading an absent field as null", why: "Proto3 JSON omits scalar defaults entirely. An absent field means zero, empty or false, not null.", instead: "Use wrappers or optional if you need to distinguish." },
    { mistake: "Assuming 64-bit ints stay numbers", why: "int64 and uint64 are encoded as STRINGS in canonical protobuf JSON, because JSON numbers lose precision above 2^53.", instead: "Parse them as strings." },
  ],

  "hash-generator": [
    { mistake: "Hashing passwords with SHA-256", why: "General-purpose hashes are designed to be fast, which is exactly wrong for a password. A GPU tries billions of candidates per second against one.", instead: "Use bcrypt, scrypt or Argon2. They are deliberately slow and salted, and the cost is tunable as hardware improves." },
    { mistake: "Using MD5 to detect tampering", why: "Collisions are trivially constructible, so an attacker can produce a different file with the same digest. It is fine as a non-adversarial checksum and useless as a security control.", instead: "SHA-256 for anything an attacker could influence." },
    { mistake: "Comparing digests with a normal equality check", why: "A byte-by-byte comparison returns early on the first difference, which leaks how much of the value matched.", instead: "Use a constant-time comparison from your language's crypto library." },
  ],
};
