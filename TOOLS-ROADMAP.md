# Tool roadmap

The full candidate list, triaged. Read [WHY.md](WHY.md) first for what belongs
here at all; this file is about **what to build next and in what order**.

The source list mixed three different kinds of thing, and separating them is
the point of this document:

1. **Tools we can build** — a browser can do the whole job.
2. **Other people's hosted services** — they need a server, a registry, a CVE
   database or a live cloud account. A browser tab cannot do these, and
   pretending otherwise would break the one promise this site makes.
3. **Existing CLIs and products** — reference points and competitors. Worth
   knowing, worth writing about, not worth reimplementing.

---

## Built (27)

| Tool | Category |
|---|---|
| Dockerfile Linter | Docker |
| CSP Evaluator | Web security |
| JWT Decoder & Inspector | Encode & decode |
| Hash Generator | Encode & decode |
| UUID Generator | Identifiers |
| IAM Policy Evaluator | AWS |
| Kubernetes Network Policy Viewer | Kubernetes |
| Kubernetes Manifest Diff | Kubernetes |
| Kubernetes RBAC Viewer | Kubernetes |
| Kubernetes Resource Calculator | Kubernetes |
| Kubernetes YAML Validator | Kubernetes |
| Kubernetes YAML Generator | Kubernetes |
| Kubernetes Secret Decoder | Kubernetes |
| Terraform Validator & Formatter | Terraform |
| IAM Policy Validator & Analyzer | AWS |
| S3 Bucket Policy Analyzer | AWS |
| S3 Bucket Policy Generator | AWS |
| AWS ARN Decoder | AWS |
| JSON Validator & Formatter | Data formats |
| YAML Validator | Data formats |
| YAML to JSON Converter | Data formats |
| Base64 Encoder & Decoder | Encode & decode |
| Unix Timestamp Converter | Encode & decode |
| VPC Subnet & CIDR Calculator | Networking |
| VPC Subnet Planner | Networking |
| Cron Expression Explainer | Scheduling |
| Cron Expression Generator | Scheduling |

---

## Next up: high volume, low effort

Nine of these have now shipped. The first five on 2026-07-27 (JSON, YAML,
converter, base64, timestamp), then UUID, password, hash and JWT. What is left:

Nothing. The Dockerfile Linter and CSP Evaluator shipped on 2026-07-27 and
closed this tier.

**The regex tester was dropped, and the password generator was removed after
shipping.** See "Deliberately not building" below: both are commodity tools in
crowded markets, and neither can win.

### What the shipped four settled

- **The button-driven component exists.** UUID and password do not fit the
  workbench, which was called out here as the only new UI work on the list.
  `ValueGenerator.astro` plus `value-generator.ts` is that component, built on
  the same `readSpec` / `generate` / `notes` contract as the form generators.
  Anything else that produces values rather than reading them can reuse it.
- **`mountWorkbench` accepts an async `analyze`.** WebCrypto has no synchronous
  entry point, so the hash tool would otherwise have needed its own mount path.
  Existing synchronous tools were untouched.
- **The roadmap was wrong about SHA-1.** WebCrypto supports it for `digest` and
  only refuses it for signing. Only MD5 needed a bundled implementation, which
  is in `hash.ts` and verified against the RFC 1321 vectors.

---

## Then: substantial but high value

Bigger builds, each solving something that has no good free browser answer.

| Tool | Notes |
|---|---|
| **Terraform Dependency Graph** | Parse `.tf`, resolve references between resources, render the graph. `hcl.ts` already gives the parse tree, so this is mostly layout. |
| **X.509 Certificate Decoder** | ASN.1 and DER parsing in the browser. Subject, issuer, SANs, validity, key size, signature algorithm, chain order. Needs a small ASN.1 implementation; no network required. |
| **PEM Parser** | Falls out of the certificate work: identify and decode any PEM block (cert, key, CSR, CRL). |
| **CloudFormation Template Validator** | YAML/JSON validity, intrinsic function sanity (`!Ref` to something that exists, `!GetAtt` shape), required properties for common resources. A cfn-lint subset. Large, and there is a real gap. |
| **Kustomize Build (simple overlays)** | Strategic merge patches and `namePrefix`/`namespace`/`commonLabels` over pasted YAML. Feasible for the common cases; be explicit that it is not the real Kustomize. |
| **Helm Chart Validator** | Lint `Chart.yaml` and `values.yaml` shape, not template rendering. **Rendering needs Go templates plus Sprig** and is not realistically portable; say so rather than half-doing it. |

---

## Deliberately not building

Decided 2026-07-27. These are all technically easy and none of them can win.

| Tool | Why not |
|---|---|
| **Regex Tester** | regex101 and regexr are excellent, a decade old, and have authority this site will not match for years. Ours would be a worse copy on a page nobody finds. |
| **Password Generator** | Built, then removed. 1Password, Bitwarden and every browser ship one, and a search for a password generator does not reach a page like this. The correct implementation details (rejection sampling, `crypto.getRandomValues`) are preserved in the Hash Generator's explainer, where they are actually load-bearing. |
| **Anything with a dozen equally good free versions** | Base64, JSON and YAML validators were worth building because they had a real angle — UTF-8 handling, named parse errors, the values YAML silently changes. A commodity tool with no angle is a page that dilutes the site rather than adding to it. |

The test before building: **is there a specific thing this gets right that the
existing options get wrong?** If the honest answer is no, the tool is not worth
a page here, however cheap it is to write.

---

## In progress already (listed on the site as "soon")

| Tool | Notes |
|---|---|
| **Cloud Waste Calculator** | Spend plus a workload profile in, likely waste by category out. Chosen over a price calculator deliberately: no vendor price table to keep current. |
| **CIS Benchmark Explorer** | Browsable controls with a self-assessment tick list and a gap export. **It is a checklist, not a checker** — a browser cannot assess an account, and the naming must keep saying so. |

---

## Cannot be built client-side

Every one of these needs to make a network request the browser is not allowed
to make, or query a database we do not have. They are **other people's hosted
services**, and the honest move is to link to them from a blog post rather than
build a broken imitation.

| Service | Why not |
|---|---|
| SSL Labs Server Test | Has to open a TLS connection to a third-party host and inspect the handshake. A browser cannot do raw TLS inspection, and cross-origin rules block reading the response. |
| Mozilla Observatory, Security Headers Analyzer | Need to fetch an arbitrary URL and read its response headers. CORS blocks reading headers cross-origin. Would require our own server, which breaks the site's core promise. |
| VirusTotal, URLScan, Shodan | Third-party APIs with keys, quotas and terms. Not tools, products. |
| Have I Been Pwned | Paid API. The k-anonymity password endpoint is technically callable, but it is still a request leaving the browser, which this site does not do. |
| Trivy, Grype, Docker Scout, Syft | Need to pull images from a registry and query a CVE database. |
| Dive | Needs image layer data from a registry. |
| PMapper, IAM Access Analyzer | Need the live IAM graph of a real account. |
| AWS IAM Policy Simulator | An AWS API against a real account. See **IAM Policy Evaluator** above for the buildable version. |
| Kubecost, AWS Cost Explorer | Need live cluster or billing data. |
| AWS / Azure / GCP Pricing Calculators | Vendor calculators over vendor price APIs. A local copy means a bundled price table that goes stale, which is a documented trap in this project. |
| Cloud Carbon Footprint | Needs billing data. |

---

## Existing tools, not to reimplement

Reference points. Several are worth naming in FAQs (we already do) because
saying "use kubeconform for full schema validation" builds more trust than
pretending we cover it.

- **Kubernetes:** kubeconform, kubeval (deprecated), KubeLinter, ValidKube, Datree, Kyverno Playground, OPA/Rego Playground
- **Terraform / IaC:** tfsec, Checkov, Terrascan, cfn-lint, Infracost
- **IAM:** Parliament, Cloudsplaining
- **Docker:** Hadolint (we build our own rule set, not a port)

**Kyverno and OPA playgrounds deserve a specific note.** Both are policy
engines written in Go. OPA does compile to WASM, so a Rego playground is
technically possible, but it means shipping a multi-megabyte WASM bundle to a
page whose selling point is that it loads instantly. Not worth it.

---

## Sequencing

1. ~~The first five quick utilities.~~ Done 2026-07-27: JSON validator, YAML
   validator, YAML/JSON converter, base64, timestamp converter. Two new
   categories (Data formats, Encode & decode) came with them.
2. ~~The rest of the utilities.~~ Done: UUID, password, hash and JWT. The
   button-driven component they needed is `ValueGenerator.astro`, and a new
   category came with them (Identifiers & secrets). **Regex tester is the one
   left over**, and it is the odd one out: it needs a Worker with a timeout so a
   pasted pattern cannot hang the tab, and a three-input UI that neither the
   workbench nor the value generator provides.
3. ~~Dockerfile Linter and CSP Evaluator.~~ Done, and they opened the two new
   categories the plan expected: Docker and Web security.
4. ~~IAM Policy Evaluator.~~ Done 2026-07-27, and it was the right call: it is
   the strongest tool on the site and the only one with no free browser
   equivalent at all. `iam-evaluate.ts` is a pure function with 37 assertions
   behind it; `PolicyEvaluator.astro` is the third input shell, for tools that
   take a request rather than a document.
5. ~~Kubernetes tier.~~ Complete as of 2026-07-27: RBAC Viewer, Resource
   Calculator, Manifest Diff and Network Policy Viewer, alongside the three
   that already existed. Kustomize Build and the Helm Chart Validator are the
   only Kubernetes items left and both are weak — see their notes above.
6. **Then**: an algorithm explainer and the X.509 Certificate Decoder.
6. **Everything else**, driven by what the search data says once there is any.

**Do not build ahead of measurement forever.** There is no analytics on the site
yet, so this ordering is judgement, not evidence. Fixing that comes before the
back half of this list.
