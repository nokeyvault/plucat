// Four tools about who AWS thinks you are.
//
//   analyzeTrustPolicy    - the policy that decides who may assume a role. Its
//                           Principal is a different thing from a resource
//                           policy's, and an account-root principal delegates
//                           to the WHOLE account rather than to its admins.
//   identifyAccessKey     - an access key id says what kind of credential it is
//                           in its first four characters, and AKIA versus ASIA
//                           is the difference between a permanent secret and a
//                           session that expires.
//   buildAssumeRole       - the CLI and SDK call, with the duration rules that
//                           are not where people look for them.
//   analyzeKmsKeyPolicy   - a KMS key policy is the ROOT of authority for that
//                           key. Without a statement enabling IAM, no IAM
//                           policy can grant access, and removing the wrong
//                           statement locks the key permanently.

import { type AnalysisResult, type Finding } from "./findings";
import { asArray, strings } from "./iam";
import type { SpecSection } from "./spec-form";
import { formGeneratorFor } from "./spec-form";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const badJson = (e: unknown): AnalysisResult => ({
  verdict: {
    ok: false,
    title: "Not valid JSON",
    detail: `${e instanceof Error ? e.message : String(e)}. An IAM policy document is JSON.`,
  },
  findings: [],
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

interface Statement {
  Sid?: string;
  Effect?: string;
  Principal?: unknown;
  Action?: unknown;
  Condition?: unknown;
  Resource?: unknown;
}

const statementsOf = (doc: Obj): Statement[] =>
  asArray(doc.Statement as Statement | Statement[] | undefined).filter((s): s is Statement =>
    isObj(s),
  );

/** Every principal value in a statement, flattened, with its type. */
const principalsOf = (s: Statement): { type: string; value: string }[] => {
  const p = s.Principal;
  if (p === "*") return [{ type: "AWS", value: "*" }];
  if (!isObj(p)) return [];
  const out: { type: string; value: string }[] = [];
  for (const [type, value] of Object.entries(p)) {
    for (const v of strings(value)) out.push({ type, value: v });
  }
  return out;
};

const conditionKeys = (s: Statement): string[] => {
  if (!isObj(s.Condition)) return [];
  const out: string[] = [];
  for (const inner of Object.values(s.Condition)) {
    if (isObj(inner)) out.push(...Object.keys(inner));
  }
  return out;
};

// ---------------------------------------------------------------------------
// 1. Trust policy
// ---------------------------------------------------------------------------

/** Service principals whose confused-deputy guard is a documented requirement. */
const CONFUSED_DEPUTY_SERVICES = new Set([
  "cloudtrail.amazonaws.com",
  "sns.amazonaws.com",
  "s3.amazonaws.com",
  "events.amazonaws.com",
  "lambda.amazonaws.com",
  "config.amazonaws.com",
]);

export const analyzeTrustPolicy = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("analyze", "Paste a role's trust policy, which AWS calls its assume role policy document.");
  }

  let doc: Obj;
  try {
    doc = JSON.parse(src) as Obj;
  } catch (e) {
    return badJson(e);
  }

  const statements = statementsOf(doc);
  if (statements.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No statements found",
        detail:
          "A trust policy is a policy document with a Statement array. If this is an identity policy, the IAM policy analyzer reads those.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  for (const [i, s] of statements.entries()) {
    const label = s.Sid ?? `statement ${i + 1}`;
    const actions = strings(s.Action);
    const principals = principalsOf(s);
    const conditions = conditionKeys(s);
    const allow = (s.Effect ?? "Allow") === "Allow";

    rows.push(
      `${label}`,
      `  effect      ${s.Effect ?? "Allow"}`,
      `  action      ${actions.join(", ") || "(none)"}`,
      `  principals  ${principals.map((p) => `${p.type}:${p.value}`).join(", ") || "(none)"}`,
      `  conditions  ${conditions.join(", ") || "(none)"}`,
      "",
    );

    if (s.Resource !== undefined) {
      add({
        id: "AWS_TRUST_HAS_RESOURCE",
        severity: "high",
        lens: "validity",
        title: `${label} has a Resource element, which a trust policy does not take`,
        resource: label,
        detail:
          "The resource of a trust policy is the role itself, so the element is not part of the schema. AWS rejects the policy with a MalformedPolicyDocument error that names the document rather than the element, which sends people looking at the whole thing.",
        fix: "Delete the Resource element. Use Condition to narrow who may assume the role.",
      });
    }

    if (!allow) continue;

    for (const p of principals) {
      if (p.value === "*") {
        add({
          id: "AWS_TRUST_WILDCARD_PRINCIPAL",
          severity: conditions.length > 0 ? "high" : "critical",
          lens: "security",
          title:
            conditions.length > 0
              ? `${label} trusts every AWS principal, narrowed only by its conditions`
              : `${label} lets ANY AWS account assume this role`,
          resource: label,
          detail:
            conditions.length > 0
              ? "The wildcard means every principal in every AWS account, and the conditions are the only thing standing between that and anyone. A condition on a key an outside caller controls, or one that is absent from a request, does not narrow it at all."
              : "A wildcard principal with no condition means any principal in any AWS account can call sts:AssumeRole against this role and receive its permissions. This is not the same as a public bucket: it is a working set of credentials in your account for anyone who knows the role ARN, and role ARNs are guessable.",
          fix:
            "Name the accounts, roles or service principals that should be trusted. If it genuinely must be open, the condition has to be on something the caller cannot set, such as aws:PrincipalOrgID.",
        });
        continue;
      }

      // An account-root principal is the one people misread most.
      if (p.type === "AWS" && /^arn:aws[a-z-]*:iam::\d{12}:root$/.test(p.value)) {
        add({
          id: "AWS_TRUST_ACCOUNT_ROOT_IS_THE_WHOLE_ACCOUNT",
          severity: "high",
          lens: "security",
          title: `${label} trusts an account root, which delegates to the ENTIRE account`,
          resource: p.value,
          detail:
            "This does not mean the root user. It means the account is allowed to decide for itself who may assume the role, so any principal in that account whose IAM policy allows sts:AssumeRole on this ARN can do so. Trust is delegated to that account's administrators, which is correct for a partner account you control and much broader than intended when it is not.",
          fix:
            "Name the specific role or user ARN instead, and remember that a named role ARN still requires that role's own policy to allow the call.",
        });
      }

      if (p.type === "Federated" && p.value.includes("oidc-provider")) {
        const hasSub = conditions.some((k) => k.endsWith(":sub"));
        const hasAud = conditions.some((k) => k.endsWith(":aud"));
        if (!hasSub) {
          add({
            id: "AWS_TRUST_OIDC_NO_SUBJECT_CONDITION",
            severity: "critical",
            lens: "security",
            title: `${label} trusts an OIDC provider without checking the subject`,
            resource: p.value,
            detail:
              "Without a condition on the token's sub claim, every identity that provider can issue a token for may assume this role. For GitHub Actions that is every repository on GitHub, not just yours; for a Kubernetes OIDC provider it is every service account in the cluster. Checking only aud is not enough, because aud is the same value for everybody.",
            fix:
              'Add a StringEquals or StringLike condition on the sub claim, e.g. "repo:my-org/my-repo:ref:refs/heads/main". Check the exact format for your provider, because a wildcard in the wrong position widens it again.',
          });
        } else if (!hasAud) {
          add({
            id: "AWS_TRUST_OIDC_NO_AUDIENCE",
            severity: "medium",
            lens: "security",
            title: `${label} checks the subject and not the audience`,
            resource: p.value,
            detail:
              "The aud claim confirms the token was issued for AWS rather than for some other service the same provider serves. A token minted for another audience should not be accepted, and without this condition it can be.",
            fix: 'Add a condition on the aud claim, usually equal to "sts.amazonaws.com".',
          });
        }
      }

      if (p.type === "Service" && CONFUSED_DEPUTY_SERVICES.has(p.value)) {
        const guarded = conditions.some(
          (k) => k === "aws:SourceArn" || k === "aws:SourceAccount" || k === "aws:SourceOrgID",
        );
        if (!guarded) {
          add({
            id: "AWS_TRUST_CONFUSED_DEPUTY",
            severity: "high",
            lens: "security",
            title: `${label} trusts ${p.value} with no SourceArn or SourceAccount condition`,
            resource: p.value,
            detail:
              "The service principal is shared by every customer of that service, so without a source condition the service will assume this role on behalf of a resource in somebody else's account if they can point one at it. That is the confused deputy problem, and AWS documents the guard for exactly these services.",
            fix:
              "Add a condition on aws:SourceAccount with your account id, and on aws:SourceArn with the specific resource where you can be that precise.",
          });
        }
      }
    }

    // The action matters: AssumeRole and AssumeRoleWithWebIdentity are not
    // interchangeable, and picking the wrong one fails at call time.
    const kinds = new Set(actions.map((a) => a.toLowerCase()));
    const federated = principals.some((p) => p.type === "Federated");
    if (federated && kinds.has("sts:assumerole") && !kinds.has("sts:assumerolewithwebidentity")) {
      add({
        id: "AWS_TRUST_WRONG_ASSUME_ACTION",
        severity: "high",
        lens: "validity",
        title: `${label} has a federated principal and allows sts:AssumeRole`,
        resource: label,
        detail:
          "A web identity caller uses sts:AssumeRoleWithWebIdentity, and a SAML caller uses sts:AssumeRoleWithSAML. Allowing only sts:AssumeRole means the call is refused with an access denied that names neither the action nor the mismatch.",
        fix: "Change the action to sts:AssumeRoleWithWebIdentity for OIDC, or sts:AssumeRoleWithSAML for SAML.",
      });
    }

    if (kinds.has("sts:assumerole") && !federated) {
      const external = conditions.includes("sts:ExternalId");
      const thirdParty = principals.some(
        (p) => p.type === "AWS" && /^arn:aws[a-z-]*:iam::\d{12}:/.test(p.value),
      );
      if (thirdParty && !external) {
        add({
          id: "AWS_TRUST_NO_EXTERNAL_ID",
          severity: "medium",
          lens: "security",
          title: `${label} trusts another account with no sts:ExternalId condition`,
          resource: label,
          detail:
            "When the trusted account belongs to a third party, an external id stops that party being tricked into using your role on behalf of one of their other customers. It is not a secret and it is not authentication: it is a value only you and they know, which makes their confused deputy problem yours to opt out of rather than theirs to create.",
          fix:
            "Agree an external id with the third party and add a StringEquals condition on sts:ExternalId. Skip it for a role you trust within your own organisation.",
        });
      }
    }
  }

  add({
    id: "AWS_TRUST_BOTH_SIDES_MUST_ALLOW",
    severity: "info",
    lens: "validity",
    title: "The trust policy is only half of it",
    resource: "sts:AssumeRole",
    detail:
      "Assuming a role requires the trust policy to allow the principal AND that principal's own IAM policy to allow sts:AssumeRole on the role's ARN. An access denied gives no hint which side refused, which is why this takes so long to debug from one end.",
    fix: "Check both. For a cross-account call, the far side's policy is the one you cannot see.",
  });

  const bad = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  return {
    verdict: {
      ok: bad.length === 0,
      title: `${statements.length} statement${statements.length === 1 ? "" : "s"}${bad.length > 0 ? `, ${bad.length} worth acting on` : ""}`,
      detail:
        "A trust policy answers one question: who may become this role. It says nothing about what the role can then do.",
    },
    findings,
    formatted: rows.join("\n").trimEnd(),
    formattedLabel: "Statements",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Access key id
// ---------------------------------------------------------------------------

const KEY_PREFIXES: Record<string, { what: string; detail: string; severity: Finding["severity"] }> = {
  AKIA: {
    what: "a long-lived IAM user access key",
    detail:
      "It does not expire. Every one of these is a permanent credential that has to be rotated by somebody, and it is the credential type that turns up in git history, in CI variables and in screenshots. AWS's own guidance is to stop creating them.",
    severity: "high",
  },
  ASIA: {
    what: "a temporary credential from STS",
    detail:
      "It comes with a session token and expires, which is why it is the safe kind. It is useless without the matching session token, so an ASIA key on its own in a log is far less alarming than an AKIA one.",
    severity: "info",
  },
  AIDA: {
    what: "an IAM USER's unique id, not a credential",
    detail:
      "This is the identifier that appears in a policy's aws:userid condition and in CloudTrail. It is not secret and cannot be used to authenticate.",
    severity: "info",
  },
  AROA: {
    what: "an IAM ROLE's unique id, not a credential",
    detail:
      "It appears in aws:userid as AROA...:session-name, which is how a policy can match a specific role regardless of its name. Renaming the role does not change it, which is exactly why it is used there.",
    severity: "info",
  },
  ANPA: { what: "a managed policy's unique id", detail: "Not a credential.", severity: "info" },
  AGPA: { what: "an IAM group's unique id", detail: "Not a credential.", severity: "info" },
  ASCA: { what: "a certificate's unique id", detail: "Not a credential.", severity: "info" },
  AIPA: {
    what: "an EC2 instance profile's unique id",
    detail: "Not a credential.",
    severity: "info",
  },
  AKIAIOSFODNN7: {
    what: "the example key from the AWS documentation",
    detail: "It appears in thousands of tutorials and is not a real credential.",
    severity: "info",
  },
};

export const identifyAccessKey = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("identify", "Paste an access key id, e.g. AKIAIOSFODNN7EXAMPLE.");
  }

  const ids = [...new Set([...src.matchAll(/\b([A-Z0-9]{20})\b/g)].map((m) => m[1]!))];
  if (ids.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No access key id found",
        detail:
          "An AWS unique id is twenty uppercase alphanumeric characters, starting with a four-letter prefix such as AKIA or ASIA.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  let anyLongLived = false;

  for (const id of ids) {
    const prefix = id.slice(0, 4);
    const known = KEY_PREFIXES[prefix];
    rows.push(`${id}  ${prefix}  ${known?.what ?? "an unrecognised prefix"}`);

    if (known === undefined) {
      add({
        id: "AWS_KEY_UNKNOWN_PREFIX",
        severity: "medium",
        lens: "validity",
        title: `${prefix} is not a prefix this page recognises`,
        resource: id,
        detail:
          "AWS assigns a four-letter prefix per resource type and adds new ones over time. An unrecognised one is either newer than this page or not an AWS identifier at all.",
        fix: "Check it against the AWS documentation for unique id prefixes.",
      });
      continue;
    }

    if (prefix === "AKIA") anyLongLived = true;

    add({
      id: `AWS_KEY_${prefix}`,
      severity: known.severity,
      lens: prefix === "AKIA" ? "security" : "validity",
      title: `${prefix} means ${known.what}`,
      resource: id,
      detail: known.detail,
      fix:
        prefix === "AKIA"
          ? "Replace it with a role. For a developer, IAM Identity Center; for CI, an OIDC trust policy; for anything on EC2, ECS or Lambda, the instance or task role it already has."
          : "Nothing to change.",
    });
  }

  if (anyLongLived) {
    add({
      id: "AWS_KEY_TREAT_AS_LEAKED",
      severity: "critical",
      lens: "security",
      title: "If this AKIA key came from somewhere it should not have, it is leaked",
      resource: "rotation",
      detail:
        "A long-lived key in a log, a ticket, a chat message or a git history is compromised from that moment, and deleting the message does not help: logs are replicated, git history is cloned, and automated scanners find keys in public repositories within minutes.",
      fix:
        "Deactivate the key first, then investigate with CloudTrail, then delete it. Deactivating is instant and reversible; deleting first destroys the evidence.",
    });
  }

  add({
    id: "AWS_KEY_ACCOUNT_ID_IS_DERIVABLE",
    severity: "info",
    lens: "security",
    title: "The account id is encoded in the key id itself",
    resource: "account",
    detail:
      "The characters after the prefix encode the account number, so anybody holding a key id can work out which account it belongs to without any API call and without the secret. Account ids are not secrets, and it is worth knowing that a key id alone identifies the account.",
    fix: "Nothing to change. Use it when triaging a leak: you can tell whose account it is offline.",
  });

  return {
    verdict: {
      ok: !anyLongLived,
      title:
        ids.length === 1
          ? (KEY_PREFIXES[ids[0]!.slice(0, 4)]?.what ?? "Unrecognised prefix")
          : `${ids.length} identifiers`,
      detail:
        "Read in your browser. Nothing was sent anywhere, which matters because a key id plus a secret is a working credential.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Identifiers",
    formattedNote: "Only the id is read here. Never paste the secret access key anywhere.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. STS assume role
// ---------------------------------------------------------------------------

const kv = (src: string, name: string): string | undefined =>
  new RegExp(`^\\s*${name}\\s*[:=]\\s*(.+?)\\s*$`, "im").exec(src)?.[1];

export const buildAssumeRole = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "build",
      "Give the role ARN, and optionally a session name, duration and external id.",
    );
  }

  const roleArn =
    /(arn:aws[a-z-]*:iam::\d{12}:role\/\S+)/.exec(src)?.[1] ?? kv(src, "role");
  const session = kv(src, "session") ?? kv(src, "session-name") ?? "my-session";
  const durationText = kv(src, "duration") ?? /(\d+)\s*(?:seconds|s)\b/i.exec(src)?.[1];
  const duration = durationText === undefined ? 3600 : Number(durationText.replace(/[^\d]/g, ""));
  const externalId = kv(src, "external-id") ?? kv(src, "externalid");

  // An explicit `chained:` wins, and the free-text sniff is only the fallback.
  //
  // The sniff alone was fine while this tool took a textarea and became wrong the
  // moment it took a form, on 2026-08-01: a checkbox serialises as `chained: no`,
  // and /chain/i matches that line's own KEY, so the flag would have been true
  // however the box was set. The finding it gates would then have fired on every
  // render, which is a warning that is always on and therefore says nothing.
  const chainedValue = kv(src, "chained");
  const chained =
    chainedValue === undefined
      ? /chain|chaining/i.test(src)
      : /^(yes|true|1|on)$/i.test(chainedValue.trim());

  if (roleArn === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No role ARN found",
        detail:
          "Give the ARN of the role to assume, e.g. arn:aws:iam::123456789012:role/DeployRole.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  if (duration > 3600) {
    add({
      id: "AWS_STS_DURATION_CAPPED_BY_ROLE",
      severity: "high",
      lens: "validity",
      title: `${duration} seconds is more than an hour, which the ROLE has to permit`,
      resource: "DurationSeconds",
      detail:
        "The default maximum for a role is one hour, and a request for longer fails unless the role's own MaxSessionDuration has been raised. The error names the duration rather than the role setting, so people adjust the request rather than the role.",
      fix:
        "Raise the role's MaxSessionDuration first: aws iam update-role --role-name NAME --max-session-duration 43200. Twelve hours is the ceiling.",
    });
  }

  if (chained || duration > 3600) {
    add({
      id: "AWS_STS_CHAINING_CAPS_AT_ONE_HOUR",
      severity: "high",
      lens: "validity",
      title: "Role chaining is capped at one hour, whatever the role allows",
      resource: "chaining",
      detail:
        "Assuming a role using credentials that are themselves from an assumed role is chaining, and STS caps that at one hour and silently ignores a longer DurationSeconds rather than erroring. So a pipeline that assumes one role and then another gets an hour, no matter what either role's MaxSessionDuration says.",
      fix:
        "Assume the second role from the original credentials rather than from the first role, or refresh within the hour.",
    });
  }

  if (externalId === undefined && /third|partner|vendor|external/i.test(src)) {
    add({
      id: "AWS_STS_EXTERNAL_ID_MISSING",
      severity: "medium",
      lens: "security",
      title: "A third-party role usually needs an external id",
      resource: "ExternalId",
      detail:
        "The third party's trust policy will normally require one. It is not a secret and not authentication: it stops that party being tricked into using your role on behalf of another of their customers.",
      fix: "Ask them for the external id and pass it with --external-id.",
    });
  }

  add({
    id: "AWS_STS_SESSION_NAME_IS_LOGGED",
    severity: "medium",
    lens: "reliability",
    title: "The session name appears in CloudTrail and in aws:userid",
    resource: "RoleSessionName",
    detail:
      "It is the only part of an assumed-role identity that says who the human or pipeline behind it was. A session name of session or temp makes every CloudTrail entry indistinguishable, which is discovered during an investigation rather than before one.",
    fix:
      "Use something identifying: an email address, a pipeline run id, a hostname. It can also be constrained in the trust policy with a condition on sts:RoleSessionName.",
  });

  add({
    id: "AWS_STS_CREDENTIALS_ARE_NOT_REVOCABLE",
    severity: "high",
    lens: "security",
    title: "Issued credentials stay valid for their full duration, even after you delete the role",
    resource: "revocation",
    detail:
      "There is no revoke call. Deleting the role, detaching its policies or removing the trust does not invalidate sessions already issued: they keep working until they expire. A twelve hour session that leaks is twelve hours of access.",
    fix:
      "Attach an inline AWSRevokeOlderSessions-style deny policy to the role with a condition on aws:TokenIssueTime, which is the documented way to cut existing sessions off. Keep durations short so this matters less.",
  });

  const cli = [
    "aws sts assume-role \\",
    `  --role-arn ${roleArn} \\`,
    `  --role-session-name ${session} \\`,
    `  --duration-seconds ${duration}${externalId === undefined ? "" : " \\"}`,
    ...(externalId === undefined ? [] : [`  --external-id ${externalId}`]),
    "",
    "# Or, without handling the credentials yourself, in ~/.aws/config:",
    "[profile target]",
    `role_arn = ${roleArn}`,
    "source_profile = default",
    `role_session_name = ${session}`,
    ...(externalId === undefined ? [] : [`external_id = ${externalId}`]),
    ...(duration !== 3600 ? [`duration_seconds = ${duration}`] : []),
  ].join("\n");

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high"),
      title: `${duration} second session as ${roleArn.split("/").pop()}`,
      detail:
        "The profile form is usually better: the SDK refreshes the credentials for you rather than handing you three environment variables that expire.",
    },
    findings,
    formatted: cli,
    formattedLabel: "Commands",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. KMS key policy
// ---------------------------------------------------------------------------

export const analyzeKmsKeyPolicy = (src: string): AnalysisResult => {
  if (src.trim() === "") return empty("analyze", "Paste a KMS key policy.");

  let doc: Obj;
  try {
    doc = JSON.parse(src) as Obj;
  } catch (e) {
    return badJson(e);
  }

  const statements = statementsOf(doc);
  if (statements.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No statements found",
        detail: "A key policy is a policy document with a Statement array.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  let enablesIam = false;
  let anyAdmin = false;

  for (const [i, s] of statements.entries()) {
    const label = s.Sid ?? `statement ${i + 1}`;
    const actions = strings(s.Action);
    const principals = principalsOf(s);
    const conditions = conditionKeys(s);
    const allow = (s.Effect ?? "Allow") === "Allow";

    rows.push(
      `${label}`,
      `  ${s.Effect ?? "Allow"}  ${actions.join(", ") || "(none)"}`,
      `  to     ${principals.map((p) => `${p.type}:${p.value}`).join(", ") || "(none)"}`,
      "",
    );

    const rootPrincipal = principals.some(
      (p) => p.type === "AWS" && /^arn:aws[a-z-]*:iam::\d{12}:root$/.test(p.value),
    );
    const wildcardAction = actions.some((a) => a === "kms:*" || a === "*");

    if (allow && rootPrincipal && wildcardAction) {
      enablesIam = true;
      anyAdmin = true;
    }
    if (allow && actions.some((a) => a.startsWith("kms:Put") || a === "kms:PutKeyPolicy")) {
      anyAdmin = true;
    }

    if (allow && principals.some((p) => p.value === "*") && conditions.length === 0) {
      add({
        id: "AWS_KMS_WILDCARD_PRINCIPAL",
        severity: "critical",
        lens: "security",
        title: `${label} allows every principal, with no condition`,
        resource: label,
        detail:
          "A key policy with a wildcard principal and no condition grants those actions to every AWS account. Unlike an IAM policy, a key policy grants directly: there is no second gate the caller also has to pass.",
        fix:
          "Name the accounts or roles, or add a condition on kms:CallerAccount or aws:PrincipalOrgID.",
      });
    }

    if (allow && conditions.includes("kms:ViaService")) {
      add({
        id: "AWS_KMS_VIA_SERVICE",
        severity: "info",
        lens: "security",
        title: `${label} restricts use to requests made through a named service`,
        resource: "kms:ViaService",
        detail:
          "The principal can use the key only when the request comes via that service, such as s3.eu-west-1.amazonaws.com. It is one of the more useful KMS conditions because it stops a principal decrypting data outside the context it was meant for.",
        fix: "Nothing to change. Note the service name includes the region.",
      });
    }
  }

  if (!enablesIam) {
    add({
      id: "AWS_KMS_NO_IAM_ENABLEMENT",
      severity: "critical",
      lens: "reliability",
      title: "Nothing here delegates authority to IAM, so IAM policies cannot grant access to this key",
      resource: "Enable IAM User Permissions",
      detail:
        "A KMS key policy is the root of authority for its key: unlike almost everything else in AWS, an IAM policy alone cannot grant access. The default key policy contains a statement allowing the account root kms:* precisely so that IAM policies work. Without it, only the principals named in this document can use the key, however many IAM policies say otherwise.",
      fix:
        'Add the standard statement: Effect Allow, Principal AWS arn:aws:iam::ACCOUNT:root, Action kms:*, Resource *. It delegates to IAM rather than granting anything by itself.',
    });
  }

  if (!anyAdmin) {
    add({
      id: "AWS_KMS_NO_ADMINISTRATOR",
      severity: "critical",
      lens: "reliability",
      title: "Nothing here can change this policy, which makes the key permanently unmanageable",
      resource: "kms:PutKeyPolicy",
      detail:
        "If no principal in this document can call kms:PutKeyPolicy, the policy cannot be edited by anybody, including the account root and AWS Support. The key can still be scheduled for deletion, and everything encrypted under it becomes unrecoverable when that completes. This is the one AWS misconfiguration with no way back.",
      fix:
        "Make sure at least one durable principal has kms:PutKeyPolicy. The account root statement is the usual way, and is why the default policy has it.",
    });
  }

  add({
    id: "AWS_KMS_GRANTS_ARE_A_SECOND_PATH",
    severity: "info",
    lens: "security",
    title: "Grants are a separate mechanism this policy does not show",
    resource: "grants",
    detail:
      "A KMS grant gives a principal use of a key without appearing in the key policy at all, and AWS services create them on your behalf. So a review of the key policy alone is not a review of who can use the key: aws kms list-grants is the other half.",
    fix: "List the grants as well when auditing access to a key.",
  });

  add({
    id: "AWS_KMS_DELETION_IS_A_WAITING_PERIOD",
    severity: "info",
    lens: "reliability",
    title: "A key cannot be deleted immediately, and that window is the only undo",
    resource: "deletion",
    detail:
      "Scheduling deletion starts a waiting period of between seven and thirty days, during which the key is unusable and the deletion can be cancelled. After it completes, every ciphertext under that key is unrecoverable by anyone, AWS included.",
    fix: "Set the longest waiting period you can tolerate, and alarm on ScheduleKeyDeletion in CloudTrail.",
  });

  const bad = findings.filter((f) => f.severity === "critical");
  return {
    verdict: {
      ok: bad.length === 0,
      title: `${statements.length} statement${statements.length === 1 ? "" : "s"}${bad.length > 0 ? `, ${bad.length} that could lock the key` : ""}`,
      detail:
        "A key policy is the root of authority for its key. An IAM policy cannot grant access unless this document delegates to IAM.",
    },
    findings,
    formatted: rows.join("\n").trimEnd(),
    formattedLabel: "Statements",
    formattedApply: false,
  };
};

// --- form schema ------------------------------------------------------------
//
// Converted from a textarea on 2026-08-01. See the note in redis-generate.ts for
// the shared reasoning; the engine below is unchanged apart from `chained`, which
// had to stop being sniffed out of free text once a form was serialising into it.

export const STS_ASSUME_ROLE_SECTIONS: SpecSection[] = [
  {
    legend: "The role",
    fields: [
      {
        name: "role",
        label: "Role ARN",
        value: "arn:aws:iam::111122223333:role/Deployer",
        wide: true,
        hint: "The role to assume, not the caller. Its trust policy is what decides whether this works at all.",
      },
      {
        name: "session",
        label: "Session name",
        value: "my-session",
        hint: "It appears in CloudTrail as the assumed-role user, so it is the only link from an API call back to a person. Use something identifying.",
      },
    ],
  },
  {
    legend: "Duration",
    fields: [
      {
        name: "duration",
        label: "Duration in seconds",
        type: "number",
        value: 3600,
        min: 900,
        max: 43200,
        hint: "The default ceiling for a role is one hour, and asking for longer FAILS unless the role's own MaxSessionDuration has been raised. The error names the duration rather than the role setting, so people adjust the request.",
      },
      {
        name: "chained",
        label: "Assuming from another assumed role (chaining)",
        type: "checkbox",
        checked: false,
        hint: "Role chaining caps the session at one hour regardless of what either role permits, and the cap is silent: you get an hour and no warning that you asked for more.",
      },
    ],
  },
  {
    legend: "Third party",
    fields: [
      {
        name: "external-id",
        label: "External id",
        value: "",
        wide: true,
        placeholder: "a value the third party gives you",
        hint: "Required by the trust policy of almost every third-party role, and it exists to stop the confused deputy problem. Leave it empty for a role inside your own accounts.",
      },
    ],
  },
];

export const stsAssumeRoleForm = formGeneratorFor(STS_ASSUME_ROLE_SECTIONS, buildAssumeRole);
