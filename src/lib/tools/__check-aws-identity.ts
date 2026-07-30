// Harness for aws-identity.ts.
//
// The four claims that carry these pages:
//
//   1. An account-root principal in a trust policy delegates to the WHOLE
//      account, not to the root user. Saying either of the other things would
//      be confidently wrong in a security review.
//   2. AKIA is permanent and ASIA expires. Inverting that pair would make the
//      page tell people to relax about the dangerous one.
//   3. Role CHAINING caps at one hour regardless of MaxSessionDuration, and
//      STS silently ignores a longer request rather than failing.
//   4. A KMS key policy is the ROOT of authority: with no IAM delegation and
//      no administrator, the key is permanently unmanageable.

import {
  analyzeTrustPolicy,
  identifyAccessKey,
  buildAssumeRole,
  analyzeKmsKeyPolicy,
} from "./aws-identity";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));
const out = (r: AnalysisResult) => r.formatted ?? "";
const policy = (statements: unknown[]) =>
  JSON.stringify({ Version: "2012-10-17", Statement: statements });

// ===========================================================================
// 1. Trust policy
// ===========================================================================

ok("empty is not ok", !analyzeTrustPolicy("").verdict.ok);
ok("empty has no findings", analyzeTrustPolicy("").findings.length === 0);
ok("bad JSON is reported", analyzeTrustPolicy("{oops").verdict.title === "Not valid JSON");
ok(
  "no statements is reported",
  analyzeTrustPolicy('{"Version":"2012-10-17"}').verdict.title === "No statements found",
);

const namedRole = analyzeTrustPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { AWS: "arn:aws:iam::111122223333:role/Deployer" },
      Action: "sts:AssumeRole",
      Condition: { StringEquals: { "sts:ExternalId": "abc123" } },
    },
  ]),
);
ok("a named role with an external id is ok", namedRole.verdict.ok);
silent("a named role", namedRole, "AWS_TRUST_WILDCARD_PRINCIPAL");
silent("a named role", namedRole, "AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT");
silent("with an external id", namedRole, "AWS_TRUST_NO_EXTERNAL_ID");
fires("any trust policy", namedRole, "AWS_TRUST_BOTH_SIDES_MUST_ALLOW");
ok(
  "it says both sides must allow",
  find(namedRole, "AWS_TRUST_BOTH_SIDES_MUST_ALLOW")?.detail.includes("which side refused") === true,
);
ok("the statement is rendered", out(namedRole).includes("sts:AssumeRole"));

// --- the account-root misreading ------------------------------------------

const accountRoot = analyzeTrustPolicy(
  policy([
    { Effect: "Allow", Principal: { AWS: "arn:aws:iam::111122223333:root" }, Action: "sts:AssumeRole" },
  ]),
);
fires("an account root principal", accountRoot, "AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT");
ok("it is high", find(accountRoot, "AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT")?.severity === "high");
ok("it is not ok", !accountRoot.verdict.ok);
ok(
  "it says this is NOT the root user",
  find(accountRoot, "AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT")?.detail.includes("does not mean the root user") === true,
);
ok(
  "it says trust is delegated to that account",
  find(accountRoot, "AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT")?.detail.includes("decide for itself") === true,
);

// --- the wildcard, with and without conditions ---------------------------

const wildcard = analyzeTrustPolicy(
  policy([{ Effect: "Allow", Principal: "*", Action: "sts:AssumeRole" }]),
);
fires("a wildcard principal", wildcard, "AWS_TRUST_WILDCARD_PRINCIPAL");
ok("it is critical with no condition", find(wildcard, "AWS_TRUST_WILDCARD_PRINCIPAL")?.severity === "critical");
ok(
  "it says role ARNs are guessable",
  find(wildcard, "AWS_TRUST_WILDCARD_PRINCIPAL")?.detail.includes("guessable") === true,
);
const wildcardGuarded = analyzeTrustPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { AWS: "*" },
      Action: "sts:AssumeRole",
      Condition: { StringEquals: { "aws:PrincipalOrgID": "o-abc" } },
    },
  ]),
);
ok(
  "with a condition it is high rather than critical",
  find(wildcardGuarded, "AWS_TRUST_WILDCARD_PRINCIPAL")?.severity === "high",
);

// --- OIDC, where the subject condition is the whole thing ----------------

const oidcNoSub = analyzeTrustPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { Federated: "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" },
      Action: "sts:AssumeRoleWithWebIdentity",
      Condition: { StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" } },
    },
  ]),
);
fires("OIDC with no subject condition", oidcNoSub, "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION");
ok("it is critical", find(oidcNoSub, "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION")?.severity === "critical");
ok(
  "it says every repository on GitHub",
  find(oidcNoSub, "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION")?.detail.includes("every repository on GitHub") === true,
);
ok(
  "it says aud alone is not enough",
  find(oidcNoSub, "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION")?.detail.includes("aud is the same value for everybody") === true,
);

const oidcNoAud = analyzeTrustPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { Federated: "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" },
      Action: "sts:AssumeRoleWithWebIdentity",
      Condition: { StringLike: { "token.actions.githubusercontent.com:sub": "repo:acme/app:*" } },
    },
  ]),
);
fires("OIDC with no audience", oidcNoAud, "AWS_TRUST_OIDC_NO_AUDIENCE");
silent("OIDC with a subject", oidcNoAud, "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION");
// Both present: neither should fire.
const oidcBoth = analyzeTrustPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { Federated: "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" },
      Action: "sts:AssumeRoleWithWebIdentity",
      Condition: {
        StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
        StringLike: { "token.actions.githubusercontent.com:sub": "repo:acme/app:*" },
      },
    },
  ]),
);
silent("OIDC done properly", oidcBoth, "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION");
silent("OIDC done properly", oidcBoth, "AWS_TRUST_OIDC_NO_AUDIENCE");

// The wrong assume action for a federated principal.
const wrongAction = analyzeTrustPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { Federated: "arn:aws:iam::111122223333:oidc-provider/example.com" },
      Action: "sts:AssumeRole",
      Condition: { StringLike: { "example.com:sub": "x" }, StringEquals: { "example.com:aud": "y" } },
    },
  ]),
);
fires("sts:AssumeRole with a federated principal", wrongAction, "AWS_TRUST_WRONG_ASSUME_ACTION");
ok(
  "it names the right action",
  find(wrongAction, "AWS_TRUST_WRONG_ASSUME_ACTION")?.fix.includes("AssumeRoleWithWebIdentity") === true,
);
silent("a plain AWS principal", accountRoot, "AWS_TRUST_WRONG_ASSUME_ACTION");

// --- the confused deputy guard -------------------------------------------

const service = analyzeTrustPolicy(
  policy([{ Effect: "Allow", Principal: { Service: "s3.amazonaws.com" }, Action: "sts:AssumeRole" }]),
);
fires("a service principal with no source guard", service, "AWS_TRUST_CONFUSED_DEPUTY");
ok("it is high", find(service, "AWS_TRUST_CONFUSED_DEPUTY")?.severity === "high");
ok(
  "it says the principal is shared by every customer",
  find(service, "AWS_TRUST_CONFUSED_DEPUTY")?.detail.includes("every customer of that service") === true,
);
silent(
  "a service principal with SourceAccount",
  analyzeTrustPolicy(
    policy([
      {
        Effect: "Allow",
        Principal: { Service: "s3.amazonaws.com" },
        Action: "sts:AssumeRole",
        Condition: { StringEquals: { "aws:SourceAccount": "111122223333" } },
      },
    ]),
  ),
  "AWS_TRUST_CONFUSED_DEPUTY",
);
// A service NOT on the list must not be flagged.
silent(
  "an unlisted service principal",
  analyzeTrustPolicy(
    policy([{ Effect: "Allow", Principal: { Service: "ec2.amazonaws.com" }, Action: "sts:AssumeRole" }]),
  ),
  "AWS_TRUST_CONFUSED_DEPUTY",
);

const withResource = analyzeTrustPolicy(
  policy([
    { Effect: "Allow", Principal: { Service: "ec2.amazonaws.com" }, Action: "sts:AssumeRole", Resource: "*" },
  ]),
);
fires("a Resource element", withResource, "AWS_TRUST_HAS_RESOURCE");
ok(
  "it says the resource is the role itself",
  find(withResource, "AWS_TRUST_HAS_RESOURCE")?.detail.includes("the role itself") === true,
);

const thirdParty = analyzeTrustPolicy(
  policy([
    { Effect: "Allow", Principal: { AWS: "arn:aws:iam::999988887777:role/Vendor" }, Action: "sts:AssumeRole" },
  ]),
);
fires("another account with no external id", thirdParty, "AWS_TRUST_NO_EXTERNAL_ID");
ok(
  "it explains what an external id is not",
  find(thirdParty, "AWS_TRUST_NO_EXTERNAL_ID")?.detail.includes("not authentication") === true,
);

// A Deny statement must not be read as a grant.
silent(
  "a Deny with a wildcard principal",
  analyzeTrustPolicy(policy([{ Effect: "Deny", Principal: "*", Action: "sts:AssumeRole" }])),
  "AWS_TRUST_WILDCARD_PRINCIPAL",
);

// ===========================================================================
// 2. Access key id
// ===========================================================================

ok("empty is not ok", !identifyAccessKey("").verdict.ok);
ok(
  "no id is reported",
  identifyAccessKey("hello there").verdict.title === "No access key id found",
);

const akia = identifyAccessKey("AKIAIOSFODNN7EXAMPLE");
fires("an AKIA key", akia, "AWS_KEY_AKIA");
ok("it is high", find(akia, "AWS_KEY_AKIA")?.severity === "high");
ok("it is not ok", !akia.verdict.ok);
ok(
  "it says it does not expire",
  find(akia, "AWS_KEY_AKIA")?.detail.includes("does not expire") === true,
);
ok(
  "the title says long-lived",
  find(akia, "AWS_KEY_AKIA")?.title.includes("long-lived IAM user access key") === true,
);
ok(
  "the fix names the alternatives",
  find(akia, "AWS_KEY_AKIA")?.fix.includes("OIDC trust policy") === true,
);
fires("a long-lived key", akia, "AWS_KEY_TREAT_AS_LEAKED");
ok(
  "it says deactivate before deleting",
  find(akia, "AWS_KEY_TREAT_AS_LEAKED")?.fix.includes("Deactivating is instant") === true,
);

const asia = identifyAccessKey("ASIAIOSFODNN7EXAMPLE");
fires("an ASIA key", asia, "AWS_KEY_ASIA");
ok("it is only informational", find(asia, "AWS_KEY_ASIA")?.severity === "info");
ok("it is ok", asia.verdict.ok);
ok(
  "it says it needs the session token",
  find(asia, "AWS_KEY_ASIA")?.detail.includes("useless without the matching session token") === true,
);
ok(
  "the title says temporary",
  find(asia, "AWS_KEY_ASIA")?.title.includes("temporary credential from STS") === true,
);
silent("a temporary key", asia, "AWS_KEY_TREAT_AS_LEAKED");

const aroa = identifyAccessKey("AROAIOSFODNN7EXAMPLE");
fires("a role unique id", aroa, "AWS_KEY_AROA");
ok(
  "it says it is not a credential",
  find(aroa, "AWS_KEY_AROA")?.title.includes("not a credential") === true,
);
ok(
  "it explains aws:userid",
  find(aroa, "AWS_KEY_AROA")?.detail.includes("session-name") === true,
);
fires("an AIDA id", identifyAccessKey("AIDAIOSFODNN7EXAMPLE"), "AWS_KEY_AIDA");
fires("an unknown prefix", identifyAccessKey("ZZZZIOSFODNN7EXAMPLE"), "AWS_KEY_UNKNOWN_PREFIX");

fires("any id", asia, "AWS_KEY_ACCOUNT_ID_IS_DERIVABLE");
ok(
  "it says no API call is needed",
  find(asia, "AWS_KEY_ACCOUNT_ID_IS_DERIVABLE")?.detail.includes("without any API call") === true,
);
ok(
  "the note warns against pasting the secret",
  (asia.formattedNote ?? "").includes("Never paste the secret"),
);
ok("two ids are both read", identifyAccessKey("AKIAIOSFODNN7EXAMPLE\nASIAIOSFODNN7EXAMPLE").verdict.title === "2 identifiers");

// ===========================================================================
// 3. Assume role
// ===========================================================================

ok("empty is not ok", !buildAssumeRole("").verdict.ok);
ok(
  "no ARN is reported",
  buildAssumeRole("session: mine").verdict.title === "No role ARN found",
);

const basic = buildAssumeRole("arn:aws:iam::111122223333:role/Deployer\nsession: alice@example.com");
ok("the command is built", out(basic).includes("aws sts assume-role"));
ok("the ARN carries across", out(basic).includes("--role-arn arn:aws:iam::111122223333:role/Deployer"));
ok("the session name carries across", out(basic).includes("--role-session-name alice@example.com"));
ok("the default duration is an hour", out(basic).includes("--duration-seconds 3600"));
ok("a profile form is offered", out(basic).includes("[profile target]"));
ok("the verdict names the role", basic.verdict.title === "3600 second session as Deployer");
silent("an hour", basic, "AWS_STS_DURATION_CAPPED_BY_ROLE");
silent("an hour", basic, "AWS_STS_CHAINING_CAPS_AT_ONE_HOUR");

fires("any build", basic, "AWS_STS_SESSION_NAME_IS_LOGGED");
ok(
  "it says the name is the only trace of who",
  find(basic, "AWS_STS_SESSION_NAME_IS_LOGGED")?.detail.includes("who the human or pipeline behind it was") === true,
);
fires("any build", basic, "AWS_STS_CREDENTIALS_ARE_NOT_REVOCABLE");
ok("it is high", find(basic, "AWS_STS_CREDENTIALS_ARE_NOT_REVOCABLE")?.severity === "high");
ok(
  "it says deleting the role does not help",
  find(basic, "AWS_STS_CREDENTIALS_ARE_NOT_REVOCABLE")?.detail.includes("Deleting the role") === true,
);
ok(
  "the fix names the token issue time condition",
  find(basic, "AWS_STS_CREDENTIALS_ARE_NOT_REVOCABLE")?.fix.includes("aws:TokenIssueTime") === true,
);

const long = buildAssumeRole("arn:aws:iam::111122223333:role/Deployer\nduration: 14400");
fires("more than an hour", long, "AWS_STS_DURATION_CAPPED_BY_ROLE");
ok(
  "the fix names MaxSessionDuration",
  find(long, "AWS_STS_DURATION_CAPPED_BY_ROLE")?.fix.includes("--max-session-duration") === true,
);
fires("more than an hour", long, "AWS_STS_CHAINING_CAPS_AT_ONE_HOUR");
ok(
  "it says STS ignores it silently when chaining",
  find(long, "AWS_STS_CHAINING_CAPS_AT_ONE_HOUR")?.detail.includes("silently ignores") === true,
);
ok("the duration carries into the profile", out(long).includes("duration_seconds = 14400"));

const external = buildAssumeRole("arn:aws:iam::999988887777:role/Vendor\nexternal-id: abc123");
ok("the external id carries across", out(external).includes("--external-id abc123"));
ok("and into the profile", out(external).includes("external_id = abc123"));
silent("with an external id", external, "AWS_STS_EXTERNAL_ID_MISSING");
fires(
  "a third-party role with none",
  buildAssumeRole("arn:aws:iam::999988887777:role/Vendor\n# third party integration"),
  "AWS_STS_EXTERNAL_ID_MISSING",
);

// ===========================================================================
// 4. KMS key policy
// ===========================================================================

ok("empty is not ok", !analyzeKmsKeyPolicy("").verdict.ok);
ok("bad JSON is reported", analyzeKmsKeyPolicy("{").verdict.title === "Not valid JSON");

const defaultish = analyzeKmsKeyPolicy(
  policy([
    {
      Sid: "Enable IAM User Permissions",
      Effect: "Allow",
      Principal: { AWS: "arn:aws:iam::111122223333:root" },
      Action: "kms:*",
      Resource: "*",
    },
  ]),
);
ok("the default shape is ok", defaultish.verdict.ok);
silent("the default shape", defaultish, "AWS_KMS_NO_IAM_ENABLEMENT");
silent("the default shape", defaultish, "AWS_KMS_NO_ADMINISTRATOR");
fires("any key policy", defaultish, "AWS_KMS_GRANTS_ARE_A_SECOND_PATH");
ok(
  "it says list-grants is the other half",
  find(defaultish, "AWS_KMS_GRANTS_ARE_A_SECOND_PATH")?.detail.includes("list-grants") === true,
);
fires("any key policy", defaultish, "AWS_KMS_DELETION_IS_A_WAITING_PERIOD");
ok(
  "it says the waiting period is the only undo",
  find(defaultish, "AWS_KMS_DELETION_IS_A_WAITING_PERIOD")?.detail.includes("unrecoverable by anyone") === true,
);

// --- the two ways to lock a key forever ----------------------------------

const noIam = analyzeKmsKeyPolicy(
  policy([
    {
      Sid: "AppOnly",
      Effect: "Allow",
      Principal: { AWS: "arn:aws:iam::111122223333:role/App" },
      Action: ["kms:Decrypt", "kms:PutKeyPolicy"],
      Resource: "*",
    },
  ]),
);
fires("no IAM delegation", noIam, "AWS_KMS_NO_IAM_ENABLEMENT");
ok("it is critical", find(noIam, "AWS_KMS_NO_IAM_ENABLEMENT")?.severity === "critical");
ok("it is not ok", !noIam.verdict.ok);
ok(
  "it says IAM alone cannot grant",
  find(noIam, "AWS_KMS_NO_IAM_ENABLEMENT")?.detail.includes("root of authority") === true,
);
// This one HAS an administrator, so that finding must not also fire.
silent("a policy with PutKeyPolicy", noIam, "AWS_KMS_NO_ADMINISTRATOR");

const noAdmin = analyzeKmsKeyPolicy(
  policy([
    {
      Sid: "AppOnly",
      Effect: "Allow",
      Principal: { AWS: "arn:aws:iam::111122223333:role/App" },
      Action: ["kms:Decrypt", "kms:Encrypt"],
      Resource: "*",
    },
  ]),
);
fires("no administrator", noAdmin, "AWS_KMS_NO_ADMINISTRATOR");
ok("it is critical", find(noAdmin, "AWS_KMS_NO_ADMINISTRATOR")?.severity === "critical");
ok(
  "it says AWS Support cannot help either",
  find(noAdmin, "AWS_KMS_NO_ADMINISTRATOR")?.detail.includes("AWS Support") === true,
);
ok(
  "it says the data becomes unrecoverable",
  find(noAdmin, "AWS_KMS_NO_ADMINISTRATOR")?.detail.includes("unrecoverable") === true,
);

// A root principal with a NARROW action does not delegate to IAM. Only the
// wildcard form does, which is why the default policy uses kms:*.
fires(
  "a root principal with a narrow action",
  analyzeKmsKeyPolicy(
    policy([
      {
        Effect: "Allow",
        Principal: { AWS: "arn:aws:iam::111122223333:root" },
        Action: ["kms:Decrypt", "kms:PutKeyPolicy"],
        Resource: "*",
      },
    ]),
  ),
  "AWS_KMS_NO_IAM_ENABLEMENT",
);

const kmsWildcard = analyzeKmsKeyPolicy(
  policy([
    { Effect: "Allow", Principal: "*", Action: "kms:Decrypt", Resource: "*" },
    {
      Effect: "Allow",
      Principal: { AWS: "arn:aws:iam::111122223333:root" },
      Action: "kms:*",
      Resource: "*",
    },
  ]),
);
fires("a wildcard principal", kmsWildcard, "AWS_KMS_WILDCARD_PRINCIPAL");
ok("it is critical", find(kmsWildcard, "AWS_KMS_WILDCARD_PRINCIPAL")?.severity === "critical");
ok(
  "it says a key policy grants directly",
  find(kmsWildcard, "AWS_KMS_WILDCARD_PRINCIPAL")?.detail.includes("no second gate") === true,
);
silent("with an IAM statement present", kmsWildcard, "AWS_KMS_NO_IAM_ENABLEMENT");

const viaService = analyzeKmsKeyPolicy(
  policy([
    {
      Effect: "Allow",
      Principal: { AWS: "arn:aws:iam::111122223333:root" },
      Action: "kms:*",
      Resource: "*",
      Condition: { StringEquals: { "kms:ViaService": "s3.eu-west-1.amazonaws.com" } },
    },
  ]),
);
fires("a ViaService condition", viaService, "AWS_KMS_VIA_SERVICE");
ok(
  "it notes the region is part of the value",
  find(viaService, "AWS_KMS_VIA_SERVICE")?.fix.includes("includes the region") === true,
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} aws identity checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
