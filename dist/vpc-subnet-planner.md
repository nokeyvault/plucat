# VPC Subnet Planner

> Lay out the whole VPC at once. Lay out every subnet in an AWS VPC at once, with the five addresses AWS reserves per subnet already taken off the usable count.

- Canonical page: https://www.cloudopstoolkit.com/vpc-subnet-planner/
- Category: Networking & scheduling
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Forgetting the five addresses AWS reserves

**Why it goes wrong.** Every subnet loses the network address, the VPC router, DNS, one reserved for future use, and broadcast. A /28 gives eleven usable, not sixteen.

**Instead.** Subtract five when sizing, and avoid subnets smaller than /28.

### Allocating overlapping ranges across environments

**Why it goes wrong.** Peering and transit gateways refuse overlapping CIDRs, and the discovery happens when two teams first need to connect.

**Instead.** Allocate from one plan up front, including environments that seem unrelated today.

### Sizing subnets for today's pod count

**Why it goes wrong.** The subnet CIDR cannot be changed after creation. On EKS every pod takes an address from it, so a subnet sized for nodes runs out at the pod level.

**Instead.** Size generously. Address space inside a private VPC is free.

## Others in Networking & scheduling

- [VPC Subnet & CIDR Calculator](https://www.cloudopstoolkit.com/cidr-calculator.md): Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one.
- [Cron Expression Explainer](https://www.cloudopstoolkit.com/cron-expression-parser.md): Turn a cron expression into a sentence with its next six run times, and catch the trap: day-of-month and day-of-week are ORed, not ANDed.
- [Cron Expression Generator](https://www.cloudopstoolkit.com/cron-expression-generator.md): Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
