# Content standards

The bar for a blog post on this site. Set 2026-07-30, after the first batch of
sixteen missed it.

---

## What went wrong the first time

Sixteen posts, **averaging 690 words** (521 to 823). Every one shaped the same
way: a counterintuitive trap, the mechanism behind it, the fix, and a link to
the tool that finds it.

The shape is the problem. That is a **tool page with a headline on it**, not a
blog post. Read three of them in a row and they are indistinguishable, because
they were written to the engine's quality bar rather than to a reader's.

Two consequences, and the second matters more:

1. **Length.** Google has no word-count threshold, so "thin content" is not a
   number. But for competitive developer queries the results that rank are
   substantially deeper, because depth is how a page covers the *related*
   questions the reader arrived with. 690 words answers one question and stops.
2. **Standing on its own.** A post that only makes sense as an advertisement
   for a tool earns no links, no citations and no return visits. The tool link
   has to be a consequence of the argument, not its purpose.

---

## The bar

**Target 1,800 to 2,500 words.** Not by padding: by covering what a 690-word
post left out. If a draft hits the count without the sections below, it is
padded and it is worse than the short version.

A post has to work for somebody who **never touches the tool**. Test: delete
every link to the tool. Is it still worth reading? If not, it is documentation.

### What the missing 1,000 words are

Not more explanation of the same mechanism. These:

| Section | Why it earns its place |
|---|---|
| **How it actually shows up** | The symptom as experienced: the alert that fired, the graph that moved, the ticket that got filed. Readers search the symptom, not the cause |
| **Why the wrong instinct is wrong** | Name the fix people try first and explain why it does not work. This is the highest-value paragraph in most posts |
| **Trade-off table** | Two or three real options with costs, not one recommendation. Readers arrive already holding constraints |
| **Numbers** | Cost, latency, blast radius, thresholds. A post with real figures gets cited; a post with adjectives does not |
| **What changed recently** | Version behaviour, deprecations, defaults that flipped. This is what makes a post current rather than evergreen-and-stale |
| **Migration path** | What to do about it on a system already in production, not just how to avoid it on a greenfield one |
| **When this advice is wrong** | The conditions under which the opposite is correct. Nothing builds trust faster and almost nobody writes it |

### AEO and GEO, not only SEO

Answer engines and LLMs cite differently from how search ranks. Both matter now.

- **Self-contained passages.** A paragraph that only makes sense after reading
  the three above it cannot be quoted. Write sections that survive extraction.
- **The direct answer near the question.** State the conclusion in the first
  two sentences under a heading, then support it. Burying it costs the citation.
- **Concrete, checkable facts.** "A cache write costs 1.25x the input rate" is
  citable. "Caching can be expensive" is not.
- **Clear entities.** Name the product, the version, the setting, the exact
  error string. Answer engines match on entities.
- **Headings as real questions** where the query is a question. Not keyword
  stuffing: matching the shape of what was asked.

### Structure that works

1. Open on the **symptom or the surprising claim**, in under 60 words. No
   throat-clearing, no "in today's cloud-native landscape".
2. The mechanism, with a worked example.
3. How it shows up in production.
4. The wrong instinct, named and dismantled.
5. Options with trade-offs, as a table.
6. What changed recently.
7. Fixing it on a system already running.
8. When this is the wrong advice.
9. The tool, as one short paragraph, because by now it is obviously useful.

### House rules that still apply

- No em dashes. A comma or a colon instead. See the repo style note.
- No "in today's fast-paced world" openings, no "in conclusion", no
  "it's important to note that".
- Every claim about a version, a default or a price carries the version or the
  date it was true.
- Code blocks are real, runnable, and copied from something that works.

---

## Rollout

**All sixteen rewritten** on 2026-07-30.

| | Before | After |
|---|---:|---:|
| Average | 690 | **1,566** |
| Range | 521 to 823 | 1,180 to 2,123 |
| Total | 11,000 | **25,057** |

**Two of the sixteen clear the 1,800 word target. Fourteen do not**, sitting
between 1,180 and 1,725. That is recorded rather than rounded up, because the
gap between a target and a result is the kind of thing that quietly becomes the
new target. This line said five and eleven until it was re-measured on
2026-08-02; the count had drifted as posts were added, which is the exact
failure the sentence above warns about.

They are, however, all structurally complete: every one carries the production
symptoms, the wrong instinct dismantled, a trade-off table, a what-changed
section, a migration path and a when-this-is-wrong section. The shortfall is
depth within those sections rather than sections missing, which is the better
kind of gap to have and the cheaper one to close.

**Where the remaining words should go**, if a second pass happens: worked
numeric examples, and more specific production anecdotes. Those are what the
shorter posts are thinnest on, and they are also the parts most likely to earn
a citation from an answer engine.

**Measure before claiming a post is done:**

```bash
for f in src/pages/blog/*.md; do
  printf "%5s  %s\n" \
    "$(awk 'f{print} /^---$/{c++; if(c==2) f=1}' "$f" | wc -w)" \
    "$(basename "$f" .md)"
done | sort -n
```

New posts meet this bar at the point they are written. A short post is not
shipped and improved later, because in practice it never is.
