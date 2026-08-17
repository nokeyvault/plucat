// Harness for dns-records.ts.
//
// Two halves, and the first is the one that carries the risk. The PARSER
// decides what every rule then sees, and its three subtleties are all
// invisible: a line starting with whitespace inherits the previous owner name,
// TTL and class arrive in either order and both are optional, and a name
// without a trailing dot has the origin appended. A parser that gets any of
// those wrong produces findings that are confidently about the wrong record.
//
// So the parse assertions are on the RESOLVED name and the resolved TTL rather
// than on a count of records, because a count is exactly what a wrong parse
// still gets right.

import { analyzeZone, parseZone, parseTtl, isPrivateIpv4, txtValue } from "./dns-records";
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

// --- TTL parsing --------------------------------------------------------------

ok("a bare number is seconds", parseTtl("3600") === 3600);
ok("1h is 3600", parseTtl("1h") === 3600);
ok("1d is 86400", parseTtl("1d") === 86400);
ok("1w is 604800", parseTtl("1w") === 604800);
ok("1h30m is 5400", parseTtl("1h30m") === 5400);
ok("a non-TTL is undefined", parseTtl("IN") === undefined);
ok("and so is an empty string", parseTtl("") === undefined);

// --- the parser ----------------------------------------------------------------

{
  const zone = [
    "$ORIGIN example.com.",
    "$TTL 3600",
    "@   IN SOA ns1.example.com. hostmaster.example.com. (",
    "        2026081701 ; serial",
    "        7200 3600 1209600 300 )",
    "@   IN NS  ns1.example.com.",
    "@   IN NS  ns2.example.com.",
    "www 300 IN A 93.184.216.34",
    "    IN AAAA 2001:db8::1",
  ].join("\n");
  const p = parseZone(zone);
  ok("the origin is read and made absolute", p.origin === "example.com.");
  ok("the default TTL is read", p.defaultTtl === 3600);
  ok("the parenthesised SOA is one record", p.records.filter((r) => r.type === "SOA").length === 1);
  ok("and the whole SOA rdata survives the join", (p.records.find((r) => r.type === "SOA")?.data ?? "").includes("1209600"));
  ok("@ resolves to the origin", p.records[0].name === "example.com.");
  ok("a relative owner gets the origin appended", p.records.find((r) => r.type === "A")?.name === "www.example.com.");

  // The inheritance rule, which is the one that silently moves a record.
  const aaaa = p.records.find((r) => r.type === "AAAA");
  ok("a line with no owner inherits the previous one", aaaa?.name === "www.example.com.");
  // And it inherits the OWNER, not the TTL: that comes from $TTL.
  ok("but not the previous record's TTL", aaaa?.ttl === 3600);
  ok("an explicit TTL before the class is read", p.records.find((r) => r.type === "A")?.ttl === 300);
  ok("nothing failed to parse", p.errors.length === 0);
}
{
  // Class before TTL, TTL before class, and neither. All three are legal.
  const p = parseZone([
    "$ORIGIN example.com.",
    "a IN 600 A 192.0.2.1",
    "b 600 IN A 192.0.2.2",
    "c A 192.0.2.3",
  ].join("\n"));
  ok("class then TTL parses", p.records[0].ttl === 600 && p.records[0].type === "A");
  ok("TTL then class parses", p.records[1].ttl === 600 && p.records[1].type === "A");
  ok("neither parses", p.records[2].type === "A" && p.records[2].data === "192.0.2.3");
  ok("and with no $TTL the TTL is undefined", p.records[2].ttl === undefined);
}
{
  // A comment inside a quoted TXT string is not a comment.
  const p = parseZone('$ORIGIN example.com.\n@ IN TXT "keep; this" ; and drop this');
  ok("a semicolon inside quotes is not a comment", txtValue(p.records[0].data) === "keep; this");
}
{
  const p = parseZone("$ORIGIN example.com.\n IN A 192.0.2.1");
  ok("an inherited owner with nothing to inherit from is an error", p.errors.length === 1);
  ok("and no record is produced", p.records.length === 0);
}
{
  const p = parseZone("$ORIGIN example.com.\nwww IN XYZZY 1");
  ok("an unknown record type is an error", p.errors.some((e) => e.message.includes("XYZZY")));
}

// --- private addresses ------------------------------------------------------------

ok("10/8 is private", isPrivateIpv4("10.1.2.3"));
ok("172.16/12 is private", isPrivateIpv4("172.16.0.1"));
ok("172.31 is private", isPrivateIpv4("172.31.255.255"));
ok("172.32 is NOT private", !isPrivateIpv4("172.32.0.1"));
ok("172.15 is NOT private", !isPrivateIpv4("172.15.0.1"));
ok("192.168 is private", isPrivateIpv4("192.168.1.1"));
ok("169.254 is link local", isPrivateIpv4("169.254.1.1"));
ok("127 is loopback", isPrivateIpv4("127.0.0.1"));
ok("a public address is not private", !isPrivateIpv4("93.184.216.34"));

// --- the rules -----------------------------------------------------------------------

const zone = (...lines: string[]) =>
  analyzeZone(["$ORIGIN example.com.", "$TTL 3600", "@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300", "@ IN NS ns1.example.com.", "@ IN NS ns2.example.com.", ...lines].join("\n"));

ok("empty input is not an error", analyzeZone("").findings.length === 0);
ok("input with no records says so", analyzeZone("just some prose").verdict.title === "No records found");

// CNAME, the type with rules nothing else has.
fires("a CNAME beside a TXT", zone("www IN CNAME target.example.net.", 'www IN TXT "x"'), "DNS-CNAME-AND-OTHER");
silent("a CNAME alone", zone("www IN CNAME target.example.net."), "DNS-CNAME-AND-OTHER");
fires("a CNAME at the apex", zone("@ IN CNAME target.example.net."), "DNS-CNAME-AT-APEX");
silent("a CNAME on a subdomain", zone("www IN CNAME target.example.net."), "DNS-CNAME-AT-APEX");
{
  // RRSIG and NSEC are permitted alongside a CNAME, and reporting them would be
  // a false positive on every signed zone.
  const r = zone("www IN CNAME target.example.net.", "www IN RRSIG CNAME 8 3 3600 20260901000000 20260801000000 1234 example.com. abcd");
  silent("a CNAME beside an RRSIG", r, "DNS-CNAME-AND-OTHER");
}

// The trailing dot.
fires("an MX target with no trailing dot", zone("@ IN MX 10 mail.example.com"), "DNS-RELATIVE-TARGET");
silent("an MX target with one", zone("@ IN MX 10 mail.example.com."), "DNS-RELATIVE-TARGET");
{
  // A single label is an ordinary relative name and reporting it would be noise.
  silent("a single-label MX target", zone("@ IN MX 10 mail"), "DNS-RELATIVE-TARGET");
}
{
  const r = zone("@ IN MX 10 mail.example.com");
  const finding = r.findings.find((x) => x.id === "DNS-RELATIVE-TARGET");
  ok("and the doubled name is spelled out", (finding?.title ?? "").includes("mail.example.com.example.com."));
}
{
  // The MX preference is field 0 and the host is field 1. Reading field 0 would
  // report the number as a relative name on every MX record in existence.
  silent("the MX preference is not read as a host", zone("@ IN MX 10 mail.example.com."), "DNS-RELATIVE-TARGET");
  // SRV puts the target in field 3, after priority, weight and port.
  fires("an SRV target with no trailing dot", zone("_sip._tcp IN SRV 10 60 5060 sip.example.com"), "DNS-RELATIVE-TARGET");
  silent("an SRV target with one", zone("_sip._tcp IN SRV 10 60 5060 sip.example.com."), "DNS-RELATIVE-TARGET");
}

// A target that is a CNAME.
fires("an MX pointing at a CNAME", zone("mail IN CNAME host.example.net.", "@ IN MX 10 mail.example.com."), "DNS-TARGET-IS-CNAME");
silent("an MX pointing at an A", zone("mail IN A 192.0.2.1", "@ IN MX 10 mail.example.com."), "DNS-TARGET-IS-CNAME");

// SPF and DMARC.
fires("two SPF records", zone('@ IN TXT "v=spf1 include:a.example ~all"', '@ IN TXT "v=spf1 include:b.example ~all"'), "DNS-MULTIPLE-SPF");
silent("one SPF record", zone('@ IN TXT "v=spf1 include:a.example ~all"'), "DNS-MULTIPLE-SPF");
{
  // Two SPF records at DIFFERENT names is not a problem, and treating the zone
  // as one bucket would report it as one.
  silent("SPF at two different names", zone('@ IN TXT "v=spf1 -all"', 'sub IN TXT "v=spf1 -all"'), "DNS-MULTIPLE-SPF");
}
fires("DMARC at the apex", zone('@ IN TXT "v=DMARC1; p=reject"'), "DNS-DMARC-WRONG-NAME");
silent("DMARC at _dmarc", zone('_dmarc IN TXT "v=DMARC1; p=reject"'), "DNS-DMARC-WRONG-NAME");
fires("an SPF record type", zone('@ IN SPF "v=spf1 -all"'), "DNS-SPF-RRTYPE");

{
  const long = "x".repeat(300);
  fires("a TXT string over 255 bytes", zone(`@ IN TXT "${long}"`), "DNS-TXT-STRING-TOO-LONG");
  // Split into two strings it is legal, and the joined value is still 300.
  const halves = `"${"x".repeat(150)}" "${"x".repeat(150)}"`;
  const r = zone(`@ IN TXT ${halves}`);
  silent("the same 300 bytes split into two strings", r, "DNS-TXT-STRING-TOO-LONG");
}

// Addresses.
fires("an A holding an IPv6 address", zone("www IN A 2001:db8::1"), "DNS-A-NOT-IPV4");
fires("an A with an octet over 255", zone("www IN A 192.0.2.300"), "DNS-A-NOT-IPV4");
silent("a valid A", zone("www IN A 192.0.2.1"), "DNS-A-NOT-IPV4");
fires("an AAAA holding an IPv4 address", zone("www IN AAAA 192.0.2.1"), "DNS-AAAA-NOT-IPV6");
silent("a valid AAAA", zone("www IN AAAA 2001:db8::1"), "DNS-AAAA-NOT-IPV6");
fires("a private address", zone("internal IN A 10.0.0.5"), "DNS-PRIVATE-ADDRESS");
silent("a public address", zone("www IN A 93.184.216.34"), "DNS-PRIVATE-ADDRESS");

// TTL.
fires("a TTL of zero", zone("www 0 IN A 192.0.2.1"), "DNS-TTL-ZERO");
fires("a day-long TTL on an A", zone("www 86400 IN A 192.0.2.1"), "DNS-TTL-LONG");
silent("a five minute TTL", zone("www 300 IN A 192.0.2.1"), "DNS-TTL-LONG");
{
  // The long-TTL rule is about address records. An NS or SOA at a day is
  // ordinary and reporting it would be noise on every correct zone.
  silent("a day-long TTL on an NS", zone("sub 86400 IN NS ns1.example.net."), "DNS-TTL-LONG");
}
{
  const r = analyzeZone("example.com. IN A 192.0.2.1");
  fires("a record with no TTL and no $TTL", r, "DNS-NO-TTL");
}

// Apex and delegation.
{
  const r = analyzeZone([
    "$ORIGIN example.com.", "$TTL 3600",
    "@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300",
  ].join("\n"));
  fires("an SOA with no NS", r, "DNS-NO-APEX-NS");
}
fires("a single NS", analyzeZone([
  "$ORIGIN example.com.", "$TTL 3600",
  "@ IN SOA ns1.example.com. h.example.com. 1 7200 3600 1209600 300",
  "@ IN NS ns1.example.com.",
].join("\n")), "DNS-SINGLE-NS");
silent("two NS records", zone(), "DNS-SINGLE-NS");
fires("no CAA", zone(), "DNS-NO-CAA");
silent("a CAA record", zone('@ IN CAA 0 issue "letsencrypt.org"'), "DNS-NO-CAA");

// Duplicates and wildcards.
fires("an identical record twice", zone("www IN A 192.0.2.1", "www IN A 192.0.2.1"), "DNS-DUPLICATE");
silent("round robin with different addresses", zone("www IN A 192.0.2.1", "www IN A 192.0.2.2"), "DNS-DUPLICATE");
fires("a wildcard", zone("* IN A 192.0.2.1"), "DNS-WILDCARD");
silent("no wildcard", zone("www IN A 192.0.2.1"), "DNS-WILDCARD");

// --- panel and house style -------------------------------------------------------------
{
  const r = zone("www IN A 192.0.2.1", "www IN AAAA 2001:db8::1");
  ok("the panel names the origin", (r.formatted ?? "").includes("example.com."));
  ok("and counts the records by type", (r.formatted ?? "").includes("NS     2"));
  ok("the verdict counts what it read", r.verdict.title.includes("records read"));
  ok("and the detail names what it did not do", r.verdict.detail.includes("performs none"));

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const all = [r, zone("@ IN MX 10 mail.example.com"), zone("@ IN CNAME x.example.net.")].flatMap((x) => [
    x.formatted ?? "", x.verdict.title, x.verdict.detail,
    ...x.findings.flatMap((y) => [y.title, y.detail, y.fix, y.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} dns-records checks pass`);
