# GCP Cloud Run Config Analyzer

> No CPU between requests. Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.

- Canonical page: https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The default, which stops background work

No cpu-throttling annotation means CPU is throttled between requests, so anything after the response pauses until the next one arrives

```
{"metadata":{"name":"payments-api"},"spec":{"template":{"metadata":{"annotations":{}},"spec":{"containerConcurrency":80,"timeoutSeconds":300,"containers":[{"resources":{"limits":{"cpu":"1","memory":"512Mi"}}}]}}}}
```

Produces: `RUN-CPU-THROTTLED`

### Memory sized for one request

512 MiB across 80 concurrent requests is 6 MiB each, and the container is killed with a 503 whose logs show the kill rather than the cause

```
{"metadata":{"name":"api"},"spec":{"template":{"metadata":{"annotations":{"run.googleapis.com/cpu-throttling":"false"}},"spec":{"containerConcurrency":80,"timeoutSeconds":300,"serviceAccountName":"api@p.iam.gserviceaccount.com","containers":[{"resources":{"limits":{"cpu":"1","memory":"512Mi"}}}]}}}}
```

Produces: `RUN-CONCURRENCY-MEMORY`

### A pairing that will not deploy

8 GiB of memory requires at least 4 CPU. The rejection names the CPU, so the field people change is the wrong one.

```
{"metadata":{"name":"api"},"spec":{"template":{"metadata":{"annotations":{"run.googleapis.com/cpu-throttling":"false"}},"spec":{"containerConcurrency":1,"timeoutSeconds":300,"serviceAccountName":"api@p.iam.gserviceaccount.com","containers":[{"resources":{"limits":{"cpu":"1","memory":"8Gi"}}}]}}}}
```

Produces: `RUN-CPU-MEMORY-PAIR`

### Warm and frozen

min-instances keeps instances alive and CPU throttling means they cannot do anything while idle, so only the container start is saved

```
{"metadata":{"name":"api"},"spec":{"template":{"metadata":{"annotations":{"autoscaling.knative.dev/minScale":"2"}},"spec":{"containerConcurrency":8,"timeoutSeconds":300,"serviceAccountName":"api@p.iam.gserviceaccount.com","containers":[{"resources":{"limits":{"cpu":"1","memory":"2Gi"}}}]}}}}
```

Produces: `RUN-MIN-INSTANCES-THROTTLED`

## Common mistakes

### Doing work after the response is sent

**Why it goes wrong.** CPU is throttled to near zero between requests by default, so a background goroutine, a deferred write or an async log flush pauses mid-work and resumes only when the next request lands on that instance. Nothing fails and nothing is logged, so it completes under load and vanishes when traffic is quiet.

**Instead.** Set CPU always allocated with --no-cpu-throttling, or finish everything before returning the response.

### Sizing memory from what one request needs

**Why it goes wrong.** Memory is per instance and the default concurrency is 80, so an instance at full load has eighty requests inside one limit. The container is killed with a 503 whose logs show the kill and not the cause.

**Instead.** Divide the memory limit by the concurrency and check that number against one request, or lower concurrency until it fits.

### Changing the CPU when the deployment complains about the CPU

**Why it goes wrong.** Over 4 GiB of memory requires at least 2 CPU, over 8 GiB requires 4, over 24 GiB requires 8. The rejection names the CPU and the memory is what forced it, so the field people edit is the wrong one.

**Instead.** Either raise the CPU to what the memory requires, or lower the memory below the threshold.

### Setting min-instances and leaving CPU throttled

**Why it goes wrong.** The warm instances have no CPU between requests, so they cannot refresh a cache, keep a connection alive or do anything the warmth was for. They only save the container start.

**Instead.** Pair min-instances with CPU always allocated when the point is work between requests, and leave it throttled when the point is only start-up latency.

### Deploying without a service account

**Why it goes wrong.** The service then runs as the default Compute Engine account, which holds Editor on the project unless that grant was disabled, and is shared with every other workload that did not name one. An audit log entry cannot say which service acted.

**Instead.** One service account per service, with only the roles it needs.

## Related, and why

| Tool | Why |
|---|---|
| [AWS Lambda Configuration Analyzer](https://www.cloudopstoolkit.com/lambda-config-analyzer.md) | for the same question on Lambda, where concurrency is one request per instance and the trade-offs invert |
| [GCP Resource Name Parser](https://www.cloudopstoolkit.com/gcp-resource-name-parser.md) | to read the service account name it runs as, and tell a default one from a dedicated one |
| [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md) | if the service is a Pub/Sub push endpoint, because there the HTTP response is the ack and the deadline is the subscription's |

## Others in Google Cloud

- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Firewall Rule Analyzer](https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer.md): Read GCP VPC firewall rules in evaluation order, with the deny-wins tie-break, rules that target every instance in the network, and the two implied rules.
- [GCP IAM Policy Analyzer](https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer.md): Read a Google Cloud IAM allow policy: the public bindings, the enormous basic roles, and the roles that grant impersonation and reach further than they look.
- [GCP Service Account Key Analyzer](https://www.cloudopstoolkit.com/gcp-service-account-key-analyzer.md): Read a Google Cloud service account key: which account it belongs to, the key id needed to revoke it, and why it is the one GCP credential with no lifetime.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
