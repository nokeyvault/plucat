# DKIM Record Checker

> An empty p is a revocation. Check a DKIM key record: the RSA key size read out of the key itself, the empty p that revokes it, and the t=y that asks verifiers to ignore failures.

- Canonical page: https://www.cloudopstoolkit.com/dkim-record-checker/
- Category: Email and DNS
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An empty p

Not a missing value: RFC 6376 defines it as a revocation, so every signature under this selector fails

```
v=DKIM1; k=rsa; p=
```

Produces: `DKIM-REVOKED`

### A 1024-bit key

The size is read out of the key itself, and 1024 verifies everywhere, which is why so many are still published

```
v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCem894SdsUExGt2O8IBiA95grNiyHUbQE4lU43Zd+WJGeesDefAgEVosN7c9JkDFms689P0ZHf0M3Qm/Hd7JOlBkB+iCet0pLoIF2F06WVluuUj5rYKtrreHEUu6qeFDr57otmiDIaPi3Ws8KkVHeXs9f8x1LmbF8Im6NlfqmEqwIDAQAB
```

Produces: `DKIM-KEY-1024`

### Testing mode left in

t=y asks verifiers to ignore failures, so DKIM is configured, visible, and enforcing nothing

```
v=DKIM1; k=rsa; t=y; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu5bV2Kvuw5gYjvwMmnwAzSjH3ptZnEAi12Mma2a6Nx1J/UDOnVsyxk2gXMAjc42za3Lx0sLwntuIS8/rZ5nAXutacGS8fe4zkQjtnehPmoCi4ZMLoRaQh04rcyCmRuj8DYaswXtX2nnisw5p+6OtSIS3/fWyF8hJe/sfFlZfokm5vGFfBqD1jb7xPfHzgP1XiJiRhoUdPo0jFJImMJLVJgRvxwEHTcVmvyMqfviH0ihlRdUkxvBXDS6OqDWZqS+fU7bp+e5njfXNJu4szE9D4V5n2jpYyL6hkXxxKZUGXA3GxXgSLJszchwf0CKiLWWbW56Mx+MrGU51zCEnuEH0bQIDAQAB
```

Produces: `DKIM-TESTING-MODE`

### A private key in DNS

The bytes decode and are not a SubjectPublicKeyInfo, which is what a pasted private key looks like from here

```
v=DKIM1; k=rsa; p=aGVsbG8gd29ybGQ=
```

Produces: `DKIM-KEY-NOT-SPKI`

## Common mistakes

### Reading an empty `p=` as a missing value

**Why it goes wrong.** RFC 6376 defines a key record with an empty p as REVOKED. A verifier does not conclude the record is incomplete, it concludes the key was withdrawn and fails every signature made with that selector. A trimmed value in a DNS interface publishes a revocation that looks like a typo.

**Instead.** Republish the full key if the selector is still in use. If it is genuinely retired, the empty record is the correct way to say so and the signer should stop using it.

### Leaving `t=y` in after the rollout

**Why it goes wrong.** Testing mode asks verifiers not to act on a DKIM failure. The record exists, the signature is attached, and every check that asks whether DKIM is configured says yes, while nothing is enforced.

**Instead.** Remove it once signatures are verifying in the DMARC aggregate reports. It belongs in the first day and nowhere after.

### Rejoining a split key with a space

**Why it goes wrong.** A key over 255 bytes is published as several TXT strings, and the resolver concatenates them with nothing in between. A separator that survives into the value corrupts the base64, and the chunk boundary lands wherever 255 bytes falls, as often inside a tag name as inside the key.

**Instead.** Join the quoted strings with nothing. Whitespace inside the base64 is permitted by the RFC and stripped before decoding; a character that is not base64 is not.

### Publishing an Ed25519 key on its own

**Why it goes wrong.** RFC 8463 defines ed25519-sha256 and support is far from universal. A receiver that does not implement it has a signature it cannot verify, which under a strict DMARC policy with no SPF alignment means the message does not arrive.

**Instead.** Publish an RSA key under a second selector and sign with both. A verifier uses whichever it understands and ignores the other.

## Related, and why

| Tool | Why |
|---|---|
| [DMARC Record Checker](https://www.cloudopstoolkit.com/dmarc-record-checker.md) | because DKIM alone enforces nothing: DMARC is what turns a failed signature into a delivery decision |
| [DNS Record Checker](https://www.cloudopstoolkit.com/dns-record-checker.md) | if the record is not resolving at all, since a long key is several TXT strings and rejoining them wrongly is the usual cause |
| [SPF Record Checker](https://www.cloudopstoolkit.com/spf-record-checker.md) | because SPF and DKIM are the two signals DMARC aligns against, and the ten lookup limit is where SPF stops working |

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
