# DNS Record Checker

> Legal syntax, wrong answer. Check a zone file or dig output for the mistakes that parse: a missing trailing dot, a CNAME sharing a name, an MX pointing at an alias, two SPF records.

- Canonical page: https://www.cloudopstoolkit.com/dns-record-checker/
- Category: Email and DNS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An MX with no trailing dot

It becomes mail.example.com.example.com, the zone loads, and mail stops with no error anywhere

```
$ORIGIN example.com.
$TTL 3600
@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300
@ IN NS ns1.example.com.
@ IN NS ns2.example.com.
@ IN MX 10 mail.example.com
```

Produces: `DNS-RELATIVE-TARGET`

### A verification TXT beside a CNAME

RFC 1034 forbids a CNAME sharing a name, so which record answers depends on the resolver asking

```
$ORIGIN example.com.
$TTL 3600
@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300
@ IN NS ns1.example.com.
@ IN NS ns2.example.com.
www IN CNAME cdn.example.net.
www IN TXT "verification=abc123"
```

Produces: `DNS-CNAME-AND-OTHER`

### A second SPF record for a second sender

Two is a permerror, and a permerror means SPF is ignored entirely: adding a sender removed them all

```
$ORIGIN example.com.
$TTL 3600
@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300
@ IN NS ns1.example.com.
@ IN NS ns2.example.com.
@ IN TXT "v=spf1 include:_spf.google.com ~all"
@ IN TXT "v=spf1 include:mailgun.org ~all"
```

Produces: `DNS-MULTIPLE-SPF`

### An MX pointing at an alias

RFC 2181 forbids it, and resolvers disagree about whether to chase it, so it works from wherever you tested

```
$ORIGIN example.com.
$TTL 3600
@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300
@ IN NS ns1.example.com.
@ IN NS ns2.example.com.
mail IN CNAME host.mailprovider.net.
@ IN MX 10 mail.example.com.
```

Produces: `DNS-TARGET-IS-CNAME`

## Common mistakes

### Omitting the trailing dot on a target

**Why it goes wrong.** A name without one is relative, so the origin is appended: `mail.example.com` in an MX becomes `mail.example.com.example.com`. The zone loads, the record serves, and mail stops with no error at any stage.

**Instead.** End every fully qualified name with a dot. A single label with no dots is an ordinary relative name and is usually what was meant.

### Adding a TXT record at a name that already has a CNAME

**Why it goes wrong.** RFC 1034 forbids a CNAME coexisting with any other type. Which record a resolver returns then depends on the resolver, so a domain verification added this way breaks the alias intermittently rather than obviously.

**Instead.** Put the verification record at a different name, or replace the CNAME with the target's own records.

### Publishing a second SPF record for a second sender

**Why it goes wrong.** RFC 7208 makes more than one a permerror, and a permerror means SPF is ignored for the domain entirely. Adding a sender this way removes them all, including the ones that were working.

**Instead.** Merge every mechanism into one v=spf1 record, watching the ten lookup limit as you go.

### Pointing an MX at a CNAME

**Why it goes wrong.** RFC 2181 section 10.3 forbids it. Some resolvers chase the alias anyway and some do not, so it works from wherever you tested it and fails elsewhere, which is the hardest kind of mail problem to reproduce.

**Instead.** Point the MX at a name that has A or AAAA records directly.

### Raising the TTL on an address record and leaving it there

**Why it goes wrong.** The TTL is how long you are committed to the current answer. At a day, a failover is invisible to some clients for a day, and the moment you need it short is a day after the moment you could have shortened it.

**Instead.** Keep address records at a few minutes, or drop them a day ahead of a planned change and raise them again after.

## Related, and why

| Tool | Why |
|---|---|
| [SPF Record Checker](https://www.cloudopstoolkit.com/spf-record-checker.md) | to count the lookups inside an SPF record, because ten is a hard limit and exceeding it makes the record ignored |
| [DKIM Record Checker](https://www.cloudopstoolkit.com/dkim-record-checker.md) | to read the key inside a _domainkey TXT record, which this page checks the shape of but not the contents |

## Others in Email and DNS

- [DMARC Record Checker](https://www.cloudopstoolkit.com/dmarc-record-checker.md): Check a DMARC record against RFC 7489: whether the policy enforces anything, whether reports go anywhere, and whether pct is letting spoofed mail through.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
