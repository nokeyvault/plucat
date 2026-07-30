// Harness for the hash identifier and the password hash inspector.
//
// The three things most worth asserting:
//
//   1. **Length narrows, it never identifies.** The tool must name the WHOLE
//      candidate set for a digest length, not pick one. A checker that accepts
//      "64 hex characters means SHA-256" passes a naive test and is wrong: SHA3-256
//      and BLAKE2s-256 are the same length and not interchangeable.
//
//   2. **Real hash strings, not invented ones.** Every fixture below is a
//      genuine output shape: a bcrypt string with its 22-character base64 salt,
//      an Argon2 string with its comma-separated parameters. A plausible-looking
//      sample teaches a format that does not exist.
//
//   3. **The security findings fire on the shape that has them, and not
//      otherwise.** A cost warning on every bcrypt hash trains people to ignore
//      it, so every positive assertion has a negative control at a good cost.
//
// Run:
//   npx esbuild src/lib/tools/__check-crypto-inspect.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/ci.mjs" \
//     && node "$TEMP/ci.mjs"

import { identifyHash, inspectPasswordHash } from "./crypto-inspect";
import type { AnalysisResult } from "./findings";

const failures: string[] = [];
let pass = 0;
const same = (l: string, a: unknown, b: unknown) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass += 1;
  else failures.push(`${l}\n       expected ${JSON.stringify(b)}\n       got      ${JSON.stringify(a)}`);
};
const ok = (l: string, c: boolean) => { if (c) pass += 1; else failures.push(l); };
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const hit = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} fires`, has(r, id));
const miss = (l: string, r: AnalysisResult, id: string) => ok(`${l}: ${id} does NOT fire`, !has(r, id));
const NL = String.fromCharCode(10);
const body = (r: AnalysisResult) => (r.formatted ?? "") + r.verdict.title + r.verdict.detail;

const ALL: Array<[string, (i: string) => AnalysisResult]> = [
  ["identify", identifyHash], ["password", inspectPasswordHash],
];

// ===========================================================================
// 1. Hash identification: real digests, at every common length
// ===========================================================================

// Genuine digests of the empty string, which is the one input whose digest is
// published everywhere and so can be checked independently.
const MD5_EMPTY = "d41d8cd98f00b204e9800998ecf8427e";
const SHA1_EMPTY = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
const SHA256_EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const SHA512_EMPTY =
  "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce" +
  "47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e";

same("MD5 length is 32 hex characters", MD5_EMPTY.length, 32);
same("SHA-1 length is 40", SHA1_EMPTY.length, 40);
same("SHA-256 length is 64", SHA256_EMPTY.length, 64);
same("SHA-512 length is 128", SHA512_EMPTY.length, 128);

// The core assertion: the whole candidate set is named, not one guess.
const sha256 = identifyHash(SHA256_EMPTY);
ok("a 32-byte digest names SHA-256", body(sha256).includes("SHA-256"));
ok("and also names SHA3-256", body(sha256).includes("SHA3-256"));
ok("and also names BLAKE2s-256", body(sha256).includes("BLAKE2s-256"));
hit("and says the length is ambiguous", sha256, "HASH-LENGTH-AMBIGUOUS");
ok("the verdict does NOT claim a single algorithm", !/^SHA-256$/.test(sha256.verdict.title));

const sha512 = identifyHash(SHA512_EMPTY);
ok("a 64-byte digest names SHA-512", body(sha512).includes("SHA-512"));
ok("and BLAKE2b-512", body(sha512).includes("BLAKE2b-512"));
hit("64 bytes is ambiguous too", sha512, "HASH-LENGTH-AMBIGUOUS");

// MD5 and SHA-1 must be reported as broken, and the reason must be specific.
const md5 = identifyHash(MD5_EMPTY);
hit("MD5 length is flagged as weak", md5, "HASH-WEAK-ALGORITHM");
ok("and NTLM is named as sharing the length", body(md5).includes("NTLM"));
const sha1 = identifyHash(SHA1_EMPTY);
hit("SHA-1 length is flagged as weak", sha1, "HASH-WEAK-ALGORITHM");
ok("and RIPEMD-160 is named", body(sha1).includes("RIPEMD-160"));
// SHA-256 is not broken, so the weak warning must NOT fire. This is the control
// that stops the finding becoming noise on every input.
miss("SHA-256 is not flagged as weak", sha256, "HASH-WEAK-ALGORITHM");
miss("SHA-512 is not flagged as weak", sha512, "HASH-WEAK-ALGORITHM");

// The irreversibility note is the point of the tool and must always appear.
hit("irreversibility is always stated", sha256, "HASH-NOT-REVERSIBLE");
hit("even for MD5", md5, "HASH-NOT-REVERSIBLE");

// Paste shapes.
same("a 0x prefix is stripped", identifyHash("0x" + SHA256_EMPTY).verdict.ok, true);
same("colons are stripped", identifyHash(SHA1_EMPTY.replace(/(..)/g, "$1:").slice(0, -1)).verdict.ok, true);
ok("uppercase hex works", identifyHash(SHA256_EMPTY.toUpperCase()).verdict.ok);

// Lengths that are not digests.
hit("an odd character count is reported", identifyHash("abc"), "HASH-UNKNOWN-LENGTH");
// 22 bytes matches no common digest. 20 would be SHA-1, which is why the
// first version of this assertion was testing the wrong length.
hit("an unusual byte count is reported", identifyHash("aa".repeat(22)), "HASH-UNKNOWN-LENGTH");
miss("a real digest length is not", sha256, "HASH-UNKNOWN-LENGTH");

// Base64 digests: the length maps back to bytes, which people forget.
const b64sha256 = identifyHash("47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=");
hit("base64 is recognised", b64sha256, "HASH-BASE64-ENCODED");
ok("and the byte count is 32", b64sha256.verdict.title.includes("32 bytes"));

// A structured hash is a different answer, not a digest.
hit("a bcrypt string is recognised as structured", identifyHash("$2b$12$abcdefghijklmnopqrstuv"), "HASH-IS-STRUCTURED");
miss("a bare digest is not", sha256, "HASH-IS-STRUCTURED");

// ===========================================================================
// 2. Password hashes: real strings, and the cost thresholds
// ===========================================================================

// Genuine bcrypt shape: $2b$ + cost + $ + 22 chars of salt + 31 chars of hash.
const bc = (cost: string) =>
  `$2b$${cost}$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy`;

const bc12 = inspectPasswordHash(bc("12"));
ok("bcrypt is identified", bc12.verdict.title.includes("bcrypt"));
ok("the cost is shown as a power of two", body(bc12).includes("2^12"));
ok("and expanded to an iteration count", body(bc12).includes("4,096"));
miss("cost 12 is not flagged as low", bc12, "PWHASH-BCRYPT-COST-LOW");
miss("cost 12 is not flagged as dated", bc12, "PWHASH-BCRYPT-COST-DATED");
ok("cost 12 passes", bc12.verdict.ok);

hit("cost 8 is critical", inspectPasswordHash(bc("08")), "PWHASH-BCRYPT-COST-LOW");
hit("cost 10 is dated", inspectPasswordHash(bc("10")), "PWHASH-BCRYPT-COST-DATED");
miss("cost 10 is not critical", inspectPasswordHash(bc("10")), "PWHASH-BCRYPT-COST-LOW");
hit("cost 18 is a denial-of-service surface", inspectPasswordHash(bc("18")), "PWHASH-BCRYPT-COST-HIGH");
miss("cost 12 is not", bc12, "PWHASH-BCRYPT-COST-HIGH");

// The 72-byte truncation applies to every bcrypt hash, so it always fires.
hit("the 72-byte limit is always stated", bc12, "PWHASH-BCRYPT-72-BYTES");
ok("and it says bytes, not characters", body(bc12).includes("72 bytes") || bc12.findings.some((f) => f.detail.includes("bytes rather than characters") || f.fix.includes("bytes rather than characters")));

// Argon2: the parameters, and the memory-versus-iterations point.
const argonGood = "$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG";
const ag = inspectPasswordHash(argonGood);
ok("Argon2id is identified", ag.verdict.title.includes("Argon2id"));
ok("memory is shown in MiB", body(ag).includes("64.0 MiB"));
miss("64 MiB is not flagged as low", ag, "PWHASH-ARGON2-MEMORY-LOW");
ok("a well-configured Argon2 passes", ag.verdict.ok);

const argonLow = "$argon2id$v=19$m=4096,t=3,p=1$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG";
hit("4 MiB is flagged", inspectPasswordHash(argonLow), "PWHASH-ARGON2-MEMORY-LOW");

// The wrong-lever finding: high iterations do not compensate for low memory.
const argonWrongLever = "$argon2id$v=19$m=8192,t=20,p=1$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG";
hit("high t with low m is flagged", inspectPasswordHash(argonWrongLever), "PWHASH-ARGON2-WRONG-LEVER");
miss("good parameters are not", ag, "PWHASH-ARGON2-WRONG-LEVER");

hit("argon2i is noted as the weaker variant for passwords",
  inspectPasswordHash(argonGood.replace("argon2id", "argon2i")), "PWHASH-ARGON2I");
miss("argon2id is not", ag, "PWHASH-ARGON2I");

// SHA-crypt, including the implicit default rounds.
const shadow = "$6$rounds=5000$usesomesillystri$D4IrlHR5ynUwBQZuXR5.gYW3G5cB1yZbHRZ.q6RmVCEQBrLIhkFqK5cKlvGWNXgN.hVGaCPNaVzMPPnJHNUb61";
const sh = inspectPasswordHash(shadow);
ok("SHA-512-crypt is identified", sh.verdict.title.includes("SHA-512-crypt"));
hit("5000 rounds is flagged as low", sh, "PWHASH-SHACRYPT-ROUNDS");
// Without an explicit rounds= the default is 5000 and must still be reported.
const shadowNoRounds = "$6$usesomesillystri$D4IrlHR5ynUwBQZuXR5.gYW3G5cB1yZbHRZ";
hit("the implicit 5000 default is still flagged", inspectPasswordHash(shadowNoRounds), "PWHASH-SHACRYPT-ROUNDS");
ok("and is marked as a default rather than stated", body(inspectPasswordHash(shadowNoRounds)).includes("default"));

// PBKDF2 needs a very high count because it is not memory-hard.
hit("100k PBKDF2 iterations is flagged", inspectPasswordHash("$pbkdf2-sha256$100000$c2FsdA$aGFzaA"), "PWHASH-PBKDF2-ITERATIONS");
miss("700k is not", inspectPasswordHash("$pbkdf2-sha256$700000$c2FsdA$aGFzaA"), "PWHASH-PBKDF2-ITERATIONS");

// The salt-is-not-a-secret note, which corrects a common misconception.
hit("the salt note always appears", bc12, "PWHASH-SALT-PRESENT");

// A bare digest used as a password hash is the critical case.
const bare = inspectPasswordHash(SHA256_EMPTY);
hit("a bare SHA-256 is critical", bare, "PWHASH-BARE-DIGEST");
ok("and does not pass", !bare.verdict.ok);
ok("and the fix is rehash-on-login rather than a password reset",
  bare.findings.some((f) => f.id === "PWHASH-BARE-DIGEST" && /next successful login|next login/.test(f.fix)));

same("an unknown prefix is reported",
  inspectPasswordHash("$nope$1$abc").verdict.title.includes("Unknown algorithm"), true);

// ===========================================================================
// 3. Nothing throws, nothing renders junk
// ===========================================================================

const NASTY = [
  "", " ", NL, "$", "$$", "$2b$", "$2b$$", "$argon2id$", "$argon2id$m=", "$6$",
  "0x", "z", "abc", "=", "==", "$pbkdf2$", "$2b$xx$abc", "$argon2id$v=19$m=abc,t=x,p=y$s$h",
  String.fromCharCode(0xfeff), "0".repeat(200), "$".repeat(20),
];

let threw = 0;
let junk = 0;
for (const [name, fn] of ALL) {
  for (const input of NASTY) {
    let r: AnalysisResult;
    try {
      r = fn(input);
    } catch (e) {
      failures.push(`${name} threw on ${JSON.stringify(input)}: ${String(e)}`);
      threw += 1;
      continue;
    }
    const text = body(r) + r.findings.map((f) => f.title + f.detail + f.fix).join("");
    if (/NaN|Infinity|\[object Object\]|undefined/.test(text)) {
      failures.push(`${name} rendered junk for ${JSON.stringify(input)}`);
      junk += 1;
    }
    if (typeof r.verdict.title !== "string" || r.verdict.title.trim() === "") {
      failures.push(`${name} returned a blank verdict for ${JSON.stringify(input)}`);
    }
  }
}
same("nothing throws on hostile input", threw, 0);
same("no NaN, Infinity, undefined or [object Object] reaches the reader", junk, 0);

// No tool here may ever echo a plausible plaintext for a digest, because it
// cannot know one. Asserted so a future "helpful" lookup table cannot creep in.
for (const input of [MD5_EMPTY, SHA1_EMPTY, SHA256_EMPTY]) {
  const text = body(identifyHash(input)).toLowerCase();
  ok(`no plaintext is suggested for ${input.slice(0, 8)}`,
    !/the (plain ?text|original|input) (is|was)/.test(text));
}

// ---------------------------------------------------------------------------

console.log("");
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} crypto inspect checks passed`
    : `${pass}/${pass + failures.length} passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
