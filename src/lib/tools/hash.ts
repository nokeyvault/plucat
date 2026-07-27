// Hash digests, computed in the tab.
//
// SHA-1, SHA-256, SHA-384 and SHA-512 come from WebCrypto. MD5 does not:
// `crypto.subtle` has never supported it and never will, deliberately, so the
// implementation below is bundled. It is here because real work still runs into
// MD5 constantly — S3 ETags, Docker layer digests, ancient checksum files — and
// a tool that refuses to show it just sends people to a worse site.
//
// The roadmap said SHA-1 needed bundling too. It does not: WebCrypto exposes
// SHA-1 for digest, and only rejects it for signing.
//
// This is a generator, but the findings still earn their place. The most common
// reason someone opens a hash tool is to try to reverse one, and saying plainly
// why that does not work is more useful than another row of hex.

import type { AnalysisResult, Finding } from "./findings";

// --- MD5 --------------------------------------------------------------------
// RFC 1321. Kept compact rather than clever; verified against the published
// test vectors, including the empty string.

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = (() => {
  const table = new Uint32Array(64);
  for (let i = 0; i < 64; i++) {
    table[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4_294_967_296);
  }
  return table;
})();

const md5 = (input: Uint8Array): string => {
  const bitLength = input.length * 8;
  const blocks = Math.ceil((input.length + 9) / 64);
  const padded = new Uint8Array(blocks * 64);
  padded.set(input);
  padded[input.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, bitLength >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor(bitLength / 4_294_967_296), true);

  const rotl = (x: number, c: number) => (x << c) | (x >>> (32 - c));

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const words = new Uint32Array(16);

  for (let block = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++) {
      words[i] = view.getUint32(block * 64 + i * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;

      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }

      f = (f + a + MD5_K[i] + words[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotl(f, MD5_SHIFTS[i])) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  // MD5 prints its words little-endian, which is the step most hand-rolled
  // implementations get wrong and why they disagree with `md5sum`.
  const word = (n: number) => {
    let out = "";
    for (let i = 0; i < 4; i++) {
      out += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, "0");
    }
    return out;
  };

  return word(a0) + word(b0) + word(c0) + word(d0);
};

// --- WebCrypto digests ------------------------------------------------------

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");

const WEBCRYPTO_ALGOS = ["SHA-1", "SHA-256", "SHA-384", "SHA-512"] as const;

// --- recognising what was pasted -------------------------------------------

/** Hash lengths in hex characters, for spotting a digest pasted as input. */
const DIGEST_LENGTHS: Record<number, string> = {
  32: "MD5",
  40: "SHA-1",
  56: "SHA-224",
  64: "SHA-256",
  96: "SHA-384",
  128: "SHA-512",
};

/** Prefixes of hashes that are for passwords, and are not plain digests. */
const PASSWORD_HASH = /^\$(2[aby]?|argon2[id]{1,2}|scrypt|6|5|1)\$/;

export const analyzeHash = async (src: string): Promise<AnalysisResult> => {
  // Deliberately not trimmed. A trailing newline changes the digest, which is
  // the single most common reason a hash here disagrees with `sha256sum`, and
  // silently trimming would hide exactly that.
  const raw = src;

  if (raw === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to hash",
        detail:
          "Paste any text. Every digest is computed in this tab, so it is safe to hash something you would not paste elsewhere.",
      },
      findings: [],
    };
  }

  const bytes = new TextEncoder().encode(raw);
  const findings: Finding[] = [];

  const digests: Array<[string, string]> = [["MD5", md5(bytes)]];

  if (typeof crypto !== "undefined" && crypto.subtle) {
    for (const algo of WEBCRYPTO_ALGOS) {
      try {
        digests.push([algo, toHex(await crypto.subtle.digest(algo, bytes))]);
      } catch {
        // Leave it out rather than printing a broken row.
      }
    }
  } else {
    findings.push({
      id: "HASH_NO_WEBCRYPTO",
      severity: "high",
      lens: "reliability",
      title: "WebCrypto is unavailable, so only MD5 could be computed",
      resource: "browser",
      detail:
        "crypto.subtle only exists in a secure context. This page is being served over plain HTTP, or from a file, so the SHA family cannot be computed here.",
      fix: "Open this page over HTTPS.",
    });
  }

  // --- the question people actually came with ------------------------------

  const trimmed = raw.trim();

  if (PASSWORD_HASH.test(trimmed)) {
    findings.push({
      id: "HASH_PASSWORD_HASH_PASTED",
      severity: "info",
      lens: "validity",
      title: "That is already a password hash, and it cannot be reversed",
      resource: "input",
      detail:
        "The $-prefixed format is bcrypt, argon2, scrypt or crypt(3). These are deliberately slow and salted, so there is no lookup table and no reversing them. What you have below is the hash of the hash, which is almost certainly not what you wanted.",
      fix: "If you are checking a password, use the library's verify function rather than re-hashing and comparing strings.",
    });
  } else if (
    DIGEST_LENGTHS[trimmed.length] !== undefined &&
    /^[0-9a-f]+$/i.test(trimmed)
  ) {
    const kind = DIGEST_LENGTHS[trimmed.length];
    findings.push({
      id: "HASH_DIGEST_PASTED",
      severity: "info",
      lens: "validity",
      title: `That looks like a ${kind} digest already`,
      resource: "input",
      detail:
        "Hashing is one-way: the digest is the same size whatever went in, so the original cannot be recovered from it by any tool, here or anywhere. Sites offering to 'decrypt' a hash are looking it up in a table of previously-hashed common inputs, which only works for short or common values.",
      fix: `If you meant to compare two digests, compare them directly. What is below is the hash of the ${kind} string you pasted, not its input.`,
    });
  }

  // --- algorithm guidance ---------------------------------------------------

  findings.push({
    id: "HASH_MD5_BROKEN",
    severity: "medium",
    lens: "security",
    title: "MD5 is broken for anything security-related",
    resource: "MD5",
    detail:
      "Collisions have been practical since 2004 and can now be produced in seconds, so MD5 cannot show that a file has not been tampered with. It is still fine as a non-security checksum, which is why S3 ETags and old package manifests still use it.",
    fix: "Use SHA-256 for integrity that has to survive an adversary. Keep MD5 only where you are matching someone else's existing MD5.",
  });

  findings.push({
    id: "HASH_SHA1_BROKEN",
    severity: "medium",
    lens: "security",
    title: "SHA-1 is broken too",
    resource: "SHA-1",
    detail:
      "SHAttered produced a real collision in 2017 and the cost has fallen since. Git still uses SHA-1 for object ids, which is about addressing rather than defending against a forger.",
    fix: "Use SHA-256 or better for signatures, certificates and anything an attacker would gain from colliding.",
  });

  // Short, single-line, no spaces: this is what a password looks like, and the
  // wrong thing to do with it is exactly what this page just did.
  const looksLikePassword =
    trimmed.length > 0 &&
    trimmed.length <= 64 &&
    !trimmed.includes("\n") &&
    !/\s/.test(trimmed) &&
    !DIGEST_LENGTHS[trimmed.length];

  if (looksLikePassword) {
    findings.push({
      id: "HASH_NOT_FOR_PASSWORDS",
      severity: "high",
      lens: "security",
      title: "If that is a password, none of these digests is the right way to store it",
      resource: "input",
      detail:
        "SHA-256 is built to be fast, which is the wrong property here: a GPU tries billions of candidates a second against a stolen database. Unsalted digests are also identical for identical passwords, so one crack breaks every account that shared it.",
      fix: "Use bcrypt, scrypt or Argon2id, which are deliberately slow and salted per user. Every mainstream language has one in its standard library or a first-party package.",
    });
  }

  // --- output ---------------------------------------------------------------

  const width = Math.max(...digests.map(([name]) => name.length));
  const table = digests
    .map(([name, value]) => `${name.padEnd(width)}  ${value}`)
    .join("\n");

  const trailing = raw.endsWith("\n");

  return {
    verdict: {
      ok: true,
      title: `Hashed ${bytes.length.toLocaleString("en-US")} byte${bytes.length === 1 ? "" : "s"}`,
      detail: `${digests.length} digests, computed in this tab. Input was read as UTF-8${
        trailing
          ? ", and it ends with a newline, which is included in the hash the way a file's would be"
          : ", with no trailing newline added"
      }.`,
    },
    findings,
    formatted: table,
    formattedLabel: "Digests",
    formattedNote: trailing
      ? "Your input ends with a newline and it was hashed. `echo text | sha256sum` adds one too; `echo -n` does not. That difference is almost always why two tools disagree."
      : "No trailing newline was added. `echo text | sha256sum` appends one, so it will give a different digest than this unless you use `echo -n` or `printf`.",
    formattedApply: false,
  };
};
