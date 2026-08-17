# Cron Expression Explainer

> What it means, and when it next runs. Turn a cron expression into a sentence with its next six run times, and catch the trap: day-of-month and day-of-week are ORed, not ANDed.

- Canonical page: https://www.cloudopstoolkit.com/cron-expression-parser/
- Category: Networking & scheduling
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Day-of-month AND day-of-week

Setting both fields means OR, not AND, so this runs far more often than intended

```
0 0 1 * 1
```

Produces: `CRON_DOM_AND_DOW_OR`

### Every minute

What * * * * * actually costs on a CronJob with a slow container

```
* * * * *
```

Produces: `CRON_EVERY_MINUTE`

## Common mistakes

### Setting both day-of-month and day-of-week

**Why it goes wrong.** When both are restricted, cron ORs them rather than ANDing. `0 0 1 * 1` runs on the 1st AND every Monday, not on Mondays that fall on the 1st.

**Instead.** Leave one field as * , or use two separate schedules.

### Assuming a CronJob runs in your timezone

**Why it goes wrong.** Kubernetes CronJobs ran in the kube-controller-manager's timezone, usually UTC, until the timeZone field arrived in 1.27.

**Instead.** Set spec.timeZone on 1.27 or later, and write the schedule in UTC otherwise.

### Scheduling every minute for a job that takes longer

**Why it goes wrong.** With the default concurrencyPolicy of Allow, runs overlap and pile up until the node runs out of resources.

**Instead.** Set concurrencyPolicy: Forbid, and make the interval longer than the worst-case run.

## Others in Networking & scheduling

- [Cron Expression Generator](https://www.cloudopstoolkit.com/cron-expression-generator.md): Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults.
- [VPC Subnet & CIDR Calculator](https://www.cloudopstoolkit.com/cidr-calculator.md): Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one.
- [VPC Subnet Planner](https://www.cloudopstoolkit.com/vpc-subnet-planner.md): Lay out every subnet in an AWS VPC at once, with the five addresses AWS reserves per subnet already taken off the usable count.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
