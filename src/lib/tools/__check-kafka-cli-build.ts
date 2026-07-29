// Harness for the CLI command builder and for the SASL/SCRAM JAAS generator.
//
// Two tools in one harness because they share the invariant that matters most
// in both: **no credential ever reaches the output.** The JAAS generator emits a
// config provider reference and the CLI builder reads the password from the
// environment, and both are asserted here by searching the whole rendered
// output rather than the fields a password was expected in.
//
// What is pinned, and why each one is here rather than obvious:
//
//   1. kcat carries no Java property name   librdkafka silently ignores
//                                            sasl.jaas.config, and the failure
//                                            looks like a bad credential rather
//                                            than an ignored setting. This is
//                                            the fact the page exists for
//   2. no literal password anywhere         searched across every mechanism,
//                                            protocol, tool and target
//   3. a reset always carries a mode         --reset-offsets with neither
//                                            --dry-run nor --execute prints
//                                            usage and does nothing
//   4. shell quoting                         a topic name is free text, and an
//                                            emitted command gets pasted into a
//                                            shell
//   5. the topic name goes through the       so a name the broker refuses is
//      real validator                         reported here rather than there
//   6. the JAAS semicolon                     mandatory, and the most common
//                                            thing missing from a hand-written
//                                            line
//   7. the self checks pass on every          which is what "generators check
//      combination the form can produce        themselves" has to mean
//
// Run:
//   npx esbuild src/lib/tools/__check-kafka-cli-build.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/kafka-cli.mjs" \
//     && node "$TEMP/kafka-cli.mjs"

import {
  CLI_SECTIONS,
  checkCliCommand,
  cliNotes,
  generateCliCommand,
  kcatProperties,
  shQuote,
  type CliSpec,
} from "./kafka-cli-build";
import {
  JAAS_SECTIONS,
  checkJaasOutput,
  generateJaasConfig,
  jaasInline,
  jaasNotes,
  jaasOptions,
  type JaasSpec,
  type JaasTarget,
  type SaslMechanism,
} from "./kafka-config-generate";
import { analyzeKafkaJaas } from "./kafka-jaas";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
  }
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

const BASE: CliSpec = {
  tool: "kcat",
  bootstrap: "broker-1:9093,broker-2:9093",
  security: "sasl_ssl",
  mechanism: "SCRAM-SHA-512",
  username: "orders-app",
  configFile: "client.properties",
  caPath: "/etc/ssl/certs/kafka-ca.pem",

  kcatMode: "consume",
  topic: "orders",
  partition: -1,
  offset: "beginning",
  count: 5,
  kcatFormat: true,
  kcatJson: false,
  kcatExit: true,

  topicsAction: "create",
  partitions: 6,
  replicationFactor: 3,
  topicConfigs: "min.insync.replicas=2\nretention.ms=604800000",

  groupsAction: "describe",
  group: "orders-consumer",
  resetTo: "earliest",
  resetValue: "-1000",
  execute: false,

  configsAction: "describe",
  entityType: "topics",
  entityName: "orders",
  entityConfigs: "retention.ms=86400000",
};

const cli = (overrides: Partial<CliSpec> = {}): string => generateCliCommand({ ...BASE, ...overrides });

// ---------------------------------------------------------------------------
// 1. kcat is librdkafka, which is the whole point of the page
// ---------------------------------------------------------------------------

const kcatSasl = cli({});
check("kcat gets -b rather than --bootstrap-server", kcatSasl.includes("-b broker-1:9093"), kcatSasl);
check("and the credential is two librdkafka properties", kcatSasl.includes("-X sasl.username=orders-app"), kcatSasl);
check("with the password from the environment", kcatSasl.includes('-X sasl.password="$KAFKA_PASSWORD"'), kcatSasl);
check("never a JAAS line", !kcatSasl.includes("sasl.jaas.config"));
check("and a PEM CA rather than a truststore", kcatSasl.includes("-X ssl.ca.location=/etc/ssl/certs/kafka-ca.pem"));
check("the password is read into the environment first", kcatSasl.includes("read -rs KAFKA_PASSWORD"));

// Across every mechanism and protocol, because a Java property name reaching a
// kcat command is silently ignored rather than reported.
const MECHANISMS = ["SCRAM-SHA-512", "SCRAM-SHA-256", "PLAIN", "OAUTHBEARER", "GSSAPI"];
const PROTOCOLS: CliSpec["security"][] = ["none", "ssl", "sasl_ssl", "sasl_plaintext"];
let clean = 0;
let attempts = 0;
for (const mechanism of MECHANISMS) {
  for (const security of PROTOCOLS) {
    for (const kcatMode of ["consume", "produce", "list", "query"] as const) {
      attempts += 1;
      const output = cli({ mechanism, security, kcatMode });
      const javaName = /sasl\.jaas\.config|ssl\.truststore|ssl\.keystore|bootstrap\.servers=/.test(output);
      if (!javaName) clean += 1;
      else failures.push(`a Java property name reached a kcat command for ${mechanism} ${security} ${kcatMode}`);
    }
  }
}
same("no kcat command carries a Java property name", clean, attempts);

same("kcat -L needs no topic", cli({ kcatMode: "list" }).includes("-t "), false);
check("kcat -P explains that it reads standard input", cli({ kcatMode: "produce" }).includes("standard input"));
check("a format string is emitted by default", cli({}).includes("-f '%t [%p] @%o"));
check("and -J replaces it rather than joining it", !cli({ kcatJson: true }).includes("-f '%t"));
check("PLAINTEXT emits no -X properties at all", !cli({ security: "none" }).includes("-X "));
same("and no properties are computed for it", kcatProperties({ ...BASE, security: "none" }).length, 0);

// ---------------------------------------------------------------------------
// 2. The Java tools
// ---------------------------------------------------------------------------

const topicsCreate = cli({ tool: "kafka-topics" });
check("kafka-topics.sh gets --bootstrap-server", topicsCreate.includes("--bootstrap-server broker-1:9093"));
check("with the partition count", topicsCreate.includes("--partitions 6"));
check("and each topic config as its own --config", topicsCreate.includes("--config min.insync.replicas=2") && topicsCreate.includes("--config retention.ms=604800000"));
check("and --command-config, because security is on", topicsCreate.includes("--command-config client.properties"));
check("no --command-config on PLAINTEXT", !cli({ tool: "kafka-topics", security: "none" }).includes("--command-config"));
check("--list takes no topic", !cli({ tool: "kafka-topics", topicsAction: "list" }).includes("--topic"));
check("--alter emits the new partition count", cli({ tool: "kafka-topics", topicsAction: "alter" }).includes("--partitions 6"));

// A reset with neither flag prints usage and does nothing, so one of them is
// always emitted rather than left to the visitor.
const dryRun = cli({ tool: "kafka-consumer-groups", groupsAction: "reset-offsets" });
check("a reset defaults to --dry-run", dryRun.includes("--dry-run"));
check("and never both", !(dryRun.includes("--execute") && dryRun.includes("--dry-run")));
const executed = cli({ tool: "kafka-consumer-groups", groupsAction: "reset-offsets", execute: true });
check("ticking execute swaps the flag", executed.includes("--execute") && !executed.includes("--dry-run"));
check("--to-earliest carries no value", dryRun.includes("--to-earliest") && !dryRun.includes("--to-earliest -1000"));
check(
  "--shift-by carries one",
  cli({ tool: "kafka-consumer-groups", groupsAction: "reset-offsets", resetTo: "shift-by" }).includes("--shift-by -1000"),
);
check(
  "--to-datetime carries the timestamp",
  cli({ tool: "kafka-consumer-groups", groupsAction: "reset-offsets", resetTo: "to-datetime", resetValue: "2026-07-29T00:00:00.000" }).includes(
    "--to-datetime 2026-07-29T00:00:00.000",
  ),
);

const addConfig = cli({ tool: "kafka-configs", configsAction: "add", entityConfigs: "retention.ms=1000\nsegment.ms=2000" });
check("--add-config joins the pairs with a comma", addConfig.includes("--add-config retention.ms=1000,segment.ms=2000"), addConfig);
const deleteConfig = cli({ tool: "kafka-configs", configsAction: "delete", entityConfigs: "retention.ms=1000\nsegment.ms=2000" });
check("--delete-config takes names only", deleteConfig.includes("--delete-config retention.ms,segment.ms"), deleteConfig);
check("and never a value", !deleteConfig.includes("--delete-config retention.ms=1000"));

// ---------------------------------------------------------------------------
// 3. Shell quoting, because this gets pasted into a shell
// ---------------------------------------------------------------------------

same("an ordinary topic name is left bare", shQuote("orders"), "orders");
same("a dotted name is left bare", shQuote("orders.v2_a-b"), "orders.v2_a-b");
same("an empty value is still an argument", shQuote(""), "''");
same("a space is quoted", shQuote("two words"), "'two words'");
same("a semicolon is quoted", shQuote("a;rm -rf /"), "'a;rm -rf /'");
same("a dollar is quoted", shQuote("$(id)"), "'$(id)'");
same("an embedded quote survives", shQuote("it's"), "'it'\\''s'");
check("and a hostile topic name reaches the command quoted", cli({ topic: "a; rm -rf /" }).includes("'a; rm -rf /'"), cli({ topic: "a; rm -rf /" }));

// ---------------------------------------------------------------------------
// 4. The self check
// ---------------------------------------------------------------------------

const good = checkCliCommand(BASE, cli({}));
same("a sound command has no problems", good.findings, 0, );
check("and is ok", good.ok);

// Through the real topic name validator, so this agrees with the topic name
// tool on the same site rather than having its own opinion.
const badName = { ...BASE, topic: "orders/v2" };
const badCheck = checkCliCommand(badName, generateCliCommand(badName));
check("a topic name the broker refuses is caught", !badCheck.ok, badCheck.problems.join("; "));
check("and the reason comes from the validator", badCheck.problems[0].includes("slash") || badCheck.problems[0].includes("/"), badCheck.problems[0]);

const noTopic = { ...BASE, topic: "" };
check("a missing topic is caught", !checkCliCommand(noTopic, generateCliCommand(noTopic)).ok);
const listNeedsNothing = { ...BASE, kcatMode: "list" as const, topic: "" };
check("and -L does not need one", checkCliCommand(listNeedsNothing, generateCliCommand(listNeedsNothing)).ok);

const noGroup = { ...BASE, tool: "kafka-consumer-groups" as const, group: "" };
check("a missing group id is caught", !checkCliCommand(noGroup, generateCliCommand(noGroup)).ok);
const emptyAlter = { ...BASE, tool: "kafka-configs" as const, configsAction: "add" as const, entityConfigs: "" };
check("an alter with no configs is caught", !checkCliCommand(emptyAlter, generateCliCommand(emptyAlter)).ok);

// Every combination the form can produce, which is what a fuzz over the schema
// would do and is cheap enough to do exhaustively here.
let sound = 0;
let combinations = 0;
const ACTIONS: Array<Partial<CliSpec>> = [
  { tool: "kcat", kcatMode: "consume" },
  { tool: "kcat", kcatMode: "produce" },
  { tool: "kcat", kcatMode: "list" },
  { tool: "kcat", kcatMode: "query" },
  { tool: "kafka-topics", topicsAction: "create" },
  { tool: "kafka-topics", topicsAction: "describe" },
  { tool: "kafka-topics", topicsAction: "list" },
  { tool: "kafka-topics", topicsAction: "alter" },
  { tool: "kafka-topics", topicsAction: "delete" },
  { tool: "kafka-consumer-groups", groupsAction: "describe" },
  { tool: "kafka-consumer-groups", groupsAction: "list" },
  { tool: "kafka-consumer-groups", groupsAction: "reset-offsets" },
  { tool: "kafka-consumer-groups", groupsAction: "delete" },
  { tool: "kafka-configs", configsAction: "describe" },
  { tool: "kafka-configs", configsAction: "add" },
  { tool: "kafka-configs", configsAction: "delete" },
];
for (const action of ACTIONS) {
  for (const security of PROTOCOLS) {
    for (const mechanism of MECHANISMS) {
      combinations += 1;
      const spec: CliSpec = { ...BASE, ...action, security, mechanism };
      const output = generateCliCommand(spec);
      const result = checkCliCommand(spec, output);
      const notes = cliNotes(spec);
      if (result.ok && output.trim() !== "" && notes.length > 0) sound += 1;
      else failures.push(`${spec.tool} ${security} ${mechanism}: ${result.problems.join("; ") || "empty output or no notes"}`);
    }
  }
}
same("every combination the form can produce is a sound command", sound, combinations);

// ---------------------------------------------------------------------------
// 5. Notes fire on the cases they are about
// ---------------------------------------------------------------------------

const noteText = (overrides: Partial<CliSpec>) => cliNotes({ ...BASE, ...overrides }).join("\n");
check("kcat's partitioner difference is always stated", noteText({}).includes("murmur2"));
check("no -e is called out as a hang", noteText({ kcatExit: false }).includes("hang"));
check("an unlimited consume is called out", noteText({ count: 0 }).includes("whole topic"));
check("--alter --partitions warns about key mapping", noteText({ tool: "kafka-topics", topicsAction: "alter" }).includes("ordering per key"));
check("a reset warns about active members", noteText({ tool: "kafka-consumer-groups", groupsAction: "reset-offsets" }).includes("no active members"));
check("--to-datetime warns about the time zone", noteText({ tool: "kafka-consumer-groups", groupsAction: "reset-offsets", resetTo: "to-datetime" }).includes("local time zone"));
check("--add-config warns that a list is replaced", noteText({ tool: "kafka-configs", configsAction: "add" }).includes("replaces the whole value"));
check("the config-flag difference is stated whenever security is on", noteText({ tool: "kafka-topics" }).includes("--consumer.config"));
same("the form has a section per tool plus topic and security", CLI_SECTIONS.length, 7);

// ---------------------------------------------------------------------------
// 6. The JAAS generator
// ---------------------------------------------------------------------------

const JAAS_BASE: JaasSpec = {
  mechanism: "SCRAM-SHA-512",
  target: "client-properties",
  username: "orders-app",
  secretPath: "/mnt/secrets/kafka.properties",
  principal: "orders-app@EXAMPLE.COM",
  keytabPath: "/etc/security/keytabs/app.keytab",
  serviceName: "kafka",
  iterations: 8192,
  includeCommands: true,
};

const jaas = (overrides: Partial<JaasSpec> = {}): string => generateJaasConfig({ ...JAAS_BASE, ...overrides });

check("the inline form ends with the mandatory semicolon", jaasInline(JAAS_BASE).endsWith(";"));
check("and names the login module", jaasInline(JAAS_BASE).includes("ScramLoginModule"));
check("the password is a provider reference", jaasInline(JAAS_BASE).includes("${file:/mnt/secrets/kafka.properties:password}"));
check("the username is printed, because it is not a credential", jaasInline(JAAS_BASE).includes('username="orders-app"'));

same("GSSAPI takes a keytab and no password", jaasOptions({ ...JAAS_BASE, mechanism: "GSSAPI" }).some(([key]) => key === "password"), false);
check("and does carry the principal", jaasOptions({ ...JAAS_BASE, mechanism: "GSSAPI" }).some(([key]) => key === "principal"));
same("OAUTHBEARER takes no options on the module at all", jaasOptions({ ...JAAS_BASE, mechanism: "OAUTHBEARER" }).length, 0);
check("so its module entry is bare", jaasInline({ ...JAAS_BASE, mechanism: "OAUTHBEARER" }).endsWith("required;"));

check("the properties target emits config.providers", jaas().includes("config.providers.file.class"));
check("without which the reference is a literal, and it says so", jaas().includes("literal string becomes the password"));
check("the JAAS file target uses a KafkaClient stanza", jaas({ target: "jaas-file" }).includes("KafkaClient {"));
check("and closes both the entry and the stanza", jaas({ target: "jaas-file" }).includes("  ;\n};"));
check("the broker target uses KafkaServer", jaas({ target: "broker-jaas" }).includes("KafkaServer {"));
check("and carries the ZooKeeper Client stanza with its version caveat", jaas({ target: "broker-jaas" }).includes("Client {") && jaas({ target: "broker-jaas" }).includes("4.0"));
check("PLAIN on a broker shows the inline user list", jaas({ target: "broker-jaas", mechanism: "PLAIN" }).includes("user_orders-app="));

// 0400 in a Kubernetes manifest is decimal 620, which is a secret readable by
// the group. The generator emits 256 and the note says why.
check("the Kubernetes target emits defaultMode as a decimal", jaas({ target: "kubernetes" }).includes("defaultMode: 256"));
check("and never 0400", !jaas({ target: "kubernetes" }).includes("defaultMode: 0400"));
check("with a note explaining the trap", jaasNotes({ ...JAAS_BASE, target: "kubernetes" }).join("\n").includes("620"));

check("SCRAM emits the credential creation command", jaas().includes("--add-config 'SCRAM-SHA-512=[iterations=8192"));
check("iterations below the broker minimum are raised to it", jaas({ iterations: 100 }).includes("iterations=4096"));
check("and the commands can be turned off", !jaas({ includeCommands: false }).includes("kafka-configs.sh"));

same("the form has two sections", JAAS_SECTIONS.length, 2);
check("and no field is called password", !JSON.stringify(JAAS_SECTIONS).toLowerCase().includes('"label":"password"'));

// ---------------------------------------------------------------------------
// 7. No literal credential, searched across the whole output
// ---------------------------------------------------------------------------

// Placeholders that are deliberately not credentials. Anything else on the
// right of a password assignment is a leak, and the search is over the whole
// rendered document rather than the fields a password was expected in: an
// earlier tool on this site leaked precisely because it checked by key name.
const PLACEHOLDER = /^(\$\{file:[^}]*\}|REPLACE_AT_DEPLOY|<password>|%s|\$KAFKA_PASSWORD|\$KAFKA_CLIENT_SECRET)$/;

const leaks = (output: string): string[] => {
  const found: string[] = [];
  // The value stops at a backslash or a quote as well as at whitespace, or the
  // `printf 'username=%s\npassword=%s\n'` line in the notes captures `%s\n'`
  // and reads as a leak. Getting that wrong the other way, by widening the
  // placeholder list instead, would have let a real value through.
  for (const match of output.matchAll(/(?:password|secret)\s*=\s*"?([^"'\s,\]\\]*)"?/gi)) {
    const value = match[1];
    if (value === "" || PLACEHOLDER.test(value)) continue;
    found.push(match[0]);
  }
  return found;
};

let jaasClean = 0;
let jaasAttempts = 0;
for (const mechanism of MECHANISMS as SaslMechanism[]) {
  for (const target of ["client-properties", "jaas-file", "broker-jaas", "kubernetes"] as JaasTarget[]) {
    for (const includeCommands of [true, false]) {
      jaasAttempts += 1;
      const spec: JaasSpec = { ...JAAS_BASE, mechanism, target, includeCommands };
      const output = [generateJaasConfig(spec), ...jaasNotes(spec)].join("\n");
      const found = leaks(output);
      if (found.length === 0) jaasClean += 1;
      else failures.push(`a literal credential reached the JAAS output for ${mechanism} ${target}: ${found.join(", ")}`);
    }
  }
}
same("no JAAS output carries a literal credential", jaasClean, jaasAttempts);

let cliClean = 0;
let cliAttempts = 0;
for (const action of ACTIONS) {
  for (const security of PROTOCOLS) {
    for (const mechanism of MECHANISMS) {
      cliAttempts += 1;
      const spec: CliSpec = { ...BASE, ...action, security, mechanism };
      const output = [generateCliCommand(spec), ...cliNotes(spec)].join("\n");
      const found = leaks(output);
      if (found.length === 0) cliClean += 1;
      else failures.push(`a literal credential reached a command for ${spec.tool} ${security} ${mechanism}: ${found.join(", ")}`);
    }
  }
}
same("no command carries a literal credential", cliClean, cliAttempts);

// ---------------------------------------------------------------------------
// 8. The JAAS self check, on every combination the form can produce
// ---------------------------------------------------------------------------

// This is what caught the self check itself being wrong: the first version
// assembled a three-line document by hand and left out config.providers, so the
// JAAS analyzer reported a critical on output that was actually correct.
let selfChecks = 0;
let selfAttempts = 0;
for (const mechanism of MECHANISMS as SaslMechanism[]) {
  for (const target of ["client-properties", "jaas-file", "broker-jaas", "kubernetes"] as JaasTarget[]) {
    selfAttempts += 1;
    const result = checkJaasOutput({ ...JAAS_BASE, mechanism, target });
    if (result.serious === 0) selfChecks += 1;
    else failures.push(`the JAAS self check reported ${result.serious} serious for ${mechanism} ${target}: ${result.ids.join(", ")}`);
  }
}
same("the JAAS self check is clean on every combination", selfChecks, selfAttempts);

// And the analyzer really does read what the generator emits, rather than the
// self check quietly passing on an empty document.
const analysed = analyzeKafkaJaas(jaas({ includeCommands: false }));
check("our own JAAS decoder reads the generated properties file", analysed.verdict.ok, analysed.verdict.title);
check("and never prints the password back", !JSON.stringify(analysed).includes("hunter2"));

// ---------------------------------------------------------------------------
// 9. Hostile input
// ---------------------------------------------------------------------------

const HOSTILE = ["", "   ", "a".repeat(300), "a\nb", "a\u0000b", "--flag", "$(id)", "'", '"', "../../etc/passwd"];
let survived = 0;
for (const value of HOSTILE) {
  try {
    const spec: CliSpec = { ...BASE, topic: value, group: value, bootstrap: value, entityName: value, username: value };
    const output = generateCliCommand(spec);
    checkCliCommand(spec, output);
    cliNotes(spec);
    const jaasSpec: JaasSpec = { ...JAAS_BASE, username: value, secretPath: value, principal: value, keytabPath: value };
    generateJaasConfig(jaasSpec);
    jaasNotes(jaasSpec);
    checkJaasOutput(jaasSpec);
    survived += 1;
  } catch (error) {
    failures.push(`hostile input threw: ${JSON.stringify(value.slice(0, 20))}\n       ${String(error)}`);
  }
}
same("every hostile value returns rather than throwing", survived, HOSTILE.length);

// A newline in a field must never split a property or a command. The generator
// collapses it at the boundary, so the emitted line count is a real assertion.
const newlineTopic = generateCliCommand({ ...BASE, topic: "orders\nrm -rf /" });
check("a newline in a topic name cannot inject a command", !/^rm -rf/m.test(newlineTopic), newlineTopic);
const newlineJaas = generateJaasConfig({ ...JAAS_BASE, username: "app\npassword=hunter2" });
check("a newline in a username cannot inject a property", !/^password=/m.test(newlineJaas), newlineJaas);

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} kafka cli and jaas checks passed`
    : `${pass}/${pass + failures.length} kafka cli and jaas checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
