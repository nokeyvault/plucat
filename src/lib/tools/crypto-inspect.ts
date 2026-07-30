// Four inspectors for cryptographic strings you find in a config, a log or a
// database column and cannot identify by eye.
//
// All four are deliberately PURE and SYNCHRONOUS. None calls Web Crypto, and
// none computes a digest: they read a string and tell you what it is, which is
// the question people actually have when they are looking at one. That keeps the
// whole module harness-testable in node without a DOM, and it keeps the tools
// honest about the one thing they cannot do.
//
// **A hash cannot be reversed.** Every tool here that touches a digest says so,
// because the sites offering to "decode" one are running a lookup table of
// precomputed common inputs, and understanding that is the difference between
// treating a leaked hash as a problem and treating it as a non-event.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to inspect", what),
  findings: [],
});

const stripBom = (s: string): string =>
  s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;

// --- 1. Hash identifier -----------------------------------------------------

/**
 * Digest lengths, and what shares them.
 *
 * Length is the only signal a bare digest carries, and it is ambiguous by
 * design: SHA-256, SHA3-256 and BLAKE2s-256 all produce 32 bytes and are not
 * interchangeable. A tool that names one algorithm for a length is guessing;
 * naming the whole set and saying why they cannot be distinguished is the
 * honest answer.
 */
interface HashCandidate {
  name: string;
  bits: number;
  note: string;
  /** Broken for collision resistance, and why that matters here. */
  weak?: string;
}

const BY_HEX_LENGTH: Record<number, HashCandidate[]> = {
  8: [
    { name: "CRC-32", bits: 32, note: "A checksum, not a hash. Detects accidental corruption and nothing else" },
    { name: "Adler-32", bits: 32, note: "A checksum used by zlib. Weaker than CRC-32 on short inputs" },
  ],
  16: [
    { name: "CRC-64", bits: 64, note: "A checksum" },
    { name: "xxHash64", bits: 64, note: "A fast non-cryptographic hash, for hash tables and dedup" },
  ],
  32: [
    { name: "MD5", bits: 128, note: "Still ubiquitous in file checksums and legacy password stores", weak: "Collisions are trivially producible. It has been broken since 2004 and chosen-prefix collisions since 2019" },
    { name: "MD4", bits: 128, note: "Older, and the basis of the NTLM password hash", weak: "Comprehensively broken" },
    { name: "NTLM", bits: 128, note: "MD4 of the UTF-16LE password, unsalted, uppercase-insensitive in its LM variant", weak: "Unsalted, so one rainbow table covers every account" },
  ],
  40: [
    { name: "SHA-1", bits: 160, note: "Still present in Git object ids and older TLS chains", weak: "A chosen-prefix collision was demonstrated in 2017. Not safe for signatures" },
    { name: "RIPEMD-160", bits: 160, note: "Used in Bitcoin addresses, where it wraps a SHA-256" },
  ],
  56: [{ name: "SHA-224", bits: 224, note: "A truncated SHA-256. Rare in practice" }],
  64: [
    { name: "SHA-256", bits: 256, note: "The default choice for new work" },
    { name: "SHA3-256", bits: 256, note: "A different construction (Keccak), same output size" },
    { name: "BLAKE2s-256", bits: 256, note: "Faster than SHA-256 in software, same size" },
    { name: "SHA-512/256", bits: 256, note: "SHA-512 truncated. Faster than SHA-256 on 64-bit hardware" },
  ],
  96: [{ name: "SHA-384", bits: 384, note: "A truncated SHA-512, common in TLS suites" }],
  128: [
    { name: "SHA-512", bits: 512, note: "Faster than SHA-256 on 64-bit hardware, despite the larger output" },
    { name: "SHA3-512", bits: 512, note: "Keccak construction" },
    { name: "BLAKE2b-512", bits: 512, note: "Fast, and the default in several modern tools" },
    { name: "Whirlpool", bits: 512, note: "Rare" },
  ],
};

export function identifyHash(input: string): AnalysisResult {
  const raw = stripBom(input).trim();
  if (raw === "") return empty("Paste a hash, a digest, or a password hash string.");

  const findings: Finding[] = [];

  // A structured password hash identifies itself, so check that first: it is a
  // completely different answer from a bare digest.
  if (raw.startsWith("$") || raw.startsWith("{")) {
    findings.push(f(
      "HASH-IS-STRUCTURED", "info", "validity",
      "This is a structured password hash, not a bare digest",
      raw.slice(0, 20),
      "The dollar-delimited form carries its own algorithm identifier, cost parameters and salt, so there is no guessing involved. That is the whole point of the format.",
      "Use the password hash inspector, which reads the parameters and tells you whether the cost is adequate.",
    ));
  }

  const cleaned = raw.replace(/^0[xX]/, "").replace(/[\s:-]/g, "");
  const isHex = /^[0-9a-fA-F]+$/.test(cleaned) && cleaned.length > 0;

  if (!isHex) {
    // Base64 is the other common encoding for a digest, and its length maps
    // back to a byte count that people forget to convert.
    const b64 = /^[A-Za-z0-9+/_-]+={0,2}$/.test(raw);
    if (b64) {
      const padding = (raw.match(/=+$/) ?? [""])[0].length;
      const bytes = Math.floor((raw.length * 3) / 4) - padding;
      const candidates = BY_HEX_LENGTH[bytes * 2] ?? [];
      findings.push(f(
        "HASH-BASE64-ENCODED", "info", "validity",
        `Base64, which decodes to ${bytes} bytes`,
        `${bytes * 8} bits`,
        candidates.length > 0
          ? `That length matches ${candidates.map((c) => c.name).join(", ")}. Digests are often stored base64 rather than hex, which halves the string length and is why the character count did not look familiar.`
          : "That length does not match a common digest size, so this may be a key, a MAC, or a truncated value rather than a hash.",
        "Decode it to hex if you need to compare it against a hex digest. The two forms of the same digest look nothing alike.",
      ));
      return {
        verdict: ok(`Base64, ${bytes} bytes`, candidates.map((c) => c.name).join(", ") || "No common digest is this length."),
        findings,
      };
    }
    return {
      verdict: bad(
        "Not a hex or base64 digest",
        "A bare digest is hex or base64. If this is a structured password hash it will start with a dollar sign.",
      ),
      findings,
    };
  }

  const candidates = BY_HEX_LENGTH[cleaned.length];

  if (candidates === undefined) {
    findings.push(f(
      "HASH-UNKNOWN-LENGTH", "medium", "validity",
      `${cleaned.length} hex characters is ${cleaned.length / 2} bytes, which matches no common digest`,
      `${cleaned.length} chars`,
      cleaned.length % 2 !== 0
        ? "An odd number of hex characters cannot be a whole number of bytes, so a character is missing."
        : "This may be a truncated digest, a key, a MAC, an identifier, or a digest from an algorithm with an unusual output size.",
      cleaned.length % 2 !== 0
        ? "Check the value was copied whole. A dropped leading zero is the usual cause."
        : "Check where it came from. Truncating a digest is legitimate and changes its collision resistance, so the original length matters.",
    ));
    return {
      verdict: bad(`${cleaned.length / 2} bytes, unrecognised`, "No common digest has this length."),
      findings,
    };
  }

  // The core honesty: length narrows, it does not identify.
  if (candidates.length > 1) {
    findings.push(f(
      "HASH-LENGTH-AMBIGUOUS", "high", "validity",
      `${candidates.length} algorithms produce ${cleaned.length / 2} bytes and cannot be told apart from the digest alone`,
      `${(cleaned.length / 2) * 8} bits`,
      `${candidates.map((c) => c.name).join(", ")} all output this length. There is no marker inside a digest saying which produced it: the output of a good hash is indistinguishable from random, which is exactly why it carries no metadata.`,
      "Find out from the source. A file checksum published alongside a download says which algorithm; a database column's algorithm is in the code that wrote it. If you genuinely cannot tell, compute all candidates over a known input and compare.",
    ));
  }

  const weak = candidates.filter((c) => c.weak !== undefined);
  // Fires when ANY candidate is broken, not only when all of them are. SHA-1
  // shares its length with RIPEMD-160, and an earlier version required every
  // candidate to be weak, so the SHA-1 warning never appeared.
  if (weak.length > 0) {
    findings.push(f(
      "HASH-WEAK-ALGORITHM", "high", "security",
      weak.length === candidates.length
        ? "Every algorithm of this length is broken for collision resistance"
        : `${weak.map((c) => c.name).join(" and ")} of this length ${weak.length === 1 ? "is" : "are"} broken for collision resistance`,
      weak.map((c) => c.name).join(", "),
      weak.map((c) => `${c.name}: ${c.weak}`).join(" "),
      "For integrity against an adversary, move to SHA-256 or better. For a non-adversarial checksum, detecting accidental corruption, MD5 is still adequate and is not worth a migration on its own.",
    ));
  }

  // The thing people most need to hear.
  findings.push(f(
    "HASH-NOT-REVERSIBLE", "info", "security",
    "A hash cannot be decoded, and the sites offering to do it are running a lookup table",
    "one-way",
    "A digest is a fixed size regardless of input size, so information is destroyed by construction: there are infinitely many inputs for any given output. What a \"hash decoder\" does is look the digest up in a precomputed table of common inputs. That works for `password123` and never for a long random string.",
    "If a leaked digest is unsalted and the input was low-entropy, treat it as disclosed. If it was salted with a slow algorithm, the lookup approach does not apply.",
  ));

  return {
    verdict: ok(
      candidates.length === 1
        ? `${candidates[0].name}, or another ${(cleaned.length / 2) * 8}-bit digest`
        : `${(cleaned.length / 2) * 8} bits: ${candidates.length} candidates`,
      candidates.map((c) => c.name).join(", "),
    ),
    findings,
    formatted: [
      `${cleaned.length / 2} bytes, ${(cleaned.length / 2) * 8} bits`,
      "",
      ...candidates.map((c) => `${c.name.padEnd(14)} ${c.note}${c.weak === undefined ? "" : "\n" + " ".repeat(15) + "WEAK: " + c.weak}`),
      "",
      "Length narrows the field. It never identifies the algorithm.",
    ].join("\n") + "\n",
    formattedLabel: "Candidates",
    formattedApply: false,
  };
}

// --- 2. Password hash inspector ---------------------------------------------

/** Modular crypt format prefixes, and what an adequate cost looks like today. */
const MCF: Record<string, { name: string; note: string }> = {
  "1": { name: "MD5-crypt", note: "1000 iterations, fixed. Obsolete" },
  "2": { name: "bcrypt", note: "The original variant" },
  "2a": { name: "bcrypt", note: "The widely used variant" },
  "2b": { name: "bcrypt", note: "Current, fixes a 2^32 length counter bug in 2a" },
  "2x": { name: "bcrypt", note: "A compatibility variant for a buggy 2a implementation" },
  "2y": { name: "bcrypt", note: "A PHP variant, equivalent to 2b" },
  "5": { name: "SHA-256-crypt", note: "Default 5000 rounds" },
  "6": { name: "SHA-512-crypt", note: "Default 5000 rounds. The Linux shadow default" },
  "argon2i": { name: "Argon2i", note: "Side-channel resistant, weaker against GPUs than id" },
  "argon2d": { name: "Argon2d", note: "GPU resistant, not side-channel resistant" },
  "argon2id": { name: "Argon2id", note: "The recommended hybrid, and the current first choice" },
  "scrypt": { name: "scrypt", note: "Memory-hard, predates Argon2" },
  "pbkdf2": { name: "PBKDF2", note: "FIPS approved, and the weakest of the modern set against GPUs" },
  "pbkdf2-sha256": { name: "PBKDF2-SHA256", note: "FIPS approved" },
  "pbkdf2-sha512": { name: "PBKDF2-SHA512", note: "FIPS approved" },
};

export function inspectPasswordHash(input: string): AnalysisResult {
  const raw = stripBom(input).trim();
  if (raw === "") return empty("Paste a password hash: a $2b$ bcrypt, an $argon2id$, a $6$ shadow entry, or a PBKDF2 string.");

  const findings: Finding[] = [];

  if (!raw.startsWith("$")) {
    // A bare digest as a password hash is the finding, not a parse failure.
    const isHex = /^[0-9a-fA-F]+$/.test(raw);
    if (isHex) {
      findings.push(f(
        "PWHASH-BARE-DIGEST", "critical", "security",
        "A bare digest with no salt and no cost parameter is not a password hash",
        `${raw.length / 2} bytes`,
        "MD5, SHA-1 and SHA-256 are designed to be fast, which is the opposite of what password storage needs. A commodity GPU computes billions of SHA-256 per second, so an unsalted digest of any human-chosen password is recovered in minutes by dictionary attack. No salt also means one precomputed table covers every account at once.",
        "Rehash on next successful login: verify against the old digest, then store an Argon2id or bcrypt hash and drop the old column. That migrates the estate without forcing a password reset.",
      ));
      return {
        verdict: bad("Not a password hash", "A bare digest, with no salt and no work factor."),
        findings,
      };
    }
    return {
      verdict: bad("Unrecognised format", "A modular crypt format hash starts with a dollar sign."),
      findings,
    };
  }

  const parts = raw.split("$").filter((p) => p !== "");
  const id = parts[0] ?? "";
  const known = MCF[id];

  if (known === undefined) {
    return {
      verdict: bad(`Unknown algorithm identifier "${id}"`, "Not a modular crypt format prefix this tool knows."),
      findings: [f(
        "PWHASH-UNKNOWN-ID", "medium", "validity",
        `"${id}" is not a recognised prefix`,
        id,
        "Modular crypt format uses a short identifier between the first two dollar signs. An unrecognised one may be an application-specific format, or a truncated string.",
        "Check the code that produced it.",
      )],
    };
  }

  const lines: string[] = [`Algorithm   ${known.name}`, `Variant     $${id}$  ${known.note}`];

  // bcrypt: the cost is a base-2 logarithm, which is the number people misread.
  if (id.startsWith("2")) {
    const costRaw = parts[1] ?? "";
    const cost = costRaw === "" ? NaN : Number(costRaw);
    lines.push(
      Number.isFinite(cost)
        ? `Cost        ${costRaw}  (2^${costRaw} = ${(2 ** cost).toLocaleString("en-US")} iterations)`
        : "Cost        not stated: the string is truncated or malformed",
    );

    if (Number.isFinite(cost)) {
      if (cost < 10) {
        findings.push(f(
          "PWHASH-BCRYPT-COST-LOW", "critical", "security",
          `A bcrypt cost of ${cost} is far below current guidance`,
          `cost ${cost}`,
          `The cost is a power of two, so each increment doubles the work. ${cost} means ${(2 ** cost).toLocaleString("en-US")} iterations, which modern hardware completes fast enough to make offline cracking practical.`,
          "Use 12 as a floor for new hashes, and rehash on next login. Measure on your own hardware: the target is roughly 250ms per hash, which is slow enough to hurt an attacker and fast enough for a login.",
        ));
      } else if (cost < 12) {
        findings.push(f(
          "PWHASH-BCRYPT-COST-DATED", "medium", "security",
          `A bcrypt cost of ${cost} was adequate a few years ago`,
          `cost ${cost}`,
          "Hardware improves, so a fixed cost weakens over time. This is not urgent and it is worth scheduling.",
          "Raise to 12 or above and rehash on next successful login.",
        ));
      }
      if (cost > 15) {
        findings.push(f(
          "PWHASH-BCRYPT-COST-HIGH", "medium", "reliability",
          `A bcrypt cost of ${cost} takes a noticeable amount of time per verification`,
          `cost ${cost}`,
          "Each increment doubles the work, so this is a denial-of-service surface: an unauthenticated login endpoint that spends seconds of CPU per attempt can be saturated cheaply.",
          "Rate limit login attempts regardless of cost. Above about 14, measure the actual latency before committing.",
        ));
      }
    }

    // The 72-byte truncation, which is invisible and has real consequences.
    findings.push(f(
      "PWHASH-BCRYPT-72-BYTES", "medium", "security",
      "bcrypt silently truncates the password at 72 bytes",
      "72 bytes",
      "Anything past 72 bytes is discarded with no error, so two different long passwords sharing a 72-byte prefix verify identically. This bites hardest when a system pre-hashes to hex first: a SHA-256 hex digest is 64 characters and survives, but a SHA-512 hex digest is 128 and loses half its entropy.",
      "If you pre-hash before bcrypt, use base64 rather than hex to stay under the limit, or use Argon2id which has no such cap. Note bytes rather than characters: a multi-byte password reaches 72 bytes sooner than it looks.",
    ));
  }

  // Argon2: three parameters and the one people get wrong is memory.
  if (id.startsWith("argon2")) {
    const params: Record<string, string> = {};
    for (const seg of parts) {
      for (const kv of seg.split(",")) {
        const [k, v] = kv.split("=");
        if (k !== undefined && v !== undefined) params[k.trim()] = v.trim();
      }
    }
    const m = Number(params.m);
    const t = Number(params.t);
    const p = Number(params.p);
    lines.push(
      `Memory      ${Number.isFinite(m) ? `${m} KiB (${(m / 1024).toFixed(1)} MiB)` : "not stated"}`,
      `Iterations  ${params.t ?? "not stated"}`,
      `Parallelism ${params.p ?? "not stated"}`,
      `Version     ${params.v ?? "not stated"}`,
    );

    if (Number.isFinite(m) && m < 19456) {
      findings.push(f(
        "PWHASH-ARGON2-MEMORY-LOW", "high", "security",
        `${(m / 1024).toFixed(1)} MiB of memory is below the usual minimum recommendation`,
        `m=${m}`,
        "Argon2's resistance to GPU and ASIC attack comes from memory cost, not iteration count. A low memory parameter with high iterations is the common misconfiguration: it costs you latency and does not cost the attacker much, because memory is what they are short of and cycles are not.",
        "A common baseline is 19 MiB with 2 iterations and parallelism 1, or 46 MiB with 1 iteration. Raise memory before raising iterations.",
      ));
    }
    if (Number.isFinite(t) && Number.isFinite(m) && t > 4 && m < 65536) {
      findings.push(f(
        "PWHASH-ARGON2-WRONG-LEVER", "medium", "security",
        "High iterations with low memory is tuning the weaker parameter",
        `t=${t}, m=${m}`,
        "Iterations scale the attacker's cost linearly. Memory scales the hardware they need to parallelise, which is the expensive constraint.",
        "Trade iterations down and memory up for the same latency budget.",
      ));
    }
    if (id === "argon2i") {
      findings.push(f(
        "PWHASH-ARGON2I", "medium", "security",
        "Argon2i is the side-channel resistant variant, and is weaker against GPU attack",
        "argon2i",
        "The three variants make different trade-offs. Argon2i resists side channels, Argon2d resists GPUs, Argon2id does both and is the recommended default for password storage.",
        "Use Argon2id unless you have a specific reason for Argon2i.",
      ));
    }
    if (Number.isFinite(p) && p > 4) {
      findings.push(f(
        "PWHASH-ARGON2-PARALLELISM", "low", "reliability",
        `Parallelism of ${p} needs that many threads available at verification time`,
        `p=${p}`,
        "If the verifying process cannot supply the threads, the hash still verifies and takes proportionally longer. On a constrained container this turns a fast login into a slow one.",
        "Parallelism 1 is a common and safe choice for a web application.",
      ));
    }
  }

  // SHA-crypt and PBKDF2 round counts.
  if (id === "5" || id === "6") {
    const roundsSeg = parts.find((p) => p.startsWith("rounds="));
    const rounds = roundsSeg === undefined ? 5000 : Number(roundsSeg.split("=")[1]);
    lines.push(`Rounds      ${rounds.toLocaleString("en-US")}${roundsSeg === undefined ? "  (default, not stated in the hash)" : ""}`);
    if (rounds < 100000) {
      findings.push(f(
        "PWHASH-SHACRYPT-ROUNDS", "high", "security",
        `${rounds.toLocaleString("en-US")} rounds is low for a fast primitive`,
        `rounds=${rounds}`,
        "SHA-512-crypt is built on a fast hash, so its only defence is round count. The 5000 default dates from a period when that was meaningful and is not now.",
        "Prefer Argon2id or bcrypt for new work. If you must stay on SHA-512-crypt, raise rounds substantially and measure the latency.",
      ));
    }
  }

  if (id.startsWith("pbkdf2")) {
    const iterRaw = parts[1] ?? "";
    const iter = iterRaw === "" ? NaN : Number(iterRaw);
    lines.push(
      Number.isFinite(iter)
        ? `Iterations  ${iter.toLocaleString("en-US")}`
        : "Iterations  not stated: the string is truncated or malformed",
    );
    if (Number.isFinite(iter) && iter < 600000) {
      findings.push(f(
        "PWHASH-PBKDF2-ITERATIONS", "high", "security",
        `${iter.toLocaleString("en-US")} iterations is below current guidance for PBKDF2-SHA256`,
        `${iter}`,
        "PBKDF2 is not memory-hard, so it is the most GPU-friendly of the accepted options and needs a very high iteration count to compensate. Guidance has risen repeatedly and now sits in the high hundreds of thousands.",
        "Raise the count, or move to Argon2id if FIPS compliance is not the reason you are on PBKDF2.",
      ));
    }
  }

  findings.push(f(
    "PWHASH-SALT-PRESENT", "info", "security",
    "The salt is stored in the hash string, and that is correct",
    "salt",
    "A salt is not a secret. Its job is to make every hash unique so one precomputed table cannot cover many accounts, and it has to be readable to verify a password. Keeping it in the same field as the hash is the design, not a leak.",
    "Nothing to change. If you are storing salts in a separate column you have added complexity for no security benefit.",
  ));

  const blocking = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;

  return {
    verdict: blocking === 0
      ? ok(known.name, `Parameters look reasonable. ${known.note}`)
      : bad(`${known.name}, with ${blocking} issue${blocking === 1 ? "" : "s"}`, known.note),
    findings,
    formatted: lines.join("\n") + "\n",
    formattedLabel: "Parameters",
    formattedApply: false,
  };
}
