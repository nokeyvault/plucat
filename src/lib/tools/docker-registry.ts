// Three tools for the JSON a registry hands back.
//
// All three are paste-only by necessity: Docker Hub's manifest and token
// endpoints send no CORS headers, so a page cannot fetch them, and pretending
// otherwise would mean proxying your credentials through somebody's server.
//
//   viewImageManifest    - the index/manifest distinction, and the
//                          `unknown/unknown` entries that are attestations
//                          rather than broken platforms.
//   viewImageConfig      - what is in the image config, including the Env
//                          entries anybody who can pull the image can read.
//   decodeRegistryToken  - what a registry bearer token actually grants. It is
//                          a credential, and this page never sends it anywhere.

import { type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const badJson = (e: unknown, what: string): AnalysisResult => ({
  verdict: {
    ok: false,
    title: "Not valid JSON",
    detail: `${e instanceof Error ? e.message : String(e)}. ${what}`,
  },
  findings: [],
});

const SECRET_KEY =
  /(pass(word|wd)?|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)/i;

const human = (bytes: number): string =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
      : `${(bytes / 1024).toFixed(0)} KiB`;

// ---------------------------------------------------------------------------
// 1. Manifest
// ---------------------------------------------------------------------------

interface ManifestEntry {
  digest?: string;
  size?: number;
  mediaType?: string;
  platform?: { os?: string; architecture?: string; variant?: string };
  annotations?: Record<string, string>;
}

export const viewImageManifest = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("read", "Paste the output of docker manifest inspect, or a registry manifest response.");
  }

  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(src) as Record<string, unknown>;
  } catch (e) {
    return badJson(e, "docker manifest inspect produces JSON.");
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const mediaType = typeof doc.mediaType === "string" ? doc.mediaType : undefined;
  const manifests = Array.isArray(doc.manifests) ? (doc.manifests as ManifestEntry[]) : undefined;
  const layers = Array.isArray(doc.layers) ? (doc.layers as ManifestEntry[]) : undefined;

  if (manifests === undefined && layers === undefined) {
    return {
      verdict: {
        ok: false,
        title: "Not a manifest",
        detail:
          "A manifest has either a manifests array, making it an index for several platforms, or a layers array, making it one image. If this came from docker inspect, that is the image CONFIG, which the config viewer reads.",
      },
      findings,
    };
  }

  const rows: string[] = [];

  if (manifests !== undefined) {
    const real = manifests.filter(
      (m) => m.platform?.architecture !== "unknown" && m.platform?.os !== "unknown",
    );
    const attestations = manifests.length - real.length;

    for (const m of manifests) {
      const p = m.platform;
      const label =
        p === undefined
          ? "(no platform)"
          : `${p.os ?? "?"}/${p.architecture ?? "?"}${p.variant === undefined ? "" : `/${p.variant}`}`;
      rows.push(
        `${label.padEnd(22)} ${(m.digest ?? "?").slice(0, 19)}...  ${
          m.size === undefined ? "" : human(m.size)
        }`,
      );
    }

    add({
      id: "DOCKER_MANIFEST_IS_INDEX",
      severity: "info",
      lens: "validity",
      title: `An index covering ${real.length} platform${real.length === 1 ? "" : "s"}`,
      resource: mediaType ?? "index",
      detail:
        "A tag points at this index, and docker pull picks the entry matching the host. So the digest you see for a tag is the index's digest, and the per-platform digests underneath are what actually get pulled. Pinning by the index digest keeps multi-platform behaviour; pinning by a platform digest locks you to one architecture.",
      fix: "Pin the index digest unless you deliberately want a single architecture.",
    });

    if (attestations > 0) {
      add({
        id: "DOCKER_MANIFEST_ATTESTATIONS",
        severity: "info",
        lens: "validity",
        title: `${attestations} entr${attestations === 1 ? "y is" : "ies are"} unknown/unknown, which is normal`,
        resource: "unknown/unknown",
        detail:
          "BuildKit records provenance and SBOM attestations as extra manifest entries with the platform unknown/unknown. They look like broken or corrupt platforms and are not. Older tooling that iterates the index without filtering them tries to pull them as images and fails.",
        fix:
          "Ignore them, or build with --provenance=false if a downstream tool cannot cope. Filter on the platform rather than on the entry count.",
      });
    }

    const arches = new Set(real.map((m) => `${m.platform?.os}/${m.platform?.architecture}`));
    if (!arches.has("linux/arm64") && arches.has("linux/amd64")) {
      add({
        id: "DOCKER_MANIFEST_NO_ARM64",
        severity: "high",
        lens: "reliability",
        title: "There is no linux/arm64 entry",
        resource: "platform",
        detail:
          "On an Apple Silicon machine or an arm64 cloud instance, Docker either refuses to pull or runs the amd64 image under emulation. Emulated builds are several times slower and some workloads crash under it, which reads as an application bug rather than an architecture mismatch.",
        fix: "Build multi-platform with buildx: docker buildx build --platform linux/amd64,linux/arm64 --push .",
      });
    }
  }

  if (layers !== undefined) {
    const total = layers.reduce((n, l) => n + (l.size ?? 0), 0);
    layers.forEach((l, i) => {
      rows.push(
        `layer ${String(i + 1).padStart(2)}  ${(l.digest ?? "?").slice(0, 19)}...  ${
          l.size === undefined ? "" : human(l.size)
        }`,
      );
    });
    add({
      id: "DOCKER_MANIFEST_SIZE_IS_COMPRESSED",
      severity: "info",
      lens: "cost",
      title: `${layers.length} layer${layers.length === 1 ? "" : "s"}, ${human(total)} to download`,
      resource: "size",
      detail:
        "These sizes are the COMPRESSED blobs, which is what crosses the network and what a registry bills for. On disk the image is larger, sometimes two or three times, because it is stored extracted. docker images shows the extracted size, so the two numbers never agree and neither is wrong.",
      fix: "Use the compressed total for pull time and registry cost, and the extracted size for disk planning.",
    });
  }

  if (mediaType !== undefined && mediaType.includes("oci.image")) {
    add({
      id: "DOCKER_MANIFEST_OCI_MEDIA_TYPE",
      severity: "medium",
      lens: "reliability",
      title: "These are OCI media types, which some older registries reject",
      resource: mediaType,
      detail:
        "buildx produces OCI media types by default in some configurations, and a few registries, including older ECR and some appliances, only accept the Docker v2 types. The push fails with a manifest error that does not mention media types.",
      fix: "If a push is rejected, build with --provenance=false --output type=image,oci-mediatypes=false.",
    });
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high"),
      title:
        manifests !== undefined
          ? `Index with ${manifests.length} entr${manifests.length === 1 ? "y" : "ies"}`
          : `Single image manifest, ${layers!.length} layer${layers!.length === 1 ? "" : "s"}`,
      detail:
        "Nothing was fetched. Registry manifest endpoints send no CORS headers, so a page cannot read them without a server in the middle holding your credentials.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: manifests !== undefined ? "Platforms" : "Layers",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Image config
// ---------------------------------------------------------------------------

export const viewImageConfig = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("read", "Paste an image config blob, or the output of docker inspect on an image.");
  }

  let raw: unknown;
  try {
    raw = JSON.parse(src);
  } catch (e) {
    return badJson(e, "An image config is JSON.");
  }

  // docker inspect returns an array; the config blob is an object.
  const doc = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | undefined;
  if (doc === undefined || typeof doc !== "object") {
    return {
      verdict: { ok: false, title: "Not an image config", detail: "Expected a JSON object." },
      findings: [],
    };
  }

  const config = (doc.Config ?? doc.config) as Record<string, unknown> | undefined;
  const rootfs = (doc.rootfs ?? doc.RootFS) as Record<string, unknown> | undefined;
  const history = Array.isArray(doc.history) ? (doc.history as Record<string, unknown>[]) : [];

  if (config === undefined && rootfs === undefined) {
    return {
      verdict: {
        ok: false,
        title: "Not an image config",
        detail:
          "Expected a config object with Env, Entrypoint and Cmd, or a rootfs with diff_ids. A manifest with a layers array is a different document, which the manifest viewer reads.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  const env = Array.isArray(config?.Env) ? (config!.Env as string[]) : [];
  const user = typeof config?.User === "string" ? config.User : "";
  const entrypoint = Array.isArray(config?.Entrypoint) ? config!.Entrypoint : undefined;
  const cmd = Array.isArray(config?.Cmd) ? config!.Cmd : undefined;

  rows.push(`user        ${user === "" ? "(root)" : user}`);
  if (entrypoint !== undefined) rows.push(`entrypoint  ${JSON.stringify(entrypoint)}`);
  if (cmd !== undefined) rows.push(`cmd         ${JSON.stringify(cmd)}`);
  rows.push(`env         ${env.length} variable${env.length === 1 ? "" : "s"}`);

  const secretKeys = env
    .map((e) => e.split("=")[0] ?? "")
    .filter((k) => SECRET_KEY.test(k));

  if (secretKeys.length > 0) {
    add({
      id: "DOCKER_CONFIG_SECRET_IN_ENV",
      severity: "critical",
      lens: "security",
      title: `${secretKeys.join(", ")} ${secretKeys.length === 1 ? "is" : "are"} readable by anybody who can pull this image`,
      resource: secretKeys.join(", "),
      detail:
        "The image config is not private. docker inspect shows it without running anything, and so does a plain registry GET of the config blob. Every container started from the image also has these in its environment. There is no instruction that removes one once it is here.",
      fix:
        "Rotate them, then rebuild passing the values at run time or through RUN --mount=type=secret. Fixing the Dockerfile does not un-publish an image already pushed.",
      evidence: secretKeys.map((k) => `${k}=<redacted>`).join("\n"),
    });
  }

  if (user === "" || user === "root" || user === "0") {
    add({
      id: "DOCKER_CONFIG_RUNS_AS_ROOT",
      severity: "high",
      lens: "security",
      title: "This image runs as root",
      resource: "User",
      detail:
        "An empty User means root. Anything the process can reach on a mounted volume it can reach as root on the host's filesystem, and a container escape starts from a much better position.",
      fix: "Add a USER instruction. It has to come after the steps that need write access to system directories.",
    });
  }

  const diffIds = Array.isArray(rootfs?.diff_ids) ? (rootfs!.diff_ids as string[]) : [];
  if (diffIds.length > 0) {
    rows.push(`layers      ${diffIds.length}`);
    add({
      id: "DOCKER_CONFIG_DIFF_IDS_ARE_UNCOMPRESSED",
      severity: "info",
      lens: "validity",
      title: "diff_ids never match the layer digests in the manifest, and that is correct",
      resource: "rootfs.diff_ids",
      detail:
        "A diff_id is the digest of the UNCOMPRESSED layer tar. The manifest's layer digest is the digest of the COMPRESSED blob. They describe the same layer through different bytes, so comparing them to check an image is intact always fails and always looks like tampering.",
      fix: "Compare diff_ids with diff_ids, and manifest digests with manifest digests.",
    });
  }

  const emptyLayers = history.filter((h) => h.empty_layer === true).length;
  if (history.length > 0) {
    rows.push(`history     ${history.length} steps, ${emptyLayers} adding no layer`);
    const leaky = history
      .map((h) => (typeof h.created_by === "string" ? h.created_by : ""))
      .filter((c) => SECRET_KEY.test(c) && /=/.test(c));
    if (leaky.length > 0) {
      add({
        id: "DOCKER_CONFIG_SECRET_IN_HISTORY",
        severity: "critical",
        lens: "security",
        title: `${leaky.length} build step${leaky.length === 1 ? "" : "s"} record a credential-shaped assignment`,
        resource: "history",
        detail:
          "docker history reads exactly this, so the value is visible to anybody who can pull the image. A build argument is the usual source: the ARG's value is recorded here even though the file it wrote was deleted in a later layer.",
        fix:
          "Rotate the credential, then rebuild using RUN --mount=type=secret so nothing is recorded. The published image cannot be repaired.",
        evidence: `${leaky.length} step(s) matched. The values are deliberately not shown here.`,
      });
    }
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title: `${diffIds.length || history.length} layer${(diffIds.length || history.length) === 1 ? "" : "s"}, running as ${user === "" ? "root" : user}`,
      detail:
        "Everything here is readable by anybody who can pull the image, without running it. Nothing was uploaded from this page.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Config",
    formattedNote: "Environment values are deliberately not printed. Only the names are.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Registry bearer token
// ---------------------------------------------------------------------------

const b64urlDecode = (text: string): string | undefined => {
  try {
    const pad = text.replace(/-/g, "+").replace(/_/g, "/");
    return atob(pad + "=".repeat((4 - (pad.length % 4)) % 4));
  } catch {
    return undefined;
  }
};

interface AccessClaim {
  type?: string;
  name?: string;
  actions?: string[];
}

/**
 * `now` is a parameter so the harness can pin a moment. The page calls it with
 * one argument and gets the real clock.
 */
export const decodeRegistryToken = (
  src: string,
  now: number = Date.now(),
): AnalysisResult => {
  if (src.trim() === "") {
    return empty("decode", "Paste the token, or the whole {\"token\": \"...\"} response.");
  }

  let text = src.trim();
  // A registry auth response wraps it.
  if (text.startsWith("{")) {
    try {
      const wrapper = JSON.parse(text) as Record<string, unknown>;
      const inner = wrapper.token ?? wrapper.access_token;
      if (typeof inner === "string") text = inner;
    } catch {
      // fall through and treat the whole thing as a token
    }
  }
  text = text.replace(/^Bearer\s+/i, "").replace(/^["']|["']$/g, "");

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  add({
    id: "DOCKER_TOKEN_IS_A_CREDENTIAL",
    severity: "high",
    lens: "security",
    title: "This token is a credential for as long as it is valid",
    resource: "token",
    detail:
      "Anybody holding it can do whatever its scope allows against that registry, with no further authentication. Registry tokens are short-lived, which limits the window and does not close it, and they turn up in CI logs and in pasted curl commands more often than passwords do.",
    fix:
      "Decoding it here is safe: everything happens in this tab and nothing is sent anywhere. Do not paste it into a ticket, a chat, or anything that keeps a log.",
  });

  // Three dot-separated parts is not enough on its own: an unwrapped
  // {"token":"a.b.c"} also splits into three. The header has to decode to JSON
  // for this to be a JWT rather than a string that happens to contain dots.
  const parts = text.split(".");
  const headerText = parts.length === 3 ? b64urlDecode(parts[0]!) : undefined;
  let headerIsJson = false;
  if (headerText !== undefined) {
    try {
      const h: unknown = JSON.parse(headerText);
      headerIsJson = h !== null && typeof h === "object";
    } catch {
      headerIsJson = false;
    }
  }

  if (parts.length !== 3 || !headerIsJson) {
    add({
      id: "DOCKER_TOKEN_OPAQUE",
      severity: "info",
      lens: "validity",
      title: "This is not a JWT, so there is nothing inside it to read",
      resource: "token",
      detail:
        "The Docker registry v2 spec does not require a JWT. Several registries, including some proxies and appliances, return an opaque string that means something only to the server that issued it. Its scope is whatever was requested, not something the token itself states.",
      fix: "Check the scope parameter of the request that obtained it, in the WWW-Authenticate header of the 401 that preceded it.",
    });
    return {
      verdict: { ok: false, title: "Opaque token", detail: "Nothing to decode." },
      findings,
    };
  }

  const payloadText = b64urlDecode(parts[1]!);
  if (payloadText === undefined) {
    return {
      verdict: {
        ok: false,
        title: "The payload is not valid base64url",
        detail: "It has three dot-separated parts but the middle one does not decode.",
      },
      findings,
    };
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(payloadText) as Record<string, unknown>;
  } catch (e) {
    return badJson(e, "A JWT payload is JSON.");
  }

  const rows: string[] = [];
  const issuer = typeof payload.iss === "string" ? payload.iss : undefined;
  const subject = typeof payload.sub === "string" ? payload.sub : undefined;
  const audience = typeof payload.aud === "string" ? payload.aud : undefined;
  const exp = typeof payload.exp === "number" ? payload.exp : undefined;
  const iat = typeof payload.iat === "number" ? payload.iat : undefined;
  const access = Array.isArray(payload.access) ? (payload.access as AccessClaim[]) : [];

  if (issuer !== undefined) rows.push(`issuer     ${issuer}`);
  if (audience !== undefined) rows.push(`registry   ${audience}`);
  rows.push(`subject    ${subject === undefined || subject === "" ? "(anonymous)" : subject}`);

  if (subject === undefined || subject === "") {
    add({
      id: "DOCKER_TOKEN_ANONYMOUS",
      severity: "info",
      lens: "reliability",
      title: "This is an anonymous token",
      resource: "sub",
      detail:
        "With no subject, the registry issued it without authentication. On Docker Hub that means the anonymous pull rate limit applies and it is counted per source IP address, which on a NAT gateway or a CI runner pool is shared with everybody else behind it.",
      fix: "Authenticate the pull, even for public images. The authenticated limit is higher and is counted per account.",
    });
  }

  if (exp !== undefined) {
    const secondsLeft = exp - Math.floor(now / 1000);
    const lifetime = iat === undefined ? undefined : exp - iat;
    rows.push(
      `expires    ${secondsLeft <= 0 ? `${-secondsLeft}s ago` : `in ${secondsLeft}s`}${
        lifetime === undefined ? "" : `  (lifetime ${lifetime}s)`
      }`,
    );
    if (secondsLeft <= 0) {
      add({
        id: "DOCKER_TOKEN_EXPIRED",
        severity: "info",
        lens: "validity",
        title: `Expired ${-secondsLeft} seconds ago`,
        resource: "exp",
        detail:
          "An expired registry token gives a 401 on the next request, which most clients handle by fetching a new one automatically. A pull that fails with 401 is more often a scope problem than an expiry problem.",
        fix: "Compare the access claims below against what the operation needs.",
      });
    }
  }

  if (access.length === 0) {
    add({
      id: "DOCKER_TOKEN_NO_SCOPE",
      severity: "medium",
      lens: "validity",
      title: "There are no access claims, so this token grants nothing specific",
      resource: "access",
      detail:
        "A registry token carries the repositories and actions it was issued for. An empty access array usually means the scope requested did not match anything the account may reach, and the registry issued a valid token that permits nothing. The resulting error is a 403 on the pull rather than a 401 on the auth.",
      fix: "Check the scope parameter in the WWW-Authenticate header, and that the repository name is spelled exactly as the registry has it.",
    });
  }

  let canPush = false;
  for (const a of access) {
    const actions = a.actions ?? [];
    if (actions.includes("push")) canPush = true;
    rows.push(`grant      ${a.type ?? "?"}:${a.name ?? "?"}  ${actions.join(", ")}`);
  }

  if (canPush) {
    add({
      id: "DOCKER_TOKEN_ALLOWS_PUSH",
      severity: "critical",
      lens: "security",
      title: "This token can PUSH, not just pull",
      resource: "actions",
      detail:
        "Whoever holds it can replace the contents of a tag in the repositories listed below. A tag is mutable, so overwriting one is enough to have a different image deployed the next time anything pulls it, with no change visible in any repository.",
      fix:
        "Treat this with the care of a deploy key. If it has been anywhere it should not, revoke the credential that issued it rather than waiting for the token to expire.",
    });
  }

  add({
    id: "DOCKER_TOKEN_NOT_VERIFIED",
    severity: "info",
    lens: "validity",
    title: "The signature is not checked here",
    resource: "signature",
    detail:
      "Verifying it needs the registry's public key, which means a network request this page deliberately does not make. So the claims below are what the token SAYS, which is what you want when you are working out why a pull was refused, and is not proof the token is genuine.",
    fix: "Nothing to change. The registry is the only thing that can validate it, and it does so on every request.",
  });

  return {
    verdict: {
      ok: !canPush,
      title:
        access.length === 0
          ? "No access claims"
          : `${access.length} grant${access.length === 1 ? "" : "s"}${canPush ? ", including push" : ", pull only"}`,
      detail:
        "Decoded in your browser. The token was not sent anywhere, which is the only safe way to look at one.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Claims",
    formattedNote: "type:name is the repository the grant applies to.",
    formattedApply: false,
  };
};
