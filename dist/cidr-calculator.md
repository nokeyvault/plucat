# VPC Subnet & CIDR Calculator

> How many hosts, and does it overlap?. Work out network, broadcast, netmask and usable hosts for any IPv4 CIDR, with the AWS host count that is five lower than the standard one.

- Canonical page: https://www.cloudopstoolkit.com/cidr-calculator/
- Category: Networking & scheduling
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Host bits set

10.0.0.5/24 is not a network address, and tools disagree about what it means

```
10.0.0.5/24
```

Produces: `CIDR_HOST_BITS_SET`

### One range inside another

An overlap that a route table or security group will resolve by specificity, not by order

```
10.0.0.0/16
10.0.1.0/24
```

Produces: `CIDR_NESTED`

## Common mistakes

### Writing a CIDR with host bits set

**Why it goes wrong.** 10.0.0.5/24 is not a network address. Some tools silently mask it to 10.0.0.0/24, some reject it, and some treat it as a host route.

**Instead.** Write the network address, 10.0.0.0/24, and let the tool tell you the usable range.

### Expecting AWS to give you all the addresses

**Why it goes wrong.** AWS reserves five addresses in every subnet: network, VPC router, DNS, future use, and broadcast. A /28 gives eleven usable addresses, not sixteen.

**Instead.** Size subnets with the five reserved addresses subtracted.

### Overlapping ranges across VPCs you may later peer

**Why it goes wrong.** VPC peering and transit gateways refuse overlapping CIDRs, and the discovery usually happens at the moment two teams need to connect.

**Instead.** Allocate from one plan up front, even for environments that seem unrelated.

## Others in Networking & scheduling

- [VPC Subnet Planner](https://www.cloudopstoolkit.com/vpc-subnet-planner.md): Lay out every subnet in an AWS VPC at once, with the five addresses AWS reserves per subnet already taken off the usable count.
- [Cron Expression Explainer](https://www.cloudopstoolkit.com/cron-expression-parser.md): Turn a cron expression into a sentence with its next six run times, and catch the trap: day-of-month and day-of-week are ORed, not ANDed.
- [Cron Expression Generator](https://www.cloudopstoolkit.com/cron-expression-generator.md): Build a cron expression from a form, optionally wrapped in a complete Kubernetes CronJob with hardened defaults.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
