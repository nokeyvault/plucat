# Tool roadmap

The full candidate list, triaged. Read [WHY.md](WHY.md) first for what belongs
here at all; this file is about **what to build next and in what order**.

The source list mixed three different kinds of thing, and separating them is
the point of this document:

1. **Tools we can build**: a browser can do the whole job.
2. **Other people's hosted services**: they need a server, a registry, a CVE
   database or a live cloud account. A browser tab cannot do these, and
   pretending otherwise would break the one promise this site makes.
3. **Existing CLIs and products**: reference points and competitors. Worth
   knowing, worth writing about, not worth reimplementing.

---

## Built (79)

| Tool | Category |
|---|---|
| .env to ConfigMap & Secret | Kubernetes |
| Argo CD Application Generator | Kubernetes |
| cert-manager Certificate Generator | Kubernetes |
| CrashLoopBackOff Guide | Kubernetes |
| Flux HelmRelease Generator | Kubernetes |
| Helm Chart Scaffold Generator | Kubernetes |
| imagePullSecret Generator | Kubernetes |
| Ingress to Gateway API Converter | Kubernetes |
| Kubeconfig Viewer | Kubernetes |
| kubectl JSONPath Tester | Kubernetes |
| Kubernetes API Deprecation Checker | Kubernetes |
| Kubernetes CronJob Generator | Kubernetes |
| Kubernetes Deployment Generator | Kubernetes |
| Kubernetes HPA Generator | Kubernetes |
| Kubernetes Ingress Generator | Kubernetes |
| Kubernetes Manifest Diff | Kubernetes |
| Kubernetes Manifest Topology Visualizer | Kubernetes |
| Kubernetes Network Policy Viewer | Kubernetes |
| Kubernetes NetworkPolicy Generator | Kubernetes |
| Kubernetes Patch Tester | Kubernetes |
| Kubernetes PodDisruptionBudget Generator | Kubernetes |
| Kubernetes Probe Generator | Kubernetes |
| Kubernetes PVC Generator | Kubernetes |
| Kubernetes Quantity Parser | Kubernetes |
| Kubernetes RBAC Generator | Kubernetes |
| Kubernetes RBAC Viewer | Kubernetes |
| Kubernetes Resource Calculator | Kubernetes |
| Kubernetes ResourceQuota Generator | Kubernetes |
| Kubernetes Rollout & Probe Timing | Kubernetes |
| Kubernetes Secret Decoder | Kubernetes |
| Kubernetes SecurityContext Generator | Kubernetes |
| Kubernetes Service Checker | Kubernetes |
| Kubernetes Service Generator | Kubernetes |
| Kubernetes StatefulSet Generator | Kubernetes |
| Kubernetes YAML Generator | Kubernetes |
| Kubernetes YAML Validator | Kubernetes |
| Label & Annotation Validator | Kubernetes |
| Label Selector Tester | Kubernetes |
| Max Pods per Node Calculator | Kubernetes |
| Multi-Document YAML Splitter | Kubernetes |
| Node Capacity Planner | Kubernetes |
| Pod Exit Code Reference | Kubernetes |
| Pod Status Reference | Kubernetes |
| QoS Class Calculator | Kubernetes |
| Resource Name Validator | Kubernetes |
| ServiceAccount Token Decoder | Kubernetes |
| Taint & Toleration Tester | Kubernetes |
| TLS Certificate Decoder | Kubernetes |
| Confluent Wire Format Decoder | Kafka |
| Kafka Config Diff | Kafka |
| Kafka Consumer Config Linter | Kafka |
| Kafka Partitioner Calculator | Kafka |
| Kafka Producer Config Linter | Kafka |
| Kafka Replication Safety Checker | Kafka |
| Kafka Topic Name Validator | Kafka |
| Terraform Validator & Formatter | Terraform |
| Container Image Reference Parser | Docker |
| Docker Compose to Kubernetes | Docker |
| docker run to Kubernetes YAML | Docker |
| Dockerfile Linter | Docker |
| CSP Evaluator | Web security |
| AWS ARN Decoder | AWS |
| IAM Policy Evaluator | AWS |
| IAM Policy Validator & Analyzer | AWS |
| S3 Bucket Policy Analyzer | AWS |
| S3 Bucket Policy Generator | AWS |
| JSON Validator & Formatter | Data formats |
| YAML to JSON Converter | Data formats |
| YAML Validator | Data formats |
| Base64 Encoder & Decoder | Encode & decode |
| JWT Decoder & Inspector | Encode & decode |
| Unix Timestamp Converter | Encode & decode |
| Hash Generator | Cryptography |
| Which Algorithm Should I Use? | Cryptography |
| UUID Generator | Identifiers |
| Cron Expression Explainer | Networking & scheduling |
| Cron Expression Generator | Networking & scheduling |
| VPC Subnet & CIDR Calculator | Networking & scheduling |
| VPC Subnet Planner | Networking & scheduling |

Derived from `src/data/tools.ts`, which is the only place this list is
authoritative. It was hand-maintained and drifted seventeen tools short of the
truth, which is the failure this note exists to prevent: a name list rots
invisibly, because nothing about a stale row looks stale. Regenerate it rather
than editing a row by hand, and the two cannot disagree for long:

```bash
# prints the heading and every row, live tools only, in registry category order
cat > src/lib/tools/__built.ts <<'EOF'
import { TOOLS, TOOL_CATEGORIES } from "../../data/tools";
const label = new Map(TOOL_CATEGORIES.map((c) => [c.key, c.name]));
const order = TOOL_CATEGORIES.map((c) => c.key);
const live = TOOLS.filter((t) => t.status === "live").sort(
  (a, b) =>
    order.indexOf(a.category) - order.indexOf(b.category) ||
    a.name.localeCompare(b.name),
);
console.log(`## Built (${live.length})\n\n| Tool | Category |\n|---|---|`);
for (const t of live) console.log(`| ${t.name} | ${label.get(t.category)} |`);
EOF
npx esbuild src/lib/tools/__built.ts --bundle --platform=node --format=esm \
  --define:import.meta.env='{}' --outfile="$TEMP/built.mjs" \
  && node "$TEMP/built.mjs"
rm src/lib/tools/__built.ts
```


---

## Next up: high volume, low effort

Nine of these have now shipped. The first five on 2026-07-27 (JSON, YAML,
converter, base64, timestamp), then UUID, password, hash and JWT. What is left:

Nothing. The Dockerfile Linter and CSP Evaluator shipped on 2026-07-27 and
closed this tier.

**The regex tester was dropped, and the password generator was removed after
shipping.** See "Deliberately not building" below: both are commodity tools in
crowded markets, and neither can win.

### What the shipped tools settled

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

Settled by the last five, 2026-07-27:

- **`metadata.finalizers` is not atomic under strategic merge.** It carries
  `patchStrategy:"merge"` on a `[]string`, so strategic unions the lists, which
  is exactly why `kubectl patch ns X -p '{"metadata":{"finalizers":[]}}'` prints
  "patched" and changes nothing and why the fix is `--type=merge`. Tolerations
  *are* atomic. The brief for the patch tester said both were atomic and was
  wrong; upstream behaviour won, and both directions are asserted.
- **Gateway API cannot express a named backend port.** `BackendObjectReference`
  types `port` as a number and has no name field, so an Ingress using
  `service.port.name` becomes a finding and the emitted `backendRef` omits the
  port entirely. Guessing a number would apply cleanly and route somewhere
  wrong, which is worse than an unresolved reference.
- **Route attachment and ReferenceGrant are different mechanisms.** A route
  attaching to a Gateway in another namespace is governed by the listener's
  `allowedRoutes.namespaces`; a ReferenceGrant governs cross-namespace
  *references* such as `certificateRefs`. Conflating them sends people to write
  an object that changes nothing, so they are two separate findings.
- **A strategic merge key is never guessed.** The merge keys come from Go struct
  tags compiled into the API server, so they exist only for built-in kinds. Off
  the modelled table the patch tester falls back to JSON merge behaviour and
  says so, and a custom resource is never merged as a PodSpec.
- **kubectl's JSONPath is not JSONPath.** It is
  `k8s.io/client-go/util/jsonpath`, and the bracket-key rule is single-quote
  only, so `{["key"]}` is a parse error. The tester's expectations were written
  from the kubernetes.io worked examples before the evaluator existed, which is
  how a real bug in it was caught: implementing generic JSONPath and asserting
  it matches itself is the failure mode here.
- **A Compose service is a Deployment plus a PVC, not a StatefulSet.** A named
  volume is arguably stable identity, but guessing wrong produces an object
  nobody asked for. **Open**: worth an explicit call rather than leaving it to
  the converter's default reading.
- **`diagram.ts` has no graph primitive, and none was added.** The topology
  visualizer draws lanes on a depth axis so an orphan reads as a lonely mark. A
  layered `DiagramGraph { nodes, edges }` is what it wanted. **Open**: that is a
  real layout engine, and the house position against charting libraries applies.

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

## The Kubernetes candidate list (added 2026-07-27)

A ~70 item list, triaged. The test is the one in the engine README: is there a
specific thing we get right that the existing options get wrong. Items that
fail it are not cheap wins, they are pages that dilute the site.

### Tier A: complete

**All seventeen shipped.** The last five landed on 2026-07-27: the Compose
converter, Ingress to Gateway API, the topology visualizer, the patch tester and
the JSONPath tester.

This table is deliberately not kept as a checklist of names any more. It said
"Six shipped" while twelve were built, because a strikethrough has to be added by
hand and nothing complains when it is not. The authoritative list of what exists
is the Built table above, which is generated. What is worth keeping from Tier A is
the reasoning, so the four items whose *findings* turned out to be the value are
recorded under "What the shipped tools settled" below.

### Tier B: worth building, after Tier A

Generators for objects the existing combined generator does **not** emit:
NetworkPolicy, RBAC Role and binding, SecurityContext, probes, ResourceQuota
and LimitRange. Each is fiddly enough to justify a page.

Then: Argo CD Application generator, cert-manager Certificate generator, taint
and toleration tester, node affinity tester, label selector tester, Helm
`values.yaml` diff, the well-known labels and API version references, and a
Kubernetes-specific pod and service CIDR calculator.

### Tier C: conflicts with a decision already recorded

Not rejected outright, but each contradicts something written down. Needs an
explicit call before building.

| Item | The conflict |
|---|---|
| Secret Encoder | The engine README states the Secret decoder deliberately does not encode: "Encoding a value to paste into a manifest is the workflow worth breaking rather than smoothing" |
| Schema Validator per API version | Listed under "Deliberately absent": it means shipping megabytes of OpenAPI schema and being wrong about the visitor's cluster version |
| Go Template Tester | Needs Go templates plus Sprig, the same infeasibility that rules out Helm template rendering |
| Cluster Cost Estimator | Requires a bundled price table, which is a documented trap in this project |
| kubectl Cheat Sheet | The official one dominates the query. Commodity by the test above |
| Helm Chart Scaffold | `helm create` already does exactly this |
| imagePullSecret Generator | Same objection as the Secret encoder, though there is no alternative workflow, so this one is arguably worth an exception |

### Tier D: already covered, or too thin to stand alone

Shipped already: YAML/JSON converter, QoS class (inside the resource
calculator), rolling update surge (inside the rollout timing tool), cron
builder, and the security linter rules (inside the YAML validator).

Covered by the existing combined generator: Deployment, Service, Ingress,
CronJob, StatefulSet, HPA, PDB and PVC generators. Separate pages for each
would be SEO-driven fragmentation of one good tool into eight thin ones.

Too thin alone, fold into something larger: multi-document YAML splitter,
DNS-1123 name validator, label and annotation validator, CPU and memory unit
converters, Kustomize patch tester, ServiceAccount token decoder (the JWT
decoder already does it), Kubernetes YAML to Kustomize (a base is the YAML plus
a `kustomization.yaml`). Owner reference tree needs live cluster data.

### Sub-category pages, proposed 2026-07-27

Suggested shape: `/kubernetes/calculators/`, `/kubernetes/testers/`,
`/kubernetes/analyzers/` and so on. A second axis, tool type, underneath the
existing platform axis.

**The idea is right and the timing is early.** Kubernetes has nine tools today
and the slices would be 1 to 4 tools each; a page listing one tool is worse
than no page. It becomes correct at roughly four tools per slice, which Tier A
would comfortably pass.

Three things worth deciding before then, two of which are cheap now:

1. **Add a `type` field to the registry** (`validator`, `generator`,
   `calculator`, `analyzer`, `converter`, `decoder`, `reference`). Cheap now,
   and every later page generates from it.
2. **Move `/category/<key>/` to `/<key>/`** while nothing is live. `/kubernetes/`
   reads better than `/category/kubernetes/` and is the natural parent for
   `/kubernetes/calculators/`. After launch this costs redirects. Tools stay at
   the root: the docs are explicit that on a tools site the tools are the site.
3. **Generate sub-pages on a threshold**, not by hand. Emit a page for any
   (category, type) pair with three or more live tools, so pages appear as the
   count grows and never exist while thin. Same registry-driven pattern as the
   category pages themselves.

Note this does not reintroduce the grouping-by-verb mistake. That error was
splitting the Kubernetes validator and generator across the menu so neither
could be found beside the other. Here the platform page still lists everything,
and the type pages are an extra slice on top.


---

## Kafka decisions taken, 2026-07-27

Recorded so the next session does not re-litigate them. The full Kafka list with
measured status is in [KAFKA.md](KAFKA.md), which is generated.

### Runtime dependencies: approved, with one substitution

The owner approved `avsc`, `protobufjs`, the compression set and `elkjs`. Three
are being taken and two are not, for reasons that matter:

| Library | Call | Why |
|---|---|---|
| `avsc` | **Take** | Unlocks 5 tools. Hand-writing Avro binary decoding and schema resolution is large and subtly wrong in ways a harness would not catch quickly |
| `protobufjs` | **Take** | Unlocks 3 tools. Same argument for parsing `.proto` text at runtime |
| `snappyjs`, `lz4js`, `fzstd` | **Take** | For the compression comparator, so people get real ratios on their own record |
| `fflate` | **Do not take** | Browsers have native `CompressionStream` for gzip and deflate, so this dependency is unnecessary. One of the four dropped |
| `elkjs` | **Do not take** | Superseded by the in-house `DiagramGraph` decision below |

**The hosting question is settled and it does not constrain this.** The target is
Hostinger shared hosting; `npm install` and `npm run build` run locally and the
host only serves files. A dependency becomes a static chunk at build time, and
Astro splits per page, so it ships only on the pages importing it. See the
Deployment section of HANDOFF.md.

**The most valuable tool on the list is not unlocked by any of them.** The schema
compatibility checker needs Confluent's reader and writer resolution rules,
default handling and union widening written by hand, because `avsc` does not
implement them. Take the dependency for the other five Avro tools, and write the
compatibility rules regardless.

### `diagram.ts` gains a graph primitive

**Decided: build `DiagramGraph { nodes, edges }` in-house**, a layered
left-to-right layout, rather than taking `elkjs`. It serves three tools, not two:
the Kafka Streams topology viewer, the Connect pipeline visualizer, and the
Kubernetes manifest topology visualizer, which currently draws lanes on a depth
axis as a compromise and documented wanting exactly this. Consistent with the
no-charting-library position. It is a real layout engine and should be treated as
its own piece of work, not squeezed into a tool page.

### One CLI command builder, not four

**Decided: one page with a tool selector**, covering `kcat`, `kafka-topics.sh`,
`kafka-consumer-groups.sh` and `kafka-configs.sh`. Four pages of the same shape is
the fragmentation this file rejects elsewhere, and the same call was already made
when the CPU millicore and memory unit converters became one quantity parser.

### The three credential and pricing items, rebuilt rather than declined

These contradicted recorded decisions as originally listed. Rather than declining
them outright, each is being built in a shape that does not:

- **JAAS config generator and mTLS config generator: build, credential-free.**
  Kafka has `FileConfigProvider` and `DirectoryConfigProvider` precisely so
  secrets are not inline. These emit the config with a `${file:...}` provider
  reference, plus the `keytool` and `openssl` commands that create the stores, and
  never a password. That serves the real need without smoothing the workflow the
  Secret-encoder decision protects. The decoders were never blocked.
- **Managed Kafka cost estimator: build, bring-your-own-rates.** No bundled price
  table, so there is nothing to rot silently, which was the whole objection. The
  visitor enters their own rates and the page does the arithmetic and shows what
  dominates, which is the real question people arrive with.
- **CLI cheat sheet: declined.** Genuinely superseded by the command builder
  above, which produces the exact command for your case rather than a list to
  adapt. This one stays rejected on the commodity test.

## Deliberately not building

Decided 2026-07-27. These are all technically easy and none of them can win.

| Tool | Why not |
|---|---|
| **Regex Tester** | regex101 and regexr are excellent, a decade old, and have authority this site will not match for years. Ours would be a worse copy on a page nobody finds. |
| **Password Generator** | Built, then removed. 1Password, Bitwarden and every browser ship one, and a search for a password generator does not reach a page like this. The correct implementation details (rejection sampling, `crypto.getRandomValues`) are preserved in the Hash Generator's explainer, where they are actually load-bearing. |
| **Anything with a dozen equally good free versions** | Base64, JSON and YAML validators were worth building because they had a real angle: UTF-8 handling, named parse errors, the values YAML silently changes. A commodity tool with no angle is a page that dilutes the site rather than adding to it. |

The test before building: **is there a specific thing this gets right that the
existing options get wrong?** If the honest answer is no, the tool is not worth
a page here, however cheap it is to write.

---

## In progress already (listed on the site as "soon")

| Tool | Notes |
|---|---|
| **Cloud Waste Calculator** | Spend plus a workload profile in, likely waste by category out. Chosen over a price calculator deliberately: no vendor price table to keep current. |
| **CIS Benchmark Explorer** | Browsable controls with a self-assessment tick list and a gap export. **It is a checklist, not a checker**: a browser cannot assess an account, and the naming must keep saying so. |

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
   only Kubernetes items left and both are weak: see their notes above.
6. **Algorithm chooser.** Done 2026-07-27 as a fully static reference page,
   no mount and no script, every answer in the HTML. It opened a Cryptography
   category and the hash generator moved into it. The slug is
   `/which-cryptography-algorithm/`: "chooser" and "explainer" are words we
   invented and nobody searches, and "crypto" now reads as cryptocurrency.
7. **Next**: the X.509 Certificate Decoder, which brings the PEM parser with
   it.
6. **Everything else**, driven by what the search data says once there is any.

**Do not build ahead of measurement forever.** There is no analytics on the site
yet, so this ordering is judgement, not evidence. Fixing that comes before the
back half of this list.
