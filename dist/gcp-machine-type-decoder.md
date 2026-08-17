# GCP Machine Type Decoder

> The trailing letter is the architecture. Read a GCP machine type: the series and its processor, the memory family's ratio, and the custom memory band that decides rejected from billed as extended.

- Canonical page: https://www.cloudopstoolkit.com/gcp-machine-type-decoder/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### One letter from x86

t2a is ARM and t2d is x86 AMD. They sit next to each other in every list and run different binaries.

```
t2a-standard-4
```

Produces: `MACHINE-ARM`

### Not a small standard instance

e2-medium is shared-core: one vCPU of guaranteed time over two virtual cores, with bursting that runs out

```
e2-medium
```

Produces: `MACHINE-SHARED-CORE`

### A size from a utilisation measurement

8000 MB is not a multiple of 256 and 3 vCPUs is odd. Both are rejected, and both are what a measurement produces.

```
n2-custom-3-8000
```

Produces: `MACHINE-CUSTOM-MEMORY-STEP`

### Memory past the band

16 GB per vCPU is extended memory, billed at a higher rate than the same memory on a type with more vCPUs

```
n2-custom-4-65536
```

Produces: `MACHINE-EXTENDED-MEMORY`

## Common mistakes

### Choosing t2a because it sits next to t2d and is cheaper

**Why it goes wrong.** The trailing a means ARM. x86 binaries do not run, every container image needs an arm64 build, and any agent from a vendor's x86 repository will not install. t2d, one letter away, is x86 AMD.

**Instead.** Confirm the whole stack has arm64 builds first, or use t2d for the same scale-out shape on x86.

### Treating e2-medium as a small e2-standard

**Why it goes wrong.** The micro, small and medium sizes are shared-core: a fraction of a vCPU with bursting, falling back to a baseline well below one core under sustained load. Anything benchmarked on one measures the burst.

**Instead.** Use the smallest standard size for a constant load. Shared-core is right for something idle most of the time.

### Sizing a custom type from a measured utilisation figure

**Why it goes wrong.** Custom memory must be a multiple of 256 MB and vCPUs above 1 must be even, so 3 vCPUs and 8000 MB are both rejected. They are exactly the numbers a utilisation measurement produces.

**Instead.** Round the vCPUs up to even and the memory to the nearest 256 MB.

### Adding memory to a custom type past the band

**Why it goes wrong.** Above roughly 8 GB per vCPU it is extended memory, billed at a higher rate. So the same total memory can cost less on a type with more vCPUs than on one paying the extended premium.

**Instead.** Compare against a highmem type or more vCPUs inside the band before accepting the -ext price.

### Reading highcpu as a bigger machine

**Why it goes wrong.** The memory family is a ratio: highcpu is about 1 GB per vCPU against standard's 4. So n2-highcpu-32 has less memory than n2-standard-16 despite twice the vCPUs, which shows up as an out of memory kill on a machine that looks larger.

**Instead.** Read the family before the number. The vCPU count says nothing about the memory on its own.

## Related, and why

| Tool | Why |
|---|---|
| [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md) | for the same job on Azure, where the architecture is a feature letter rather than part of the series |

## Others in Google Cloud

- [GCP Signed URL Decoder](https://www.cloudopstoolkit.com/gcp-signed-url-decoder.md): Read a Cloud Storage signed URL: V4 or V2, how long it lives against the seven day cap, which service account signed it, and what it points at.
- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Resource Name Parser](https://www.cloudopstoolkit.com/gcp-resource-name-parser.md): Read a GCP resource name in any form: relative, full, self link or service account email. Names the project, the location, and whether it is an ID or a number.
- [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md): Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
