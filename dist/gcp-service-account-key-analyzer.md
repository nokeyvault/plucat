# GCP Service Account Key Analyzer

> The credential that never expires. Read a Google Cloud service account key: which account it belongs to, the key id needed to revoke it, and why it is the one GCP credential with no lifetime.

- Canonical page: https://www.cloudopstoolkit.com/gcp-service-account-key-analyzer/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A key for the App Engine default account

The default service accounts hold roles/editor on the project, so this file is a permanent editor credential for everything in it, including the ability to mint more keys.

```
{
  "type": "service_account",
  "project_id": "my-project",
  "private_key_id": "0123456789abcdef0123456789abcdef01234567",
  "private_key": "-----BEGIN PRIVATE KEY-----\nREDACTED\n-----END PRIVATE KEY-----\n",
  "client_email": "my-project@appspot.gserviceaccount.com",
  "client_id": "123456789012345678901",
  "token_uri": "https://oauth2.googleapis.com/token"
}
```

Produces: `GCP-KEY-DEFAULT-SA`

### Workload identity federation, which is the replacement

An external account config carries no private key at all. Credentials are exchanged at runtime for short-lived tokens, so there is nothing in the file that works on its own.

```
{
  "type": "external_account",
  "audience": "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/gh/providers/gh",
  "subject_token_type": "urn:ietf:params:oauth:token-type:jwt",
  "token_url": "https://sts.googleapis.com/v1/token",
  "service_account_impersonation_url": "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/svc@my-project.iam.gserviceaccount.com:generateAccessToken"
}
```

Produces: `GCP-KEY-IS-FEDERATION`

## Common mistakes

### Creating a downloadable key at all

**Why it goes wrong.** It is the only credential in Google Cloud with no expiry and no rotation. Copying it is undetectable, and every copy keeps working until somebody explicitly deletes it.

**Instead.** Workload identity federation for anything outside Google Cloud, and an attached service account for anything inside it. Both hand out hour-long tokens instead.

### Creating a key for a default service account

**Why it goes wrong.** The App Engine and Compute Engine defaults hold `roles/editor` on the project, so that key is a permanent editor credential for everything in it, including the ability to mint more keys.

**Instead.** Create a dedicated service account with only the roles it needs, and remove `roles/editor` from the defaults.

### Rotating everything after a suspected leak

**Why it goes wrong.** `private_key_id` identifies exactly which key was used in the audit logs, so the blast radius is usually one key rather than all of them.

**Instead.** Read the key id from the logs and delete that one with `gcloud iam service-accounts keys delete`.

### Passing the key through an environment variable as raw PEM

**Why it goes wrong.** The newlines are escaped inside the JSON as issued. A round trip through an environment variable unescapes them, and the result is an invalid key error that points at nothing useful.

**Instead.** Keep the file byte-for-byte, or base64 it if it has to be a single-line value.

### Assuming a key that has been shared can be made safe again

**Why it goes wrong.** There is no revocation short of deleting the key, and no way to know how many copies exist.

**Instead.** Delete it and issue a new one, or better, remove the need for one.

## Related, and why

| Tool | Why |
|---|---|
| [GCP IAM Policy Analyzer](https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer.md) | because the key itself says nothing about what the account can do, and the roles bound to it are where that lives |

## Others in Google Cloud

- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md): Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.
- [GCP Firewall Rule Analyzer](https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer.md): Read GCP VPC firewall rules in evaluation order, with the deny-wins tie-break, rules that target every instance in the network, and the two implied rules.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
