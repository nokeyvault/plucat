# The tool page pattern

Every tool page on this site has the same shape. This file is the contract: a
new tool follows it, and `npm run check` enforces the parts that can be
enforced mechanically.

Read this before adding a tool. It is short on purpose.

---

## Also required: SEE-STANDARDS.md

A new tool must meet the metadata rules in `SEO-STANDARDS.md` at the point it
is added. In short: description under 160 characters with the keyword in the
first clause, the platform name in the title, and the slug describing what the
page actually does. Those three are cheap at authoring time and expensive to
retrofit across 196 pages, which is the position the site is in now.

---

## The order of a tool page

```
1. Title, tagline, intro           Tool.astro + the `intro` slot
2. The tool itself                 the `tool` slot
3. Wanted a different tool?        Tool.astro, only if `seeAlso` is set
4. Examples                        ToolExamples.astro
5. Common mistakes                 ToolMistakes.astro
6. The explainer                   ToolExplainer.astro
7. What this cannot see            the LAST explainer section
8. More <category> tools           Tool.astro
9. Elsewhere on the site           Tool.astro
```

**The tool is above everything except one paragraph.** Somebody who arrived to
paste a config file should reach the textarea without scrolling past prose. Every
block added above it costs the visitor who came to use the thing.

Two corrections to this list, both made 2026-08-01:

**The support band is gone**, removed from every tool page on 2026-07-29. It sat
here as step 8 for three days after it stopped existing. Deleting that markup was
the largest single performance win on the site so far, ahead of anything achieved
by optimising markup that stayed.

**Step 3 is new, and it is the one exception to "the tool is above everything".**
It goes BELOW the tool but above Examples, and it only renders for the handful of
tools with a `seeAlso` entry in the registry. The placement is deliberate: its
whole job is to rescue somebody who landed on the wrong one of two mistakable
tools, and a rescue link below the explainer is a link they never reach. It costs
nothing to the visitor who wanted this page, because they are already past the
textarea by the time they see it.

Do not use `seeAlso` as a related-tools field. Steps 8 and 9 already do that, for
free, from the category. `seeAlso` is for pairs that are genuinely mistakable,
and each entry has to say WHY somebody would switch, because a bare link disambiguates
nothing. See "Tier 3, consolidation" in `SEO-STANDARDS.md`.

---

## 2b. Layout and the Format button

Two decisions taken on 2026-07-30, both after the owner looked at two adjacent
tools and found them inconsistent.

**Every workbench tool is `layout="split"`.** Input on the left, results on the
right, input sticky. All 152 of them; there are no `stacked` pages left. The
earlier rule chose per tool on how wide the input was, and the visible result
was that two tools in the same category looked like different products. The
cost is accepted rather than denied: a long JSON-RPC log line now wraps.

**The input textarea is `wrap="off"`**, so a long line scrolls sideways rather
than folding onto several rows. This is not a preference. Soft wrapping
destroys the line number, which is how most of these inputs are read: a
JSON-RPC log is one message per line, a validator reports "line 42, column 17",
and there is no line 42 to count to in a wrapped box. It also misaligns any
input where indentation carries meaning. It matters more since the split layout
halved the width of the box. Every output `<pre>` on the site already carries
`overflow-auto` for the same reason.

**`format="json"` or `format="yaml"` adds a Format button** that pretty-prints
the input in place. It is opt-in per page, and the test is not "does this page
accept `.json`" but **"is the input ONE document of that language"**:

| Do add it | Do not |
|---|---|
| A tool schema, a bucket policy, a manifest | A session log: many JSON documents, one per line, where reflowing destroys the framing the tool checks |
| A `values.yaml`, a kubeconfig | A `.properties` file, a PEM block, an SSE capture |
| A multi-document manifest, which survives the round trip | A template plus data: two languages in one box |
| | Names, labels or quantities one per line |

Three properties worth keeping if this is ever changed:

- It rewrites the **input**, not a separate panel, so what you run is what you
  are looking at.
- **Malformed input is left exactly as typed.** A formatter that silently
  rewrites a broken document destroys the line and column the validator is
  about to report.
- `js-yaml` is imported **on click**, not at module scope. It is a 44 kB chunk
  and a page whose button is never pressed must not ship it. The workbench
  chunk itself stayed at 8 kB.

---

## 2c. One tool, one page. And when a tool should not exist

Asked on 2026-07-30: should the small encoders share one page, since
individually they might be thin content?

**Separate pages.** Two reasons, and the second is decisive.

**They are not thin, if they are written properly.** Every one of the six
encoders has four to seven real traps: `encodeURI` against
`encodeURIComponent` and the RFC 3986 `!'()*` gap that breaks SigV4 signing;
the unterminated-entity disagreement between browsers and XML parsers, which is
a sanitiser bypass; base32's two overlapping alphabets decoding to different
bytes; the shell single-quote escape that is command injection when written the
obvious way; homograph attacks in a punycode label. A page with that much to say
is not thin at 1,200 words.

**Distinct search intent.** "url encoder", "html entity decoder", "hex to
text" and "punycode converter" are four different people. The rule already
written above applies: *one page hedging between two intents ranks for neither.*
A combined page loses all four queries to win none.

### The actual test

The question to ask is not "will this page be long enough". It is:

> **Is there a trap worth naming?**

If yes, the page has content by construction, because the trap is the content.
If no, **the tool should not ship at all** rather than be padded to length or
bundled into a combined page to hide it. A bundle is where tools that failed
this test go to avoid being deleted.

Two worked examples:

| Candidate | Trap | Verdict |
|---|---|---|
| URL encoder | Two functions differing on exactly the reserved set, plus the RFC gap | Ships, own page |
| Text to binary converter | None. It is a base conversion with no failure mode | Does not ship |

### The related rule: hashing is not encoding

MD5, SHA-256 and SHA-512 belong in **Cryptography**, not Encode & decode.
Encoding is reversible; a hash is a one-way digest. Filing a hash as an encoder
teaches that it can be un-encoded, which is directly upstream of storing
passwords as MD5.

People do search "sha256 encoder", so the *query* is worth targeting. Do it in
the title and description while the content corrects the model, rather than by
moving the tool into the wrong category.

---

## 3. Examples

The single highest-value addition, and the one most tools were missing. A tool
whose input box is empty on arrival asks the visitor to go and find something to
paste, and most of them leave instead.

Examples live in `src/data/tool-examples.ts`, NOT in page frontmatter. That is
deliberate: a data file can be imported by a harness, and page frontmatter
cannot. It is what makes the rule below testable.

```ts
{
  label: "Fragmentation below 1",
  shows: "The instance is swapping, which is the worst signal in INFO",
  input: "...",
  expectFinding: "INFO-MEMORY-FRAGMENTATION-RATIO",
}
```

### Rules for an example

1. **It must produce the finding it claims.** `expectFinding` names a rule id,
   and `__check-examples.ts` runs the example through the real analyzer and
   fails if that id does not fire. Without this an example silently stops
   demonstrating anything the moment a threshold or an id changes, and nothing
   would ever notice.
2. **Short. Eight lines is the target, twenty is the ceiling.** An example that
   needs scrolling is not teaching, it is filling. Cut the input down to the
   part that produces the finding.
3. **Real, never invented.** Use output shapes a real Redis, Kafka or Docker
   actually emits. A plausible-looking sample that no real tool produces teaches
   a format that does not exist.
4. **One thing each.** Two or three examples per tool, each demonstrating a
   different failure. Not one example containing every problem at once.
5. **At least one must show a PROBLEM**, not just a valid parse. "Here is a
   config that is fine" demonstrates nothing about why the tool is worth using.

---

## 4. Common mistakes

Three to five, each written as: what people do, why it is wrong, what to do
instead. This is the site's differentiator made visible.

Most of this content already existed inside explainer prose. Promoting it to a
named block is largely presentation, not new writing: look at the explainer
sections first and pull the sharpest ones up.

```ts
{
  mistake: "Writing `maxmemory 1g` when you meant 1 GiB",
  why: "A suffix without `b` is decimal, so 1g is 1,000,000,000 bytes and 1gb is 1,073,741,824. Seven percent less than the capacity plan assumed.",
  instead: "Write `1gb`. The symptom otherwise is eviction starting earlier than expected, weeks later.",
}
```

---

## 6. What this cannot see

**Required. Every tool. No exceptions.**

The last explainer section always states the limits of the answer: what the tool
cannot know, what it does not check, and where to go for the real answer. It is
the most trust-building thing on the site and almost nobody else does it.

If a tool has no limits worth stating, the tool is probably lying about
something.

---

## Deliberately NOT on a tool page

These were considered and rejected. Do not add them back without a reason that
is not "other tool sites have them".

| Section | Why not |
|---|---|
| **About this tool** | Duplicates the tagline and the intro, one scroll apart |
| **How to use** | These tools are paste, click, read. A section explaining that is filler between the visitor and the textarea |
| **Use cases** | Becomes "useful for DevOps engineers who want to..." every time. The tagline already does this job in eight words |
| **What is YAML / who invented X** | See below |

### Encyclopedia content goes in the blog, not on the tool page

Somebody searching "Kubernetes YAML generator" already knows what YAML is.
Opening with "YAML is a human-readable data serialization format" tells the
audience this site is built for that they are in the wrong place, and makes the
page look like every other tool farm. That resemblance is the competitive risk,
not the page count.

It is also worse for search. "What is YAML" and "generate Kubernetes YAML" are
different people at different stages, and one page hedging between two intents
ranks for neither.

So: write it as its own page, `/what-is-yaml/`, and link it from every tool that
touches YAML. One explainer then serves twenty tools instead of being copied
into twenty pages that each go stale separately. See `BLOG-QUEUE.md`.

**Do not build this for rich results.** Google restricted FAQ rich results to
authoritative government and health sites in 2023 and deprecated HowTo results,
so structured data is not the reason. Humans are the reason.

---

## What is enforced

`npm run check`:

- every example has a non-empty `input` and a `shows` line
- every example with an `expectFinding` actually produces it, via
  `__check-examples.ts` running the real analyzer
- no example exceeds the line ceiling
- coverage is REPORTED, so the backfill is visible rather than assumed

Coverage is reported rather than failed, because failing it would mean ~160
existing tools break the build on the day the pattern lands. New tools are
expected to comply; the backfill is tracked below.

---

## Traps already hit, do not rediscover these

**Astro will silently not emit a `<script>`, with a green build.** It happened
twice while wiring the example loader, and in both cases every "Load this"
button was inert while `npm run build` reported success and `npm run check`
passed:

1. A `<script>` inside `ToolExamples.astro`, whose entire template is one
   `{cond && (...)}` expression. Not emitted.
2. A `<script>` in `Tool.astro` placed after `</Base>`. Not emitted either,
   because `Base.astro` renders the whole document and there is nowhere outside
   it for a script to go.

The working arrangement is that `mountToolExamples` is called from
`mountWorkbench` in `src/lib/tools/workbench.ts`. That module already ships on
every page with a workbench, because the page's own script imports it, so the
loader arrives with the tool it drives.

**If you add client behaviour to a component, verify the chunk exists in
`dist/_astro/` before believing it works.** A green build is not evidence. The
one-liner:

```bash
grep -rl "your-hook-name" dist/_astro/*.js
```

**A tool not built on ToolWorkbench will not get the example loader.** That is
now most of the generators, and it is why the examples denominator in
`npm run check` is smaller than the live tool count.

The distinction is about the INPUT, not the output. A tool whose input is a
document you paste is a `ToolWorkbench`, and takes `ToolExamples`. A tool whose
input is a fixed set of choices is a **form**, built on `SpecForm.astro` and
`mountFormGenerator`, and takes `FormScenario`s from `tool-scenarios.ts`.

**A form tool CAN have worked examples, and this file said it could not.** The
old wording was that an example on a form "would be a button that fills in fields
the visitor can already see, which teaches nothing". That reasoning is too strong,
and acting on it deleted six tools' examples on 2026-07-30.

What it missed: on a form, the lesson is almost never a VALUE, it is a
COMBINATION. "role: cache" teaches nothing on its own. "role: cache together with
maxmemory-policy: noeviction, and now every write fails with OOM while reads keep
working" is the entire reason that tool exists, and no amount of looking at two
dropdowns tells you those two choices interact. A scenario is how you show it.

So a form tool gets scenarios instead of examples, and they carry the same
`expectFinding` claim, checked against the real engine on every run. The 14
generators converted on 2026-08-01 all kept their worked examples this way. See
"Tier 3" in `SEO-STANDARDS.md` and item (a) in `NEXT-SESSION.md`.

Six tools were moved from the first shape to the second on 2026-07-30, after the
owner pointed out that `mcp-server-config-generator` was asking people to type
`client: claude-desktop` into a textarea when `kubernetes-yaml-generator` had
offered a dropdown for months. **Those six lost their examples and have not got
scenarios yet**, which makes them the obvious next batch: the mechanism exists now
and the deleted examples are recoverable from git history.

**Getting this wrong is cheap to fix and worth avoiding.** Ask which shape the
input is before writing the page, not after.

---

## Rollout status

**The numbers are not written down here any more. Run `npm run check`**, which
prints all four of them, names what is still open, and cannot go stale. The counts
that used to sit in this paragraph said 108 tools and 183 live tools, against a
tree that had 227 and 312: they were wrong by more than the backfill they were
meant to be tracking, and anyone reading them would have concluded the site was a
third of its actual size.

The denominators differ from the live tool count and that is the point. The example
loader is mounted from `mountWorkbench`, so a tool built on something else cannot
have examples; it has scenarios instead, counted separately. `check-consistency.mjs`
also names the tools that can have NEITHER, rather than dropping them from a
percentage, which is what once let the coverage line read 100% while the IAM policy
evaluator had nothing.

### The eight tools with no examples, and why

| Tool | Why not |
|---|---|
| `kafka-config-explorer` | Loads a versioned ConfigDef dataset asynchronously through a page-local loader. The harness would have to replicate that loading to check an example, and a copy of it would drift |
| `kafka-default-config-reference` | Same |
| `kafka-config-upgrade-checker` | Same |
| `kubernetes-pod-service-cidr-calculator` | `analyze` ignores the text box entirely and reads only the numeric controls, so a loaded example would do nothing visible |
| `kubernetes-tls-certificate-decoder` | A realistic PEM is longer than the twenty line ceiling. Raising the ceiling for one tool is worse than the gap |
| `kubernetes-go-template-tester` | Produces no findings on any input tried, so no example could carry an `expectFinding` and the rule requires one per tool |
| `kubernetes-cluster-cost-estimator` | Same |
| `kafka-compression-comparison` | Measures with injected codecs the harness does not have |

These are recorded rather than quietly skipped. Anyone who solves one, most
likely by extracting the dataset loaders behind a shared module, should add the
tool and delete its row.

### Mistakes backfill

**Complete.** All 183 live tools carry a Common mistakes block, 544 entries in
total, three per tool. Two `soon` placeholders were written and then removed:
they have no page, so the block would have rendered nowhere, and the slug guard
in `npm run check` caught them.

Adding a tool now means adding its mistakes at the same time. The check reports
the coverage on every run, so a gap is visible immediately rather than
accumulating.
