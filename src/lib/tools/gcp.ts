// Google Cloud: IAM allow policies, and service account keys.
//
// GCP's IAM model is small and has one property that catches everybody:
// **inheritance is additive and a child cannot revoke it.** A binding at the
// organisation, folder or project level applies to every resource beneath, and
// setting a policy on the resource does not remove it. Auditing the resource's
// own policy therefore tells you almost nothing about who can reach it. Deny
// policies are the only mechanism that subtracts, they are separate from allow
// policies, and almost nobody has any.
//
// The other two that matter:
//
//   - **The basic roles are enormous.** roles/editor can modify nearly every
//     resource in the project, including creating service accounts and keys,
//     which makes it a route to everything else. Google's own guidance is not
//     to use them outside development, and they are still the default a
//     surprising amount of the time.
//   - **allAuthenticatedUsers is not "anyone in my organisation".** It is any
//     Google account on Earth, including one created a minute ago. It is
//     public access with an extra step.
//
// The service account key analyzer exists because a downloaded key is the one
// credential in GCP with NO EXPIRY AND NO ROTATION. Everything else is a short
// lived token.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// --- 1. IAM allow policies ----------------------------------------------------

/** The basic roles, with what each one really covers. */
export const BASIC_ROLES: Record<string, string> = {
  "roles/owner": "everything roles/editor covers, plus managing IAM and billing on the project",
  "roles/editor": "modify almost every resource in the project, including creating service accounts and their keys",
  "roles/viewer": "read almost every resource in the project, including configuration that often contains secrets",
};

/** Roles that let a principal act as another identity, which is escalation. */
export const IMPERSONATION_ROLES: Record<string, string> = {
  "roles/iam.serviceAccountTokenCreator": "mint access tokens for any service account it is granted on, taking that account's permissions",
  "roles/iam.serviceAccountUser": "attach a service account to a new resource and run code as it",
  "roles/iam.serviceAccountKeyAdmin": "create a downloadable key for a service account, which is a permanent credential for it",
  "roles/iam.workloadIdentityUser": "exchange an external identity for this service account",
  "roles/iam.securityAdmin": "set IAM policy, so it can grant itself anything",
  "roles/iam.roleAdmin": "define a role containing any permission, then have it granted",
  "roles/resourcemanager.projectIamAdmin": "set project IAM policy, so it can grant itself anything",
};

/** Members that mean the public. */
export const PUBLIC_MEMBERS: Record<string, string> = {
  allUsers: "anyone at all, with no authentication",
  allAuthenticatedUsers: "any Google account in existence, including one created seconds ago. This is not your organisation",
};

export interface Binding { role: string; members: string[]; condition?: unknown }

export const parseIamPolicy = (doc: unknown): Binding[] => {
  const d = isRecord(doc) ? doc : {};
  const raw = Array.isArray(d.bindings) ? d.bindings : [];
  return raw.filter(isRecord).map((b) => ({
    role: typeof b.role === "string" ? b.role : "",
    members: Array.isArray(b.members) ? b.members.filter((m) => typeof m === "string") as string[] : [],
    condition: b.condition,
  }));
};

/** The prefix before the colon, which is the member TYPE. */
export const memberType = (member: string): string => {
  const at = member.indexOf(":");
  return at === -1 ? member : member.slice(0, at);
};

const VALID_MEMBER_TYPES = new Set([
  "user", "serviceAccount", "group", "domain", "principal", "principalSet",
  "principalHierarchy", "deleted", "projectOwner", "projectEditor", "projectViewer",
]);

export function analyzeGcpIamPolicy(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to check", detail: "Paste a GCP IAM allow policy, the JSON from gcloud projects get-iam-policy." }, findings: [] };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (error) {
    return {
      verdict: { ok: false, title: "Not valid JSON", detail: error instanceof Error ? error.message : "The document did not parse." },
      findings: [],
    };
  }

  const bindings = parseIamPolicy(doc);
  if (bindings.length === 0) {
    return {
      verdict: { ok: false, title: "No bindings found", detail: "An allow policy has a bindings array, each entry with a role and a members list." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const push = (x: Finding) => { if (!findings.some((y) => y.id === x.id && y.resource === x.resource)) findings.push(x); };

  for (const b of bindings) {
    // Public members.
    for (const member of b.members) {
      const pub = PUBLIC_MEMBERS[member];
      if (pub === undefined) continue;
      push(f(
        member === "allUsers" ? "GCP-PUBLIC-ALLUSERS" : "GCP-PUBLIC-AUTHENTICATED",
        "critical", "security",
        `${member} is bound to ${b.role}`,
        member,
        `${member} means ${pub}. Whatever ${b.role} grants is therefore granted to that set, and for a storage or BigQuery role that is a data exposure rather than a configuration problem.`,
        member === "allAuthenticatedUsers"
          ? "If you meant everyone in your organisation, use domain:yourdomain.com or a group. allAuthenticatedUsers is public access that merely requires a Google login."
          : "Remove it, and use a signed URL or an authenticated principal instead.",
        `${b.role} -> ${member}`,
      ));
    }

    // Basic roles.
    const basic = BASIC_ROLES[b.role];
    if (basic !== undefined) {
      push(f(
        b.role === "roles/viewer" ? "GCP-BASIC-ROLE-VIEWER" : "GCP-BASIC-ROLE",
        b.role === "roles/viewer" ? "medium" : "high", "security",
        `${b.role} is a basic role, granted to ${b.members.length} member${b.members.length === 1 ? "" : "s"}`,
        b.role,
        `It grants ${basic}. Basic roles predate predefined roles and cover thousands of permissions, so nobody who holds one can tell you what they can actually do.`,
        b.role === "roles/editor"
          ? "roles/editor is also an escalation path: it can create service accounts and keys, so it reaches anything any service account can reach. Replace it with the predefined roles the principal actually uses."
          : "Replace it with predefined roles. Policy Analyzer shows which permissions were used in the last 90 days, which is the practical way to narrow it.",
        b.members.slice(0, 4).join(", "),
      ));
    }

    // Impersonation, which is escalation.
    const imp = IMPERSONATION_ROLES[b.role];
    if (imp !== undefined) {
      push(f(
        "GCP-IMPERSONATION", "high", "security",
        `${b.role} lets ${b.members.length} member${b.members.length === 1 ? "" : "s"} act as another identity`,
        b.role,
        `A principal with this can ${imp}. That makes the rest of their own permissions a floor rather than a ceiling: the effective access is whatever the target identity has.`,
        "Grant it on a SPECIFIC service account rather than at the project level, so it is scoped to the one identity that is meant to be assumed.",
        b.members.slice(0, 4).join(", "),
      ));
    }

    // Member syntax. A wrong prefix is silently accepted by some tooling and
    // matches nothing at evaluation time.
    for (const member of b.members) {
      if (PUBLIC_MEMBERS[member] !== undefined) continue;
      const type = memberType(member);
      if (!member.includes(":")) {
        push(f(
          "GCP-MEMBER-NO-TYPE", "high", "validity",
          `"${member}" has no member type prefix`,
          member,
          "Every member is type:identifier. A bare email address is not a valid member and the binding is rejected, or worse, accepted by a tool that adds a prefix you did not choose.",
          `Write it as user:${member} or serviceAccount:${member}.`,
        ));
        continue;
      }
      if (!VALID_MEMBER_TYPES.has(type)) {
        push(f(
          "GCP-MEMBER-BAD-TYPE", "high", "validity",
          `"${type}" is not a member type GCP recognises`,
          member,
          "The API rejects the policy. The types are user, serviceAccount, group, domain, principal and principalSet, plus the deleted: forms.",
          "Correct the prefix. Note the capital A in serviceAccount, which is the one people get wrong.",
        ));
      }
      if (type === "deleted") {
        push(f(
          "GCP-DELETED-MEMBER", "medium", "reliability",
          "A binding references a deleted principal",
          member,
          "GCP keeps the binding and marks it deleted, with the original unique id. If a new principal is created with the same email it does NOT inherit the binding, so this grants nothing and is only noise. On a service account, though, the binding becomes live again if the account is undeleted.",
          "Remove the binding once you are sure the principal is not coming back.",
        ));
      }
    }
  }

  // Inheritance, stated on every run because it is the thing the policy in
  // front of you cannot show.
  findings.push(f(
    "GCP-INHERITANCE", "info", "security",
    "This policy is not the whole answer: bindings above it are inherited and cannot be revoked here",
    "hierarchy",
    "IAM is additive down the resource hierarchy. A role granted at the organisation or folder level applies to every project beneath it, and a project policy cannot take it away. Auditing a project's own policy tells you what was granted HERE, not who can reach it.",
    "Use the Policy Troubleshooter or Policy Analyzer for effective access. Deny policies are the only mechanism that subtracts, and they are configured separately from allow policies.",
  ));

  const conditioned = bindings.filter((b) => b.condition !== undefined).length;
  if (conditioned > 0) {
    findings.push(f(
      "GCP-CONDITIONS", "info", "validity",
      `${conditioned} binding${conditioned === 1 ? " has" : "s have"} a condition, which this page does not evaluate`,
      "condition",
      "A conditional binding grants the role only when its CEL expression is true, commonly a time bound or a resource name prefix. The condition can narrow a role considerably, and it can also expire and leave the binding granting nothing.",
      "Read the expression. A condition with a timestamp in the past is a binding that does nothing and looks active.",
    ));
  }

  const panel: string[] = [];
  panel.push(`Bindings   ${bindings.length}`);
  panel.push(`Members    ${new Set(bindings.flatMap((b) => b.members)).size} distinct`);
  panel.push("");
  for (const b of bindings) {
    const flag = BASIC_ROLES[b.role] !== undefined ? "  [basic]"
      : IMPERSONATION_ROLES[b.role] !== undefined ? "  [can impersonate]" : "";
    panel.push(`${b.role}${flag}${b.condition !== undefined ? "  [conditional]" : ""}`);
    for (const m of b.members) {
      panel.push(`    ${PUBLIC_MEMBERS[m] !== undefined ? "PUBLIC  " : "        "}${m}`);
    }
  }

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} public binding${criticals === 1 ? "" : "s"} in this policy`
        : `${bindings.length} binding${bindings.length === 1 ? "" : "s"}, nothing public`,
      detail: "Inherited bindings from the organisation, folder or project above are not in this document and cannot be revoked here.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Policy",
  };
}

// --- 2. service account keys --------------------------------------------------

export function analyzeServiceAccountKey(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail: "Paste the JSON of a service account key. Everything happens in this tab and nothing is uploaded, which is the only reason it is safe to paste one anywhere.",
      },
      findings: [],
    };
  }

  let doc: unknown;
  try {
    doc = JSON.parse(input);
  } catch (error) {
    return {
      verdict: { ok: false, title: "Not valid JSON", detail: error instanceof Error ? error.message : "The document did not parse." },
      findings: [],
    };
  }

  if (!isRecord(doc)) {
    return { verdict: { ok: false, title: "Not a key file", detail: "A service account key is a JSON object." }, findings: [] };
  }

  const type = typeof doc.type === "string" ? doc.type : "";
  const email = typeof doc.client_email === "string" ? doc.client_email : "";
  const project = typeof doc.project_id === "string" ? doc.project_id : "";
  const keyId = typeof doc.private_key_id === "string" ? doc.private_key_id : "";
  const hasPrivateKey = typeof doc.private_key === "string" && doc.private_key.includes("PRIVATE KEY");

  if (type === "external_account") {
    return {
      verdict: {
        ok: true,
        title: "This is a workload identity federation config, not a key",
        detail: "It contains no private key. This is the shape to prefer: credentials are exchanged at runtime for short-lived tokens.",
      },
      findings: [f(
        "GCP-KEY-IS-FEDERATION", "info", "security",
        "External account credentials carry no long-lived secret",
        "type",
        "Workload identity federation exchanges an external token, from GitHub Actions, AWS or an OIDC provider, for a short-lived Google access token. There is nothing in this file that works on its own.",
        "Nothing to change. This is what a downloaded key should be replaced with.",
      )],
    };
  }

  if (type !== "service_account" || !hasPrivateKey) {
    return {
      verdict: {
        ok: false,
        title: "That does not look like a service account key",
        detail: 'A key has "type": "service_account" and a private_key field containing a PEM block.',
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // The finding the tool exists for.
  findings.push(f(
    "GCP-KEY-NEVER-EXPIRES", "critical", "security",
    "A downloaded service account key never expires and is not rotated",
    email || "key",
    "This is the only credential in Google Cloud with no lifetime. Every other path, workload identity federation, an attached service account on a VM or a GKE workload, impersonation, produces a token that lasts an hour. A key file works until somebody remembers to delete it, and the usual way anyone finds out it leaked is a bill or a breach notification.",
    "Delete it and use workload identity federation for anything outside Google Cloud, or an attached service account for anything inside it. If a key is genuinely unavoidable, set an organisation policy to expire keys and rotate on a schedule you actually run.",
    `key id ${keyId.slice(0, 8)}...`,
  ));

  findings.push(f(
    "GCP-KEY-IDENTIFY", "info", "reliability",
    `This key belongs to ${email || "an unknown account"}`,
    email || "client_email",
    `The private_key_id is what appears in audit logs and in the console's key list, so it is how you tell WHICH key was used and which to revoke. Project: ${project || "unknown"}.`,
    `Revoke exactly this one with: gcloud iam service-accounts keys delete ${keyId} --iam-account=${email || "SA_EMAIL"}`,
    `private_key_id ${keyId}`,
  ));

  if (/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)) {
    const saProject = email.split("@")[1].split(".")[0];
    if (project !== "" && saProject !== project) {
      findings.push(f(
        "GCP-KEY-CROSS-PROJECT", "medium", "security",
        `The service account lives in ${saProject} and the key names project ${project}`,
        email,
        "A service account from one project used in another is legitimate and is worth noticing: its permissions come from bindings in whichever projects granted it, so the blast radius is not bounded by the project this key claims.",
        "Check where this account holds roles before assuming the key is scoped to one project.",
      ));
    }
  } else if (/@appspot\.gserviceaccount\.com$|@developer\.gserviceaccount\.com$/.test(email)) {
    findings.push(f(
      "GCP-KEY-DEFAULT-SA", "critical", "security",
      "This is a DEFAULT service account, which holds roles/editor on the project unless that was changed",
      email,
      "The App Engine and Compute Engine default service accounts are granted roles/editor at project creation. A key for one is therefore a permanent editor credential for the whole project, including the ability to create more service accounts and more keys.",
      "Never create keys for a default service account. Create a dedicated one with only the roles it needs, and remove roles/editor from the defaults.",
    ));
  }

  if (typeof doc.private_key === "string" && !doc.private_key.includes("\\n") && doc.private_key.includes("\n")) {
    findings.push(f(
      "GCP-KEY-NEWLINES", "info", "validity",
      "The private key contains real newlines rather than escaped ones",
      "private_key",
      "In the file as Google issues it the newlines are escaped as backslash-n inside a JSON string. Real newlines mean the value has been through something that unescaped it, commonly an environment variable round trip, which is where most 'invalid key' errors come from.",
      "Keep the file byte-for-byte as issued, or if it must go through an environment variable, base64 it rather than pasting the PEM.",
    ));
  }

  const panel = [
    `Type          ${type}`,
    `Service acct  ${email || "(missing)"}`,
    `Project       ${project || "(missing)"}`,
    `Key id        ${keyId || "(missing)"}`,
    `Private key   present, ${typeof doc.private_key === "string" ? doc.private_key.length : 0} characters`,
    "",
    "Nothing here was uploaded. The key was parsed in this tab and is not stored,",
    "logged or sent anywhere, which is the only reason pasting one is reasonable.",
    "",
    "Treat a key that has been pasted anywhere less careful than this as leaked.",
  ];

  return {
    verdict: {
      ok: true,
      title: "A permanent credential for " + (email || "a service account"),
      detail: "A downloaded key has no expiry and no automatic rotation. It works until it is explicitly deleted.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Key",
  };
}
