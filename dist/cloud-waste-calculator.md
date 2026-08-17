# Cloud Waste Calculator

> Estimate what you are burning. Estimate what idle instances, unattached disks, stale snapshots and orphaned IPs cost you, priced at rates you enter rather than a table that goes stale.

- Canonical page: https://www.cloudopstoolkit.com/cloud-waste-calculator/
- Category: Cost & compliance
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Running a one-off cleanup and calling it done

**Why it goes wrong.** Nothing changed about how resources are created, so the same categories are back within a quarter. Snapshots in particular grow by a constant amount every week forever.

**Instead.** Lifecycle policies with expiries, and an owner tag required at creation so the next audit is a list of people to ask.

### Deleting unattached storage without finding an owner

**Why it goes wrong.** The instance it belonged to is gone, so there is nothing to trace it back to, and a volume with no attachment may be next week's restore. This is why nobody deletes them: the blocker is attribution, not effort.

**Instead.** Tag at creation. Treat the counts here as a question for an owner, not a delete list.

### Looking at instances and ignoring the network

**Why it goes wrong.** NAT gateways charge per hour and per gigabyte processed, and one left in an emptied subnet is often the single largest line in a torn-down environment. Load balancers with no healthy targets bill the same way.

**Instead.** Audit gateways and balancers alongside compute. A VPC endpoint frequently replaces a NAT gateway outright.

## Others in Cost & compliance

- [Cloud Tagging Policy Validator](https://www.cloudopstoolkit.com/cloud-tagging-policy-validator.md): Check an AWS Organizations tag policy or a tag list against your naming rules, and find the resources that will fall out of cost allocation.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
