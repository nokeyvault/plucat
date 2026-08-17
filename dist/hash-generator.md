# Hash Generator

> MD5 through SHA-512, and which to trust. Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser.

- Canonical page: https://www.cloudopstoolkit.com/hash-generator/
- Category: Cryptography
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Hashing a password

Why a general-purpose hash is the wrong tool for a password, whatever the algorithm

```
password123
```

Produces: `HASH_NOT_FOR_PASSWORDS`

### MD5 and SHA-1

Both still computed, both broken for anything an attacker can influence

```
hello world
```

Produces: `HASH_MD5_BROKEN`

## Common mistakes

### Hashing passwords with SHA-256

**Why it goes wrong.** General-purpose hashes are designed to be fast, which is exactly wrong for a password. A GPU tries billions of candidates per second against one.

**Instead.** Use bcrypt, scrypt or Argon2. They are deliberately slow and salted, and the cost is tunable as hardware improves.

### Using MD5 to detect tampering

**Why it goes wrong.** Collisions are trivially constructible, so an attacker can produce a different file with the same digest. It is fine as a non-adversarial checksum and useless as a security control.

**Instead.** SHA-256 for anything an attacker could influence.

### Comparing digests with a normal equality check

**Why it goes wrong.** A byte-by-byte comparison returns early on the first difference, which leaks how much of the value matched.

**Instead.** Use a constant-time comparison from your language's crypto library.

## Others in Cryptography

- [Hash Identifier](https://www.cloudopstoolkit.com/hash-identifier.md): Identify a hash from its length, with every algorithm that shares it, because SHA-256, SHA3-256 and BLAKE2s-256 are all 32 bytes.
- [Password Hash Inspector](https://www.cloudopstoolkit.com/password-hash-inspector.md): Read a bcrypt, Argon2, PBKDF2 or shadow hash and get its real cost parameters, plus the bcrypt limit that silently truncates at 72 bytes.
- [Which Algorithm Should I Use?](https://www.cloudopstoolkit.com/which-cryptography-algorithm.md): Which cryptographic algorithm for which job, with real parameters: password storage, API keys, encryption at rest, signing, key derivation, MACs and randomness.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
