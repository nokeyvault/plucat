// Harness for email-auth.ts.
//
// The SPF lookup count is the number this tool exists for, and it is asserted
// against records counted BY HAND rather than against whatever the parser
// returns. The mechanisms that cost a lookup are include, a, mx, ptr, exists
// and redirect; ip4, ip6, all and the modifiers cost nothing. Getting that set
// wrong produces a count that is plausible and useless.

import { analyzeSpf, analyzeDmarc, analyzeDkim, parseSpf, parseDmarc, SPF_LOOKUP_LIMIT } from "./email-auth";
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


// --- DKIM ---------------------------------------------------------------------
//
// The keys below were generated once with node's crypto and are checked in as
// literals rather than generated per run, so a failure is a change in the
// parser and never a change in the key. Their sizes are the assertion: a DER
// walk that reads the wrong INTEGER still produces A number, and only a key
// whose real size is known catches that.
const RSA_2048 = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu5bV2Kvuw5gYjvwMmnwAzSjH3ptZnEAi12Mma2a6Nx1J/UDOnVsyxk2gXMAjc42za3Lx0sLwntuIS8/rZ5nAXutacGS8fe4zkQjtnehPmoCi4ZMLoRaQh04rcyCmRuj8DYaswXtX2nnisw5p+6OtSIS3/fWyF8hJe/sfFlZfokm5vGFfBqD1jb7xPfHzgP1XiJiRhoUdPo0jFJImMJLVJgRvxwEHTcVmvyMqfviH0ihlRdUkxvBXDS6OqDWZqS+fU7bp+e5njfXNJu4szE9D4V5n2jpYyL6hkXxxKZUGXA3GxXgSLJszchwf0CKiLWWbW56Mx+MrGU51zCEnuEH0bQIDAQAB";
const RSA_1024 = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCem894SdsUExGt2O8IBiA95grNiyHUbQE4lU43Zd+WJGeesDefAgEVosN7c9JkDFms689P0ZHf0M3Qm/Hd7JOlBkB+iCet0pLoIF2F06WVluuUj5rYKtrreHEUu6qeFDr57otmiDIaPi3Ws8KkVHeXs9f8x1LmbF8Im6NlfqmEqwIDAQAB";
const ED25519 = "MCowBQYDK2VwAyEAfwL2CUpZedWaWdfSK4d+xdjrjNFP7puf6Sx5tjdIGvY=";

const dkim = (tags: string) => analyzeDkim(tags);

ok("empty input is not an error", analyzeDkim("").findings.length === 0);

// The key size is read out of the DER, which is the whole reason this is not a
// syntax checker.
{
  const r = dkim(`v=DKIM1; k=rsa; p=${RSA_2048}`);
  ok("a 2048-bit key is read as 2048", r.verdict.title.includes("2048-bit"));
  silent("a 2048-bit key", r, "DKIM-KEY-1024");
  silent("a 2048-bit key", r, "DKIM-KEY-OVER-2048");
  ok("and nothing else is wrong with it", r.findings.length === 0);
}
{
  const r = dkim(`v=DKIM1; k=rsa; p=${RSA_1024}`);
  fires("a 1024-bit key", r, "DKIM-KEY-1024");
  ok("and the size is named", r.verdict.title.includes("1024-bit"));
}

// THE finding: an empty p is a revocation and not a missing value.
{
  const r = dkim("v=DKIM1; k=rsa; p=");
  fires("an empty p", r, "DKIM-REVOKED");
  silent("an empty p", r, "DKIM-NO-KEY");
  ok("the verdict says revoked rather than invalid", r.verdict.title === "This record revokes the selector");
  ok("and the panel says so too", (r.formatted ?? "").includes("revocation"));
}
{
  // Whitespace inside p is permitted by the RFC, so a p that is only whitespace
  // is still empty and still a revocation.
  const r = dkim("v=DKIM1; k=rsa; p=   ");
  fires("a p of only whitespace", r, "DKIM-REVOKED");
}
fires("no p at all", dkim("v=DKIM1; k=rsa"), "DKIM-NO-KEY");
silent("no p at all", dkim("v=DKIM1; k=rsa"), "DKIM-REVOKED");

// Testing mode, which is the other way a working setup enforces nothing.
{
  const r = dkim(`v=DKIM1; k=rsa; t=y; p=${RSA_2048}`);
  fires("t=y", r, "DKIM-TESTING-MODE");
  ok("the verdict says the record is in testing mode", r.verdict.title.includes("testing mode"));
}
fires("t=y:s", dkim(`v=DKIM1; t=y:s; p=${RSA_2048}`), "DKIM-STRICT-SUBDOMAIN");
fires("t=y:s", dkim(`v=DKIM1; t=y:s; p=${RSA_2048}`), "DKIM-TESTING-MODE");
fires("an undefined flag", dkim(`v=DKIM1; t=q; p=${RSA_2048}`), "DKIM-UNKNOWN-FLAG");
silent("no t tag", dkim(`v=DKIM1; p=${RSA_2048}`), "DKIM-TESTING-MODE");

// The base64 and the DER underneath it.
fires("a p that is not base64", dkim("v=DKIM1; p=not base64 at all!!"), "DKIM-KEY-NOT-BASE64");
fires("base64 that is not an SPKI", dkim("v=DKIM1; p=aGVsbG8gd29ybGQ="), "DKIM-KEY-NOT-SPKI");
{
  // The published-with-a-space case: two TXT chunks rejoined with a separator
  // that the resolver would not have inserted. Whitespace is stripped, so this
  // must still parse rather than being reported as broken base64.
  const half = RSA_2048.length >> 1;
  const wrapped = `${RSA_2048.slice(0, half)} ${RSA_2048.slice(half)}`;
  const r = dkim(`v=DKIM1; k=rsa; p=${wrapped}`);
  silent("a key with whitespace inside it", r, "DKIM-KEY-NOT-BASE64");
  ok("and it still reads as 2048 bits", r.verdict.title.includes("2048-bit"));
}
{
  // Quoted strings joined with NOTHING between them, which is what a resolver
  // does. Splitting on the whitespace instead would corrupt the key here.
  const half = RSA_2048.length >> 1;
  const quoted = `"v=DKIM1; k=rsa; p=${RSA_2048.slice(0, half)}" "${RSA_2048.slice(half)}"`;
  const r = dkim(quoted);
  ok("quoted chunks are concatenated, not space-joined", r.verdict.title.includes("2048-bit"));
}
{
  // The chunk boundary falls at 255 bytes wherever that lands, so it lands
  // mid-token as often as not. Joining with a space is invisible inside the
  // base64, because whitespace there is stripped, and splits "k=rsa" into
  // "k=r sa" here. That is the case that tells the two joins apart.
  const r = dkim('"v=DKIM1; k=r" "sa; p=' + RSA_2048 + '"');
  ok("a chunk boundary inside a tag value survives the join", r.verdict.title.includes("2048-bit"));
  silent("a chunk boundary inside a tag value", r, "DKIM-KEY-TYPE-MISMATCH");
  silent("a chunk boundary inside a tag value", r, "DKIM-UNKNOWN-TAG");
}

// k and the key must agree, in both directions.
fires("k=rsa with an Ed25519 key", dkim(`v=DKIM1; k=rsa; p=${ED25519}`), "DKIM-KEY-TYPE-MISMATCH");
fires("k=ed25519 with an RSA key", dkim(`v=DKIM1; k=ed25519; p=${RSA_2048}`), "DKIM-KEY-TYPE-MISMATCH");
silent("k=ed25519 with an Ed25519 key", dkim(`v=DKIM1; k=ed25519; p=${ED25519}`), "DKIM-KEY-TYPE-MISMATCH");
fires("an Ed25519 key alone", dkim(`v=DKIM1; k=ed25519; p=${ED25519}`), "DKIM-ED25519-ALONE");
// k defaults to rsa when absent, so an RSA key with no k tag is correct.
silent("no k tag with an RSA key", dkim(`v=DKIM1; p=${RSA_2048}`), "DKIM-KEY-TYPE-MISMATCH");

// Hashes and the tags carried over from DomainKeys.
fires("h=sha1", dkim(`v=DKIM1; h=sha1; p=${RSA_2048}`), "DKIM-SHA1");
fires("h=sha1:sha256", dkim(`v=DKIM1; h=sha1:sha256; p=${RSA_2048}`), "DKIM-SHA1");
silent("h=sha256", dkim(`v=DKIM1; h=sha256; p=${RSA_2048}`), "DKIM-SHA1");
fires("h=md5", dkim(`v=DKIM1; h=md5; p=${RSA_2048}`), "DKIM-UNKNOWN-HASH");
fires("a g tag", dkim(`v=DKIM1; g=*; p=${RSA_2048}`), "DKIM-G-TAG");
fires("a misspelled tag", dkim(`v=DKIM1; kk=rsa; p=${RSA_2048}`), "DKIM-UNKNOWN-TAG");
silent("only defined tags", dkim(`v=DKIM1; k=rsa; n=note; s=email; p=${RSA_2048}`), "DKIM-UNKNOWN-TAG");

// Version handling.
fires("no version tag", dkim(`k=rsa; p=${RSA_2048}`), "DKIM-NO-VERSION");
fires("v=DKIM2", dkim(`v=DKIM2; p=${RSA_2048}`), "DKIM-BAD-VERSION");
ok("v is case-insensitive", !ids(dkim(`v=dkim1; p=${RSA_2048}`)).includes("DKIM-BAD-VERSION"));
fires("a duplicated tag", dkim(`v=DKIM1; k=rsa; k=rsa; p=${RSA_2048}`), "DKIM-MALFORMED");

// A whole dig line, which is how most people will paste it.
{
  const r = dkim(`sel._domainkey.example.com. 3600 IN TXT "v=DKIM1; k=rsa; p=${RSA_2048}"`);
  ok("a dig TXT line parses", r.verdict.title.includes("2048-bit"));
}

// Panel and house style.
{
  const r = dkim(`v=DKIM1; k=rsa; t=y; p=${RSA_2048}`);
  ok("the panel names the key type and size", (r.formatted ?? "").includes("RSA, 2048 bits"));
  ok("and the flags", (r.formatted ?? "").includes("Flags      y"));

  const dashes2 = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const all2 = [r, dkim("v=DKIM1; p="), dkim(`v=DKIM1; k=rsa; p=${RSA_1024}`)].flatMap((x) => [
    x.formatted ?? "", x.verdict.title, x.verdict.detail,
    ...x.findings.flatMap((y) => [y.title, y.detail, y.fix, y.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the DKIM output", !dashes2.test(all2));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} email-auth checks pass`);
