// Harness for aws-misc.ts.
//
// The capacity arithmetic is asserted at the rounding boundaries rather than
// in the middle, because rounding is the whole point: 4 KB and 4.1 KB cost
// different amounts, and a tool that got that backwards would be worse than
// no tool. The profile analyzer reads a credentials file, so every assertion
// about it includes a leak check on a fragment of the secret as well as the
// whole value.

import { calculateDynamoCapacity, validateResourceName, analyzeAwsProfiles } from "./aws-misc";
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
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);

const surface = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.verdict.excerpt ?? "",
    r.formatted ?? "",
    r.formattedLabel ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.title, f.resource, f.detail, f.fix, f.evidence ?? ""]),
  ].join("\n");

// ---------------------------------------------------------------------------
// 1. DynamoDB capacity
// ---------------------------------------------------------------------------

const ddb = calculateDynamoCapacity;
const panel = (src: string): string => ddb(src).formatted ?? "";

ok("empty input is not an error", ddb("").findings.length === 0);
ok(
  "no item size is refused rather than guessed",
  ddb("reads per second: 100").verdict.title === "No item size given",
);

// Reads round UP to a whole 4 KB unit. These four cases pin the rounding.
ok("a 1 KB eventually consistent read costs 0.5 RCU", panel("item size: 1").includes("RCU per read         0.5"));
ok("a 4 KB eventually consistent read costs 0.5 RCU", panel("item size: 4").includes("RCU per read         0.5"));
ok("a 4.1 KB read rounds up to two units, so 1 RCU", panel("item size: 4.1").includes("RCU per read         1"));
ok("an 8 KB read costs 1 RCU eventually consistent", panel("item size: 8").includes("RCU per read         1"));
ok(
  "a 4 KB strongly consistent read costs a full RCU",
  panel("item size: 4\nstrongly consistent").includes("RCU per read         1"),
);
ok(
  "a 4 KB transactional read costs 2 RCU",
  panel("item size: 4\ntransactional").includes("RCU per read         2"),
);

// Writes round up to a whole 1 KB unit and consistency does not apply.
ok("a 1 KB write costs 1 WCU", panel("item size: 1").includes("WCU per write        1 "));
ok("a 1.1 KB write costs 2 WCU", panel("item size: 1.1").includes("WCU per write        2 "));
ok("a 6 KB write costs 6 WCU", panel("item size: 6").includes("WCU per write        6 "));
ok(
  "a 6 KB transactional write costs 12 WCU",
  panel("item size: 6\ntransactional").includes("WCU per write        12 "),
);

// Totals.
// A 6 KB item is two read units, halved for eventual consistency, so one RCU
// per read. The strongly consistent version of the same table is twice that.
ok(
  "100 eventually consistent reads of a 6 KB item is 100 RCU",
  panel("item size: 6\nreads per second: 100").includes("Provisioned RCU      100"),
);
ok(
  "the same reads strongly consistent are 200 RCU",
  panel("item size: 6\nreads per second: 100\nstrongly consistent").includes(
    "Provisioned RCU      200",
  ),
);
ok(
  "50 writes of a 6 KB item is 300 WCU",
  panel("item size: 6\nwrites per second: 50").includes("Provisioned WCU      300"),
);
// The index multiplier is the finding worth having.
ok(
  "50 writes with two indexes is 900 WCU, not 300",
  panel("item size: 6\nwrites per second: 50\nindexes: 2").includes("Provisioned WCU      900"),
);
// The per-write total in the panel counts the table itself as well as the
// indexes, so three indexes is four charges of 6 WCU.
ok(
  "the panel shows 24 WCU per write with three indexes",
  panel("item size: 6\nindexes: 3").includes("WCU per write, total 24"),
);
ok(
  "and 12 with one",
  panel("item size: 6\nindexes: 1").includes("WCU per write, total 12"),
);
{
  const r = ddb("item size: 6\nwrites per second: 10\nindexes: 3");
  fires("three indexes", r, "AWS_DDB_GSI_MULTIPLIES_WRITES");
  ok(
    "and the multiplied cost is in the title",
    (find(r, "AWS_DDB_GSI_MULTIPLIES_WRITES")?.title ?? "").includes("24 WCU, not 6"),
  );
  fires("and the back pressure note", r, "AWS_DDB_GSI_THROTTLE_BACK_PRESSURE");
}
silent("no indexes", ddb("item size: 6\nwrites per second: 10"), "AWS_DDB_GSI_MULTIPLIES_WRITES");
ok(
  "one index reads as singular",
  (find(ddb("item size: 6\nindexes: 1"), "AWS_DDB_GSI_MULTIPLIES_WRITES")?.detail ?? "").includes(
    "1 index ",
  ),
);

// Partition ceilings, which no amount of table capacity raises.
fires(
  "3001 RCU of traffic",
  ddb("item size: 4\nstrongly consistent\nreads per second: 3001"),
  "AWS_DDB_PARTITION_READ_CEILING",
);
silent(
  "3000 RCU exactly",
  ddb("item size: 4\nstrongly consistent\nreads per second: 3000"),
  "AWS_DDB_PARTITION_READ_CEILING",
);
fires(
  "1001 WCU of traffic",
  ddb("item size: 1\nwrites per second: 1001"),
  "AWS_DDB_PARTITION_WRITE_CEILING",
);
silent("1000 WCU exactly", ddb("item size: 1\nwrites per second: 1000"), "AWS_DDB_PARTITION_WRITE_CEILING");

// Rounding waste, item limit, and the rest.
fires("a 5 KB item", ddb("item size: 5"), "AWS_DDB_READ_ROUNDING");
silent("a 4 KB item, exactly on the boundary", ddb("item size: 4"), "AWS_DDB_READ_ROUNDING");
silent("a 2 KB item, under one whole unit", ddb("item size: 2"), "AWS_DDB_READ_ROUNDING");
ok(
  "the waste is stated in KB",
  (find(ddb("item size: 5"), "AWS_DDB_READ_ROUNDING")?.detail ?? "").includes("3 KB"),
);
fires("a 401 KB item", ddb("item size: 401"), "AWS_DDB_ITEM_OVER_MAXIMUM");
silent("a 400 KB item", ddb("item size: 400"), "AWS_DDB_ITEM_OVER_MAXIMUM");
fires("an eventually consistent table", ddb("item size: 1"), "AWS_DDB_EVENTUAL_IS_HALF_PRICE");
silent(
  "a strongly consistent one",
  ddb("item size: 1\nstrongly consistent"),
  "AWS_DDB_EVENTUAL_IS_HALF_PRICE",
);
silent("a transactional one", ddb("item size: 1\ntransactional"), "AWS_DDB_EVENTUAL_IS_HALF_PRICE");
fires("a transactional table", ddb("item size: 1\ntransactional"), "AWS_DDB_TRANSACTIONS_COST_DOUBLE");
fires("a workload that mentions Scan", ddb("item size: 1\nscan the table"), "AWS_DDB_SCAN_READS_EVERYTHING");
silent("one that does not", ddb("item size: 1"), "AWS_DDB_SCAN_READS_EVERYTHING");
ok(
  "the verdict says no prices are used",
  ddb("item size: 1").verdict.detail.includes("Nothing here uses a price"),
);

// ---------------------------------------------------------------------------
// 2. Resource names
// ---------------------------------------------------------------------------

const name = validateResourceName;

ok("empty input is not an error", name("").findings.length === 0);
ok("the empty state lists the types", name("").verdict.detail.includes("dynamodb"));
fires("a line with no type", name("my-bucket"), "AWS_NAME_UNKNOWN_TYPE");
fires("a type that is not supported", name("route53: my-zone"), "AWS_NAME_UNKNOWN_TYPE");

// S3, which has the most rules and the one that is legal and still wrong.
fires("an uppercase bucket name", name("s3: My-Bucket"), "AWS_NAME_S3_UPPERCASE");
ok(
  "and the fix gives the lowercased name",
  (find(name("s3: My-Bucket"), "AWS_NAME_S3_UPPERCASE")?.fix ?? "").includes("my-bucket"),
);
fires("an underscore", name("s3: my_bucket"), "AWS_NAME_S3_UNDERSCORE");
{
  const r = name("s3: my.bucket.name");
  fires("a dot", r, "AWS_NAME_S3_DOT_BREAKS_TLS");
  ok(
    "and it is a reliability finding, since the name is legal",
    find(r, "AWS_NAME_S3_DOT_BREAKS_TLS")?.lens === "reliability",
  );
  ok(
    "and the certificate is the reason given",
    (find(r, "AWS_NAME_S3_DOT_BREAKS_TLS")?.detail ?? "").includes("certificate"),
  );
}
fires("a name shaped like an IP", name("s3: 192.168.1.1"), "AWS_NAME_S3_LOOKS_LIKE_AN_IP");
fires("a trailing hyphen", name("s3: my-bucket-"), "AWS_NAME_S3_EDGE_HYPHEN");
fires("a leading hyphen", name("s3: -my-bucket"), "AWS_NAME_S3_EDGE_HYPHEN");
fires("the xn-- prefix", name("s3: xn--bucket"), "AWS_NAME_S3_RESERVED_PREFIX");
fires("the sthree- prefix", name("s3: sthree-bucket"), "AWS_NAME_S3_RESERVED_PREFIX");
fires("the -s3alias suffix", name("s3: my-bucket-s3alias"), "AWS_NAME_S3_RESERVED_SUFFIX");
fires("a two character name", name("s3: ab"), "AWS_NAME_LENGTH");
fires("a 64 character name", name(`s3: ${"a".repeat(64)}`), "AWS_NAME_LENGTH");
silent("a 63 character name", name(`s3: ${"a".repeat(63)}`), "AWS_NAME_LENGTH");
silent("a three character name", name("s3: abc"), "AWS_NAME_LENGTH");
{
  const r = name("s3: my-application-logs-111122223333");
  ok("a valid bucket name passes", r.verdict.ok);
  fires("and is told the namespace is global", r, "AWS_NAME_S3_GLOBAL_NAMESPACE");
}
silent(
  "an invalid name is not also told about the global namespace",
  name("s3: My_Bucket"),
  "AWS_NAME_S3_GLOBAL_NAMESPACE",
);

// The other services.
fires("a 65 character Lambda name", name(`lambda: ${"a".repeat(65)}`), "AWS_NAME_LENGTH");
silent("a 64 character Lambda name", name(`lambda: ${"a".repeat(64)}`), "AWS_NAME_LENGTH");
silent("an underscore is fine in Lambda", name("lambda: my_function"), "AWS_NAME_LAMBDA_ILLEGAL_CHARACTER");
fires("a dot is not", name("lambda: my.function"), "AWS_NAME_LAMBDA_ILLEGAL_CHARACTER");
silent("uppercase is fine in DynamoDB", name("dynamodb: MyTable"), "AWS_NAME_DDB_ILLEGAL_CHARACTER");
fires("a slash in an IAM role name", name("iam: team/deployer"), "AWS_NAME_IAM_PATH_IN_NAME");
silent("a plain IAM role name", name("iam: DeployerRole"), "AWS_NAME_IAM_PATH_IN_NAME");
silent("an at sign is fine in IAM", name("iam: alice@example.com"), "AWS_NAME_IAM_ILLEGAL_CHARACTER");
fires("uppercase in ECR", name("ecr: MyApp"), "AWS_NAME_ECR_ILLEGAL");
silent("a slash in ECR is a namespace", name("ecr: team/my-app"), "AWS_NAME_ECR_ILLEGAL");
fires("a double separator in ECR", name("ecr: my--app"), "AWS_NAME_ECR_ILLEGAL");
silent("a .fifo suffix on an SQS queue", name("sqs: orders.fifo"), "AWS_NAME_SQS_ILLEGAL_CHARACTER");
fires("a dot elsewhere in an SQS name", name("sqs: orders.v2"), "AWS_NAME_SQS_ILLEGAL_CHARACTER");
fires("an underscore in a stack name", name("cloudformation: my_stack"), "AWS_NAME_CFN_ILLEGAL");
fires("a stack name starting with a digit", name("cloudformation: 1stack"), "AWS_NAME_CFN_ILLEGAL");
silent("a normal stack name", name("cloudformation: my-stack"), "AWS_NAME_CFN_ILLEGAL");

// Several lines at once, with the line numbers attributed.
{
  const r = name("s3: good-bucket-name\ns3: Bad_Bucket");
  ok("two names are counted", r.verdict.title.startsWith("2 names"));
  ok(
    "and the failing one is attributed to line 2",
    find(r, "AWS_NAME_S3_UPPERCASE")?.line === 2,
  );
  ok("the panel marks each", (r.formatted ?? "").includes("ok  s3: good-bucket-name"));
  ok("and the bad one", (r.formatted ?? "").includes("no  s3: Bad_Bucket"));
}
ok("one name reads as singular", name("s3: abc-def").verdict.title.startsWith("1 name checked"));
ok(
  "comments are skipped",
  name("# a comment\ns3: abc-def").verdict.title.startsWith("1 name checked"),
);
ok(
  "the verdict says availability is not checked",
  name("s3: abc-def").verdict.detail.includes("already taken"),
);

// ---------------------------------------------------------------------------
// 3. AWS CLI profiles
// ---------------------------------------------------------------------------

const profiles = analyzeAwsProfiles;
const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

ok("empty input is not an error", profiles("").findings.length === 0);
ok("something that is not ini is reported", profiles("hello there").verdict.title === "No sections found");

// The rule that must never break.
{
  const r = profiles(
    `[default]\naws_access_key_id = AKIAIOSFODNN7EXAMPLE\naws_secret_access_key = ${SECRET}\n`,
  );
  const out = surface(r);
  ok("the secret is not echoed", !out.includes(SECRET));
  ok("nor a fragment of it, which an excerpt would leak", !out.includes("bPxRfiCY"));
  ok("but the key name is shown", out.includes("aws_secret_access_key"));
  ok("with its length", out.includes("40 chars"));
  ok("and the access key id, which is not secret, is shown", out.includes("AKIAIOSFODNN7EXAMPLE"));
  fires("a permanent key on disk", r, "AWS_PROFILE_LONG_LIVED_KEY");
}
ok(
  "a session token is withheld too",
  !surface(
    profiles(`[default]\naws_access_key_id = ASIAX\naws_secret_access_key = a\naws_session_token = ${SECRET}\n`),
  ).includes("bPxRfiCY"),
);
silent(
  "a temporary key is not called permanent",
  profiles(`[default]\naws_access_key_id = ASIAIOSFODNN7EXAMPLE\naws_secret_access_key = ${SECRET}\n`),
  "AWS_PROFILE_LONG_LIVED_KEY",
);

// The prefix rule, which is opposite between the two files.
{
  const credentials = profiles(
    `[profile dev]\naws_access_key_id = AKIAX\naws_secret_access_key = shhh\n`,
  );
  fires("a profile prefix in a credentials file", credentials, "AWS_PROFILE_PREFIX_IN_CREDENTIALS");
  ok("and the file is identified as credentials", credentials.verdict.detail.includes("credentials file"));
}
{
  const config = profiles(`[dev]\nregion = eu-west-1\n`);
  fires("a missing prefix in a config file", config, "AWS_PROFILE_MISSING_PREFIX_IN_CONFIG");
  ok("and the file is identified as config", config.verdict.detail.includes("config file"));
}
silent("[default] needs no prefix", profiles(`[default]\nregion = eu-west-1\n`), "AWS_PROFILE_MISSING_PREFIX_IN_CONFIG");
silent(
  "a correctly prefixed config section",
  profiles(`[profile dev]\nregion = eu-west-1\n`),
  "AWS_PROFILE_MISSING_PREFIX_IN_CONFIG",
);
silent(
  "a bare name in a credentials file is correct",
  profiles(`[dev]\naws_access_key_id = AKIAX\naws_secret_access_key = shhh\n`),
  "AWS_PROFILE_PREFIX_IN_CREDENTIALS",
);
// An sso-session block is not a profile and has neither rule applied to it.
silent(
  "an sso-session block",
  profiles(`[sso-session corp]\nsso_start_url = https://example.awsapps.com/start\nsso_region = eu-west-1\n`),
  "AWS_PROFILE_MISSING_PREFIX_IN_CONFIG",
);

// Role chains.
fires(
  "source_profile and credential_source together",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\nsource_profile = default\ncredential_source = Ec2InstanceMetadata\n`,
  ),
  "AWS_PROFILE_TWO_CREDENTIAL_SOURCES",
);
fires(
  "role_arn with neither",
  profiles(`[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\n`),
  "AWS_PROFILE_ROLE_WITHOUT_SOURCE",
);
silent(
  "role_arn with source_profile",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\nsource_profile = default\n`,
  ),
  "AWS_PROFILE_ROLE_WITHOUT_SOURCE",
);
silent(
  "role_arn with credential_source",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\ncredential_source = Ec2InstanceMetadata\n`,
  ),
  "AWS_PROFILE_ROLE_WITHOUT_SOURCE",
);
fires(
  "a profile sourcing itself",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\nsource_profile = dev\n`,
  ),
  "AWS_PROFILE_SELF_REFERENCE",
);
silent(
  "a profile sourcing another",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\nsource_profile = default\n`,
  ),
  "AWS_PROFILE_SELF_REFERENCE",
);
fires(
  "a role profile with no mfa_serial",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\nsource_profile = default\n`,
  ),
  "AWS_PROFILE_NO_MFA_ON_ROLE",
);
silent(
  "one with mfa_serial",
  profiles(
    `[profile dev]\nregion = eu-west-1\nrole_arn = arn:aws:iam::111122223333:role/D\nsource_profile = default\nmfa_serial = arn:aws:iam::111122223333:mfa/alice\n`,
  ),
  "AWS_PROFILE_NO_MFA_ON_ROLE",
);
silent(
  "a profile with no role at all",
  profiles(`[profile dev]\nregion = eu-west-1\n`),
  "AWS_PROFILE_NO_MFA_ON_ROLE",
);

// Duplicates and regions.
fires(
  "a profile defined twice",
  profiles(`[profile dev]\nregion = eu-west-1\n[profile dev]\nregion = us-east-1\n`),
  "AWS_PROFILE_DUPLICATE",
);
silent(
  "two different profiles",
  profiles(`[profile dev]\nregion = eu-west-1\n[profile prod]\nregion = us-east-1\n`),
  "AWS_PROFILE_DUPLICATE",
);
fires("a config profile with no region", profiles(`[profile dev]\noutput = json\n`), "AWS_PROFILE_NO_REGION");
silent("one with a region", profiles(`[profile dev]\nregion = eu-west-1\n`), "AWS_PROFILE_NO_REGION");
silent(
  "a credentials section, where region does not belong",
  profiles(`[dev]\naws_access_key_id = AKIAX\naws_secret_access_key = shhh\n`),
  "AWS_PROFILE_NO_REGION",
);

// The note that always applies.
fires("any file", profiles(`[profile dev]\nregion = eu-west-1\n`), "AWS_PROFILE_ENVIRONMENT_WINS");
ok(
  "profiles are counted",
  profiles(`[profile dev]\nregion = eu-west-1\n[profile prod]\nregion = us-east-1\n`).verdict.title.startsWith(
    "2 profiles",
  ),
);
ok("one profile reads as singular", profiles(`[profile dev]\nregion = eu-west-1\n`).verdict.title.startsWith("1 profile read"));
ok(
  "comments are skipped",
  profiles(`# a comment\n; another\n[profile dev]\nregion = eu-west-1\n`).verdict.title.startsWith(
    "1 profile",
  ),
);
// A comment INSIDE a section is the one that matters: parsed as a key, a
// commented-out region line would silence the missing-region finding.
fires(
  "a commented-out region is still a missing region",
  profiles(`[profile dev]\n# region = eu-west-1\noutput = json\n`),
  "AWS_PROFILE_NO_REGION",
);
ok(
  "and the comment is not rendered as a key",
  !(profiles(`[profile dev]\n; role_arn = arn:aws:iam::1:role/X\nregion = eu-west-1\n`).formatted ?? "").includes(
    "role_arn",
  ),
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} aws misc checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${checks}/${checks} aws misc checks passed`);
