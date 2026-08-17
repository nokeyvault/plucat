# Password Hash Inspector

> Is the cost actually adequate?. Read a bcrypt, Argon2, PBKDF2 or shadow hash and get its real cost parameters, plus the bcrypt limit that silently truncates at 72 bytes.

- Canonical page: https://www.cloudopstoolkit.com/password-hash-inspector/
- Category: Cryptography
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Argon2 with too little memory

Memory is what resists GPUs, and raising iterations instead does not compensate

```
$argon2id$v=19$m=4096,t=3,p=1$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG
```

Produces: `PWHASH-ARGON2-MEMORY-LOW`

### A bare SHA-256 as a password hash

No salt and no work factor, so one table covers every account

```
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Produces: `PWHASH-BARE-DIGEST`

## Common mistakes

### Reading bcrypt cost as a linear number

**Why it goes wrong.** It is a power of two. Cost 10 is 1,024 iterations and cost 12 is 4,096, so the gap is four times the attacker cost rather than twenty percent.

**Instead.** Measure on your own hardware and target roughly 250ms per verification. Twelve is a reasonable floor.

### Pre-hashing to hex before bcrypt

**Why it goes wrong.** bcrypt truncates at 72 BYTES with no error. A SHA-512 hex digest is 128 characters, so half the entropy is silently discarded and two different passwords can verify identically.

**Instead.** Pre-hash to base64, which fits, or use Argon2id, which has no cap.

### Raising Argon2 iterations instead of memory

**Why it goes wrong.** Iterations scale the attacker cost linearly. Memory scales the hardware they need to parallelise, which is the expensive constraint. High t with low m costs you latency and them very little.

**Instead.** Raise memory first. Use Argon2id rather than Argon2i for password storage.

## Others in Cryptography

- [Hash Generator](https://www.cloudopstoolkit.com/hash-generator.md): Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser.
- [Hash Identifier](https://www.cloudopstoolkit.com/hash-identifier.md): Identify a hash from its length, with every algorithm that shares it, because SHA-256, SHA3-256 and BLAKE2s-256 are all 32 bytes.
- [Which Algorithm Should I Use?](https://www.cloudopstoolkit.com/which-cryptography-algorithm.md): Which cryptographic algorithm for which job, with real parameters: password storage, API keys, encryption at rest, signing, key derivation, MACs and randomness.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
