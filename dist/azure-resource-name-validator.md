# Azure Resource Name Validator

> One set of rules per provider. Check Azure resource names against their own provider's rules: length, character set, and which types are globally unique because they become DNS labels.

- Canonical page: https://www.cloudopstoolkit.com/azure-resource-name-validator/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### One convention, three verdicts

The same hyphenated prefix is legal for a key vault, illegal for a storage account, and illegal for a container registry

```
keyvault: kv-payments-prod
storage: kv-payments-prod
acr: kv-payments-prod
```

Produces: `AZNAME_STORAGE_CHARS`

### A VM name that excludes Windows

24 characters is comfortable on Linux and four over the NetBIOS limit a Windows VM name inherits

```
vm: web-server-production-01
```

Produces: `AZNAME_VM_WINDOWS_LENGTH`

### A name a template produced

A doubled hyphen and a trailing period both mean a variable was empty, and both are rejected

```
keyvault: kv--prod
resourcegroup: rg-payments-prod.
```

Produces: `AZNAME_KV_DOUBLE_HYPHEN`

### Names that compete with every other tenant

Storage accounts and app services are DNS labels, so the name is unique across all of Azure rather than within your subscription

```
storage: paymentsprod
webapp: payments-api
```

Produces: `AZNAME_GLOBAL_UNIQUENESS`

## Common mistakes

### Applying one naming convention across every resource type

**Why it goes wrong.** The rules are per resource provider and they contradict each other. A storage account takes lowercase letters and digits only, a container registry adds no hyphens either, a key vault requires a leading letter, and a resource group accepts unicode. A convention that satisfies one fails another, and the failure is at deployment.

**Instead.** Encode the per-type rules in whatever generates the names. The character set is the part that differs most, so derive it from the type rather than from the environment.

### Treating a name conflict as a problem in your subscription

**Why it goes wrong.** Storage accounts, key vaults, app services, SQL servers and container registries are DNS labels, so the name is unique across every Azure tenant. "Already in use" usually means somebody else has it, and nothing in your account explains that.

**Instead.** Add a deterministic suffix derived from the subscription or resource group id. A random one changes on redeploy and orphans the previous resource.

### Writing a naming convention on a Linux deployment

**Why it goes wrong.** A Windows VM name is limited to 15 characters because it becomes the NetBIOS computer name; a Linux one allows 64. Nothing asks which you are deploying until it fails, so the convention silently excludes every Windows machine.

**Instead.** Cap VM names at 15 if the convention has to cover both. The Azure resource name and the guest hostname can differ, but only if you set the hostname separately.

### Redeploying a template after deleting a key vault

**Why it goes wrong.** Soft delete is on by default and cannot be turned off. The name is reserved for the retention period, ninety days unless changed, and nobody can take it including you. The redeploy fails with a conflict on a vault that appears nowhere.

**Instead.** Purge it with az keyvault purge when purge protection is off, or avoid needing the same name on a redeploy.

### Letting a template produce a name with a trailing separator

**Why it goes wrong.** A resource group cannot end with a period, a VM cannot end with a hyphen or a period, and no DNS-backed type can start or end with a hyphen. Two consecutive hyphens in a key vault name is the same fault: it means a template joined an empty variable.

**Instead.** Trim the generated name, and treat a doubled separator as a signal that a variable is unset rather than as a cosmetic problem.

## Related, and why

| Tool | Why |
|---|---|
| [Azure Resource ID Parser](https://www.cloudopstoolkit.com/azure-resource-id-parser.md) | to read a resource id you already have, which carries the subscription and resource group the name sits inside |

## Others in Azure

- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
