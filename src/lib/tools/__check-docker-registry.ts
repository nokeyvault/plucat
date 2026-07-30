// Harness for docker-registry.ts.
//
// What is pinned hardest:
//
//   1. `unknown/unknown` manifest entries are ATTESTATIONS, not broken
//      platforms. Reporting them as a fault would send people chasing a
//      non-problem, so the finding is asserted to say it is normal.
//   2. `diff_ids` and manifest layer digests NEVER match, because one is
//      uncompressed and the other compressed. Saying they should match would
//      make every image look tampered with.
//   3. A token with a `push` action is critical, and no page ever echoes a
//      credential value: environment values are reported by NAME only.
//
// `decodeRegistryToken` takes an explicit `now`, so nothing here depends on
// when the harness runs.

import {
  viewImageManifest,
  viewImageConfig,
  decodeRegistryToken,
} from "./docker-registry";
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

// ===========================================================================
// 1. Manifest
// ===========================================================================

ok("empty is not ok", !viewImageManifest("").verdict.ok);
ok("empty has no findings", viewImageManifest("").findings.length === 0);
ok("bad JSON is reported", viewImageManifest("{oops").verdict.title === "Not valid JSON");
ok(
  "an unrelated object is reported",
  viewImageManifest('{"hello":"world"}').verdict.title === "Not a manifest",
);
ok(
  "and it points at the config viewer",
  viewImageManifest('{"hello":"world"}').verdict.detail.includes("config viewer"),
);

const index = viewImageManifest(
  JSON.stringify({
    mediaType: "application/vnd.docker.distribution.manifest.list.v2+json",
    manifests: [
      { digest: "sha256:aaa", size: 1024, platform: { os: "linux", architecture: "amd64" } },
      { digest: "sha256:bbb", size: 1024, platform: { os: "linux", architecture: "arm64" } },
    ],
  }),
);
ok("an index is recognised", index.verdict.title === "Index with 2 entries");
fires("an index", index, "DOCKER_MANIFEST_IS_INDEX");
ok("it counts real platforms", find(index, "DOCKER_MANIFEST_IS_INDEX")?.title.includes("2 platforms") === true);
ok("both platforms are listed", out(index).includes("linux/amd64") && out(index).includes("linux/arm64"));
ok(
  "it explains index vs platform pinning",
  find(index, "DOCKER_MANIFEST_IS_INDEX")?.detail.includes("locks you to one architecture") === true,
);
silent("an index with arm64", index, "DOCKER_MANIFEST_NO_ARM64");
silent("a docker media type", index, "DOCKER_MANIFEST_OCI_MEDIA_TYPE");
silent("no attestations", index, "DOCKER_MANIFEST_ATTESTATIONS");
ok("an index with both arches is ok", index.verdict.ok);

// --- the entries that look broken and are not ---------------------------

const withAttestations = viewImageManifest(
  JSON.stringify({
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      { digest: "sha256:aaa", platform: { os: "linux", architecture: "amd64" } },
      { digest: "sha256:bbb", platform: { os: "linux", architecture: "arm64" } },
      { digest: "sha256:ccc", platform: { os: "unknown", architecture: "unknown" } },
      { digest: "sha256:ddd", platform: { os: "unknown", architecture: "unknown" } },
    ],
  }),
);
fires("unknown/unknown entries", withAttestations, "DOCKER_MANIFEST_ATTESTATIONS");
ok(
  "it says they are normal",
  find(withAttestations, "DOCKER_MANIFEST_ATTESTATIONS")?.title.includes("which is normal") === true,
);
ok("it counts them", find(withAttestations, "DOCKER_MANIFEST_ATTESTATIONS")?.title.includes("2 entries") === true);
ok(
  "it names the provenance flag",
  find(withAttestations, "DOCKER_MANIFEST_ATTESTATIONS")?.fix.includes("--provenance=false") === true,
);
// They must NOT be counted as real platforms.
ok(
  "attestations are excluded from the platform count",
  find(withAttestations, "DOCKER_MANIFEST_IS_INDEX")?.title.includes("2 platforms") === true,
);
fires("OCI media types", withAttestations, "DOCKER_MANIFEST_OCI_MEDIA_TYPE");
ok(
  "it names the registries that reject them",
  find(withAttestations, "DOCKER_MANIFEST_OCI_MEDIA_TYPE")?.detail.includes("ECR") === true,
);

const amd64Only = viewImageManifest(
  JSON.stringify({
    manifests: [{ digest: "sha256:a", platform: { os: "linux", architecture: "amd64" } }],
  }),
);
fires("no arm64", amd64Only, "DOCKER_MANIFEST_NO_ARM64");
ok("it is high", find(amd64Only, "DOCKER_MANIFEST_NO_ARM64")?.severity === "high");
ok("it is not ok", !amd64Only.verdict.ok);
ok(
  "it explains emulation",
  find(amd64Only, "DOCKER_MANIFEST_NO_ARM64")?.detail.includes("emulation") === true,
);
ok(
  "the fix is a buildx command",
  find(amd64Only, "DOCKER_MANIFEST_NO_ARM64")?.fix.includes("--platform linux/amd64,linux/arm64") === true,
);
// An arm64-only image must not be told it is missing arm64.
silent(
  "an arm64-only image",
  viewImageManifest(
    JSON.stringify({ manifests: [{ platform: { os: "linux", architecture: "arm64" } }] }),
  ),
  "DOCKER_MANIFEST_NO_ARM64",
);

// An image with NEITHER arm64 nor amd64 must not be told it lacks arm64: the
// finding is about an amd64-only image, not about every unusual platform.
silent(
  "an s390x-only image",
  viewImageManifest(
    JSON.stringify({ manifests: [{ platform: { os: "linux", architecture: "s390x" } }] }),
  ),
  "DOCKER_MANIFEST_NO_ARM64",
);

// --- a single image manifest ---------------------------------------------

const single = viewImageManifest(
  JSON.stringify({
    mediaType: "application/vnd.docker.distribution.manifest.v2+json",
    config: { digest: "sha256:cfg" },
    layers: [
      { digest: "sha256:l1", size: 30 * 1024 * 1024 },
      { digest: "sha256:l2", size: 2 * 1024 * 1024 },
    ],
  }),
);
ok("a single manifest is recognised", single.verdict.title === "Single image manifest, 2 layers");
fires("layers", single, "DOCKER_MANIFEST_SIZE_IS_COMPRESSED");
ok("the total is summed", find(single, "DOCKER_MANIFEST_SIZE_IS_COMPRESSED")?.title.includes("32.0 MiB") === true);
ok(
  "it says docker images shows a different number",
  find(single, "DOCKER_MANIFEST_SIZE_IS_COMPRESSED")?.detail.includes("neither is wrong") === true,
);
ok("layers are listed", out(single).includes("layer  1"));
silent("a single manifest is not an index", single, "DOCKER_MANIFEST_IS_INDEX");

// ===========================================================================
// 2. Image config
// ===========================================================================

ok("empty is not ok", !viewImageConfig("").verdict.ok);
ok("bad JSON is reported", viewImageConfig("{").verdict.title === "Not valid JSON");
ok(
  "a manifest is not a config",
  viewImageConfig('{"layers":[]}').verdict.title === "Not an image config",
);
ok(
  "and it points at the manifest viewer",
  viewImageConfig('{"layers":[]}').verdict.detail.includes("manifest viewer"),
);

const clean = viewImageConfig(
  JSON.stringify({
    config: {
      User: "nonroot",
      Env: ["PATH=/usr/bin", "NODE_ENV=production"],
      Entrypoint: ["/app/server"],
    },
    rootfs: { diff_ids: ["sha256:a", "sha256:b"] },
    history: [{ created_by: "COPY . ." }, { created_by: "ENV NODE_ENV=production", empty_layer: true }],
  }),
);
ok("a clean config is ok", clean.verdict.ok);
ok("the user is reported", out(clean).includes("user        nonroot"));
ok("the entrypoint is reported", out(clean).includes('["/app/server"]'));
ok("the env count is reported", out(clean).includes("2 variables"));
ok("empty layers are counted", out(clean).includes("1 adding no layer"));
silent("clean", clean, "DOCKER_CONFIG_SECRET_IN_ENV");
silent("clean", clean, "DOCKER_CONFIG_RUNS_AS_ROOT");
silent("clean", clean, "DOCKER_CONFIG_SECRET_IN_HISTORY");
fires("any config with a rootfs", clean, "DOCKER_CONFIG_DIFF_IDS_ARE_UNCOMPRESSED");
ok(
  "it says comparing them always looks like tampering",
  find(clean, "DOCKER_CONFIG_DIFF_IDS_ARE_UNCOMPRESSED")?.detail.includes("looks like tampering") === true,
);

// --- credentials, reported by name only ----------------------------------

const leaky = viewImageConfig(
  JSON.stringify({
    config: { Env: ["NPM_TOKEN=npm_never-echo-this", "PATH=/usr/bin"] },
    rootfs: { diff_ids: ["sha256:a"] },
  }),
);
fires("a credential in Env", leaky, "DOCKER_CONFIG_SECRET_IN_ENV");
ok("it is critical", find(leaky, "DOCKER_CONFIG_SECRET_IN_ENV")?.severity === "critical");
ok("it is not ok", !leaky.verdict.ok);
ok("the name is reported", find(leaky, "DOCKER_CONFIG_SECRET_IN_ENV")?.resource === "NPM_TOKEN");
ok("the value is never echoed", !JSON.stringify(leaky).includes("npm_never-echo-this"));
ok("not even partially", !JSON.stringify(leaky).includes("never-echo"));
ok("the evidence is redacted", find(leaky, "DOCKER_CONFIG_SECRET_IN_ENV")?.evidence === "NPM_TOKEN=<redacted>");
ok(
  "it says rebuilding does not un-publish",
  find(leaky, "DOCKER_CONFIG_SECRET_IN_ENV")?.fix.includes("already pushed") === true,
);
// A non-credential name must stay silent.
silent(
  "an ordinary env",
  viewImageConfig(JSON.stringify({ config: { Env: ["NODE_ENV=production"] }, rootfs: {} })),
  "DOCKER_CONFIG_SECRET_IN_ENV",
);

const rootImage = viewImageConfig(JSON.stringify({ config: { Env: [] }, rootfs: { diff_ids: [] } }));
fires("an empty User", rootImage, "DOCKER_CONFIG_RUNS_AS_ROOT");
ok("the verdict says root", rootImage.verdict.title.includes("running as root"));
silent("an explicit non-root user", clean, "DOCKER_CONFIG_RUNS_AS_ROOT");
fires("User: root", viewImageConfig(JSON.stringify({ config: { User: "root" }, rootfs: {} })), "DOCKER_CONFIG_RUNS_AS_ROOT");
fires("User: 0", viewImageConfig(JSON.stringify({ config: { User: "0" }, rootfs: {} })), "DOCKER_CONFIG_RUNS_AS_ROOT");

const historyLeak = viewImageConfig(
  JSON.stringify({
    config: { User: "app", Env: [] },
    rootfs: { diff_ids: ["sha256:a"] },
    history: [{ created_by: "|1 NPM_TOKEN=npm_secret-value /bin/sh -c npm ci" }],
  }),
);
fires("a credential in the history", historyLeak, "DOCKER_CONFIG_SECRET_IN_HISTORY");
ok("the value is not echoed", !JSON.stringify(historyLeak).includes("npm_secret-value"));
ok(
  "the evidence says so deliberately",
  find(historyLeak, "DOCKER_CONFIG_SECRET_IN_HISTORY")?.evidence?.includes("deliberately not shown") === true,
);
ok(
  "it names docker history",
  find(historyLeak, "DOCKER_CONFIG_SECRET_IN_HISTORY")?.detail.includes("docker history") === true,
);

// docker inspect returns an array, which must be unwrapped.
ok(
  "an array from docker inspect is unwrapped",
  viewImageConfig(JSON.stringify([{ Config: { User: "app" }, RootFS: { diff_ids: ["sha256:a"] } }]))
    .verdict.title.includes("running as app"),
);

// ===========================================================================
// 3. Registry token
// ===========================================================================

const NOW = 1_800_000_000_000; // A fixed moment, so nothing here depends on the clock.
const jwt = (payload: Record<string, unknown>): string => {
  const enc = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${enc({ alg: "RS256", typ: "JWT" })}.${enc(payload)}.signature`;
};

ok("empty is not ok", !decodeRegistryToken("", NOW).verdict.ok);
ok(
  "an opaque token is reported",
  decodeRegistryToken("not-a-jwt-at-all", NOW).verdict.title === "Opaque token",
);
fires("an opaque token", decodeRegistryToken("opaque", NOW), "DOCKER_TOKEN_OPAQUE");
ok(
  "it says the spec does not require a JWT",
  find(decodeRegistryToken("opaque", NOW), "DOCKER_TOKEN_OPAQUE")?.detail.includes("does not require a JWT") === true,
);
// The credential warning is on every input, including an opaque one.
fires("an opaque token", decodeRegistryToken("opaque", NOW), "DOCKER_TOKEN_IS_A_CREDENTIAL");
// Three dot-separated parts is not enough: an unwrapped {"token":"a.b.c"}
// splits into three too, so the header has to decode to JSON.
ok(
  "a dotted string with no JSON header is opaque",
  decodeRegistryToken("aaa.bbb.ccc", NOW).verdict.title === "Opaque token",
);

const pullOnly = decodeRegistryToken(
  jwt({
    iss: "auth.docker.io",
    sub: "alice",
    aud: "registry.docker.io",
    iat: NOW / 1000 - 60,
    exp: NOW / 1000 + 240,
    access: [{ type: "repository", name: "library/nginx", actions: ["pull"] }],
  }),
  NOW,
);
ok("a pull token is ok", pullOnly.verdict.ok);
ok("the verdict says pull only", pullOnly.verdict.title === "1 grant, pull only");
ok("the issuer is shown", out(pullOnly).includes("auth.docker.io"));
ok("the subject is shown", out(pullOnly).includes("subject    alice"));
ok("the grant is shown", out(pullOnly).includes("repository:library/nginx  pull"));
ok("the expiry is relative", out(pullOnly).includes("in 240s"));
ok("and the lifetime is shown", out(pullOnly).includes("lifetime 300s"));
silent("a pull token", pullOnly, "DOCKER_TOKEN_ALLOWS_PUSH");
silent("a pull token", pullOnly, "DOCKER_TOKEN_ANONYMOUS");
silent("a valid token", pullOnly, "DOCKER_TOKEN_EXPIRED");
silent("a scoped token", pullOnly, "DOCKER_TOKEN_NO_SCOPE");
fires("any JWT", pullOnly, "DOCKER_TOKEN_NOT_VERIFIED");
ok(
  "it says the signature is not checked",
  find(pullOnly, "DOCKER_TOKEN_NOT_VERIFIED")?.detail.includes("what the token SAYS") === true,
);

const pushToken = decodeRegistryToken(
  jwt({
    sub: "ci-bot",
    exp: NOW / 1000 + 300,
    access: [{ type: "repository", name: "acme/app", actions: ["pull", "push"] }],
  }),
  NOW,
);
fires("a push token", pushToken, "DOCKER_TOKEN_ALLOWS_PUSH");
ok("it is critical", find(pushToken, "DOCKER_TOKEN_ALLOWS_PUSH")?.severity === "critical");
ok("it is not ok", !pushToken.verdict.ok);
ok("the verdict says so", pushToken.verdict.title === "1 grant, including push");
ok(
  "it explains that a tag is mutable",
  find(pushToken, "DOCKER_TOKEN_ALLOWS_PUSH")?.detail.includes("mutable") === true,
);
ok(
  "the fix says revoke rather than wait",
  find(pushToken, "DOCKER_TOKEN_ALLOWS_PUSH")?.fix.includes("revoke") === true,
);

const anon = decodeRegistryToken(
  jwt({ sub: "", exp: NOW / 1000 + 300, access: [{ type: "repository", name: "library/alpine", actions: ["pull"] }] }),
  NOW,
);
fires("no subject", anon, "DOCKER_TOKEN_ANONYMOUS");
ok("it is shown as anonymous", out(anon).includes("(anonymous)"));
ok(
  "it names the per-IP rate limit",
  find(anon, "DOCKER_TOKEN_ANONYMOUS")?.detail.includes("per source IP") === true,
);

const expired = decodeRegistryToken(jwt({ sub: "bob", exp: NOW / 1000 - 120, access: [] }), NOW);
fires("an expired token", expired, "DOCKER_TOKEN_EXPIRED");
ok("the age is computed", find(expired, "DOCKER_TOKEN_EXPIRED")?.title === "Expired 120 seconds ago");
ok("and shown in the table", out(expired).includes("120s ago"));
fires("no access claims", expired, "DOCKER_TOKEN_NO_SCOPE");
ok(
  "it says the failure is a 403 rather than a 401",
  find(expired, "DOCKER_TOKEN_NO_SCOPE")?.detail.includes("403") === true,
);

// The wrapper forms both work.
ok(
  "a {token: ...} response is unwrapped",
  decodeRegistryToken(
    JSON.stringify({ token: jwt({ sub: "x", exp: NOW / 1000 + 60, access: [] }) }),
    NOW,
  ).verdict.title === "No access claims",
);
ok(
  "a Bearer prefix is stripped",
  decodeRegistryToken(`Bearer ${jwt({ sub: "x", exp: NOW / 1000 + 60, access: [] })}`, NOW)
    .verdict.title === "No access claims",
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker registry checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
