// Azure: RBAC role definitions, resource IDs, and storage SAS tokens.
//
// Three tools over one file, because all three rest on the same idea that Azure
// gets right and everyone reads wrong: **NotActions is not a deny.**
//
// A role definition grants `Actions` minus `NotActions`. That subtraction
// applies only WITHIN that role. If a second role assignment grants the same
// action, the principal has it, and no amount of NotActions anywhere removes
// it. People read NotActions as a deny rule, write a role that "denies"
// something, and are surprised when Contributor at the subscription level
// grants it anyway. The only thing in Azure RBAC that actually denies is a DENY
// ASSIGNMENT, which you cannot create through RBAC at all: they come from
// Blueprints and managed applications.
//
// The other two:
//
//   - **Scope is inherited downward and is additive.** A role at a management
//     group applies to every subscription under it, and nothing at a lower
//     scope can take it away.
//   - **A SAS token cannot be revoked.** Not without rotating the account key
//     or having issued it under a stored access policy, which almost nobody
//     does. An expiry two years out is a two year credential leak waiting to be
//     found in a log.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string") as string[] : [];

// --- 1. RBAC role definitions -------------------------------------------------

/**
 * Actions that let a principal grant themselves more, which is the whole game.
 * Matched case-insensitively against the wildcard-expanded action set.
 */
const ESCALATION_ACTIONS = [
  { pattern: "microsoft.authorization/roleassignments/write", why: "can assign any role to anyone, including Owner to itself" },
  { pattern: "microsoft.authorization/roledefinitions/write", why: "can create a role granting anything, then assign it" },
  { pattern: "microsoft.authorization/elevateaccess/action", why: "grants User Access Administrator at the root management group" },
  { pattern: "microsoft.managedidentity/userassignedidentities/assign/action", why: "can attach an identity with more permissions to a resource it controls" },
];

/** Whether an Azure action pattern with wildcards covers a concrete action. */
export const actionMatches = (pattern: string, action: string): boolean => {
  const p = pattern.toLowerCase();
  const a = action.toLowerCase();
  if (p === a) return true;
  if (!p.includes("*")) return false;
  // Azure wildcards match across segments, so Microsoft.Compute/* covers
  // Microsoft.Compute/virtualMachines/read. Escape everything else.
  const rx = new RegExp("^" + p.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return rx.test(a);
};

export interface RoleDefinition {
  name?: string;
  actions: string[];
  notActions: string[];
  dataActions: string[];
  notDataActions: string[];
  scopes: string[];
}

export const parseRoleDefinition = (doc: unknown): RoleDefinition => {
  const d = isRecord(doc) ? doc : {};
  // The portal exports a role with the permissions nested, the CLI exports it
  // flat. Both arrive here, so both are read.
  const perms = Array.isArray(d.permissions) && isRecord(d.permissions[0])
    ? d.permissions[0] as Record<string, unknown>
    : d;
  return {
    name: typeof d.roleName === "string" ? d.roleName : typeof d.Name === "string" ? d.Name : undefined,
    actions: strList(perms.actions ?? perms.Actions),
    notActions: strList(perms.notActions ?? perms.NotActions),
    dataActions: strList(perms.dataActions ?? perms.DataActions),
    notDataActions: strList(perms.notDataActions ?? perms.NotDataActions),
    scopes: strList(d.assignableScopes ?? d.AssignableScopes),
  };
};

export function analyzeAzureRole(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to check", detail: "Paste an Azure role definition as JSON." }, findings: [] };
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

  const role = parseRoleDefinition(doc);
  const findings: Finding[] = [];

  if (role.actions.length === 0 && role.dataActions.length === 0) {
    return {
      verdict: { ok: false, title: "No actions found", detail: "A role definition needs an actions or dataActions list, either at the top level or inside permissions[0]." },
      findings: [],
    };
  }

  // THE finding. NotActions reads as a deny and is a subtraction.
  if (role.notActions.length > 0 || role.notDataActions.length > 0) {
    findings.push(f(
      "AZ-NOTACTIONS-IS-NOT-DENY", "high", "security",
      `${role.notActions.length + role.notDataActions.length} NotActions entries, which subtract from THIS role and deny nothing`,
      "notActions",
      "NotActions removes permissions from this role's own Actions. It is not a deny rule: if the same principal holds another assignment granting the action, they have it, and this role cannot take it away. A custom role built to withhold something from a user who is also Contributor withholds nothing.",
      "To actually prevent an action, remove the other assignments that grant it. Azure's only real deny is a DENY ASSIGNMENT, and those come from Blueprints or managed applications rather than from RBAC.",
      [...role.notActions, ...role.notDataActions].slice(0, 5).join(", "),
    ));
  }

  // A bare wildcard is Owner in all but name.
  if (role.actions.some((a) => a.trim() === "*")) {
    findings.push(f(
      "AZ-WILDCARD-ACTIONS", "critical", "security",
      "Actions contains a bare wildcard, so this role grants everything on the control plane",
      "actions",
      "That is Owner, minus whatever NotActions removes from this role alone. Since NotActions is not a deny, another assignment can restore any of it.",
      "List the resource providers the role genuinely needs. Microsoft.Compute/* is still broad and is at least bounded.",
    ));
  }

  // Escalation.
  const all = [...role.actions, ...role.dataActions];
  for (const esc of ESCALATION_ACTIONS) {
    if (!all.some((a) => actionMatches(a, esc.pattern))) continue;
    const notRemoved = !role.notActions.some((n) => actionMatches(n, esc.pattern));
    if (!notRemoved) continue;
    findings.push(f(
      "AZ-PRIVILEGE-ESCALATION", "critical", "security",
      `This role can escalate: ${esc.pattern}`,
      esc.pattern,
      `A principal with this ${esc.why}. Any bound on the rest of the role is therefore advisory: the holder can grant themselves whatever was left out.`,
      "Remove it. If a role genuinely needs to manage assignments, scope it as tightly as possible and treat it as equivalent to Owner at that scope.",
    ));
  }

  // Data plane against control plane, which people conflate.
  if (role.actions.length > 0 && role.dataActions.length === 0
    && role.actions.some((a) => /storage|keyvault/i.test(a))) {
    findings.push(f(
      "AZ-NO-DATA-ACTIONS", "info", "validity",
      "Control-plane actions only, so this role manages the resource and cannot read the data in it",
      "dataActions",
      "Azure separates the two. Actions cover the resource itself, creating a storage account or reading its configuration. DataActions cover the contents, reading a blob or a secret. A role with Storage Account Contributor cannot read a blob, which is usually a surprise in both directions.",
      "Add dataActions if the role needs the contents. Note that a control-plane role able to read account keys reaches the data anyway, which is why key access matters more than it looks.",
    ));
  }

  if (role.scopes.length === 0) {
    findings.push(f(
      "AZ-NO-ASSIGNABLE-SCOPES", "high", "validity",
      "No assignableScopes, so the definition is rejected",
      "assignableScopes",
      "Azure requires at least one. It bounds where the role may be assigned, not what it grants: a role assignable at a subscription still grants its actions on everything under whichever scope it is actually assigned to.",
      "Add the narrowest scope that works, such as a specific subscription or resource group ID.",
    ));
  } else if (role.scopes.some((s) => s === "/" || /^\/providers\/Microsoft\.Management\/managementGroups\//i.test(s))) {
    findings.push(f(
      "AZ-BROAD-SCOPE", "medium", "security",
      "assignableScopes includes the root or a management group",
      "assignableScopes",
      "Anything assigned at a management group applies to every subscription beneath it, and inheritance is additive: no assignment at a lower scope can remove it. That is a large blast radius for a custom role.",
      "Scope to the subscriptions that need it. A role assignable everywhere will eventually be assigned everywhere.",
      role.scopes.join(", "),
    ));
  }

  const panel = [
    `Role            ${role.name ?? "(unnamed)"}`,
    `Actions         ${role.actions.length}`,
    `NotActions      ${role.notActions.length}  (subtracts from THIS role only)`,
    `DataActions     ${role.dataActions.length}`,
    `NotDataActions  ${role.notDataActions.length}`,
    `Assignable at   ${role.scopes.length} scope${role.scopes.length === 1 ? "" : "s"}`,
    "",
    "Actions:",
    ...role.actions.slice(0, 12).map((a) => `  ${a}`),
    ...(role.actions.length > 12 ? [`  ... and ${role.actions.length - 12} more`] : []),
    ...(role.notActions.length > 0 ? ["", "NotActions, removed from this role and denied nowhere:"] : []),
    ...role.notActions.slice(0, 8).map((a) => `  ${a}`),
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that make this role equivalent to Owner`
        : `${role.actions.length} actions, ${role.notActions.length} subtracted`,
      detail: role.notActions.length > 0
        ? "NotActions subtracts from this role and denies nothing. Another assignment granting the same action still grants it."
        : "Effective permissions are the actions listed, at whatever scope the role is assigned.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Role",
  };
}

// --- 2. resource IDs ----------------------------------------------------------

export interface AzureResourceId {
  subscription?: string;
  resourceGroup?: string;
  managementGroup?: string;
  provider?: string;
  /** Alternating type and name pairs, so a child resource keeps its parent. */
  segments: Array<{ type: string; name: string }>;
  scope: "tenant" | "management group" | "subscription" | "resource group" | "resource";
}

export const parseResourceId = (raw: string): AzureResourceId | null => {
  const id = raw.trim().replace(/^"|"$/g, "");
  if (!id.startsWith("/")) return null;
  const parts = id.split("/").filter(Boolean);

  const out: AzureResourceId = { segments: [], scope: "tenant" };
  let i = 0;

  if (parts[0]?.toLowerCase() === "providers" && parts[1]?.toLowerCase() === "microsoft.management"
    && parts[2]?.toLowerCase() === "managementgroups") {
    out.managementGroup = parts[3];
    out.scope = "management group";
    return out;
  }

  if (parts[i]?.toLowerCase() === "subscriptions") {
    out.subscription = parts[i + 1];
    out.scope = "subscription";
    i += 2;
  }
  if (parts[i]?.toLowerCase() === "resourcegroups") {
    out.resourceGroup = parts[i + 1];
    out.scope = "resource group";
    i += 2;
  }
  if (parts[i]?.toLowerCase() === "providers") {
    out.provider = parts[i + 1];
    i += 2;
    // Everything after the provider is type/name pairs. A child resource is
    // another pair, which is why a nested id has more than one.
    while (i + 1 < parts.length) {
      out.segments.push({ type: parts[i], name: parts[i + 1] });
      i += 2;
    }
    if (out.segments.length > 0) out.scope = "resource";
  }
  if (out.subscription === undefined && out.managementGroup === undefined && out.provider === undefined) return null;
  return out;
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function analyzeResourceId(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to parse", detail: "Paste an Azure resource ID, starting with a slash." }, findings: [] };
  }

  const parsed = parseResourceId(input);
  if (parsed === null) {
    return {
      verdict: {
        ok: false,
        title: "That is not an Azure resource ID",
        detail: "An ID starts with /subscriptions/, or /providers/Microsoft.Management/managementGroups/ for a management group scope.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  if (parsed.subscription !== undefined && !GUID.test(parsed.subscription)) {
    findings.push(f(
      "AZ-ID-BAD-SUBSCRIPTION", "high", "validity",
      `"${parsed.subscription}" is not a subscription GUID`,
      "subscription",
      "A subscription id is always a GUID. A name or an alias in this position means the ID was assembled by hand rather than read from the API, and it will be rejected wherever it is used as a scope.",
      "Take the ID from az resource show or from the portal's JSON view rather than constructing it.",
    ));
  }

  // A resource ID with an odd number of trailing segments has a type with no
  // name, which is the shape of a COLLECTION rather than a resource.
  if (parsed.provider !== undefined && parsed.segments.length === 0) {
    findings.push(f(
      "AZ-ID-COLLECTION", "info", "validity",
      "This addresses a resource type rather than a specific resource",
      "scope",
      "A provider with no type and name pair after it is a collection: it names where resources of that type live rather than one of them. That is valid as a scope for some operations and not as a target.",
      "Add the type and name if you meant a specific resource.",
    ));
  }

  if (parsed.segments.length > 1) {
    findings.push(f(
      "AZ-ID-NESTED", "info", "validity",
      `A child resource, nested ${parsed.segments.length} levels deep`,
      parsed.segments.map((s) => s.type).join("/"),
      "Everything after the provider is alternating type and name pairs, so a child carries its parent's name in the middle of the ID. Splitting on slashes and taking the last two segments gets the child and loses the parent, which is where most hand-written ID parsing goes wrong.",
      "Parse in pairs from the provider onward rather than from the end.",
    ));
  }

  if (parsed.resourceGroup !== undefined && parsed.resourceGroup.endsWith(".")) {
    findings.push(f(
      "AZ-ID-RG-TRAILING-DOT", "high", "validity",
      "The resource group name ends in a period, which Azure rejects",
      "resourceGroup",
      "Resource group names may contain periods but must not end with one. It is one of the few naming rules that is easy to hit by generating a name from a domain.",
      "Strip the trailing period.",
    ));
  }

  findings.push(f(
    "AZ-ID-CASE", "info", "validity",
    "Comparing resource IDs as strings is unsafe",
    "case",
    "The subscription GUID, the literal segments and the provider namespace are all case-insensitive to Azure, and different APIs return different casing for the same resource: resourceGroups and resourcegroups both appear in real responses. A string equality check on two IDs for the same resource can therefore be false.",
    "Compare case-insensitively, or normalise through the SDK's resource identifier type before comparing.",
  ));

  const panel = [
    `Scope            ${parsed.scope}`,
    ...(parsed.managementGroup !== undefined ? [`Management group ${parsed.managementGroup}`] : []),
    ...(parsed.subscription !== undefined ? [`Subscription     ${parsed.subscription}`] : []),
    ...(parsed.resourceGroup !== undefined ? [`Resource group   ${parsed.resourceGroup}`] : []),
    ...(parsed.provider !== undefined ? [`Provider         ${parsed.provider}`] : []),
    ...(parsed.segments.length > 0 ? ["", "Resource path, in type and name pairs:"] : []),
    ...parsed.segments.map((s, i) => `  ${i === 0 ? "" : "child "}${s.type} = ${s.name}`),
  ];

  return {
    verdict: {
      ok: true,
      title: `${parsed.scope} scope`,
      detail: parsed.segments.length > 0
        ? `${parsed.segments[parsed.segments.length - 1].type} named ${parsed.segments[parsed.segments.length - 1].name}`
        : "No specific resource named, so this addresses a scope rather than a thing.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Parsed",
  };
}

// --- 3. storage SAS tokens ----------------------------------------------------

/** SAS permission letters, per the Azure Storage documentation. */
export const SAS_PERMISSIONS: Record<string, string> = {
  r: "read", a: "add", c: "create", w: "write", d: "delete", x: "delete version",
  l: "list", t: "tags", m: "move", e: "execute", o: "ownership", p: "permissions",
  i: "set immutability policy", y: "permanent delete", f: "filter by tags", u: "update",
};

export interface SasToken {
  params: Map<string, string>;
  kind: "account" | "service" | "user delegation" | "unknown";
}

export const parseSas = (raw: string): SasToken => {
  const text = raw.trim();
  const query = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text;
  const params = new Map<string, string>();
  for (const pair of query.split("&")) {
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    params.set(pair.slice(0, eq).trim().toLowerCase(), decodeURIComponent(pair.slice(eq + 1)));
  }
  const kind: SasToken["kind"] = params.has("skoid")
    ? "user delegation"
    : params.has("ss") && params.has("srt")
      ? "account"
      : params.has("sr") || params.has("si")
        ? "service"
        : "unknown";
  return { params, kind };
};

export function analyzeSas(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to decode", detail: "Paste a SAS URL or just the query string." }, findings: [] };
  }

  const sas = parseSas(input);
  const p = sas.params;
  if (!p.has("sig")) {
    return {
      verdict: {
        ok: false,
        title: "No signature found",
        detail: "A SAS token always carries sig. Paste the whole query string, including everything after the question mark.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const now = new Date();
  const expiry = p.has("se") ? new Date(p.get("se")!) : undefined;
  const start = p.has("st") ? new Date(p.get("st")!) : undefined;
  const perms = (p.get("sp") ?? "").toLowerCase();

  // The one that matters most.
  findings.push(f(
    "AZ-SAS-NO-REVOCATION", sas.kind === "user delegation" ? "medium" : "high", "security",
    sas.kind === "user delegation"
      ? "A user delegation SAS can be revoked by revoking the delegation key"
      : "This SAS cannot be revoked without rotating the account key",
    sas.kind,
    sas.kind === "user delegation"
      ? "It is signed with a key obtained from Entra ID rather than the account key, so revoking that key invalidates every SAS signed with it. It is also capped at seven days, which bounds the damage on its own."
      : "An account or service SAS is signed with the storage account key. Once issued there is no way to invalidate it except rotating that key, which breaks every other client using it at the same time. The exception is a SAS issued under a stored access policy, which can be revoked by deleting the policy, and almost nobody uses one.",
    sas.kind === "user delegation"
      ? "Nothing to change. This is the shape to prefer."
      : "Prefer a user delegation SAS, signed with an Entra ID key. If you must use an account key, issue the SAS under a stored access policy (si) so it can be revoked.",
  ));

  if (expiry !== undefined && !Number.isNaN(expiry.getTime())) {
    const days = (expiry.getTime() - now.getTime()) / 86400000;
    if (days < 0) {
      findings.push(f(
        "AZ-SAS-EXPIRED", "info", "validity",
        `Expired ${Math.abs(days).toFixed(0)} days ago, on ${expiry.toISOString().slice(0, 10)}`,
        "se",
        "Requests with this token now fail with 403 AuthenticationFailed, which reads as a permissions problem rather than an expiry.",
        "Issue a new one. The expiry is always UTC regardless of where it was generated.",
      ));
    } else if (days > 365) {
      findings.push(f(
        "AZ-SAS-LONG-EXPIRY", "critical", "security",
        `Valid for another ${Math.round(days)} days, until ${expiry.toISOString().slice(0, 10)}`,
        "se",
        "Combined with there being no revocation, a multi-year SAS is a multi-year credential. These end up in logs, in mobile app bundles and in support tickets, and they keep working long after everyone has forgotten they exist.",
        "Hours or days, not years. If a long-lived credential is genuinely needed, that is what a managed identity is for.",
        `se=${p.get("se")}`,
      ));
    } else if (days > 7 && sas.kind === "user delegation") {
      findings.push(f(
        "AZ-SAS-DELEGATION-TOO-LONG", "high", "validity",
        `A user delegation SAS is capped at 7 days and this one claims ${Math.round(days)}`,
        "se",
        "The service rejects the request rather than truncating the lifetime, so this token does not work at all.",
        "Reduce the expiry to within seven days of the delegation key's start.",
      ));
    }
  } else {
    findings.push(f(
      "AZ-SAS-NO-EXPIRY", "critical", "security",
      "No expiry, so this token is valid until the account key is rotated",
      "se",
      "se is required on every SAS. Its absence means either a malformed token or one truncated in transit, and a token without a bounded lifetime is a permanent credential.",
      "Always set se, and set it in hours rather than months.",
    ));
  }

  if (start !== undefined && !Number.isNaN(start.getTime()) && start.getTime() > now.getTime()) {
    findings.push(f(
      "AZ-SAS-NOT-YET-VALID", "high", "validity",
      `Not valid until ${start.toISOString().slice(0, 16).replace("T", " ")} UTC`,
      "st",
      "Requests before the start time fail exactly like an expired token. Clock skew between the issuer and Azure makes a start time set to now a real source of intermittent 403s.",
      "Either omit st or set it a few minutes in the past.",
    ));
  }

  const writeLike = [..."acwdxupy"].filter((c) => perms.includes(c));
  if (writeLike.length > 0) {
    findings.push(f(
      "AZ-SAS-WRITE-PERMISSIONS", "high", "security",
      `Grants ${writeLike.map((c) => SAS_PERMISSIONS[c] ?? c).join(", ")}`,
      "sp",
      "A token handed to a browser or an external partner that can write, delete or change permissions is a much larger problem than one that can read. Delete in particular is not recoverable without soft delete enabled on the account.",
      `Issue read-only tokens where read is what is needed: sp=r${perms.includes("l") ? "l" : ""}.`,
      `sp=${perms}`,
    ));
  }

  if (!p.has("sip")) {
    findings.push(f(
      "AZ-SAS-NO-IP-RANGE", "medium", "security",
      "No sip, so the token works from anywhere on the internet",
      "sip",
      "A SAS is a bearer credential: whoever holds the string has the access. Restricting it to the address range that should be using it turns a leaked token into a token that mostly does not work.",
      "Add sip with the caller's address or range where the caller is known. Note that it will not work through a NAT whose address changes.",
    ));
  }

  // Split on the comma rather than substring matching. The valid values are
  // `https` and `https,http`, and `"https,http".includes("http,")` is FALSE
  // because the only "http," in that string is the front of "https,". The
  // substring test therefore passed the one value it most needed to catch.
  const protocol = (p.get("spr") ?? "").toLowerCase();
  const protocols = protocol.split(",").map((x) => x.trim()).filter(Boolean);
  if (protocols.length === 0 || protocols.includes("http")) {
    findings.push(f(
      "AZ-SAS-HTTP-ALLOWED", "high", "security",
      protocol === "" ? "No spr, so plain HTTP is permitted" : `spr=${protocol} permits plain HTTP`,
      "spr",
      "The token is in the query string, so a single request over HTTP puts the whole credential on the wire in the clear, and into every proxy log along the way.",
      "Set spr=https.",
    ));
  }

  if (sas.kind === "account" && (p.get("srt") ?? "").toLowerCase().includes("s")) {
    findings.push(f(
      "AZ-SAS-SERVICE-LEVEL", "high", "security",
      "srt includes s, so this token has service-level access",
      "srt",
      "Service-level operations include listing every container in the account and reading its properties. A token intended for one blob that carries s can enumerate everything the account holds.",
      "Use srt=o for a single object, or srt=co if listing within a container is needed.",
    ));
  }

  const panel = [
    `Type          ${sas.kind} SAS`,
    `Version       ${p.get("sv") ?? "(none)"}`,
    `Permissions   ${perms || "(none)"}  ${[...perms].map((c) => SAS_PERMISSIONS[c]).filter(Boolean).join(", ")}`,
    `Start         ${p.get("st") ?? "(immediately)"}`,
    `Expiry        ${p.get("se") ?? "(none)"}  UTC`,
    `Protocol      ${p.get("spr") ?? "(http and https)"}`,
    `IP range      ${p.get("sip") ?? "(anywhere)"}`,
    ...(p.has("ss") ? [`Services      ${p.get("ss")}`] : []),
    ...(p.has("srt") ? [`Resource types ${p.get("srt")}`] : []),
    ...(p.has("sr") ? [`Resource      ${p.get("sr")}`] : []),
    ...(p.has("si") ? [`Stored policy ${p.get("si")}  (revocable)`] : []),
    "",
    "The signature is not shown and is not verified: that needs the account key,",
    "which nothing on this site will ever ask for.",
  ];

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} serious problem${criticals === 1 ? "" : "s"} with this token`
        : `${sas.kind} SAS granting ${[...perms].map((c) => SAS_PERMISSIONS[c]).filter(Boolean).join(", ") || "nothing"}`,
      detail: expiry !== undefined && !Number.isNaN(expiry.getTime())
        ? `Expires ${expiry.toISOString().slice(0, 16).replace("T", " ")} UTC.`
        : "No expiry found on this token.",
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Token",
  };
}
