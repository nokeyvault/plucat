// Base64 encoding and decoding, with the direction detected from the input.
//
// The reason this is worth a page rather than a one-liner: almost every
// base64 tool gets UTF-8 wrong. `btoa` and `atob` operate on bytes, not
// characters, so `btoa("café")` throws and a naive decoder turns "café" into
// "cafÃ©". Both directions here go through TextEncoder/TextDecoder so anything
// non-ASCII survives the round trip.
//
// It also refuses to pretend: if the decoded bytes are not text, it says so
// and shows a hex dump rather than printing replacement characters.

import type { AnalysisResult, Finding } from "./findings";

const encode = (text: string, urlSafe: boolean): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const out = btoa(binary);
  return urlSafe ? out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : out;
};

interface Decoded {
  bytes: Uint8Array;
  /** UTF-8 interpretation, or null when the bytes are not valid UTF-8. */
  text: string | null;
}

const decode = (value: string): Decoded | null => {
  const cleaned = value.replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);

  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }

  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));

  let text: string | null;
  try {
    // fatal:true so invalid UTF-8 is reported rather than silently replaced
    // with U+FFFD, which is what makes other decoders produce mojibake.
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = null;
  }

  return { bytes, text };
};

const hexDump = (bytes: Uint8Array, limit = 256): string => {
  const lines: string[] = [];
  const shown = bytes.slice(0, limit);

  for (let offset = 0; offset < shown.length; offset += 16) {
    const chunk = shown.slice(offset, offset + 16);
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(chunk, (b) =>
      b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".",
    ).join("");
    lines.push(`${offset.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }

  if (bytes.length > limit) {
    lines.push(`... ${(bytes.length - limit).toLocaleString("en-US")} more bytes`);
  }
  return lines.join("\n");
};

/** Recognise well-known file signatures, so "it is a PNG" beats a hex dump. */
const sniff = (bytes: Uint8Array): string | null => {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "a PNG image";
  if (starts(0xff, 0xd8, 0xff)) return "a JPEG image";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "a GIF image";
  if (starts(0x25, 0x50, 0x44, 0x46)) return "a PDF";
  if (starts(0x50, 0x4b, 0x03, 0x04)) return "a ZIP archive (or docx/xlsx/jar)";
  if (starts(0x1f, 0x8b)) return "gzip-compressed data";
  if (starts(0x30, 0x82)) return "DER-encoded ASN.1, most likely a certificate or key";
  return null;
};

/**
 * Does this look like base64 rather than plain text meant to be encoded?
 * Deliberately conservative: guessing wrong in the encode direction is
 * harmless, guessing wrong in the decode direction produces nonsense.
 */
const looksEncoded = (value: string): boolean => {
  const cleaned = value.replace(/\s/g, "");
  if (cleaned.length < 8 || cleaned.length % 4 === 1) return false;
  if (!/^[A-Za-z0-9+/\-_]+={0,2}$/.test(cleaned)) return false;

  // A short lowercase word is valid base64 and almost never meant as base64.
  if (cleaned.length < 16 && /^[a-z]+$/.test(cleaned)) return false;

  const decoded = decode(cleaned);
  if (!decoded) return false;

  // If it decodes to mostly printable text, it was almost certainly encoded.
  if (decoded.text !== null) {
    const printable = [...decoded.text].filter(
      (ch) => ch >= " " || ch === "\n" || ch === "\t" || ch === "\r",
    ).length;
    return printable / Math.max(decoded.text.length, 1) > 0.85;
  }

  // Not text, but a recognisable file signature still means it was encoded.
  return sniff(decoded.bytes) !== null;
};

export const analyzeBase64 = (src: string): AnalysisResult => {
  const raw = src.replace(/^\n+|\n+$/g, "");

  if (raw.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to convert",
        detail:
          "Paste text to encode, or base64 to decode. The direction is detected automatically.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const trimmed = raw.trim();

  // A JWT has to be checked before anything else: it is three base64url
  // segments joined by dots, so the dots make it fail the plain-base64 test
  // and it would otherwise be *encoded* rather than recognised.
  const jwtParts = trimmed.split(".");
  if (
    jwtParts.length === 3 &&
    jwtParts[0] !== "" &&
    jwtParts[1] !== "" &&
    jwtParts.every((part) => /^[A-Za-z0-9_-]*$/.test(part))
  ) {
    const labels = ["header", "payload", "signature"];
    const sections = jwtParts.map((part, i) => {
      if (i === 2) {
        return `${labels[i]} (${part.length} chars, not decodable: these are raw signature bytes)`;
      }
      const decoded = decode(part);
      const body = decoded?.text ?? "<not valid UTF-8>";
      return `${labels[i]}:\n${body}`;
    });

    findings.push({
      id: "B64_LOOKS_LIKE_JWT",
      severity: "medium",
      lens: "validity",
      title: "This is a JWT, not a single base64 value",
      resource: "input",
      detail:
        "Three base64url segments joined by dots: header, payload and signature. Decoding the whole string as one value gives you the header followed by noise, so each segment has been decoded separately below.",
      fix: "Use the JWT Decoder on this site, which also decodes the timestamp claims and flags an expired token or alg: none.",
    });

    return {
      verdict: {
        ok: true,
        title: "Decoded as a JWT",
        detail:
          "Each of the three segments decoded on its own. The signature is raw bytes rather than text, so it is described rather than printed.",
      },
      findings,
      formatted: sections.join("\n\n"),
      formattedLabel: "Decoded segments",
      formattedApply: false,
    };
  }

  if (looksEncoded(trimmed)) {
    // --- decode ------------------------------------------------------------
    const decoded = decode(trimmed);
    if (!decoded) {
      return {
        verdict: {
          ok: false,
          title: "Not valid base64",
          detail:
            "The input looks like base64 but does not decode. Check for a truncated copy, or a character outside the alphabet.",
        },
        findings: [],
      };
    }

    const cleaned = trimmed.replace(/\s/g, "");
    const urlSafe = /[-_]/.test(cleaned);
    const unpadded = cleaned.length % 4 !== 0;

    if (urlSafe) {
      findings.push({
        id: "B64_URL_SAFE",
        severity: "info",
        lens: "validity",
        title: "This is the URL-safe alphabet",
        resource: "input",
        detail:
          "It uses - and _ where standard base64 uses + and /, per RFC 4648 section 5. JWTs and many APIs use this variant. A decoder expecting the standard alphabet will reject it.",
        fix: "Nothing to fix. If a strict decoder rejects it, translate - to + and _ to / first.",
      });
    }

    if (unpadded) {
      findings.push({
        id: "B64_NO_PADDING",
        severity: "info",
        lens: "validity",
        title: "Padding is missing and was added to decode",
        resource: "input",
        detail:
          "Base64 pads to a multiple of four with =. Unpadded is normal in JWTs and URLs, and some strict decoders reject it.",
        fix: "Nothing to fix here. If a consumer rejects it, append = until the length is a multiple of four.",
      });
    }

    const kind = decoded.text === null ? sniff(decoded.bytes) : null;

    if (decoded.text === null) {
      return {
        verdict: {
          ok: true,
          title: kind ? `Decoded: ${kind}` : "Decoded to binary data",
          detail: `${decoded.bytes.length.toLocaleString("en-US")} bytes, which are not valid UTF-8 text${kind ? "" : " and match no signature this tool recognises"}. A hex dump is below rather than replacement characters.`,
        },
        findings,
        formatted: hexDump(decoded.bytes),
        formattedLabel: "Decoded bytes (hex)",
        formattedNote:
          "Shown as hex because the bytes are not text. Other decoders print U+FFFD replacement characters here and make it look like corruption.",
        formattedApply: false,
      };
    }

    return {
      verdict: {
        ok: true,
        title: "Decoded",
        detail: `${decoded.bytes.length.toLocaleString("en-US")} bytes, valid UTF-8, ${decoded.text.length.toLocaleString("en-US")} character${decoded.text.length === 1 ? "" : "s"}.`,
      },
      findings,
      formatted: decoded.text,
      formattedLabel: "Decoded text",
      formattedApply: false,
    };
  }

  // --- encode --------------------------------------------------------------
  const standard = encode(raw, false);
  const urlSafeOut = encode(raw, true);
  const nonAscii = [...raw].some((ch) => ch.charCodeAt(0) > 127);

  if (nonAscii) {
    findings.push({
      id: "B64_NON_ASCII",
      severity: "info",
      lens: "validity",
      title: "Input contains non-ASCII characters, encoded as UTF-8",
      resource: "input",
      detail:
        "The text is encoded to UTF-8 bytes first, which is what every modern consumer expects. Tools built on raw btoa() throw an exception here instead, which is why the same string sometimes fails elsewhere.",
      fix: "Nothing to fix. Just confirm the consumer decodes as UTF-8 too.",
    });
  }

  const output =
    standard === urlSafeOut
      ? standard
      : `${standard}\n\nURL-safe (RFC 4648 §5, no padding):\n${urlSafeOut}`;

  return {
    verdict: {
      ok: true,
      title: "Encoded",
      detail: `${new TextEncoder().encode(raw).length.toLocaleString("en-US")} bytes in, ${standard.length.toLocaleString("en-US")} characters out. Base64 always costs about a third more size.`,
    },
    findings,
    formatted: output,
    formattedLabel: "Base64",
    formattedApply: false,
  };
};
