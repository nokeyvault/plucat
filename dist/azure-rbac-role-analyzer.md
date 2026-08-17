# Azure RBAC Role Definition Analyzer

> NotActions denies nothing. Read an Azure custom role and see what it grants. NotActions subtracts from that role alone, so a role written to withhold an action usually withholds it from nobody.

- Canonical page: https://www.cloudopstoolkit.com/azure-rbac-role-analyzer/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The role that denies nothing

A custom role written to withhold delete. NotActions subtracts from this role alone, so anyone who also holds Contributor can still delete, and nothing about this definition changes that.

```
{
  "roleName": "Contributor without delete",
  "assignableScopes": ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  "permissions": [
    {
      "actions": ["*"],
      "notActions": ["Microsoft.Compute/virtualMachines/delete"],
      "dataActions": [],
      "notDataActions": []
    }
  ]
}
```

Produces: `AZ-NOTACTIONS-IS-NOT-DENY`

### Escalation through a wildcard

The role never names role assignment explicitly. Microsoft.Authorization/* covers it, so this principal can assign Owner to itself and every other bound in the role is advisory.

```
{
  "roleName": "Platform operator",
  "assignableScopes": ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  "permissions": [
    {
      "actions": ["Microsoft.Compute/*", "Microsoft.Authorization/*"],
      "notActions": []
    }
  ]
}
```

Produces: `AZ-PRIVILEGE-ESCALATION`

### Assignable at a management group

Anything assigned at a management group applies to every subscription beneath it, and inheritance is additive: no assignment lower down can remove it.

```
{
  "roleName": "Org reader",
  "assignableScopes": ["/providers/Microsoft.Management/managementGroups/contoso"],
  "permissions": [{ "actions": ["*/read"], "notActions": [] }]
}
```

Produces: `AZ-BROAD-SCOPE`

## Common mistakes

### Writing a custom role with `NotActions` to prevent an action

**Why it goes wrong.** It subtracts from THAT role only. A principal who also holds Contributor, or any other assignment granting the action, still has it, and nothing about the custom role changes that.

**Instead.** Remove the assignments that grant it. Azure's only real deny is a deny assignment, which comes from Blueprints or managed applications and cannot be authored in RBAC.

### Auditing the assignments at one scope

**Why it goes wrong.** Scope is inherited downward and is additive. A role at a management group applies to every subscription, resource group and resource beneath it, and nothing lower can revoke it.

**Instead.** Check every scope above the resource, or use the portal's Check access, which computes the effective set.

### Expecting a control-plane role to read data

**Why it goes wrong.** `Actions` cover the resource and `DataActions` cover its contents. Storage Account Contributor can manage the account and cannot read a blob.

**Instead.** Add `dataActions` when the role needs the contents. Note that a role able to list account keys reaches the data anyway.

### Copying the built-in Contributor shape into a custom role

**Why it goes wrong.** Contributor is `*` minus a few NotActions, which works because Azure controls the whole set. In a custom role it reproduces the appearance of a bound without the substance of one.

**Instead.** Enumerate the resource providers the role needs. `Microsoft.Compute/*` is still broad and is at least bounded.

### Granting `Microsoft.Authorization/roleAssignments/write`

**Why it goes wrong.** That principal can assign any role to anyone, including Owner to itself, so every other limit in the role is advisory.

**Instead.** Treat it as equivalent to Owner at whatever scope it is assigned, and scope it as narrowly as the job allows.

## Related, and why

| Tool | Why |
|---|---|
| [Azure Resource ID Parser](https://www.cloudopstoolkit.com/azure-resource-id-parser.md) | to check the assignableScopes, because a scope one level higher than intended reaches every resource beneath it |
| [Azure NSG Rule Analyzer](https://www.cloudopstoolkit.com/azure-nsg-rule-analyzer.md) | for the network half: RBAC decides what a caller may do, the NSG decides whether the packet arrives at all |

## Others in Azure

- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.
- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
