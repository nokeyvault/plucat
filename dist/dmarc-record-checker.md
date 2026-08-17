# DMARC Record Checker

> p=none protects nothing. Check a DMARC record against RFC 7489: whether the policy enforces anything, whether reports go anywhere, and whether pct is letting spoofed mail through.

- Canonical page: https://www.cloudopstoolkit.com/dmarc-record-checker/
- Category: Email and DNS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Monitoring that monitors nothing

p=none with no rua. Nothing is enforced and no reports are collected, so there is never any information on which to raise the policy.

```
v=DMARC1; p=none
```

Produces: `DMARC-NO-RUA`

### A reject policy that mostly does not reject

pct applies only to the policy and never to reporting, so three quarters of spoofed mail falls back to the weaker policy and is likely delivered.

```
v=DMARC1; p=reject; pct=25; rua=mailto:dmarc@example.com; sp=reject
```

Produces: `DMARC-PARTIAL-REJECT`

### A bare address in rua

RFC 7489 requires a URI. A bare address is a syntax error and the record can be discarded entirely, which leaves the domain with no policy.

```
v=DMARC1; p=quarantine; rua=dmarc@example.com
```

Produces: `DMARC-RUA-SCHEME`

### Enforcing, with subdomains left implicit

Inheritance is usually right and worth stating. A subdomain nobody watches is the easiest way to spoof a brand.

```
v=DMARC1; p=reject; rua=mailto:dmarc@example.com
```

Produces: `DMARC-NO-SP`

## Common mistakes

### Publishing `p=none` and considering DMARC done

**Why it goes wrong.** Monitoring mode enforces nothing. Every message that fails DMARC is delivered exactly as before, so the domain is as spoofable as it was without a record.

**Instead.** Read the aggregate reports until every legitimate sender aligns, then move to quarantine and then reject.

### Publishing a policy with no `rua` address

**Why it goes wrong.** Aggregate reports are the only thing that tells you which senders would break under enforcement. Without them there is never a safe moment to raise the policy.

**Instead.** Add `rua=mailto:` before anything else. Reports are daily XML, so a processing service is worth having.

### Leaving `pct` below 100 on a reject policy

**Why it goes wrong.** `pct` applies only to the policy, never to reporting. `pct=25` with `p=reject` means three quarters of spoofed mail falls back to the weaker policy and has a good chance of arriving.

**Instead.** Use it to roll out, then remove it. A record left at `pct=25` is not enforcing.

### Expecting an SPF pass to be a DMARC pass

**Why it goes wrong.** DMARC checks ALIGNMENT: whether the domain that passed SPF matches the From header the recipient sees. A vendor sending as you with their own return path passes SPF and fails DMARC.

**Instead.** Check alignment in the aggregate reports, and use DKIM signing with your own domain for vendors that cannot align SPF.

### Omitting `sp` and assuming subdomains are covered

**Why it goes wrong.** They inherit `p`, which is usually right and is worth stating. Inheritance also silently breaks any subdomain that sends mail it cannot align, and a subdomain nobody watches is the easiest way to spoof a brand.

**Instead.** Set `sp=reject` explicitly if no subdomain sends mail.

## Related, and why

| Tool | Why |
|---|---|
| [SPF Record Checker](https://www.cloudopstoolkit.com/spf-record-checker.md) | because DMARC checks SPF alignment, and an SPF record over the lookup limit fails it for every sender |
| [DKIM Record Checker](https://www.cloudopstoolkit.com/dkim-record-checker.md) | to check the key the DKIM half of this policy depends on, including whether it has been revoked by an empty p |

## Others in Email and DNS

- [DNS Record Checker](https://www.cloudopstoolkit.com/dns-record-checker.md): Check a zone file or dig output for the mistakes that parse: a missing trailing dot, a CNAME sharing a name, an MX pointing at an alias, two SPF records.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
