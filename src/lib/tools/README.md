# Tool engine

> Split out of the Nuvozy marketing site on 2026-07-27 into its own project.
> Tools now live at the root of this site (`/terraform-scanner/`), not under a
> `/tools/` prefix. See the [project README](../../../README.md) for the site
> as a whole.

Client-side developer tools. Every one runs
**entirely in the visitor's browser**: no fetch, no upload, no storage, nothing
to delete afterwards. That is not only a privacy stance, it is what makes the
tools safe to publish at all, because what they take (a Terraform file, an IAM
policy, a manifest containing a `Secret`) is exactly what nobody should paste
into a stranger's backend.

## The one rule

**These are validators first.** The verdict, with an exact line and column and
a plain-language cause, is the product. Security and cost analysis is a second
act that the visitor can filter away by severity.

This was got wrong once. The first version shipped as security scanners, and
the ask was "like a JSON validator: is this valid, what is malformed". If you
add a tool here, lead with validity.

## Layout

| File | Job |
|---|---|
| `findings.ts` | `Finding` / `Verdict` / `AnalysisResult` types, severity ordering, the card and verdict renderers, `buildExcerpt()`, markdown export |
| `workbench.ts` | Behaviour for the paste-and-check tools. Wired to `components/ToolWorkbench.astro` through `data-tool-*` attributes. `analyze` may be async |
| `generator.ts` | `mountFormGenerator`, shared by both generators, plus their per-tool wiring |
| `value-generator.ts` | `mountValueGenerator`, for tools that produce values from options rather than reading an input. Wired to `components/ValueGenerator.astro` |
| `diagram.ts` | `Diagram` types and `renderDiagram`: to-scale proportional bars for the tools whose output is really a shape. Flex boxes with percentage widths, no charting library |
| `yaml-lint.ts` | YAML parse verdict + line-based style rules + whitespace-only fixer |
| `json-lint.ts` | Hand-written strict JSON parser with positions and named mistakes |
| `hcl-lint.ts` | HCL delimiter/heredoc/string checking + a `terraform fmt` implementation |
| `hcl.ts` | Forgiving HCL2 parser producing blocks and literal attribute values |
| `kubernetes.ts` | Kubernetes object rules (deprecated APIs, pod security, RBAC, requests/limits) |
| `rbac.ts` | Resolves bindings to subjects and reports effective permissions plus the escalation paths. Different question from `kubernetes.ts`, which checks one Role in isolation |
| `netpol.ts` | NetworkPolicy resolution: policyTypes inference, the DNS trap, empty-versus-absent selectors, metadata-endpoint egress |
| `k8s-diff.ts` | Semantic diff of two manifest sets: matches objects by kind/namespace/name, lists by name, and ignores cluster-written and server-defaulted fields |
| `manifest-diff.ts` | `mountManifestDiff`, the two-pane shell for any comparison of two documents. Takes the comparison as a parameter, defaulting to `diffManifests`, so the Kafka config diff reuses it. Wired to `components/ManifestDiff.astro`, whose labels and button are props |
| `k8s-resources.ts` | Requests and limits summed across replicas, QoS classification, node fit, and the reserved-versus-burstable gap |
| `terraform.ts` | AWS / `azurerm` / `google` security and cost rules |
| `iam.ts` | IAM policy rules, shared by the IAM tool, the S3 analyzer, and Terraform heredoc policies. Exports the glob helpers the evaluator reuses |
| `iam-evaluate.ts` | Local evaluation of an authorisation decision: AWS's precedence order, condition operators, cross-account rules. Pure, and where the logic is tested |
| `policy-evaluator.ts` | `mountPolicyEvaluator`, the rendering half. Wired to `components/PolicyEvaluator.astro` |
| `s3-policy.ts` | S3 exposure assessment (read / write / list / control) and bucket-policy generation |
| `arn.ts` | ARN parsing, field validation and plain-language explanation |
| `k8s-generate.ts` | Spec → manifest YAML, plus the caveat notes shown beside it |
| `k8s-secret.ts` | Secret decoding, with recognition of what a decoded value appears to be |
| `k8s-quantity.ts` | Kubernetes quantity parsing and conversion. Exact: a sign, a bigint of digits and a decimal scale, so `1Ei` is the real byte count rather than the nearest double |
| `k8s-split.ts` | Splits a multi-document bundle textually, so comments and anchors survive, then reports duplicate objects and apply order |
| `env-configmap.ts` | dotenv parsing, credential separation, and the ConfigMap/Secret emission. Every value is quoted because both are `map[string]string` |
| `docker-run.ts` | Shell tokeniser, `docker run` flag table, and the translation to a Deployment plus Service. Names the flags with no equivalent |
| `k8s-deprecations.ts` | The API removal table through 1.32, plus the field, annotation and node-label changes that an `apiVersion` bump does not fix |
| `x509.ts` | A deliberately small ASN.1 DER reader: validity period, subject and issuer CN, subject O. No signature verification, no chain, no revocation |
| `kubeconfig.ts` | Contexts, clusters and users, with certificate expiry and RBAC groups read out of the certificates themselves |
| `spec-form.ts` | Form schema types plus the FormData and YAML helpers every generator was otherwise reimplementing. Rendered by `components/SpecForm.astro` |
| `k8s-cronjob.ts` | CronJob spec, generation and notes. The starting-deadline cliff, the UTC default and the 52 character name limit |
| `k8s-netpol-generate.ts` | NetworkPolicy generation. DNS on by default, metadata endpoint excluded, and an explicit AND/OR choice |
| `k8s-rbac-generate.ts` | Role and binding generation, checked by `rbac.ts` so an escalating verb reports its own escalation path |
| `k8s-pdb.ts` | PodDisruptionBudget generation plus `requiredAvailable`, which decides whether the budget can ever be satisfied |
| `cidr.ts` | IPv4 CIDR maths, cloud address-range rules, and overlap detection |
| `cron.ts` | Cron parsing, plain-English description and next-run calculation in UTC |
| `dockerfile.ts` | Dockerfile parsing, build stages, and the rules about what the built image does |
| `csp.ts` | Content-Security-Policy parsing and evaluation, including which directives fall back to `default-src` |
| `jwt.ts` | JWT decoding, claim inspection and the time-claim checks. Never verifies a signature |
| `hash.ts` | MD5 (bundled) plus the WebCrypto SHA family, and what each is safe for |
| `uuid.ts` | UUID v4 and v7 generation, formats, and the v7 timestamp readback |
| `compose.ts` | Compose to Kubernetes. `depends_on` does not order pod startup, a bind mount has no equivalent, and Compose `command` maps to Kubernetes `args` |
| `gateway-api.ts` | Ingress to Gateway API, and the annotation table. The value is naming the annotations that silently stop working after the migration |
| `k8s-topology.ts` | The object graph across a bundle, and the references that lead nowhere. Severity ranks by how long the failure takes to notice |
| `k8s-patch.ts` | The three `kubectl patch` algorithms plus the merge-key table, which only covers built-in kinds. An off-table path is reported, never guessed |
| `jsonpath.ts` | kubectl's JSONPath dialect, a port of `k8s.io/client-go/util/jsonpath` rather than a JSONPath engine. The bracket-key rule, the filter grammar and the Go printer are where it differs from every generic implementation |
| `kafka-properties.ts` | Java `.properties` parsing, which is what every Kafka config is. Multi-line continuations, `:` and whitespace separators, escapes, duplicate keys and the BOM. Seven Kafka tools read through this rather than each splitting on `=` |
| `kafka-config-diff.ts` | Two Kafka configs compared as configuration, not as text. `acks=-1` equals `all`, and a removed line is a fallback to a default that moved in 3.0 |
| `confluent-wire.ts` | The five bytes in front of a Schema Registry payload: magic byte, big-endian schema id, and the protobuf message-index array that moves the payload offset |
| `kafka-partitioner.ts` | murmur2 with seed `0x9747b28c` over the UTF-8 key bytes, masked and taken modulo the partition count, exactly as the Java client does. librdkafka does not, which is the finding |
| `kafka-topic-name.ts` | Topic and group name rules. The limit is 249 rather than 255, and `.` against `_` collides in metric names |
| `kafka-replication.ts` | `replication.factor`, `min.insync.replicas` and `acks` read together, which is the only way any of the three means anything |
| `kafka-producer-lint.ts` | Producer config rules. What stops the client starting, and what silently reorders or loses a record |
| `kafka-consumer-lint.ts` | Consumer config rules. The rebalance budget, and the auto-commit that gives at-most-once by accident |
| `base64.ts` | Base64 both directions, with the direction detected. UTF-8 handled properly, which is what `btoa` and `atob` get wrong |
| `timestamp.ts` | Unix timestamp conversion. The real problem is units: a bare number could be seconds, milliseconds, microseconds or nanoseconds |
| `json-tools.ts` | Generic JSON validation and formatting, over `json-lint.ts`. That parser was written for the IAM tool and is reused unchanged |
| `yaml-tools.ts` | Generic YAML validation and YAML/JSON conversion. The Kubernetes validator is this plus the Kubernetes rules |
| `cidr-plan.ts` | A VPC CIDR turned into a subnet plan. `cidr.ts` answers what is in a block; this answers what comes next |
| `cron-generate.ts` | Building a cron expression from a form. Separate from the explainer because the two are used at different moments |
| `image-ref.ts` | Image reference parsing and Docker normalisation. `myhost/app` is a Hub namespace, `myhost.com/app` is a host |
| `tls-decode.ts` | A certificate, a chain, or a whole `kubernetes.io/tls` Secret, decoded without sending any of it anywhere |
| `sa-token.ts` | ServiceAccount token decoding. A generic JWT decoder prints the claims but not the part that decides what the token can do |
| `k8s-names.ts` | The per-kind naming rules, five rules wearing one costume, plus the lower limits controllers impose |
| `k8s-qos.ts` | Which QoS class the kubelet will assign, derived from every container's requests and limits |
| `k8s-capacity.ts` | Node capacity and how many pods actually fit. Two pages, one library, both arithmetic |
| `k8s-scheduling.ts` | Selector matching and taint/toleration evaluation: the two "why did nothing happen" questions |
| `k8s-service.ts` | Does this Service reach any pods? A selector matching nothing is accepted and has no endpoints |
| `k8s-timing.ts` | Probe, rollout and shutdown timing, which is arithmetic across five fields and mixed units |
| `reference.ts` | Behaviour for the reference pages: pod exit codes, CrashLoopBackOff, pod status |
| `tool-search.ts` | Find a tool by typing. Currently unreachable: see the open decision in HANDOFF.md |
| `k8s-workload-generate.ts` | Deployment and StatefulSet generators. One file because they share the pod template |
| `k8s-service-generate.ts` | Service generator. Six lines that decide whether traffic arrives at all |
| `k8s-ingress-generate.ts` | Ingress generator. Most of the behaviour lives outside the spec, in the IngressClass and the controller |
| `k8s-hpa.ts` | HPA generator. A dozen lines, most of them a percentage of something the object never names |
| `k8s-probe.ts` | Probe generator. Five numbers per probe, three probes per container, and the units differ per field |
| `k8s-pvc.ts` | PVC generator. Almost everything that decides whether it works lives on the StorageClass |
| `k8s-quota.ts` | ResourceQuota *and* LimitRange generator, because shipping one without the other is the failure it prevents |
| `k8s-security-context.ts` | securityContext generation, which is two different objects that look like one |
| `image-pull-secret.ts` | imagePullSecret generator. Small, and every part of it fails silently when wrong |
| `argocd-app.ts` | Argo CD Application generator. Four of its defaults are the opposite of what people assume |
| `flux-helmrelease.ts` | Flux HelmRelease generator. Emits two objects, because a HelmRelease without a source does nothing |
| `helm-chart.ts` | Helm chart scaffold generator. A chart is a directory, so it emits one document with a header per file |
| `cert-manager.ts` | cert-manager Certificate generator. Fifteen lines, and none of the ways it fails are visible in them |

`data/tools.ts` is the registry. It feeds the hub page, the nav dropdown, the
sitemap and the related-tools strip, so **adding a tool is one registry entry
plus one page file**.

Tools are grouped **by platform** (Kubernetes / Terraform / AWS / Networking &
scheduling / Cost & compliance), not by what they do. Grouping by verb was tried and reverted: it
put the Kubernetes validator and the Kubernetes generator in different sections
of the menu, and someone holding a Kubernetes problem expects to find both in
one place. Pick the category by what the visitor is holding, not by what the
tool does to it.

## The bar for a new tool

Every tool here is written the way a senior engineer would write it for their
own use: assume the visitor knows their job, and earn their trust by being
right about the details they already know are hard. Concretely, before a tool
ships:

1. **Answer the question they arrived with, first and in one line.** The verdict
   is the product. Analysis is the second act.
2. **Solve the failure mode, not the happy path.** Anyone can print a base64
   string. The tool is worth a page because it handles UTF-8, because it names
   the trailing newline that makes two hashes disagree, because it knows a JWT
   from a plain blob. Find the thing that bites people and handle it explicitly.
3. **Say what the tool cannot see.** No signature verification without a JWKS,
   no account state from a config file, no schema validation without the
   cluster version. State the limit in the output rather than letting a green
   verdict imply more than was checked.
4. **Never invent a finding.** If a value is behind a variable, an interpolation
   or a module input, stay silent. A false positive on a public tool costs more
   trust than ten true ones earn.
5. **Point at the better tool when there is one.** "Use kubeconform for full
   schema validation" builds more credibility than pretending to cover it.
6. **Get the cryptography and the arithmetic actually right.** Rejection
   sampling, not modulo. `crypto.getRandomValues`, not `Math.random`. Verify
   against published test vectors, and against the boundary cases: empty
   input, block boundaries, the value one past the end.
7. **Verify before claiming.** Write the scratch harness, assert the edge cases,
   read the numbers. "Should work" is not a result. If a check fails, find out
   whether the code or the test is wrong before changing either.
8. **Explain the why in the code.** Every non-obvious decision gets a comment
   saying what was rejected and what it cost. The reader six months from now is
   the user of this codebase.
9. **Match the house style.** Same contracts, same file layout, same voice in
   the copy: plain, specific, no marketing adjectives, no exclamation marks.
10. **No em dashes, anywhere.** Not in page copy, not in code comments, not in
    the docs. Use a comma before a conjunction or a relative clause, and a
    colon before an appositive or an elaboration. Two spaced hyphens are not a
    substitute either. This applies to `&mdash;` as well as the character.

    If you ever bulk-remove them again, match the dash and the word after it
    and nothing more. A previous attempt used a sentence-level regex to avoid
    double colons, which had no idea what was code and rewrote
    `(path: string): boolean` into `(path: string), boolean` across 45 files.
    Recovering needed `git checkout`.

## Contracts worth knowing

**`analyze(input) => AnalysisResult`.** Every paste-and-check tool exposes one
function of this shape and `mountWorkbench()` does the rest. It must **return**
a failing verdict rather than throw: a thrown error is treated as a bug on our
side and says so. `AnalysisResult` carries `verdict`, `findings`, and an
optional `formatted` source that renders as a copyable panel with a "Use this"
button.

**Rules only fire on literal values.** In Terraform, anything behind a
variable, local, module input or interpolation is reported by the parser as
unknown and the rule stays silent. A public tool that invents findings about
infrastructure it cannot see is worse than one that says less.

**Resource policies skip the scope rules.** `sts:AssumeRole` with no `Resource`
is simply what a trust policy looks like, so the "unscoped Resource" family is
suppressed when a statement carries a `Principal`. Getting this wrong produced
four confident false positives on a perfectly ordinary trust policy.

**Never `innerHTML` anything user-derived.** The input is attacker-controlled by
definition. Everything goes through `textContent` / `createElement`.

**Tailwind classes in `.ts` files are scanned.** Tailwind v4 automatic content
detection picks up the class strings in `findings.ts` and `workbench.ts`, so
severity colours work. Verified in the built CSS; if you add a colour, check it
lands rather than assuming.

## Why some wheels are reinvented

- **`json-lint.ts` instead of `JSON.parse`.** Its messages are not a stable
  interface: Node 22 dropped the character offset from several of them, V8
  words the same fault differently across versions, and none of them ever say
  "trailing comma". For a tool whose whole job is naming the broken line, that
  is not good enough.
- **Line-based YAML lint instead of dumping the parse tree.** The style rules
  run *independently of parsing*, so a file that fails to parse still reports
  the tab on line 12, which is exactly when you want to hear it. The fixer is
  whitespace-only for the same reason a round-trip through `dump()` was
  rejected: it would silently delete every comment.
- **Hand-rolled `terraform fmt`.** Indentation and `=` alignment within runs of
  consecutive arguments *at the same depth*. Verified idempotent, and verified
  to leave already-formatted files untouched.

## Generators check themselves

Both generators run their output back through the matching analyzer on every
form change, and report the result in a strip under the output. `generator.ts`
holds the shared plumbing (`mountFormGenerator`); each generator supplies only
`readSpec`, `generate`, `notes`, `validate` and `filename`.

This is deliberate and worth keeping. It turns "our defaults are good" into a
claim checked in front of the visitor, and it means a generator and its
analyzer cannot drift: a new rule the generator trips shows up on our own page
first. Choose public-read in the S3 generator and it reports the bucket as
public, immediately, on our own page.

### Kubernetes

Its defaults are the ones the validator would otherwise flag. Two details stop
it emitting something correct-but-broken:

- a read-only root filesystem gets an `emptyDir` at `/tmp`, or the container
  dies on its first temp file;
- `spec.replicas` is omitted whenever an HPA is generated, because setting both
  makes them fight on every apply.

Secret-backed env vars emit a `secretKeyRef` and **no Secret object**.
Generating one would write the value into a manifest, which is the exact thing
`K8S_SECRET_IN_MANIFEST` exists to flag.

### S3 bucket policies

`s3-policy.ts` holds both halves. The analyzer answers **"is this bucket
public"** before anything else, assessing read, write, list and policy-control
separately, because public read and public list are a different problem
together than either is alone. The general IAM rules run underneath, so a
bucket policy also gets wildcard grading and ARN-shape checks for free.

Two judgement calls encoded there:

- `NARROWING_KEYS` decides which conditions actually constrain a wildcard
  principal. `aws:SourceIp` is **not** in it: an IP condition does not apply
  when a request arrives over a VPC endpoint, so it is not a boundary.
- The CloudFront service principal without an `aws:SourceArn` condition is a
  finding, not a normal pattern. Without it, any distribution in any AWS
  account can read the bucket, and the policy looks entirely reasonable in
  review. The generator warns about the same case rather than quietly emitting
  the weaker policy.

## Judgement calls worth not re-litigating

- **CIDR nesting is `info`, not a warning.** A subnet inside its VPC is the
  normal case, and the most common thing anyone pastes is exactly that. A
  *partial* overlap stays high, because it is never intentional and can never
  be fixed without rebuilding a network.
- **Cron works in UTC.** That is what a Kubernetes CronJob does without
  `spec.timeZone`, and it is the single most common reason a job runs at the
  wrong hour. Local time is shown next to it so the difference is visible
  rather than assumed.
- **The Secret decoder does not encode.** Encoding a value to paste into a
  manifest is the workflow worth breaking rather than smoothing. Same reason
  the Kubernetes generator emits a `secretKeyRef` and no `Secret`.
- **The CIDR calculator is IPv4 only** and says so. IPv6 subnetting in the
  cloud asks different questions (fixed /56 and /64 allocations, no scarcity,
  no NAT), so half-supporting it would be worse than not supporting it.
- **The JWT decoder never verifies a signature.** Doing it properly needs the
  issuer's JWKS over the network, which this site does not do. Verifying
  against a key the visitor pastes in is possible and was rejected: it would
  print "signature valid" for a question nobody asked, and the reassurance is
  worse than the gap. Every successful decode carries an `info` finding saying
  the signature was not checked.
- **The hash tool does not trim its input.** A trailing newline changes every
  digest and is the single most common reason a hash here disagrees with
  `sha256sum`. Trimming would hide exactly the thing the visitor needs to see,
  so the input is hashed as pasted and the note says which case they are in.
- **Not every tool gets an explainer, on purpose.** `ToolExplainer` answers
  "what is this thing" for a visitor who arrived from that search. Seventy-six of
  the seventy-nine live tools have one. Three deliberately do not: the cron
  generator, the S3 policy generator and the YAML/JSON converter, each of which
  would restate its sibling analyzer's explainer. Restating an explanation on a second page is padding,
  it splits the ranking between two pages that answer the same query, and it is
  the kind of filler this site exists to be an alternative to. The sibling tool
  is already linked from the related-tools strip.
- **The workbench has two layouts, chosen per tool.** `ToolWorkbench` takes
  `layout="stacked"` (default) or `layout="split"`. Stacked gives the editor the
  full width, which is right when the input is a file. Split puts the input and
  the results side by side, for tools whose input is a few short lines: the
  CIDR calculator uses it, and the cron explainer, ARN decoder and timestamp
  converter are the other candidates. Split also suppresses the scroll-to-results,
  since they are already next to the input, and shows a placeholder panel so the
  second column is not empty before the first run.
- **Two CIDR blocks can never partly overlap.** Both are aligned to a power of
  two, so any two are either disjoint or one sits wholly inside the other. This
  means `CIDR_OVERLAP` in `cidr.ts` is unreachable and only `CIDR_NESTED` ever
  fires: verified by probing 4,232 prefix and offset combinations. The
  calculator's diagram says so outright rather than implying it checks for
  something that cannot happen. The dead branch has been left in place; removing
  it is a separate call.
- **Quantities are exact, and that needed a decimal type.** `1Ei` is 2^60,
  which is past the point where a double holds integers exactly, so a
  converter built on `Number` is wrong at the top of the range and looks right
  everywhere anyone would test it. `k8s-quantity.ts` carries a sign, a bigint
  of digits and a decimal scale; every conversion is a multiply or divide by a
  power of two or ten, and both are lossless in that representation
  (`x / 2^n === x * 5^n / 10^n`). Rounded display values are prefixed with `~`
  so a shortened value is never mistaken for an exact one.
- **The splitter splits text, not parse trees.** Load-and-dump is one line and
  destroys every comment, expands every anchor and rewrites the quoting. The
  split is textual and the parser runs only to read each object's identity and
  to cross-check the document count. When the two disagree the disagreement is
  reported rather than resolved, because "unambiguous in valid YAML" stops
  being a guarantee the moment the input is not valid.
- **The .env converter emits `stringData`, not base64 `data`.** This sits next
  to the decision that the Secret decoder does not encode, and it is the same
  reasoning applied to a tool that has to emit something: base64 would read as
  protection while being none, so the output is plainly what it is. The
  accompanying finding says the file is as sensitive as the `.env` that went
  in and names Sealed Secrets, ESO and SOPS.
- **Every ConfigMap and Secret value is quoted, with no exceptions.** Both are
  `map[string]string`, so an unquoted `8080` or `true` is rejected by the API
  server with a Go unmarshalling error that never names the key. Deciding
  case by case which values "look like strings already" is how that error gets
  shipped; quoting all of them removes the class.
- **The docker run converter lives under Docker, not Kubernetes.** The rule is
  to categorise by what the visitor is holding, and they are holding a docker
  run command. It also gives the thin Docker category a second tool.
- **Trailing words on a `docker run` are `args`, never `command`.** They
  replace the image's CMD and are still passed to its ENTRYPOINT, so `args` is
  the faithful mapping. `command` overrides ENTRYPOINT and discarding it is
  how a working image starts exiting immediately. Most converters for this get
  it backwards.
- **`-m 512m` is converted, not copied.** Docker's `m` is mebibytes and
  Kubernetes' `m` is milli. This is the one translation error that is accepted
  at every layer and only surfaces as an OOMKill, so it is a critical finding
  as well as a conversion.
- **`x509.ts` returns null rather than a best guess.** A wrong expiry date is
  worse than no expiry date, so a malformed certificate is refused outright:
  indefinite-length BER encoding, a truncated buffer, a length header needing
  more than four bytes. Two details are where naive parsers go wrong, and both
  are asserted in the harness. UTCTime carries a two-digit year and RFC 5280
  pins 50 and above to 19xx, so a 2049 expiry read the other way lands in
  1949. And a certificate valid past 2049 is encoded as GeneralizedTime
  instead, which a UTCTime-only parser reads as garbage or as a date 100 years
  out. The harness generates certificates with OpenSSL and compares against
  Node's own `X509Certificate`, rather than against dates written by hand.
- **A kubeconfig stores base64 of the PEM *file*, not of the DER.** Decoding
  `certificate-authority-data` once gives back PEM text. `pemToDer` detects
  that and unwraps once; without it every real kubeconfig certificate reports
  as unreadable, which is what the first harness run did.
- **The deprecation checker separates "broken now" from "breaks later".** A
  removed API on the target version is a failed deploy today and is critical;
  the same object against an earlier target is planned work and is high. Same
  finding, different severity, because merging them buries the urgent one.
  The table also carries the *field* changes, since an `apiVersion` bump that
  leaves an Ingress without `pathType` produces a manifest that is rejected
  after the migration rather than before it.
- **No standalone Secret encoder, decided rather than deferred.** It
  contradicts the decoder's stance, `kubectl create secret --dry-run=client`
  already does it honestly, and the reasoning is written up in HANDOFF.md
  under "Decisions taken" so it is not reopened by someone noticing the gap.
- **`generate()` takes a string, so it must never emit unparseable YAML.**
  Several generators interpolated a `<select>`-derived value straight into the
  output on the reasoning that a select can only submit one of its own
  options. That is true in a browser and it is not the contract: `generate()`
  is a pure function whose spec fields are typed `string`, and a fuzz over
  every field in every schema found five places where a value containing `: `
  or a leading `*` produced YAML that `js-yaml` refused. None were reachable
  by a visitor, so none were live bugs; all five are now through
  `yamlScalar()`, which is what that helper exists for. The lesson worth
  keeping is the test, not the fix: **drive each generator from its own
  exported schema and fuzz every field**, because that also catches a schema
  and a `readSpec` that have drifted apart.
- **A tool gets a diagram when its answer is a *shape*, and not otherwise.**
  This is the rule `diagram.ts` was written to, now stated as a rule because
  it kept being rediscovered. The test is whether the visitor would otherwise
  have to do arithmetic to see the answer: the subnet planner (is the space
  contiguous, how much is free), the CIDR calculator (does this overlap), the
  PDB generator (how much of the workload is pinned), the Deployment
  generator (where the capacity floor sits during a rollout). All four are
  spatial facts that a table states and a bar shows.

  It is **not** a decoration to add everywhere. A Service, a StatefulSet, an
  RBAC role and a NetworkPolicy have no proportion in their output, and a bar
  drawn for them would be chart-junk competing with the YAML for attention.
  Both generator surfaces now carry a `[data-generator-diagram]` host and
  `renderDiagram` hides it when the generator returns `null`, so opting out is
  the default and costs nothing.

  Two things to keep right when adding one. Filter zero-size segments out, or
  the bar renders empty labelled blocks. And clamp against the total: a PDB
  budget larger than the replica count would otherwise produce a negative
  segment, which is asserted in the harness.
- **Generator forms are a schema, not markup, from the fifth one onward.**
  `ToolGenerator.astro` is 296 lines of hand-written form and the cron and S3
  forms are the same file with different fields. That is tolerable for four
  and wrong for twenty: it is ~250 lines of near-identical HTML per tool, and
  every accessibility or styling fix has to land in each copy. `SpecForm.astro`
  renders a `SpecSection[]` and emits exactly the contract `mountFormGenerator`
  already expects (`[data-generator-form]`, named inputs, `[data-field]`
  wrappers, and the output panel hooks), so **the engine did not change at
  all**. The four hand-written forms are deliberately left alone: rewriting
  four working pages to prove a point is risk with no return.
- **A dedicated generator has to earn its page.** The combined YAML generator
  already emits Deployments, Services, Ingresses, PVCs, HPAs and PDBs, so a
  separate page is only worth it when there is kind-specific knowledge that
  would bloat the shared form. CronJob earns it on the starting-deadline cliff
  and the 52 character name limit; PDB earns it on being able to tell you the
  budget is unsatisfiable; RBAC and NetworkPolicy earn it by self-checking
  against analyzers that already exist. A generator that is only the shared
  form with fields hidden is a thin page, not a tool.
- **The three self-checking generators are the point of the rule.** RBAC runs
  its output through `rbac.ts`, NetworkPolicy through `netpol.ts`, CronJob
  through `analyzeKubernetes` plus `analyzeCron` for the schedule. Pick
  `escalate` in the RBAC form and the escalation path is reported on our own
  page. That is "generators check themselves" doing real work rather than
  being a slogan.
- **The PDB generator counts a deadlock as a finding** even though the object
  is perfectly valid. `minAvailable` equal to the replica count parses,
  applies and passes every validator, and makes `kubectl drain` retry forever.
  The validation strip would otherwise show a green tick on the exact failure
  the page exists to catch, so `requiredAvailable()` feeds the count directly.
- **Value generators do not check themselves** the way the form generators do.
  There is nothing to check: a UUID is well-formed by construction. What they
  show instead is the maths, which for the UUID generator is the decoded
  timestamp inside a v7. This applied to the password generator too, and that
  tool was removed after shipping: TOOLS-ROADMAP.md records why.

## Testing

There is no test runner in this package. The way these were verified, and the
way to verify a change:

```bash
# write a harness importing the analyzers, then:
npx esbuild src/lib/tools/__check.ts --bundle --platform=node --format=esm \
  --define:import.meta.env='{}' --outfile="$TEMP/check.mjs" && node "$TEMP/check.mjs"
```

**This is a Windows project, so the output goes to `$TEMP`, not `/tmp`.** This
command said `/tmp` for a long time and simply did not run here. Under
PowerShell the same variable is `$env:TEMP`.

`esm` and the `--define` are both required. Importing any *value* from
`findings.ts`: `buildExcerpt`, for instance: pulls in `src/consts.ts`, which
reads `import.meta.env`. Under `cjs` that is empty and the harness throws at
import time, before any check runs. A harness that only imports *types* from
`findings.ts` gets away with `cjs`, which is why this is easy to trip over
after several tools have worked fine.

What to assert, because each of these caught a real bug:

1. **A hardened / already-clean input produces zero findings and no offer to
   reformat.** This is the false-positive gate.
2. **The formatter is idempotent**: running it on its own output changes
   nothing.
3. **Every generator option combination produces valid, parse-clean YAML.**
4. **Error paths report a line and column**, not a bare message.

Delete the harness afterwards; it is not part of the build.

**That rule is under review, and five `__check-*.ts` files are committed against
it.** It is recorded as an open decision in HANDOFF.md and has deliberately not
been rewritten, because changing a written rule is the owner's call. The reason
it is being questioned is in this file: the x509 coverage described above went
missing because somebody followed this instruction, and the parser it covered
was correct at the time, so nothing failed and nobody noticed for weeks.

What exists today, and none of these are scratch:

| Harness | Covers |
|---|---|
| `__check.ts` | The original four assertions, plus selectors and taints |
| `__check-names.ts` | Per-kind name rules, derived controller limits, `generateName` |
| `__check-capacity.ts` | Both capacity calculators, driven from their own schemas |
| `__check-contract.ts` | Every analyzer returns a verdict rather than throwing |
| `__check-x509.ts` | The certificate century traps, against OpenSSL and Node |
| `__check-compose.ts` | The command/args inversion, the `512m` unit trap, and that no credential reaches the YAML |
| `__check-gateway-api.ts` | pathType mapping, the annotations with no equivalent, and one Gateway per IngressClass |
| `__check-topology.ts` | The edges of a healthy bundle, and each dangling reference under its own id |
| `__check-patch.ts` | The strategic-versus-merge contrast on one patch, JSON Pointer escaping, atomic refusals |
| `__check-jsonpath.ts` | The kubernetes.io worked examples, the dialect traps, and every malformed expression returning a verdict |
| `__check-kafka-properties.ts` | The continuation, separator, escape, duplicate and BOM cases a `split("=")` gets wrong |
| `__check-kafka-config-diff.ts` | The equivalences a text diff reports as changes, and the removal it cannot see |
| `__check-confluent-wire.ts` | Big-endian versus little-endian, the message-index offsets, and refusing a non-zero magic byte |
| `__check-partitioner.ts` | Kafka's own murmur2 vectors, plus a BigInt oracle for the tail lengths those vectors never reach |
| `__check-kafka-topic-name.ts` | Both sides of the 249 boundary, the collision pair, and no invented corrections |
| `__check-kafka-replication.ts` | The exact tolerance number for every acks and ISR combination |
| `__check-kafka-producer-lint.ts` | The startup failures, the ambiguous absent `acks`, and no credential in the output |
| `__check-kafka-consumer-lint.ts` | The heartbeat ratio boundary, the poll budget, and the cooperative-sticky upgrade |

A scratch harness written to chase one bug should still be deleted. The
distinction being drawn, if the decision goes that way, is between a harness
that answered a question and one that pins an answer somebody could break.

## Deliberately absent

- **No sample or demo inputs.** An earlier revision had a row of them, then a
  grouped dropdown. Both were cut: a tool whose whole promise is "paste your
  file" should not open with a menu of somebody else's files.
- **No email gate, no account, no gated export.** Top of funnel, not a form.
- **No full Kubernetes OpenAPI validation.** It would mean shipping megabytes
  of schema and being wrong about which cluster version the visitor runs.
  `kubeconform` is the right tool for that and the FAQ says so.
- **No `terraform validate` equivalent.** That needs provider schemas and an
  initialised working directory. The FAQ is explicit that these are different
  questions and you want both.
