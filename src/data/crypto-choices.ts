// "Which algorithm should I use for this?": the answers, with the wrong ones.
//
// Kept as data rather than markup so the page stays a table of decisions rather
// than an essay. Every entry follows the same shape on purpose: the task, one
// recommendation with real parameters, and the choices people actually make
// instead with the reason each is wrong.
//
// The entries that earn this page are not the obvious ones. Everybody has read
// that MD5 is broken. Far fewer know that bcrypt on an API key is a waste of
// CPU, that AES-CBC without a MAC is a decryption oracle, or that HS256 stops
// working the moment a second party needs to verify.

export interface Wrong {
  what: string;
  why: string;
}

export interface Choice {
  /** Anchor, and the key the filter matches on. */
  key: string;
  /** Short label for the jump list. */
  label: string;
  /** The task, phrased the way somebody would search for it. */
  task: string;
  /** The answer, in as few words as possible. */
  answer: string;
  /** Concrete parameters, because "use Argon2" is not actionable. */
  params?: string;
  why: string;
  wrong: Wrong[];
  /** The nuance that makes this entry worth reading. */
  note?: string;
}

export const CHOICES: Choice[] = [
  {
    key: "passwords",
    label: "Storing passwords",
    task: "Store user passwords so a stolen database is not a list of passwords",
    answer: "Argon2id",
    params:
      "OWASP minimum: m = 19 MiB, t = 2, p = 1. Or bcrypt at cost 10 or above, or scrypt at N = 2^17, r = 8, p = 1.",
    why: "A password is low-entropy, people choose them, so the only defence against an offline attack is making each guess expensive. Argon2id is deliberately slow and memory-hard, which defeats the GPU and ASIC parallelism that makes fast hashes useless here. Salting is built in, so identical passwords produce different hashes and one crack does not unlock every account that shared it.",
    wrong: [
      {
        what: "SHA-256, SHA-512, or any plain digest",
        why: "Built to be fast, which is precisely wrong. A modern GPU tries billions of SHA-256 candidates a second. Unsalted, identical passwords also produce identical hashes.",
      },
      {
        what: "MD5, with or without a salt",
        why: "Faster still, and collision-broken on top. There is no configuration that makes it acceptable here.",
      },
      {
        what: "Encrypting instead of hashing",
        why: "Encryption is reversible, so the key becomes a single point of total failure and you now have a key-management problem you did not need. You never need to recover a password, only to check one.",
      },
      {
        what: "Your own scheme of nested hashes and salts",
        why: "Iterating SHA-256 ten thousand times by hand gets the iteration count roughly right and the memory hardness completely wrong, and gets you no review. Use the library.",
      },
    ],
    note: "Raise the cost parameter until hashing takes 250 to 500ms on your own hardware, then revisit it every couple of years. It is meant to hurt.",
  },
  {
    key: "api-keys",
    label: "Storing API keys",
    task: "Store API keys or session tokens you issued yourself",
    answer: "SHA-256, plain and unsalted",
    params: "Store sha256(token). Compare in constant time.",
    why: "This is the case that runs the other way, and it is the one people get wrong by being over-careful. A key you generated is 128+ bits of true randomness, so there is no dictionary to try and no brute force to slow down: the attacker's only option is to guess a random 256-bit value, which is not happening at any speed. A fast hash is entirely sufficient.",
    wrong: [
      {
        what: "bcrypt or Argon2id",
        why: "Costs 250ms of CPU on every single API request to defend against an attack that is already impossible. On a busy endpoint this is a self-inflicted denial of service.",
      },
      {
        what: "Storing the key in plaintext",
        why: "A database leak then hands over working credentials. Hashing costs nothing here and means a leak yields nothing usable.",
      },
      {
        what: "Comparing with ==",
        why: "String comparison short-circuits on the first differing byte, which leaks the correct prefix through timing. Use a constant-time comparison.",
      },
    ],
    note: "The distinction is entropy, not importance. Slow hashing exists to compensate for humans choosing the secret. When you chose it, it is unnecessary.",
  },
  {
    key: "encrypt-at-rest",
    label: "Encrypting stored data",
    task: "Encrypt data at rest, a file, a database column, a backup",
    answer: "AES-256-GCM, or ChaCha20-Poly1305",
    params:
      "A fresh 96-bit nonce per message, never reused with the same key. Store nonce and tag alongside the ciphertext.",
    why: "Both are authenticated encryption, they provide confidentiality and integrity in one construction, so tampering is detected on decryption rather than silently producing wrong plaintext. ChaCha20-Poly1305 is the better choice where there is no AES hardware acceleration, which mostly means older mobile and embedded targets.",
    wrong: [
      {
        what: "AES-CBC without a MAC",
        why: "Unauthenticated. An attacker who can submit ciphertexts and observe whether padding validated can decrypt the whole thing: the padding oracle attack, which has taken down real systems repeatedly.",
      },
      {
        what: "AES-ECB, ever",
        why: "Identical plaintext blocks produce identical ciphertext blocks, so structure survives encryption. The famous encrypted-penguin image is ECB.",
      },
      {
        what: "Reusing a nonce with the same key",
        why: "For GCM this is catastrophic rather than merely weak, it leaks the authentication key and lets an attacker forge messages. Random 96-bit nonces are safe up to around 2^32 messages per key; beyond that use a counter.",
      },
      {
        what: "RSA",
        why: "Asymmetric encryption is for small payloads such as a key, and is thousands of times slower. If you are encrypting data with RSA directly, you want a hybrid scheme instead.",
      },
    ],
  },
  {
    key: "signing",
    label: "Signing tokens",
    task: "Sign a JWT or an API request",
    answer: "EdDSA (Ed25519), or ES256 where support matters",
    params: "RS256 only for interoperating with something that requires it.",
    why: "Asymmetric signing means the verifier needs only the public key, so a compromised verifier cannot mint tokens. Ed25519 is fast, has small keys, and has no parameter choices to get wrong: an unusually pleasant property in cryptography.",
    wrong: [
      {
        what: "HS256 when more than one party verifies",
        why: "It is symmetric, the verification key is the signing key. Every service that can check a token can also issue one, so a single compromised service can mint an admin token.",
      },
      {
        what: "Trusting the alg field in the header",
        why: "The attacker supplies that header. Setting it to none, or to HS256 with your RSA public key as the HMAC secret, defeats a verifier that does not pin the algorithm. Pin it server-side.",
      },
      {
        what: "Rolling your own with hash(secret + message)",
        why: "Length-extension attacks let an attacker append to the message and produce a valid tag without the secret. HMAC exists precisely to prevent this.",
      },
    ],
  },
  {
    key: "integrity",
    label: "File integrity",
    task: "Check a file downloaded intact, or has not been modified",
    answer: "SHA-256",
    why: "Fast, unbroken, and universally available. For integrity against an adversary rather than against corruption, the digest also has to arrive over a channel the attacker does not control: a checksum served from the same compromised host as the file proves nothing at all.",
    wrong: [
      {
        what: "MD5 for security purposes",
        why: "Collisions take seconds. Two different files with the same MD5 can be produced deliberately, so a matching MD5 does not establish the file is the one you wanted.",
      },
      {
        what: "SHA-1",
        why: "Broken in practice since SHAttered in 2017. Git still uses it for object identity, which is addressing rather than defence.",
      },
      {
        what: "CRC32",
        why: "An error-detecting code, not a hash. Trivial to construct a collision, and it is not intended to resist one.",
      },
    ],
    note: "MD5 is still fine for non-adversarial checksums, S3 ETags, cache keys, deduplication, where nobody benefits from a collision.",
  },
  {
    key: "kdf",
    label: "Deriving a key",
    task: "Turn a password or an existing key into encryption keys",
    answer: "Argon2id from a password. HKDF-SHA256 from a key.",
    params: "PBKDF2-HMAC-SHA256 at 600,000 iterations if you are constrained to it.",
    why: "The two cases are different and use different tools. Deriving from a password needs deliberate slowness, because the input is guessable. Deriving from an already-strong key needs only to be a good pseudorandom function, and HKDF is fast because slowness would buy nothing.",
    wrong: [
      {
        what: "Using the password directly as a key",
        why: "AES-256 wants 256 bits of key. A password is neither the right length nor uniformly distributed.",
      },
      {
        what: "sha256(password) as the key",
        why: "One fast hash, so the attacker's cost per guess is one fast hash. That is the whole problem a KDF exists to solve.",
      },
      {
        what: "HKDF from a password",
        why: "HKDF is deliberately fast. Applied to a low-entropy input it offers no resistance to guessing at all.",
      },
    ],
  },
  {
    key: "random",
    label: "Random values",
    task: "Generate a token, a session id, a nonce or a salt",
    answer: "The platform CSPRNG",
    params:
      "crypto.getRandomValues in a browser, crypto.randomBytes in Node, secrets in Python, crypto/rand in Go, SecureRandom in Java. 128 bits (16 bytes) is plenty; 256 for long-lived secrets.",
    why: "A cryptographically secure generator is seeded from the operating system's entropy pool and its output does not reveal its internal state. That last property is the one that matters and the one ordinary PRNGs lack.",
    wrong: [
      {
        what: "Math.random, rand(), or any default PRNG",
        why: "Fast, non-cryptographic, and makes no security claim. V8's Math.random uses xorshift128+, whose internal state can be recovered from a short run of output: after which every future value is predictable.",
      },
      {
        what: "Seeding from the clock or a UUID",
        why: "Both are guessable. Timestamps have far less entropy than they appear to, and a v1 or v7 UUID encodes the time it was made.",
      },
      {
        what: "random_value % alphabet_length",
        why: "Biased unless the alphabet divides the range evenly. Use rejection sampling, or a library function that already does.",
      },
    ],
  },
  {
    key: "mac",
    label: "Authenticating a message",
    task: "Prove a message came from someone holding the shared secret",
    answer: "HMAC-SHA256",
    params: "Compare tags in constant time.",
    why: "HMAC's nested construction is provably secure given a decent hash and is immune to the length-extension problem that breaks naive hash-based schemes. It is what webhook signatures from Stripe, GitHub and everyone else use.",
    wrong: [
      {
        what: "sha256(secret + message)",
        why: "Vulnerable to length extension with SHA-256, an attacker can append data and compute a valid tag without knowing the secret.",
      },
      {
        what: "Encrypting instead of authenticating",
        why: "Encryption without authentication does not prove origin, and unauthenticated ciphertext can often be tampered with meaningfully.",
      },
      {
        what: "Comparing tags with ==",
        why: "Timing leak, same as any secret comparison. Every crypto library ships a constant-time compare.",
      },
    ],
  },
];
