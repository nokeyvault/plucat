// Encoders and decoders, over one shared set of primitives.
//
// These look like the simplest tools on the site and they carry more traps than
// most, because every one of them has a variant that is almost the same and
// silently wrong for the job:
//
//   - encodeURI and encodeURIComponent differ on exactly the characters that
//     matter, and using the wrong one produces a URL that works until a value
//     contains a slash or an ampersand.
//   - base64 has a url-safe alphabet, and a token in the wrong one fails to
//     validate with an error about the signature rather than the encoding.
//   - base32 has RFC 4648 and Crockford alphabets that share most symbols.
//   - a hex dump is not text encoding, and pasting one where bytes are wanted
//     produces plausible garbage.
//
// Every function here is pure and works on the visitor's paste. Nothing calls a
// server, and the byte-level work uses TextEncoder rather than charCodeAt,
// because a string is UTF-16 in JavaScript and half of these tools are about
// what the bytes actually are.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const ok = (title: string, detail: string) => ({ ok: true, title, detail });
const bad = (title: string, detail: string) => ({ ok: false, title, detail });
const empty = (what: string): AnalysisResult => ({
  verdict: bad("Nothing to decode", what),
  findings: [],
});

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });

/**
 * Control bytes that mean "this is not text", built rather than written.
 *
 * A literal control byte in a source file makes the whole file BINARY to
 * grep, so every text sweep silently skips it and `npm run check` fails it.
 * That trap is recorded in NEXT-SESSION.md and this is the second time it has
 * been hit, which is why the construction is spelled out here.
 *
 * Tab, newline and carriage return are deliberately EXCLUDED: they are legal
 * in text and flagging them would call every multi-line paste binary.
 */
const CONTROL_BYTES = new RegExp(
  "[" +
    String.fromCharCode(0) + "-" + String.fromCharCode(8) +
    String.fromCharCode(11) + String.fromCharCode(12) +
    String.fromCharCode(14) + "-" + String.fromCharCode(31) +
  "]",
);

/** Bytes of a string, as UTF-8. Not charCodeAt, which is UTF-16 code units. */
const bytesOf = (s: string): Uint8Array => enc.encode(s);

/** A leading byte order mark, which trim() removes and parsers do not. */
const stripBom = (s: string): string =>
  s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;

const hexOf = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** A hex dump the way `xxd` prints one, for the byte inspector. */
const hexDump = (b: Uint8Array): string => {
  const lines: string[] = [];
  for (let i = 0; i < b.length; i += 16) {
    const slice = b.subarray(i, i + 16);
    const hex = Array.from(slice, (x) => x.toString(16).padStart(2, "0"));
    const left = hex.slice(0, 8).join(" ").padEnd(23);
    const right = hex.slice(8).join(" ").padEnd(23);
    const ascii = Array.from(slice, (x) =>
      x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : ".").join("");
    lines.push(`${i.toString(16).padStart(8, "0")}  ${left}  ${right}  |${ascii}|`);
  }
  return lines.join("\n");
};

// --- 1. URL encoding --------------------------------------------------------

/**
 * The reserved set each JavaScript function leaves alone.
 *
 * This is the whole tool: `encodeURI` is for a complete URL and preserves the
 * delimiters that give it structure. `encodeURIComponent` is for one value and
 * escapes them, because a value containing `/` or `&` must not add structure.
 * Neither escapes `!'()*`, which RFC 3986 reserves, and that gap is why
 * `encodeURIComponent` alone is not enough for a strict receiver.
 */
const URI_SAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()";
const URI_RESERVED = ";/?:@&=+$,#";

const encodeComponentStrict = (s: string): string =>
  Array.from(bytesOf(s), (b) => {
    const ch = String.fromCharCode(b);
    return /[A-Za-z0-9\-._~]/.test(ch) ? ch : "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }).join("");

export function convertUrlEncoding(input: string): AnalysisResult {
  const text = stripBom(input);
  if (text.trim() === "")
    return empty("Paste a URL, or a value to encode. Decoding is attempted first.");

  const findings: Finding[] = [];
  const looksEncoded = /%[0-9A-Fa-f]{2}/.test(text) || /\+/.test(text);

  // Malformed escapes, which is the one case where decoding throws.
  const badEscape = /%(?![0-9A-Fa-f]{2})/.exec(text);
  if (badEscape !== null) {
    findings.push(f(
      "URL-BAD-ESCAPE", "high", "validity",
      "A percent sign that is not a valid escape",
      `offset ${badEscape.index}`,
      "Percent must introduce two hex digits. Strict parsers reject the whole string; lenient ones pass it through and the receiver decodes something unintended.",
      "Escape a literal percent as %25.",
      text.slice(Math.max(0, badEscape.index - 8), badEscape.index + 8),
    ));
  }

  let decoded: string | null = null;
  if (badEscape === null) {
    try {
      decoded = decodeURIComponent(text);
    } catch {
      decoded = null;
    }
  }

  // The plus-as-space ambiguity, which is not part of URI syntax at all.
  if (text.includes("+")) {
    findings.push(f(
      "URL-PLUS-AMBIGUOUS", "medium", "validity",
      "A literal + means space in a form body and means plus in a path",
      "+",
      "application/x-www-form-urlencoded encodes space as +. RFC 3986 does not: in a path or a fragment, + is a literal plus sign. So the same string decodes differently depending on where it appears, and decodeURIComponent does NOT convert + to space.",
      "In a query string built for a form, use %20 for space and %2B for a literal plus. That is unambiguous everywhere.",
    ));
  }

  // The null check stays inline rather than behind a boolean: TypeScript cannot
  // narrow `decoded` through an intermediate const, so hoisting it costs the
  // narrowing that makes the `decoded.slice` below safe.
  if (decoded !== null && /%[0-9A-Fa-f]{2}/.test(decoded)) {
    findings.push(f(
      "URL-DOUBLE-ENCODED", "high", "validity",
      "Still contains escapes after one decode, so it was encoded twice",
      "input",
      "Double encoding usually means a value was encoded by application code and then again by an HTTP client or a framework. The receiver decodes once and gets a string full of percent signs, which then fails a format check rather than an encoding check.",
      "Find the layer that encodes and stop doing it in the other. Encode exactly once, at the boundary.",
      decoded.slice(0, 80),
    ));
  }

  const encodedComponent = encodeURIComponent(text);
  const encodedUri = encodeURI(text);
  const strict = encodeComponentStrict(text);

  if (encodedComponent !== strict) {
    findings.push(f(
      "URL-RFC3986-GAP", "medium", "validity",
      "encodeURIComponent leaves !'()* unescaped, and RFC 3986 reserves them",
      "!'()*",
      "The gap is small and real: a receiver that follows RFC 3986 strictly, or a signature scheme that canonicalises the URL, will disagree with encodeURIComponent about these five characters. AWS SigV4 and OAuth 1.0 both care.",
      "Escape them yourself. The strict form is shown below.",
    ));
  }

  if (encodedUri === encodedComponent && URI_RESERVED.split("").some((c) => text.includes(c))) {
    // Both agreed, which only happens when there was nothing structural to
    // disagree about. Not a finding, just not worth reporting.
  } else if (encodedUri !== encodedComponent) {
    findings.push(f(
      "URL-WHICH-FUNCTION", "info", "validity",
      "The two encodings differ, so which one you want depends on what this is",
      "encodeURI vs encodeURIComponent",
      "encodeURI is for a whole URL and preserves : / ? # & = so the URL keeps its structure. encodeURIComponent is for a single value and escapes them, so a value cannot inject structure. Using the first on a query parameter value is how a value containing & silently becomes two parameters.",
      "Encoding a whole URL: encodeURI. Encoding one parameter, path segment or value: encodeURIComponent, which is the answer far more often.",
    ));
  }

  const out = [
    decoded === null
      ? "decoded            (could not decode: invalid escape sequence)"
      : `decoded            ${decoded}`,
    "",
    `encodeURIComponent ${encodedComponent}`,
    `encodeURI          ${encodedUri}`,
    `RFC 3986 strict    ${strict}`,
    "",
    `bytes              ${bytesOf(text).length} as UTF-8, ${text.length} UTF-16 code units`,
  ].join("\n");

  return {
    verdict: looksEncoded && decoded !== null
      ? ok("Decoded", `${decoded.length} characters. Both encodings shown below.`)
      : ok("Encoded", "Pick the form that matches where the value is going."),
    findings,
    formatted: out + "\n",
    formattedLabel: "Both directions",
    formattedApply: false,
  };
}

// --- 2. HTML entities -------------------------------------------------------

/**
 * The five that matter, and the reason the list is short.
 *
 * Escaping for HTML is not a general character-encoding problem: it is about
 * the characters that can end an attribute or open a tag. A library that
 * escapes every non-ASCII character to a named entity is doing something
 * different and unnecessary once the document is UTF-8.
 */
const HTML_ESCAPES: Array<[string, string]> = [
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
];

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  copy: "©", reg: "®", trade: "™", hellip: "…",
  mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’",
  ldquo: "“", rdquo: "”", eacute: "é", egrave: "è",
  uuml: "ü", ouml: "ö", auml: "ä", szlig: "ß",
  euro: "€", pound: "£", yen: "¥", cent: "¢",
  deg: "°", plusmn: "±", times: "×", divide: "÷",
  frac12: "½", frac14: "¼", sup2: "²", sup3: "³",
  alpha: "α", beta: "β", pi: "π", micro: "µ",
  larr: "←", rarr: "→", uarr: "↑", darr: "↓",
  bull: "•", dagger: "†", sect: "§", para: "¶",
};

export function convertHtmlEntities(input: string): AnalysisResult {
  const text = stripBom(input);
  if (text.trim() === "") return empty("Paste text to escape, or HTML with entities to decode.");

  const findings: Finding[] = [];

  // Decode: numeric decimal, numeric hex, and named.
  let decoded = text.replace(/&#x([0-9A-Fa-f]+);?/g, (_, h: string) => {
    const cp = parseInt(h, 16);
    return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
  });
  decoded = decoded.replace(/&#(\d+);?/g, (_, d: string) => {
    const cp = parseInt(d, 10);
    return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
  });
  decoded = decoded.replace(/&([a-zA-Z][a-zA-Z0-9]*);?/g, (whole, name: string) =>
    NAMED[name] ?? whole);

  let escaped = text;
  for (const [ch, ent] of HTML_ESCAPES) escaped = escaped.split(ch).join(ent);

  // The unterminated-entity trap. Browsers accept a missing semicolon for many
  // named entities, which is a real source of parser disagreement.
  const unterminated = /&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9A-Fa-f]+)(?![;a-zA-Z0-9])/.exec(text);
  if (unterminated !== null) {
    findings.push(f(
      "HTML-UNTERMINATED-ENTITY", "medium", "validity",
      "An entity without its closing semicolon",
      unterminated[0],
      "Browsers accept many named entities without the semicolon for backwards compatibility, and strict XML parsers do not. So the same markup means different things to a browser and to an XML toolchain, and a sanitiser that disagrees with the browser is a filter bypass.",
      "Always write the semicolon. &amp; not &amp.",
    ));
  }

  if (/&amp;(amp|lt|gt|quot|#\d)/.test(text)) {
    findings.push(f(
      "HTML-DOUBLE-ESCAPED", "high", "validity",
      "Double escaped: an ampersand that was already an entity got escaped again",
      "&amp;amp;",
      "The visible symptom is &amp; appearing literally on the page instead of &. It happens when a template escapes a value that was already escaped, usually because one layer does it automatically and another does it by hand.",
      "Escape exactly once, at the point of output. Store the raw value, not the escaped one.",
    ));
  }

  if (HTML_ESCAPES.some(([ch]) => text.includes(ch))) {
    findings.push(f(
      "HTML-ESCAPE-CONTEXT", "info", "security",
      "HTML escaping is not enough inside a script, a style block or a URL attribute",
      "context",
      "The five escapes below make text safe as HTML element content and as a quoted attribute value. They do not make it safe inside <script>, inside a CSS block, or in an href where a javascript: scheme is the risk. Those need their own escaping, and using the wrong one is the classic XSS.",
      "Escape for the context you are inserting into. Prefer a template engine that knows the context over escaping by hand.",
    ));
  }

  findings.push(f(
    "HTML-ONLY-FIVE-NEEDED", "info", "validity",
    "Only five characters need escaping in a UTF-8 document",
    "&amp; &lt; &gt; &quot; &#39;",
    "Named entities for accented and symbol characters were a workaround for documents in a legacy encoding. In UTF-8, é is just é. Converting everything to entities makes the markup larger and harder to read for no benefit.",
    "Escape the five, declare UTF-8, and write everything else as itself.",
  ));

  return {
    verdict: ok(
      decoded !== text ? "Decoded" : "Escaped",
      decoded !== text
        ? `${text.length} characters in, ${decoded.length} out.`
        : "Both directions shown below.",
    ),
    findings,
    formatted: `decoded  ${decoded}\n\nescaped  ${escaped}\n`,
    formattedLabel: "Both directions",
    formattedApply: false,
  };
}

// --- 3. Hex ----------------------------------------------------------------

export function convertHex(input: string): AnalysisResult {
  const text = stripBom(input).trim();
  if (text === "") return empty("Paste hex to decode, or text to encode as hex.");

  const findings: Finding[] = [];

  // Accept the shapes people actually paste: spaced, 0x-prefixed, colon
  // separated as OpenSSL prints fingerprints, and a plain run.
  const cleaned = text
    .replace(/^0[xX]/, "")
    .replace(/\\x/g, "")
    .replace(/[\s:,-]/g, "");

  const isHex = cleaned.length > 0 && /^[0-9A-Fa-f]+$/.test(cleaned);

  if (isHex && cleaned.length % 2 !== 0) {
    findings.push(f(
      "HEX-ODD-LENGTH", "high", "validity",
      `An odd number of hex digits (${cleaned.length})`,
      "length",
      "Every byte is two digits, so an odd count means a digit is missing. Some decoders pad the front, some pad the back, and the two produce completely different bytes. Neither is safe to guess at.",
      "Find the missing digit. A leading zero is the usual culprit when the value came from a formatter that trimmed it.",
    ));
  }

  if (isHex && /^[0-9A-Fa-f]+$/.test(cleaned) && cleaned.length % 2 === 0) {
    const bytes = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
    }
    const asText = dec.decode(bytes);
    const printable = !CONTROL_BYTES.test(asText);

    if (!printable) {
      findings.push(f(
        "HEX-NOT-TEXT", "info", "validity",
        "These bytes are not UTF-8 text",
        "decoded",
        "Control bytes in the output mean this is binary: a key, a hash, a signature, a compiled structure. The text column below is a rendering, not a value, and copying it out will not round-trip.",
        "Use the hex or the byte view. If you need to move this around as text, base64 is the encoding for binary.",
      ));
    }

    if (/�/.test(asText)) {
      findings.push(f(
        "HEX-INVALID-UTF8", "medium", "validity",
        "The bytes contain sequences that are not valid UTF-8",
        "U+FFFD",
        "The replacement character appears where a byte sequence could not be decoded. Either the data is not text, or it is text in a different encoding: latin-1 and windows-1252 are the usual candidates and both produce this.",
        "If you know the source encoding, decode with that instead. If not, treat it as binary.",
      ));
    }

    return {
      verdict: ok(
        `${bytes.length} byte${bytes.length === 1 ? "" : "s"} decoded`,
        printable ? "Decodes as UTF-8 text." : "Binary data, shown as a hex dump.",
      ),
      findings,
      formatted: [
        `text     ${printable ? asText : "(not text)"}`,
        `hex      ${hexOf(bytes)}`,
        `base64   ${btoa(String.fromCharCode(...bytes))}`,
        "",
        hexDump(bytes),
      ].join("\n") + "\n",
      formattedLabel: `${bytes.length} bytes`,
      formattedApply: false,
    };
  }

  // Encoding direction.
  const bytes = bytesOf(text);
  findings.push(f(
    "HEX-UTF8-BYTES", "info", "validity",
    `${text.length} characters became ${bytes.length} bytes`,
    "UTF-8",
    text.length === bytes.length
      ? "All ASCII, so one byte each. Any character above U+007F would take two to four."
      : "Non-ASCII characters take two to four bytes each in UTF-8. A hex length that does not match the character count is expected, not an error.",
    "Nothing to change. Worth knowing when a field has a byte limit rather than a character limit.",
  ));

  return {
    verdict: ok(`${bytes.length} bytes`, "Encoded as hex below."),
    findings,
    formatted: [
      `hex        ${hexOf(bytes)}`,
      `spaced     ${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ")}`,
      `0x form    0x${hexOf(bytes)}`,
      `escaped    ${Array.from(bytes, (b) => "\\x" + b.toString(16).padStart(2, "0")).join("")}`,
      "",
      hexDump(bytes),
    ].join("\n") + "\n",
    formattedLabel: "Hex",
    formattedApply: false,
  };
}

// --- 4. Base32 -------------------------------------------------------------

const B32_RFC4648 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const B32_CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const base32Encode = (bytes: Uint8Array, alphabet: string, pad: boolean): string => {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  if (pad) while (out.length % 8 !== 0) out += "=";
  return out;
};

const base32Decode = (s: string, alphabet: string): Uint8Array | null => {
  const clean = s.replace(/=+$/, "").replace(/[\s-]/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
};

export function convertBase32(input: string): AnalysisResult {
  const text = stripBom(input).trim();
  if (text === "") return empty("Paste base32 to decode, or text to encode.");

  const findings: Finding[] = [];
  const upper = text.toUpperCase().replace(/[\s-]/g, "");
  const noPad = upper.replace(/=+$/, "");

  const looksRfc = noPad.length > 0 && /^[A-Z2-7]+$/.test(noPad);
  const looksCrockford = noPad.length > 0 && /^[0-9A-HJKMNP-TV-Z]+$/.test(noPad);

  // Direction is genuinely undecidable for short alphabetic input: "foo"
  // uppercases to "FOO", which is valid base32. An earlier version guessed,
  // and guessed wrong on the RFC's own test vectors.
  //
  // So the encoding is ALWAYS shown, and the decoding is shown as well when the
  // input is decodable. The reader picks; the tool does not pretend to know.
  const bytesIn = bytesOf(text);
  const encodedRfc = base32Encode(bytesIn, B32_RFC4648, true);
  const encodeBlock = [
    "If this is text, the base32 of it:",
    `  RFC 4648          ${encodedRfc}`,
    `  RFC 4648 unpadded ${base32Encode(bytesIn, B32_RFC4648, false)}`,
    `  Crockford         ${base32Encode(bytesIn, B32_CROCKFORD, false)}`,
  ];

  if ((looksRfc || looksCrockford) && text === upper) {
    findings.push(f(
      "B32-DIRECTION-AMBIGUOUS", "info", "validity",
      "This is valid base32 AND valid text, so both directions are shown",
      "direction",
      "A short run of letters and digits is decodable as base32 and is also just a string. There is no way to tell which was meant from the input alone, so guessing would be wrong half the time.",
      "Read the direction you wanted. Lowercase input is almost always text, since base32 is conventionally uppercase.",
    ));
  }

  if (looksRfc || looksCrockford) {
    // The two alphabets overlap heavily, so a string can be valid in both and
    // decode to different bytes. Saying which is which is the tool's job.
    const ambiguous = looksRfc && looksCrockford;
    if (ambiguous) {
      findings.push(f(
        "B32-AMBIGUOUS-ALPHABET", "high", "validity",
        "Valid in both the RFC 4648 and Crockford alphabets, and they decode differently",
        "alphabet",
        "RFC 4648 uses A-Z then 2-7. Crockford uses 0-9 then A-Z excluding I, L, O and U. A string using only letters A-H and digits 2-7 is legal in both and produces different bytes in each, with no way to tell from the string alone.",
        "Find out which the producer used. TOTP secrets and DNS records are RFC 4648; Crockford turns up in identifiers designed to be read aloud.",
      ));
    }

    const rfc = base32Decode(noPad, B32_RFC4648);
    const crock = base32Decode(noPad, B32_CROCKFORD);

    if (upper.includes("=")) {
      const padLen = (upper.match(/=+$/) ?? [""])[0].length;
      if (![0, 1, 3, 4, 6].includes(padLen)) {
        findings.push(f(
          "B32-BAD-PADDING", "medium", "validity",
          `${padLen} padding characters, which is not a valid amount`,
          "=",
          "Base32 pads to a multiple of 8 characters, so only 0, 1, 3, 4 or 6 equals signs can ever appear. Any other count means characters were lost or added.",
          "Check the string was copied whole.",
        ));
      }
    } else if (noPad.length % 8 !== 0) {
      findings.push(f(
        "B32-NO-PADDING", "info", "validity",
        "Unpadded, which is normal in some formats and rejected by strict decoders",
        "padding",
        "TOTP secrets and many identifier schemes drop the padding. RFC 4648 requires it unless the specification using base32 says otherwise, so a strict decoder will refuse this.",
        "Add equals signs to reach a multiple of 8 if the consumer is strict.",
      ));
    }

    if (/[018ILOU]/.test(noPad) && looksCrockford && !looksRfc) {
      findings.push(f(
        "B32-CROCKFORD-CONFUSABLE", "info", "validity",
        "Crockford treats I, L, O and U specially to avoid misreading",
        "I L O U",
        "I and L decode as 1, O decodes as 0, and U is excluded entirely to avoid accidental profanity. That is the point of the alphabet: a human reading a code aloud cannot produce an invalid one by confusing similar glyphs.",
        "Nothing to change. Worth knowing that Crockford decoding is case-insensitive and forgiving by design.",
      ));
    }

    const lines: string[] = [...encodeBlock, "", "If this is base32, the bytes of it:"];
    if (rfc !== null) {
      const t = dec.decode(rfc);
      lines.push(`  decoded RFC 4648   ${rfc.length} bytes   hex ${hexOf(rfc)}`);
      lines.push(`  text: ${CONTROL_BYTES.test(t) ? "(binary)" : t}`);
    }
    if (crock !== null && ambiguous) {
      const t = dec.decode(crock);
      lines.push("");
      lines.push(`  decoded Crockford  ${crock.length} bytes   hex ${hexOf(crock)}`);
      lines.push(`  text: ${CONTROL_BYTES.test(t) ? "(binary)" : t}`);
    }

    return {
      verdict: rfc === null && crock === null
        ? bad("Could not decode", "Not valid in either alphabet.")
        : ok(
          ambiguous ? "Valid in both alphabets" : "Both directions shown",
          ambiguous
            ? "The two alphabets decode to different bytes. Pick the one your producer used."
            : `Decodes to ${(rfc ?? crock ?? new Uint8Array()).length} bytes.`,
        ),
      findings,
      formatted: lines.join("\n") + "\n",
      formattedLabel: "Both directions",
      formattedApply: false,
    };
  }

  // Encode direction.
  const bytes = bytesOf(text);
  findings.push(f(
    "B32-WHY-BASE32", "info", "validity",
    "Base32 is case-insensitive and base64 is not",
    "base32 vs base64",
    "Base32 is about 60% larger than base64 for the same data. It exists because it survives case folding, hand transcription and DNS labels, which base64 does not. That is why TOTP secrets and some identifier schemes use it.",
    "If the value never leaves a machine, base64 is smaller. If a human types it or DNS carries it, base32 is the reason.",
  ));

  return {
    verdict: ok(`${bytes.length} bytes encoded`, "Both alphabets shown."),
    findings,
    formatted: [
      `RFC 4648          ${base32Encode(bytes, B32_RFC4648, true)}`,
      `RFC 4648 unpadded ${base32Encode(bytes, B32_RFC4648, false)}`,
      `Crockford         ${base32Encode(bytes, B32_CROCKFORD, false)}`,
      "",
      `base64 for size   ${btoa(String.fromCharCode(...bytes))}`,
    ].join("\n") + "\n",
    formattedLabel: "Base32",
    formattedApply: false,
  };
}

// --- 5. String escapes ------------------------------------------------------

/** The target languages, and what each one actually requires. */
const ESCAPE_TARGETS = ["json", "javascript", "shell", "sql", "regex", "csv"] as const;

export function convertStringEscape(input: string): AnalysisResult {
  const text = stripBom(input);
  if (text === "") return empty("Paste a raw string. Every escaping target is shown at once.");

  const findings: Finding[] = [];

  const jsonEscaped = JSON.stringify(text);
  // Shell: single quotes protect everything except a single quote itself, which
  // has to leave the quoted run, be escaped, and re-enter it.
  const shellEscaped = "'" + text.split("'").join(`'\\''`) + "'";
  const sqlEscaped = "'" + text.split("'").join("''") + "'";
  const regexEscaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const csvNeedsQuotes = /[",\r\n]/.test(text);
  const csvEscaped = csvNeedsQuotes ? '"' + text.split('"').join('""') + '"' : text;

  if (text.includes("'")) {
    findings.push(f(
      "ESC-SHELL-QUOTE", "high", "security",
      "A single quote is the character that breaks shell quoting",
      "'",
      "Inside single quotes the shell protects everything, including backslashes, so there is no escape sequence for a single quote. The only way out is to end the quoted run, emit an escaped quote, and start a new one. Getting this wrong is command injection, not a formatting bug.",
      "Use the form below, or better, do not build shell commands by string concatenation. Pass an argument array instead.",
    ));
  }

  if (/[\r\n]/.test(text)) {
    findings.push(f(
      "ESC-NEWLINE", "medium", "validity",
      "Contains a line break, which several targets handle differently",
      text.includes("\r\n") ? "CRLF" : text.includes("\r") ? "CR" : "LF",
      "JSON escapes it to \\n. CSV requires the whole field to be quoted and then keeps the literal break inside the quotes, which is legal and breaks most naive line-by-line parsers. A shell keeps it literally inside single quotes.",
      "For CSV specifically, confirm the consumer parses quoted fields properly rather than splitting on newlines.",
    ));
  }

  if (CONTROL_BYTES.test(text)) {
    findings.push(f(
      "ESC-CONTROL-CHARS", "high", "validity",
      "Contains control characters that are invisible and significant",
      "control bytes",
      "JSON escapes them and remains valid. Most other targets pass them through, where they can terminate a string early, corrupt a log line, or make a file appear binary to grep. A NUL byte in particular truncates the value in any C-based consumer.",
      "Strip them at the input boundary unless you specifically need them. They are almost never intentional in user input.",
    ));
  }

  const nonAscii = Array.from(text).filter((c) => c.codePointAt(0)! > 0x7f);
  if (nonAscii.length > 0) {
    findings.push(f(
      "ESC-NON-ASCII", "info", "validity",
      `${nonAscii.length} non-ASCII character${nonAscii.length === 1 ? "" : "s"}`,
      "UTF-8",
      "JSON.stringify leaves these as themselves, which is valid JSON and correct. Some tooling expects \\uXXXX escapes instead, which is also valid and produces a larger document. Neither is more correct; they are different serialisations of the same string.",
      "Leave them literal unless a downstream system is known to be ASCII-only.",
    ));
  }

  const asciiJson = text.replace(/[-￿]/g, (c) =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

  return {
    verdict: ok(
      `Escaped for ${ESCAPE_TARGETS.length} targets`,
      `${text.length} UTF-16 code units, ${bytesOf(text).length} bytes as UTF-8.`,
    ),
    findings,
    formatted: [
      `JSON          ${jsonEscaped}`,
      `JSON ascii    ${JSON.stringify(asciiJson).slice(1, -1) === asciiJson ? '"' + asciiJson + '"' : '"' + asciiJson + '"'}`,
      `shell         ${shellEscaped}`,
      `SQL literal   ${sqlEscaped}`,
      `regex         ${regexEscaped}`,
      `CSV field     ${csvEscaped}`,
    ].join("\n") + "\n",
    formattedLabel: "Escaped",
    formattedNote: "The SQL form escapes quotes only. It is not a substitute for a parameterised query, and it does not make concatenated SQL safe.",
    formattedApply: false,
  };
}

// --- 6. Punycode and IDN ----------------------------------------------------

/**
 * Homograph detection, which is the reason this tool is worth having.
 *
 * The scripts a domain label mixes is the signal: `аpple.com` with a Cyrillic
 * а renders identically to `apple.com` and is a different domain. Browsers
 * defend by showing punycode when a label mixes scripts, and a tool that shows
 * the same thing is doing the useful half of the job.
 */
const SCRIPT_RANGES: Array<[string, RegExp]> = [
  ["Latin", /[A-Za-zÀ-ɏ]/],
  ["Cyrillic", /[Ѐ-ӿ]/],
  ["Greek", /[Ͱ-Ͽ]/],
  ["Arabic", /[؀-ۿ]/],
  ["Hebrew", /[֐-׿]/],
  ["Han", /[一-鿿]/],
  ["Hiragana or Katakana", /[぀-ヿ]/],
  ["Hangul", /[가-힯]/],
  ["Devanagari", /[ऀ-ॿ]/],
  ["Thai", /[฀-๿]/],
];

export function convertPunycode(input: string): AnalysisResult {
  const text = stripBom(input).trim().replace(/^https?:\/\//i, "").split(/[/?#]/)[0];
  if (text === "") return empty("Paste a domain name, in Unicode or punycode form.");

  const findings: Finding[] = [];
  const labels = text.split(".");

  // The URL constructor does IDNA for us, both directions, and it is the same
  // implementation the browser uses to decide what to display.
  let ascii = "";
  let unicode = "";
  try {
    ascii = new URL("http://" + text).hostname;
  } catch {
    findings.push(f(
      "IDN-INVALID", "high", "validity",
      "Not a valid hostname",
      text,
      "IDNA rejected this. Common causes are a label starting or ending with a hyphen, a disallowed character, or a label over 63 bytes once encoded.",
      "Check each label separately. The punycode form is what has the 63-byte limit, not the Unicode form.",
    ));
  }

  if (ascii !== "") {
    try {
      // Decoding back gives the display form. A round trip that does not match
      // means the input was already normalised in some way.
      unicode = decodeURIComponent(escape(ascii));
    } catch {
      unicode = ascii;
    }
  }

  const asciiLabels = ascii.split(".");
  for (const label of asciiLabels) {
    if (label.length > 63) {
      findings.push(f(
        "IDN-LABEL-TOO-LONG", "high", "validity",
        `A label is ${label.length} bytes once encoded, and the limit is 63`,
        label.slice(0, 30) + "...",
        "The DNS limit applies to the punycode form, not the Unicode form. So a name that looks short can be too long: punycode expands non-ASCII text considerably, often by a factor of two or more.",
        "Shorten the label. There is no way around the limit.",
      ));
    }
  }

  if (ascii.length > 253) {
    findings.push(f(
      "IDN-NAME-TOO-LONG", "high", "validity",
      `The whole name is ${ascii.length} bytes, and the limit is 253`,
      "length",
      "Again measured on the encoded form.",
      "Shorten it.",
    ));
  }

  // Mixed scripts within one label, which is the homograph signal.
  for (const label of labels) {
    const scripts = SCRIPT_RANGES.filter(([, re]) => re.test(label)).map(([n]) => n);
    if (scripts.length > 1) {
      findings.push(f(
        "IDN-MIXED-SCRIPT", "critical", "security",
        `The label "${label}" mixes ${scripts.join(" and ")}`,
        label,
        "Mixing scripts in one label is the homograph attack: a Cyrillic а and a Latin a render identically, so the name looks like a domain you trust and is a different one. Browsers defend by displaying the punycode form instead of the Unicode form when they detect this, which is why a legitimate site rarely does it.",
        "If you did not construct this name, treat it as hostile. If you did, expect browsers to display it as punycode, which is not what you want in a brand name.",
        `Unicode: ${label}\nPunycode: ${asciiLabels[labels.indexOf(label)] ?? "?"}`,
      ));
    }
  }

  if (/^xn--/i.test(text) || text.split(".").some((l) => /^xn--/i.test(l))) {
    findings.push(f(
      "IDN-ALREADY-PUNYCODE", "info", "validity",
      "Already in punycode form",
      "xn--",
      "The xn-- prefix marks a label as ACE-encoded. Decoding it shows what a user would see in the address bar, which is the thing worth checking when a name arrives in a log or a certificate.",
      "Compare the decoded form against the domain you expected.",
    ));
  }

  findings.push(f(
    "IDN-EMAIL-DIFFERS", "info", "validity",
    "An email address is not encoded the same way",
    "SMTPUTF8",
    "IDNA applies to the domain part. The local part before the @ needs SMTPUTF8 support end to end, and a server without it rejects the address rather than encoding it. So a working IDN domain does not imply a working IDN mailbox.",
    "Test the mailbox separately if the local part is non-ASCII.",
  ));

  return {
    verdict: findings.some((x) => x.severity === "critical")
      ? bad("Mixed scripts, which is the homograph signal", `${text} is not what it appears to be.`)
      : ok("Converted", `${labels.length} label${labels.length === 1 ? "" : "s"}.`),
    findings,
    formatted: [
      `Unicode   ${unicode || text}`,
      `Punycode  ${ascii || "(could not encode)"}`,
      "",
      `Encoded length  ${ascii.length} bytes of 253`,
      ...asciiLabels.map((l) => `  ${l.padEnd(40)} ${l.length} of 63`),
    ].join("\n") + "\n",
    formattedLabel: "Both forms",
    formattedApply: false,
  };
}
