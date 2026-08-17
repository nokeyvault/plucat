# Cron Expression Generator

> Pick a schedule, get the expression. Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults.

- Canonical page: https://www.cloudopstoolkit.com/cron-expression-generator/
- Category: Networking & scheduling
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Setting both day-of-month and day-of-week

**Why it goes wrong.** When both are restricted cron ORs them, so the job runs on both rather than on their intersection.

**Instead.** Leave one as *, or use two schedules.

### Assuming the schedule runs in your timezone

**Why it goes wrong.** Kubernetes CronJobs ran in the controller's timezone, usually UTC, until spec.timeZone arrived in 1.27. Most other cron runs in the host's.

**Instead.** Set the timezone explicitly where supported, and write UTC otherwise.

### Scheduling more often than the job takes

**Why it goes wrong.** With concurrencyPolicy Allow, which is the default, runs overlap and accumulate until something falls over.

**Instead.** Set Forbid, and make the interval longer than the worst-case duration.

## Others in Networking & scheduling

- [Cron Expression Explainer](https://www.cloudopstoolkit.com/cron-expression-parser.md): Turn a cron expression into a sentence with its next six run times, and catch the trap: day-of-month and day-of-week are ORed, not ANDed.
- [VPC Subnet & CIDR Calculator](https://www.cloudopstoolkit.com/cidr-calculator.md): Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one.
- [VPC Subnet Planner](https://www.cloudopstoolkit.com/vpc-subnet-planner.md): Lay out every subnet in an AWS VPC at once, with the five addresses AWS reserves per subnet already taken off the usable count.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
