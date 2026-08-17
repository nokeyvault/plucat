# Which Algorithm Should I Use?

> The right one, and the wrong ones. Which cryptographic algorithm for which job, with real parameters: password storage, API keys, encryption at rest, signing, key derivation, MACs and randomness.

- Canonical page: https://www.cloudopstoolkit.com/which-cryptography-algorithm/
- Category: Cryptography
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Choosing an algorithm before the threat model

**Why it goes wrong.** The right primitive depends on what you are defending against. Encryption does not give integrity, hashing does not give secrecy, and signing does not give confidentiality.

**Instead.** State the property you need first, then pick.

### Using a general-purpose hash for passwords

**Why it goes wrong.** SHA-256 is designed to be fast, which is exactly wrong here. A GPU tries billions of candidates a second.

**Instead.** bcrypt, scrypt or Argon2, which are deliberately slow and salted.

### Implementing the construction yourself

**Why it goes wrong.** The primitive is rarely the weakness. Mode of operation, IV reuse, padding and key management are where real breaks happen.

**Instead.** Use a vetted library at the highest level it offers, such as libsodium's secretbox rather than raw AES.

## Others in Cryptography

- [Hash Generator](https://www.cloudopstoolkit.com/hash-generator.md): Generate MD5, SHA-1, SHA-256, SHA-384 and SHA-512 digests of any text in your browser.
- [Hash Identifier](https://www.cloudopstoolkit.com/hash-identifier.md): Identify a hash from its length, with every algorithm that shares it, because SHA-256, SHA3-256 and BLAKE2s-256 are all 32 bytes.
- [Password Hash Inspector](https://www.cloudopstoolkit.com/password-hash-inspector.md): Read a bcrypt, Argon2, PBKDF2 or shadow hash and get its real cost parameters, plus the bcrypt limit that silently truncates at 72 bytes.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
