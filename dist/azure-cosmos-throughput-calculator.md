# Azure Cosmos DB Throughput Calculator

> Divided evenly, not by demand. Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.

- Canonical page: https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Throughput decides the split

20,000 RU/s is two partitions at 10,000 each. A partition key carrying more than half the traffic gets 429s at 10,000 while the account shows 20,000 provisioned.

```
mode: manual
ru: 20000
average-utilisation: 70
storage-gb: 100
largest-logical-partition-gb: 1
regions: 1
multi-region-writes: false
```

Produces: `COSMOS-PARTITION-SPLIT`

### Storage decides the split

5,000 RU/s is one partition and 500 GB is ten, so the container has ten and each gets 500 RU/s. A throughput-only estimate misses this entirely.

```
mode: manual
ru: 5000
average-utilisation: 70
storage-gb: 500
largest-logical-partition-gb: 1
regions: 1
multi-region-writes: false
```

### A partition key on a schedule

12 GB against a hard 20 GB ceiling. Writes to that key fail permanently when it arrives, and the fix is a new container with a different key.

```
mode: manual
ru: 10000
average-utilisation: 60
storage-gb: 40
largest-logical-partition-gb: 12
regions: 1
multi-region-writes: false
```

Produces: `COSMOS-LOGICAL-PARTITION-GROWING`

### Autoscale on a steady workload

At 80% average utilisation autoscale bills 1.5x for headroom already in use. The break-even is around 67%, and below it autoscale wins.

```
mode: autoscale
ru: 20000
average-utilisation: 80
storage-gb: 40
largest-logical-partition-gb: 1
regions: 1
multi-region-writes: false
```

Produces: `COSMOS-AUTOSCALE-NOT-WORTH-IT`

## Common mistakes

### Reading the container's RU/s as what one partition key can use

**Why it goes wrong.** Throughput is divided EVENLY across physical partitions, regardless of where the traffic goes. A container at 20,000 RU/s across two partitions gives each 10,000, so a hot key returns 429s at 10,000 while the account shows 20,000 provisioned and mostly idle.

**Instead.** Check Normalized RU Consumption split by PartitionKeyRangeId. The account total averages the hot partition away.

### Adding RU/s to fix a hot partition

**Why it goes wrong.** The extra is divided evenly too, so a partition holding 80% of the traffic still gets its equal share. The throughput was never the constraint.

**Instead.** Change the partition key, which means a new container and a migration. Do it while there is still room rather than after the 429s.

### Letting a logical partition approach 20 GB

**Why it goes wrong.** It is a hard ceiling on one partition key value with no way to raise it. Writes to that key fail permanently once it is reached, and there is no repartitioning in place.

**Instead.** Add a synthetic suffix to the key, a date or a bucket number, before the limit. After it, the only path is a new container.

### Choosing autoscale for a steady workload

**Why it goes wrong.** It bills at 1.5x the manual rate for whatever it scales to, so it only saves money below roughly 67% average utilisation. Above that you pay a premium for headroom you are already using, and the 10% floor means an idle container still bills a tenth of its maximum.

**Instead.** Provision manually for a steady load and alert on throttling. Autoscale is for genuinely spiky traffic.

### Enabling multi-region writes for availability

**Why it goes wrong.** It multiplies the provisioned throughput by twice the region count, not by the region count, and it moves conflict resolution into the application. Three regions with writes is six times the single region bill.

**Instead.** Use a single write region with read replicas. That is most of the availability benefit, a fraction of the cost, and no conflicts.

## Related, and why

| Tool | Why |
|---|---|
| [AWS DynamoDB Capacity Calculator](https://www.cloudopstoolkit.com/dynamodb-capacity-calculator.md) | for the same question on DynamoDB, where a partition also caps at a share of the table's capacity |

## Others in Azure

- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Resource Name Validator](https://www.cloudopstoolkit.com/azure-resource-name-validator.md): Check Azure resource names against their own provider's rules: length, character set, and which types are globally unique because they become DNS labels.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.
- [Azure NSG Rule Analyzer](https://www.cloudopstoolkit.com/azure-nsg-rule-analyzer.md): Read an Azure NSG in evaluation order: which rule decides each port, which are never reached, and what the default rules at 65000 already allow.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
