# GCP Resource Name Parser

> Project ID is not project number. Read a GCP resource name in any form: relative, full, self link or service account email. Names the project, the location, and whether it is an ID or a number.

- Canonical page: https://www.cloudopstoolkit.com/gcp-resource-name-parser/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A project number, not an ID

Both are valid in a resource name and are different strings. IAM and audit logs return the number; documentation shows the ID.

```
projects/764086051850/locations/us-central1/services/api
```

Produces: `GCPNAME-PROJECT-NUMBER`

### A region where a zone belongs

A zone is a region plus a letter, and the request resolves to nothing with an error about the instance rather than the location

```
projects/my-app-prod/zones/us-central1/instances/web-1
```

Produces: `GCPNAME-REGION-IN-ZONE`

### The default Compute Engine account

Built from the project NUMBER, unlike the App Engine default which uses the ID, and holding Editor on the project unless that grant was disabled

```
764086051850-compute@developer.gserviceaccount.com
```

Produces: `GCPNAME-DEFAULT-SA`

### An address on the wrong domain

A user-managed account ends in .iam.gserviceaccount.com, and the plain domain belongs to Google-managed service agents

```
app@my-app-prod.gserviceaccount.com
```

Produces: `GCPNAME-SA-DOMAIN`

## Common mistakes

### Treating a project ID and a project number as interchangeable

**Why it goes wrong.** Both are valid in a resource name and they are different strings. IAM bindings and audit logs return numbers, documentation shows IDs, and some APIs accept only one. The wrong one fails as a not-found rather than as a validation error, because it is a legal identifier that matches nothing.

**Instead.** Resolve once with gcloud projects describe and store whichever your tooling needs, rather than converting at each call site.

### Parsing a self link as a relative resource name

**Why it goes wrong.** A self link carries the API and version in front of the resource path, so /compute/v1/projects/p/... read as collection and id pairs gives a collection called compute with an id of v1, and shifts every later pair. The parse succeeds and every field is wrong.

**Instead.** Skip everything before the first projects, organizations or folders segment.

### Assuming the two default service accounts follow one convention

**Why it goes wrong.** The Compute Engine default is PROJECT_NUMBER-compute@developer.gserviceaccount.com and the App Engine default is PROJECT_ID@appspot.gserviceaccount.com. Same platform, opposite identifier, and neither matches the user-managed form which puts the project ID in the domain.

**Instead.** Read the project from the domain for a .iam.gserviceaccount.com address and from the local part otherwise.

### Putting a region where a zone belongs

**Why it goes wrong.** A zone is a region plus a letter. zones/us-central1 resolves to nothing, and the error names the resource rather than the location, so it reads as the instance not existing.

**Instead.** Check the trailing letter. locations/ is the generic collection newer APIs use and it takes a region or a multi-region, which is a third case again.

### Running a workload as a default service account

**Why it goes wrong.** The Compute Engine default is granted Editor on the project unless that was disabled, so anything using it can change almost everything. It is also shared, so an audit log cannot say which workload acted.

**Instead.** Create a service account per workload with only the roles it needs, and disable the automatic Editor grant.

## Related, and why

| Tool | Why |
|---|---|
| [GCP IAM Policy Analyzer](https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer.md) | because IAM bindings return project numbers and service account emails, which is where most of these names come from |
| [AWS ARN Decoder](https://www.cloudopstoolkit.com/aws-arn-decoder.md) | for the same job on AWS, where one ARN format replaces four Google forms |
| [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md) | if the name is a Cloud Run service, because the service account it runs as is the part of its configuration that matters most |

## Others in Google Cloud

- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Signed URL Decoder](https://www.cloudopstoolkit.com/gcp-signed-url-decoder.md): Read a Cloud Storage signed URL: V4 or V2, how long it lives against the seven day cap, which service account signed it, and what it points at.
- [GCP Machine Type Decoder](https://www.cloudopstoolkit.com/gcp-machine-type-decoder.md): Read a GCP machine type: the series and its processor, the memory family's ratio, and the custom memory band that decides rejected from billed as extended.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
