// Just enough X.509 to answer "when does this expire, who issued it, and what
// names does it actually cover".
//
// Written rather than pulled in because the alternatives are a megabyte of
// general-purpose ASN.1 for a handful of fields, and because the browser's own
// certificate handling is not exposed to script at all: there is no API that
// takes a PEM and gives back a notAfter.
//
// Scope is deliberate. This reads what is written inside the certificate, and
// it does not verify a signature, walk a chain to a trust store or check
// revocation. That is the same line the JWT decoder draws, for the same reason:
// printing something reassuring about a question nobody asked is worse than the
// gap. Everything below is a decode, never an assertion of authenticity.
//
// The parser is strict. A malformed certificate returns null rather than a
// best guess, because a wrong expiry date is worse than no expiry date.
//
// Extension parsing was added for the TLS decoder. It is on the same terms:
// an extension whose contents do not parse is left absent rather than guessed
// at, and an unrecognised OID is reported as its dotted form rather than
// dropped, so nothing is silently swallowed.

/** Which CHOICE arm of GeneralName a SAN entry came from. */
export type GeneralNameType = "DNS" | "IP" | "email" | "URI" | "other";

export interface SubjectAltName {
  type: GeneralNameType;
  value: string;
}

export interface CertificateInfo {
  notBefore: Date;
  notAfter: Date;
  /** Common Name from the subject, when there is one. */
  subjectCommonName?: string;
  /** Common Name from the issuer, when there is one. */
  issuerCommonName?: string;
  /** Organisation from the subject. Kubernetes puts RBAC groups here. */
  subjectOrganisations: string[];
  /** Subject and issuer are the same distinguished name. */
  selfSigned: boolean;

  // --- added for the TLS decoder -------------------------------------------
  // Everything above this line predates it and is depended on by kubeconfig.ts.

  /** 1 or 3 in practice. A v1 certificate has no extensions at all, so no SAN. */
  version: number;
  /** Uppercase hex, leading padding byte removed, the way openssl prints it. */
  serialNumber: string;
  /** Whole subject DN in encoding order, e.g. "CN=api.example.com, O=Example". */
  subjectDn: string;
  issuerDn: string;
  /**
   * Uppercase hex of the DER-encoded Name. Chain order is checked by byte
   * equality of these: one certificate is issued by the next when this
   * certificate's issuerDer equals that one's subjectDer. String comparison of
   * the printable DN would call two different names equal whenever they differ
   * only in encoding, which is the case a chain builder has to get right.
   */
  subjectDer: string;
  issuerDer: string;
  /** Signature algorithm name, or the dotted OID when unrecognised. */
  signatureAlgorithm: string;
  /** The digest half on its own, so SHA-1 is checkable without string matching. */
  signatureDigest?: string;
  /** "RSA", "ECDSA", "Ed25519", "DSA", or the dotted OID. */
  publicKeyAlgorithm: string;
  /** Modulus bits for RSA, curve size for EC. Absent when it cannot be read. */
  publicKeyBits?: number;
  /** "P-256" and friends, for EC keys only. */
  publicKeyCurve?: string;
  /** Subject Alternative Names. Empty when the extension is absent. */
  subjectAltNames: SubjectAltName[];
  /** basicConstraints was present. Absent on a leaf is ordinary, on a CA it is not. */
  hasBasicConstraints: boolean;
  isCA: boolean;
  /** pathLenConstraint, when basicConstraints carries one. */
  pathLength?: number;
  /** keyUsage bits by name. Empty when the extension is absent. */
  keyUsage: string[];
  hasKeyUsage: boolean;
  /** extendedKeyUsage purposes by name, or dotted OID when unrecognised. */
  extendedKeyUsage: string[];
  hasExtendedKeyUsage: boolean;
  /** OIDs of extensions marked critical. */
  criticalExtensions: string[];
}

// --- DER reader ------------------------------------------------------------

interface Tlv {
  tag: number;
  /** Offset of the first content byte. */
  contentStart: number;
  contentLength: number;
  /** Offset just past this element. */
  end: number;
}

const readTlv = (bytes: Uint8Array, offset: number): Tlv | null => {
  if (offset + 1 >= bytes.length) return null;

  const tag = bytes[offset];
  let cursor = offset + 1;
  const first = bytes[cursor++];
  let length: number;

  if (first < 0x80) {
    // Short form: the byte is the length.
    length = first;
  } else if (first === 0x80) {
    // Indefinite length is legal in BER and forbidden in DER. A certificate
    // using it is not a certificate we should be reading.
    return null;
  } else {
    const count = first & 0x7f;
    // A length needing more than four bytes is larger than any real
    // certificate and past the point where a JS number stays exact.
    if (count > 4 || cursor + count > bytes.length) return null;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[cursor++];
  }

  const contentStart = cursor;
  const end = contentStart + length;
  if (end > bytes.length) return null;

  return { tag, contentStart, contentLength: length, end };
};

const TAG_BOOLEAN = 0x01;
const TAG_INTEGER = 0x02;
const TAG_BIT_STRING = 0x03;
const TAG_OCTET_STRING = 0x04;
const TAG_OID = 0x06;
const TAG_UTF8_STRING = 0x0c;
const TAG_SEQUENCE = 0x30;
const TAG_SET = 0x31;
const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
const TAG_PRINTABLE_STRING = 0x13;
const TAG_IA5_STRING = 0x16;
const TAG_CONTEXT_0 = 0xa0;
/** [3] EXPLICIT Extensions, the last optional field of a TBSCertificate. */
const TAG_CONTEXT_3 = 0xa3;

const STRING_TAGS = new Set([
  TAG_UTF8_STRING,
  TAG_PRINTABLE_STRING,
  TAG_IA5_STRING,
  0x14, // TeletexString
  0x1e, // BMPString
]);

const decodeText = (bytes: Uint8Array): string =>
  new TextDecoder("utf-8", { fatal: false }).decode(bytes);

const readString = (bytes: Uint8Array, tlv: Tlv): string =>
  decodeText(bytes.subarray(tlv.contentStart, tlv.end));

const toHex = (bytes: Uint8Array): string => {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0").toUpperCase();
  return out;
};

/**
 * An OID as its dotted form. The first byte packs the first two arcs as
 * 40*a + b, and every arc after that is base-128 with the high bit as a
 * continuation flag. Dotted strings are used for the lookup tables below
 * because a table of byte arrays is unreadable and unreviewable.
 */
const oidString = (bytes: Uint8Array, tlv: Tlv): string => {
  if (tlv.contentLength === 0) return "";
  const first = bytes[tlv.contentStart];
  const arcs: number[] = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80];

  let value = 0;
  for (let i = tlv.contentStart + 1; i < tlv.end; i++) {
    // A single arc past 2^46 is not something any real certificate carries,
    // and continuing would silently lose precision, so bail instead.
    if (value > 0x400000000000) return "";
    value = value * 128 + (bytes[i] & 0x7f);
    if ((bytes[i] & 0x80) === 0) {
      arcs.push(value);
      value = 0;
    }
  }

  return arcs.join(".");
};

/** OID 2.5.4.3, commonName. */
const OID_CN = "2.5.4.3";
/** OID 2.5.4.10, organizationName. Kubernetes reads RBAC groups from it. */
const OID_O = "2.5.4.10";

/** Short names for the attributes that appear in a certificate DN. */
const ATTRIBUTE_NAMES: Record<string, string> = {
  "2.5.4.3": "CN",
  "2.5.4.4": "SN",
  "2.5.4.5": "serialNumber",
  "2.5.4.6": "C",
  "2.5.4.7": "L",
  "2.5.4.8": "ST",
  "2.5.4.9": "STREET",
  "2.5.4.10": "O",
  "2.5.4.11": "OU",
  "2.5.4.12": "title",
  "2.5.4.42": "GN",
  "0.9.2342.19200300.100.1.25": "DC",
  "0.9.2342.19200300.100.1.1": "UID",
  "1.2.840.113549.1.9.1": "emailAddress",
};

// Names are OpenSSL's, so a decoded field can be compared against
// `openssl x509 -text` without a translation step in the reader's head.
const SIGNATURE_ALGORITHMS: Record<string, { name: string; digest?: string }> = {
  "1.2.840.113549.1.1.4": { name: "md5WithRSAEncryption", digest: "MD5" },
  "1.2.840.113549.1.1.5": { name: "sha1WithRSAEncryption", digest: "SHA-1" },
  "1.2.840.113549.1.1.11": { name: "sha256WithRSAEncryption", digest: "SHA-256" },
  "1.2.840.113549.1.1.12": { name: "sha384WithRSAEncryption", digest: "SHA-384" },
  "1.2.840.113549.1.1.13": { name: "sha512WithRSAEncryption", digest: "SHA-512" },
  // RSASSA-PSS carries its digest in the parameters rather than the OID, so
  // the digest is left unknown rather than guessed at.
  "1.2.840.113549.1.1.10": { name: "RSASSA-PSS" },
  "1.2.840.10040.4.3": { name: "dsa-with-SHA1", digest: "SHA-1" },
  "2.16.840.1.101.3.4.3.2": { name: "dsa_with_SHA256", digest: "SHA-256" },
  "1.2.840.10045.4.1": { name: "ecdsa-with-SHA1", digest: "SHA-1" },
  "1.2.840.10045.4.3.2": { name: "ecdsa-with-SHA256", digest: "SHA-256" },
  "1.2.840.10045.4.3.3": { name: "ecdsa-with-SHA384", digest: "SHA-384" },
  "1.2.840.10045.4.3.4": { name: "ecdsa-with-SHA512", digest: "SHA-512" },
  "1.3.101.112": { name: "ED25519", digest: "SHA-512" },
  "1.3.101.113": { name: "ED448", digest: "SHAKE256" },
};

const PUBLIC_KEY_ALGORITHMS: Record<string, string> = {
  "1.2.840.113549.1.1.1": "RSA",
  "1.2.840.113549.1.1.10": "RSA-PSS",
  "1.2.840.10045.2.1": "ECDSA",
  "1.2.840.10040.4.1": "DSA",
  "1.3.101.112": "Ed25519",
  "1.3.101.113": "Ed448",
  "1.3.101.110": "X25519",
};

/** Named curves, with the field size that gives the key its strength. */
const CURVES: Record<string, { name: string; bits: number }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", bits: 256 },
  "1.3.132.0.34": { name: "P-384", bits: 384 },
  "1.3.132.0.35": { name: "P-521", bits: 521 },
  "1.3.132.0.33": { name: "P-224", bits: 224 },
  "1.3.132.0.10": { name: "secp256k1", bits: 256 },
  "1.2.840.10045.3.1.1": { name: "P-192", bits: 192 },
};

const OID_SAN = "2.5.29.17";
const OID_BASIC_CONSTRAINTS = "2.5.29.19";
const OID_KEY_USAGE = "2.5.29.15";
const OID_EXT_KEY_USAGE = "2.5.29.37";

/** keyUsage bit positions, in order. Bit 0 is the top bit of the first byte. */
const KEY_USAGE_BITS = [
  "digitalSignature",
  "nonRepudiation",
  "keyEncipherment",
  "dataEncipherment",
  "keyAgreement",
  "keyCertSign",
  "cRLSign",
  "encipherOnly",
  "decipherOnly",
];

export const EKU_SERVER_AUTH = "serverAuth";
export const EKU_CLIENT_AUTH = "clientAuth";

const EXT_KEY_USAGES: Record<string, string> = {
  "1.3.6.1.5.5.7.3.1": EKU_SERVER_AUTH,
  "1.3.6.1.5.5.7.3.2": EKU_CLIENT_AUTH,
  "1.3.6.1.5.5.7.3.3": "codeSigning",
  "1.3.6.1.5.5.7.3.4": "emailProtection",
  "1.3.6.1.5.5.7.3.8": "timeStamping",
  "1.3.6.1.5.5.7.3.9": "OCSPSigning",
  "1.3.6.1.5.5.7.3.5": "ipsecEndSystem",
  "1.3.6.1.5.5.7.3.6": "ipsecTunnel",
  "1.3.6.1.5.5.7.3.7": "ipsecUser",
  // anyExtendedKeyUsage. Present means "no restriction", which is not the
  // same as the extension being absent and is worth showing as itself.
  "2.5.29.37.0": "anyExtendedKeyUsage",
};

/**
 * ASN.1 time. UTCTime carries a two-digit year, and RFC 5280 pins the
 * interpretation: 50 and above is 19xx, below 50 is 20xx. Getting this
 * backwards puts a 2049 expiry in 1949, which is exactly the kind of quiet
 * wrongness this parser exists to avoid.
 */
const readTime = (bytes: Uint8Array, tlv: Tlv): Date | null => {
  const text = readString(bytes, tlv).trim();

  if (tlv.tag === TAG_UTC_TIME) {
    const m = /^([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})?Z$/.exec(text);
    if (!m) return null;
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return new Date(
      Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0")),
    );
  }

  if (tlv.tag === TAG_GENERALIZED_TIME) {
    const m = /^([0-9]{4})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})?(?:\.[0-9]+)?Z$/.exec(text);
    if (!m) return null;
    return new Date(
      Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] ?? "0"),
      ),
    );
  }

  return null;
};

interface NameAttribute {
  oid: string;
  value: string;
}

/**
 * Flatten a Name into its attributes, in encoding order. A Name is a SEQUENCE
 * of SET of SEQUENCE { type OID, value ANY }, and the nesting is why this is
 * three loops rather than a lookup.
 */
const readName = (bytes: Uint8Array, name: Tlv): NameAttribute[] => {
  const out: NameAttribute[] = [];
  let rdnCursor = name.contentStart;

  while (rdnCursor < name.end) {
    const rdn = readTlv(bytes, rdnCursor);
    if (!rdn || rdn.tag !== TAG_SET) break;
    rdnCursor = rdn.end;

    let pairCursor = rdn.contentStart;
    while (pairCursor < rdn.end) {
      const pair = readTlv(bytes, pairCursor);
      if (!pair || pair.tag !== TAG_SEQUENCE) break;
      pairCursor = pair.end;

      const type = readTlv(bytes, pair.contentStart);
      if (!type || type.tag !== TAG_OID) continue;
      const value = readTlv(bytes, type.end);
      if (!value || !STRING_TAGS.has(value.tag)) continue;

      out.push({ oid: oidString(bytes, type), value: readString(bytes, value) });
    }
  }

  return out;
};

const attributeValues = (attributes: NameAttribute[], oid: string): string[] =>
  attributes.filter((a) => a.oid === oid).map((a) => a.value);

/** "CN=api.example.com, O=Example Ltd". Unknown attributes keep their OID. */
const formatDn = (attributes: NameAttribute[]): string =>
  attributes
    .map((a) => `${ATTRIBUTE_NAMES[a.oid] ?? a.oid}=${a.value}`)
    .join(", ");

const sameBytes = (bytes: Uint8Array, a: Tlv, b: Tlv): boolean => {
  if (a.end - a.contentStart !== b.end - b.contentStart) return false;
  for (let i = 0; i < a.end - a.contentStart; i++) {
    if (bytes[a.contentStart + i] !== bytes[b.contentStart + i]) return false;
  }
  return true;
};

/**
 * Bit length of a DER INTEGER's magnitude. DER pads a positive integer whose
 * top bit is set with a leading zero byte, so counting the encoded bytes would
 * report a 2048 bit RSA modulus as 2056.
 */
const integerBits = (bytes: Uint8Array, tlv: Tlv): number => {
  let i = tlv.contentStart;
  while (i < tlv.end && bytes[i] === 0) i++;
  if (i >= tlv.end) return 0;

  let bits = (tlv.end - i) * 8;
  let top = bytes[i];
  while (top < 0x80) {
    bits--;
    top <<= 1;
  }
  return bits;
};

/** An IP SAN is raw address bytes, four for v4 and sixteen for v6. */
const formatIp = (raw: Uint8Array): string => {
  if (raw.length === 4) return Array.from(raw).join(".");
  if (raw.length === 16) {
    const groups: string[] = [];
    for (let i = 0; i < 16; i += 2) {
      groups.push(((raw[i] << 8) | raw[i + 1]).toString(16));
    }
    return groups.join(":");
  }
  return toHex(raw);
};

/**
 * GeneralNames. Every arm is IMPLICITly tagged, so the context tag number
 * carries the type and the content is the bare value with no inner TLV. A
 * parser that expects an inner IA5String here reads the first byte of the
 * hostname as a tag and returns nothing.
 */
const readSubjectAltNames = (inner: Uint8Array): SubjectAltName[] => {
  const out: SubjectAltName[] = [];
  const seq = readTlv(inner, 0);
  if (!seq || seq.tag !== TAG_SEQUENCE) return out;

  let cursor = seq.contentStart;
  while (cursor < seq.end) {
    const gn = readTlv(inner, cursor);
    if (!gn) break;
    cursor = gn.end;

    const arm = gn.tag & 0x1f;
    const raw = inner.subarray(gn.contentStart, gn.end);

    if (arm === 2) out.push({ type: "DNS", value: decodeText(raw) });
    else if (arm === 1) out.push({ type: "email", value: decodeText(raw) });
    else if (arm === 6) out.push({ type: "URI", value: decodeText(raw) });
    else if (arm === 7) out.push({ type: "IP", value: formatIp(raw) });
    // otherName, x400Address, directoryName, ediPartyName and registeredID are
    // reported as present rather than decoded. None of them is used for TLS
    // hostname matching, and printing a wrong rendering would be worse than
    // saying an entry of that kind is there.
    else out.push({ type: "other", value: `GeneralName [${arm}]` });
  }

  return out;
};

const readBasicConstraints = (
  inner: Uint8Array,
): { isCA: boolean; pathLength?: number } => {
  const seq = readTlv(inner, 0);
  if (!seq || seq.tag !== TAG_SEQUENCE) return { isCA: false };

  let isCA = false;
  let pathLength: number | undefined;
  let cursor = seq.contentStart;

  const first = readTlv(inner, cursor);
  if (first && first.tag === TAG_BOOLEAN) {
    // DEFAULT FALSE, so an absent boolean means a non-CA certificate.
    isCA = inner[first.contentStart] !== 0;
    cursor = first.end;
  }

  const second = readTlv(inner, cursor);
  if (second && second.tag === TAG_INTEGER && second.contentLength <= 4) {
    let value = 0;
    for (let i = second.contentStart; i < second.end; i++) value = value * 256 + inner[i];
    pathLength = value;
  }

  return { isCA, pathLength };
};

const readKeyUsage = (inner: Uint8Array): string[] => {
  const bitString = readTlv(inner, 0);
  if (!bitString || bitString.tag !== TAG_BIT_STRING || bitString.contentLength < 1) {
    return [];
  }

  // The first content byte is the count of unused trailing bits, not data.
  const unused = inner[bitString.contentStart];
  const data = inner.subarray(bitString.contentStart + 1, bitString.end);
  const total = data.length * 8 - unused;
  const out: string[] = [];

  for (let bit = 0; bit < Math.min(total, KEY_USAGE_BITS.length); bit++) {
    const byte = data[bit >> 3];
    if ((byte & (0x80 >> (bit & 7))) !== 0) out.push(KEY_USAGE_BITS[bit]);
  }

  return out;
};

const readExtKeyUsage = (inner: Uint8Array): string[] => {
  const seq = readTlv(inner, 0);
  if (!seq || seq.tag !== TAG_SEQUENCE) return [];

  const out: string[] = [];
  let cursor = seq.contentStart;
  while (cursor < seq.end) {
    const oid = readTlv(inner, cursor);
    if (!oid || oid.tag !== TAG_OID) break;
    cursor = oid.end;
    const dotted = oidString(inner, oid);
    out.push(EXT_KEY_USAGES[dotted] ?? dotted);
  }
  return out;
};

/** Fields read out of a SubjectPublicKeyInfo. */
const readPublicKey = (
  bytes: Uint8Array,
  spki: Tlv,
): { algorithm: string; bits?: number; curve?: string } => {
  const algorithm = readTlv(bytes, spki.contentStart);
  if (!algorithm || algorithm.tag !== TAG_SEQUENCE) return { algorithm: "unknown" };

  const oid = readTlv(bytes, algorithm.contentStart);
  if (!oid || oid.tag !== TAG_OID) return { algorithm: "unknown" };
  const dotted = oidString(bytes, oid);
  const name = PUBLIC_KEY_ALGORITHMS[dotted] ?? dotted;

  const bitString = readTlv(bytes, algorithm.end);
  if (!bitString || bitString.tag !== TAG_BIT_STRING || bitString.contentLength < 1) {
    return { algorithm: name };
  }
  // Same unused-bits byte as keyUsage. It is always zero for a public key.
  const key = bytes.subarray(bitString.contentStart + 1, bitString.end);

  if (name === "RSA" || name === "RSA-PSS") {
    // RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER }
    const seq = readTlv(key, 0);
    if (!seq || seq.tag !== TAG_SEQUENCE) return { algorithm: name };
    const modulus = readTlv(key, seq.contentStart);
    if (!modulus || modulus.tag !== TAG_INTEGER) return { algorithm: name };
    return { algorithm: name, bits: integerBits(key, modulus) };
  }

  if (name === "ECDSA") {
    // The curve lives in the algorithm parameters, not in the key itself.
    const params = readTlv(bytes, oid.end);
    if (params && params.tag === TAG_OID) {
      const curve = CURVES[oidString(bytes, params)];
      if (curve) return { algorithm: name, bits: curve.bits, curve: curve.name };
      return { algorithm: name, curve: oidString(bytes, params) };
    }
    // No named curve. An uncompressed point is 0x04 followed by X and Y of
    // equal length, which still gives the field size.
    if (key.length > 1 && key[0] === 0x04) {
      return { algorithm: name, bits: ((key.length - 1) / 2) * 8 };
    }
    return { algorithm: name };
  }

  if (name === "Ed25519" || name === "X25519") return { algorithm: name, bits: 256 };
  if (name === "Ed448") return { algorithm: name, bits: 448 };

  if (name === "DSA") {
    // The key size of a DSA key is the size of p, in the parameters.
    const params = readTlv(bytes, oid.end);
    if (params && params.tag === TAG_SEQUENCE) {
      const p = readTlv(bytes, params.contentStart);
      if (p && p.tag === TAG_INTEGER) return { algorithm: name, bits: integerBits(bytes, p) };
    }
  }

  return { algorithm: name };
};

/**
 * A bare SubjectPublicKeyInfo, with no certificate around it.
 *
 * A DKIM record's `p=` tag is exactly this: base64 of an SPKI, the same
 * structure the certificate parser already walks, with nothing wrapping it.
 * Exported rather than reimplemented, because the useful answer there is the RSA
 * modulus size, and a second DER reader written to get one number is a second
 * DER reader to get wrong. Returns null when the bytes are not an SPKI at all,
 * which for DKIM usually means a private key was published by mistake.
 */
export const parseSpki = (
  der: Uint8Array,
): { algorithm: string; bits?: number; curve?: string } | null => {
  const spki = readTlv(der, 0);
  if (!spki || spki.tag !== TAG_SEQUENCE) return null;
  const info = readPublicKey(der, spki);
  return info.algorithm === "unknown" ? null : info;
};

/** Fill the extension-derived fields. Silent on anything it cannot read. */
const readExtensions = (bytes: Uint8Array, wrapper: Tlv, into: CertificateInfo): void => {
  const seq = readTlv(bytes, wrapper.contentStart);
  if (!seq || seq.tag !== TAG_SEQUENCE) return;

  let cursor = seq.contentStart;
  while (cursor < seq.end) {
    const ext = readTlv(bytes, cursor);
    if (!ext || ext.tag !== TAG_SEQUENCE) break;
    cursor = ext.end;

    const idTlv = readTlv(bytes, ext.contentStart);
    if (!idTlv || idTlv.tag !== TAG_OID) continue;
    const id = oidString(bytes, idTlv);

    let after = idTlv.end;
    const maybeCritical = readTlv(bytes, after);
    if (maybeCritical && maybeCritical.tag === TAG_BOOLEAN) {
      if (bytes[maybeCritical.contentStart] !== 0) into.criticalExtensions.push(id);
      after = maybeCritical.end;
    }

    const value = readTlv(bytes, after);
    if (!value || value.tag !== TAG_OCTET_STRING) continue;
    // extnValue wraps a second, independent DER document. Slicing it means the
    // inner parse cannot walk off the end into the next extension.
    const inner = bytes.subarray(value.contentStart, value.end);

    if (id === OID_SAN) {
      into.subjectAltNames = readSubjectAltNames(inner);
    } else if (id === OID_BASIC_CONSTRAINTS) {
      const bc = readBasicConstraints(inner);
      into.hasBasicConstraints = true;
      into.isCA = bc.isCA;
      into.pathLength = bc.pathLength;
    } else if (id === OID_KEY_USAGE) {
      into.hasKeyUsage = true;
      into.keyUsage = readKeyUsage(inner);
    } else if (id === OID_EXT_KEY_USAGE) {
      into.hasExtendedKeyUsage = true;
      into.extendedKeyUsage = readExtKeyUsage(inner);
    }
  }
};

// --- entry points ----------------------------------------------------------

const stripArmour = (text: string): string =>
  text
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");

const decodeBase64 = (body: string): Uint8Array | null => {
  if (body === "" || !/^[A-Za-z0-9+/]*={0,2}$/.test(body)) return null;
  try {
    const binary = atob(body);
    return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
};

/** Does this buffer start with PEM armour rather than a DER SEQUENCE tag. */
const looksLikePem = (bytes: Uint8Array): boolean => {
  if (bytes.length < 11) return false;
  const head = String.fromCharCode(...bytes.subarray(0, 11));
  return head === "-----BEGIN ";
};

/**
 * PEM, bare base64 DER, or base64 of a PEM file, to DER.
 *
 * That last case is not a curiosity: it is what a kubeconfig actually holds.
 * `certificate-authority-data` is the base64 of the certificate *file*, so
 * decoding once gives back PEM text rather than DER, and a parser that
 * assumes otherwise reports every real kubeconfig certificate as unreadable.
 * The unwrap happens once, so a value cannot recurse indefinitely.
 */
export const pemToDer = (input: string, unwrapped = false): Uint8Array | null => {
  const bytes = decodeBase64(stripArmour(input));
  if (!bytes) return null;

  if (!unwrapped && looksLikePem(bytes)) {
    return pemToDer(new TextDecoder("utf-8", { fatal: false }).decode(bytes), true);
  }

  return bytes;
};

export interface PemBlock {
  /** The label between BEGIN and END, e.g. "CERTIFICATE" or "PRIVATE KEY". */
  label: string;
  /** The whole armoured block, BEGIN and END lines included. */
  text: string;
  /** 1-based line of the BEGIN line within the text it was found in. */
  line: number;
}

/**
 * Every armoured block in a PEM file, in order.
 *
 * A tls.crt is a concatenation, and the order of the blocks is load-bearing:
 * the leaf has to be first. Splitting by text rather than decoding the whole
 * file at once is what makes it possible to say which block failed, and to
 * notice a private key sitting in a file that should hold only certificates.
 */
export const splitPemBlocks = (text: string): PemBlock[] => {
  const lines = text.split(/\r?\n/);
  const blocks: PemBlock[] = [];

  let label: string | null = null;
  let start = 0;
  let collected: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const begin = /^\s*-----BEGIN ([A-Za-z0-9 .]+)-----\s*$/.exec(line);

    if (begin) {
      // A second BEGIN before an END means the first block was truncated. The
      // partial block is dropped rather than repaired: a half certificate is
      // not a certificate.
      label = begin[1].trim();
      start = i + 1;
      collected = [line.trim()];
      continue;
    }

    if (label === null) continue;
    collected.push(line.trim());

    if (/^\s*-----END /.test(line)) {
      blocks.push({ label, text: collected.join("\n"), line: start });
      label = null;
      collected = [];
    }
  }

  return blocks;
};

/**
 * Parse the first certificate in a DER buffer.
 *
 * TBSCertificate is a fixed sequence of fields, so the fields before validity
 * are walked past by structure rather than searched for. The optional
 * [0] EXPLICIT version tag is the only variable part, and skipping it wrongly
 * is what makes naive parsers read the serial number as a date.
 */
export const parseCertificate = (der: Uint8Array): CertificateInfo | null => {
  const certificate = readTlv(der, 0);
  if (!certificate || certificate.tag !== TAG_SEQUENCE) return null;

  const tbs = readTlv(der, certificate.contentStart);
  if (!tbs || tbs.tag !== TAG_SEQUENCE) return null;

  let cursor = tbs.contentStart;

  let version = 1;
  const maybeVersion = readTlv(der, cursor);
  if (!maybeVersion) return null;
  if (maybeVersion.tag === TAG_CONTEXT_0) {
    const versionInt = readTlv(der, maybeVersion.contentStart);
    // The encoded value is zero-based, so v3 is written as 2.
    if (versionInt && versionInt.tag === TAG_INTEGER && versionInt.contentLength === 1) {
      version = der[versionInt.contentStart] + 1;
    }
    cursor = maybeVersion.end;
  }

  const serial = readTlv(der, cursor);
  if (!serial || serial.tag !== TAG_INTEGER) return null;
  cursor = serial.end;

  const signature = readTlv(der, cursor);
  if (!signature || signature.tag !== TAG_SEQUENCE) return null;
  cursor = signature.end;

  const issuer = readTlv(der, cursor);
  if (!issuer || issuer.tag !== TAG_SEQUENCE) return null;
  cursor = issuer.end;

  const validity = readTlv(der, cursor);
  if (!validity || validity.tag !== TAG_SEQUENCE) return null;
  cursor = validity.end;

  const subject = readTlv(der, cursor);
  if (!subject || subject.tag !== TAG_SEQUENCE) return null;
  cursor = subject.end;

  const spki = readTlv(der, cursor);
  if (!spki || spki.tag !== TAG_SEQUENCE) return null;
  cursor = spki.end;

  const notBeforeTlv = readTlv(der, validity.contentStart);
  if (!notBeforeTlv) return null;
  const notAfterTlv = readTlv(der, notBeforeTlv.end);
  if (!notAfterTlv) return null;

  const notBefore = readTime(der, notBeforeTlv);
  const notAfter = readTime(der, notAfterTlv);
  if (!notBefore || !notAfter) return null;
  if (Number.isNaN(notBefore.getTime()) || Number.isNaN(notAfter.getTime())) return null;

  const subjectAttributes = readName(der, subject);
  const issuerAttributes = readName(der, issuer);

  // The certificate-level AlgorithmIdentifier, which is the one the signature
  // was actually made with. RFC 5280 requires it to equal tbsCertificate
  // .signature, and a mismatch is a forgery attempt rather than a field worth
  // reporting, so the outer one is read and the inner one ignored.
  let signatureAlgorithm = "unknown";
  let signatureDigest: string | undefined;
  const outerAlgorithm = readTlv(der, tbs.end);
  if (outerAlgorithm && outerAlgorithm.tag === TAG_SEQUENCE) {
    const oid = readTlv(der, outerAlgorithm.contentStart);
    if (oid && oid.tag === TAG_OID) {
      const dotted = oidString(der, oid);
      const known = SIGNATURE_ALGORITHMS[dotted];
      signatureAlgorithm = known?.name ?? dotted;
      signatureDigest = known?.digest;
    }
  }

  const key = readPublicKey(der, spki);

  // openssl and Node both print the serial as the magnitude, so the leading
  // zero DER adds to keep a positive integer positive is dropped here too.
  let serialStart = serial.contentStart;
  while (serialStart < serial.end - 1 && der[serialStart] === 0) serialStart++;

  const info: CertificateInfo = {
    notBefore,
    notAfter,
    subjectCommonName: attributeValues(subjectAttributes, OID_CN)[0],
    issuerCommonName: attributeValues(issuerAttributes, OID_CN)[0],
    subjectOrganisations: attributeValues(subjectAttributes, OID_O),
    selfSigned: sameBytes(der, issuer, subject),

    version,
    serialNumber: toHex(der.subarray(serialStart, serial.end)),
    subjectDn: formatDn(subjectAttributes),
    issuerDn: formatDn(issuerAttributes),
    subjectDer: toHex(der.subarray(subject.contentStart, subject.end)),
    issuerDer: toHex(der.subarray(issuer.contentStart, issuer.end)),
    signatureAlgorithm,
    signatureDigest,
    publicKeyAlgorithm: key.algorithm,
    publicKeyBits: key.bits,
    publicKeyCurve: key.curve,
    subjectAltNames: [],
    hasBasicConstraints: false,
    isCA: false,
    keyUsage: [],
    hasKeyUsage: false,
    extendedKeyUsage: [],
    hasExtendedKeyUsage: false,
    criticalExtensions: [],
  };

  // issuerUniqueID [1] and subjectUniqueID [2] are IMPLICIT, optional and
  // effectively never present. Walking by tag rather than assuming extensions
  // come straight after the key keeps the search right if one ever is.
  while (cursor < tbs.end) {
    const next = readTlv(der, cursor);
    if (!next) break;
    if (next.tag === TAG_CONTEXT_3) {
      readExtensions(der, next, info);
      break;
    }
    cursor = next.end;
  }

  return info;
};

/** Convenience: PEM or bare base64 in, certificate out. */
export const parsePem = (input: string): CertificateInfo | null => {
  const der = pemToDer(input);
  return der ? parseCertificate(der) : null;
};

/** Whole days from now until the date. Negative once it has passed. */
export const daysUntil = (date: Date, now: Date): number =>
  Math.floor((date.getTime() - now.getTime()) / 86400000);
