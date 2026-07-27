// AWS IAM policy analysis.
//
// Used by two things: the IAM Policy Analyzer tool, and the Terraform scanner
// (which pulls policy documents out of heredocs and runs the same rules), so
// the entry point takes a parsed document rather than text.
//
// The privilege-escalation action list follows the well-documented IAM
// escalation paths: an identity that can rewrite policy, attach policy, mint
// credentials, or pass a role to a compute service can reach administrator
// from a policy that never mentions `*`.

import type { AnalysisResult, Finding, Severity } from "./findings";
import { parseJson } from "./json-lint";

// --- policy shapes --------------------------------------------------------

interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: string | string[];
  NotAction?: string | string[];
  Resource?: string | string[];
  NotResource?: string | string[];
  Principal?: unknown;
  NotPrincipal?: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

interface PolicyDocument {
  Version?: string;
  Id?: string;
  Statement?: Statement | Statement[];
}

export interface IamContext {
  /** Label the findings are attributed to. */
  resource: string;
  /** Raw source text, used to attribute line numbers. */
  raw?: string;
  /** Added to every line number (for policies embedded in a larger file). */
  lineOffset?: number;
  /** Prefix for rule ids, so embedded findings read as TF_IAM_*. */
  idPrefix?: string;
}

// --- action knowledge -----------------------------------------------------

/** Actions that let a principal grant itself more privilege. */
const ESCALATION: Record<string, string> = {
  "iam:createpolicyversion":
    "set a new default version on any policy, granting itself anything",
  "iam:setdefaultpolicyversion":
    "roll a policy back to a permissive older version",
  "iam:attachuserpolicy": "attach AdministratorAccess to itself",
  "iam:attachrolepolicy": "attach AdministratorAccess to a role it can assume",
  "iam:attachgrouppolicy": "attach AdministratorAccess to its own group",
  "iam:putuserpolicy": "write an inline allow-everything policy on itself",
  "iam:putrolepolicy": "write an inline allow-everything policy on a role",
  "iam:putgrouppolicy": "write an inline allow-everything policy on its group",
  "iam:createaccesskey": "mint API keys for a more privileged user",
  "iam:createloginprofile": "set a console password on a more privileged user",
  "iam:updateloginprofile": "reset a more privileged user's console password",
  "iam:updateassumerolepolicy":
    "rewrite a role's trust policy so it can assume that role",
  "iam:createuser": "create a fresh identity and grant it anything",
  "iam:passrole":
    "hand a privileged role to a compute service it controls",
  "ec2:runinstances":
    "launch an instance with a privileged instance profile",
  "lambda:createfunction":
    "run code under a privileged execution role",
  "lambda:updatefunctioncode":
    "replace the code of a function that already holds a privileged role",
  "glue:createdevendpoint":
    "get a shell running under a privileged Glue role",
  "glue:updatedevendpoint":
    "get a shell running under a privileged Glue role",
  "cloudformation:createstack":
    "have CloudFormation create resources under a privileged role",
  "datapipeline:createpipeline":
    "run arbitrary work under a privileged pipeline role",
  "codebuild:createproject":
    "run a build under a privileged service role",
  "ssm:sendcommand": "run commands as root on any managed instance",
  "ssm:startsession": "open a shell on any managed instance",
  "sts:assumerole": "assume another role directly",
};

/** Actions that read data or key material outright. */
const SENSITIVE_READ: Record<string, string> = {
  "s3:getobject": "read every object in every bucket",
  "kms:decrypt": "decrypt anything encrypted with any key",
  "secretsmanager:getsecretvalue": "read every stored secret",
  "ssm:getparameter": "read every SSM parameter, including SecureString",
  "ssm:getparameters": "read every SSM parameter, including SecureString",
  "ssm:getparametersbypath": "read every SSM parameter under any path",
  "dynamodb:scan": "read every row of every table",
  "rds:downloaddblogfileportion": "read database logs",
  "ec2:getpassworddata": "recover Windows administrator passwords",
  "sts:assumerole": "assume any role in the account",
};

/** Services where a `svc:*` grant is effectively account takeover. */
const CRITICAL_SERVICES = new Set([
  "iam",
  "sts",
  "organizations",
  "kms",
  "account",
  "sso",
  "identitystore",
]);

/**
 * Condition keys that genuinely narrow a wildcard principal to a population
 * you control. `aws:SourceIp` is deliberately not here: it does not apply when
 * a request arrives over a VPC endpoint or via another AWS service, so it is
 * not a boundary.
 */
const NARROWING_CONDITIONS = new Set([
  "aws:principalorgid",
  "aws:principalorgpaths",
  "aws:principalarn",
  "aws:principalaccount",
  "aws:sourcearn",
  "aws:sourceaccount",
  "aws:sourcevpce",
  "aws:sourcevpc",
  "aws:sourceowner",
]);

/** Read-only verb prefixes: a `Resource: "*"` here is usually unavoidable. */
const READ_VERBS = /^(describe|list|get|head|search|batchget|query|lookup|view)/;

// --- helpers --------------------------------------------------------------

export const asArray = <T>(value: T | T[] | undefined): T[] => {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
};

export const strings = (value: unknown): string[] =>
  asArray(value as string | string[] | undefined).filter(
    (v): v is string => typeof v === "string",
  );

/** IAM glob (`s3:Get*`) to RegExp. */
export const globToRegExp = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
    "i",
  );

/** Does an IAM action pattern cover this concrete action? */
export const covers = (pattern: string, action: string): boolean =>
  pattern === "*" || globToRegExp(pattern).test(action);

/** First line in `raw` containing `needle`, 1-based, or undefined. */
const findLine = (raw: string | undefined, needle: string): number | undefined => {
  if (!raw || needle === "") return undefined;
  const index = raw.indexOf(needle);
  if (index === -1) return undefined;
  return raw.slice(0, index).split("\n").length;
};

const isPrincipalWildcard = (principal: unknown): boolean => {
  if (principal === "*") return true;
  if (principal && typeof principal === "object") {
    for (const value of Object.values(principal as Record<string, unknown>)) {
      if (strings(value).includes("*")) return true;
    }
  }
  return false;
};

/** Account-root principals like `arn:aws:iam::123456789012:root`. */
const rootPrincipals = (principal: unknown): string[] => {
  const out: string[] = [];
  const collect = (value: unknown) => {
    for (const entry of strings(value)) {
      if (/^arn:aws[a-z-]*:iam::\d{12}:root$/.test(entry)) out.push(entry);
    }
  };
  if (typeof principal === "string") collect(principal);
  else if (principal && typeof principal === "object") {
    for (const value of Object.values(principal as Record<string, unknown>)) {
      collect(value);
    }
  }
  return out;
};

const conditionKeys = (statement: Statement): string[] => {
  const out: string[] = [];
  for (const operands of Object.values(statement.Condition ?? {})) {
    if (operands && typeof operands === "object") {
      out.push(...Object.keys(operands).map((k) => k.toLowerCase()));
    }
  }
  return out;
};

// --- the rules ------------------------------------------------------------

/**
 * Run every rule over a parsed policy document. `ctx.raw` is optional; without
 * it findings simply carry no line numbers.
 */
export const analyzePolicyDocument = (
  doc: unknown,
  ctx: IamContext,
): Finding[] => {
  const findings: Finding[] = [];
  const prefix = ctx.idPrefix ?? "IAM";
  const offset = ctx.lineOffset ?? 0;

  const add = (f: {
    id: string;
    severity: Severity;
    title: string;
    detail: string;
    fix: string;
    line?: number;
    evidence?: string;
    lens?: Finding["lens"];
    resource?: string;
  }) => {
    findings.push({
      id: `${prefix}_${f.id}`,
      severity: f.severity,
      lens: f.lens ?? "security",
      title: f.title,
      resource: f.resource ?? ctx.resource,
      line: f.line === undefined ? undefined : f.line + offset,
      detail: f.detail,
      fix: f.fix,
      evidence: f.evidence,
    });
    return findings;
  };

  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    add({
      id: "NOT_A_POLICY",
      severity: "high",
      lens: "validity",
      title: "This is not an IAM policy document",
      detail:
        "An IAM policy is a JSON object with a Statement key. What was supplied parsed as JSON but is not that shape.",
      fix: 'Paste the full policy document, starting with {"Version": "2012-10-17", "Statement": [ ... ]}.',
    });
    return findings;
  }

  const policy = doc as PolicyDocument;
  const statements = asArray(policy.Statement).filter(
    (s): s is Statement => !!s && typeof s === "object",
  );

  if (statements.length === 0) {
    add({
      id: "NO_STATEMENTS",
      severity: "high",
      lens: "validity",
      title: "The policy has no statements",
      detail:
        "Statement is missing, empty, or not an object. A policy with no statements grants nothing and is almost certainly not what was intended.",
      fix: "Add at least one statement with Effect, Action and Resource.",
    });
    return findings;
  }

  // --- document-level checks ---------------------------------------------

  if (policy.Version !== "2012-10-17") {
    add({
      id: "VERSION",
      severity: "low",
      lens: "validity",
      title:
        policy.Version === undefined
          ? "No Version, so the policy language defaults to 2008-10-17"
          : `Unexpected policy Version "${String(policy.Version)}"`,
      detail:
        "The 2008-10-17 language does not support policy variables or many condition keys, and AWS applies it when Version is absent.",
      fix: 'Set "Version": "2012-10-17" at the top of the document.',
      line: findLine(ctx.raw, '"Version"'),
    });
  }

  const serialized = JSON.stringify(policy);
  if (serialized.length > 6144) {
    add({
      id: "SIZE",
      severity: "medium",
      lens: "validity",
      title: `Policy is ${serialized.length} characters, over the 6,144 limit`,
      detail:
        "AWS rejects a managed policy whose compacted JSON exceeds 6,144 characters. Inline policies have their own, smaller limits.",
      fix: "Split the policy into several managed policies grouped by service or job function.",
    });
  }

  const sids = statements
    .map((s) => s.Sid)
    .filter((s): s is string => typeof s === "string");
  const duplicateSids = sids.filter((s, i) => sids.indexOf(s) !== i);
  for (const sid of new Set(duplicateSids)) {
    add({
      id: "DUPLICATE_SID",
      severity: "low",
      lens: "validity",
      title: `Sid "${sid}" is used more than once`,
      detail:
        "Sid values must be unique within a policy document; AWS rejects duplicates on some policy types and they make findings ambiguous.",
      fix: "Give each statement a distinct Sid.",
      line: findLine(ctx.raw, `"${sid}"`),
    });
  }

  // --- statement-level checks --------------------------------------------

  statements.forEach((statement, index) => {
    const label = statement.Sid
      ? `${ctx.resource} · ${statement.Sid}`
      : `${ctx.resource} · statement ${index + 1}`;

    const line =
      findLine(ctx.raw, statement.Sid ? `"${statement.Sid}"` : "") ??
      findLine(ctx.raw, strings(statement.Action)[0] ?? "");

    const at = (f: Parameters<typeof add>[0]) =>
      add({ ...f, resource: label, line: f.line ?? line });

    const effect = (statement.Effect ?? "").toLowerCase();
    const actions = strings(statement.Action);
    const notActions = strings(statement.NotAction);
    const resources = strings(statement.Resource);
    const notResources = strings(statement.NotResource);
    const conditions = conditionKeys(statement);
    const hasCondition = conditions.length > 0;
    const isResourcePolicy =
      statement.Principal !== undefined || statement.NotPrincipal !== undefined;

    if (effect !== "allow" && effect !== "deny") {
      at({
        id: "BAD_EFFECT",
        severity: "high",
        lens: "validity",
        title:
          statement.Effect === undefined
            ? "Statement has no Effect"
            : `Statement Effect is "${String(statement.Effect)}"`,
        detail:
          "Effect must be exactly Allow or Deny. AWS rejects the policy otherwise, so this will fail at apply time.",
        fix: 'Set "Effect": "Allow" or "Effect": "Deny".',
      });
      return;
    }

    if (
      actions.length === 0 &&
      notActions.length === 0 &&
      statement.Action === undefined &&
      statement.NotAction === undefined
    ) {
      at({
        id: "NO_ACTION",
        severity: "high",
        lens: "validity",
        title: "Statement has neither Action nor NotAction",
        detail:
          "Every statement must say which actions it covers. Without one, the statement is invalid.",
        fix: "Add an Action list naming the specific operations this statement should cover.",
      });
      return;
    }

    // Malformed action strings.
    for (const action of actions) {
      if (action !== "*" && !action.includes(":")) {
        at({
          id: "BAD_ACTION",
          severity: "medium",
          lens: "validity",
          title: `"${action}" is not a valid action`,
          detail:
            "IAM actions are written service:Operation, for example s3:GetObject. AWS will reject this policy.",
          fix: `Qualify it with its service prefix, e.g. s3:${action}.`,
          line: findLine(ctx.raw, `"${action}"`),
        });
      }
    }

    // Deny statements are the safe direction: only structural notes apply.
    if (effect === "deny") {
      if (statement.NotPrincipal !== undefined) {
        at({
          id: "DENY_NOTPRINCIPAL",
          severity: "low",
          title: "Deny with NotPrincipal is hard to reason about",
          detail:
            "NotPrincipal in a Deny denies everyone except the listed principals, and the match is literal: a role's session ARN will not match the role ARN.",
          fix: "Prefer an explicit Deny with a Condition on aws:PrincipalArn or aws:PrincipalOrgID.",
        });
      }
      return;
    }

    // --- Allow statements ------------------------------------------------

    const resourceIsStar =
      resources.includes("*") || (isResourcePolicy && resources.length === 0);
    const actionIsStar = actions.includes("*");

    if (actionIsStar && resourceIsStar) {
      at({
        id: "ADMIN",
        severity: "critical",
        title: "This statement grants full administrator access",
        detail:
          'Action "*" on Resource "*" is every operation on every resource in the account, including IAM and billing. It is the AdministratorAccess policy written by hand.',
        fix: "Replace it with the specific services and operations this identity actually calls, then scope Resource to concrete ARNs.",
        evidence: '"Action": "*",\n"Resource": "*"',
      });
    } else if (actionIsStar) {
      at({
        id: "ACTION_STAR",
        severity: "high",
        title: "Every action is allowed on the listed resources",
        detail:
          'Action "*" covers delete and policy-modification calls, not just the reads the resource was probably added for.',
        fix: "List the operations explicitly, e.g. s3:GetObject and s3:PutObject.",
      });
    }

    // Service-level and partial wildcards.
    for (const action of actions) {
      if (action === "*" || !action.includes("*")) continue;
      const [service = "", operation = ""] = action.split(":", 2);

      if (operation === "*") {
        const critical = CRITICAL_SERVICES.has(service.toLowerCase());
        at({
          id: "SERVICE_WILDCARD",
          severity: critical ? "critical" : "high",
          title: `"${action}" grants every ${service} operation`,
          detail: critical
            ? `${service} controls who can do what in this account. A wildcard here lets the identity re-grant itself anything, so no other restriction in the policy is durable.`
            : `This includes destructive and configuration-changing ${service} calls, not only the ones in use today. New ${service} operations are granted automatically as AWS ships them.`,
          fix: `Enumerate the ${service} operations this identity calls. Start from CloudTrail or IAM Access Analyzer's generated policy.`,
          line: findLine(ctx.raw, `"${action}"`),
        });
      } else {
        at({
          id: "ACTION_WILDCARD",
          severity: "medium",
          title: `"${action}" matches more operations than it looks`,
          detail:
            "A wildcard inside the operation name matches every current and future action that fits the pattern, which routinely includes write calls alongside the intended reads.",
          fix: "Expand it into the explicit list of operations you rely on.",
          line: findLine(ctx.raw, `"${action}"`),
        });
      }
    }

    // The remaining rules reason about what an identity is allowed to reach.
    // A resource policy has no Resource because it is attached to the thing it
    // protects, so "Resource is unscoped" findings would be nonsense on a role
    // trust policy, where sts:AssumeRole with no Resource is simply correct.
    const scopeRulesApply = !isResourcePolicy;

    // Resource "*" on non-read actions.
    if (scopeRulesApply && resourceIsStar && !actionIsStar && actions.length > 0) {
      const writeActions = actions.filter((a) => {
        const operation = a.split(":")[1] ?? "";
        return !READ_VERBS.test(operation);
      });

      if (writeActions.length > 0) {
        at({
          id: "RESOURCE_STAR",
          severity: "high",
          title: "Write actions are allowed on every resource in the account",
          detail:
            "Resource \"*\" means these operations apply to resources this identity was never meant to touch, including ones created later by other teams.",
          fix: "Scope Resource to concrete ARNs, or to an ARN pattern such as arn:aws:s3:::my-app-*/*.",
          evidence: writeActions.slice(0, 6).join("\n"),
        });
      } else {
        at({
          id: "RESOURCE_STAR_READONLY",
          severity: "low",
          title: "Read actions are unscoped, which is often unavoidable",
          detail:
            "Many Describe and List operations do not support resource-level permissions, so Resource \"*\" is the only option. It still means this identity can enumerate the whole account.",
          fix: "Add a Condition (aws:RequestedRegion, or a tag key) if you want to narrow it, and confirm the enumeration is acceptable.",
        });
      }
    }

    // NotAction / NotResource with Allow.
    if (notActions.length > 0) {
      at({
        id: "NOTACTION_ALLOW",
        severity: "high",
        title: "Allow with NotAction grants everything except a short list",
        detail:
          "This allows every AWS action other than the ones named, including services that do not exist yet. The blast radius grows on its own as AWS launches new APIs.",
        fix: "Invert it: name the actions you want to allow, and use Deny with NotAction only as a guardrail in an SCP.",
        evidence: `"NotAction": ${JSON.stringify(statement.NotAction)}`,
      });
    }

    if (notResources.length > 0) {
      at({
        id: "NOTRESOURCE_ALLOW",
        severity: "high",
        title: "Allow with NotResource covers every resource except a few",
        detail:
          "Any resource created outside the excluded ARNs is automatically in scope, so the grant widens every time someone adds infrastructure.",
        fix: "List the resources you intend to allow in Resource instead.",
      });
    }

    // Privilege escalation.
    const escalations = new Map<string, string>();
    if (scopeRulesApply) {
      for (const pattern of actions) {
        for (const [action, why] of Object.entries(ESCALATION)) {
          if (covers(pattern, action)) escalations.set(action, why);
        }
      }
    }
    if (escalations.size > 0 && !actionIsStar) {
      const shown = [...escalations.entries()].slice(0, 5);
      at({
        id: "PRIV_ESC",
        severity: resourceIsStar ? "critical" : "high",
        title: `Privilege escalation path: ${escalations.size} escalation-capable action${escalations.size === 1 ? "" : "s"}`,
        detail: `Whatever else this policy restricts, the holder can ${shown[0]?.[1]}. That makes the rest of the policy advisory rather than enforced.`,
        fix: resourceIsStar
          ? "Scope these actions to specific role or policy ARNs, add a permissions boundary, and require MFA with a Condition on aws:MultiFactorAuthPresent."
          : "Confirm the target ARNs are ones this identity is meant to control, and attach a permissions boundary.",
        evidence: shown.map(([action, why]) => `${action}  ->  ${why}`).join("\n"),
      });
    }

    // iam:PassRole is worth its own finding: it is the most common escalation.
    const passesAnyRole =
      !actionIsStar && actions.some((a) => covers(a, "iam:passrole"));
    if (scopeRulesApply && passesAnyRole && resourceIsStar) {
      at({
        id: "PASSROLE_STAR",
        severity: "critical",
        title: "iam:PassRole is allowed on every role",
        detail:
          "Combined with any compute service the identity can call, this hands it the permissions of the most privileged role in the account.",
        fix: 'Scope PassRole to the exact role ARNs, and add a Condition on iam:PassedToService so the role can only go to the intended service.',
      });
    }

    // Sensitive reads on everything.
    if (scopeRulesApply && resourceIsStar && !actionIsStar) {
      const reads = new Map<string, string>();
      for (const pattern of actions) {
        for (const [action, why] of Object.entries(SENSITIVE_READ)) {
          if (covers(pattern, action)) reads.set(action, why);
        }
      }
      if (reads.size > 0) {
        const shown = [...reads.entries()].slice(0, 5);
        at({
          id: "SENSITIVE_READ_STAR",
          severity: "high",
          title: "Unrestricted access to data or key material",
          detail: `With Resource "*" this identity can ${shown[0]?.[1]}. A leaked credential for it is a data breach rather than an incident.`,
          fix: "Scope these actions to the specific bucket, key, secret or table ARNs the workload uses.",
          evidence: shown.map(([action, why]) => `${action}  ->  ${why}`).join("\n"),
        });
      }
    }

    // S3 ARN shape mistakes: the most common reason a policy "does not work".
    const s3ObjectActions = actions.filter((a) =>
      /^s3:(get|put|delete|restore)object/i.test(a),
    );
    const s3Arns = resources.filter((r) => r.startsWith("arn:aws:s3:::"));
    if (
      s3ObjectActions.length > 0 &&
      s3Arns.length > 0 &&
      !s3Arns.some((r) => r.includes("/"))
    ) {
      at({
        id: "S3_OBJECT_ARN",
        severity: "medium",
        lens: "validity",
        title: "Object actions are scoped to the bucket ARN, not the objects",
        detail:
          "arn:aws:s3:::bucket names the bucket itself. Object operations need arn:aws:s3:::bucket/*, so these calls will be denied at runtime.",
        fix: `Add the object ARN: "${s3Arns[0]}/*".`,
        evidence: s3Arns.slice(0, 3).join("\n"),
      });
    }

    const listsBucket = actions.some((a) => covers(a, "s3:listbucket"));
    if (
      listsBucket &&
      s3Arns.length > 0 &&
      s3Arns.every((r) => r.includes("/"))
    ) {
      at({
        id: "S3_LISTBUCKET_ARN",
        severity: "medium",
        lens: "validity",
        title: "s3:ListBucket is scoped to object ARNs",
        detail:
          "ListBucket is a bucket-level operation and only matches arn:aws:s3:::bucket. With only object ARNs present it will always be denied.",
        fix: `Add the bucket ARN alongside the object one: "${s3Arns[0]?.split("/")[0]}".`,
      });
    }

    // Resource-policy specifics.
    if (isPrincipalWildcard(statement.Principal)) {
      // A wildcard principal narrowed by a key that names a population you
      // control is a normal, supported pattern, and grading it the same as an
      // open grant trains people to ignore the finding. An IP allowlist does
      // not count: aws:SourceIp does not apply over a VPC endpoint.
      const narrowed = conditions.some((key) => NARROWING_CONDITIONS.has(key));

      at({
        id: hasCondition ? "PUBLIC_PRINCIPAL_CONDITIONED" : "PUBLIC_PRINCIPAL",
        severity: narrowed ? "low" : hasCondition ? "medium" : "critical",
        title: narrowed
          ? "Wildcard principal, narrowed by a condition"
          : hasCondition
            ? "Anyone on the internet is allowed, subject only to the Condition"
            : "Anyone on the internet is allowed",
        detail: narrowed
          ? `The wildcard is constrained by ${conditions.filter((key) => NARROWING_CONDITIONS.has(key)).join(", ")}, which names a population you control, so this is a supported pattern rather than a public grant. Worth confirming the condition is on the statement that needs it, since a missing one on any single statement re-opens the grant.`
          : hasCondition
            ? `The wildcard principal is narrowed only by ${conditions.join(", ")}. If that condition key can be spoofed or is absent from a request path, the grant is public.`
            : 'Principal "*" with no Condition means any AWS account, and for most services any anonymous caller, can perform these actions.',
        fix: narrowed
          ? "No change needed. Naming the account or organisation in Principal directly is easier to read in a review, if you prefer."
          : hasCondition
            ? "Prefer naming the account or organisation directly, with aws:PrincipalOrgID or a specific principal ARN."
            : 'Replace the wildcard with the specific account, role or service principal, or add a Condition on aws:PrincipalOrgID.',
        evidence: `"Principal": ${JSON.stringify(statement.Principal)}`,
      });
    }

    const roots = rootPrincipals(statement.Principal);
    const assumesRole = actions.some((a) => covers(a, "sts:assumerole"));
    if (
      roots.length > 0 &&
      assumesRole &&
      !conditions.includes("sts:externalid")
    ) {
      at({
        id: "NO_EXTERNAL_ID",
        severity: "medium",
        title: "Cross-account trust with no ExternalId",
        detail:
          "A third party that can be tricked into assuming this role on someone else's behalf becomes a confused deputy. ExternalId is what ties the assumption to your specific relationship.",
        fix: 'Add a Condition: {"StringEquals": {"sts:ExternalId": "<a secret you issue>"}}.',
        evidence: roots.join("\n"),
      });
    }

    if (
      conditions.length > 0 &&
      conditions.every((key) => key === "aws:sourceip")
    ) {
      at({
        id: "IP_ONLY_CONDITION",
        severity: "low",
        title: "The only guardrail is a source IP allowlist",
        detail:
          "aws:SourceIp does not apply when a request reaches the service through a VPC endpoint or another AWS service, so the restriction silently does not apply on those paths.",
        fix: "Add aws:PrincipalOrgID, aws:PrincipalArn, or aws:SourceVpce alongside the IP condition.",
      });
    }
  });

  return findings;
};

/**
 * Entry point for the tool page. Validity first: whether the document is
 * well-formed JSON and a real policy shape is the question people arrive with,
 * and the permission analysis is what follows once the answer is yes.
 */
export const analyzeIamPolicy = (text: string): AnalysisResult => {
  const trimmed = text.trim();

  if (trimmed === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste an IAM policy document to validate it.",
      },
      findings: [],
    };
  }

  const parsed = parseJson(trimmed);
  if (!parsed.verdict.ok) {
    return { verdict: parsed.verdict, findings: parsed.findings };
  }

  const doc = parsed.value;
  const findings = [
    ...parsed.findings,
    ...analyzePolicyDocument(doc, { resource: "policy", raw: trimmed }),
  ];

  const statements = asArray((doc as PolicyDocument)?.Statement).filter(
    (s) => !!s && typeof s === "object",
  );
  const isPolicy = statements.length > 0;
  const pretty = `${JSON.stringify(doc, null, 2)}\n`;

  return {
    verdict: {
      ok: true,
      title: isPolicy ? "Valid IAM policy document" : "Valid JSON",
      detail: isPolicy
        ? `Well-formed JSON with ${statements.length} statement${statements.length === 1 ? "" : "s"}. The findings below are about what it grants, not whether it parses.`
        : "The JSON is well-formed, but it does not have the shape of an IAM policy document: there is no Statement in it.",
    },
    findings,
    formatted: pretty === `${trimmed}\n` ? undefined : pretty,
    formattedLabel: "Formatted JSON",
    formattedNote:
      "Two-space indentation, keys in the order they appear in your document.",
  };
};
