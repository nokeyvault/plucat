# SPF Record Checker

> Ten lookups and it stops working. Check an SPF record against RFC 7208: the ten DNS lookup limit that silently disables it, mechanisms after all, and the qualifiers that authorise everyone.

- Canonical page: https://www.cloudopstoolkit.com/spf-record-checker/
- Category: Email and DNS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Eleven lookups, so the record is ignored

Over the ten lookup cap. Receivers return a permerror, which means SPF is not evaluated at all: this record stops authorising your own senders as well as blocking anyone else.

```
v=spf1 include:_spf.google.com include:sendgrid.net include:mailgun.org include:servers.mcsv.net include:spf.protection.outlook.com include:amazonses.com include:_spf.salesforce.com include:spf.mandrillapp.com include:helpscoutemail.com mx a ptr ~all
```

Produces: `SPF-LOOKUP-LIMIT`

### A sender added after all

Mechanisms are evaluated left to right and all matches everything, so the include appended at the end is never reached and that sender is not authorised.

```
v=spf1 include:_spf.google.com -all include:sendgrid.net
```

Produces: `SPF-AFTER-ALL`

### The record that authorises the internet

A plus qualifier on all. Every host anywhere passes SPF for this domain, and it hands DMARC alignment to anyone who wants it.

```
v=spf1 include:_spf.google.com +all
```

Produces: `SPF-PLUS-ALL`

### Two records, which is the same as none

RFC 7208 permits exactly one. Two is a permerror, so both stop working, and this usually appears when a second vendor adds its own TXT record.

```
v=spf1 include:_spf.google.com ~all
v=spf1 include:sendgrid.net ~all
```

Produces: `SPF-MULTIPLE`

## Common mistakes

### Adding one more include to a record already near the limit

**Why it goes wrong.** Ten DNS lookups is a hard cap counted recursively through every `include`. Over it is a permerror, and a permerror means receivers ignore SPF completely, so your own mail stops being authorised too.

**Instead.** Flatten the stable includes to `ip4` and `ip6`, which cost nothing, and leave headroom for vendors adding lookups of their own.

### Treating a softfail as protection

**Why it goes wrong.** `~all` asks receivers to accept the message and mark it. On its own it blocks nothing at all.

**Instead.** Use it while you are still finding senders, then move to `-all`, and publish DMARC so a failure becomes a decision.

### Adding a second SPF TXT record for a new vendor

**Why it goes wrong.** RFC 7208 permits exactly one per domain. Two is a permerror, so both records stop working and the mail that breaks is the mail that was already working.

**Instead.** Merge into one record with an `include:` per sender.

### Appending a sender after the `all` mechanism

**Why it goes wrong.** Mechanisms are evaluated left to right and `all` matches everything, so nothing after it is ever reached. The new sender is simply not authorised.

**Instead.** Add it before the `all` mechanism.

### Keeping `ptr` in the record

**Why it goes wrong.** RFC 7208 says it should not be published. It is slow, several large receivers ignore it, and it still costs one of your ten lookups.

**Instead.** Replace it with `ip4`, `ip6` or an `include` for that sender.

## Related, and why

| Tool | Why |
|---|---|
| [DMARC Record Checker](https://www.cloudopstoolkit.com/dmarc-record-checker.md) | because SPF on its own enforces nothing, and DMARC is what turns an SPF failure into a decision |
| [DKIM Record Checker](https://www.cloudopstoolkit.com/dkim-record-checker.md) | because SPF and DKIM are the two signals DMARC aligns against, and a domain usually needs both |
| [DNS Record Checker](https://www.cloudopstoolkit.com/dns-record-checker.md) | if the record is not being read at all, because two SPF TXT records at one name is a permerror and this finds it |

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
