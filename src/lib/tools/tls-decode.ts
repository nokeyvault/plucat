// Decode a TLS certificate, a chain, or a whole kubernetes.io/tls Secret,
// without handing any of it to a server.
//
// Almost every "certificate decoder" on the web posts the certificate to a
// backend. That is survivable for a public leaf, which anybody can fetch from
// the server anyway, and it is not survivable for the thing people actually
// paste, which is a Secret manifest with tls.key sitting next to tls.crt. This
// page reads the input in the tab, and it never decodes, prints or echoes
// private key material even when it is handed some.
//
// Four things here are worth more than a field listing:
//
//  - commonName has been ignored by browsers since Chrome 58 in 2017. A
//    certificate with a CN and no subjectAltName is rejected outright, and the
//    error, ERR_CERT_COMMON_NAME_INVALID, names the field that no longer
//    matters rather than the one that is missing.
//  - A wildcard SAN replaces exactly one label. *.example.com does not cover
//    example.com and does not cover a.b.example.com. Both halves of that
//    surprise cost a deployment each.
//  - Chain order is load-bearing and silent. A tls.crt has to be leaf first,
//    then intermediates, with the root left out. A reversed chain or a missing
//    intermediate still works in the browser you tested in, because it already
//    had the intermediate cached from another site, and fails elsewhere. This
//    is where "it works on my machine" comes from with TLS.
//  - A Kubernetes TLS Secret has to use exactly the keys tls.crt and tls.key.
//    Get the name wrong and the Ingress controller does not error: it quietly
//    serves its own default self-signed certificate, so the symptom is a
//    browser warning naming a hostname you have never heard of.
//
// Nothing here verifies a signature, walks a chain to a trust store or checks
// revocation. All three need either the network or a trust store this page
// does not have, and every result says so.

import type { AnalysisResult, Finding, Verdict } from "./findings";
import { parseYaml } from "./yaml-lint";
import {
  daysUntil,
  parseCertificate,
  splitPemBlocks,
  type CertificateInfo,
  type SubjectAltName,
} from "./x509";

/** Expiry inside this window is worth acting on today, not next sprint. */
const EXPIRY_WARNING_DAYS = 30;

/**
 * The lifetime past which Safari, and then Chrome, reject a publicly trusted
 * certificate outright. Applies to certificates issued after 1 September 2020
 * that chain to a root in the operating system's trust store; a private CA is
 * exempt, which is why the finding says which case you are in.
 */
const MAX_CLIENT_LIFETIME_DAYS = 398;

/** What a public CA is allowed to issue as of the March 2026 reduction. */
const MAX_ISSUANCE_DAYS = 200;

/** RSA below this is refused by every current TLS client. */
const MIN_RSA_BITS = 2048;

/** The only curves in the TLS supported groups that browsers offer. */
const BROWSER_CURVES = new Set(["P-256", "P-384", "P-521"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const pad = (text: string, width: number): string =>
  text + " ".repeat(Math.max(0, width - text.length));

const iso = (date: Date): string => `${date.toISOString().slice(0, 19)}Z`;

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

// --- input handling --------------------------------------------------------

/**
 * Base64 with no armour. Kept local rather than reusing x509's `pemToDer`
 * because that one unwraps to the *first* certificate, and a chain pasted as
 * base64 has to keep all of them.
 */
const decodeBase64 = (body: string): Uint8Array | null => {
  const clean = body.replace(/\s+/g, "");
  if (clean === "" || clean.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
  try {
    return Uint8Array.from(atob(clean), (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
};

const decodeUtf8 = (bytes: Uint8Array): string =>
  new TextDecoder("utf-8", { fatal: false }).decode(bytes);

interface Slot {
  info: CertificateInfo;
  /** 1-based line in the pasted text, when the input was PEM we can point at. */
  line?: number;
}

interface Material {
  slots: Slot[];
  /**
   * Blocks that claimed to be certificates and did not decode. The number is a
   * 1-based line in the pasted text, or 0 when the block came out of something
   * we decoded, where a line number would point into a buffer nobody can see.
   */
  unreadable: number[];
  /** Labels of any key blocks seen. The bodies are never touched. */
  privateKeyLabels: string[];
  /** A certificate signing request was pasted instead of a certificate. */
  csr: boolean;
}

const KEY_LABEL = /(^|\s)PRIVATE KEY$/;

const emptyMaterial = (): Material => ({
  slots: [],
  unreadable: [],
  privateKeyLabels: [],
  csr: false,
});

/**
 * Certificates out of a blob of PEM, base64 of PEM, or raw DER.
 *
 * `attributeLines` is false once the text is something we decoded rather than
 * something the visitor pasted, because a line number into a buffer they
 * cannot see points at nothing.
 */
const readMaterial = (text: string, attributeLines: boolean, depth = 0): Material => {
  const out = emptyMaterial();
  const blocks = splitPemBlocks(text);

  if (blocks.length > 0) {
    for (const block of blocks) {
      if (KEY_LABEL.test(block.label)) {
        // Recorded by label only. The body is never decoded, printed or
        // carried anywhere a finding or the formatted panel could reach.
        out.privateKeyLabels.push(block.label);
        continue;
      }
      if (/CERTIFICATE REQUEST$/.test(block.label)) {
        out.csr = true;
        continue;
      }
      if (!/CERTIFICATE$/.test(block.label)) continue;

      const der = decodeBase64(
        block.text.replace(/-----(BEGIN|END)[^-]*-----/g, ""),
      );
      const info = der ? parseCertificate(der) : null;
      if (info) out.slots.push({ info, line: attributeLines ? block.line : undefined });
      else out.unreadable.push(attributeLines ? block.line : 0);
    }
    return out;
  }

  // No armour. Either base64 of a whole PEM file, which is what a Secret and a
  // kubeconfig hold, or raw DER pasted as base64.
  const bytes = decodeBase64(text);
  if (!bytes) return out;

  if (depth === 0 && bytes.length > 11 && decodeUtf8(bytes.subarray(0, 11)) === "-----BEGIN ") {
    return readMaterial(decodeUtf8(bytes), false, depth + 1);
  }

  const info = parseCertificate(bytes);
  if (info) out.slots.push({ info });
  else out.unreadable.push(0);
  return out;
};

interface SecretShape {
  name: string;
  namespace: string;
  type: string;
  keys: string[];
  hasKey: boolean;
  usedStringData: boolean;
}

/**
 * What is wrong with the Secret as an object, independently of whether the
 * certificate inside it could be read.
 *
 * Separated out because the interesting case is exactly the one where the
 * certificate cannot be found: a Secret whose key is called `cert.pem` has
 * nothing to decode, and "the key name is wrong" is the entire answer. An
 * early return that dropped these findings would refuse to say why.
 */
const secretFindings = (secret: SecretShape): Finding[] => {
  const findings: Finding[] = [];
  const id = `Secret/${secret.namespace}/${secret.name}`;

  if (secret.type !== "kubernetes.io/tls") {
    findings.push({
      id: "TLS_SECRET_WRONG_TYPE",
      severity: "high",
      lens: "validity",
      title: `This Secret is type ${secret.type}, not kubernetes.io/tls`,
      resource: id,
      detail:
        "The API server only enforces that tls.crt and tls.key exist on the typed form, so an Opaque Secret with the right keys usually still works with an Ingress. It stops working the moment anything else reads it by type: cert-manager, an admission policy, or a controller that lists Secrets of that type.",
      fix: "Recreate it: kubectl create secret tls NAME --cert=tls.crt --key=tls.key.",
    });
  }

  // The keys an Ingress controller actually looks for. ca.crt is the one
  // legitimate extra: ingress-nginx reads it for client certificate auth.
  const allowed = new Set(["tls.crt", "tls.key", "ca.crt"]);
  const unexpected = secret.keys.filter((k) => !allowed.has(k));

  if (unexpected.length > 0) {
    findings.push({
      id: "TLS_SECRET_WRONG_KEYS",
      severity: "critical",
      lens: "reliability",
      title: `This Secret carries ${unexpected.join(", ")}, which no Ingress controller reads`,
      resource: id,
      detail:
        "The key names are fixed at tls.crt and tls.key. Anything else and the controller does not fail and does not log an error at any normal level: it falls back to its own default self-signed certificate, so the site comes up with a browser warning naming a hostname nobody recognises. That symptom looks like a routing problem and is a spelling problem.",
      fix: `Rename ${unexpected.join(" and ")} to tls.crt and tls.key. kubectl create secret tls does it correctly.`,
      evidence: secret.keys.join("\n"),
    });
  }

  if (!secret.hasKey) {
    findings.push({
      id: "TLS_SECRET_NO_PRIVATE_KEY",
      severity: "high",
      lens: "validity",
      title: "There is no tls.key in this Secret",
      resource: id,
      detail:
        "A certificate cannot terminate a connection without its private key. A kubernetes.io/tls Secret is rejected at creation without both keys, so this manifest either fails to apply or is not the whole object.",
      fix: "Include tls.key, or use kubectl create secret tls with both files.",
    });
  } else {
    findings.push({
      id: "TLS_SECRET_KEY_PRESENT",
      severity: "info",
      lens: "security",
      title: "tls.key is present, and was not decoded or shown",
      resource: id,
      detail:
        "This tool reads tls.crt only. The key was recorded as present and nothing else was done with it. That distinction matters for what you just pasted: this manifest is the private key, and a Secret is base64, not encryption, so it is readable by anyone who can read the file or the object.",
      fix: "Keep the manifest out of git. Sealed Secrets, External Secrets Operator or SOPS all solve storing it; none of them change what this file is.",
    });
  }

  if (secret.usedStringData) {
    findings.push({
      id: "TLS_SECRET_STRINGDATA",
      severity: "info",
      lens: "validity",
      title: "The certificate is in stringData rather than data",
      resource: id,
      detail:
        "That is valid: the API server base64-encodes stringData into data when the object is written, and stringData wins where both set the same key. It is write-only, so it will not be there when you read the Secret back.",
      fix: "Nothing to change.",
    });
  }

  return findings;
};

const fail = (
  title: string,
  detail: string,
  findings: Finding[] = [],
  verdict: Partial<Verdict> = {},
): AnalysisResult => ({
  verdict: { ok: false, title, detail, ...verdict },
  findings,
});

// --- name matching ---------------------------------------------------------

const normaliseHost = (host: string): string =>
  host.trim().toLowerCase().replace(/\.$/, "");

/**
 * Does `san` cover `host`. A wildcard replaces exactly one label, so
 * *.example.com covers a.example.com and covers neither example.com nor
 * a.b.example.com. Both of those are surprises that reach production.
 */
const sanCovers = (san: string, host: string): boolean => {
  const s = normaliseHost(san);
  const h = normaliseHost(host);
  if (s === h) return true;
  if (!s.startsWith("*.")) return false;

  const suffix = s.slice(1); // keeps the leading dot
  if (!h.endsWith(suffix)) return false;
  const label = h.slice(0, h.length - suffix.length);
  return label.length > 0 && !label.includes(".");
};

/** Why a wildcard SAN will not work, or null when it is a normal one. */
const wildcardProblem = (name: string): string | null => {
  const stars = (name.match(/\*/g) ?? []).length;
  if (stars === 0) return null;

  const labels = name.split(".");
  if (stars > 1) return "it carries more than one wildcard";
  if (!labels[0].includes("*")) return "the wildcard is not in the leftmost label";
  if (labels[0] !== "*") return "it is a partial-label wildcard, such as api-*.example.com";
  if (labels.length < 3) return "it wildcards a top-level domain";
  return null;
};

/** An IPv4 or IPv6 literal written into a DNS SAN rather than an IP SAN. */
const looksLikeIpLiteral = (value: string): boolean =>
  /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(value) ||
  (/^[0-9a-fA-F:]+$/.test(value) && value.includes(":"));

const describeSan = (entry: SubjectAltName): string => {
  if (entry.type !== "DNS") return "";
  const name = entry.value;
  if (!name.startsWith("*.")) return "exact match only";
  const apex = name.slice(2);
  return `one label only: a.${apex} yes, ${apex} no, a.b.${apex} no`;
};

/**
 * A certificate that exists to sign other certificates rather than to be
 * served. keyCertSign without digitalSignature is the distinguishing mark; a
 * self-signed certificate from `openssl req -x509` carries CA:TRUE but no
 * keyUsage at all, and that one really is being served, so it does not qualify.
 */
const isSigningOnly = (cert: CertificateInfo): boolean =>
  cert.isCA &&
  cert.hasKeyUsage &&
  cert.keyUsage.includes("keyCertSign") &&
  !cert.keyUsage.includes("digitalSignature") &&
  !cert.keyUsage.includes("keyEncipherment");

// --- the analyzer ----------------------------------------------------------

export const decodeTlsCertificate = (src: string, now = new Date()): AnalysisResult => {
  if (src.trim() === "") {
    return fail(
      "Nothing to decode",
      "Paste a PEM certificate, a chain, or a whole kubernetes.io/tls Secret. It is read in this tab and nothing is sent anywhere, which matters because a TLS Secret contains the private key.",
    );
  }

  const findings: Finding[] = [];
  let secret: SecretShape | undefined;
  let material: Material;

  // A Secret is recognised before anything else, but only when the input does
  // not start with PEM armour: a bare certificate is not YAML and running it
  // through the YAML parser would report a syntax error instead of decoding it.
  const looksLikeYaml =
    !/^\s*-----BEGIN /.test(src) &&
    /^[ \t]*(apiVersion|kind|metadata|type|data|stringData)[ \t]*:/m.test(src);

  if (looksLikeYaml) {
    const parsed = parseYaml(src);
    if (!parsed.verdict.ok) return { verdict: parsed.verdict, findings: [] };

    const doc = parsed.documents.find(isRecord) as Record<string, any> | undefined;
    if (!doc) {
      return fail("Not a Secret", "The YAML parses but contains no mapping to read.");
    }

    const kind = typeof doc.kind === "string" ? doc.kind : "";
    if (kind === "Ingress") {
      return fail(
        "This is an Ingress, not a certificate",
        "An Ingress only names the Secret it reads the certificate from. Paste the Secret that spec.tls[].secretName points at, or the certificate itself.",
      );
    }
    if (kind !== "Secret") {
      return fail(
        kind === "" ? "Not a Secret" : `This is a ${kind}, not a Secret`,
        "Paste a Secret of type kubernetes.io/tls, a PEM certificate, or a certificate chain.",
      );
    }

    const data = isRecord(doc.data) ? doc.data : {};
    const stringData = isRecord(doc.stringData) ? doc.stringData : {};
    const keys = [...new Set([...Object.keys(data), ...Object.keys(stringData)])];

    // stringData wins: the API server merges it over data when the object is
    // written, so it is what the Ingress controller will read.
    const rawCrt = stringData["tls.crt"] ?? data["tls.crt"];
    const usedStringData = typeof stringData["tls.crt"] === "string";

    secret = {
      name: typeof doc.metadata?.name === "string" ? doc.metadata.name : "(unnamed)",
      namespace:
        typeof doc.metadata?.namespace === "string" ? doc.metadata.namespace : "default",
      type: typeof doc.type === "string" ? doc.type : "(none)",
      keys,
      hasKey: "tls.key" in data || "tls.key" in stringData,
      usedStringData,
    };

    if (typeof rawCrt !== "string" || rawCrt.trim() === "") {
      return fail(
        "This Secret has no tls.crt",
        keys.length === 0
          ? "There is no data or stringData in it at all."
          : `It carries ${keys.join(", ")}. A kubernetes.io/tls Secret must use exactly the key tls.crt for the certificate; any other name and an Ingress controller ignores the Secret and serves its own default certificate instead.`,
        secretFindings(secret),
      );
    }

    material = readMaterial(usedStringData ? rawCrt : rawCrt.trim(), false);
  } else {
    material = readMaterial(src, true);
  }

  // --- refusals ------------------------------------------------------------

  if (material.slots.length === 0) {
    // Whatever the reason, the Secret's own faults are still worth reporting:
    // they are usually why there was nothing to decode.
    const context = secret ? secretFindings(secret) : [];

    if (material.csr) {
      return fail(
        "That is a certificate signing request, not a certificate",
        "A CSR carries the subject and the public key you asked for, and none of the fields a decoder reads: no issuer, no validity period and no signature from a CA. Run openssl req -in file.csr -noout -text to read it.",
        context,
      );
    }
    if (material.privateKeyLabels.length > 0) {
      return fail(
        "That is a private key, not a certificate",
        "Nothing in it was decoded, printed or kept. Paste the certificate instead: it is the block labelled CERTIFICATE, or the tls.crt half of the Secret.",
        context,
      );
    }
    if (material.unreadable.length > 0) {
      return fail(
        "That certificate could not be parsed",
        "The armour is there and the contents are not a DER certificate this parser recognises. Usually the base64 is truncated in the middle, or a header was reflowed. A binary DER file has to be converted first: openssl x509 -inform der -in file.der -out file.pem.",
        context,
        { line: material.unreadable[0] > 0 ? material.unreadable[0] : undefined },
      );
    }
    return fail(
      "No certificate found in that input",
      "Expected a PEM block starting -----BEGIN CERTIFICATE-----, base64 of one, or a Secret of type kubernetes.io/tls.",
      context,
    );
  }

  const certs = material.slots.map((s) => s.info);

  for (const line of material.unreadable) {
    findings.push({
      id: "TLS_BLOCK_UNREADABLE",
      severity: "critical",
      lens: "validity",
      title: "One PEM block in this bundle is not a readable certificate",
      resource: line > 0 ? `line ${line}` : "bundle",
      line: line > 0 ? line : undefined,
      detail:
        "The rest of the bundle decoded. A block that does not parse is normally a truncated base64 body or a copy that lost a line, and a server given this file either refuses to start or serves an incomplete chain.",
      fix: "Re-export the bundle. openssl crl2pkcs7 -nocrl -certfile bundle.pem | openssl pkcs7 -print_certs will show which block is at fault.",
    });
  }

  if (material.privateKeyLabels.length > 0) {
    findings.push({
      id: "TLS_PRIVATE_KEY_PASTED",
      severity: "info",
      lens: "security",
      title: `A ${material.privateKeyLabels[0]} block was in this input and was ignored`,
      resource: "input",
      detail:
        "It was not decoded, not parsed and not shown, and nothing was uploaded. It is worth knowing it was in what you copied, because the same copy pasted into a tool that does upload is a disclosed private key with no way to tell whether it was read.",
      fix: "Nothing to do here. Rotate the key if that text has been through anything you do not control.",
    });
  }

  // --- chain shape ---------------------------------------------------------

  // A certificate is issued by another when its issuer Name is byte-identical
  // to that one's subject Name. This is the same test a chain builder starts
  // with, and it is why the DN is compared as DER rather than as text.
  const issuedBy = (child: CertificateInfo, parent: CertificateInfo): boolean =>
    child.issuerDer === parent.subjectDer;

  const orderOf = (): number[] | null => {
    const leaves = certs
      .map((_, i) => i)
      .filter((i) => !certs.some((c, j) => j !== i && issuedBy(c, certs[i])));
    if (leaves.length !== 1) return null;

    const order = [leaves[0]];
    const used = new Set(order);
    for (;;) {
      const current = certs[order[order.length - 1]];
      if (current.selfSigned) break;
      const next = certs.findIndex((c, j) => !used.has(j) && issuedBy(current, c));
      if (next < 0) break;
      order.push(next);
      used.add(next);
    }
    return order.length === certs.length ? order : null;
  };

  const order = orderOf();
  const leafIndex = order?.[0] ?? certs.findIndex((c) => !c.isCA);
  const leaf = certs[leafIndex < 0 ? 0 : leafIndex];
  const leafSlot = material.slots[leafIndex < 0 ? 0 : leafIndex];

  if (certs.length > 1) {
    if (order === null) {
      findings.push({
        id: "TLS_CHAIN_UNRELATED",
        severity: "high",
        lens: "validity",
        title: "These certificates do not form a single chain",
        resource: "bundle",
        detail:
          "Each certificate's issuer was compared against the others' subjects and they do not link end to end. Either a certificate from an unrelated chain has been concatenated in, or one link is missing from the middle. A server will present all of them and a client will build what it can, which is usually nothing.",
        fix: "Keep exactly one leaf and the intermediates that lead from it upwards, in that order.",
        evidence: certs
          .map((c, i) => `${i + 1}. subject ${c.subjectDn}\n   issuer  ${c.issuerDn}`)
          .join("\n"),
      });
    } else if (order.some((position, i) => position !== i)) {
      findings.push({
        id: "TLS_CHAIN_ORDER",
        severity: "critical",
        lens: "validity",
        title: "The certificates are in the wrong order",
        resource: "bundle",
        detail:
          "A tls.crt is read in order: the leaf first, then each issuer above it. Out of order it still works in the browser you tested with, because that browser already cached the intermediate from some other site, and it fails on a fresh client, on a phone, and in every non-browser client that does not cache anything. This is the usual source of a TLS problem that only some people can see.",
        fix: `Reorder the file to: ${order.map((position) => `${position + 1}`).join(", ")}, which is ${order
          .map((position) => certs[position].subjectCommonName ?? certs[position].subjectDn)
          .join(" then ")}.`,
        evidence: certs
          .map((c, i) => `${i + 1}. ${c.subjectCommonName ?? c.subjectDn}`)
          .join("\n"),
      });
    }
  }

  const issuerPresent = leaf.selfSigned || certs.some((c) => c !== leaf && issuedBy(leaf, c));

  if (!issuerPresent) {
    findings.push({
      id: "TLS_MISSING_INTERMEDIATE",
      severity: "high",
      lens: "reliability",
      title: `The issuer of the leaf, ${leaf.issuerCommonName ?? leaf.issuerDn}, is not in this bundle`,
      resource: leaf.subjectCommonName ?? leaf.subjectDn,
      detail:
        "A server sends exactly what is in this file, so a client that does not already hold that issuer cannot build a path to a root. Desktop browsers hide this: they cache intermediates from other sites and can fetch one from the AIA URL, so the site looks fine to you and fails for curl, for Java clients, for a phone on a cold cache, and for anything inside a cluster.",
      fix: "Append the intermediate certificate below the leaf in tls.crt. Do not append the root. Test with openssl s_client -connect host:443 -showcerts against a machine that has never seen the site.",
    });
  }

  const last = certs[certs.length - 1];
  if (certs.length > 1 && last.selfSigned && last.isCA) {
    findings.push({
      id: "TLS_ROOT_INCLUDED",
      severity: "low",
      lens: "reliability",
      title: "The root certificate is included and does not need to be",
      resource: last.subjectCommonName ?? last.subjectDn,
      detail:
        "A client can only trust a root it already has, so sending one adds bytes to every handshake and changes nothing. It is harmless with one exception worth knowing: when a root has been cross-signed and then expires, sending the expired copy is what makes clients that would otherwise have found the newer path fail.",
      fix: "Remove the last certificate, leaving the leaf and the intermediates.",
    });
  }

  // --- per certificate -----------------------------------------------------

  for (let i = 0; i < certs.length; i++) {
    const cert = certs[i];
    const isLeaf = cert === leaf;
    const who = cert.subjectCommonName ?? cert.subjectDn ?? `certificate ${i + 1}`;
    const line = material.slots[i].line;
    const days = daysUntil(cert.notAfter, now);

    if (cert.notBefore.getTime() > now.getTime()) {
      findings.push({
        id: "TLS_NOT_YET_VALID",
        severity: "high",
        lens: "reliability",
        title: `${who} is not valid until ${iso(cert.notBefore)}`,
        resource: who,
        line,
        detail:
          "Every client rejects it until then, with the same error it would give an expired certificate. This is nearly always clock skew: either the machine that issued it runs ahead, or the machine serving it runs behind. A container with no NTP and a host that suspended is the usual pair.",
        fix: "Check the clock on both ends before reissuing. Some CAs backdate notBefore by an hour for exactly this reason.",
      });
    } else if (days < 0) {
      findings.push({
        id: "TLS_EXPIRED",
        severity: "critical",
        lens: "reliability",
        title: `${who} expired ${plural(Math.abs(days), "day")} ago`,
        resource: who,
        line,
        detail: `It stopped being accepted on ${iso(cert.notAfter)}. Browsers show an interstitial, and everything else fails the handshake with an error that names the certificate but not the date.`,
        fix: isLeaf
          ? "Reissue it. If cert-manager owns this Secret, check the Certificate and CertificateRequest objects: a renewal that failed leaves the old Secret in place and reports only in events."
          : "Reissue the whole chain. An expired certificate anywhere in the path fails the path, not just its own link.",
      });
    } else if (days <= EXPIRY_WARNING_DAYS) {
      findings.push({
        id: "TLS_EXPIRING",
        severity: "high",
        lens: "reliability",
        title: `${who} expires in ${plural(days, "day")}`,
        resource: who,
        line,
        detail: `It stops working on ${iso(cert.notAfter)}, and nothing warns you first. There is no event, no log line and no notification unless something was set up to make one.`,
        fix: "Renew now. cert-manager renews at two thirds of the lifetime by default, so a certificate this close to expiry with cert-manager in front of it means renewal is already failing.",
      });
    }

    // Key strength. Same rules for a leaf and for a CA: a weak CA key is worse.
    if (
      (cert.publicKeyAlgorithm === "RSA" || cert.publicKeyAlgorithm === "RSA-PSS") &&
      cert.publicKeyBits !== undefined &&
      cert.publicKeyBits < MIN_RSA_BITS
    ) {
      findings.push({
        id: "TLS_WEAK_KEY",
        severity: "critical",
        lens: "security",
        title: `${who} has a ${cert.publicKeyBits} bit RSA key`,
        resource: who,
        line,
        detail:
          "Every current TLS client refuses an RSA key below 2048 bits, so this does not connect anywhere rather than connecting weakly. OpenSSL reports it as ee key too small at the default security level.",
        fix: "Reissue with at least RSA 2048. An ECDSA P-256 key is the better answer: it is stronger than RSA 3072, and the handshake is smaller and faster.",
      });
    }

    if (
      cert.publicKeyAlgorithm === "ECDSA" &&
      cert.publicKeyBits !== undefined &&
      cert.publicKeyBits < 256
    ) {
      findings.push({
        id: "TLS_WEAK_KEY",
        severity: "high",
        lens: "security",
        title: `${who} uses ${cert.publicKeyCurve ?? "an EC curve"}, below P-256`,
        resource: who,
        line,
        detail:
          "Curves under 256 bits are not offered by browsers and are removed from most TLS libraries. The connection fails at the handshake rather than negotiating something weaker.",
        fix: "Reissue on P-256.",
      });
    }

    if (
      cert.publicKeyAlgorithm === "ECDSA" &&
      cert.publicKeyCurve !== undefined &&
      cert.publicKeyBits !== undefined &&
      cert.publicKeyBits >= 256 &&
      !BROWSER_CURVES.has(cert.publicKeyCurve)
    ) {
      findings.push({
        id: "TLS_UNSUPPORTED_CURVE",
        severity: "high",
        lens: "validity",
        title: `${who} uses ${cert.publicKeyCurve}, which no browser accepts`,
        resource: who,
        line,
        detail:
          "Only P-256, P-384 and P-521 are in the supported groups browsers offer for certificates. A key on another curve, secp256k1 in particular, produces a handshake failure with no mention of the curve anywhere in it. openssl s_client will connect, which makes this look like an application problem.",
        fix: "Reissue on P-256.",
      });
    }

    // Signature digest. A self-signed root's own signature is verified by
    // nothing, so SHA-1 there is untidy rather than fatal. On anything a client
    // actually validates it is a hard rejection.
    if (cert.signatureDigest === "SHA-1" || cert.signatureDigest === "MD5") {
      const rootOnly = !isLeaf && cert.selfSigned;
      findings.push({
        id: "TLS_WEAK_SIGNATURE",
        severity: rootOnly ? "low" : "critical",
        lens: "security",
        title: `${who} is signed with ${cert.signatureDigest}`,
        resource: who,
        line,
        detail: rootOnly
          ? "This is a self-signed root, and a client never verifies a root's own signature: it either has the root already or it does not. So the algorithm here does not break anything, and it does say the CA is old enough to be worth looking at."
          : "SHA-1 signatures have been rejected by browsers since 2017 and MD5 since 2012, both because collisions are cheap enough to forge a certificate with. Chrome reports ERR_CERT_WEAK_SIGNATURE_ALGORITHM and there is no click-through.",
        fix: rootOnly
          ? "Nothing urgent. Replace the root at the next planned rotation."
          : "Reissue with SHA-256. If the CA cannot sign SHA-256, the CA is the thing that needs replacing.",
      });
    }

    if (!isLeaf && !cert.isCA) {
      findings.push({
        id: "TLS_CHAIN_MEMBER_NOT_CA",
        severity: "high",
        lens: "validity",
        title: `${who} is in the chain but is not marked as a CA`,
        resource: who,
        line,
        detail:
          "basicConstraints says CA:FALSE, so nothing it signed can be trusted through it. A certificate in this position with CA:FALSE is either the wrong file or a second leaf that was concatenated in by mistake.",
        fix: "Remove it, or replace it with the real intermediate.",
      });
    }
  }

  // --- the leaf, as a thing that serves a hostname -------------------------

  const signingOnly = isSigningOnly(leaf);
  const leafName = leaf.subjectCommonName ?? leaf.subjectDn;
  const leafLine = leafSlot?.line;
  const dnsNames = leaf.subjectAltNames.filter((s) => s.type === "DNS").map((s) => s.value);

  if (signingOnly) {
    findings.push({
      id: "TLS_IS_A_CA_CERTIFICATE",
      severity: "info",
      lens: "validity",
      title: "This is a CA certificate, not a server certificate",
      resource: leafName,
      detail:
        "It carries CA:TRUE with keyCertSign and no key usage that lets it terminate a connection, so the hostname checks below are not run against it. This is what belongs in a ca.crt or in a trust bundle, not in tls.crt.",
      fix: "Nothing, if you meant to decode a CA. If this was supposed to be the certificate an Ingress serves, the wrong file was exported.",
    });
  } else {
    if (leaf.subjectAltNames.length === 0) {
      findings.push({
        id: "TLS_NO_SAN",
        severity: "critical",
        lens: "validity",
        title: "There are no Subject Alternative Names, so no browser will accept this",
        resource: leafName,
        line: leafLine,
        detail:
          "Browsers stopped reading commonName for hostname matching in 2017, with Chrome 58, and every current one uses subjectAltName only. A certificate with a CN and no SAN is rejected with ERR_CERT_COMMON_NAME_INVALID, which names the field that is present rather than the one that is missing, and that is why this looks like a name mismatch rather than a missing extension.",
        fix: `Reissue with subjectAltName set. With openssl that means -addext "subjectAltName=DNS:${leaf.subjectCommonName ?? "example.com"}", and the CN alone is not enough however correct it looks.`,
      });
    } else if (
      leaf.subjectCommonName !== undefined &&
      // Only when the CN looks like it was meant to be a hostname. A CN of
      // "Example Ltd" on a client certificate is not a missing SAN.
      /^[*A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(leaf.subjectCommonName) &&
      !leaf.subjectAltNames.some(
        (s) => s.type !== "other" && sanCovers(s.value, leaf.subjectCommonName!),
      )
    ) {
      findings.push({
        id: "TLS_CN_NOT_IN_SAN",
        severity: "high",
        lens: "validity",
        title: `The common name ${leaf.subjectCommonName} is not covered by any SAN`,
        resource: leafName,
        line: leafLine,
        detail:
          "The CN is displayed by every tool that prints a certificate and is used by none of them to match a hostname. Requests for this name are rejected while the certificate looks, in openssl output and in the browser's own certificate viewer, as though it covers it.",
        fix: `Add DNS:${leaf.subjectCommonName} to subjectAltName, or stop expecting that name to work.`,
        evidence: leaf.subjectAltNames.map((s) => `${s.type}:${s.value}`).join("\n"),
      });
    }

    const brokenWildcards = dnsNames
      .map((name) => ({ name, problem: wildcardProblem(name) }))
      .filter((entry) => entry.problem !== null);

    if (brokenWildcards.length > 0) {
      findings.push({
        id: "TLS_WILDCARD_INVALID",
        severity: "high",
        lens: "validity",
        title: `${brokenWildcards[0].name} is not a wildcard any client will honour`,
        resource: leafName,
        line: leafLine,
        detail: `A wildcard is only ever a whole leftmost label, and here ${brokenWildcards[0].problem}. RFC 6125 leaves partial-label wildcards optional and browsers and Go both decline them, so the name is simply skipped during matching rather than reported as malformed.`,
        fix: "Replace it with either an exact name or a single leading *. label.",
        evidence: brokenWildcards.map((entry) => entry.name).join("\n"),
      });
    }

    const apexMissing = dnsNames
      .filter((name) => name.startsWith("*.") && wildcardProblem(name) === null)
      .map((name) => name.slice(2))
      .filter((apex) => !dnsNames.some((name) => normaliseHost(name) === normaliseHost(apex)));

    if (apexMissing.length > 0) {
      findings.push({
        id: "TLS_WILDCARD_NO_APEX",
        severity: "medium",
        lens: "validity",
        title: `*.${apexMissing[0]} does not cover ${apexMissing[0]} itself`,
        resource: leafName,
        line: leafLine,
        detail:
          "A wildcard substitutes exactly one label, so the bare domain is a different name and is not matched. This is the half of the wildcard rule that costs a deployment: the www host works, the apex the marketing site actually uses does not, and the certificate looks correct in every viewer.",
        fix: `Add DNS:${apexMissing.join(", DNS:")} to subjectAltName alongside the wildcard.`,
      });
    }

    const ipInDns = dnsNames.filter(looksLikeIpLiteral);
    if (ipInDns.length > 0) {
      findings.push({
        id: "TLS_IP_IN_DNS_SAN",
        severity: "medium",
        lens: "validity",
        title: `${ipInDns[0]} is an IP address written into a DNS SAN`,
        resource: leafName,
        line: leafLine,
        detail:
          "A client connecting to an address matches it against iPAddress entries only, and never against dNSName entries, so this one is ignored entirely. It is easy to write because openssl takes both through the same subjectAltName argument.",
        fix: `Use IP:${ipInDns[0]} rather than DNS:${ipInDns[0]}.`,
      });
    }

    if (leaf.selfSigned) {
      findings.push({
        id: "TLS_SELF_SIGNED",
        severity: "high",
        lens: "security",
        title: "This certificate is self-signed",
        resource: leafName,
        line: leafLine,
        detail:
          "Subject and issuer are the same name, so it vouches for itself and nothing else does. A browser shows ERR_CERT_AUTHORITY_INVALID. Inside a cluster this is perfectly reasonable for mTLS between services that are each configured with the same CA, and it is not usable for anything a browser or a third party reaches.",
        fix: "For anything public, issue from a trusted CA. For internal traffic, sign from a real internal CA so the certificate can be rotated without touching every client's trust store.",
      });
    }

    if (leaf.isCA) {
      findings.push({
        id: "TLS_LEAF_IS_CA",
        severity: "medium",
        lens: "security",
        title: "The certificate being served says CA:TRUE",
        resource: leafName,
        line: leafLine,
        detail:
          "This is what openssl req -x509 produces unless you tell it otherwise, so it is common and mostly tolerated. It is worth fixing anyway: anyone holding this private key can sign further certificates for any name, and every client that was told to trust this one will accept them.",
        fix: 'Reissue with basicConstraints=CA:FALSE. With openssl, -addext "basicConstraints=critical,CA:FALSE".',
      });
    }

    if (
      leaf.hasExtendedKeyUsage &&
      !leaf.extendedKeyUsage.includes("serverAuth") &&
      !leaf.extendedKeyUsage.includes("anyExtendedKeyUsage")
    ) {
      findings.push({
        id: "TLS_NO_SERVER_AUTH",
        severity: "high",
        lens: "validity",
        title: "extendedKeyUsage is present and does not include serverAuth",
        resource: leafName,
        line: leafLine,
        detail: `When the extension is present it is a whitelist, so a certificate listing only ${leaf.extendedKeyUsage.join(", ") || "other purposes"} cannot be used to terminate TLS. Chrome rejects it with ERR_CERT_INVALID and openssl s_client connects happily, which is exactly the wrong way round for debugging.`,
        fix: 'Add serverAuth: -addext "extendedKeyUsage=serverAuth". Add clientAuth as well if the same certificate is used for mTLS in both directions.',
      });
    }

    if (leaf.hasKeyUsage && !leaf.keyUsage.includes("digitalSignature")) {
      findings.push({
        id: "TLS_NO_DIGITAL_SIGNATURE",
        severity: "medium",
        lens: "validity",
        title: "keyUsage does not include digitalSignature",
        resource: leafName,
        line: leafLine,
        detail:
          "TLS 1.3, and every forward-secret suite in TLS 1.2, signs the handshake with the server key, which requires digitalSignature. keyEncipherment on its own only covers static RSA key exchange, which was removed in TLS 1.3. The failure appears as a handshake alert with no usable detail.",
        fix: 'Reissue with -addext "keyUsage=critical,digitalSignature,keyEncipherment".',
      });
    }

    if (
      !leaf.selfSigned &&
      leaf.notAfter.getTime() > leaf.notBefore.getTime()
    ) {
      const lifetime = Math.round(
        (leaf.notAfter.getTime() - leaf.notBefore.getTime()) / 86400000,
      );
      if (lifetime > MAX_CLIENT_LIFETIME_DAYS) {
        findings.push({
          id: "TLS_LONG_LIFETIME",
          severity: "medium",
          lens: "validity",
          title: `This certificate has a ${lifetime} day lifetime`,
          resource: leafName,
          line: leafLine,
          detail: `Safari, and then Chrome, reject a certificate longer than ${MAX_CLIENT_LIFETIME_DAYS} days when it chains to a root in the operating system's trust store, whatever the CA says. A certificate from a private CA whose root you installed yourself is exempt, so an internal one this long is fine and a public one this long does not load. The current public issuance limit is ${MAX_ISSUANCE_DAYS} days and is being reduced further.`,
          fix: "For anything public, issue for a year or less and automate the renewal. For an internal CA, a long lifetime is a choice about how often you want to touch it rather than a fault.",
        });
      }
    }
  }

  // --- Secret shape --------------------------------------------------------

  if (secret) findings.push(...secretFindings(secret));

  // The limit, stated on every result rather than implied by a green tick.
  findings.push({
    id: "TLS_NOT_VERIFIED",
    severity: "info",
    lens: "security",
    title: "No signature was verified and no chain was walked to a trust store",
    resource: "scope",
    detail:
      "Everything above is read out of the bytes of the certificate. Checking that a signature is genuine needs the issuer's public key, checking a path needs a trust store, and checking revocation needs OCSP or a CRL over the network. This page makes no network requests, so it does none of the three.",
    fix: "For the parts that need the network: openssl verify -CAfile roots.pem chain.pem, and openssl s_client -connect host:443 -showcerts to see what a server actually sends.",
  });

  // --- the readable panel --------------------------------------------------

  const width = 18;
  const out: string[] = [];

  if (secret) {
    out.push(`Secret ${secret.namespace}/${secret.name}`);
    out.push(`  ${pad("type", width)} ${secret.type}`);
    out.push(`  ${pad("keys", width)} ${secret.keys.join(", ") || "(none)"}`);
    out.push(
      `  ${pad("tls.key", width)} ${secret.hasKey ? "present, not decoded and not shown" : "absent"}`,
    );
    out.push("");
  }

  for (let i = 0; i < certs.length; i++) {
    const cert = certs[i];
    const role =
      cert === leaf
        ? signingOnly
          ? "CA certificate"
          : cert.selfSigned
            ? "leaf, self-signed"
            : "leaf"
        : cert.selfSigned
          ? "root CA, self-signed"
          : "intermediate CA";

    const days = daysUntil(cert.notAfter, now);
    const lifetime = Math.round(
      (cert.notAfter.getTime() - cert.notBefore.getTime()) / 86400000,
    );
    const remaining =
      cert.notBefore.getTime() > now.getTime()
        ? "not valid yet"
        : days < 0
          ? `expired ${plural(Math.abs(days), "day")} ago`
          : `${plural(days, "day")} left`;

    const row = (label: string, value: string) =>
      out.push(`  ${pad(label, width)} ${value}`);

    out.push(`certificate ${i + 1} of ${certs.length}   ${role}`);
    row("subject", cert.subjectDn || "(empty)");
    row("issuer", cert.issuerDn || "(empty)");
    row("serial", cert.serialNumber);
    row("version", `v${cert.version}`);
    row("valid from", iso(cert.notBefore));
    row("valid to", `${iso(cert.notAfter)}   (${remaining})`);
    row("lifetime", plural(lifetime, "day"));
    row(
      "public key",
      cert.publicKeyCurve !== undefined
        ? `${cert.publicKeyAlgorithm} ${cert.publicKeyCurve}`
        : cert.publicKeyBits !== undefined
          ? `${cert.publicKeyAlgorithm} ${cert.publicKeyBits} bit`
          : cert.publicKeyAlgorithm,
    );
    row("signature", cert.signatureAlgorithm);
    row(
      "basic constraints",
      cert.hasBasicConstraints
        ? `CA:${cert.isCA ? "TRUE" : "FALSE"}${cert.pathLength === undefined ? "" : `, pathlen:${cert.pathLength}`}${cert.criticalExtensions.includes("2.5.29.19") ? " (critical)" : ""}`
        : "absent",
    );
    row(
      "key usage",
      cert.hasKeyUsage
        ? `${cert.keyUsage.join(", ") || "(none set)"}${cert.criticalExtensions.includes("2.5.29.15") ? " (critical)" : ""}`
        : "absent",
    );
    row(
      "ext key usage",
      cert.hasExtendedKeyUsage ? cert.extendedKeyUsage.join(", ") || "(none)" : "absent",
    );

    if (cert.subjectAltNames.length === 0) {
      row("subject alt names", "absent");
    } else {
      row("subject alt names", `${cert.subjectAltNames.length} entries`);
      for (const entry of cert.subjectAltNames) {
        out.push(`  ${" ".repeat(width)} ${pad(entry.type, 6)} ${entry.value}`);
      }
    }
    out.push("");
  }

  if (!signingOnly && leaf.subjectAltNames.length > 0) {
    out.push("names this certificate serves");
    for (const entry of leaf.subjectAltNames) {
      if (entry.type === "DNS") {
        out.push(`  ${pad(entry.value, 30)} ${describeSan(entry)}`);
      } else if (entry.type === "IP") {
        out.push(`  ${pad(entry.value, 30)} matched only when a client connects to this address`);
      } else {
        out.push(`  ${pad(entry.value, 30)} ${entry.type}, not used for hostname matching`);
      }
    }
    out.push("");
  }

  // --- verdict -------------------------------------------------------------

  const criticals = findings.filter((f) => f.severity === "critical").length;
  const leafDays = daysUntil(leaf.notAfter, now);
  const headlineName =
    dnsNames[0] ?? leaf.subjectCommonName ?? leaf.subjectDn ?? "this certificate";
  const expiryPhrase =
    leaf.notBefore.getTime() > now.getTime()
      ? `not valid until ${iso(leaf.notBefore)}`
      : leafDays < 0
        ? `expired ${plural(Math.abs(leafDays), "day")} ago`
        : `${plural(leafDays, "day")} left`;

  return {
    verdict: {
      ok: criticals === 0,
      title: `${headlineName}, ${expiryPhrase}`,
      detail: `${plural(certs.length, "certificate")} read${
        secret ? ` from Secret ${secret.namespace}/${secret.name}` : ""
      }. ${
        criticals === 0
          ? "Everything below is read out of the certificate itself. Nothing was uploaded, no signature was verified and no chain was walked to a trust store."
          : `${plural(criticals, "problem")} here will stop a client accepting this certificate. Nothing was uploaded.`
      }`,
    },
    findings,
    formatted: `${out.join("\n").replace(/\n{3,}/g, "\n\n")}`.trimEnd(),
    formattedLabel: "Decoded certificate",
    formattedApply: false,
    formattedNote:
      "Read locally from the DER bytes. No signature is verified, no path is built to a trust store and no revocation is checked, because all three need the network. A private key in the input is recorded as present and is never decoded or shown.",
  };
};
