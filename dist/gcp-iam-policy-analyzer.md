# GCP IAM Policy Analyzer

> allAuthenticatedUsers is public. Read a Google Cloud IAM allow policy: the public bindings, the enormous basic roles, and the roles that grant impersonation and reach further than they look.

- Canonical page: https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Public, wearing an internal-sounding name

allAuthenticatedUsers is any Google account in existence, not everyone in your organisation. Bound to a storage role it is a data exposure.

```
{
  "version": 3,
  "bindings": [
    { "role": "roles/storage.objectViewer", "members": ["allAuthenticatedUsers"] }
  ],
  "etag": "BwXhtQ=="
}
```

Produces: `GCP-PUBLIC-AUTHENTICATED`

### roles/editor as a default

A basic role covering thousands of permissions, including creating service accounts and their keys, which reaches anything any service account in the project can reach.

```
{
  "version": 1,
  "bindings": [
    { "role": "roles/editor", "members": ["user:alice@example.com", "group:devs@example.com"] }
  ],
  "etag": "BwXhtQ=="
}
```

Produces: `GCP-BASIC-ROLE`

### Impersonation at the project level

Token creator on the whole project mints tokens for every service account in it, so the holder's effective access is whatever the most privileged of those has.

```
{
  "version": 1,
  "bindings": [
    { "role": "roles/iam.serviceAccountTokenCreator", "members": ["group:platform@example.com"] }
  ],
  "etag": "BwXhtQ=="
}
```

Produces: `GCP-IMPERSONATION`

### A member with no type prefix

Every member is type:identifier. A bare email is rejected by the API, and the error rarely points at which binding.

```
{
  "version": 1,
  "bindings": [
    { "role": "roles/storage.objectViewer", "members": ["someone@example.com"] }
  ],
  "etag": "BwXhtQ=="
}
```

Produces: `GCP-MEMBER-NO-TYPE`

## Common mistakes

### Reading `allAuthenticatedUsers` as everyone in your organisation

**Why it goes wrong.** It is any Google account in existence, including one created seconds ago. It is public access that merely requires a Google login.

**Instead.** Use `domain:yourdomain.com` or a group. `allAuthenticatedUsers` is almost never what was meant.

### Auditing a resource's own IAM policy and calling it done

**Why it goes wrong.** Bindings at the organisation, folder and project level are inherited and cannot be revoked lower down, so the resource's policy shows what was granted there rather than who can reach it.

**Instead.** Use Policy Troubleshooter for effective access. Deny policies are the only mechanism that subtracts, and they are configured separately.

### Granting `roles/editor` as a convenient default

**Why it goes wrong.** It covers thousands of permissions and can create service accounts and their keys, so it reaches anything any service account in the project can reach.

**Instead.** Predefined roles. Policy Analyzer shows which permissions were actually used in the last 90 days, which is the practical way to narrow it.

### Granting `roles/iam.serviceAccountTokenCreator` at the project level

**Why it goes wrong.** It mints tokens for every service account in the project, so the holder's effective access is whatever the most privileged of those accounts has.

**Instead.** Grant it on the one specific service account that is meant to be impersonated.

### Writing a member as a bare email address

**Why it goes wrong.** Every member is `type:identifier`. A bare address is rejected, and `serviceaccount` in lower case is not a member type: the capital A matters.

**Instead.** `user:`, `serviceAccount:`, `group:` or `domain:`, spelled exactly.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Service Account Key Analyzer](https://www.cloudopstoolkit.com/gcp-service-account-key-analyzer.md) | because roles/editor can create service account keys, which turns a role binding into a permanent credential |
| [GCP Firewall Rule Analyzer](https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer.md) | for the network half: IAM decides what a caller may do, the firewall decides whether the packet arrives at all |
| [GCP Resource Name Parser](https://www.cloudopstoolkit.com/gcp-resource-name-parser.md) | to read the members and resources a binding names, including which of them is a project number rather than an ID |

## Others in Google Cloud

- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md): Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
