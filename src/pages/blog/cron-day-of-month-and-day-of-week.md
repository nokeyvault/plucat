---
layout: ../../layouts/BlogPost.astro
title: "Friday the 13th does not exist in cron"
description: "When day-of-month and day-of-week are both set, cron ORs them instead of ANDing them. It is decades old, it is documented, and it still catches people who have used cron for years."
pubDate: "2026-07-27"
tool: "cron-expression-parser"
---

Write this schedule and ask a room of engineers what it does:

```
0 0 13 * 5
```

Almost everyone reads it as *midnight on Friday the 13th*. Minute zero, hour
zero, day 13, any month, Friday. Every field composes the way you expect, so
the sentence assembles itself.

It is wrong. That expression means **midnight on the 13th of every month, and
also midnight every Friday**. Roughly 64 runs a year instead of one or two.

## The rule

When both the day-of-month and the day-of-week fields are restricted, cron
fires when **either** one matches. Not both. The two day fields are ORed
together, while every other field in the expression is ANDed.

When only one of them is restricted and the other is `*`, the `*` is ignored
entirely and only the restricted one applies. That is why `0 0 13 * *` and
`0 0 * * 5` both behave exactly as you would expect, and combining them does
not.

The behaviour comes from the original Vixie cron implementation and is
preserved by every scheduler that claims cron compatibility, including
Kubernetes CronJob. It is not a bug and it will not be changed.

## Why it survives review

Because the broken version looks like the working version. There is no syntax
error, nothing to validate against, and the expression is short enough that it
reads as obviously correct. It deploys, it runs, and it runs far more often
than intended, which is the failure mode least likely to page anyone.

If the schedule is a report that emails people, you find out. If it is a
cleanup job, a cache warm, or anything idempotent, it can run wrong for years.

## What to do instead

Cron cannot express the AND. There is no flag, no syntax, no escape hatch.
The standard answer is to move the second condition out of the schedule:

```yaml
schedule: "0 0 13 * *"   # the 13th of every month
```

and then, in the job itself:

```sh
[ "$(date +%u)" = "5" ] || exit 0
```

Run daily or monthly, exit early unless today qualifies. It costs one line,
and it puts the condition somewhere you can log, test, and read six months
later.

## The other day-field traps

While you are here, two more that share the same silent failure mode:

**Day 31.** `0 0 31 * *` does not run in February, April, June, September or
November. It skips five months a year and nothing reports the missed runs.
There is no "last day of the month" in cron either, for the same reason.

**Day 30 in February.** `0 0 30 2 *` is a schedule that can never fire. It is
perfectly valid syntax and the job simply never runs.

Both are worth catching before deploy rather than the following quarter when
somebody asks where the report went. The
[cron explainer](/cron-expression-parser/) on this site flags all three, and
shows the next six run times so you can see the OR behaviour rather than take
my word for it. The [generator](/cron-expression-generator/) refuses to produce
the combination at all.
