// A zone file, or the answer section of a dig, read for the mistakes that are
// legal syntax.
//
// A zone file that loads is not a zone file that works, and almost everything
// that goes wrong here is accepted by the parser and rejected by the protocol,
// or accepted by both and simply wrong:
//
//   **A missing trailing dot is the mistake.** A name in a zone file without a
//   trailing dot is RELATIVE, so `mail.example.com` in an MX record becomes
//   `mail.example.com.example.com`. It loads, it serves, and mail stops. There
//   is no error anywhere, because a relative name is a completely ordinary
//   thing to write.
//
//   **CNAME cannot share a name with anything.** RFC 1034 says so and RFC 2181
//   says it again: if a CNAME exists at a name, no other record type may. At
//   the apex that means a CNAME is impossible, because SOA and NS live there,
//   which is why every CDN has an invented workaround with a different name.
//
//   **An MX or NS target must not be a CNAME.** RFC 2181 section 10.3. Some
//   resolvers follow it anyway and some do not, so it works from where you
//   tested it.
//
//   **Two SPF records is a permerror**, which means neither is used. Adding a
//   second sender by publishing a second record is the natural thing to do and
//   it turns SPF off.
//
// Nothing here resolves anything. Every check is a property of the text, and
// the ones that would need a lookup, whether the MX host exists, whether the
// delegation is live, are named as out of scope rather than guessed at.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

// --- the record model ---------------------------------------------------------

export interface DnsRecord {
  /** Owner name exactly as it will be served: absolute, with the trailing dot. */
  name: string;
  /** Owner name as it was written, so a relative one can be reported as written. */
  written: string;
  ttl?: number;
  type: string;
  /** Everything after the type, whitespace normalised, quotes preserved. */
  data: string;
  /** 1-based line in the pasted text. */
  line: number;
}

export interface ZoneParse {
  records: DnsRecord[];
  origin?: string;
  defaultTtl?: number;
  errors: Array<{ line: number; message: string }>;
}

const RR_TYPES = new Set([
  "A", "AAAA", "AFSDB", "ALIAS", "ANAME", "CAA", "CDNSKEY", "CDS", "CERT",
  "CNAME", "DNAME", "DNSKEY", "DS", "HINFO", "HTTPS", "LOC", "MX", "NAPTR",
  "NS", "NSEC", "NSEC3", "NSEC3PARAM", "OPENPGPKEY", "PTR", "RP", "RRSIG",
  "SMIMEA", "SOA", "SPF", "SRV", "SSHFP", "SVCB", "TLSA", "TXT", "URI",
]);

/** Types that may legitimately sit alongside a CNAME, per RFC 4035 section 2.5. */
const CNAME_COMPATIBLE = new Set(["RRSIG", "NSEC", "NSEC3", "KEY"]);

/** Types whose data is a single host name that must not be a CNAME. */
const HOSTNAME_TARGET = new Set(["MX", "NS", "SRV", "PTR", "CNAME", "DNAME"]);

const CLASSES = new Set(["IN", "CH", "HS", "CS"]);

/** Strip a comment, respecting quoted strings, because TXT data contains both. */
const stripComment = (line: string): string => {
  let inQuote = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === "\\") { i += 1; continue; }
    if (c === '"') { inQuote = !inQuote; continue; }
    if (c === ";" && !inQuote) return line.slice(0, i);
  }
  return line;
};

/** "1h30m" and "2d" as seconds, the way a zone file may write a TTL. */
export const parseTtl = (raw: string): number | undefined => {
  if (/^\d+$/.test(raw)) return Number(raw);
  const m = raw.toLowerCase().match(/^(\d+[smhdw])+$/);
  if (m === null) return undefined;
  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
  let total = 0;
  for (const part of raw.toLowerCase().matchAll(/(\d+)([smhdw])/g)) {
    total += Number(part[1]) * units[part[2]];
  }
  return total;
};

/** An owner or target name resolved against the origin, always absolute. */
const absolute = (name: string, origin: string | undefined): string => {
  if (name.endsWith(".")) return name.toLowerCase();
  if (origin === undefined) return `${name.toLowerCase()}.`;
  if (name === "@") return origin.toLowerCase();
  return `${name.toLowerCase()}.${origin.toLowerCase()}`;
};

/**
 * A zone file or a dig answer section.
 *
 * The two are the same grammar: dig prints exactly the master file format, with
 * absolute names and an explicit TTL and class. So one parser reads both, and
 * the difference that matters, whether names are relative, falls out of whether
 * they end in a dot.
 */
export const parseZone = (text: string): ZoneParse => {
  const records: DnsRecord[] = [];
  const errors: Array<{ line: number; message: string }> = [];
  let origin: string | undefined;
  let defaultTtl: number | undefined;
  let lastOwner: string | undefined;

  const rawLines = text.split(/\r?\n/);

  // Parenthesised continuation, which SOA records always use. Join first, then
  // parse, keeping the line number of the OPENING line so a finding points at
  // something the reader can see.
  const joined: Array<{ line: number; text: string }> = [];
  let pending: { line: number; text: string } | null = null;
  let depth = 0;
  rawLines.forEach((raw, index) => {
    const body = stripComment(raw);
    if (body.trim() === "" && depth === 0) return;
    const opens = (body.match(/\(/g) ?? []).length;
    const closes = (body.match(/\)/g) ?? []).length;
    if (pending === null) {
      pending = { line: index + 1, text: body };
    } else {
      pending.text += ` ${body.trim()}`;
    }
    depth += opens - closes;
    if (depth <= 0) {
      joined.push({ line: pending.line, text: pending.text.replace(/[()]/g, " ") });
      pending = null;
      depth = 0;
    }
  });
  if (pending !== null) {
    errors.push({ line: (pending as { line: number }).line, message: "Unclosed parenthesis" });
  }

  for (const { line, text: body } of joined) {
    const trimmed = body.trim();
    if (trimmed === "") continue;

    // dig's own header and footer lines, so a whole `dig` paste works.
    if (/^;/.test(trimmed)) continue;

    if (/^\$ORIGIN\b/i.test(trimmed)) {
      const value = trimmed.split(/\s+/)[1] ?? "";
      origin = value.endsWith(".") ? value.toLowerCase() : `${value.toLowerCase()}.`;
      continue;
    }
    if (/^\$TTL\b/i.test(trimmed)) {
      defaultTtl = parseTtl(trimmed.split(/\s+/)[1] ?? "");
      continue;
    }
    if (/^\$INCLUDE\b/i.test(trimmed)) {
      errors.push({ line, message: "$INCLUDE pulls in a file this tool cannot see, so anything in it is unchecked" });
      continue;
    }

    // A line starting with whitespace inherits the previous owner name. That is
    // the rule most responsible for a record landing on the wrong name after an
    // edit inserts a line above it.
    const ownerOmitted = /^\s/.test(body);
    const fields = trimmed.split(/\s+/);
    let cursor = 0;
    let written: string;
    if (ownerOmitted) {
      if (lastOwner === undefined) {
        errors.push({ line, message: "This line omits the owner name and there is no previous record to inherit it from" });
        continue;
      }
      written = lastOwner;
    } else {
      written = fields[cursor];
      cursor += 1;
      lastOwner = written;
    }

    // TTL and class come in either order, and both are optional.
    let ttl: number | undefined = defaultTtl;
    for (let guard = 0; guard < 2; guard += 1) {
      const field = fields[cursor];
      if (field === undefined) break;
      const asTtl = parseTtl(field);
      if (asTtl !== undefined && !RR_TYPES.has(field.toUpperCase())) {
        ttl = asTtl; cursor += 1; continue;
      }
      if (CLASSES.has(field.toUpperCase()) && !RR_TYPES.has(field.toUpperCase())) {
        cursor += 1; continue;
      }
      break;
    }

    const type = (fields[cursor] ?? "").toUpperCase();
    if (type === "") { errors.push({ line, message: `"${trimmed}" has no record type` }); continue; }
    if (!RR_TYPES.has(type)) {
      errors.push({ line, message: `"${fields[cursor]}" is not a record type this tool knows` });
      continue;
    }

    records.push({
      name: absolute(written, origin),
      written,
      ttl,
      type,
      data: fields.slice(cursor + 1).join(" "),
      line,
    });
  }

  return { records, origin, defaultTtl, errors };
};

// --- helpers over the parsed zone ---------------------------------------------

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const isIpv4 = (value: string): boolean => {
  const m = IPV4.exec(value);
  return m !== null && m.slice(1).every((o) => Number(o) <= 255 && String(Number(o)) === o);
};

/** RFC 1918, plus loopback and link-local, which are the ones that get published. */
export const isPrivateIpv4 = (value: string): boolean => {
  const m = IPV4.exec(value);
  if (m === null) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10
    || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254);
};

const isIpv6 = (value: string): boolean =>
  /^[0-9a-f:]+$/i.test(value) && value.includes(":") && !/:::/.test(value);

/** The last field of an MX, NS, SRV or CNAME: the host it points at. */
const targetOf = (r: DnsRecord): string | undefined => {
  const fields = r.data.split(/\s+/).filter(Boolean);
  if (fields.length === 0) return undefined;
  if (r.type === "MX") return fields[1];
  if (r.type === "SRV") return fields[3];
  return fields[0];
};

/** TXT data with the quoting removed and the strings concatenated as a resolver would. */
export const txtValue = (data: string): string => {
  if (!data.includes('"')) return data.trim();
  return [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("");
};

/** Each quoted string on its own, because the 255 byte limit is per string. */
const txtStrings = (data: string): string[] => {
  if (!data.includes('"')) return [data.trim()];
  return [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
};

// --- the analyzer -------------------------------------------------------------

export function analyzeZone(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to check", detail: "Paste a zone file, or the answer section of a dig. Both are the same format." },
      findings: [],
    };
  }

  const zone = parseZone(input);
  const findings: Finding[] = [];

  for (const e of zone.errors) {
    findings.push(f("DNS-PARSE", "high", "validity", e.message, `line ${e.line}`,
      "A line the parser cannot read is a line nothing checked. Most authoritative servers refuse to load a zone with a syntax error, so the whole zone stays at its previous version.",
      "Correct the line, or remove it if it is not a record."));
  }

  if (zone.records.length === 0) {
    return {
      verdict: { ok: false, title: "No records found", detail: "Expected lines of the form: name TTL IN TYPE data. That is both the zone file format and what dig prints." },
      findings,
    };
  }

  // Index by name, and by name plus type.
  const byName = new Map<string, DnsRecord[]>();
  for (const r of zone.records) {
    const list = byName.get(r.name) ?? [];
    list.push(r);
    byName.set(r.name, list);
  }
  const cnames = new Set(
    zone.records.filter((r) => r.type === "CNAME").map((r) => r.name),
  );

  const soa = zone.records.find((r) => r.type === "SOA");
  const apex = soa?.name ?? zone.origin;

  // --- CNAME, the type with rules nothing else has ---------------------------
  for (const [name, list] of byName) {
    const hasCname = list.some((r) => r.type === "CNAME");
    if (!hasCname) continue;

    const others = list.filter((r) => r.type !== "CNAME" && !CNAME_COMPATIBLE.has(r.type));
    if (others.length > 0) {
      const cname = list.find((r) => r.type === "CNAME")!;
      findings.push(f(
        "DNS-CNAME-AND-OTHER", "critical", "validity",
        `${name} has a CNAME and ${others.length === 1 ? "another record" : `${others.length} other records`}`,
        name,
        "RFC 1034 forbids it and RFC 2181 restates it: if a CNAME exists at a name, no other type may. Resolvers disagree about what to do with the zone anyway, so which record wins depends on who is asking, and it will not be consistent.",
        `Remove the CNAME and publish the target's records directly at ${name}, or move the other ${others.length === 1 ? "record" : "records"} to a different name.`,
        `CNAME plus ${[...new Set(others.map((r) => r.type))].join(", ")} at line ${cname.line}`,
      ));
    }

    if (apex !== undefined && name === apex) {
      findings.push(f(
        "DNS-CNAME-AT-APEX", "critical", "validity",
        `${name} is the zone apex and has a CNAME`,
        name,
        "The apex must carry SOA and NS, and a CNAME may not coexist with anything. So a CNAME at the apex is not merely discouraged, it cannot be served correctly, and a resolver that follows it will miss the NS records the delegation depends on.",
        "Use your provider's apex alias instead: ALIAS, ANAME, CNAME flattening, or an A record pointing at the target's addresses with a short TTL. They are all non-standard and they are all better than this.",
      ));
    }
  }

  // --- targets that must not be CNAMEs ---------------------------------------
  for (const r of zone.records) {
    if (!HOSTNAME_TARGET.has(r.type) || r.type === "CNAME" || r.type === "DNAME") continue;
    const raw = targetOf(r);
    if (raw === undefined || raw === ".") continue;
    const resolved = absolute(raw, zone.origin);
    if (cnames.has(resolved)) {
      findings.push(f(
        "DNS-TARGET-IS-CNAME", "high", "validity",
        `The ${r.type} at ${r.name} points at ${resolved}, which is a CNAME`,
        r.name,
        "RFC 2181 section 10.3 says the target of an MX or NS must be the name of a host with address records, not an alias. Some resolvers chase the CNAME anyway and some do not, so this works from wherever it was tested and fails somewhere else, which is the worst way for it to fail.",
        `Point the ${r.type} at a name that has A or AAAA records directly.`,
        `line ${r.line}`,
      ));
    }
  }

  // --- the trailing dot -------------------------------------------------------
  if (zone.origin !== undefined || soa !== undefined) {
    for (const r of zone.records) {
      if (!HOSTNAME_TARGET.has(r.type)) continue;
      const raw = targetOf(r);
      if (raw === undefined || raw === "." || raw === "@") continue;
      if (raw.endsWith(".")) continue;
      // A single label with no dots is an ordinary relative name and usually
      // intended. A target that already LOOKS like a full domain and is still
      // relative is the mistake: it silently gets the origin appended.
      if (!raw.includes(".")) continue;
      findings.push(f(
        "DNS-RELATIVE-TARGET", "critical", "validity",
        `${r.type} target "${raw}" has no trailing dot, so it becomes ${absolute(raw, zone.origin)}`,
        r.name,
        "A name without a trailing dot is relative and the origin is appended to it. This is the single most common zone file mistake, and it does not produce an error at any stage: the zone loads, the record serves, and it points somewhere that does not exist.",
        `Write it as ${raw}. with the trailing dot, unless the doubled name really is what you meant.`,
        `line ${r.line}, resolves to ${absolute(raw, zone.origin)}`,
      ));
    }
  }

  // --- SPF, DMARC and TXT ------------------------------------------------------
  const spfByName = new Map<string, DnsRecord[]>();
  for (const r of zone.records) {
    if (r.type !== "TXT") continue;
    if (/^v=spf1\b/i.test(txtValue(r.data))) {
      const list = spfByName.get(r.name) ?? [];
      list.push(r);
      spfByName.set(r.name, list);
    }
  }
  for (const [name, list] of spfByName) {
    if (list.length > 1) {
      findings.push(f(
        "DNS-MULTIPLE-SPF", "critical", "validity",
        `${name} publishes ${list.length} SPF records`,
        name,
        "RFC 7208 section 4.5 says more than one is a permerror, and a permerror means the receiver ignores SPF for the domain entirely. So publishing a second record to authorise a second sender does not add a sender, it removes them all. This is what happens when a SaaS provider's setup page says to add their record and the domain already has one.",
        "Merge them into one record: keep a single v=spf1 and move every mechanism from the others into it, watching the ten lookup limit as you go.",
        list.map((r) => `line ${r.line}`).join(", "),
      ));
    }
  }

  for (const r of zone.records) {
    if (r.type !== "TXT") continue;
    for (const s of txtStrings(r.data)) {
      // The limit is on the encoded string, and it is a byte count.
      const bytes = new TextEncoder().encode(s).length;
      if (bytes > 255) {
        findings.push(f(
          "DNS-TXT-STRING-TOO-LONG", "critical", "validity",
          `A TXT string at ${r.name} is ${bytes} bytes, over the 255 byte limit`,
          r.name,
          "A single character-string in a TXT record cannot exceed 255 bytes. A record may hold several, and the resolver concatenates them with nothing in between. Most authoritative servers reject the zone rather than truncating, so this stops the whole zone loading rather than only this record.",
          'Split it into several quoted strings inside one TXT record: "first part" "second part". The join adds nothing, so split anywhere.',
          `line ${r.line}`,
        ));
      }
    }
    const value = txtValue(r.data);
    if (/^v=dmarc1\b/i.test(value) && !r.name.startsWith("_dmarc.")) {
      findings.push(f(
        "DNS-DMARC-WRONG-NAME", "critical", "validity",
        `A DMARC record is published at ${r.name} rather than at _dmarc.${r.name}`,
        r.name,
        "Receivers look up _dmarc.domain and nowhere else. A DMARC record at the apex is never read, so the domain has no policy while every visual check of the DNS shows one.",
        `Move it to _dmarc.${r.name === apex ? (apex ?? "yourdomain.") : r.name}.`,
        `line ${r.line}`,
      ));
    }
  }

  if (zone.records.some((r) => r.type === "SPF")) {
    findings.push(f(
      "DNS-SPF-RRTYPE", "high", "validity",
      "There is a record of type SPF, which RFC 7208 removed",
      "SPF",
      "The dedicated SPF record type (99) was deprecated in 2014 and no receiver queries for it. It is not read, so it neither helps nor conflicts, and having one usually means the TXT version is missing or has drifted from it.",
      "Publish SPF as a TXT record. Delete the SPF type record.",
    ));
  }

  // --- addresses ----------------------------------------------------------------
  for (const r of zone.records) {
    const value = r.data.split(/\s+/)[0] ?? "";
    if (r.type === "A") {
      if (!isIpv4(value)) {
        findings.push(f("DNS-A-NOT-IPV4", "critical", "validity", `The A record at ${r.name} is not an IPv4 address`, r.name,
          "An A record holds four octets and nothing else. An IPv6 address here belongs in AAAA, and a host name belongs in a CNAME.",
          isIpv6(value) ? "Use AAAA for an IPv6 address." : "Use a dotted quad, or a CNAME if this should point at another name.", `line ${r.line}: ${value}`));
      } else if (isPrivateIpv4(value)) {
        findings.push(f(
          "DNS-PRIVATE-ADDRESS", "medium", "security",
          `${r.name} resolves to the private address ${value}`,
          r.name,
          "Publishing internal addresses in a public zone is a working split-horizon setup for the people inside the network and a map of the internal network for everybody else. It is also the shape DNS rebinding needs: a public name that resolves to an address inside somebody's LAN.",
          "If this zone is internal only, this is fine and worth confirming. If it is public, move these names to a private zone.",
          `line ${r.line}`,
        ));
      }
    }
    if (r.type === "AAAA" && !isIpv6(value)) {
      findings.push(f("DNS-AAAA-NOT-IPV6", "critical", "validity", `The AAAA record at ${r.name} is not an IPv6 address`, r.name,
        "AAAA holds sixteen octets written in colon-hexadecimal. An IPv4 address here belongs in an A record.",
        "Use A for IPv4.", `line ${r.line}: ${value}`));
    }
  }

  // --- TTL --------------------------------------------------------------------
  for (const r of zone.records) {
    if (r.ttl === undefined) {
      findings.push(f("DNS-NO-TTL", "medium", "validity", `${r.name} ${r.type} has no TTL and there is no $TTL directive`, r.name,
        "Without either, the server picks one, and which one it picks is a property of the server rather than the zone. Two servers loading the same file can then serve different TTLs.",
        "Add a $TTL line at the top of the zone.", `line ${r.line}`));
      continue;
    }
    if (r.ttl === 0) {
      findings.push(f(
        "DNS-TTL-ZERO", "medium", "cost",
        `${r.name} ${r.type} has a TTL of zero`,
        r.name,
        "Zero means never cache, so every client that needs this name queries for it every time. It is correct for a few seconds around a cutover and expensive as a standing state, and some resolvers ignore it and impose a floor anyway, so it does not even reliably do what it says.",
        "Use 60 for something that changes often. Reserve zero for the hour around a migration.",
        `line ${r.line}`,
      ));
    } else if (r.ttl >= 86400 && (r.type === "A" || r.type === "AAAA" || r.type === "CNAME")) {
      findings.push(f(
        "DNS-TTL-LONG", "low", "reliability",
        `${r.name} ${r.type} has a TTL of ${r.ttl} seconds, which is ${(r.ttl / 3600).toFixed(0)} hours`,
        r.name,
        "The TTL is how long you are committed to the current answer. A day-long TTL on an address record means a failover or a migration is invisible to some clients for a day, and the time to shorten it is a day before you need it short.",
        "Drop address records to 300 or so a day ahead of any planned change, then raise it again afterwards.",
        `line ${r.line}`,
      ));
    }
  }

  // --- apex and delegation ------------------------------------------------------
  if (apex !== undefined) {
    const apexRecords = byName.get(apex) ?? [];
    const nsCount = apexRecords.filter((r) => r.type === "NS").length;
    if (soa !== undefined && nsCount === 0) {
      findings.push(f(
        "DNS-NO-APEX-NS", "critical", "validity",
        `${apex} has an SOA but no NS records`,
        apex,
        "Every zone must publish its own NS set at the apex. Without it the zone is not properly delegated, and a resolver that reaches this server has nothing to confirm it is authoritative or to find the other servers when this one is down.",
        "Add NS records at the apex for every authoritative server, matching the delegation at the parent.",
      ));
    } else if (nsCount === 1) {
      findings.push(f(
        "DNS-SINGLE-NS", "high", "reliability",
        `${apex} lists one name server`,
        apex,
        "One name server is one failure away from the domain not existing, and a resolver that cannot reach it gets SERVFAIL rather than the previous answer. RFC 1034 recommends at least two, on separate networks.",
        "Publish at least two NS records, ideally on different networks and different providers.",
      ));
    }

    if (!apexRecords.some((r) => r.type === "CAA")) {
      findings.push(f(
        "DNS-NO-CAA", "low", "security",
        `${apex} publishes no CAA record`,
        apex,
        "With no CAA, every public CA is permitted to issue for this domain, and CAs are required to check. It is one record and it turns a whole class of mis-issuance into a refusal at the CA.",
        'Add: yourdomain. IN CAA 0 issue "yourca.example". Add an iodef entry as well so a refused request is reported to you.',
      ));
    }
  }

  // --- duplicates ---------------------------------------------------------------
  // A separator that cannot appear in a name, a type or rdata. A space would
  // collide with rdata that contains one, and a literal control character in
  // the source makes the file unreadable to every text sweep in this repo,
  // which npm run check fails on. String.fromCharCode keeps the source plain.
  const SEP = String.fromCharCode(1);
  const seen = new Map<string, DnsRecord>();
  for (const r of zone.records) {
    const key = [r.name, r.type, r.data.replace(/\s+/g, " ").trim()].join(SEP);
    const first = seen.get(key);
    if (first !== undefined) {
      findings.push(f("DNS-DUPLICATE", "low", "validity", `${r.name} ${r.type} is published twice with identical data`, r.name,
        "A duplicate in an RRset is discarded on load, so this changes nothing. It usually means an edit was applied twice, which is worth knowing because the other half of that edit may also have been.",
        "Remove one.", `lines ${first.line} and ${r.line}`));
    } else {
      seen.set(key, r);
    }
  }

  // --- wildcards -----------------------------------------------------------------
  for (const r of zone.records) {
    if (!r.written.startsWith("*")) continue;
    findings.push(f(
      "DNS-WILDCARD", "info", "validity",
      `${r.name} is a wildcard, which does not apply to any name that already exists`,
      r.name,
      "A wildcard is consulted only when no record of any type exists at the queried name. So publishing a single TXT record at api.example.com stops the wildcard answering A queries for api.example.com as well, and the name starts returning NODATA. This is the wildcard behaviour that surprises people, and it is per name rather than per type.",
      "Where a name needs both, publish both explicitly at that name rather than relying on the wildcard to fill the gap.",
      `line ${r.line}`,
    ));
  }

  // --- panel ---------------------------------------------------------------------
  const counts = new Map<string, number>();
  for (const r of zone.records) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  const panel = [
    `Origin       ${zone.origin ?? (apex ?? "(not declared)")}`,
    `Default TTL  ${zone.defaultTtl ?? "(none)"}`,
    `Records      ${zone.records.length}`,
    "",
    ...[...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([type, n]) => `  ${type.padEnd(6)} ${n}`),
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that break resolution`
        : `${zone.records.length} records read, nothing that breaks resolution`,
      detail: "Everything here is a property of the text. Whether the hosts exist, whether the parent delegation matches, and whether the mail server accepts the mail are lookups, and this page performs none.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Zone",
  };
}
