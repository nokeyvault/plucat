// SPF and DMARC records, parsed against RFC 7208 and RFC 7489.
//
// Both are one line of text that decides whether your mail is delivered, and
// both fail in ways that look like success:
//
//   **SPF has a hard limit of TEN DNS lookups**, counted across every include,
//   a, mx, ptr and exists mechanism, and every include's own lookups
//   recursively. Exceeding it is a `permerror`, and a permerror means the
//   record is IGNORED. Adding one more SaaS sender to a record that was already
//   at nine is how a working setup breaks with no change to anything else.
//
//   **`~all` does nothing on its own.** Softfail asks the receiver to accept
//   and mark. Without DMARC on top, a record ending `~all` provides no
//   enforcement at all, which is most records on the internet.
//
//   **DMARC `p=none` is monitoring**, not protection. It is the correct place
//   to start and the wrong place to stop, and `pct=` applies only to the
//   policy, never to the reports.
//
// This parses the RECORD. It performs no DNS lookups, because the site makes no
// network requests, so it counts the lookup-causing mechanisms rather than
// resolving them: the count is a floor, and the page says so.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const empty = (what: string): AnalysisResult => ({
  verdict: { ok: false, title: "Nothing to check", detail: what },
  findings: [],
});

// --- SPF ---------------------------------------------------------------------

/** Mechanisms that each cost one DNS lookup, per RFC 7208 section 4.6.4. */
export const LOOKUP_MECHANISMS = new Set(["include", "a", "mx", "ptr", "exists", "redirect"]);
export const SPF_LOOKUP_LIMIT = 10;

export type Qualifier = "+" | "-" | "~" | "?";

export interface SpfTerm {
  qualifier: Qualifier;
  name: string;
  value?: string;
  /** Whether this term costs one of the ten DNS lookups. */
  costsLookup: boolean;
  raw: string;
}

export interface SpfParse {
  terms: SpfTerm[];
  lookups: number;
  all?: SpfTerm;
  errors: string[];
}

export const parseSpf = (record: string): SpfParse => {
  const terms: SpfTerm[] = [];
  const errors: string[] = [];
  const trimmed = record.trim().replace(/^"|"$/g, "");

  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts[0].toLowerCase() !== "v=spf1") {
    errors.push("An SPF record must begin with v=spf1");
  }

  for (const part of parts.slice(1)) {
    let qualifier: Qualifier = "+";
    let body = part;
    if ("+-~?".includes(body[0])) {
      qualifier = body[0] as Qualifier;
      body = body.slice(1);
    }
    const eq = body.indexOf("=");
    const colon = body.indexOf(":");
    // A modifier uses `=`, a mechanism uses `:` or `/`. redirect= and exp= are
    // modifiers and carry no qualifier, which is why redirect is easy to miss
    // in a lookup count.
    const sep = eq !== -1 && (colon === -1 || eq < colon) ? eq : colon;
    const name = (sep === -1 ? body : body.slice(0, sep)).toLowerCase().split("/")[0];
    const value = sep === -1 ? undefined : body.slice(sep + 1);
    terms.push({
      qualifier,
      name,
      value,
      costsLookup: LOOKUP_MECHANISMS.has(name),
      raw: part,
    });
  }

  const all = terms.find((t) => t.name === "all");
  const lookups = terms.filter((t) => t.costsLookup).length;
  return { terms, lookups, all, errors };
};

export function analyzeSpf(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste an SPF record, the TXT value beginning v=spf1.");

  // A pasted dig output often carries several TXT records. Only one may be SPF.
  const lines = input.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const spfLines = lines.filter((l) => /v=spf1/i.test(l));
  const findings: Finding[] = [];

  if (spfLines.length === 0) {
    return {
      verdict: { ok: false, title: "No SPF record found", detail: "An SPF record is a TXT record whose value starts with v=spf1." },
      findings: [],
    };
  }
  if (spfLines.length > 1) {
    findings.push(f(
      "SPF-MULTIPLE", "critical", "security",
      `${spfLines.length} SPF records for one domain`,
      "TXT",
      "RFC 7208 permits exactly one. A domain publishing two gets a permerror, and a permerror means SPF is ignored entirely, so both records stop protecting anything. This usually happens when a second vendor is onboarded and adds its own record instead of an include.",
      "Merge them into a single record using include: for each sender.",
      spfLines.join(" | "),
    ));
  }

  const parsed = parseSpf(spfLines[0]);
  for (const e of parsed.errors) {
    findings.push(f("SPF-MALFORMED", "critical", "validity", e, "record",
      "A record that does not begin with the version tag is not an SPF record and is ignored.",
      "Start the value with v=spf1."));
  }

  // The ten lookup limit, which is the finding this tool exists for.
  const lookupTerms = parsed.terms.filter((t) => t.costsLookup);
  if (parsed.lookups > SPF_LOOKUP_LIMIT) {
    findings.push(f(
      "SPF-LOOKUP-LIMIT", "critical", "security",
      `${parsed.lookups} DNS-lookup mechanisms, over the limit of ${SPF_LOOKUP_LIMIT}`,
      "record",
      "RFC 7208 caps the total at ten, counted recursively through every include. Exceeding it is a permerror, and a permerror means receivers ignore SPF completely: the record stops authorising your own mail as well as blocking anyone else's.",
      "Flatten the least-changing includes into ip4 and ip6 mechanisms, drop senders you no longer use, or move a vendor onto a subdomain with its own record.",
      lookupTerms.map((t) => t.raw).join(", "),
    ));
  } else if (parsed.lookups >= 8) {
    findings.push(f(
      "SPF-LOOKUP-NEAR-LIMIT", "high", "security",
      `${parsed.lookups} DNS-lookup mechanisms directly, against a limit of ${SPF_LOOKUP_LIMIT}`,
      "record",
      "This counts only what is visible here. Each include: costs one lookup AND everything inside it counts too, so a record showing eight can already be over the limit once a vendor expands. Vendors change their own records without telling you.",
      "Get the real total from a resolver that expands includes, and leave headroom. A record at the limit breaks the next time a sender adds a lookup of their own.",
      lookupTerms.map((t) => t.raw).join(", "),
    ));
  }

  // ptr is deprecated outright.
  if (parsed.terms.some((t) => t.name === "ptr")) {
    findings.push(f(
      "SPF-PTR", "high", "security",
      "The ptr mechanism is deprecated and should not be used",
      "ptr",
      "RFC 7208 says explicitly that it should not be published. It is slow, it puts load on other people's DNS, and several large receivers ignore it, so it costs one of your ten lookups and buys nothing.",
      "Replace it with ip4, ip6 or an include for the sender.",
    ));
  }

  // The all mechanism and its qualifier.
  if (parsed.all === undefined) {
    findings.push(f(
      "SPF-NO-ALL", "high", "security",
      "There is no all mechanism, so the record has no default",
      "record",
      "Without a final all, a source that matches nothing produces a neutral result, which is treated exactly like having no SPF record at all.",
      "End the record with ~all while you are monitoring, and -all once you are confident every legitimate sender is listed.",
    ));
  } else if (parsed.all.qualifier === "+") {
    findings.push(f(
      "SPF-PLUS-ALL", "critical", "security",
      "+all authorises the entire internet to send as this domain",
      "+all",
      "This is the opposite of what SPF is for. Any host anywhere passes SPF for your domain, and it also gives DMARC alignment to anyone who bothers, which makes the record actively worse than having none.",
      "Change it to -all, or ~all if you are still finding senders.",
    ));
  } else if (parsed.all.qualifier === "?") {
    findings.push(f(
      "SPF-NEUTRAL-ALL", "high", "security",
      "?all is neutral, which is the same as publishing nothing",
      "?all",
      "A neutral result carries no information, so receivers treat it as if the domain had no policy.",
      "Use ~all or -all.",
    ));
  } else if (parsed.all.qualifier === "~") {
    findings.push(f(
      "SPF-SOFTFAIL", "medium", "security",
      "~all is a softfail, which asks receivers to accept the mail anyway",
      "~all",
      "Softfail on its own provides no enforcement: the message is delivered and marked. It becomes meaningful only once DMARC is published with a policy, because DMARC is what turns an SPF failure into a decision.",
      "This is the right setting while you are monitoring. Move to -all once DMARC reports show every legitimate sender passing.",
    ));
  }

  // Terms after all are dead.
  const allIndex = parsed.terms.findIndex((t) => t.name === "all");
  if (allIndex !== -1 && allIndex < parsed.terms.length - 1) {
    const dead = parsed.terms.slice(allIndex + 1).filter((t) => t.name !== "exp");
    if (dead.length > 0) {
      findings.push(f(
        "SPF-AFTER-ALL", "high", "validity",
        `${dead.length} mechanism${dead.length === 1 ? "" : "s"} after all, which are never evaluated`,
        dead.map((t) => t.raw).join(", "),
        "Mechanisms are evaluated left to right and all matches everything, so nothing after it is ever reached. A sender added to the end of a record is simply not authorised.",
        "Move them in front of the all mechanism.",
        dead.map((t) => t.raw).join(", "),
      ));
    }
  }

  const redirect = parsed.terms.find((t) => t.name === "redirect");
  if (redirect !== undefined && parsed.all !== undefined) {
    findings.push(f(
      "SPF-REDIRECT-WITH-ALL", "medium", "validity",
      "redirect= is ignored when the record also has an all mechanism",
      "redirect",
      "The redirect modifier only applies if no mechanism matched, and all always matches. The redirect is dead configuration that still costs a lookup in some implementations.",
      "Remove the all mechanism if you meant the redirect to take effect, or remove the redirect.",
    ));
  }

  if (spfLines[0].replace(/^"|"$/g, "").length > 255) {
    findings.push(f(
      "SPF-STRING-LENGTH", "medium", "validity",
      `The record is ${spfLines[0].length} characters, over the 255 byte limit for a single TXT string`,
      "record",
      "A TXT record may hold several strings of up to 255 bytes each, concatenated on lookup. Many DNS interfaces will not split it for you, and a truncated record is a syntax error.",
      "Split it into multiple quoted strings within the one TXT record, or shorten it by flattening includes.",
    ));
  }

  const panel = [
    `Mechanisms  ${parsed.terms.length}`,
    `DNS lookups ${parsed.lookups} of ${SPF_LOOKUP_LIMIT} visible here`,
    `Default     ${parsed.all ? `${parsed.all.qualifier}all` : "(none)"}`,
    "",
    ...parsed.terms.map((t) => `  ${t.costsLookup ? "lookup " : "       "} ${t.raw}`),
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that break this record`
        : `Valid, using ${parsed.lookups} of ${SPF_LOOKUP_LIMIT} DNS lookups`,
      detail: `${parsed.terms.length} terms, ending ${parsed.all ? `${parsed.all.qualifier}all` : "with no all mechanism"}. Include expansion is not counted: the real total can only be higher.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Record",
  };
}

// --- DMARC -------------------------------------------------------------------

export interface DmarcParse {
  tags: Map<string, string>;
  errors: string[];
}

export const parseDmarc = (record: string): DmarcParse => {
  const tags = new Map<string, string>();
  const errors: string[] = [];
  const trimmed = record.trim().replace(/^"|"$/g, "");

  const parts = trimmed.split(";").map((p) => p.trim()).filter(Boolean);
  parts.forEach((part, index) => {
    const eq = part.indexOf("=");
    if (eq === -1) { errors.push(`"${part}" is not a tag=value pair`); return; }
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (index === 0 && key !== "v") errors.push("The first tag must be v=DMARC1");
    if (tags.has(key)) errors.push(`The ${key} tag appears more than once`);
    tags.set(key, value);
  });
  if (tags.get("v") !== "DMARC1") errors.push("A DMARC record must begin with v=DMARC1");
  return { tags, errors };
};

export function analyzeDmarc(input: string): AnalysisResult {
  if (input.trim() === "") return empty("Paste a DMARC record, the TXT value at _dmarc.yourdomain beginning v=DMARC1.");

  const line = input.split(/\r?\n/).map((l) => l.trim()).find((l) => /v=DMARC1/i.test(l));
  if (line === undefined) {
    return {
      verdict: { ok: false, title: "No DMARC record found", detail: "A DMARC record is the TXT record at _dmarc.yourdomain, starting v=DMARC1." },
      findings: [],
    };
  }

  const parsed = parseDmarc(line);
  const findings: Finding[] = [];
  const tag = (k: string) => parsed.tags.get(k);

  for (const e of parsed.errors) {
    findings.push(f("DMARC-MALFORMED", "critical", "validity", e, "record",
      "A malformed DMARC record is ignored, so the domain has no policy at all.",
      "Correct the syntax. Tags are separated by semicolons and v=DMARC1 must come first."));
  }

  const policy = (tag("p") ?? "").toLowerCase();
  if (policy === "") {
    findings.push(f(
      "DMARC-NO-POLICY", "critical", "validity",
      "There is no p= tag, so the record is invalid",
      "p",
      "p is mandatory. Without it the record is discarded and the domain is unprotected, which is worse than having no record because it looks protected in an audit.",
      "Add p=none to start monitoring, and move to quarantine and then reject.",
    ));
  } else if (!["none", "quarantine", "reject"].includes(policy)) {
    findings.push(f(
      "DMARC-BAD-POLICY", "critical", "validity",
      `p=${policy} is not a DMARC policy`,
      "p",
      "The only values are none, quarantine and reject. Anything else makes the record invalid and it is ignored.",
      "Use one of the three.",
    ));
  } else if (policy === "none") {
    findings.push(f(
      "DMARC-POLICY-NONE", "high", "security",
      "p=none monitors and enforces nothing",
      "p",
      "This is the correct place to start and the wrong place to stop. Mail failing DMARC is delivered exactly as before, so anyone can still spoof the domain. Most domains that publish DMARC never move past this.",
      "Read the aggregate reports until every legitimate sender aligns, then move to p=quarantine, then p=reject.",
    ));
  }

  const rua = tag("rua");
  if (rua === undefined) {
    findings.push(f(
      "DMARC-NO-RUA", "high", "reliability",
      "No rua address, so no aggregate reports are sent anywhere",
      "rua",
      "Aggregate reports are the only way to discover which senders fail alignment. Without them there is no path from p=none to enforcement, because nothing tells you what would break.",
      "Add rua=mailto:dmarc@yourdomain. Reports arrive daily and are XML, so a processing service is worth having.",
    ));
  } else if (!/^mailto:/i.test(rua)) {
    findings.push(f(
      "DMARC-RUA-SCHEME", "high", "validity",
      "The rua value is not a mailto URI",
      "rua",
      "RFC 7489 requires a URI, and mailto is the only scheme in practice. A bare address is a syntax error and the whole record can be discarded.",
      "Write it as rua=mailto:dmarc@yourdomain.",
    ));
  }

  const pct = tag("pct");
  if (pct !== undefined) {
    const n = Number(pct);
    if (!Number.isInteger(n) || n < 0 || n > 100) {
      findings.push(f("DMARC-BAD-PCT", "high", "validity", `pct=${pct} is not a whole number between 0 and 100`, "pct",
        "An out-of-range pct makes the record invalid.", "Use an integer from 0 to 100."));
    } else if (n < 100 && policy === "reject") {
      findings.push(f(
        "DMARC-PARTIAL-REJECT", "medium", "security",
        `pct=${n} applies the reject policy to only ${n}% of failing mail`,
        "pct",
        "The remaining messages fall back to the next policy down, so a spoofed message has a good chance of being delivered. pct is a rollout control, not a destination, and it does not affect reporting at all: reports still cover everything.",
        "Once reports are clean, remove pct or set it to 100.",
      ));
    }
  }

  for (const [key, valid] of [["adkim", ["r", "s"]], ["aspf", ["r", "s"]]] as const) {
    const v = (tag(key) ?? "r").toLowerCase();
    if (!valid.includes(v as never)) {
      findings.push(f("DMARC-BAD-ALIGNMENT", "high", "validity", `${key}=${v} is not r or s`, key,
        "An invalid alignment mode makes the record invalid.", `Use ${key}=r for relaxed or ${key}=s for strict.`));
    }
  }

  const sp = tag("sp");
  if (sp === undefined && ["quarantine", "reject"].includes(policy)) {
    findings.push(f(
      "DMARC-NO-SP", "medium", "security",
      "No sp= tag, so subdomains inherit the organisational policy",
      "sp",
      "Inheritance is usually what you want and it is worth being explicit about, because a subdomain nobody is watching is the easiest way to spoof a brand. If any subdomain sends mail that cannot align, inheritance will break it silently.",
      "Set sp=reject explicitly if no subdomain sends mail, which is the common case and removes the ambiguity.",
    ));
  }

  if (parsed.tags.has("ruf") && !parsed.tags.has("rua")) {
    findings.push(f(
      "DMARC-RUF-ONLY", "medium", "reliability",
      "Forensic reports are requested without aggregate reports",
      "ruf",
      "Almost no receiver sends forensic reports, because they contain message content and that is a privacy problem. Aggregate reports are the ones that actually arrive and the ones that tell you what is failing.",
      "Add rua. Treat any ruf traffic as a bonus.",
    ));
  }

  const panel = [
    `Policy        p=${policy || "(missing)"}`,
    `Subdomains    ${sp !== undefined ? `sp=${sp}` : "inherit from p"}`,
    `Percentage    ${pct ?? "100 (default)"}`,
    `DKIM align    ${tag("adkim") ?? "r (relaxed, default)"}`,
    `SPF align     ${tag("aspf") ?? "r (relaxed, default)"}`,
    `Aggregate     ${rua ?? "(none)"}`,
    `Forensic      ${tag("ruf") ?? "(none)"}`,
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that make this record invalid`
        : policy === "reject" && (pct === undefined || pct === "100")
          ? "Enforcing: p=reject on all mail"
          : `Valid, at p=${policy}`,
      detail: policy === "none"
        ? "This record reports and enforces nothing. Every message that fails DMARC is still delivered."
        : `Mail failing DMARC is ${policy === "reject" ? "rejected" : "quarantined"}${pct !== undefined && pct !== "100" ? `, for ${pct}% of failures` : ""}.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Policy",
  };
}
