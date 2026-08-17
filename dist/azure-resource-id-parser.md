# Azure Resource ID Parser

> Type and name pairs, not a path. Break an Azure resource ID into subscription, resource group, provider and the type and name pairs after it, keeping the parents of a nested resource.

- Canonical page: https://www.cloudopstoolkit.com/azure-resource-id-parser/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A nested resource keeps its parent

Three type and name pairs after the provider. Splitting on slashes and taking the last two gets the container and loses which storage account it lives in.

```
/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg-prod/providers/Microsoft.Storage/storageAccounts/prodstorage/blobServices/default/containers/uploads
```

Produces: `AZ-ID-NESTED`

### A subscription that is not a GUID

The subscription position is always a GUID. A name there means the ID was assembled by hand, and it is rejected wherever it is used as a scope.

```
/subscriptions/production/resourceGroups/rg1/providers/Microsoft.Storage/storageAccounts/acct
```

Produces: `AZ-ID-BAD-SUBSCRIPTION`

### A resource group ending in a period

Resource group names may contain periods and must not end with one. It is easy to hit when generating a name from a domain.

```
/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/contoso.com./providers/Microsoft.Web/sites/app
```

Produces: `AZ-ID-RG-TRAILING-DOT`

## Common mistakes

### Splitting a resource ID on slashes and taking the last two segments

**Why it goes wrong.** Everything after the provider is alternating type and name pairs, so that gets the child and silently loses which parent it belongs to.

**Instead.** Parse forward in pairs from the provider onward.

### Comparing two resource IDs as strings

**Why it goes wrong.** The GUID, the literal segments and the provider namespace are all case-insensitive to Azure, and different APIs return different casing. `resourceGroups` and `resourcegroups` both appear in real responses.

**Instead.** Compare case-insensitively, or normalise through the SDK's resource identifier type first.

### Assembling a resource ID by hand for a role assignment scope

**Why it goes wrong.** The subscription position is always a GUID. A name or an alias there is rejected wherever the ID is used as a scope, and the error rarely says which part is wrong.

**Instead.** Take the ID from `az resource show` or the portal's JSON view.

### Using a scope one level higher than intended

**Why it goes wrong.** An ID ending at the resource group is a resource group scope, and a role assigned there reaches every resource in it. The difference between that and a single resource is two segments.

**Instead.** Check where the ID stops before using it as a scope.

### Assuming a name that parses is a name Azure accepts

**Why it goes wrong.** Each provider has its own naming rules. A storage account is 3 to 24 lowercase alphanumeric characters and globally unique, and a resource group must not end in a period.

**Instead.** Check the provider's naming rules separately. The ID structure being valid says nothing about the names inside it.

## Related, and why

| Tool | Why |
|---|---|
| [Azure RBAC Role Definition Analyzer](https://www.cloudopstoolkit.com/azure-rbac-role-analyzer.md) | because a resource ID is what a role assignment scope is, and the scope decides how far down the grant reaches |
| [Azure Resource Name Validator](https://www.cloudopstoolkit.com/azure-resource-name-validator.md) | before creating one, because the rules differ per provider and a globally unique type competes with every other tenant |

## Others in Azure

- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
