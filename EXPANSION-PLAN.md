# Expansion plan

Getting from 223 tools to roughly 40 per category across Terraform, Docker,
AWS, GCP, Azure, OCI, Cryptography, Encode & decode and Data formats.

Written 2026-07-30. This is a plan, not a roadmap file: the roadmap files
(`DOCKER.md`, `TERRAFORM.md`, and so on) are **generated** and measured. Never
hand-edit those.

---

## What already exists, before planning anything new

`node scripts/roadmap-status.mjs`, measured today:

| Roadmap | Done | Ready to build | Total |
|---|---:|---:|---:|
| Kafka | 73 | 6 | 85 |
| Kubernetes | 55 | 2 | 58 |
| Redis | 53 | 29 | 82 |
| **Docker** | **3** | **80** | 84 |
| **Terraform** | **0** | **72** | 74 |

**Docker and Terraform are already planned past 40 each.** They do not need a
list, they need building. That is 152 tools of already-specified work sitting
untouched, which is the single most important fact for sequencing this.

Redis's 29 remaining include **13 reference pages that must not be built**, per
`CONTENT-MAINTENANCE.md`. Real remainder is about 16.

---

## The three filters, applied before anything reaches a list

Most "top 40 tools" lists collapse under these, which is why the list has to be
built after the filters rather than before.

### 1. Client-side or it does not ship

The invariant in `src/lib/tools/README.md`: nothing calls our own server, ever.
So a tool only exists if the answer is computable from what the visitor pastes.

**Ships:** parse, validate, convert, calculate, generate, decode, compare,
lint. Anything where the input contains the answer.

**Does not ship:** "is this bucket public *right now*", "list my instances",
"check this IAM role exists", "what does this cost in eu-west-1 today". Those
need credentials or a live API, and the answer is no.

This filter removes roughly a third of what a naive keyword list produces, and
it removes it hardest from the cloud provider categories, where the popular
searches are account-inspection tasks.

### 2. Not a reference page

`CONTENT-MAINTENANCE.md`: keep what solves something, not an information page
about error codes, exceptions or API references. Eleven were deleted on
2026-07-29 and 13 more are on the Redis roadmap specifically not being built.

This removes most "X cheat sheet", "list of Y codes", "Z reference" ideas, which
is a large share of high-volume search terms. Losing them is the decision that
was already taken.

### 3. Shared foundation, or the batch is not worth doing

Kafka reached 73 tools because **27 of them came from 5 modules**. The
economics of a batch are set by how much the tools share:

| Pattern | Cost per tool |
|---|---|
| 10 tools over 1 parser | Low. The parser is the work; each tool is a view |
| 5 tools over 2 modules | Moderate |
| 10 unrelated one-off tools | High, and each needs its own harness |

**Plan batches around a shared parser or dataset, not around a keyword list.**
A batch that does not share anything is ten separate projects.

---

## Sequencing

Ordered by cost per tool and by how much it strengthens the existing topical
signal, not by search volume alone.

### Phase 1: finish what is planned (about 96 tools)

Nothing new to design. The roadmaps exist and are measured.

1. **Terraform, 72 ready.** Zero built today, which is the largest gap on the
   site. Strong shared foundation available: one HCL parser serves validators,
   formatters, linters, converters and cost tools. Highest tools-per-unit-effort
   on the board.
2. **Docker, 80 ready.** 3 built. Shares a Dockerfile parser and a Compose
   parser; the existing `docker-compose-to-kubernetes` and Dockerfile linter
   already prove both.
3. **Redis, 16 real ones remaining.** Modules exist already.

**Decided 2026-07-30: Terraform first, 12 to 15 tools over one HCL parser.**

### The first batch, concretely

Drawn from `TERRAFORM.md`, filtered and grouped so the shared foundation does
the work. Two modules, roughly, not fifteen.

**`hcl-parse.ts`, the foundation.** `terraform-scanner` already parses enough
HCL to validate and format, so this is an extraction and a deepening rather than
a new parser. Everything below reads through it.

| Tool | What it is a view of |
|---|---|
| `hcl-to-json-converter` | The parse tree, serialised |
| `terraform-linter` | The parse tree, with rules |
| `terraform-naming-convention-validator` | Resource and variable names |
| `terraform-module-source-validator` | `source` argument forms, including the registry, git and local shapes that fail differently |
| `terraform-backend-config-decoder` | The `backend` block, and the partial-config trap |
| `terraform-lock-file-viewer` | `.terraform.lock.hcl`, which is HCL and is not a config |

**`hcl-expr.ts`, an expression evaluator.** Bigger job, and it unlocks the most
interesting tools on the roadmap, the ones nothing else offers client-side.

| Tool | What it evaluates |
|---|---|
| `terraform-interpolation-tester` | `${...}` against supplied variables |
| `terraform-for-expression-tester` | `for` expressions, the hardest thing to get right by eye |
| `terraform-function-tester` | The built-in function set |
| `terraform-cidrsubnet-calculator` | `cidrsubnet`, `cidrhost`, `cidrnetmask` exactly |

**Generators, which need neither.** Cheap, and they round the batch out.

| Tool | Note |
|---|---|
| `terraform-moved-block-generator` | Paired with a real explanation of state moves |
| `terraform-import-block-generator` | The 1.5+ declarative form, not the CLI command |
| `terraform-dynamic-block-generator` | The block people most often write wrong |

**Explicitly excluded from this batch**, per filter 2: `terraform-cli-cheat-sheet`,
`terraform-error-reference`, `terraform-function-reference`,
`terraform-meta-arguments-reference`, `terraform-count-vs-foreach`,
`terraform-moved-block-guide`. All reference pages. They are on the roadmap
because the roadmap's planned list is hand-maintained; the
`CONTENT-MAINTENANCE.md` rule outranks it.

**Also check before starting:** `terraform-scanner` already exists and covers
validation and `terraform fmt`. `hcl-validator` on the roadmap may be a
duplicate of it, and that is a consolidation decision rather than a build.

### Phase 2: deepen the categories that are already thin (about 60)

These strengthen an existing category rather than opening a new front.

4. **Cryptography (2 today).** Genuinely good client-side fit: hashing, HMAC,
   key format conversion, certificate and CSR decoding, JWT signing inspection,
   password hash identification, cipher suite analysis. The Web Crypto API does
   the real work, so no dependency.
5. **Encode & decode (3 today).** Base64 variants, URL, HTML entities, quoted
   printable, punycode, hex, binary, ASCII85, JWT, JWS, protobuf wire, msgpack,
   CBOR, varint, character escapes. Mechanically simple, individually small, and
   the natural home for a shared codec module.
6. **Data formats (3 today).** JSON, YAML, TOML, XML, CSV, INI, HCL, Properties,
   NDJSON, and the conversions between them. One conversion matrix is most of
   the work.

Realistically these three reach **20 to 25 each** with genuine tools before the
ideas become reference pages. Forty each is achievable only by padding.

### Phase 3: AWS deepening (about 25)

7. **AWS (5 today).** After filter 1 removes account inspection, what survives
   is document analysis: IAM policies, SCPs, trust policies, S3 policies, KMS
   key policies, bucket lifecycle rules, CloudFormation and SAM templates, ARNs,
   Cost and Usage Report columns, ECS task definitions, VPC CIDR planning.

The IAM Policy Evaluator, described in HANDOFF as the strongest tool on the
site, shows the shape. Realistic ceiling around **25 to 30**.

### Phase 4: multi-cloud, and the decision it needs first

8. **GCP, Azure, OCI.** Three new categories.

This is the phase to think hardest about, because it is the biggest bet:

- **For:** genuine multi-cloud demand, and the same document-analysis shape
  works. Azure ARM and Bicep templates, GCP org policies and IAM bindings,
  Terraform providers for all three.
- **Against:** roughly 60 to 90 tools of work to reach parity, in categories
  where the site currently has zero authority, while Terraform sits at zero of
  72 with a ready-made list. It also widens the topical footprint at the moment
  Google is forming its picture of the site.
- **OCI specifically:** materially lower search demand than the other two.
  Worth confirming there is real intent before committing 30 tools to it.

**Recommendation:** hold Phase 4 until Terraform and Docker are substantially
built. Multi-cloud is more defensible from a position of depth than as a
fourth simultaneous front. If it does go ahead, do **Azure first** on ARM and
Bicep, which is the largest genuinely tool-shaped surface of the three.

---

## Throughput, honestly

Measured against the 2026-07-30 session, which shipped 17 tools with modules,
harnesses, pages, examples and mistakes:

- **12 to 17 tools per focused session** when they share a foundation.
- **Half that** for unrelated one-offs.

So the full ask, roughly 360 tools, is on the order of **20 to 25 sessions**.
Phases 1 to 3, about 180 tools, is **12 to 15**.

Nothing about that is a reason not to start. It is a reason to sequence by
shared foundation rather than by category, and to stop counting to 40 in
categories where 20 good tools is the honest ceiling.

---

## What a batch looks like

Unchanged from the pattern that produced Kafka and the MCP set:

1. Pick a **shared foundation** first: one parser, one dataset, one format.
2. Design 10 to 15 tools that are views over it.
3. Write the module, then the harness, then **mutation-test the harness**.
4. Pages, then examples with a verified `expectFinding`, then mistakes.
5. `npm run check`, full harness sweep, then the docs.

The order matters. Writing pages before the harness is how a green build ships a
broken analyzer.

---

## The counting question

The brief said "top 40 most used tools in each category". Two of the nine can
support that today (Docker and Terraform already have 72 to 80 planned). Three
of them, Cryptography, Encode & decode and Data formats, top out around 20 to 25
before the remaining ideas are reference pages, which are the thing this site
deleted eleven of.

**Better target: as many genuine tools as the category supports.** Kafka is 73
because Kafka has 73 real config surfaces. Identifiers is 1 because UUID
generation is one tool. Padding a category to a round number is how a tools site
turns into the thing it exists to be an alternative to.
