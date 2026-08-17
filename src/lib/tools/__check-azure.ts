// Harness for azure.ts.
//
// The load-bearing claim is that NotActions is a SUBTRACTION rather than a deny,
// and the tool's whole value is saying so on a role that looks like it denies
// something. That finding is asserted in both directions, and the wildcard
// matcher underneath it is asserted against Azure's own semantics: a wildcard
// crosses segment boundaries, so `Microsoft.Compute/*` covers
// `Microsoft.Compute/virtualMachines/read`. A matcher that stopped at the slash
// would silently miss every escalation check.

import {
  analyzeAzureRole, analyzeResourceId, analyzeSas,
  actionMatches, parseResourceId, parseSas, parseRoleDefinition, SAS_PERMISSIONS,
} from "./azure";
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

// --- the wildcard matcher -----------------------------------------------------

ok("an exact action matches", actionMatches("Microsoft.Compute/virtualMachines/read", "microsoft.compute/virtualmachines/read"));
ok("matching is case-insensitive", actionMatches("MICROSOFT.COMPUTE/*", "microsoft.compute/virtualMachines/read"));
// The property that matters: a wildcard crosses slashes.
ok("a wildcard crosses segment boundaries", actionMatches("Microsoft.Compute/*", "microsoft.compute/virtualmachines/read"));
ok("a bare wildcard matches everything", actionMatches("*", "microsoft.authorization/roleassignments/write"));
ok("a mid-pattern wildcard works", actionMatches("Microsoft.*/read", "microsoft.compute/read"));
ok("a non-matching action does not match", !actionMatches("Microsoft.Storage/*", "microsoft.compute/virtualmachines/read"));
ok("a literal is not treated as a regex", !actionMatches("Microsoft.Compute/read", "microsoftxcompute/read"));

// --- role definitions ---------------------------------------------------------

const role = (o: Record<string, unknown>): string => JSON.stringify(o);

ok("empty input is not an error", analyzeAzureRole("").findings.length === 0);
ok("bad JSON is reported", analyzeAzureRole("{oops").verdict.title === "Not valid JSON");
ok("no actions is reported", analyzeAzureRole('{"roleName":"x"}').verdict.title === "No actions found");

// Both export shapes parse: the CLI flat form and the portal nested form.
{
  const flat = parseRoleDefinition({ Name: "x", Actions: ["a"], NotActions: ["b"] });
  ok("the flat CLI shape parses", flat.actions.length === 1 && flat.notActions.length === 1);
  const nested = parseRoleDefinition({ roleName: "x", permissions: [{ actions: ["a", "c"], notActions: ["b"] }] });
  ok("the nested portal shape parses", nested.actions.length === 2 && nested.notActions.length === 1);
  ok("and the name is read from either", nested.name === "x" && flat.name === "x");
}

// THE finding.
{
  const r = analyzeAzureRole(role({
    roleName: "Reader who cannot delete",
    permissions: [{ actions: ["*"], notActions: ["Microsoft.Compute/virtualMachines/delete"] }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  }));
  fires("a role using NotActions", r, "AZ-NOTACTIONS-IS-NOT-DENY");
  ok("and the verdict says it denies nothing", r.verdict.detail.includes("denies nothing"));
  fires("a role with a bare wildcard", r, "AZ-WILDCARD-ACTIONS");
}
// A role WITHOUT NotActions must not fire it.
{
  const r = analyzeAzureRole(role({
    roleName: "Narrow reader",
    permissions: [{ actions: ["Microsoft.Compute/virtualMachines/read"] }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  }));
  silent("a role with no NotActions", r, "AZ-NOTACTIONS-IS-NOT-DENY");
  silent("a narrow role", r, "AZ-WILDCARD-ACTIONS");
  silent("a narrow role", r, "AZ-PRIVILEGE-ESCALATION");
  ok("and nothing critical is raised", !r.findings.some((x) => x.severity === "critical"));
}

// Escalation, reached through a wildcard rather than named directly.
{
  const direct = analyzeAzureRole(role({
    permissions: [{ actions: ["Microsoft.Authorization/roleAssignments/write"] }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  }));
  fires("a role that can assign roles", direct, "AZ-PRIVILEGE-ESCALATION");

  const viaWildcard = analyzeAzureRole(role({
    permissions: [{ actions: ["Microsoft.Authorization/*"] }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  }));
  fires("a wildcard covering role assignment", viaWildcard, "AZ-PRIVILEGE-ESCALATION");

  // NotActions removing it means this ROLE does not grant it, which is the one
  // case where NotActions genuinely changes the answer.
  //
  // BOTH escalation families have to be subtracted. The first version of this
  // removed only Microsoft.Authorization and expected silence, but `*` still
  // grants the managed identity assign action, so the finding fired correctly
  // and the assertion was wrong. That is the tool working, not a bug.
  const removed = analyzeAzureRole(role({
    permissions: [{
      actions: ["*"],
      notActions: ["Microsoft.Authorization/*", "Microsoft.ManagedIdentity/*"],
    }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  }));
  silent("a wildcard with every escalation family subtracted", removed, "AZ-PRIVILEGE-ESCALATION");

  // And subtracting only ONE family must still fire, on the other one.
  const partial = analyzeAzureRole(role({
    permissions: [{ actions: ["*"], notActions: ["Microsoft.Authorization/*"] }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  }));
  fires("a wildcard with only authorization subtracted", partial, "AZ-PRIVILEGE-ESCALATION");
}

{
  fires("no assignableScopes", analyzeAzureRole(role({ permissions: [{ actions: ["a/read"] }] })), "AZ-NO-ASSIGNABLE-SCOPES");
  fires("a management group scope", analyzeAzureRole(role({
    permissions: [{ actions: ["a/read"] }],
    assignableScopes: ["/providers/Microsoft.Management/managementGroups/root"],
  })), "AZ-BROAD-SCOPE");
  silent("a subscription scope", analyzeAzureRole(role({
    permissions: [{ actions: ["a/read"] }],
    assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"],
  })), "AZ-BROAD-SCOPE");
}

// --- resource IDs -------------------------------------------------------------

ok("empty input is not an error", analyzeResourceId("").findings.length === 0);
ok("a non-ID is reported", analyzeResourceId("not-an-id").verdict.title.includes("not an Azure resource ID"));

{
  const p = parseResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg1/providers/Microsoft.Storage/storageAccounts/mystorage")!;
  ok("the subscription is read", p.subscription === "00000000-0000-0000-0000-000000000000");
  ok("the resource group is read", p.resourceGroup === "rg1");
  ok("the provider is read", p.provider === "Microsoft.Storage");
  ok("the type and name pair is read", p.segments[0].type === "storageAccounts" && p.segments[0].name === "mystorage");
  ok("the scope is resource", p.scope === "resource");
}
{
  // A CHILD resource: pairs alternate, so taking the last two segments loses the
  // parent. This is the case hand-written parsing gets wrong.
  const p = parseResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg1/providers/Microsoft.Storage/storageAccounts/acct/blobServices/default/containers/data")!;
  ok("a nested id keeps every pair", p.segments.length === 3);
  ok("the parent is preserved", p.segments[0].name === "acct");
  ok("and the child is last", p.segments[2].type === "containers" && p.segments[2].name === "data");
  fires("a nested resource", analyzeResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg1/providers/Microsoft.Storage/storageAccounts/acct/blobServices/default/containers/data"), "AZ-ID-NESTED");
}
{
  const p = parseResourceId("/providers/Microsoft.Management/managementGroups/contoso")!;
  ok("a management group id parses", p.managementGroup === "contoso" && p.scope === "management group");
}
{
  const p = parseResourceId("/subscriptions/00000000-0000-0000-0000-000000000000")!;
  ok("a subscription scope parses", p.scope === "subscription");
  const rg = parseResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg1")!;
  ok("a resource group scope parses", rg.scope === "resource group");
}
// Casing is irrelevant to Azure, so the parser must not care either.
{
  const lower = parseResourceId("/SUBSCRIPTIONS/00000000-0000-0000-0000-000000000000/RESOURCEGROUPS/rg1/PROVIDERS/Microsoft.Storage/storageAccounts/x")!;
  ok("the parser is case-insensitive on the literal segments", lower.resourceGroup === "rg1" && lower.provider === "Microsoft.Storage");
}
fires("a non-GUID subscription", analyzeResourceId("/subscriptions/my-subscription/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/x"), "AZ-ID-BAD-SUBSCRIPTION");
silent("a GUID subscription", analyzeResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/x"), "AZ-ID-BAD-SUBSCRIPTION");
fires("a resource group ending in a period", analyzeResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg./providers/Microsoft.Storage/storageAccounts/x"), "AZ-ID-RG-TRAILING-DOT");
ok("every parse warns about string comparison", ids(analyzeResourceId("/subscriptions/00000000-0000-0000-0000-000000000000")).includes("AZ-ID-CASE"));

// --- SAS tokens ---------------------------------------------------------------

const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 19) + "Z";
const past = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 19) + "Z";
const farFuture = new Date(Date.now() + 900 * 86400000).toISOString().slice(0, 19) + "Z";

ok("empty input is not an error", analyzeSas("").findings.length === 0);
ok("a token with no signature is reported", analyzeSas("sv=2022-11-02&sp=r").verdict.title === "No signature found");

{
  const t = parseSas(`https://acct.blob.core.windows.net/c/b?sv=2022-11-02&ss=b&srt=o&sp=r&se=${future}&spr=https&sig=abc`);
  ok("an account SAS is identified by ss and srt", t.kind === "account");
  ok("the query string is parsed", t.params.get("sp") === "r");
  ok("a bare query string works too", parseSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&sig=abc`).kind === "service");
  ok("a user delegation SAS is identified by skoid", parseSas(`sv=2022-11-02&skoid=x&sr=b&sp=r&se=${future}&sig=abc`).kind === "user delegation");
}

// The finding this tool exists for.
{
  const r = analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https&sip=10.0.0.1&sig=abc`);
  fires("a service SAS", r, "AZ-SAS-NO-REVOCATION");
  ok("and it is a high severity", r.findings.find((x) => x.id === "AZ-SAS-NO-REVOCATION")?.severity === "high");
  const deleg = analyzeSas(`sv=2022-11-02&skoid=x&sr=b&sp=r&se=${future}&spr=https&sip=10.0.0.1&sig=abc`);
  ok("a user delegation SAS is only medium", deleg.findings.find((x) => x.id === "AZ-SAS-NO-REVOCATION")?.severity === "medium");
}

fires("an expired token", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${past}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-EXPIRED");
fires("a multi-year token", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${farFuture}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-LONG-EXPIRY");
silent("a three day token", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-LONG-EXPIRY");
fires("no expiry", analyzeSas("sv=2022-11-02&sr=b&sp=r&spr=https&sip=1.2.3.4&sig=abc"), "AZ-SAS-NO-EXPIRY");
// A user delegation SAS is capped at seven days.
fires("a delegation SAS over 7 days", analyzeSas(`sv=2022-11-02&skoid=x&sr=b&sp=r&se=${new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 19)}Z&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-DELEGATION-TOO-LONG");
silent("a delegation SAS inside 7 days", analyzeSas(`sv=2022-11-02&skoid=x&sr=b&sp=r&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-DELEGATION-TOO-LONG");

fires("write permissions", analyzeSas(`sv=2022-11-02&sr=b&sp=racwd&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-WRITE-PERMISSIONS");
silent("read only", analyzeSas(`sv=2022-11-02&sr=b&sp=rl&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-WRITE-PERMISSIONS");
fires("no ip restriction", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https&sig=abc`), "AZ-SAS-NO-IP-RANGE");
silent("an ip restriction", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-NO-IP-RANGE");
fires("no protocol restriction", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&sip=1.2.3.4&sig=abc`), "AZ-SAS-HTTP-ALLOWED");
fires("http and https allowed", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https,http&sip=1.2.3.4&sig=abc`), "AZ-SAS-HTTP-ALLOWED");
silent("https only", analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-HTTP-ALLOWED");
fires("service-level resource types", analyzeSas(`sv=2022-11-02&ss=b&srt=sco&sp=r&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-SERVICE-LEVEL");
silent("object-level only", analyzeSas(`sv=2022-11-02&ss=b&srt=o&sp=r&se=${future}&spr=https&sip=1.2.3.4&sig=abc`), "AZ-SAS-SERVICE-LEVEL");

{
  const r = analyzeSas(`sv=2022-11-02&sr=b&sp=rw&se=${future}&spr=https&sip=1.2.3.4&sig=SECRETSIGNATURE`);
  const panel = r.formatted ?? "";
  ok("the panel names the permissions in words", panel.includes("read") && panel.includes("write"));
  ok("the panel says the expiry is UTC", panel.includes("UTC"));
  // The signature is a secret and must never be echoed.
  ok("the signature is never printed", !panel.includes("SECRETSIGNATURE"));
  ok("and not in any finding either", !r.findings.some((x) => [x.title, x.detail, x.fix, x.evidence ?? ""].join(" ").includes("SECRETSIGNATURE")));
  ok("the permission table covers the common letters", ["r", "w", "d", "l", "a", "c"].every((c) => SAS_PERMISSIONS[c] !== undefined));
}

{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const rs = [
    analyzeAzureRole(role({ permissions: [{ actions: ["*"], notActions: ["a/b"] }], assignableScopes: ["/subscriptions/00000000-0000-0000-0000-000000000000"] })),
    analyzeResourceId("/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/x"),
    analyzeSas(`sv=2022-11-02&sr=b&sp=r&se=${future}&spr=https&sig=abc`),
  ];
  ok("no em or en dashes anywhere in the output", !dashes.test(rs.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n")));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} azure checks pass`);
