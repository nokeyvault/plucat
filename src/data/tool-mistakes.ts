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
};
