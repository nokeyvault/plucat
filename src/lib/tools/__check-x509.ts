// x509 harness: the certificate century traps.
//
// README.md describes this file in the present tense and it did not exist. The
// coverage was lost when __check.ts was repurposed, and an audit that re-probed
// x509.ts afterwards found it correct: the point is not that the parser is
// wrong today, it is that nothing in the tree would say when it stopped being.
// A wrong expiry date is among the worst answers this site can give, because it
// is confidently wrong and nobody re-checks a date a tool printed.
//
// Two traps, and both are asserted here:
//
//   UTCTime carries a two-digit year, and RFC 5280 pins 50 and above to 19xx.
//   Read the other way, a 2049 expiry lands in 1949 and the tool reports a
//   valid certificate as a century expired.
//
//   A certificate valid past 2049 must be encoded as GeneralizedTime instead,
//   which is a different tag and a different length. A UTCTime-only parser
//   reads it as garbage or as a date 100 years out.
//
// The certificates come from OpenSSL and every date is compared against Node's
// own X509Certificate, never against a date written by hand here. A hand-
// written expectation is only as good as the author's understanding of the
// pivot, which is the exact thing under test.
//
// The pivot pair is produced by patching the two year digits of the notAfter
// UTCTime in a real certificate. UTCTime is a fixed 13 bytes, so overwriting
// YY in place changes no length anywhere in the structure. It invalidates the
// signature, which neither this parser nor Node's checks when parsing, and it
// is the only way to reach a 19xx expiry: OpenSSL cannot be asked for one.
//
// Requires OpenSSL on PATH. Skips with a loud message rather than failing if it
// is absent, since a missing tool is not a broken parser.
//
// Run:
//   npx esbuild src/lib/tools/__check-x509.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/x509.mjs" \
//     && node "$TEMP/x509.mjs"

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { parsePem, parseCertificate, pemToDer, splitPemBlocks, daysUntil } from "./x509";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
    console.log(`ok    ${label}`);
  } else {
    failures.push(`${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};

// --- openssl ----------------------------------------------------------------
//
// execFileSync rather than a shell: under Git Bash on Windows a `-subj` value
// beginning with / is rewritten into a Windows path before openssl ever sees
// it, and the command fails with a subject-format error that reads like a
// quoting mistake. Bypassing the shell removes the problem rather than escaping
// around it.

const openssl = (args: string[], cwd: string): string =>
  execFileSync("openssl", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let available = true;
try {
  execFileSync("openssl", ["version"], { stdio: "ignore" });
} catch {
  available = false;
}

if (!available) {
  console.log(
    "\nSKIPPED: openssl is not on PATH, so no certificates could be generated.\n" +
      "This harness asserts nothing without it. Install OpenSSL and re-run.\n",
  );
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "plucat-x509-"));

try {
  openssl(
    ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-out", "k.pem"],
    dir,
  );

  const makeCert = (file: string, days: number, cn: string) =>
    openssl(
      ["req", "-x509", "-key", "k.pem", "-out", file, "-days", String(days), "-subj", `/CN=${cn}/O=Example`],
      dir,
    );

  // 2027-ish: comfortably UTCTime. And ~34 years out, which is past 2049 and
  // therefore GeneralizedTime. The exact dates move with the clock, which is
  // why nothing here hard-codes one.
  makeCert("short.pem", 365, "short.example.com");
  makeCert("long.pem", 12500, "long.example.com");

  const shortPem = readFileSync(join(dir, "short.pem"), "utf8");
  const longPem = readFileSync(join(dir, "long.pem"), "utf8");

  // --- the encodings are actually the two under test ------------------------
  //
  // If OpenSSL ever emitted UTCTime for both, every assertion below would still
  // pass while testing one code path twice. Asserted rather than assumed.

  const asn1 = (file: string) => openssl(["asn1parse", "-in", file], dir);
  check(
    "the short certificate really is UTCTime encoded",
    /UTCTIME/.test(asn1("short.pem")) && !/GENERALIZEDTIME/.test(asn1("short.pem")),
    asn1("short.pem").match(/(UTCTIME|GENERALIZEDTIME)/g),
  );
  check(
    "the long certificate really is GeneralizedTime encoded",
    /GENERALIZEDTIME/.test(asn1("long.pem")),
    asn1("long.pem").match(/(UTCTIME|GENERALIZEDTIME)/g),
  );

  // --- agreement with Node on both encodings --------------------------------

  const agrees = (label: string, pem: string) => {
    const ours = parsePem(pem);
    const theirs = new X509Certificate(pem);

    if (!ours) {
      check(`${label}: parsed at all`, false, "parsePem returned null");
      return;
    }

    check(
      `${label}: notAfter matches Node to the second`,
      ours.notAfter.getTime() === theirs.validToDate.getTime(),
      { ours: ours.notAfter.toISOString(), node: theirs.validToDate.toISOString() },
    );
    check(
      `${label}: notBefore matches Node to the second`,
      ours.notBefore.getTime() === theirs.validFromDate.getTime(),
      { ours: ours.notBefore.toISOString(), node: theirs.validFromDate.toISOString() },
    );
    check(
      `${label}: serial matches Node`,
      ours.serialNumber.toUpperCase() === theirs.serialNumber.toUpperCase(),
      { ours: ours.serialNumber, node: theirs.serialNumber },
    );
    check(`${label}: recognised as self-signed`, ours.selfSigned === true, ours.selfSigned);
  };

  agrees("UTCTime certificate", shortPem);
  agrees("GeneralizedTime certificate", longPem);

  // The whole reason GeneralizedTime exists. A parser that read the long
  // certificate as UTCTime would land in the 1960s or refuse it outright, and
  // either way this catches it without naming a year.
  const long = parsePem(longPem)!;
  check(
    "a certificate valid past 2049 is read as being past 2049",
    long.notAfter.getUTCFullYear() > 2049,
    long.notAfter.toISOString(),
  );

  // --- the RFC 5280 pivot at 50 ---------------------------------------------
  //
  // Patch the two year digits of the notAfter UTCTime. The notBefore is this
  // year, so its own two digits are searched for first and skipped, otherwise
  // the wrong field gets patched and the test quietly measures nothing.

  const der = Buffer.from(pemToDer(shortPem)!);
  const shortNode = new X509Certificate(shortPem);
  const yy = (d: Date) => String(d.getUTCFullYear() % 100).padStart(2, "0");
  const stamp = (d: Date) =>
    `${yy(d)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;

  const notBeforeAt = der.indexOf(Buffer.from(stamp(shortNode.validFromDate), "ascii"));
  const notAfterAt = der.indexOf(Buffer.from(stamp(shortNode.validToDate), "ascii"), notBeforeAt + 1);

  check(
    "both UTCTime fields were located before patching",
    notBeforeAt >= 0 && notAfterAt > notBeforeAt,
    { notBeforeAt, notAfterAt },
  );

  const patched = (year: string): { ours: Date | null; node: Date } => {
    const copy = Buffer.from(der);
    copy.write(year, notAfterAt, "ascii");
    const info = parseCertificate(new Uint8Array(copy));
    return { ours: info ? info.notAfter : null, node: new X509Certificate(copy).validToDate };
  };

  const at49 = patched("49");
  const at50 = patched("50");

  check(
    "YY=49 is the 21st century, and matches Node",
    at49.ours !== null &&
      at49.ours.getUTCFullYear() === 2049 &&
      at49.ours.getTime() === at49.node.getTime(),
    { ours: at49.ours?.toISOString(), node: at49.node.toISOString() },
  );
  check(
    "YY=50 is the 20th century, and matches Node",
    at50.ours !== null &&
      at50.ours.getUTCFullYear() === 1950 &&
      at50.ours.getTime() === at50.node.getTime(),
    { ours: at50.ours?.toISOString(), node: at50.node.toISOString() },
  );

  // One digit apart in the encoding, ninety-nine years apart in meaning. This
  // is the assertion that fails loudly if someone "simplifies" the pivot into
  // a 2000 + YY that looks obviously right.
  check(
    "one digit either side of the pivot is 99 years, not one",
    at49.ours !== null &&
      at50.ours !== null &&
      at49.ours.getUTCFullYear() - at50.ours.getUTCFullYear() === 99,
    { at49: at49.ours?.getUTCFullYear(), at50: at50.ours?.getUTCFullYear() },
  );

  // --- refusing what it cannot read -----------------------------------------
  //
  // The stance in README.md: a wrong expiry is worse than no expiry, so a
  // malformed certificate is refused rather than guessed at. null, not a Date.

  check("a truncated certificate is refused", parseCertificate(new Uint8Array(der.subarray(0, 40))) === null);
  check("an empty buffer is refused", parseCertificate(new Uint8Array(0)) === null);
  check(
    "indefinite-length BER is refused",
    parseCertificate(new Uint8Array([0x30, 0x80, 0x02, 0x01, 0x01, 0x00, 0x00])) === null,
  );
  check(
    "a length header needing more than four bytes is refused",
    parseCertificate(new Uint8Array([0x30, 0x85, 0x01, 0x02, 0x03, 0x04, 0x05])) === null,
  );
  check("text that is not base64 at all is refused", parsePem("not a certificate") === null);
  check(
    "a PEM body of valid base64 that is not a certificate is refused",
    parsePem("-----BEGIN CERTIFICATE-----\naGVsbG8gd29ybGQ=\n-----END CERTIFICATE-----") === null,
  );

  // --- the kubeconfig wrapping ----------------------------------------------
  //
  // certificate-authority-data is base64 of the PEM *file*, so decoding once
  // gives PEM text rather than DER. Without the unwrap every real kubeconfig
  // certificate reports as unreadable, which is what the first harness run did.

  const wrapped = Buffer.from(shortPem, "utf8").toString("base64");
  const unwrapped = pemToDer(wrapped);
  check(
    "base64 of a PEM file unwraps to the same DER as the PEM itself",
    unwrapped !== null && Buffer.from(unwrapped).equals(der),
  );
  check(
    "and the unwrapped bytes still parse to the same expiry",
    (() => {
      const info = unwrapped ? parseCertificate(unwrapped) : null;
      return !!info && info.notAfter.getTime() === shortNode.validToDate.getTime();
    })(),
  );

  // --- a concatenated file, leaf first --------------------------------------

  const blocks = splitPemBlocks(`${shortPem}\n${longPem}`);
  check("both blocks of a concatenated file are found", blocks.length === 2, blocks.length);
  check(
    "the blocks keep their file order",
    blocks.length === 2 &&
      parsePem(blocks[0]!.text)?.subjectCommonName === "short.example.com" &&
      parsePem(blocks[1]!.text)?.subjectCommonName === "long.example.com",
    blocks.map((b) => parsePem(b.text)?.subjectCommonName),
  );

  // --- daysUntil -------------------------------------------------------------
  //
  // Signed, because an expired certificate is the case that matters and a
  // parser reporting 0 or an absolute value would hide it.

  const now = new Date("2026-07-27T00:00:00Z");
  check("daysUntil counts forward", daysUntil(new Date("2026-08-06T00:00:00Z"), now) === 10);
  check("daysUntil goes negative once past", daysUntil(new Date("2026-07-17T00:00:00Z"), now) === -10);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} x509 checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
