# GCP Pub/Sub Subscription Analyzer

> Duplicates are the ack deadline. Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.

- Canonical page: https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The ten second default

Past it the message is redelivered while the first attempt is still running, which is what most duplicate delivery actually is

```
{"name":"projects/p/subscriptions/orders","topic":"projects/p/topics/orders","ackDeadlineSeconds":10,"messageRetentionDuration":"604800s"}
```

Produces: `PUBSUB-DEFAULT-ACK-DEADLINE`

### A dead letter policy with no permissions

Two IAM grants are needed and neither is created for you. Without them the policy is visible in the console and inert.

```
{"name":"projects/p/subscriptions/orders","topic":"projects/p/topics/orders","ackDeadlineSeconds":120,"messageRetentionDuration":"604800s","deadLetterPolicy":{"deadLetterTopic":"projects/p/topics/orders-dead","maxDeliveryAttempts":5}}
```

Produces: `PUBSUB-DLQ-PERMISSIONS`

### A push endpoint anyone can post to

Without an OIDC token the endpoint cannot tell a Pub/Sub delivery from anyone else, and a push URL is not a secret

```
{"name":"projects/p/subscriptions/hook","topic":"projects/p/topics/events","ackDeadlineSeconds":60,"messageRetentionDuration":"604800s","pushConfig":{"pushEndpoint":"https://api.example.com/pubsub"}}
```

Produces: `PUBSUB-PUSH-NO-OIDC`

### The policy that deletes the subscription

The expiration policy removes the SUBSCRIPTION after 31 days of inactivity, so a consumer down longer loses every message published meanwhile

```
{"name":"projects/p/subscriptions/rare","topic":"projects/p/topics/rare","ackDeadlineSeconds":60,"messageRetentionDuration":"604800s","expirationPolicy":{"ttl":"2678400s"}}
```

Produces: `PUBSUB-EXPIRATION`

## Common mistakes

### Leaving the ack deadline at ten seconds

**Why it goes wrong.** Past it the message is redelivered while the first attempt is still running, so the work happens twice and neither copy knows. Client libraries extend it automatically, but only up to their own maximum extension, which is the limit that actually applies and the one nobody sets.

**Instead.** Raise the deadline above the p99 of your processing time, up to 600 seconds, and set the library's maxExtension to match.

### Configuring a dead letter topic and stopping there

**Why it goes wrong.** The Pub/Sub service agent needs roles/pubsub.publisher on the dead letter topic and roles/pubsub.subscriber on the subscription. Without both the policy is inert and messages redeliver forever, and nothing reports it because the policy is valid.

**Instead.** Grant both to service-PROJECT_NUMBER@gcp-sa-pubsub.iam.gserviceaccount.com, and subscribe something to the dead letter topic so the messages are read rather than expiring there.

### Assuming a push endpoint gets the same deadline handling as pull

**Why it goes wrong.** With push, the HTTP response IS the ack, and nothing extends anything. Slow processing means the delivery is treated as failed and retried, so the endpoint runs the same work several times.

**Instead.** Return quickly and process asynchronously, or use pull, where the client library holds the lease while processing continues.

### Enabling message ordering without ordering keys

**Why it goes wrong.** Ordering applies only to messages published with a key, and only within that key. A publisher that sets no key gets no ordering while the subscription pays the throughput cost, and within a key one stuck message blocks every later message for that key.

**Instead.** Confirm the publisher sets keys, and pick keys with enough cardinality that one failure does not stop a meaningful share of the traffic.

### Leaving the default expiration policy on a subscription that matters

**Why it goes wrong.** It deletes the SUBSCRIPTION after 31 days of inactivity, not the messages. A consumer down longer comes back to find nothing to connect to, and everything published in the meantime is unrecoverable.

**Instead.** Set the expiration policy TTL to empty. It is a cleanup mechanism for abandoned subscriptions and not a retention policy.

## Related, and why

| Tool | Why |
|---|---|
| [AWS SQS Visibility Timeout Calculator](https://www.cloudopstoolkit.com/sqs-visibility-timeout-calculator.md) | for the same question on SQS, where the visibility timeout is the ack deadline and nothing extends it for you |
| [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md) | if the subscriber is a Cloud Run push endpoint, because there the HTTP response is the ack and CPU throttling stops anything after it |

## Others in Google Cloud

- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Firewall Rule Analyzer](https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer.md): Read GCP VPC firewall rules in evaluation order, with the deny-wins tie-break, rules that target every instance in the network, and the two implied rules.
- [GCP IAM Policy Analyzer](https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer.md): Read a Google Cloud IAM allow policy: the public bindings, the enormous basic roles, and the roles that grant impersonation and reach further than they look.
- [GCP Service Account Key Analyzer](https://www.cloudopstoolkit.com/gcp-service-account-key-analyzer.md): Read a Google Cloud service account key: which account it belongs to, the key id needed to revoke it, and why it is the one GCP credential with no lifetime.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
