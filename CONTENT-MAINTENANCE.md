# Content maintenance

**What this site promises to keep true, and how.**

Every correctness claim here is enforced by something: an engine has a harness,
a metadata rule fails `npm run check`, a roadmap count is measured rather than
typed. For most of 2026 there was one exception, and this file was the register
of it: fourteen pages that restated facts owned by somebody else, which upstream
could change at any time with **nothing in this repository failing**.

Eleven of those fourteen were removed on 2026-07-29. **The recurring dated
maintenance obligation is now zero.** Nothing on this site goes stale on a
release schedule.

Last measured 2026-07-29.

---

## The rule

**Keep what solves something. Not a page that lists facts somebody else owns.**

A tool takes what the visitor supplies and computes a new result from it. A
lookup table does not: it restates an upstream document, competes with that
document on its own ground, and can be made wrong by a release nobody here will
notice.

The practical test when adding a page:

> Does this page state a fact this repository does not own and cannot check?

- **No.** It is an argument, a method, or a computation. Ship it.
- **Yes.** It is a lookup table. Do not ship it. If the fact matters, put it in
  the explainer of the tool that touches it, where it reaches somebody at the
  moment they are doing the thing rather than browsing a list.

A useful signal is **version numbers**. A page naming releases is making a dated
claim, and a dated claim is a maintenance obligation with no expiry.

---

## What remains

Three pages compute nothing. All three are arguments rather than lookup tables,
so none can be made wrong by a release.

| Page | Data file | What it is |
|---|---|---|
| `crashloopbackoff-guide` | `crashloop.ts` | A debugging method |
| `kafka-delivery-semantics` | `kafka-delivery.ts` | Explains a concept; its versions are incidental |
| `which-cryptography-algorithm` | `crypto-choices.ts` | A decision guide, and the only page with no script at all |

**One caveat, which is a judgement rather than a measurement.**
`which-cryptography-algorithm` pins no version numbers and changes rarely, but
when cryptographic guidance shifts, being wrong there matters more than anywhere
else on the site. Low frequency, high consequence. It is the one page here worth
re-reading periodically even though nothing about it looks dated.

`npm run check` fails if a page that computes nothing is missing from this
table, so the register cannot silently fall behind.

---

## What was removed, and why

### Four shadowed by a tool

Each had a tool doing the same job against the visitor's actual input rather
than as a table to read.

| Removed | Superseded by |
|---|---|
| `kubernetes-api-version-reference` | `kubernetes-api-deprecation-checker` |
| `kubernetes-well-known-labels` | `kubernetes-label-validator` |
| `kafka-consumer-lag-troubleshooting` | `kafka-consumer-lag-calculator` |
| `kafka-rebalance-troubleshooting` | `kafka-rebalance-time-calculator` |

Checked before deleting: `k8s-deprecations.ts` already carried the
PodSecurityPolicy removal and the PodDisruptionBudget empty-selector inversion,
which were the two pieces of real judgement on the API version page. Nothing was
lost that a tool does not already say while reading your manifests.

### Seven lookup tables

```
kafka-error-code-reference          kafka-exception-reference
kafka-jmx-metrics-reference         kafka-version-compatibility-matrix
kubernetes-pod-status-reference     kubernetes-exit-code-reference
kubectl-cheat-sheet
```

`kafka-version-compatibility-matrix` was the highest-maintenance page on the
site: a version matrix is stale by definition on every Kafka release, roughly
three times a year. Removing it is what took the recurring obligation to zero.

---

## Two things this cost, and one it caught

**The evidence that these pages got less attention than tools.** Ten of the
thirteen reference pages shipped with a **dead search box**.
`ReferenceTable.astro` is markup only and the filtering lived in
`mountReference()`, which each page had to call. Three called it. The other ten
did not, the build was green throughout because the markup is valid, and the box
was inert on every one of them. It was found by a visitor typing into it, not by
any check.

That is now caught: `npm run check` fails on interactive markup with no page
script to drive it. The filter itself was then removed, and browser find got
BETTER as a result, because the filter worked by setting `hidden` on
non-matching rows and Ctrl+F cannot see hidden content.

**A near-miss during the deletion.** The first removal script checked whether
any *page* imported each data file, but not whether any *engine module* did.
`k8s-api-versions.ts` is imported by `k8s-cluster.ts`, which powers the
deprecation checker. The build failed immediately and it was restored. The
second script checks `src/lib`, `src/components`, `src/layouts` and `src/data`
as well as `src/pages`. **Deleting a data file requires checking every one of
those directories**, not just the page that appears to own it.

**What was given up.** Roughly 20,000 words, and whatever search traffic those
pages would have caught. Without Search Console there is no way to know what
that was, and no way to know it later either. That was accepted deliberately:
the site being one coherent thing was judged worth more than lookup-table
traffic it would probably have lost to upstream documentation anyway.
