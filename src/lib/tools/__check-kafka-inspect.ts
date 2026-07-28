// Harness for the four inspection tools in kafka-inspect.ts.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. the token itself is never echoed          the input is a live credential,
//                                                 so the signature segment must not
//                                                 appear anywhere in the output
//   2. the refresh window arithmetic              a lifetime under min.period plus
//                                                 buffer has no valid refresh
//                                                 window, which is the finding a
//                                                 general JWT decoder cannot make
//   3. alg none is critical                       Kafka really has an unsecured
//                                                 mode, so this is a live config
//                                                 problem rather than a curiosity
//   4. header wire bytes include the varints      hand-computed, because the sum of
//                                                 the strings is the wrong number
//   5. duplicate header keys are kept             headers are a list; merging them
//                                                 hides the finding
//   6. null and empty header values differ        -1 and 0 on the wire
//   7. the regex is anchored both ends            Kafka calls Matcher.matches(),
//                                                 and an unanchored test reports
//                                                 topics as subscribed that are not
//   8. Java/JS silent divergences are named       a pattern that compiles in both
//                                                 and matches different topics is
//                                                 undetectable without this
//   9. DENY precedence, and the shadowed ALLOW    no ALLOW overrides a DENY
//  10. IDEMPOTENT_WRITE both ways across 3.0      required before, implied after
//  11. hostile input returns a verdict            mountWorkbench blames the site on
//                                                 a throw
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-inspect.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/inspect.mjs" \
//     && node "$TEMP/inspect.mjs"

import {
  REFRESH_DEFAULTS,
  analyzeKafkaAcls,
  analyzeKafkaOauthToken,
  analyzeRecordHeaders,
  analyzeTopicRegex,
  headerWireBytes,
  parseAclBindings,
  parseRecordHeaders,
} from "./kafka-inspect";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const has = (r: AnalysisResult, id: string): boolean => ids(r).includes(id);
const sev = (r: AnalysisResult, id: string): string =>
  r.findings.find((f) => f.id === id)?.severity ?? "(absent)";
const body = (r: AnalysisResult): string => r.formatted ?? "";
/** Everything the page could show, for the leak checks. */
const everything = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.formatted ?? "",
    r.formattedLabel ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.id, f.title, f.detail, f.fix, f.resource, f.evidence ?? ""]),
  ].join("\n");

// ---------------------------------------------------------------------------
// 1. OAuth bearer tokens
// ---------------------------------------------------------------------------

const b64url = (value: string): string =>
  Buffer.from(value, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const NOW = 1_700_000_000;
const SIGNATURE = "s1gn4tur3-must-never-appear-in-output";

const token = (header: object, payload: object, signature = SIGNATURE): string =>
  `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}.${signature}`;

const oauth = (header: object, payload: object, over?: Partial<{ subClaim: string; scopeClaim: string; now: number }>) =>
  analyzeKafkaOauthToken({
    token: token(header, payload),
    subClaim: over?.subClaim ?? "sub",
    scopeClaim: over?.scopeClaim ?? "scope",
    now: over?.now ?? NOW,
  });

// A healthy token: an hour long, issued now, with a principal.
const healthy = oauth(
  { alg: "RS256", typ: "JWT", kid: "k1" },
  { sub: "svc-orders", iat: NOW, exp: NOW + 3600, scope: "kafka", iss: "https://issuer.example" },
);
check("oauth: a healthy token passes", healthy.verdict.ok, `${healthy.verdict.title}  ${ids(healthy).join(", ")}`);
check("oauth: and the only finding is that the signature is unchecked", ids(healthy).join(",") === "KOAUTH_SIGNATURE_UNCHECKED", ids(healthy).join(", "));
check("oauth: the principal is in the verdict", healthy.verdict.title.includes("svc-orders"), healthy.verdict.title);
check("oauth: the remaining lifetime is stated", /1\.0 hours/.test(healthy.verdict.title), healthy.verdict.title);
check("oauth: the kid is shown", body(healthy).includes("k1"), body(healthy));
check("oauth: the issuer is shown", body(healthy).includes("https://issuer.example"));

// The signature must never be echoed. This is the same rule the JAAS decoder
// learned twice: a credential in the input must not reach the output.
check("oauth: the signature never appears in the output", !everything(healthy).includes(SIGNATURE), "signature leaked");
check("oauth: nor does the whole token", !everything(healthy).includes(token({ alg: "RS256" }, { sub: "x" })));
check("oauth: and the note says so", (healthy.formattedNote ?? "").includes("not shown"), healthy.formattedNote);

// Refresh arithmetic: min.period 60 + buffer 300 = 360 seconds is the floor.
const floorSeconds = REFRESH_DEFAULTS.minPeriodSeconds + REFRESH_DEFAULTS.bufferSeconds;
check("oauth: the refresh floor is 360 seconds", floorSeconds === 360, String(floorSeconds));

const tooShort = oauth({ alg: "RS256" }, { sub: "svc", iat: NOW, exp: NOW + 300 });
check("oauth: a 300 second lifetime has no refresh window", has(tooShort, "KOAUTH_LIFETIME_TOO_SHORT"), ids(tooShort).join(", "));
check("oauth: reported at high", sev(tooShort, "KOAUTH_LIFETIME_TOO_SHORT") === "high", sev(tooShort, "KOAUTH_LIFETIME_TOO_SHORT"));
check(
  "oauth: naming both settings that add to the floor",
  (tooShort.findings.find((f) => f.id === "KOAUTH_LIFETIME_TOO_SHORT")?.detail ?? "").includes("min.period.seconds") &&
    (tooShort.findings.find((f) => f.id === "KOAUTH_LIFETIME_TOO_SHORT")?.detail ?? "").includes("buffer.seconds"),
);

// Just above the floor must not fire, or the rule is unfalsifiable.
const justAbove = oauth({ alg: "RS256" }, { sub: "svc", iat: NOW, exp: NOW + floorSeconds + 1 });
check("oauth: one second above the floor does not fire", !has(justAbove, "KOAUTH_LIFETIME_TOO_SHORT"), ids(justAbove).join(", "));
const justBelow = oauth({ alg: "RS256" }, { sub: "svc", iat: NOW, exp: NOW + floorSeconds - 1 });
check("oauth: one second below the floor does fire", has(justBelow, "KOAUTH_LIFETIME_TOO_SHORT"), ids(justBelow).join(", "));

// Expiry, in three states.
const expired = oauth({ alg: "RS256" }, { sub: "svc", iat: NOW - 7200, exp: NOW - 3600 });
check("oauth: an expired token is critical", sev(expired, "KOAUTH_EXPIRED") === "critical", sev(expired, "KOAUTH_EXPIRED"));
check("oauth: saying how long ago", /expired 1\.0 hours ago/.test(expired.verdict.title) || /Expired 1\.0 hours ago/.test(expired.findings.find((f) => f.id === "KOAUTH_EXPIRED")?.title ?? ""), expired.findings.find((f) => f.id === "KOAUTH_EXPIRED")?.title);
check("oauth: and not also reporting a short lifetime", !has(expired, "KOAUTH_LIFETIME_TOO_SHORT"), ids(expired).join(", "));

const expiring = oauth({ alg: "RS256" }, { sub: "svc", iat: NOW - 86400, exp: NOW + 60 });
check("oauth: inside the buffer is high, not critical", sev(expiring, "KOAUTH_EXPIRING") === "high", sev(expiring, "KOAUTH_EXPIRING"));
check("oauth: and it is not called expired", !has(expiring, "KOAUTH_EXPIRED"), ids(expiring).join(", "));

const noExp = oauth({ alg: "RS256" }, { sub: "svc", iat: NOW });
check("oauth: no exp is critical", sev(noExp, "KOAUTH_NO_EXP") === "critical", sev(noExp, "KOAUTH_NO_EXP"));
check("oauth: and the report says a refresh cannot be scheduled", body(noExp).includes("cannot schedule a refresh"), body(noExp));

// alg none, which is a real Kafka mode.
const unsigned = oauth({ alg: "none" }, { sub: "svc", iat: NOW, exp: NOW + 3600 });
check("oauth: alg none is critical", sev(unsigned, "KOAUTH_ALG_NONE") === "critical", sev(unsigned, "KOAUTH_ALG_NONE"));
check(
  "oauth: naming the unsecured handler classes",
  (unsigned.findings.find((f) => f.id === "KOAUTH_ALG_NONE")?.detail ?? "").includes("OAuthBearerUnsecured"),
);
check("oauth: alg NONE in any case is caught", has(oauth({ alg: "NONE" }, { sub: "s", exp: NOW + 3600 }), "KOAUTH_ALG_NONE"));

// The principal claim is configurable, and a missing one is the failure.
const noSub = oauth({ alg: "RS256" }, { iat: NOW, exp: NOW + 3600 });
check("oauth: a missing sub is high", sev(noSub, "KOAUTH_NO_SUB") === "high", sev(noSub, "KOAUTH_NO_SUB"));
const clientId = oauth({ alg: "RS256" }, { client_id: "svc-a", iat: NOW, exp: NOW + 3600 }, { subClaim: "client_id" });
check("oauth: a custom sub claim is read", clientId.verdict.title.includes("svc-a"), clientId.verdict.title);
check("oauth: and no missing-principal finding", !has(clientId, "KOAUTH_NO_SUB"), ids(clientId).join(", "));
check(
  "oauth: while the default claim name would have failed on the same token",
  has(oauth({ alg: "RS256" }, { client_id: "svc-a", iat: NOW, exp: NOW + 3600 }), "KOAUTH_NO_SUB"),
);

// nbf and clock skew.
const notYet = oauth({ alg: "RS256" }, { sub: "s", iat: NOW, nbf: NOW + 600, exp: NOW + 3600 });
check("oauth: nbf in the future is reported", has(notYet, "KOAUTH_NOT_YET_VALID"), ids(notYet).join(", "));
check("oauth: and blamed on clock skew first", (notYet.findings.find((f) => f.id === "KOAUTH_NOT_YET_VALID")?.detail ?? "").includes("clock"));
const future = oauth({ alg: "RS256" }, { sub: "s", iat: NOW + 3600, exp: NOW + 7200 });
check("oauth: iat in the future is reported", has(future, "KOAUTH_ISSUED_IN_FUTURE"), ids(future).join(", "));
check("oauth: 30 seconds of skew is tolerated", !has(oauth({ alg: "RS256" }, { sub: "s", iat: NOW + 30, exp: NOW + 3600 }), "KOAUTH_ISSUED_IN_FUTURE"));

// A scope array, which is what several issuers emit.
const arrayScope = oauth({ alg: "RS256" }, { sub: "s", iat: NOW, exp: NOW + 3600, scope: ["kafka", "read"] });
check("oauth: an array scope renders", body(arrayScope).includes("kafka read"), body(arrayScope));
check("oauth: and does not count as missing", !has(arrayScope, "KOAUTH_NO_SCOPE"), ids(arrayScope).join(", "));

// Malformed input, refused rather than half-read.
const notThreeParts = analyzeKafkaOauthToken({ token: "abc.def", subClaim: "sub", scopeClaim: "scope", now: NOW });
check("oauth: two parts is refused", !notThreeParts.verdict.ok && notThreeParts.verdict.title.includes("2 dot-separated"), notThreeParts.verdict.title);
const notJson = analyzeKafkaOauthToken({ token: "aaaa.bbbb.cccc", subClaim: "sub", scopeClaim: "scope", now: NOW });
check("oauth: a non-JSON payload is refused", !notJson.verdict.ok && notJson.verdict.title.includes("Cannot read"), notJson.verdict.title);
const withBearer = analyzeKafkaOauthToken({
  token: `Bearer ${token({ alg: "RS256" }, { sub: "s", iat: NOW, exp: NOW + 3600 })}`,
  subClaim: "sub",
  scopeClaim: "scope",
  now: NOW,
});
check("oauth: a Bearer prefix is stripped", withBearer.verdict.title.includes("s,"), withBearer.verdict.title);

// exp as a string, which some issuers emit.
const stringExp = oauth({ alg: "RS256" }, { sub: "s", iat: String(NOW), exp: String(NOW + 3600) });
check("oauth: a string exp is read as a number", !has(stringExp, "KOAUTH_NO_EXP"), ids(stringExp).join(", "));

// ---------------------------------------------------------------------------
// 2. Record headers
// ---------------------------------------------------------------------------

// Wire cost, hand-computed. A header is a zig-zag varint key length, the key
// bytes, a zig-zag varint value length, then the value bytes. Both lengths are one
// byte while the value they encode is under 64, which is why many small headers
// cost more than one large one for the same total payload.
const oneByteEach = parseRecordHeaders("a: b");
check("headers: one header parsed", oneByteEach.length === 1, JSON.stringify(oneByteEach));
check("headers: 1 + 1 + 1 + 1 is 4 bytes", headerWireBytes(oneByteEach[0]) === 4, String(headerWireBytes(oneByteEach[0])));

const contentType = parseRecordHeaders("content-type: application/json");
check("headers: 1 + 12 + 1 + 16 is 30 bytes", headerWireBytes(contentType[0]) === 30, String(headerWireBytes(contentType[0])));

// A value of 100 bytes needs a two-byte varint length, because zig-zag of 100 is
// 200 and that does not fit in seven bits.
const hundred = parseRecordHeaders(`k: ${"x".repeat(100)}`);
check("headers: a 100 byte value takes a 2 byte length", headerWireBytes(hundred[0]) === 1 + 1 + 2 + 100, String(headerWireBytes(hundred[0])));

// A 63 byte value still fits in one byte; 64 does not. The boundary is the point.
check("headers: 63 bytes is a 1 byte length", headerWireBytes(parseRecordHeaders(`k: ${"x".repeat(63)}`)[0]) === 1 + 1 + 1 + 63);
check("headers: 64 bytes is a 2 byte length", headerWireBytes(parseRecordHeaders(`k: ${"x".repeat(64)}`)[0]) === 1 + 1 + 2 + 64);

// Null is -1 on the wire, whose zig-zag is 1, so it still costs one byte and no
// value bytes. Empty is 0, which also costs one byte. They are different states
// with the same cost, which is why the distinction has to be carried explicitly.
const nulled = parseRecordHeaders("flag: null");
check("headers: an explicit null is recorded as null", nulled[0].form === "null", nulled[0].form);
check("headers: and costs 1 + 4 + 1 + 0", headerWireBytes(nulled[0]) === 6, String(headerWireBytes(nulled[0])));

// An equivalent mutant, recorded so the count is not read as a gap. Writing a
// length of 0 instead of -1 for a null value does not change the byte total: the
// zig-zag of -1 is 1 and the zig-zag of 0 is 0, and both fit in one byte. The
// distinction is real on the wire and is carried by `form` rather than by the size,
// which is why `form` is asserted separately above and the cost is asserted equal
// here rather than different.
const empty = parseRecordHeaders("flag: ");
check("headers: an empty value costs the same as a null one", headerWireBytes(empty[0]) === headerWireBytes(nulled[0]));
check("headers: while remaining a different state", empty[0].form !== nulled[0].form, `${empty[0].form} vs ${nulled[0].form}`);
const nullReport = analyzeRecordHeaders({ src: "flag: null", maxMessageBytes: 1048576 });
check("headers: and the report distinguishes them in words", body(nullReport).includes("not the same as empty"), body(nullReport));
const keyOnly = parseRecordHeaders("flag");
check("headers: a bare key is a null value", keyOnly[0].form === "null", keyOnly[0].form);

// Duplicate keys must survive parsing.
const dupes = parseRecordHeaders("k: 1\nk: 2\nk: 3");
check("headers: three copies of one key are kept", dupes.length === 3, String(dupes.length));
const dupeResult = analyzeRecordHeaders({ src: "k: 1\nk: 2", maxMessageBytes: 1048576 });
check("headers: a duplicate key is high", sev(dupeResult, "KHDR_DUPLICATE_KEY") === "high", sev(dupeResult, "KHDR_DUPLICATE_KEY"));
check(
  "headers: naming lastHeader as the disagreement",
  (dupeResult.findings.find((f) => f.id === "KHDR_DUPLICATE_KEY")?.detail ?? "").includes("lastHeader"),
);
check("headers: and both copies are shown", (body(dupeResult).match(/^\s*\d+\. k/gm) ?? []).length === 2, body(dupeResult));

// The first separator wins, because a value very often contains more of them.
const traced = parseRecordHeaders("traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
check("headers: the key stops at the first colon", traced[0].key === "traceparent", traced[0].key);
check(
  "headers: and the whole value survives",
  new TextDecoder().decode(traced[0].value) === "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  new TextDecoder().decode(traced[0].value),
);

// Hex values become bytes rather than the text "0x...".
const hex = parseRecordHeaders("schema-id: 0x0000000401");
check("headers: a 0x value is read as bytes", hex[0].form === "hex" && hex[0].value.length === 5, JSON.stringify(hex[0]));
check("headers: with the right first byte", hex[0].value[0] === 0x00 && hex[0].value[4] === 0x01, JSON.stringify([...hex[0].value]));
const hexResult = analyzeRecordHeaders({ src: "schema-id: 0x0000000401", maxMessageBytes: 1048576 });
check("headers: binary is shown as hex, not mojibake", body(hexResult).includes("hex:"), body(hexResult));

// JSON input, which several clients print.
const json = parseRecordHeaders('[{"key":"a","value":"1"},{"key":"b","value":null}]');
check("headers: a JSON array parses", json.length === 2, String(json.length));
check("headers: with the null preserved", json[1].form === "null", json[1].form);

// Known headers are named.
const dlq = analyzeRecordHeaders({
  src: "__connect.errors.topic: orders\n__connect.errors.exception.stacktrace: " + "at com.example.Thing.method(Thing.java:1)\\n".repeat(40),
  maxMessageBytes: 1048576,
});
check("headers: a Connect DLQ header is recognised", body(dlq).includes("dead letter queue"), body(dlq).slice(0, 300));
check("headers: a large stack trace is reported", has(dlq, "KHDR_STACKTRACE"), ids(dlq).join(", "));
check(
  "headers: and the advice is retention rather than turning the header off",
  (dlq.findings.find((f) => f.id === "KHDR_STACKTRACE")?.fix ?? "").includes("short retention"),
);

// Overhead against max.message.bytes, both above and below the limit.
const overBudget = analyzeRecordHeaders({ src: `big: ${"x".repeat(2000)}`, maxMessageBytes: 1000 });
check("headers: headers over max.message.bytes is critical", sev(overBudget, "KHDR_LARGE_OVERHEAD") === "critical", sev(overBudget, "KHDR_LARGE_OVERHEAD"));
check("headers: naming RecordTooLargeException", (overBudget.findings.find((f) => f.id === "KHDR_LARGE_OVERHEAD")?.fix ?? "").includes("RecordTooLargeException"));
const smallShare = analyzeRecordHeaders({ src: "a: b", maxMessageBytes: 1048576 });
check("headers: a tiny header raises no overhead finding", !has(smallShare, "KHDR_LARGE_OVERHEAD"), ids(smallShare).join(", "));
check("headers: and a clean set passes", smallShare.verdict.ok, `${smallShare.verdict.title} ${ids(smallShare).join(", ")}`);

// A non-ASCII key works in Kafka and breaks tooling, so it is medium not critical.
const oddKey = analyzeRecordHeaders({ src: "my key: 1", maxMessageBytes: 1048576 });
check("headers: a key with a space is reported", has(oddKey, "KHDR_ODD_KEY"), ids(oddKey).join(", "));
check("headers: as breaking tooling rather than Kafka", (oddKey.findings.find((f) => f.id === "KHDR_ODD_KEY")?.detail ?? "").includes("breaks tooling"));

// ---------------------------------------------------------------------------
// 3. Topic regex
// ---------------------------------------------------------------------------

const TOPICS = ["orders", "orders-v2", "orders.created", "orders.created.dlq", "payments.created"];

// The headline: Kafka calls Matcher.matches(), so a prefix is not a match.
const prefix = analyzeTopicRegex({ pattern: "orders", topics: TOPICS });
check("regex: a bare prefix matches only the exact name", body(prefix).split("\n").filter((l) => /\byes\b/.test(l)).length === 1, body(prefix));
check("regex: and the partial matches are reported", has(prefix, "KREGEX_NOT_FULL_MATCH"), ids(prefix).join(", "));
check("regex: at high severity", sev(prefix, "KREGEX_NOT_FULL_MATCH") === "high", sev(prefix, "KREGEX_NOT_FULL_MATCH"));
check(
  "regex: naming Matcher.matches as the reason",
  (prefix.findings.find((f) => f.id === "KREGEX_NOT_FULL_MATCH")?.detail ?? "").includes("Matcher.matches()"),
);
check("regex: and suggesting the .* form", (prefix.findings.find((f) => f.id === "KREGEX_NOT_FULL_MATCH")?.fix ?? "").includes("orders.*"));
check("regex: the anchoring is shown in the output", body(prefix).includes("^(?:orders)$"), body(prefix));

// With .* it matches what people expected all along.
const withStar = analyzeTopicRegex({ pattern: "orders.*", topics: TOPICS });
const yesCount = body(withStar).split("\n").filter((l) => /\byes\b/.test(l)).length;
check("regex: orders.* matches the four orders topics", yesCount === 4, `${yesCount}: ${body(withStar)}`);
check("regex: and payments is not among them", /payments\.created\s+no/.test(body(withStar)), body(withStar));
check("regex: with no full-match finding", !has(withStar, "KREGEX_NOT_FULL_MATCH"), ids(withStar).join(", "));

// Matching nothing is not an error in Kafka, which is why it needs saying.
const nothing = analyzeTopicRegex({ pattern: "invoices\\..*", topics: TOPICS });
check("regex: matching nothing is reported", has(nothing, "KREGEX_MATCHES_NOTHING"), ids(nothing).join(", "));
check(
  "regex: and described as looking like a quiet upstream",
  (nothing.findings.find((f) => f.id === "KREGEX_MATCHES_NOTHING")?.detail ?? "").includes("gone quiet"),
);

// The silent Java/JS divergences, which are the reason this tool exists.
const verticalWs = analyzeTopicRegex({ pattern: "orders\\v.*", topics: TOPICS });
check("regex: \\v is flagged as a silent difference", has(verticalWs, "KREGEX_SILENT_DIFFERENCE"), ids(verticalWs).join(", "));
check("regex: at high, because both engines compile it", sev(verticalWs, "KREGEX_SILENT_DIFFERENCE") === "high", sev(verticalWs, "KREGEX_SILENT_DIFFERENCE"));
check("regex: and the verdict warns the table is unreliable", verticalWs.verdict.detail.includes("not a reliable answer") || !verticalWs.verdict.ok, verticalWs.verdict.detail);

const intersection = analyzeTopicRegex({ pattern: "[a-z&&[^m]]+", topics: TOPICS });
check("regex: class intersection is flagged", has(intersection, "KREGEX_SILENT_DIFFERENCE"), ids(intersection).join(", "));
check(
  "regex: explaining that JS reads && literally",
  intersection.findings.some((f) => f.detail.includes("two literal ampersands")),
);

const quoted = analyzeTopicRegex({ pattern: "\\Qorders.*\\E", topics: TOPICS });
check("regex: \\Q ... \\E is flagged", has(quoted, "KREGEX_SILENT_DIFFERENCE"), ids(quoted).join(", "));

const horizontal = analyzeTopicRegex({ pattern: "orders\\h+", topics: TOPICS });
check("regex: \\h is flagged", has(horizontal, "KREGEX_SILENT_DIFFERENCE"), ids(horizontal).join(", "));

// A construct JavaScript refuses outright: the table cannot be produced at all.
const possessive = analyzeTopicRegex({ pattern: "orders.*+", topics: TOPICS });
check("regex: a possessive quantifier is reported", has(possessive, "KREGEX_UNSUPPORTED") || has(possessive, "KREGEX_UNCOMPILABLE"), ids(possessive).join(", "));
check("regex: and no topics are claimed as matched", possessive.verdict.title.includes("could not be evaluated") || body(possessive).includes("does not compile"), possessive.verdict.title);

// A clean pattern must raise nothing beyond the informational metadata note.
check(
  "regex: a plain pattern raises only the metadata note",
  ids(withStar).filter((id) => id !== "KREGEX_METADATA_DELAY").length === 0,
  ids(withStar).join(", "),
);
check("regex: which is info", sev(withStar, "KREGEX_METADATA_DELAY") === "info", sev(withStar, "KREGEX_METADATA_DELAY"));
check("regex: and names metadata.max.age.ms", (withStar.findings[0]?.detail ?? "").includes("metadata.max.age.ms"));
check("regex: a clean pattern passes", withStar.verdict.ok, `${withStar.verdict.title} ${ids(withStar).join(", ")}`);

// .* and internal topics.
const everythingPattern = analyzeTopicRegex({ pattern: ".*", topics: TOPICS });
check("regex: .* is reported", has(everythingPattern, "KREGEX_MATCHES_EVERYTHING"), ids(everythingPattern).join(", "));
check("regex: naming exclude.internal.topics", (everythingPattern.findings.find((f) => f.id === "KREGEX_MATCHES_EVERYTHING")?.detail ?? "").includes("exclude.internal.topics"));
const internal = analyzeTopicRegex({ pattern: "__consumer_offsets", topics: ["__consumer_offsets"] });
check("regex: an internal pattern is reported", has(internal, "KREGEX_INTERNAL"), ids(internal).join(", "));

// An empty topic list is a usable question: check the pattern, claim nothing.
const noTopics = analyzeTopicRegex({ pattern: "orders\\..*", topics: [] });
check("regex: no topics still evaluates the pattern", noTopics.verdict.title.includes("0 of 0"), noTopics.verdict.title);
check("regex: and says so in the table", body(noTopics).includes("no topics given"), body(noTopics));
check("regex: without claiming nothing matched", !has(noTopics, "KREGEX_MATCHES_NOTHING"), ids(noTopics).join(", "));

// ---------------------------------------------------------------------------
// 4. ACLs
// ---------------------------------------------------------------------------

const CLI_OUTPUT = `Current ACLs for resource \`ResourcePattern(resourceType=TOPIC, name=orders, patternType=PREFIXED)\`:
 	(principal=User:orders-producer, host=*, operation=WRITE, permissionType=ALLOW)
 	(principal=User:orders-producer, host=*, operation=DESCRIBE, permissionType=ALLOW)

Current ACLs for resource \`ResourcePattern(resourceType=GROUP, name=orders-, patternType=PREFIXED)\`:
 	(principal=User:orders-consumer, host=*, operation=READ, permissionType=ALLOW)
`;

const fromCli = parseAclBindings(CLI_OUTPUT);
check("acl: CLI output parses", fromCli.bindings.length === 3, JSON.stringify(fromCli.bindings));
check("acl: the resource type is carried down", fromCli.bindings[0].resourceType === "TOPIC", fromCli.bindings[0].resourceType);
check("acl: and the pattern type", fromCli.bindings[0].patternType === "PREFIXED", fromCli.bindings[0].patternType);
check("acl: the group resource is separate", fromCli.bindings[2].resourceType === "GROUP", fromCli.bindings[2].resourceType);
check("acl: nothing was left unparsed", fromCli.unparsed.length === 0, fromCli.unparsed.join(" | "));

const simple = parseAclBindings("User:app ALLOW READ TOPIC:orders PREFIXED\nUser:app DENY WRITE TOPIC:orders");
check("acl: the simple form parses", simple.bindings.length === 2, JSON.stringify(simple.bindings));
check("acl: with the permission read", simple.bindings[1].permission === "DENY", simple.bindings[1].permission);
check("acl: and the default pattern type is LITERAL", simple.bindings[1].patternType === "LITERAL", simple.bindings[1].patternType);

// Junk is skipped and reported rather than guessed at.
const junky = analyzeKafkaAcls({ src: "User:app ALLOW READ TOPIC:orders\nthis is not an acl at all", version: "4.1" });
check("acl: an unreadable line is reported", has(junky, "KACL_UNPARSED"), ids(junky).join(", "));
check(
  "acl: and the reason is that a wrong reading invents a grant",
  (junky.findings.find((f) => f.id === "KACL_UNPARSED")?.detail ?? "").includes("does not exist"),
);

// DENY precedence, and the shadowed ALLOW that looks effective and is not.
const shadowed = analyzeKafkaAcls({
  src: "User:app ALLOW READ TOPIC:orders.public\nUser:app DENY READ TOPIC:orders",
  version: "4.1",
});
check("acl: a DENY shadowing an ALLOW is high", sev(shadowed, "KACL_DENY_WINS") === "high", sev(shadowed, "KACL_DENY_WINS"));
check(
  "acl: explaining that specificity does not help",
  (shadowed.findings.find((f) => f.id === "KACL_DENY_WINS")?.detail ?? "").includes("whatever the pattern specificity"),
);
check("acl: and mentioning super.users bypass", (shadowed.findings.find((f) => f.id === "KACL_DENY_WINS")?.detail ?? "").includes("super.users"));
const plainDeny = analyzeKafkaAcls({ src: "User:app DENY READ TOPIC:secrets", version: "4.1" });
check("acl: a DENY with no matching ALLOW is only info", sev(plainDeny, "KACL_DENY_WINS") === "info", sev(plainDeny, "KACL_DENY_WINS"));

// The classic incomplete consumer.
const noGroup = analyzeKafkaAcls({ src: "User:c ALLOW READ TOPIC:orders", version: "4.1" });
check("acl: a topic READ with no GROUP grant is high", sev(noGroup, "KACL_CONSUMER_NO_GROUP") === "high", sev(noGroup, "KACL_CONSUMER_NO_GROUP"));
check(
  "acl: naming GroupAuthorizationException",
  (noGroup.findings.find((f) => f.id === "KACL_CONSUMER_NO_GROUP")?.detail ?? "").includes("GroupAuthorizationException"),
);
const withGroup = analyzeKafkaAcls({
  src: "User:c ALLOW READ TOPIC:orders\nUser:c ALLOW READ GROUP:orders-",
  version: "4.1",
});
check("acl: adding the GROUP grant clears it", !has(withGroup, "KACL_CONSUMER_NO_GROUP"), ids(withGroup).join(", "));
check("acl: and ALL on the group also counts", !has(analyzeKafkaAcls({ src: "User:c ALLOW READ TOPIC:orders\nUser:c ALLOW ALL GROUP:g", version: "4.1" }), "KACL_CONSUMER_NO_GROUP"));

// IDEMPOTENT_WRITE across the 3.0 boundary, both directions.
const oldCluster = analyzeKafkaAcls({ src: "User:p ALLOW WRITE TOPIC:orders", version: "2.8" });
check("acl: on 2.8 a missing IDEMPOTENT_WRITE is high", sev(oldCluster, "KACL_NO_IDEMPOTENT_WRITE") === "high", sev(oldCluster, "KACL_NO_IDEMPOTENT_WRITE"));
check(
  "acl: naming ClusterAuthorizationException",
  (oldCluster.findings.find((f) => f.id === "KACL_NO_IDEMPOTENT_WRITE")?.detail ?? "").includes("ClusterAuthorizationException"),
);
const newCluster = analyzeKafkaAcls({ src: "User:p ALLOW WRITE TOPIC:orders", version: "3.9" });
check("acl: on 3.9 it is not required", !has(newCluster, "KACL_NO_IDEMPOTENT_WRITE"), ids(newCluster).join(", "));
const redundant = analyzeKafkaAcls({
  src: "User:p ALLOW WRITE TOPIC:orders\nUser:p ALLOW IDEMPOTENT_WRITE CLUSTER:kafka-cluster",
  version: "3.9",
});
check("acl: and having it on 3.9 is reported as redundant", has(redundant, "KACL_IDEMPOTENT_WRITE_REDUNDANT"), ids(redundant).join(", "));
check("acl: at low, because it is not dangerous", sev(redundant, "KACL_IDEMPOTENT_WRITE_REDUNDANT") === "low", sev(redundant, "KACL_IDEMPOTENT_WRITE_REDUNDANT"));

// Wildcards.
const wildPrincipal = analyzeKafkaAcls({ src: "User:* ALLOW READ TOPIC:orders", version: "4.1" });
check("acl: a wildcard principal is critical", sev(wildPrincipal, "KACL_WILDCARD_PRINCIPAL") === "critical", sev(wildPrincipal, "KACL_WILDCARD_PRINCIPAL"));
const wildResource = analyzeKafkaAcls({ src: "User:app ALLOW READ TOPIC:*", version: "4.1" });
check("acl: a wildcard resource is high", sev(wildResource, "KACL_WILDCARD_RESOURCE") === "high", sev(wildResource, "KACL_WILDCARD_RESOURCE"));
check("acl: and PREFIXED is offered as the fix", (wildResource.findings.find((f) => f.id === "KACL_WILDCARD_RESOURCE")?.fix ?? "").includes("PREFIXED"));

// A PREFIXED pattern is marked in the matrix, and not treated as a literal star.
const prefixed = analyzeKafkaAcls({ src: "User:app ALLOW READ TOPIC:orders PREFIXED", version: "4.1" });
check("acl: a PREFIXED resource is shown with a star", body(prefixed).includes("TOPIC:orders*"), body(prefixed));
check("acl: and is not reported as a wildcard resource", !has(prefixed, "KACL_WILDCARD_RESOURCE"), ids(prefixed).join(", "));
check("acl: the note explains the trailing star", (prefixed.formattedNote ?? "").includes("PREFIXED pattern"), prefixed.formattedNote);

// CREATE, and the transaction grant nobody adds in advance.
const creating = analyzeKafkaAcls({ src: "User:app ALLOW CREATE TOPIC:orders PREFIXED", version: "4.1" });
check("acl: CREATE is reported", has(creating, "KACL_CREATE_GRANT"), ids(creating).join(", "));
check("acl: naming auto.create.topics.enable", (creating.findings.find((f) => f.id === "KACL_CREATE_GRANT")?.detail ?? "").includes("auto.create.topics.enable"));
const noTxn = analyzeKafkaAcls({ src: "User:p ALLOW WRITE TOPIC:orders", version: "4.1" });
check("acl: the missing transactional id grant is info", sev(noTxn, "KACL_NO_TXN_ID") === "info", sev(noTxn, "KACL_NO_TXN_ID"));
check(
  "acl: named as discovered during the exactly-once change",
  (noTxn.findings.find((f) => f.id === "KACL_NO_TXN_ID")?.detail ?? "").includes("initTransactions()"),
);
check(
  "acl: and cleared once a TransactionalId binding exists",
  !has(
    analyzeKafkaAcls({
      src: "User:p ALLOW WRITE TOPIC:orders\nUser:p ALLOW WRITE TRANSACTIONAL_ID:orders-tx",
      version: "4.1",
    }),
    "KACL_NO_TXN_ID",
  ),
);

// The matrix must actually contain the grants.
const matrix = analyzeKafkaAcls({ src: CLI_OUTPUT, version: "4.1" });
check("acl: the matrix names both principals", body(matrix).includes("orders-producer") && body(matrix).includes("orders-consumer"), body(matrix));
check("acl: and lists the operations", /WRITE/.test(body(matrix)) && /DESCRIBE/.test(body(matrix)), body(matrix));
check("acl: with a DENY column only when there is one", !body(matrix).includes("DENY:"), body(matrix));
const denyMatrix = analyzeKafkaAcls({ src: "User:a ALLOW READ TOPIC:t\nUser:a DENY WRITE TOPIC:t", version: "4.1" });
check("acl: a denial is shown separately", body(denyMatrix).includes("DENY: WRITE"), body(denyMatrix));

// ---------------------------------------------------------------------------
// 5. Hostile input, on all four
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  " ",
  "\n\n",
  "...",
  "a.b.c",
  "=",
  ":",
  "#",
  "null",
  "[]",
  "[{}]",
  '{"key":"a"}',
  "\u0000",
  "﻿bom",
  "x".repeat(20000),
  "a: b\n".repeat(2000),
  "((((((((((",
  "[[[[",
  "\\",
  "$",
  "*",
  "User:",
  "ALLOW",
  "principal=,host=,operation=,permissionType=",
  "resourceType=,name=,patternType=",
];

for (const input of HOSTILE) {
  const label = JSON.stringify(input.length > 24 ? `${input.slice(0, 21)}...` : input);
  const runs: Array<[string, () => AnalysisResult]> = [
    ["oauth", () => analyzeKafkaOauthToken({ token: input, subClaim: "sub", scopeClaim: "scope", now: NOW })],
    ["headers", () => analyzeRecordHeaders({ src: input, maxMessageBytes: 1048576 })],
    ["regex", () => analyzeTopicRegex({ pattern: input, topics: TOPICS })],
    ["acl", () => analyzeKafkaAcls({ src: input, version: "4.1" })],
  ];
  for (const [name, run] of runs) {
    let ok = false;
    let detail = "";
    try {
      const result = run();
      ok = typeof result.verdict.title === "string" && result.verdict.title !== "";
      detail = ok ? "" : JSON.stringify(result.verdict);
      if (ok) {
        const all = everything(result);
        if (all.includes("NaN")) {
          ok = false;
          detail = "output contains NaN";
        } else if (all.includes("undefined")) {
          ok = false;
          detail = "output contains undefined";
        }
      }
    } catch (error) {
      detail = `threw ${error instanceof Error ? error.message : String(error)}`;
    }
    check(`${name} survives ${label}`, ok, detail);
  }
}

// ---------------------------------------------------------------------------
// 6. House rules
// ---------------------------------------------------------------------------

const prose = [
  healthy, tooShort, expired, unsigned, noSub, dupeResult, dlq, overBudget, oddKey,
  prefix, withStar, nothing, verticalWs, everythingPattern, matrix, shadowed, noGroup,
  oldCluster, wildPrincipal, wildResource, creating, noTxn,
]
  .map(everything)
  .join("\n");

check("no em or en dashes anywhere", !/[–—]/.test(prose), JSON.stringify(prose.match(/[–—]/g)));
check("no dash entities", !/&[mn]dash;/.test(prose));
check("no space before a comma", !/ ,/.test(prose), (prose.match(/.{20} ,/g) ?? []).join(" | "));

// Every finding must carry a title, detail and fix. An empty fix is a rule that
// tells you something is wrong and not what to do about it.
const allFindings = [healthy, tooShort, expired, unsigned, dupeResult, prefix, matrix, noGroup, oldCluster].flatMap(
  (r) => r.findings,
);
check(
  "every finding has a title, detail and fix",
  allFindings.every((f) => f.title.trim() !== "" && f.detail.trim() !== "" && f.fix.trim() !== ""),
  allFindings.filter((f) => f.fix.trim() === "").map((f) => f.id).join(", "),
);
check("every finding names a resource", allFindings.every((f) => f.resource.trim() !== ""));
check(
  "every finding id is prefixed by its tool",
  allFindings.every((f) => /^(KOAUTH|KHDR|KREGEX|KACL)_/.test(f.id)),
  allFindings.map((f) => f.id).filter((id) => !/^(KOAUTH|KHDR|KREGEX|KACL)_/.test(id)).join(", "),
);

// ---------------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka-inspect checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
