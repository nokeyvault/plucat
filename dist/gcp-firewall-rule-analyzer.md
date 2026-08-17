# GCP Firewall Rule Analyzer

> On a tie, the deny wins. Read GCP VPC firewall rules in evaluation order, with the deny-wins tie-break, rules that target every instance in the network, and the two implied rules.

- Canonical page: https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer/
- Category: Google Cloud
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An allow and a deny at one priority

GCP breaks the tie in favour of the deny, which is the opposite of a first-match model and the opposite of an ordering guess

```
[{"name":"allow-ssh","priority":1000,"direction":"INGRESS","allowed":[{"IPProtocol":"tcp","ports":["22"]}],"sourceRanges":["10.0.0.0/8"],"targetTags":["web"]},
 {"name":"deny-ssh","priority":1000,"direction":"INGRESS","denied":[{"IPProtocol":"tcp","ports":["22"]}],"sourceRanges":["10.0.0.0/8"],"targetTags":["web"]}]
```

Produces: `GCPFW-PRIORITY-TIE`

### A rule with no target

An empty target is every instance in the network, including ones created later by someone who never saw this rule

```
[{"name":"allow-internal","priority":1000,"direction":"INGRESS","allowed":[{"IPProtocol":"tcp","ports":["8080"]}],"sourceRanges":["10.0.0.0/8"]}]
```

Produces: `GCPFW-NO-TARGET`

### A protocol with no ports

An empty ports list means every port, which reads as the opposite. From 0.0.0.0/0 that is the internet to everything.

```
[{"name":"allow-all","priority":900,"direction":"INGRESS","allowed":[{"IPProtocol":"tcp"}],"sourceRanges":["0.0.0.0/0"],"targetTags":["web"]}]
```

Produces: `GCPFW-PUBLIC-ALL`

### SSH through IAP, and SSH to the world

Both rules open port 22 and only one is a problem. 35.235.240.0/20 is Identity-Aware Proxy, not the internet, and a tool that flags it is a tool people stop reading.

```
[{"name":"allow-ssh-iap","priority":1000,"direction":"INGRESS","allowed":[{"IPProtocol":"tcp","ports":["22"]}],"sourceRanges":["35.235.240.0/20"],"targetTags":["bastion"],"logConfig":{"enable":true}},
 {"name":"allow-ssh-world","priority":1000,"direction":"INGRESS","allowed":[{"IPProtocol":"tcp","ports":["22"]}],"sourceRanges":["0.0.0.0/0"],"targetTags":["web"],"logConfig":{"enable":true}}]
```

Produces: `GCPFW-PUBLIC-SENSITIVE-PORT`

### An egress rule with a source

Egress filters on destinationRanges. A source here is either rejected or ignored, and if it is ignored the rule is far broader than it reads.

```
[{"name":"allow-out","priority":1000,"direction":"EGRESS","allowed":[{"IPProtocol":"tcp","ports":["443"]}],"sourceRanges":["10.0.0.0/8"],"targetTags":["web"]}]
```

Produces: `GCPFW-EGRESS-SOURCE`

## Common mistakes

### Assuming a lower-numbered rule always wins

**Why it goes wrong.** It does, until the numbers are equal. At the same priority GCP resolves in favour of the DENY, so a deny added alongside an existing allow silently takes precedence without either rule appearing to change.

**Instead.** Give them different priorities so the intent lives in the configuration rather than in a tie-break the reader has to know.

### Leaving targetTags and targetServiceAccounts empty

**Why it goes wrong.** An empty target is not `no instances`, it is all of them, present and future. A port opened for one service is opened on everything in the VPC, including instances created later by someone who never saw the rule.

**Instead.** Target the workload's service account. Use tags only where service accounts are impractical, and never both in one rule: GCP rejects that outright.

### Writing a rule with a protocol and no ports

**Why it goes wrong.** An empty ports list means EVERY port of that protocol, which is the opposite of how an empty list usually reads. With a source of 0.0.0.0/0 and no target it is the internet to every instance.

**Instead.** Name the ports. `protocol: all` with no ports is the same mistake with more of it.

### Reading `no firewall rules` as an unconfigured network

**Why it goes wrong.** The two implied rules at 65535 allow all egress and deny all ingress, and neither can be deleted. So a VPC with nothing of its own has unrestricted outbound access, which is where data leaves.

**Instead.** Add an egress deny for 0.0.0.0/0 at a high number and allow what is needed below it. Expect to allow 199.36.153.8/30 for Private Google Access.

### Flagging 35.235.240.0/20 as public exposure

**Why it goes wrong.** It is Identity-Aware Proxy TCP forwarding, and an SSH rule restricted to it is the recommended configuration: no public IP, and access decided by IAM. 130.211.0.0/22 and 35.191.0.0/16 are load balancer health checks and are equally not the internet.

**Instead.** Learn the Google ranges before auditing a rule set, and prefer IAP over any public SSH rule you find.

## Related, and why

| Tool | Why |
|---|---|
| [GCP IAM Policy Analyzer](https://www.cloudopstoolkit.com/gcp-iam-policy-analyzer.md) | for the other half of GCP access: the firewall says which packets arrive, IAM says what the caller may then do |
| [Azure NSG Rule Analyzer](https://www.cloudopstoolkit.com/azure-nsg-rule-analyzer.md) | if you run both, because Azure stops at the first match and GCP resolves an equal priority in favour of the deny |

## Others in Google Cloud

- [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md): Check a Cloud Storage bucket for per-object ACLs alongside IAM, public access prevention left inherited, and allAuthenticatedUsers, which is not your users.
- [GCP Cloud Run Config Analyzer](https://www.cloudopstoolkit.com/gcp-cloud-run-config-analyzer.md): Check a Cloud Run service for CPU throttled between requests, memory shared across concurrent requests, and a CPU and memory pairing that will not deploy.
- [GCP Pub/Sub Subscription Analyzer](https://www.cloudopstoolkit.com/gcp-pubsub-subscription-analyzer.md): Check a Pub/Sub subscription for the ack deadline behind duplicate delivery, a dead letter policy missing its IAM grants, and an expiration policy that deletes it.
- [GCP Service Account Key Analyzer](https://www.cloudopstoolkit.com/gcp-service-account-key-analyzer.md): Read a Google Cloud service account key: which account it belongs to, the key id needed to revoke it, and why it is the one GCP credential with no lifetime.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
