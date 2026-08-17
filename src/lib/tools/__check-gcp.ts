// Harness for gcp.ts.
//
// Two claims carry these tools and both are asserted in BOTH directions:
//
//   - `allAuthenticatedUsers` is public. It is the finding most likely to be
//     dismissed as a false positive by someone who reads it as "everyone in my
//     org", so it has to fire on exactly that member and on nothing else.
//   - A downloaded service account key never expires. The tool has to
//     distinguish a real key from a workload identity federation config, which
//     is the thing it recommends replacing the key with and which must NOT be
//     reported as a permanent credential.
//
// The key analyzer also has a rule no other tool here has: it handles a live
// secret, so the harness asserts the private key material is never echoed into
// any output. A tool that prints back what you pasted is a tool that ends up in
// a screenshot.

import {
  analyzeGcpIamPolicy, analyzeServiceAccountKey, parseIamPolicy, memberType,
  BASIC_ROLES, IMPERSONATION_ROLES, PUBLIC_MEMBERS,
} from "./gcp";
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

const policy = (bindings: Array<{ role: string; members: string[]; condition?: unknown }>): string =>
  JSON.stringify({ version: 1, bindings, etag: "BwXhtQ==" });

// --- parsing ------------------------------------------------------------------

ok("empty input is not an error", analyzeGcpIamPolicy("").findings.length === 0);
ok("bad JSON is reported", analyzeGcpIamPolicy("{oops").verdict.title === "Not valid JSON");
ok("no bindings is reported", analyzeGcpIamPolicy('{"etag":"x"}').verdict.title === "No bindings found");

{
  const b = parseIamPolicy(JSON.parse(policy([{ role: "roles/viewer", members: ["user:a@b.com"] }])));
  ok("a binding parses", b.length === 1 && b[0].role === "roles/viewer");
  ok("members parse", b[0].members[0] === "user:a@b.com");
}
ok("the member type is the prefix", memberType("serviceAccount:x@y.iam.gserviceaccount.com") === "serviceAccount");
ok("a member with no colon has no type", memberType("a@b.com") === "a@b.com");

// --- public members -----------------------------------------------------------

fires("allUsers", analyzeGcpIamPolicy(policy([{ role: "roles/storage.objectViewer", members: ["allUsers"] }])), "GCP-PUBLIC-ALLUSERS");
fires("allAuthenticatedUsers", analyzeGcpIamPolicy(policy([{ role: "roles/storage.objectViewer", members: ["allAuthenticatedUsers"] }])), "GCP-PUBLIC-AUTHENTICATED");
// A named user, a group and a domain are NOT public and must not fire either.
{
  const r = analyzeGcpIamPolicy(policy([{
    role: "roles/storage.objectViewer",
    members: ["user:a@example.com", "group:team@example.com", "domain:example.com", "serviceAccount:svc@p.iam.gserviceaccount.com"],
  }]));
  silent("named principals", r, "GCP-PUBLIC-ALLUSERS");
  silent("named principals", r, "GCP-PUBLIC-AUTHENTICATED");
  ok("and nothing critical is raised", !r.findings.some((x) => x.severity === "critical"));
}
ok("the public member table explains allAuthenticatedUsers is not your org",
  PUBLIC_MEMBERS.allAuthenticatedUsers.includes("not your organisation"));

// --- basic roles --------------------------------------------------------------

fires("roles/owner", analyzeGcpIamPolicy(policy([{ role: "roles/owner", members: ["user:a@b.com"] }])), "GCP-BASIC-ROLE");
fires("roles/editor", analyzeGcpIamPolicy(policy([{ role: "roles/editor", members: ["user:a@b.com"] }])), "GCP-BASIC-ROLE");
fires("roles/viewer", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["user:a@b.com"] }])), "GCP-BASIC-ROLE-VIEWER");
// viewer is real but lower severity than owner, because it cannot change things.
{
  const viewer = analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["user:a@b.com"] }]));
  const owner = analyzeGcpIamPolicy(policy([{ role: "roles/owner", members: ["user:a@b.com"] }]));
  ok("viewer is medium", viewer.findings.find((x) => x.id === "GCP-BASIC-ROLE-VIEWER")?.severity === "medium");
  ok("owner is high", owner.findings.find((x) => x.id === "GCP-BASIC-ROLE")?.severity === "high");
}
// A predefined role is the recommendation, so it must not be flagged as basic.
{
  const r = analyzeGcpIamPolicy(policy([{ role: "roles/storage.objectViewer", members: ["user:a@b.com"] }]));
  silent("a predefined role", r, "GCP-BASIC-ROLE");
  silent("a predefined role", r, "GCP-BASIC-ROLE-VIEWER");
}
ok("the basic role table covers all three", Object.keys(BASIC_ROLES).length === 3);
ok("and editor mentions creating keys", BASIC_ROLES["roles/editor"].includes("keys"));

// --- impersonation ------------------------------------------------------------

for (const role of Object.keys(IMPERSONATION_ROLES)) {
  fires(role, analyzeGcpIamPolicy(policy([{ role, members: ["user:a@b.com"] }])), "GCP-IMPERSONATION");
}
silent("a storage role", analyzeGcpIamPolicy(policy([{ role: "roles/storage.objectViewer", members: ["user:a@b.com"] }])), "GCP-IMPERSONATION");

// --- member syntax ------------------------------------------------------------

fires("a bare email", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["someone@example.com"] }])), "GCP-MEMBER-NO-TYPE");
fires("a wrong prefix", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["serviceaccount:x@y.com"] }])), "GCP-MEMBER-BAD-TYPE");
silent("the correct casing", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["serviceAccount:x@y.com"] }])), "GCP-MEMBER-BAD-TYPE");
fires("a deleted principal", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["deleted:user:a@b.com?uid=123"] }])), "GCP-DELETED-MEMBER");
silent("a live principal", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["user:a@b.com"] }])), "GCP-DELETED-MEMBER");
// allUsers has no colon and must NOT be reported as a missing type prefix.
silent("allUsers", analyzeGcpIamPolicy(policy([{ role: "roles/viewer", members: ["allUsers"] }])), "GCP-MEMBER-NO-TYPE");

// --- always-on context --------------------------------------------------------

ok("every policy explains inheritance",
  ids(analyzeGcpIamPolicy(policy([{ role: "roles/storage.objectViewer", members: ["user:a@b.com"] }]))).includes("GCP-INHERITANCE"));
fires("a conditional binding", analyzeGcpIamPolicy(policy([{
  role: "roles/storage.objectViewer",
  members: ["user:a@b.com"],
  condition: { title: "expires", expression: 'request.time < timestamp("2026-01-01T00:00:00Z")' },
}])), "GCP-CONDITIONS");
silent("an unconditional policy", analyzeGcpIamPolicy(policy([{ role: "roles/storage.objectViewer", members: ["user:a@b.com"] }])), "GCP-CONDITIONS");

{
  const panel = analyzeGcpIamPolicy(policy([
    { role: "roles/editor", members: ["user:a@b.com"] },
    { role: "roles/storage.objectViewer", members: ["allUsers"] },
  ])).formatted ?? "";
  ok("the panel marks a basic role", panel.includes("[basic]"));
  ok("the panel marks a public member", panel.includes("PUBLIC"));
}

// --- service account keys -----------------------------------------------------

const KEY = JSON.stringify({
  type: "service_account",
  project_id: "my-project",
  private_key_id: "abc123def456abc123def456abc123def456abcd",
  private_key: "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0SUPERSECRET\\n-----END PRIVATE KEY-----\\n",
  client_email: "svc@my-project.iam.gserviceaccount.com",
  client_id: "123456789",
  token_uri: "https://oauth2.googleapis.com/token",
});

ok("empty input is not an error", analyzeServiceAccountKey("").findings.length === 0);
ok("bad JSON is reported", analyzeServiceAccountKey("{oops").verdict.title === "Not valid JSON");
ok("a non-key is reported", analyzeServiceAccountKey('{"a":1}').verdict.title.includes("does not look like"));

{
  const r = analyzeServiceAccountKey(KEY);
  fires("a real key", r, "GCP-KEY-NEVER-EXPIRES");
  ok("and it is critical", r.findings.find((x) => x.id === "GCP-KEY-NEVER-EXPIRES")?.severity === "critical");
  fires("a real key", r, "GCP-KEY-IDENTIFY");
  ok("and the fix gives the exact revoke command",
    (r.findings.find((x) => x.id === "GCP-KEY-IDENTIFY")?.fix ?? "").includes("keys delete abc123def456abc123def456abc123def456abcd"));

  // THE rule for this tool: the private key material must never be echoed.
  const everything = [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ].join("\n");
  ok("the private key is never printed back", !everything.includes("SUPERSECRET"));
  ok("nor any PEM body", !everything.includes("MIIEvQIBADAN"));
  ok("but the key id IS shown, because that is what you revoke", everything.includes("abc123def456"));
}

// Workload identity federation is the RECOMMENDATION, so it must not be
// reported as a permanent credential.
{
  const fed = JSON.stringify({
    type: "external_account",
    audience: "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/gh",
    subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    token_url: "https://sts.googleapis.com/v1/token",
  });
  const r = analyzeServiceAccountKey(fed);
  fires("a federation config", r, "GCP-KEY-IS-FEDERATION");
  silent("a federation config", r, "GCP-KEY-NEVER-EXPIRES");
  ok("and it is described as carrying no secret", r.verdict.title.includes("not a key"));
}

// A default service account holds roles/editor, so a key for one is worse.
{
  const defaultSa = KEY.replace("svc@my-project.iam.gserviceaccount.com", "my-project@appspot.gserviceaccount.com");
  fires("a key for the App Engine default account", analyzeServiceAccountKey(defaultSa), "GCP-KEY-DEFAULT-SA");
  const compute = KEY.replace("svc@my-project.iam.gserviceaccount.com", "123456-compute@developer.gserviceaccount.com");
  fires("a key for the Compute Engine default account", analyzeServiceAccountKey(compute), "GCP-KEY-DEFAULT-SA");
  silent("a dedicated service account", analyzeServiceAccountKey(KEY), "GCP-KEY-DEFAULT-SA");
}

// A service account from a different project than the key claims.
//
// Built from the parsed object rather than by string replacement: the first
// version targeted `"project_id": "my-project"` with a space, which
// JSON.stringify does not emit, so the replacement silently changed nothing and
// the check reported a missing finding on an unmodified key.
{
  const cross = JSON.stringify({ ...JSON.parse(KEY), project_id: "other-project" });
  ok("the mutated key really names a different project", JSON.parse(cross).project_id === "other-project");
  fires("a cross-project key", analyzeServiceAccountKey(cross), "GCP-KEY-CROSS-PROJECT");
  silent("a same-project key", analyzeServiceAccountKey(KEY), "GCP-KEY-CROSS-PROJECT");
}

{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const rs = [
    analyzeGcpIamPolicy(policy([{ role: "roles/editor", members: ["allUsers"] }])),
    analyzeServiceAccountKey(KEY),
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
console.log(`all ${checks} gcp checks pass`);
