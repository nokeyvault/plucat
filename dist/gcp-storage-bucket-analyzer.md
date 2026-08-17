# GCP Storage Bucket Analyzer

> Two access systems, one visible. Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.

- Canonical page: https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Public, and invisible in the IAM policy

Uniform bucket-level access off means per-object ACLs apply alongside IAM, and an ACL grant does not appear in an audit of bindings

```
{"name":"my-uploads","storageClass":"STANDARD","iamConfiguration":{"uniformBucketLevelAccess":{"enabled":false},"publicAccessPrevention":"inherited"},"versioning":{"enabled":true},"acl":[{"entity":"allUsers","role":"READER"}]}
```

Produces: `BUCKET-PUBLIC-ACL`

### allAuthenticatedUsers, which is not your users

Everyone with a Google account. It reads like a restriction, which is what makes it worse than allUsers.

```
{"name":"reports","storageClass":"STANDARD","iamConfiguration":{"uniformBucketLevelAccess":{"enabled":true},"publicAccessPrevention":"inherited"},"versioning":{"enabled":true},"bindings":[{"role":"roles/storage.objectViewer","members":["allAuthenticatedUsers"]}]}
```

Produces: `BUCKET-PUBLIC-GRANT`

### A cold class on churning data

Nearline bills a 30 day minimum whether the object stays or not, and with versioning on each new version starts its own

```
{"name":"cache","storageClass":"NEARLINE","iamConfiguration":{"uniformBucketLevelAccess":{"enabled":true},"publicAccessPrevention":"enforced"},"versioning":{"enabled":true},"softDeletePolicy":{"retentionDurationSeconds":604800},"logging":{"logBucket":"l"}}
```

Produces: `BUCKET-CLASS-MINIMUM`

### A locked retention policy

Locking cannot be undone. Nothing can be deleted before the period, by anyone, including an organisation administrator.

```
{"name":"audit","storageClass":"STANDARD","iamConfiguration":{"uniformBucketLevelAccess":{"enabled":true},"publicAccessPrevention":"enforced"},"versioning":{"enabled":true},"softDeletePolicy":{"retentionDurationSeconds":604800},"logging":{"logBucket":"l"},"retentionPolicy":{"retentionPeriod":"220752000","isLocked":true}}
```

Produces: `BUCKET-RETENTION-LOCKED`

## Common mistakes

### Auditing the IAM policy and calling the bucket private

**Why it goes wrong.** Without uniform bucket-level access, per-object ACLs apply as well, and an ACL grant is invisible from the IAM policy. A single object can be public while the bucket's bindings grant nothing at all.

**Instead.** Turn uniform bucket-level access on, which disables ACLs entirely. Check for objects relying on one first, because they stop being readable.

### Leaving publicAccessPrevention inherited

**Why it goes wrong.** Inherited follows an organisation policy that may not exist, and then nothing stops a public grant. Enforced blocks allUsers and allAuthenticatedUsers regardless of IAM or ACLs, and the attempt fails rather than succeeding quietly.

**Instead.** Set it to enforced on any bucket that should never be public, which is most of them.

### Granting allAuthenticatedUsers instead of allUsers

**Why it goes wrong.** It is everyone with a Google account, which is most of the internet with an extra step. It reads like a restriction, and that is what makes it worse: somebody chose it believing it meant their own organisation.

**Instead.** Grant the specific principals. If the content is genuinely public, serve it through a load balancer with its own controls.

### Enabling versioning and calling it protected

**Why it goes wrong.** Versioning covers an overwrite and soft delete covers a delete. They are separate features and a bucket needs both, because a truncated file written over a good one and an accidental delete are different mistakes.

**Instead.** Enable both, and add a lifecycle rule with numNewerVersions so old versions expire rather than accumulating forever.

### Putting a frequently overwritten bucket in a cold class

**Why it goes wrong.** Nearline is a 30 day minimum, coldline 90, archive 365, billed whether the object stays or not. With versioning on this compounds: each new version is a new object and the old one starts its own minimum.

**Instead.** Use STANDARD for anything that changes, and reserve the cold classes for write-once data.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Signed URL Decoder](https://www.cloudopstoolkit.com/gcp-signed-url-decoder.md) | because a signed URL reaches into the bucket regardless of what its IAM policy says about the holder |
| [AWS S3 Bucket Policy Analyzer](https://www.cloudopstoolkit.com/s3-bucket-policy-analyzer.md) | for the same question on S3, where the equivalent of an object ACL is a bucket policy statement |
| [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md) | for the same question on Azure, where the invisible half is a shared key rather than per-object ACLs |

## Others in Google Cloud

- [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md): Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.
- [GCP Firewall Rule Analyzer](https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer.md): Read GCP VPC firewall rules in evaluation order, with the deny-wins tie-break, rules that target every instance in the network, and the two implied rules.
- [GCP IAM Policy Analyzer](https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer.md): Read a Google Cloud IAM allow policy: the public bindings, the enormous basic roles, and the roles that grant impersonation and reach further than they look.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
