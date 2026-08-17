# Azure VM Size Decoder

> No d means no temp disk. Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.

- Canonical page: https://www.cloudopstoolkit.com/azure-vm-size-decoder/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The resize that removes a disk

Dv5 without the d has no temporary disk at all, so /dev/sdb and D: disappear and anything pointing at them fails at boot

```
Standard_D4s_v5
```

Produces: `VMSIZE-NO-TEMP-DISK`

### A constrained vCPU size

Eight usable vCPUs on a machine billed for 32, which cuts a per-core database licence by four and keeps the larger size's memory

```
Standard_E32-8s_v5
```

Produces: `VMSIZE-CONSTRAINED`

### The cheap size that runs nothing

The p letter is ARM, so x86 binaries do not run and every container image needs an arm64 build

```
Standard_D4ps_v5
```

Produces: `VMSIZE-ARM`

### Fine for an hour

A burstable size runs on CPU credits and is throttled to a fraction of its vCPU count once they are gone

```
Standard_B2s
```

Produces: `VMSIZE-BURSTABLE`

## Common mistakes

### Resizing from Dv3 to Dv4 or Dv5 without the d

**Why it goes wrong.** From version 4 the local temporary disk is opt-in through the d letter, so a size without it has none at all. /dev/sdb on Linux and D: on Windows disappear, and a page file, a tempdb or a scratch directory pointing at either fails at boot or at first write.

**Instead.** Use the d variant, or move the scratch path to a data disk, which survives a deallocate as well.

### Attaching a Premium SSD to a size with no s

**Why it goes wrong.** The s letter is what makes a size premium storage capable. Without it the deployment fails with an error about the disk rather than about the VM size, which sends people to check the disk.

**Instead.** Use the s variant. It is the same machine with a different storage capability, and usually the same price.

### Reading a constrained vCPU size as a smaller machine

**Why it goes wrong.** Standard_E32-8s_v5 gives 8 usable vCPUs and is billed for 32. It exists to cut a per-core database licence by four while keeping the memory and disk throughput of the larger size, and paying the full compute price is the trade.

**Instead.** Use it deliberately for licensed software. For anything else the plain size without the -N is the same guest capacity for less.

### Choosing a p size because it is cheaper per vCPU

**Why it goes wrong.** The p letter is ARM. x86 binaries do not run, every container image needs an arm64 build, and any agent from a vendor's x86 repository will not install.

**Instead.** Confirm every image, package and agent has an arm64 build first. A multi-arch container image hides this until something in a base layer is not.

### Benchmarking on a B series

**Why it goes wrong.** Burstable machines run on CPU credits and are throttled to a baseline once the credits run out. A B2s baseline is 40% of two vCPUs. The first hour is fine and everything after it is not.

**Instead.** Watch the CPU Credits Remaining metric, and use a D series for anything with a steady load.

## Related, and why

| Tool | Why |
|---|---|
| [GCP Machine Type Decoder](https://www.cloudopstoolkit.com/gcp-machine-type-decoder.md) | for the same job on GCP, where the architecture is a trailing letter on the series rather than a feature letter |

## Others in Azure

- [Azure Resource Name Validator](https://www.cloudopstoolkit.com/azure-resource-name-validator.md): Check Azure resource names against their own provider's rules: length, character set, and which types are globally unique because they become DNS labels.
- [Azure Storage SAS Token Decoder](https://www.cloudopstoolkit.com/azure-sas-token-decoder.md): Decode an Azure Storage SAS token: what it grants, when it expires in UTC, and whether it can be revoked at all without rotating the account key.
- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
