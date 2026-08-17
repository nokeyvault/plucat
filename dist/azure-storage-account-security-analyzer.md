# Azure Storage Account Security Analyzer

> The key makes the rest advisory. Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.

- Canonical page: https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An account with nothing set

Every property is absent, and absent is the old permissive default rather than a safe one: shared key on, public blob access on, TLS 1.0

```
{"name":"legacystorage","properties":{}}
```

Produces: `STORAGE-SHARED-KEY`

### A private endpoint that closed nothing

Virtual network rules beside a default action of Allow are decoration, because the public path is still open

```
{"name":"prodstorage","properties":{"allowSharedKeyAccess":false,"allowBlobPublicAccess":false,"minimumTlsVersion":"TLS1_2","networkAcls":{"defaultAction":"Allow","ipRules":[],"virtualNetworkRules":[{"id":"/subscriptions/x/subnets/app"}]}}}
```

Produces: `STORAGE-NETWORK-OPEN`

### Soft delete on, versioning off

Soft delete covers a delete and not an overwrite, which is the shape of most accidental data loss

```
{"name":"prodstorage","properties":{"allowSharedKeyAccess":false,"allowBlobPublicAccess":false,"minimumTlsVersion":"TLS1_2","allowCrossTenantReplication":false,"networkAcls":{"defaultAction":"Deny"},"deleteRetentionPolicy":{"enabled":true,"days":7},"containerDeleteRetentionPolicy":{"enabled":true,"days":7}}}
```

Produces: `STORAGE-NO-VERSIONING`

### A retention policy that is switched off

enabled:false with a days value looks like protection in a diff and is none, so the finding is the same as having no policy at all

```
{"name":"prodstorage","properties":{"allowSharedKeyAccess":false,"allowBlobPublicAccess":false,"minimumTlsVersion":"TLS1_2","networkAcls":{"defaultAction":"Deny"},"deleteRetentionPolicy":{"enabled":false,"days":30}}}
```

Produces: `STORAGE-NO-SOFT-DELETE`

## Common mistakes

### Hardening a storage account with shared key access left on

**Why it goes wrong.** While the account key works, holding it is full control of every container, blob, queue and table, with no per-identity audit: the activity log records the account rather than the person. RBAC, conditional access and private endpoints all describe a path the key does not take.

**Instead.** Set allowSharedKeyAccess to false and move clients to Entra ID. Replace SAS signed with the account key first, because those stop working.

### Setting a container to private and expecting the account to follow

**Why it goes wrong.** It works the other way round. `allowBlobPublicAccess` on the ACCOUNT decides whether a container's public setting is honoured at all, and it defaults to enabled on any account created before the property existed.

**Instead.** Set allowBlobPublicAccess to false at the account. Tell the container owners, because they will see their own setting unchanged and conclude nothing applied.

### Reading an absent property as a safe default

**Why it goes wrong.** Several of these were added after storage accounts existed, and absent means the behaviour from before, which is the permissive one. An old account reports TLS 1.0 as its minimum and shared key as enabled, and nobody chose either.

**Instead.** Set them explicitly on every account rather than relying on what a newly created one gets.

### Adding a private endpoint and leaving networkAcls at Allow

**Why it goes wrong.** A private endpoint adds a route, it does not remove the public one. The account is then reachable both ways and the virtual network rules beside it are decoration.

**Instead.** Set defaultAction to Deny, then allow what needs in. Keep the trusted Microsoft services bypass, or backup and diagnostics stop working.

### Treating soft delete as a backup

**Why it goes wrong.** It covers deletion and nothing else. Overwriting a blob with new content is not a deletion, so the previous content is gone and soft delete never saw it. Deleting a container is a third case again, covered by neither unless container soft delete is on.

**Instead.** Enable blob soft delete, container soft delete and versioning. They cover three different mistakes and you will make all three.

## Related, and why

| Tool | Why |
|---|---|
| [Azure Storage SAS Token Decoder](https://www.cloudopstoolkit.com/azure-sas-token-decoder.md) | because a SAS signed with the account key outlives every setting on this page, until the key is rotated |
| [GCP Storage Bucket Analyzer](https://www.cloudopstoolkit.com/gcp-storage-bucket-analyzer.md) | for the same question on Cloud Storage, where the invisible half is per-object ACLs rather than a shared key |

## Others in Azure

- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.
- [Azure NSG Rule Analyzer](https://www.cloudopstoolkit.com/azure-nsg-rule-analyzer.md): Read an Azure NSG in evaluation order: which rule decides each port, which are never reached, and what the default rules at 65000 already allow.
- [Azure RBAC Role Definition Analyzer](https://www.cloudopstoolkit.com/azure-rbac-role-analyzer.md): Read an Azure custom role and see what it grants. NotActions subtracts from that role alone, so a role written to withhold an action usually withholds it from nobody.
- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
