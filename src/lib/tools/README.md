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
| `manifest-diff.ts` | `mountManifestDiff`, the two-pane shell. Wired to `components/ManifestDiff.astro` |
| `k8s-resources.ts` | Requests and limits summed across replicas, QoS classification, node fit, and the reserved-versus-burstable gap |
| `terraform.ts` | AWS / `azurerm` / `google` security and cost rules |
| `iam.ts` | IAM policy rules, shared by the IAM tool, the S3 analyzer, and Terraform heredoc policies. Exports the glob helpers the evaluator reuses |
| `iam-evaluate.ts` | Local evaluation of an authorisation decision: AWS's precedence order, condition operators, cross-account rules. Pure, and where the logic is tested |
| `policy-evaluator.ts` | `mountPolicyEvaluator`, the rendering half. Wired to `components/PolicyEvaluator.astro` |
| `s3-policy.ts` | S3 exposure assessment (read / write / list / control) and bucket-policy generation |
| `arn.ts` | ARN parsing, field validation and plain-language explanation |
| `k8s-generate.ts` | Spec → manifest YAML, plus the caveat notes shown beside it |
| `k8s-secret.ts` | Secret decoding, with recognition of what a decoded value appears to be |
| `cidr.ts` | IPv4 CIDR maths, cloud address-range rules, and overlap detection |
| `cron.ts` | Cron parsing, plain-English description and next-run calculation in UTC |
| `dockerfile.ts` | Dockerfile parsing, build stages, and the rules about what the built image does |
| `csp.ts` | Content-Security-Policy parsing and evaluation, including which directives fall back to `default-src` |
| `jwt.ts` | JWT decoding, claim inspection and the time-claim checks. Never verifies a signature |
| `hash.ts` | MD5 (bundled) plus the WebCrypto SHA family, and what each is safe for |
| `uuid.ts` | UUID v4 and v7 generation, formats, and the v7 timestamp readback |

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
   against published test vectors, and against the boundary cases — empty
   input, block boundaries, the value one past the end.
7. **Verify before claiming.** Write the scratch harness, assert the edge cases,
   read the numbers. "Should work" is not a result. If a check fails, find out
   whether the code or the test is wrong before changing either.
8. **Explain the why in the code.** Every non-obvious decision gets a comment
   saying what was rejected and what it cost. The reader six months from now is
   the user of this codebase.
9. **Match the house style.** Same contracts, same file layout, same voice in
   the copy: plain, specific, no marketing adjectives, no exclamation marks.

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
- **The password symbol set excludes `'`, `"`, `` ` `` and `\`.** They are what
  break a password once it reaches a connection string, a YAML value or a shell
  script, and they are worth about a third of a bit per character. One extra
  character repays that several times over.
- **Not every tool gets an explainer, on purpose.** `ToolExplainer` answers
  "what is this thing" for a visitor who arrived from that search. Seventeen of
  the twenty-one tools have one. Four deliberately do not: the cron generator,
  the S3 policy generator and the YAML/JSON converter would restate their
  sibling analyzer's explainer, and the password generator's four coverage
  cards already are one. Restating an explanation on a second page is padding,
  it splits the ranking between two pages that answer the same query, and it is
  the kind of filler this site exists to be an alternative to. The sibling tool
  is already linked from the related-tools strip.
- **The workbench has two layouts, chosen per tool.** `ToolWorkbench` takes
  `layout="stacked"` (default) or `layout="split"`. Stacked gives the editor the
  full width, which is right when the input is a file. Split puts the input and
  the results side by side, for tools whose input is a few short lines — the
  CIDR calculator uses it, and the cron explainer, ARN decoder and timestamp
  converter are the other candidates. Split also suppresses the scroll-to-results,
  since they are already next to the input, and shows a placeholder panel so the
  second column is not empty before the first run.
- **Two CIDR blocks can never partly overlap.** Both are aligned to a power of
  two, so any two are either disjoint or one sits wholly inside the other. This
  means `CIDR_OVERLAP` in `cidr.ts` is unreachable and only `CIDR_NESTED` ever
  fires — verified by probing 4,232 prefix and offset combinations. The
  calculator's diagram says so outright rather than implying it checks for
  something that cannot happen. The dead branch has been left in place; removing
  it is a separate call.
- **Value generators do not check themselves** the way the form generators do.
  There is nothing to check: a UUID is well-formed by construction, and a
  password has no validator. What they show instead is the maths — the entropy
  and the search time for passwords, the decoded timestamp for v7 UUIDs.

## Testing

There is no test runner in this package. The way these were verified, and the
way to verify a change:

```bash
# write a scratch harness importing the analyzers, then:
npx esbuild src/lib/tools/__check.ts --bundle --platform=node --format=esm \
  --define:import.meta.env='{}' --outfile=/tmp/check.mjs && node /tmp/check.mjs
```

`esm` and the `--define` are both required. Importing any *value* from
`findings.ts` — `buildExcerpt`, for instance — pulls in `src/consts.ts`, which
reads `import.meta.env`. Under `cjs` that is empty and the harness throws at
import time, before any check runs. A harness that only imports *types* from
`findings.ts` gets away with `cjs`, which is why this is easy to trip over
after several tools have worked fine.

What to assert, because each of these caught a real bug:

1. **A hardened / already-clean input produces zero findings and no offer to
   reformat.** This is the false-positive gate.
2. **The formatter is idempotent** — running it on its own output changes
   nothing.
3. **Every generator option combination produces valid, parse-clean YAML.**
4. **Error paths report a line and column**, not a bare message.

Delete the harness afterwards; it is not part of the build.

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
