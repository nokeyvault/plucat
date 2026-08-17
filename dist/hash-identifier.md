# Hash Identifier

> Length narrows it. Nothing identifies it. Identify a hash from its length, with every algorithm that shares it, because SHA-256, SHA3-256 and BLAKE2s-256 are all 32 bytes.

- Canonical page: https://www.cloudopstoolkit.com/hash-identifier/
- Category: Cryptography
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A 32-byte digest

Four algorithms produce this length and the digest carries nothing to say which

```
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Produces: `HASH-LENGTH-AMBIGUOUS`

### A 16-byte digest

MD5, MD4 and NTLM share this length, and all three are broken

```
d41d8cd98f00b204e9800998ecf8427e
```

Produces: `HASH-WEAK-ALGORITHM`

## Common mistakes

### Treating a digest length as an identification

**Why it goes wrong.** Four common algorithms produce 32 bytes and are not interchangeable. Naming one is picking the most popular and hoping.

**Instead.** Get the algorithm from the source: a published checksum states it, and a database column has it in the code that wrote it.

### Looking for a way to decode a hash

**Why it goes wrong.** A digest is a fixed size regardless of input, so information is destroyed by construction. Decoder sites run a precomputed table of common inputs, which works for weak passwords and never for a long random string.

**Instead.** If a leaked digest is unsalted and the input was low-entropy, treat it as disclosed. Otherwise the lookup approach does not apply.

### Treating MD5 as urgent everywhere it appears

**Why it goes wrong.** Broken means collision resistance: an attacker can produce two inputs with one digest. That destroys signatures and does not affect detecting accidental file corruption.

**Instead.** Migrate signatures and integrity claims. A non-adversarial checksum is not worth a migration on its own.

## Others in Cryptography

- [Hash Generator](https://www.cloudopstoolkit.com/hash-generator.md): Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser.
- [Password Hash Inspector](https://www.cloudopstoolkit.com/password-hash-inspector.md): Read a bcrypt, Argon2, PBKDF2 or shadow hash and get its real cost parameters, plus the bcrypt limit that silently truncates at 72 bytes.
- [Which Algorithm Should I Use?](https://www.cloudopstoolkit.com/which-cryptography-algorithm.md): Which cryptographic algorithm for which job, with real parameters: password storage, API keys, encryption at rest, signing, key derivation, MACs and randomness.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
