// Harness for email-auth.ts.
//
// The SPF lookup count is the number this tool exists for, and it is asserted
// against records counted BY HAND rather than against whatever the parser
// returns. The mechanisms that cost a lookup are include, a, mx, ptr, exists
// and redirect; ip4, ip6, all and the modifiers cost nothing. Getting that set
// wrong produces a count that is plausible and useless.

import { analyzeSpf, analyzeDmarc, parseSpf, parseDmarc, SPF_LOOKUP_LIMIT } from "./email-auth";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));

// --- SPF parsing -------------------------------------------------------------

ok("empty input is not an error", analyzeSpf("").findings.length === 0);
ok("a non-SPF string is reported", analyzeSpf("hello world").verdict.title === "No SPF record found");

{
  // Counted by hand: include x3, mx x1, a x1 = 5. ip4 and all cost nothing.
  const record = "v=spf1 include:_spf.google.com include:sendgrid.net include:mailgun.org mx a ip4:203.0.113.0/24 ~all";
  const p = parseSpf(record);
  ok("the lookup count matches a hand count of 5", p.lookups === 5);
  ok("ip4 does not cost a lookup", p.terms.find((t) => t.name === "ip4")?.costsLookup === false);
  ok("all does not cost a lookup", p.terms.find((t) => t.name === "all")?.costsLookup === false);
  ok("include costs a lookup", p.terms.filter((t) => t.name === "include").every((t) => t.costsLookup));
  ok("the all qualifier is read", p.all?.qualifier === "~");
  ok("a bare mechanism defaults to +", p.terms.find((t) => t.name === "mx")?.qualifier === "+");
}
{
  const p = parseSpf("v=spf1 -all");
  ok("a leading qualifier is stripped from the name", p.all?.name === "all");
  ok("and recorded", p.all?.qualifier === "-");
}
{
  // redirect is a MODIFIER using =, not a mechanism using :, and it still costs
  // a lookup. Parsing it as a mechanism name would give "redirect=example.com".
  const p = parseSpf("v=spf1 redirect=_spf.example.com");
  ok("redirect parses as its own term", p.terms.some((t) => t.name === "redirect"));
  ok("and costs a lookup", p.lookups === 1);
  ok("and keeps its value", p.terms.find((t) => t.name === "redirect")?.value === "_spf.example.com");
}
ok("a quoted record is unquoted", parseSpf('"v=spf1 -all"').all?.qualifier === "-");
ok("a record with no version is reported", parseSpf("include:x -all").errors.length === 1);

// --- SPF findings ------------------------------------------------------------

{
  // Eleven lookups, counted by hand.
  const over = "v=spf1 " + Array.from({ length: 11 }, (_, i) => `include:s${i}.example.com`).join(" ") + " -all";
  ok("the constructed record really has 11 lookups", parseSpf(over).lookups === 11);
  fires("a record over the limit", analyzeSpf(over), "SPF-LOOKUP-LIMIT");
}
{
  const eight = "v=spf1 " + Array.from({ length: 8 }, (_, i) => `include:s${i}.example.com`).join(" ") + " -all";
  fires("a record at eight lookups", analyzeSpf(eight), "SPF-LOOKUP-NEAR-LIMIT");
  silent("a record at eight lookups", analyzeSpf(eight), "SPF-LOOKUP-LIMIT");
}
{
  const small = "v=spf1 include:_spf.google.com ip4:203.0.113.0/24 -all";
  silent("a small record", analyzeSpf(small), "SPF-LOOKUP-LIMIT");
  silent("a small record", analyzeSpf(small), "SPF-LOOKUP-NEAR-LIMIT");
  ok("and it is reported as valid", analyzeSpf(small).verdict.title.startsWith("Valid"));
  ok(`and the limit constant is ${SPF_LOOKUP_LIMIT}`, SPF_LOOKUP_LIMIT === 10);
}

fires("+all", analyzeSpf("v=spf1 +all"), "SPF-PLUS-ALL");
fires("?all", analyzeSpf("v=spf1 ?all"), "SPF-NEUTRAL-ALL");
fires("~all", analyzeSpf("v=spf1 ~all"), "SPF-SOFTFAIL");
silent("-all", analyzeSpf("v=spf1 -all"), "SPF-SOFTFAIL");
silent("-all", analyzeSpf("v=spf1 -all"), "SPF-PLUS-ALL");
fires("no all mechanism", analyzeSpf("v=spf1 include:x.example.com"), "SPF-NO-ALL");
silent("a record with all", analyzeSpf("v=spf1 -all"), "SPF-NO-ALL");

fires("ptr", analyzeSpf("v=spf1 ptr -all"), "SPF-PTR");
silent("no ptr", analyzeSpf("v=spf1 -all"), "SPF-PTR");

fires("a mechanism after all", analyzeSpf("v=spf1 -all include:late.example.com"), "SPF-AFTER-ALL");
silent("a normal ordering", analyzeSpf("v=spf1 include:early.example.com -all"), "SPF-AFTER-ALL");
// exp= after all is legitimate and must not be reported.
silent("exp after all", analyzeSpf("v=spf1 -all exp=why.example.com"), "SPF-AFTER-ALL");

fires("redirect alongside all", analyzeSpf("v=spf1 redirect=x.example.com -all"), "SPF-REDIRECT-WITH-ALL");
silent("redirect on its own", analyzeSpf("v=spf1 redirect=x.example.com"), "SPF-REDIRECT-WITH-ALL");

{
  const two = "v=spf1 include:a.example.com -all\nv=spf1 include:b.example.com -all";
  fires("two SPF records", analyzeSpf(two), "SPF-MULTIPLE");
  silent("one SPF record", analyzeSpf("v=spf1 -all"), "SPF-MULTIPLE");
  // A pasted dig output carrying an unrelated TXT must not count as a second.
  silent("an unrelated TXT alongside", analyzeSpf('v=spf1 -all\n"google-site-verification=abc"'), "SPF-MULTIPLE");
}

// --- DMARC -------------------------------------------------------------------

ok("empty input is not an error", analyzeDmarc("").findings.length === 0);
ok("a non-DMARC string is reported", analyzeDmarc("hello").verdict.title === "No DMARC record found");

{
  const p = parseDmarc("v=DMARC1; p=reject; rua=mailto:d@example.com; pct=100; sp=reject");
  ok("tags parse", p.tags.get("p") === "reject");
  ok("and keep their case-sensitive values", p.tags.get("rua") === "mailto:d@example.com");
  ok("and there are no errors", p.errors.length === 0);
}
ok("a duplicate tag is an error", parseDmarc("v=DMARC1; p=none; p=reject").errors.length === 1);
ok("a missing version is an error", parseDmarc("p=none").errors.length >= 1);
ok("a tag with no equals is an error", parseDmarc("v=DMARC1; pnone").errors.some((e) => e.includes("tag=value")));

fires("p=none", analyzeDmarc("v=DMARC1; p=none; rua=mailto:d@example.com"), "DMARC-POLICY-NONE");
silent("p=reject", analyzeDmarc("v=DMARC1; p=reject; rua=mailto:d@example.com; sp=reject"), "DMARC-POLICY-NONE");
fires("no p tag", analyzeDmarc("v=DMARC1; rua=mailto:d@example.com"), "DMARC-NO-POLICY");
fires("an invalid policy", analyzeDmarc("v=DMARC1; p=block"), "DMARC-BAD-POLICY");

fires("no rua", analyzeDmarc("v=DMARC1; p=none"), "DMARC-NO-RUA");
silent("with rua", analyzeDmarc("v=DMARC1; p=none; rua=mailto:d@example.com"), "DMARC-NO-RUA");
fires("a bare address in rua", analyzeDmarc("v=DMARC1; p=none; rua=d@example.com"), "DMARC-RUA-SCHEME");
silent("a mailto rua", analyzeDmarc("v=DMARC1; p=none; rua=mailto:d@example.com"), "DMARC-RUA-SCHEME");

fires("pct below 100 with reject", analyzeDmarc("v=DMARC1; p=reject; pct=50; rua=mailto:d@example.com; sp=reject"), "DMARC-PARTIAL-REJECT");
silent("pct 100", analyzeDmarc("v=DMARC1; p=reject; pct=100; rua=mailto:d@example.com; sp=reject"), "DMARC-PARTIAL-REJECT");
fires("an out of range pct", analyzeDmarc("v=DMARC1; p=reject; pct=150; rua=mailto:d@example.com"), "DMARC-BAD-PCT");

fires("an invalid adkim", analyzeDmarc("v=DMARC1; p=none; adkim=x; rua=mailto:d@example.com"), "DMARC-BAD-ALIGNMENT");
silent("adkim=s", analyzeDmarc("v=DMARC1; p=none; adkim=s; rua=mailto:d@example.com"), "DMARC-BAD-ALIGNMENT");
// The default is relaxed and absent is legal, so it must not be reported.
silent("no alignment tags", analyzeDmarc("v=DMARC1; p=none; rua=mailto:d@example.com"), "DMARC-BAD-ALIGNMENT");

fires("reject with no sp", analyzeDmarc("v=DMARC1; p=reject; rua=mailto:d@example.com"), "DMARC-NO-SP");
silent("reject with sp", analyzeDmarc("v=DMARC1; p=reject; sp=reject; rua=mailto:d@example.com"), "DMARC-NO-SP");
silent("p=none with no sp", analyzeDmarc("v=DMARC1; p=none; rua=mailto:d@example.com"), "DMARC-NO-SP");

fires("ruf without rua", analyzeDmarc("v=DMARC1; p=none; ruf=mailto:f@example.com"), "DMARC-RUF-ONLY");
silent("both", analyzeDmarc("v=DMARC1; p=none; rua=mailto:d@example.com; ruf=mailto:f@example.com"), "DMARC-RUF-ONLY");

// --- panels and house style --------------------------------------------------
{
  const spf = analyzeSpf("v=spf1 include:_spf.google.com ip4:203.0.113.0/24 -all");
  ok("the SPF panel shows the lookup count", (spf.formatted ?? "").includes("DNS lookups 1"));
  ok("and marks which terms cost a lookup", (spf.formatted ?? "").includes("lookup  include:_spf.google.com"));

  const dmarc = analyzeDmarc("v=DMARC1; p=reject; sp=reject; rua=mailto:d@example.com");
  ok("the DMARC panel shows the policy", (dmarc.formatted ?? "").includes("Policy        p=reject"));
  ok("and shows the alignment defaults", (dmarc.formatted ?? "").includes("relaxed, default"));
  ok("and the verdict says it enforces", dmarc.verdict.title.includes("Enforcing"));

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const all = [spf, dmarc].flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} email-auth checks pass`);
