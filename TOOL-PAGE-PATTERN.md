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
3. Examples                        ToolExamples.astro          <- new
4. Common mistakes                 ToolMistakes.astro          <- new
5. The explainer                   ToolExplainer.astro
6. What this cannot see            the LAST explainer section
7. More <category> tools           Tool.astro
8. Support band                    SupportCta.astro
```

**The tool is above everything except one paragraph.** Somebody who arrived to
paste a config file should reach the textarea without scrolling past prose. Every
block added above it costs the visitor who came to use the thing.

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

**A tool not built on ToolWorkbench will not get the example loader.** There are
none today. If one appears, it needs its own `mountToolExamples` call.

---

## Rollout status

Regenerate with `npm run check`, which prints both numbers and names what is
still open.

**Examples: 100 of the 108 tools that can take them (93%).**
**Mistakes: 183 of 183 live tools (100%). Complete.**

The two denominators differ and that is the point. The example loader is mounted
from `mountWorkbench`, so a tool built on something else cannot have examples.
Counting all 183 made the backfill look permanently unfinished and hid the
number that matters.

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
