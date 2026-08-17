# Azure NSG Rule Analyzer

> First match wins, lowest number first. Read an Azure NSG in evaluation order: which rule decides each port, which are never reached, and what the default rules at 65000 already allow.

- Canonical page: https://www.cloudopstoolkit.com/azure-nsg-rule-analyzer/
- Category: Azure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A deny that is never reached

Evaluation stops at the first match, so a catch-all allow at 200 makes the deny at 300 dead. Both are listed in the portal and both look correct.

```
[{"name":"AllowEverything","priority":200,"direction":"Inbound","access":"Allow","protocol":"*","sourceAddressPrefix":"*","sourcePortRange":"*","destinationAddressPrefix":"*","destinationPortRange":"*"},
 {"name":"DenySQL","priority":300,"direction":"Inbound","access":"Deny","protocol":"Tcp","sourceAddressPrefix":"*","sourcePortRange":"*","destinationAddressPrefix":"*","destinationPortRange":"1433"}]
```

Produces: `NSG-UNREACHABLE`

### RDP open to the internet

A source of * is the whole internet, and 3389 is found by scanners within minutes of being exposed

```
[{"name":"AllowRDP","priority":110,"direction":"Inbound","access":"Allow","protocol":"Tcp","sourceAddressPrefix":"*","sourcePortRange":"*","destinationAddressPrefix":"*","destinationPortRange":"3389"}]
```

Produces: `NSG-INTERNET-SENSITIVE-PORT`

### A priority outside the user range

Azure reserves everything below 100 and above 4096 for its own defaults, so this rule will not deploy

```
[{"name":"AllowHTTPS","priority":50,"direction":"Inbound","access":"Allow","protocol":"Tcp","sourceAddressPrefix":"Internet","sourcePortRange":"*","destinationAddressPrefix":"*","destinationPortRange":"443"}]
```

Produces: `NSG-PRIORITY-RANGE`

### An NSG that looks closed

Nothing denies the virtual network, so AllowVnetInBound at 65000 still admits every other subnet and anything peered

```
[{"name":"AllowHTTPS","priority":100,"direction":"Inbound","access":"Allow","protocol":"Tcp","sourceAddressPrefix":"Internet","sourcePortRange":"*","destinationAddressPrefix":"*","destinationPortRange":"443"}]
```

Produces: `NSG-VNET-OPEN-BY-DEFAULT`

## Common mistakes

### Adding a deny rule at a higher number to close something

**Why it goes wrong.** Evaluation stops at the first match and lower numbers go first, so a deny behind an allow is never reached. Both rules are listed in the portal and both look correct, which is why it survives review.

**Instead.** Renumber the deny BELOW the allow, or narrow the allow so it stops matching. The order is the rule.

### Assuming an NSG with no rules is closed

**Why it goes wrong.** `AllowVnetInBound` at 65000 permits everything from the whole virtual network, including every other subnet, anything peered and anything with a VPN route in. It cannot be deleted and it is already in effect.

**Instead.** Write an explicit deny for VirtualNetwork at a high number inside the user range, after the allows that need to keep working.

### Checking one NSG

**Why it goes wrong.** A subnet NSG and a NIC NSG both apply, and both must allow. Inbound is subnet then NIC, outbound is the reverse. An allow in one and nothing in the other is a deny, and each looks correct on its own.

**Instead.** Read the effective security rules on the NIC, which is the flattened view of both. `az network nic list-effective-nsg` prints it.

### Leaving egress alone

**Why it goes wrong.** `AllowInternetOutBound` at 65001 lets anything in the subnet reach any address. That is the path a compromised host uses to fetch a payload and to send data out, and nothing restricts it by default.

**Instead.** Deny outbound inside the user range and allow what is needed. Expect to allow the AzureMonitor and Storage service tags, or the platform's own agents stop working.

### Using `*` as a source and reading it as a restriction

**Why it goes wrong.** `*`, `0.0.0.0/0` and the `Internet` service tag are the same thing in an inbound rule, and only the last reads as though it names something.

**Instead.** Use an address prefix, a service tag that names a real service, or an application security group, which lets a rule name a set of NICs rather than a set of addresses.

## Related, and why

| Tool | Why |
|---|---|
| [Azure RBAC Role Definition Analyzer](https://www.cloudopstoolkit.com/azure-rbac-role-analyzer.md) | for the other half of Azure access: the network says which packets arrive, RBAC says what the caller may then do |
| [GCP Firewall Rule Analyzer](https://www.cloudopstoolkit.com/gcp-firewall-rule-analyzer.md) | if you run both, because GCP breaks a priority tie in favour of the deny and Azure forbids the tie entirely |

## Others in Azure

- [Azure Storage Account Security Analyzer](https://www.cloudopstoolkit.com/azure-storage-account-security-analyzer.md): Check an Azure storage account: shared key access, public blob access, the network default action of Allow, and the soft delete that does not cover overwrites.
- [Azure Blob Lifecycle Policy Analyzer](https://www.cloudopstoolkit.com/azure-blob-lifecycle-policy-analyzer.md): Check an Azure blob lifecycle policy for early deletion penalties, rules that match nothing without access tracking, and deletes with no prefix filter.
- [Azure VM Size Decoder](https://www.cloudopstoolkit.com/azure-vm-size-decoder.md): Read an Azure VM size name: family, vCPUs, and what each feature letter means, including the d that is a temporary disk and the s that is premium storage.
- [Azure Cosmos DB Throughput Calculator](https://www.cloudopstoolkit.com/azure-cosmos-throughput-calculator.md): Work out how many physical partitions a Cosmos container splits into, what one partition key can therefore use, and whether autoscale is cheaper at your utilisation.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
