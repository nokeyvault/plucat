# Cloud Tagging Policy Validator

> The tags your cost report will be missing. Check an AWS Organizations tag policy or a tag list against your naming rules, and find the resources that will fall out of cost allocation.

- Canonical page: https://www.cloudopstoolkit.com/cloud-tagging-policy-validator/
- Category: Cost & compliance
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Two capitalisations of one key

Tag keys are case-sensitive, so every report grouped by one silently omits the resources carrying the other

```
{
  "tags": {
    "cc": { "tag_key": { "@@assign": "CostCenter" } },
    "cc_legacy": { "tag_key": { "@@assign": "costcenter" } }
  }
}
```

Produces: `CLOUD-TAG-CASE-COLLISION`

### Defined but not enforced

Without enforced_for the policy is a compliance report, not a control: non-compliant resources are created successfully

```
{
  "tags": {
    "owner": { "tag_key": { "@@assign": "Owner" } }
  }
}
```

Produces: `CLOUD-TAG-NOT-ENFORCED`

### An allow-list that allows both

Permitting prod and Prod splits the dimension for the rest of time, which is what the allow-list existed to prevent

```
{
  "tags": {
    "env": {
      "tag_key": { "@@assign": "Environment" },
      "tag_value": { "@@assign": ["prod", "Prod", "staging"] }
    }
  }
}
```

Produces: `CLOUD-TAG-VALUE-CASE-VARIANTS`

## Common mistakes

### Allowing two capitalisations of the same tag key

**Why it goes wrong.** Keys are case-sensitive, so `CostCenter` and `costcenter` are separate tags. Every report grouped by one omits the resources carrying the other, and because the grand total is unchanged the gap never announces itself.

**Instead.** Pick one form and delete the other rule, before the tags are in use. Cost allocation history is not restated.

### Rolling the tag out first and activating it afterwards

**Why it goes wrong.** A tag produces nothing in cost reports until its key is activated as a cost allocation tag, and activation applies from that point forward only. Every day in between is a day of history you cannot break down later.

**Instead.** Activate each key as it is defined, before the rollout.

### Writing a policy without `enforced_for` and expecting it to prevent anything

**Why it goes wrong.** A policy with no enforcement is a compliance report. Non-compliant resources are created successfully and appear in a report afterwards, which is not what most people believe they configured.

**Instead.** Add `enforced_for` once the existing estate complies. Enforcing before that blocks legitimate work.

## Others in Cost & compliance

- [Cloud Waste Calculator](https://www.cloudopstoolkit.com/cloud-waste-calculator.md): Estimate what idle instances, unattached disks, stale snapshots and orphaned IPs cost you, priced at rates you enter rather than a table that goes stale.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
