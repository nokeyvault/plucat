# Azure Blob Lifecycle Policy Analyzer

> The tier you leave early is billed anyway. Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.

- Canonical page: https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Archive on day 60, delete on day 90

Thirty days in a tier with a 180 day minimum, so 150 days are billed for storage that was never used

```
{"rules":[{"name":"archive-then-delete","enabled":true,"type":"Lifecycle","definition":{"filters":{"blobTypes":["blockBlob"],"prefixMatch":["logs/"]},"actions":{"baseBlob":{"tierToArchive":{"daysAfterModificationGreaterThan":60},"delete":{"daysAfterModificationGreaterThan":90}}}}}]}
```

Produces: `BLOB-LC-EARLY-DELETION`

### A rule that matches nothing

Last access time needs access tracking enabled on the account, and it is off by default, so this deploys and does nothing

```
{"rules":[{"name":"clean-unused","enabled":true,"type":"Lifecycle","definition":{"filters":{"blobTypes":["blockBlob"],"prefixMatch":["uploads/"]},"actions":{"baseBlob":{"delete":{"daysAfterLastAccessTimeGreaterThan":180}}}}}]}
```

Produces: `BLOB-LC-ACCESS-TRACKING`

### A delete with no filter

An empty prefixMatch is the whole storage account, including containers created after this policy was written

```
{"rules":[{"name":"retention","enabled":true,"type":"Lifecycle","definition":{"filters":{"blobTypes":["blockBlob"]},"actions":{"baseBlob":{"delete":{"daysAfterModificationGreaterThan":365}}}}}]}
```

Produces: `BLOB-LC-DELETE-WHOLE-ACCOUNT`

### The wrong condition for the target

Base blobs measure from last modified and snapshots from creation. The service rejects the pair, so the whole policy does not apply.

```
{"rules":[{"name":"wrong","enabled":true,"type":"Lifecycle","definition":{"filters":{"blobTypes":["blockBlob"],"prefixMatch":["logs/"]},"actions":{"baseBlob":{"delete":{"daysAfterCreationGreaterThan":30}}}}}]}
```

Produces: `BLOB-LC-WRONG-CONDITION`

## Common mistakes

### Deleting a blob before its tier's minimum storage duration

**Why it goes wrong.** Cool is 30 days, cold is 90, archive is 180, and leaving early is billed for the remainder anyway. Archiving on day 60 and deleting on day 90 charges 180 days of archive for 30 days of storage, so the rule that looks like a saving is a penalty.

**Instead.** Either delay the delete past the minimum, or skip the intermediate tier entirely for data with that lifetime.

### Using daysAfterLastAccessTimeGreaterThan without enabling access tracking

**Why it goes wrong.** Tracking is off by default. The rule is accepted, validates and deploys, and no blob ever matches, because nothing has a last access time. There is no warning, because the policy itself is legal.

**Instead.** Enable it first with az storage account blob-service-properties update --enable-last-access-tracking true, and expect a further wait: it only records from that moment on.

### Archiving data something still reads

**Why it goes wrong.** Archive is offline. A GET fails until the blob is rehydrated, which takes up to 15 hours at standard priority and costs a rehydration fee on top of the tier price. The error names the tier rather than the blob, so it reads as a permission problem at first.

**Instead.** Use cold for anything that might be read: it is online and its 90 day minimum is still most of the saving.

### Writing a delete rule with no prefixMatch

**Why it goes wrong.** An empty filter is the whole storage account rather than a narrow scope. A retention rule written for one container deletes from all of them, including containers created later by somebody who never saw the policy.

**Instead.** Add a prefixMatch, remembering that the first segment is the CONTAINER name: ["logs/"] means the logs container, not a logs folder in each one.

### Expecting the policy to run when you save it

**Why it goes wrong.** It runs once a day, and up to 48 hours can pass before a new policy takes effect. On a large account the run itself takes time and processes blobs in no particular order.

**Instead.** Check the following day. Delete anything you need gone now directly rather than waiting.

## Related, and why

| Tool | Why |
|---|---|
| [AWS S3 Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/s3-lifecycle-policy-analyzer.md) | for the same question on S3, where the minimum storage durations differ and the transition rules do too |

## Others in Azure

- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure NSG Rule Analyzer](https://www.cloudopstoolkit.com/azure-nsg-rule-analyzer.md): Read an Azure NSG in evaluation order: which rule decides each port, which are never reached, and what the default rules at 65000 already allow.
- [Azure RBAC Role Definition Analyzer](https://www.cloudopstoolkit.com/azure-rbac-role-analyzer.md): Read an Azure custom role and see what it grants. NotActions subtracts from that role alone, so a role written to withhold an action usually withholds it from nobody.
- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
