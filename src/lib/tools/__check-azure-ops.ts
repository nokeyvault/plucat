// Harness for azure-naming.ts and azure-storage.ts.
//
// The naming half is a table of rules, so the checks that matter are the ones
// where two types DISAGREE: a storage account rejects the hyphen a key vault
// requires, an ACR rejects both, and a resource group accepts characters none
// of them do. A rule table is easy to get subtly wrong in a way that passes any
// check written against one type.
//
// The storage half turns on one piece of arithmetic, the early deletion
// penalty, and it is asserted at the boundary in both directions: exactly the
// minimum is free, one day short is not. That boundary is the whole finding,
// and an off-by-one there would report a penalty on the most common correct
// policy there is.

import {
  validateAzureNames, AZURE_NAME_RULES,
} from "./azure-naming";
import {
  analyzeBlobLifecyclePolicy, parseLifecyclePolicy, earlyDeletionDays,
  analyzeStorageAccount, parseStorageAccount,
  MINIMUM_DAYS, TIER_ACTIONS, MAX_RULES,
} from "./azure-storage";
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

// =============================================================================
// azure-naming.ts
// =============================================================================

const name = (line: string) => validateAzureNames(line);
/** True when a name produces no problem findings of its own. */
const legal = (line: string): boolean =>
  validateAzureNames(line).findings.every((x) => x.id.startsWith("AZNAME_GLOBAL") || x.id === "AZNAME_KV_SOFT_DELETE");

ok("empty input is not an error", validateAzureNames("").findings.length === 0);
ok("a line with no type is reported", ids(name("just-a-name")).includes("AZNAME_UNKNOWN_TYPE"));
ok("an unknown type is reported", ids(name("elasticbeanstalk: thing")).includes("AZNAME_UNKNOWN_TYPE"));
ok("a comment is skipped", validateAzureNames("# storage: BAD_NAME").verdict.ok === false);

// --- where the types disagree, which is the point of a per-type table ------------
{
  // A hyphen: legal in a key vault, illegal in a storage account, illegal in an ACR.
  ok("a storage account rejects a hyphen", !legal("storage: my-storage"));
  ok("a key vault accepts a hyphen", legal("keyvault: my-vault"));
  ok("a container registry rejects a hyphen", !legal("acr: my-registry"));
  // Uppercase: legal in a key vault and a web app, illegal in a storage account
  // and a blob container and a SQL server.
  ok("a key vault accepts uppercase", legal("keyvault: MyVault"));
  ok("a web app accepts uppercase", legal("webapp: MyApp"));
  ok("a storage account rejects uppercase", !legal("storage: MyStorage"));
  ok("a blob container rejects uppercase", !legal("container: MyContainer"));
  ok("a SQL server rejects uppercase", !legal("sqlserver: MyServer"));
  // An underscore: legal in AKS and a resource group and a VM, illegal everywhere
  // that becomes a DNS label.
  ok("AKS accepts an underscore", legal("aks: my_cluster"));
  ok("a resource group accepts an underscore", legal("resourcegroup: rg_prod"));
  ok("a VM accepts an underscore", legal("vm: web_01"));
  ok("a web app rejects an underscore", !legal("webapp: my_app"));
}

// --- length, at the boundary in both directions ------------------------------------
{
  const rule = AZURE_NAME_RULES.storage;
  ok("a storage account at the minimum is legal", legal(`storage: ${"a".repeat(rule.min)}`));
  ok("one below the minimum is not", !legal(`storage: ${"a".repeat(rule.min - 1)}`));
  ok("at the maximum is legal", legal(`storage: ${"a".repeat(rule.max)}`));
  ok("one above the maximum is not", !legal(`storage: ${"a".repeat(rule.max + 1)}`));
  // ACR's minimum is 5, which is higher than the storage account's 3, and a
  // shared minimum would pass a check written against either one alone.
  ok("an ACR minimum is 5 rather than 3", AZURE_NAME_RULES.acr.min === 5);
  ok("a four character ACR name is illegal", !legal("acr: abcd"));
  ok("a five character ACR name is legal", legal("acr: abcde"));
}

// --- the Windows VM limit, which is the same type with two answers -------------------
{
  const sixteen = "a".repeat(16);
  const r = name(`vm: ${sixteen}`);
  fires("a 16 character VM name", r, "AZNAME_VM_WINDOWS_LENGTH");
  ok("and it is not reported as a length error, because 16 is legal on Linux",
    !ids(r).includes("AZNAME_LENGTH"));
  silent("a 15 character VM name", name(`vm: ${"a".repeat(15)}`), "AZNAME_VM_WINDOWS_LENGTH");
  // 65 is over the Linux limit too, so that one IS a hard length error.
  ok("a 65 character VM name is a length error", ids(name(`vm: ${"a".repeat(65)}`)).includes("AZNAME_LENGTH"));
}

// --- the per-type rules beyond characters ---------------------------------------------
fires("a key vault starting with a digit", name("keyvault: 1vault"), "AZNAME_KV_START");
fires("a key vault with two hyphens", name("keyvault: my--vault"), "AZNAME_KV_DOUBLE_HYPHEN");
silent("a key vault with one hyphen", name("keyvault: my-vault"), "AZNAME_KV_DOUBLE_HYPHEN");
fires("a resource group ending in a period", name("resourcegroup: rg-prod."), "AZNAME_RG_TRAILING_PERIOD");
silent("a resource group with a period inside", name("resourcegroup: rg.prod.eu"), "AZNAME_RG_TRAILING_PERIOD");
fires("a VM ending in a hyphen", name("vm: web-"), "AZNAME_VM_TRAILING");
fires("a web app starting with a hyphen", name("webapp: -app"), "AZNAME_WEBAPP_CHARS_EDGE");
fires("an AKS cluster ending in an underscore", name("aks: cluster_"), "AZNAME_AKS_EDGE");
fires("a Service Bus namespace starting with a digit", name("servicebus: 1namespace"), "AZNAME_SB_START");
{
  // Unicode letters are legal in a resource group and nowhere else here, which
  // is why that rule is written against a letter class rather than an ASCII range.
  ok("a resource group accepts a unicode letter", legal("resourcegroup: rg-prod-é"));
  ok("a storage account does not", !legal("storage: prodé"));
}

// --- the two facts the table carries ----------------------------------------------------
{
  const r = name("storage: mystorageprod");
  fires("a globally unique type", r, "AZNAME_GLOBAL_UNIQUENESS");
  silent("a type scoped to the resource group", name("vm: web01"), "AZNAME_GLOBAL_UNIQUENESS");
  ok("and the panel names the DNS suffix in the finding",
    (r.findings.find((x) => x.id === "AZNAME_GLOBAL_UNIQUENESS")?.evidence ?? "").includes("blob.core.windows.net"));
}
fires("a key vault", name("keyvault: my-vault"), "AZNAME_KV_SOFT_DELETE");
silent("no key vault", name("storage: mystorageprod"), "AZNAME_KV_SOFT_DELETE");
{
  const r = validateAzureNames("storage: mystorage\nvm: web01");
  ok("the panel lists every name", (r.formatted ?? "").includes("mystorage") && (r.formatted ?? "").includes("web01"));
  ok("with its length", (r.formatted ?? "").includes(" 9  ok"));
  ok("and the verdict counts them", r.verdict.title.includes("2 names checked"));
}

// =============================================================================
// azure-storage.ts
// =============================================================================

/** The minimum-duration table, which every finding here is derived from. */
ok("cool is 30 days", MINIMUM_DAYS.cool === 30);
ok("cold is 90 days", MINIMUM_DAYS.cold === 90);
ok("archive is 180 days", MINIMUM_DAYS.archive === 180);
ok("tierToArchive maps to archive", TIER_ACTIONS.tierToArchive === "archive");

// --- the boundary, in both directions ------------------------------------------------------
ok("exactly the minimum costs nothing", earlyDeletionDays("archive", 180) === 0);
ok("one day short costs one day", earlyDeletionDays("archive", 179) === 1);
ok("one day over costs nothing", earlyDeletionDays("archive", 181) === 0);
ok("thirty days in archive costs 150", earlyDeletionDays("archive", 30) === 150);
ok("a tier with no minimum costs nothing", earlyDeletionDays("hot", 1) === 0);
ok("cool at exactly 30 costs nothing", earlyDeletionDays("cool", 30) === 0);
ok("cool at 29 costs one day", earlyDeletionDays("cool", 29) === 1);

const policy = (...rules: unknown[]) => analyzeBlobLifecyclePolicy(JSON.stringify({ rules }));
const rule = (name: string, actions: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  name, enabled: true, type: "Lifecycle",
  definition: {
    filters: { blobTypes: ["blockBlob"], prefixMatch: ["logs/"], ...(over.filters as object ?? {}) },
    actions,
  },
  ...over,
});

ok("empty input is not an error", analyzeBlobLifecyclePolicy("").findings.length === 0);
ok("unparseable JSON is reported", ids(analyzeBlobLifecyclePolicy("{oops")).includes("BLOB-LC-PARSE"));

// --- the three paste shapes ------------------------------------------------------------------
{
  const inner = [rule("r", { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } })];
  ok("a bare rules object parses", parseLifecyclePolicy(JSON.stringify({ rules: inner })).rules.length === 1);
  ok("a policy wrapper parses", parseLifecyclePolicy(JSON.stringify({ policy: { rules: inner } })).rules.length === 1);
  ok("the REST properties shape parses", parseLifecyclePolicy(JSON.stringify({ properties: { policy: { rules: inner } } })).rules.length === 1);
  ok("a plain array parses", parseLifecyclePolicy(JSON.stringify(inner)).rules.length === 1);
}

// --- THE finding, at the boundary -------------------------------------------------------------
{
  // Archive on day 60, delete on day 90: 30 days in a tier with a 180 day
  // minimum, so 150 days are billed for nothing.
  const r = policy(rule("archive-then-delete", {
    baseBlob: {
      tierToArchive: { daysAfterModificationGreaterThan: 60 },
      delete: { daysAfterModificationGreaterThan: 90 },
    },
  }));
  fires("archiving 30 days before a delete", r, "BLOB-LC-EARLY-DELETION");
  ok("and it names the shortfall",
    (r.findings.find((x) => x.id === "BLOB-LC-EARLY-DELETION")?.evidence ?? "").includes("minimum 180"));

  // Delete on day 240 instead: exactly 180 days in archive, so no penalty. This
  // is the direction that matters, because a false positive here would fire on
  // every correct archive policy there is.
  silent("archiving exactly 180 days before a delete", policy(rule("ok", {
    baseBlob: {
      tierToArchive: { daysAfterModificationGreaterThan: 60 },
      delete: { daysAfterModificationGreaterThan: 240 },
    },
  })), "BLOB-LC-EARLY-DELETION");
  fires("one day short of the minimum", policy(rule("short", {
    baseBlob: {
      tierToArchive: { daysAfterModificationGreaterThan: 60 },
      delete: { daysAfterModificationGreaterThan: 239 },
    },
  })), "BLOB-LC-EARLY-DELETION");

  // A tier with no exit has no penalty, because the blob never leaves.
  silent("archiving with no delete", policy(rule("forever", {
    baseBlob: { tierToArchive: { daysAfterModificationGreaterThan: 60 } },
  })), "BLOB-LC-EARLY-DELETION");

  // An intermediate tier's penalty is measured against the NEXT TRANSITION, not
  // against the delete. Cool on day 30, archive on day 45, delete on day 400:
  // the blob spends 15 days in cool against a 30 day minimum, and measuring to
  // the delete instead would give 370 days and report nothing.
  fires("a short stay in cool before archiving", policy(rule("short-cool", {
    baseBlob: {
      tierToCool: { daysAfterModificationGreaterThan: 30 },
      tierToArchive: { daysAfterModificationGreaterThan: 45 },
      delete: { daysAfterModificationGreaterThan: 400 },
    },
  })), "BLOB-LC-EARLY-DELETION");

  // Cool for exactly 30 days before archiving is correct and common.
  silent("cool for exactly its minimum", policy(rule("staged", {
    baseBlob: {
      tierToCool: { daysAfterModificationGreaterThan: 30 },
      tierToArchive: { daysAfterModificationGreaterThan: 60 },
      delete: { daysAfterModificationGreaterThan: 240 },
    },
  })), "BLOB-LC-EARLY-DELETION");
}

// --- transitions that go the wrong way -----------------------------------------------------------
fires("archive then cool", policy(rule("backwards", {
  baseBlob: {
    tierToArchive: { daysAfterModificationGreaterThan: 30 },
    tierToCool: { daysAfterModificationGreaterThan: 60 },
  },
})), "BLOB-LC-TIER-ORDER");
silent("cool then archive", policy(rule("forwards", {
  baseBlob: {
    tierToCool: { daysAfterModificationGreaterThan: 30 },
    tierToArchive: { daysAfterModificationGreaterThan: 240 },
  },
})), "BLOB-LC-TIER-ORDER");

// --- the condition keys, which differ by target -----------------------------------------------------
fires("creation time on a base blob", policy(rule("wrong", {
  baseBlob: { delete: { daysAfterCreationGreaterThan: 30 } },
})), "BLOB-LC-WRONG-CONDITION");
silent("modification time on a base blob", policy(rule("right", {
  baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } },
})), "BLOB-LC-WRONG-CONDITION");
fires("modification time on a snapshot", policy(rule("wrong", {
  snapshot: { delete: { daysAfterModificationGreaterThan: 30 } },
})), "BLOB-LC-WRONG-CONDITION");
silent("creation time on a snapshot", policy(rule("right", {
  snapshot: { delete: { daysAfterCreationGreaterThan: 30 } },
})), "BLOB-LC-WRONG-CONDITION");
silent("creation time on a version", policy(rule("right", {
  version: { delete: { daysAfterCreationGreaterThan: 30 } },
})), "BLOB-LC-WRONG-CONDITION");

fires("last access time", policy(rule("access", {
  baseBlob: { delete: { daysAfterLastAccessTimeGreaterThan: 180 } },
})), "BLOB-LC-ACCESS-TRACKING");
silent("modification time", policy(rule("mod", {
  baseBlob: { delete: { daysAfterModificationGreaterThan: 180 } },
})), "BLOB-LC-ACCESS-TRACKING");

// --- what the rule covers -----------------------------------------------------------------------------
{
  const noTypes = {
    name: "no-types", enabled: true, type: "Lifecycle",
    definition: { filters: { prefixMatch: ["logs/"] }, actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } } },
  };
  fires("a rule with no blobTypes", analyzeBlobLifecyclePolicy(JSON.stringify({ rules: [noTypes] })), "BLOB-LC-NO-BLOB-TYPES");
}
fires("archiving append blobs", policy(rule("append", {
  baseBlob: { tierToArchive: { daysAfterModificationGreaterThan: 30 } },
}, { filters: { blobTypes: ["blockBlob", "appendBlob"], prefixMatch: ["logs/"] } })), "BLOB-LC-APPEND-ARCHIVE");
silent("archiving block blobs", policy(rule("block", {
  baseBlob: { tierToArchive: { daysAfterModificationGreaterThan: 30 } },
})), "BLOB-LC-APPEND-ARCHIVE");
{
  const noPrefix = {
    name: "everything", enabled: true, type: "Lifecycle",
    definition: { filters: { blobTypes: ["blockBlob"] }, actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } } },
  };
  fires("a delete with no prefixMatch", analyzeBlobLifecyclePolicy(JSON.stringify({ rules: [noPrefix] })), "BLOB-LC-DELETE-WHOLE-ACCOUNT");
  // A rule that only TIERS is not the same risk, and reporting it as one would
  // be a false positive on the most ordinary account-wide policy there is.
  const tierOnly = {
    name: "tier-all", enabled: true, type: "Lifecycle",
    definition: { filters: { blobTypes: ["blockBlob"] }, actions: { baseBlob: { tierToCool: { daysAfterModificationGreaterThan: 30 } } } },
  };
  silent("a tier with no prefixMatch", analyzeBlobLifecyclePolicy(JSON.stringify({ rules: [tierOnly] })), "BLOB-LC-DELETE-WHOLE-ACCOUNT");
}
silent("a delete with a prefixMatch", policy(rule("scoped", {
  baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } },
})), "BLOB-LC-DELETE-WHOLE-ACCOUNT");

fires("archiving at all", policy(rule("a", {
  baseBlob: { tierToArchive: { daysAfterModificationGreaterThan: 30 } },
})), "BLOB-LC-ARCHIVE-OFFLINE");
silent("cooling only", policy(rule("c", {
  baseBlob: { tierToCool: { daysAfterModificationGreaterThan: 30 } },
})), "BLOB-LC-ARCHIVE-OFFLINE");

{
  const disabled = { ...rule("off", { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } }), enabled: false };
  fires("a disabled rule", analyzeBlobLifecyclePolicy(JSON.stringify({ rules: [disabled] })), "BLOB-LC-DISABLED");
}
fires("every policy", policy(rule("r", { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } })), "BLOB-LC-TIMING");
{
  const many = Array.from({ length: MAX_RULES + 1 }, (_, i) =>
    rule(`r${i}`, { baseBlob: { delete: { daysAfterModificationGreaterThan: 30 } } }));
  fires("more rules than the limit", analyzeBlobLifecyclePolicy(JSON.stringify({ rules: many })), "BLOB-LC-TOO-MANY-RULES");
}
{
  const bad = {
    name: "bad", enabled: true, type: "Lifecycle",
    definition: { filters: { blobTypes: ["blockBlob"], prefixMatch: ["x/"] }, actions: { baseBlob: { delete: { daysAfterSomething: 30 } } } },
  };
  fires("an unrecognised condition key", analyzeBlobLifecyclePolicy(JSON.stringify({ rules: [bad] })), "BLOB-LC-PARSE");
}

// --- panel and house style ---------------------------------------------------------------------------------
{
  const r = policy(rule("staged", {
    baseBlob: {
      tierToCool: { daysAfterModificationGreaterThan: 30 },
      tierToArchive: { daysAfterModificationGreaterThan: 60 },
      delete: { daysAfterModificationGreaterThan: 240 },
    },
  }));
  ok("the panel shows the timeline in day order",
    (r.formatted ?? "").indexOf("day    30") < (r.formatted ?? "").indexOf("day    60"));
  ok("and carries the minimum duration table", (r.formatted ?? "").includes("archive 180"));

  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const results = [
    r,
    policy(rule("penalty", { baseBlob: { tierToArchive: { daysAfterModificationGreaterThan: 60 }, delete: { daysAfterModificationGreaterThan: 90 } } })),
    name("storage: my-storage\nkeyvault: 1v\nvm: " + "a".repeat(16)),
    name("storage: mystorage"),
  ];
  const all = results.flatMap((x) => [
    x.formatted ?? "", x.verdict.title, x.verdict.detail,
    ...x.findings.flatMap((y) => [y.title, y.detail, y.fix, y.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
  ok("nothing renders undefined", !/undefined/.test(all));
  ok("nothing renders NaN", !/NaN/.test(all));
}


// =============================================================================
// azure-storage.ts, the account
// =============================================================================
//
// Every boolean here is asserted against AZURE's default rather than a safe
// one, because an account that predates a property has it absent and absent
// means the old permissive behaviour. Defaulting to the safe answer would
// report every old account as correct, which is the opposite of the truth.

const account = (props: Record<string, unknown> = {}) =>
  analyzeStorageAccount(JSON.stringify({ name: "acct", properties: props }));

ok("empty input is a refusal", analyzeStorageAccount("").verdict.ok === false);
ok("unparseable JSON is a refusal", analyzeStorageAccount("{oops").verdict.ok === false);

{
  // An account with NO properties at all is an old one, and every permissive
  // default applies. This is the assertion that catches a parser written with
  // security defaults rather than Azure's.
  const bare = parseStorageAccount({ name: "old" });
  ok("shared key defaults to enabled", bare?.allowSharedKeyAccess === true);
  ok("public blob access defaults to enabled", bare?.allowBlobPublicAccess === true);
  ok("the network default action defaults to Allow", bare?.networkDefaultAction === "Allow");
  ok("the minimum TLS defaults to TLS1_0", bare?.minimumTlsVersion === "TLS1_0");
  ok("cross-tenant replication defaults to enabled", bare?.allowCrossTenantReplication === true);
}

fires("shared key left on", account({}), "STORAGE-SHARED-KEY");
silent("shared key off", account({ allowSharedKeyAccess: false }), "STORAGE-SHARED-KEY");
fires("public blob access on", account({}), "STORAGE-PUBLIC-ACCESS");
silent("public blob access off", account({ allowBlobPublicAccess: false }), "STORAGE-PUBLIC-ACCESS");
fires("a network default action of Allow", account({}), "STORAGE-NETWORK-OPEN");
silent("a network default action of Deny", account({ networkAcls: { defaultAction: "Deny" } }), "STORAGE-NETWORK-OPEN");
fires("plain HTTP allowed", account({ supportsHttpsTrafficOnly: false }), "STORAGE-HTTP-ALLOWED");
silent("HTTPS only", account({}), "STORAGE-HTTP-ALLOWED");
fires("TLS 1.0", account({ minimumTlsVersion: "TLS1_0" }), "STORAGE-OLD-TLS");
fires("TLS 1.1", account({ minimumTlsVersion: "TLS1_1" }), "STORAGE-OLD-TLS");
silent("TLS 1.2", account({ minimumTlsVersion: "TLS1_2" }), "STORAGE-OLD-TLS");
silent("TLS 1.3", account({ minimumTlsVersion: "TLS1_3" }), "STORAGE-OLD-TLS");
fires("cross-tenant replication on", account({}), "STORAGE-CROSS-TENANT");
silent("cross-tenant replication off", account({ allowCrossTenantReplication: false }), "STORAGE-CROSS-TENANT");

{
  // A retention policy that exists and is DISABLED is the same as none, and
  // reading enabled:false as "on for N days" would report protection that is not
  // there. That is the worst direction for a reliability finding.
  const disabled = parseStorageAccount({ name: "a", properties: { deleteRetentionPolicy: { enabled: false, days: 7 } } });
  ok("a disabled retention policy is no retention", disabled?.blobSoftDeleteDays === undefined);
  fires("a disabled retention policy", account({ deleteRetentionPolicy: { enabled: false, days: 7 } }), "STORAGE-NO-SOFT-DELETE");
  silent("an enabled one", account({ deleteRetentionPolicy: { enabled: true, days: 7 } }), "STORAGE-NO-SOFT-DELETE");
}
fires("blob soft delete without container soft delete", account({ deleteRetentionPolicy: { enabled: true, days: 7 } }), "STORAGE-NO-CONTAINER-SOFT-DELETE");
silent("both", account({ deleteRetentionPolicy: { enabled: true, days: 7 }, containerDeleteRetentionPolicy: { enabled: true, days: 7 } }), "STORAGE-NO-CONTAINER-SOFT-DELETE");
fires("soft delete without versioning", account({ deleteRetentionPolicy: { enabled: true, days: 7 } }), "STORAGE-NO-VERSIONING");
silent("versioning on", account({ deleteRetentionPolicy: { enabled: true, days: 7 }, isVersioningEnabled: true }), "STORAGE-NO-VERSIONING");
fires("a hierarchical namespace account", account({ isHnsEnabled: true }), "STORAGE-HNS");
silent("an ordinary account", account({}), "STORAGE-HNS");
{
  // Disabled public network access with an ACL that still says Allow is a safe
  // state and a confusing one, so it is reported as info rather than silence.
  fires("the two access layers disagreeing", account({ publicNetworkAccess: "Disabled" }), "STORAGE-ACCESS-CONFLICT");
  silent("the two agreeing", account({ publicNetworkAccess: "Disabled", networkAcls: { defaultAction: "Deny" } }), "STORAGE-ACCESS-CONFLICT");
}
{
  const r = account({ allowSharedKeyAccess: false, allowBlobPublicAccess: false, minimumTlsVersion: "TLS1_2", networkAcls: { defaultAction: "Deny" }, allowCrossTenantReplication: false, deleteRetentionPolicy: { enabled: true, days: 7 }, containerDeleteRetentionPolicy: { enabled: true, days: 7 }, isVersioningEnabled: true });
  ok("a locked down account reports clean", r.findings.length === 0);
  ok("and the verdict says so", r.verdict.title.includes("shared key off"));
  ok("the panel names every control", (r.formatted ?? "").includes("Shared key access") && (r.formatted ?? "").includes("Versioning"));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} azure-naming and azure-storage checks pass`);
