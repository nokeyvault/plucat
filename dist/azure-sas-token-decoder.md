# Azure Storage SAS Token Decoder

> It cannot be revoked. Decode an Azure Storage SAS token: what it grants, when it expires in UTC, and whether it can be revoked at all without rotating the account key.

- Canonical page: https://www.cloudopstoolkit.com/azure-sas-token-decoder/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A multi-year token that cannot be revoked

An account SAS signed with the storage account key, valid for years, granting write and delete. There is no way to invalidate it except rotating the key and breaking every other client.

```
https://acct.blob.core.windows.net/c/f.pdf?sv=2022-11-02&ss=bfqt&srt=sco&sp=rwdlacupiytfx&se=2031-12-31T23:59:59Z&spr=https&sig=REDACTED
```

Produces: `AZ-SAS-LONG-EXPIRY`

### Plain HTTP permitted

The token travels in the query string, so a single HTTP request puts the whole credential on the wire in the clear and into every proxy log on the path.

```
sv=2022-11-02&sr=b&sp=r&se=2030-01-01T00:00:00Z&spr=https,http&sig=REDACTED
```

Produces: `AZ-SAS-HTTP-ALLOWED`

### Service-level access on an account SAS

srt includes s, so this token can list every container in the account rather than reaching the one object it was issued for.

```
sv=2022-11-02&ss=b&srt=sco&sp=rl&se=2030-01-01T00:00:00Z&spr=https&sip=10.0.0.0-10.0.0.255&sig=REDACTED
```

Produces: `AZ-SAS-SERVICE-LEVEL`

## Common mistakes

### Treating a SAS as revocable

**Why it goes wrong.** An account or service SAS is signed with the storage account key, so the only way to invalidate one is to rotate that key, which breaks every other client at the same moment.

**Instead.** Use a user delegation SAS, which is revocable by revoking the delegation key and is capped at seven days, or issue under a stored access policy.

### Setting a long expiry because reissuing is inconvenient

**Why it goes wrong.** Combined with there being no revocation, a multi-year token is a multi-year credential. It travels in a URL, so it lands in browser history, proxy logs and support tickets.

**Instead.** Hours or days. If something genuinely needs long-lived access, that is what a managed identity is for.

### Omitting `spr=https`

**Why it goes wrong.** The token is in the query string, so one plain HTTP request puts the entire credential on the wire in the clear and into every proxy log on the path.

**Instead.** Always set `spr=https`.

### Including `s` in `srt` on an account SAS

**Why it goes wrong.** Service-level access includes listing every container in the account. A token intended for one blob can then enumerate everything the account holds.

**Instead.** `srt=o` for a single object, or `srt=co` if listing within a container is needed.

### Setting `st` to the current instant

**Why it goes wrong.** Clock skew between the issuer and Azure produces intermittent 403s that look exactly like an expired token.

**Instead.** Omit `st`, or set it a few minutes in the past.

## Related, and why

| Tool | Why |
|---|---|
| [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md) | for the account behind the token, where shared key access is what makes a SAS possible at all |

## Others in Azure

- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.
- [Azure Resource Name Validator](https://www.cloudopstoolkit.com/azure-resource-name-validator.md): Check Azure resource names against their own provider's rules: length, character set, and which types are globally unique because they become DNS labels.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
