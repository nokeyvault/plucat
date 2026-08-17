# GCP Signed URL Decoder

> A bearer token in a URL. Read a Cloud Storage signed URL: V4 or V2, how long it lives against the seven day cap, which service account signed it, and what it points at.

- Canonical page: https://www.cloudopstoolkit.com/gcp-signed-url-decoder/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A week-long URL

Seven days is the V4 maximum, and the expiry is the only thing limiting a leaked URL because there is nothing else to check

```
https://storage.googleapis.com/my-bucket/reports/q3.pdf?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=signer%40my-project.iam.gserviceaccount.com%2F20260817%2Fauto%2Fstorage%2Fgoog4_request&X-Goog-Date=20260817T120000Z&X-Goog-Expires=604800&X-Goog-SignedHeaders=host&X-Goog-Signature=abc123
```

Produces: `SIGNED-URL-LONG-EXPIRY`

### Over the seven day cap

The request is rejected with a 400 mentioning the expiration, which reads as a clock problem rather than a limit

```
https://storage.googleapis.com/my-bucket/a.pdf?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=signer%40p.iam.gserviceaccount.com%2F20260817%2Fauto%2Fstorage%2Fgoog4_request&X-Goog-Date=20260817T120000Z&X-Goog-Expires=1209600&X-Goog-SignedHeaders=host&X-Goog-Signature=abc
```

Produces: `SIGNED-URL-OVER-MAX`

### The older V2 scheme

V2 carries an absolute epoch second rather than a duration, and has no maximum expiry at all

```
https://storage.googleapis.com/my-bucket/a.pdf?GoogleAccessId=signer@p.iam.gserviceaccount.com&Expires=1700000000&Signature=abc123
```

Produces: `SIGNED-URL-V2`

### A URL a mail client wrapped

No signature parameter, which is what a truncated URL looks like, and it grants nothing

```
https://storage.googleapis.com/my-bucket/a.pdf?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=signer%40p.iam.gserviceaccount.com%2F20260817%2Fauto%2Fstorage%2Fgoog4_request&X-Goog-Date=20260817T120000Z&X-Goog-Expires=3600&X-Goog-SignedHeaders=host
```

Produces: `SIGNED-URL-NO-SIGNATURE`

## Common mistakes

### Treating a signed URL as a link rather than a credential

**Why it goes wrong.** It is a bearer token in a URL, so it works for whoever has it. URLs end up in browser history, in the Referer header of any page they link onwards from, in proxy and CDN logs, and in whatever chat application somebody pasted it into.

**Instead.** Keep the expiry as short as the workflow allows and generate one per request. Never put one in a page that links onwards.

### Reading X-Goog-Expires as an absolute time

**Why it goes wrong.** In V4 it is a DURATION in seconds from the signing time. The older V2 Expires is an absolute epoch second. Reading one as the other gives an expiry in 1970 or in the far future, and both look like a number.

**Instead.** Check the version first. A URL with X-Goog-Credential is V4 and its expiry is a duration.

### Asking for an expiry over seven days on V4

**Why it goes wrong.** 604800 seconds is a hard cap. The request is rejected with a 400 mentioning the expiration, which reads as a clock problem rather than a limit.

**Instead.** Cap it at seven days. A workflow needing longer access needs a credential rather than a URL.

### Expecting to revoke one signed URL

**Why it goes wrong.** There is no per-URL revocation. Cloud Storage evaluates the SIGNER's permissions at request time, so the only way to invalidate one is to remove that service account's access to the object, which invalidates every URL it has ever signed.

**Instead.** Sign with a narrowly scoped service account per use case, so the blast radius of revoking is one workflow rather than all of them.

### Signing with a default or broadly privileged service account

**Why it goes wrong.** The credential parameter names the signer in the clear, and its permissions are what the URL grants at request time. A URL signed by an account with broad access carries that access to whoever holds it.

**Instead.** Use a dedicated signer with access to exactly the prefix it signs for.

## Related, and why

| Tool | Why |
|---|---|
| [AWS S3 Presigned URL Decoder](https://www.cloudopstoolkit.com/s3-presigned-url-decoder.md) | for the same job on S3, where the expiry is a duration too and the maximum differs by signing method |
| [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md) | for the bucket the URL reaches into, whose IAM policy says nothing about whoever holds the URL |

## Others in Google Cloud

- [GCP Machine Type Decoder](https://www.cloudopstoolkit.com/gcp-machine-type-decoder.md): Read a GCP machine type: the series and its processor, the memory family's ratio, and the custom memory band that decides rejected from billed as extended.
- [GCP Resource Name Parser](https://www.cloudopstoolkit.com/gcp-resource-name-parser.md): Read a GCP resource name in any form: relative, full, self link or service account email. Names the project, the location, and whether it is an ID or a number.
- [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md): Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
