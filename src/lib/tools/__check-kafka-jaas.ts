// Harness for the JAAS config decoder.
//
// The property that matters most is that no password reaches the output, and it
// is asserted by searching the entire serialised result for the secret rather
// than by checking the places a password was expected to appear. A finding added
// later that echoes a value would otherwise pass.
//
// The parser cases are the ones a `split(" ")` implementation gets wrong: a
// password containing a space, an `=`, a quote or a semicolon. Those are all
// legal in a real password and all of them break a naive parse.
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-jaas.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kjaas.mjs" \
//     && node "$TEMP/kjaas.mjs"

import { parseJaasConfig, analyzeKafkaJaas } from "./kafka-jaas";

let pass = 0;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) {
    pass += 1;
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}`, detail ?? "");
  }
};
const eq = (label: string, actual: unknown, expected: unknown) =>
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

const PLAIN = "org.apache.kafka.common.security.plain.PlainLoginModule";
const SCRAM = "org.apache.kafka.common.security.scram.ScramLoginModule";
const KRB = "com.sun.security.auth.module.Krb5LoginModule";

const ids = (r: { findings: Array<{ id: string }> }) => r.findings.map((f) => f.id);
const has = (r: { findings: Array<{ id: string }> }, id: string) => r.findings.some((f) => f.id === id);
const sev = (r: { findings: Array<{ id: string; severity: string }> }, id: string) =>
  r.findings.find((f) => f.id === id)?.severity;

// --- parsing ---------------------------------------------------------------

const simple = parseJaasConfig(`${PLAIN} required username="alice" password="s3cret";`);
check("a normal entry parses", simple.entry !== null, simple);
eq("the login module is read", simple.entry?.loginModule, PLAIN);
eq("and shortened for display", simple.entry?.moduleShortName, "PlainLoginModule");
eq("the control flag is read", simple.entry?.controlFlag, "required");
eq("both options are found", simple.entry?.options.map((o) => o.name), ["username", "password"]);
check("the entry is terminated", simple.entry?.terminated === true);
eq("nothing trails it", simple.entry?.trailing, "");
check("the password option is marked sensitive", simple.entry?.options[1].sensitive === true);
check("and marked a credential", simple.entry?.options[1].credential === true);
// Default-deny: an option nobody recognises has its value hidden.
const vendorOpt = parseJaasConfig(`${PLAIN} required username="a" mysteryToken="zzz";`);
check("an unrecognised option is sensitive by default", vendorOpt.entry?.options[1].sensitive === true);
check("the username is not", simple.entry?.options[0].sensitive === false);

// The cases a split on whitespace gets wrong. Each of these is a legal password.
const spacey = parseJaasConfig(`${PLAIN} required username="alice" password="two words";`);
eq("a password containing a space is one option", spacey.entry?.options.length, 2);
eq("and its value is intact", spacey.entry?.options[1].value, "two words");

const equalsy = parseJaasConfig(`${PLAIN} required username="alice" password="a=b=c";`);
eq("a password containing = is intact", equalsy.entry?.options[1].value, "a=b=c");

const semi = parseJaasConfig(`${PLAIN} required username="alice" password="a;b";`);
eq("a password containing a semicolon does not terminate the entry early", semi.entry?.options.length, 2);
eq("and its value is intact", semi.entry?.options[1].value, "a;b");
check("the entry is still terminated by the real semicolon", semi.entry?.terminated === true);

const escaped = parseJaasConfig(`${PLAIN} required username="alice" password="say \\"hi\\"";`);
eq("an escaped quote stays inside the value", escaped.entry?.options.length, 2);
eq("and unescapes to the character", escaped.entry?.options[1].value, 'say "hi"');
check("and the entry still terminates", escaped.entry?.terminated === true);

// An unclosed quote must be named, not silently swallowed, because the symptom
// is the remaining options vanishing.
const unclosed = parseJaasConfig(`${PLAIN} required username="alice" password="oops;`);
check("an unclosed quote is refused", unclosed.entry === null, unclosed);
check("and the message names the option", (unclosed.error ?? "").includes("password"), unclosed.error);

// Unquoted values are legal.
const bare = parseJaasConfig(`${PLAIN} required username=alice password=s3cret;`);
eq("unquoted values parse", bare.entry?.options.map((o) => o.value), ["alice", "s3cret"]);
check("and are marked unquoted", bare.entry?.options.every((o) => !o.quoted) === true);

// Missing pieces.
eq("an empty string is empty rather than an error message", parseJaasConfig("").error, "empty");
check("a module with no flag is refused", parseJaasConfig(PLAIN).entry === null);
check("and the message explains the shape", (parseJaasConfig(PLAIN).error ?? "").includes("control flag"));
check("a bare option with no value is refused", parseJaasConfig(`${PLAIN} required username;`).entry === null);

// The missing semicolon: parses fine, flagged separately.
const noSemi = parseJaasConfig(`${PLAIN} required username="alice" password="s3cret"`);
check("a missing semicolon still parses", noSemi.entry !== null);
check("but is recorded as unterminated", noSemi.entry?.terminated === false);

// Whitespace and newlines, which is how a continued property arrives.
const multiline = parseJaasConfig(`${PLAIN} required\n  username="alice"\n  password="s3cret";`);
eq("a multi-line entry parses", multiline.entry?.options.length, 2);
check("and terminates", multiline.entry?.terminated === true);

// --- the missing semicolon, as a finding -----------------------------------

const missing = analyzeKafkaJaas(`${PLAIN} required username="alice" password="s3cret"`);
check("a missing semicolon is critical", sev(missing, "KAFKA_JAAS_NO_SEMICOLON") === "critical", ids(missing));
check("and the verdict is not ok", !missing.verdict.ok);
check(
  "the fix shows where the semicolon goes",
  (missing.findings.find((f) => f.id === "KAFKA_JAAS_NO_SEMICOLON")?.fix ?? "").includes(";"),
);
const present = analyzeKafkaJaas(`${PLAIN} required username="alice" password="s3cret";`);
check("a terminated entry is not flagged", !has(present, "KAFKA_JAAS_NO_SEMICOLON"), ids(present));
check("and a bare valid entry is ok", present.verdict.ok, present.verdict);

// --- control flags ---------------------------------------------------------

check(
  "a nonsense control flag is critical",
  sev(analyzeKafkaJaas(`${PLAIN} definitely username="a" password="b";`), "KAFKA_JAAS_BAD_FLAG") === "critical",
);
check(
  "a valid but unusual flag is medium, not critical",
  sev(analyzeKafkaJaas(`${PLAIN} optional username="a" password="b";`), "KAFKA_JAAS_UNUSUAL_FLAG") === "medium",
);
check(
  "and required is not flagged at all",
  !has(analyzeKafkaJaas(`${PLAIN} required username="a" password="b";`), "KAFKA_JAAS_UNUSUAL_FLAG"),
);

// --- mechanism agreement ---------------------------------------------------

const mismatch = analyzeKafkaJaas(
  [
    "security.protocol=SASL_SSL",
    "sasl.mechanism=SCRAM-SHA-512",
    `sasl.jaas.config=${PLAIN} required username="alice" password="s3cret";`,
  ].join("\n"),
);
check("PlainLoginModule with SCRAM is critical", sev(mismatch, "KAFKA_JAAS_MECHANISM_MISMATCH") === "critical", ids(mismatch));
check(
  "and the fix names the right class",
  (mismatch.findings.find((f) => f.id === "KAFKA_JAAS_MECHANISM_MISMATCH")?.fix ?? "").includes("ScramLoginModule"),
);

const agreeing = analyzeKafkaJaas(
  [
    "security.protocol=SASL_SSL",
    "sasl.mechanism=SCRAM-SHA-512",
    `sasl.jaas.config=${SCRAM} required username="alice" password="s3cret";`,
  ].join("\n"),
);
check("a matching module and mechanism is not flagged", !has(agreeing, "KAFKA_JAAS_MECHANISM_MISMATCH"), ids(agreeing));
check("and SCRAM-SHA-256 also matches ScramLoginModule", !has(
  analyzeKafkaJaas(["security.protocol=SASL_SSL", "sasl.mechanism=SCRAM-SHA-256", `sasl.jaas.config=${SCRAM} required username="a" password="b";`].join("\n")),
  "KAFKA_JAAS_MECHANISM_MISMATCH",
));

// An absent mechanism defaults to GSSAPI, which is the trap.
const noMech = analyzeKafkaJaas(
  ["security.protocol=SASL_SSL", `sasl.jaas.config=${PLAIN} required username="a" password="b";`].join("\n"),
);
check("an absent sasl.mechanism is reported", has(noMech, "KAFKA_JAAS_NO_MECHANISM"), ids(noMech));
check("and the detail names GSSAPI as the default", (noMech.findings.find((f) => f.id === "KAFKA_JAAS_NO_MECHANISM")?.detail ?? "").includes("GSSAPI"));
// A bare JAAS string has no file to read the mechanism from, so claiming it is
// missing would be a false positive.
check("a bare JAAS string is not accused of a missing mechanism", !has(present, "KAFKA_JAAS_NO_MECHANISM"), ids(present));

// --- security.protocol, without which nothing is read ----------------------

const plaintext = analyzeKafkaJaas(
  ["security.protocol=PLAINTEXT", "sasl.mechanism=PLAIN", `sasl.jaas.config=${PLAIN} required username="a" password="b";`].join("\n"),
);
check("PLAINTEXT with SASL config is critical", sev(plaintext, "KAFKA_JAAS_WRONG_PROTOCOL") === "critical", ids(plaintext));
check("and says the config is never read", (plaintext.findings.find((f) => f.id === "KAFKA_JAAS_WRONG_PROTOCOL")?.title ?? "").includes("never read"));

const noProto = analyzeKafkaJaas(
  ["sasl.mechanism=PLAIN", `sasl.jaas.config=${PLAIN} required username="a" password="b";`].join("\n"),
);
check("an absent security.protocol is reported", has(noProto, "KAFKA_JAAS_NO_PROTOCOL"), ids(noProto));

const saslPlaintext = analyzeKafkaJaas(
  ["security.protocol=SASL_PLAINTEXT", "sasl.mechanism=PLAIN", `sasl.jaas.config=${PLAIN} required username="a" password="b";`].join("\n"),
);
check("SASL_PLAINTEXT with PLAIN is a security finding", has(saslPlaintext, "KAFKA_JAAS_PLAINTEXT_CREDENTIALS"), ids(saslPlaintext));
eq("at high", sev(saslPlaintext, "KAFKA_JAAS_PLAINTEXT_CREDENTIALS"), "high");
check("SASL_SSL is not", !has(agreeing, "KAFKA_JAAS_PLAINTEXT_CREDENTIALS"));
// GSSAPI does not send a password, so the same protocol is not the same finding.
check(
  "SASL_PLAINTEXT with GSSAPI is not flagged for sending a password",
  !has(
    analyzeKafkaJaas(
      [
        "security.protocol=SASL_PLAINTEXT",
        "sasl.mechanism=GSSAPI",
        "sasl.kerberos.service.name=kafka",
        `sasl.jaas.config=${KRB} required useKeyTab=true keyTab="/k.keytab" principal="svc/h@R";`,
      ].join("\n"),
    ),
    "KAFKA_JAAS_PLAINTEXT_CREDENTIALS",
  ),
);

// --- required options per mechanism ---------------------------------------

check("PLAIN with no username is critical", sev(analyzeKafkaJaas(`${PLAIN} required password="b";`), "KAFKA_JAAS_NO_USERNAME") === "critical");
check("PLAIN with no password is critical", sev(analyzeKafkaJaas(`${PLAIN} required username="a";`), "KAFKA_JAAS_NO_PASSWORD") === "critical");
check("a complete PLAIN entry has neither", !has(present, "KAFKA_JAAS_NO_USERNAME") && !has(present, "KAFKA_JAAS_NO_PASSWORD"));

const krbBare = analyzeKafkaJaas(`${KRB} required principal="svc/h@R";`);
check("Kerberos with no credential source is critical", sev(krbBare, "KAFKA_JAAS_KRB_NO_SOURCE") === "critical", ids(krbBare));
check(
  "useKeyTab with no path is critical",
  sev(analyzeKafkaJaas(`${KRB} required useKeyTab=true principal="svc/h@R";`), "KAFKA_JAAS_KRB_NO_KEYTAB_PATH") === "critical",
);
check(
  "no principal is reported",
  has(analyzeKafkaJaas(`${KRB} required useKeyTab=true keyTab="/k.keytab";`), "KAFKA_JAAS_KRB_NO_PRINCIPAL"),
);
const krbGood = analyzeKafkaJaas(
  [
    "security.protocol=SASL_SSL",
    "sasl.mechanism=GSSAPI",
    "sasl.kerberos.service.name=kafka",
    `sasl.jaas.config=${KRB} required useKeyTab=true keyTab="/k.keytab" principal="svc/h@R";`,
  ].join("\n"),
);
check("a complete Kerberos config has no critical findings", !krbGood.findings.some((f) => f.severity === "critical"), ids(krbGood));
check(
  "a missing sasl.kerberos.service.name is reported",
  has(
    analyzeKafkaJaas(
      ["security.protocol=SASL_SSL", "sasl.mechanism=GSSAPI", `sasl.jaas.config=${KRB} required useKeyTab=true keyTab="/k.keytab" principal="svc/h@R";`].join("\n"),
    ),
    "KAFKA_JAAS_KRB_NO_SERVICE_NAME",
  ),
);
// PLAIN must not be asked for a keytab.
check("a PLAIN entry is not asked for Kerberos options", !has(present, "KAFKA_JAAS_KRB_NO_SOURCE"));

// --- more than one login module -------------------------------------------

const twoModules = analyzeKafkaJaas(
  `${PLAIN} required username="a" password="b"; ${SCRAM} required username="c" password="d";`,
);
check("two login modules is critical", sev(twoModules, "KAFKA_JAAS_TRAILING") === "critical", ids(twoModules));
check("and it says only one is allowed", (twoModules.findings.find((f) => f.id === "KAFKA_JAAS_TRAILING")?.detail ?? "").includes("exactly one"));
// Text after the semicolon that is not a module is a lesser problem.
const trailing = analyzeKafkaJaas(`${PLAIN} required username="a" password="b"; extra=thing`);
eq("trailing text that is not a module is high, not critical", sev(trailing, "KAFKA_JAAS_TRAILING"), "high");

// --- config providers -----------------------------------------------------

const literal = analyzeKafkaJaas(`${PLAIN} required username="a" password="hunter2";`);
check("a literal password suggests a config provider", has(literal, "KAFKA_JAAS_LITERAL_SECRET"), ids(literal));
eq("at medium, since it works", sev(literal, "KAFKA_JAAS_LITERAL_SECRET"), "medium");
check(
  "and the fix names FileConfigProvider",
  (literal.findings.find((f) => f.id === "KAFKA_JAAS_LITERAL_SECRET")?.fix ?? "").includes("FileConfigProvider"),
);

const providerOk = analyzeKafkaJaas(
  [
    "security.protocol=SASL_SSL",
    "sasl.mechanism=PLAIN",
    "config.providers=file",
    "config.providers.file.class=org.apache.kafka.common.config.provider.FileConfigProvider",
    `sasl.jaas.config=${PLAIN} required username="a" password="\${file:/mnt/s.properties:password}";`,
  ].join("\n"),
);
check("a provider reference is not called a literal secret", !has(providerOk, "KAFKA_JAAS_LITERAL_SECRET"), ids(providerOk));
check("and is not reported as unconfigured", !has(providerOk, "KAFKA_JAAS_PROVIDER_NOT_CONFIGURED"));

const providerMissing = analyzeKafkaJaas(
  [
    "security.protocol=SASL_SSL",
    "sasl.mechanism=PLAIN",
    `sasl.jaas.config=${PLAIN} required username="a" password="\${file:/mnt/s.properties:password}";`,
  ].join("\n"),
);
check("a reference with no provider configured is critical", sev(providerMissing, "KAFKA_JAAS_PROVIDER_NOT_CONFIGURED") === "critical", ids(providerMissing));
check(
  "and the detail explains the literal string is used",
  (providerMissing.findings.find((f) => f.id === "KAFKA_JAAS_PROVIDER_NOT_CONFIGURED")?.detail ?? "").includes("literal"),
);

// --- the broker-side listener form ----------------------------------------

const listener = analyzeKafkaJaas(
  `listener.name.sasl_ssl.scram-sha-512.sasl.jaas.config=${SCRAM} required username="admin" password="s3cret";`,
);
check("the listener-prefixed form is found", listener.findings.length > 0, ids(listener));
check("and read as a valid entry", has(listener, "KAFKA_JAAS_SUMMARY"), ids(listener));

// --- an unknown module ----------------------------------------------------

const custom = analyzeKafkaJaas("com.vendor.CustomLoginModule required token=\"abc\";");
check("a vendor module is reported as unknown, not wrong", has(custom, "KAFKA_JAAS_UNKNOWN_MODULE"), ids(custom));
eq("at medium", sev(custom, "KAFKA_JAAS_UNKNOWN_MODULE"), "medium");
check("and no username or password is demanded of it", !has(custom, "KAFKA_JAAS_NO_USERNAME") && !has(custom, "KAFKA_JAAS_NO_PASSWORD"));

// --- the password never appears anywhere ----------------------------------
//
// Searched over the whole serialised result rather than in the fields where a
// password was expected, so a finding added later that echoes a value fails here
// rather than shipping.

const SECRET = "hunter2-Sup3r-S3cret";
const CASES = [
  `${PLAIN} required username="alice" password="${SECRET}";`,
  `${PLAIN} required username="alice" password="${SECRET}"`,
  `${PLAIN} required username="alice" password=${SECRET};`,
  `${SCRAM} required username="alice" password="${SECRET}";`,
  `${PLAIN} required password="${SECRET}";`,
  `${PLAIN} optional username="a" password="${SECRET}" extra="${SECRET}";`,
  [
    "security.protocol=SASL_PLAINTEXT",
    "sasl.mechanism=SCRAM-SHA-512",
    `sasl.jaas.config=${PLAIN} required username="alice" password="${SECRET}";`,
    `ssl.keystore.password=${SECRET}`,
  ].join("\n"),
  `${KRB} required useKeyTab=true keyTab="/k.keytab" principal="p@R" privateKeyPassphrase="${SECRET}";`,
];

for (const [i, src] of CASES.entries()) {
  const result = analyzeKafkaJaas(src);
  const serialised = JSON.stringify(result);
  check(`case ${i}: the password appears nowhere in the result`, !serialised.includes(SECRET), {
    where: serialised.split(SECRET)[0]?.slice(-150),
  });
  check(`case ${i}: something was still reported`, result.findings.length > 0 || !result.verdict.ok);
  // And no excerpt at all, on any finding, since every line here is or abuts a
  // credential.
  check(`case ${i}: no finding carries an excerpt`, result.findings.every((f) => f.evidence === undefined));
}
// The username is not a secret and is useful, so it must still be shown.
const shown = analyzeKafkaJaas(`${PLAIN} required username="alice" password="${SECRET}";`);
check("the username is still visible", JSON.stringify(shown).includes("alice"), ids(shown));
check("and the password option is named as hidden", JSON.stringify(shown).includes("hidden"));

// --- nothing throws ------------------------------------------------------

const HOSTILE = [
  "",
  " ",
  ";",
  ";;;",
  "required",
  '="',
  `${PLAIN} required username=`,
  `${PLAIN} required ="x";`,
  `${PLAIN}`,
  `${PLAIN} required username="` + "a".repeat(5000) + '";',
  "a".repeat(10000),
  `${PLAIN} required username='single' password='quotes';`,
  "sasl.jaas.config=",
  "sasl.jaas.config=;",
  "\u0000",
  `${PLAIN} required username="a\\\\" password="b";`,
];
for (const [i, src] of HOSTILE.entries()) {
  try {
    const r = analyzeKafkaJaas(src);
    check(`hostile ${i}: returns a verdict`, typeof r.verdict?.title === "string" && Array.isArray(r.findings));
    parseJaasConfig(src);
  } catch (err) {
    check(`hostile ${i}: returns a verdict`, false, err instanceof Error ? err.message : String(err));
  }
}

// --- findings are complete ------------------------------------------------

const SAMPLES = [present, missing, mismatch, plaintext, krbBare, krbGood, twoModules, literal, providerOk, providerMissing, custom, saslPlaintext, listener, noProto, noMech];
let cards = 0;
const incomplete: string[] = [];
for (const r of SAMPLES) {
  for (const f of r.findings) {
    cards += 1;
    if (!f.id || !f.title || !f.detail || !f.fix || !f.resource) incomplete.push(f.id || "(no id)");
    if (/[–—]/.test(`${f.title}${f.detail}${f.fix}`)) incomplete.push(`${f.id} em dash`);
    if (/\.$/.test(f.title)) incomplete.push(`${f.id} title ends in a stop`);
    if (!["security", "cost", "reliability", "validity"].includes(f.lens)) incomplete.push(`${f.id} bad lens`);
  }
}
check(`every one of ${cards} findings is complete`, incomplete.length === 0, incomplete.slice(0, 8));
check("and there were enough to be worth checking", cards > 25, cards);

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} kafka jaas checks passed`);
} else {
  console.log(`${pass} passed, ${failures.length} FAILED`);
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
