// Three tools about things that run out: pull quota, registry storage, and the
// time spent uploading a build context nobody looked at.
//
// The Docker Hub numbers below are a DATED table rather than a live lookup,
// because a page in a browser cannot ask Docker Hub what your limit is, and
// pretending to know would be worse than saying when the figures were checked.

import { type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const kv = (src: string, name: string): string | undefined =>
  new RegExp(`^\\s*${name}\\s*[:=]\\s*(.+?)\\s*$`, "im").exec(src)?.[1];

const num = (text: string | undefined): number | undefined => {
  if (text === undefined) return undefined;
  const n = Number(text.replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** Binary sizes, as everything Docker prints uses them. */
export const parseBinarySize = (text: string): number | undefined => {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]i?)?b?\s*$/i.exec(text);
  if (m === null) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? "").toLowerCase()[0];
  const factor =
    unit === "t" ? 1024 ** 4 : unit === "g" ? 1024 ** 3 : unit === "m" ? 1024 ** 2 : unit === "k" ? 1024 : 1;
  return n * factor;
};

const human = (bytes: number): string =>
  bytes >= 1024 ** 4
    ? `${(bytes / 1024 ** 4).toFixed(2)} TiB`
    : bytes >= 1024 ** 3
      ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
      : bytes >= 1024 ** 2
        ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
        : `${(bytes / 1024).toFixed(0)} KiB`;

// ---------------------------------------------------------------------------
// 1. Docker Hub pull rate limits
// ---------------------------------------------------------------------------

/** Checked on this date. Docker has changed these before and will again. */
export const HUB_LIMITS_CHECKED = "2026-07-30";

const HUB_LIMITS: Record<string, { pulls: number; hours: number; per: string }> = {
  anonymous: { pulls: 100, hours: 6, per: "source IP address" },
  free: { pulls: 200, hours: 6, per: "account" },
  paid: { pulls: 5000, hours: 24, per: "account" },
};

export const calculateHubRateLimit = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      "Give the pulls you expect and the tier, e.g. pulls: 400, tier: anonymous, runners: 20.",
    );
  }

  const pulls = num(kv(src, "pulls")) ?? num(/(\d+)\s*pulls?/i.exec(src)?.[1]);
  const tierName = /\b(anonymous|free|paid|pro|team|business)\b/i.exec(src)?.[1]?.toLowerCase();
  const tier = tierName === undefined ? "anonymous" : ["pro", "team", "business", "paid"].includes(tierName) ? "paid" : tierName;
  const runners = num(kv(src, "runners")) ?? num(kv(src, "ips")) ?? 1;
  const hours = num(kv(src, "hours")) ?? 6;

  if (pulls === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No pull count given",
        detail: "Say how many pulls you expect, e.g. pulls: 400, and optionally the tier and how many runners share an address.",
      },
      findings: [],
    };
  }

  const limit = HUB_LIMITS[tier] ?? HUB_LIMITS.anonymous!;
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  // The budget scales with the window asked about. The tier only changes the
  // documented numbers and who the counting is against, not this arithmetic.
  const effective = (limit.pulls * hours) / limit.hours;
  const overBy = pulls - effective;

  const rows = [
    `tier            ${tier}`,
    `documented      ${limit.pulls} pulls per ${limit.hours} hours, per ${limit.per}`,
    `over ${hours}h          ${Math.round(effective)} pulls available`,
    `you expect      ${pulls}`,
    `headroom        ${Math.round(effective - pulls)}`,
  ];

  if (overBy > 0) {
    add({
      id: "DOCKER_HUB_OVER_LIMIT",
      severity: "critical",
      lens: "reliability",
      title: `${pulls} pulls in ${hours} hours is about ${Math.round(overBy)} over the ${tier} limit`,
      resource: "rate limit",
      detail:
        "Past the limit, pulls fail with a 429 and the message about too many requests. In CI that appears as a build failure with no code change behind it, and it clears on its own after the window, which makes it look intermittent rather than structural.",
      fix:
        tier === "anonymous"
          ? "Authenticate the pulls. It is the single biggest change available: the limit moves from per-IP to per-account and roughly doubles."
          : "Use a pull-through cache so repeated pulls of the same image cost one, or mirror the images you depend on into your own registry.",
    });
  }

  if (tier === "anonymous") {
    add({
      id: "DOCKER_HUB_ANONYMOUS_IS_PER_IP",
      severity: "critical",
      lens: "reliability",
      title: `The anonymous limit is counted per ${limit.per}, not per person`,
      resource: "anonymous",
      detail:
        runners > 1
          ? `Everything behind one address shares it. With ${runners} runners on one NAT gateway, that is ${Math.round(effective)} pulls between all of them, so each gets about ${Math.round(effective / runners)} before the whole pool starts failing. One noisy pipeline exhausts it for everybody.`
          : "Everything behind one address shares it: every runner, every developer on the office network, every container on the host. So the budget is not yours, and somebody else's pipeline can exhaust it.",
      fix: "Authenticate. Even a free account moves the counting to the account and doubles the number.",
    });
  }

  add({
    id: "DOCKER_HUB_MANIFEST_REQUESTS_COUNT",
    severity: "high",
    lens: "reliability",
    title: "The limit counts manifest requests, so a cached image still costs one",
    resource: "manifest",
    detail:
      "A pull always fetches the manifest to check whether the local copy is current, even when every layer is already on disk and nothing is downloaded. A multi-platform image costs more than one, because the index is fetched and then the platform manifest. So the number of pulls is higher than the number of times anything was actually transferred.",
    fix:
      "Pin by digest where you can, since that skips the tag lookup, and set imagePullPolicy to IfNotPresent in Kubernetes rather than Always.",
  });

  add({
    id: "DOCKER_HUB_MIRROR_IS_THE_REAL_FIX",
    severity: "medium",
    lens: "cost",
    title: "A pull-through cache turns many pulls into one",
    resource: "registry-mirrors",
    detail:
      "A local registry in pull-through mode fetches from Hub once and serves everything after that, so a fleet of runners costs one pull rather than one each. It also survives a Hub outage, which the rate limit discussion tends to overshadow.",
    fix:
      'Run a registry in proxy mode and point the daemon at it with "registry-mirrors" in daemon.json. Note that a mirror only covers Docker Hub, not other registries.',
  });

  add({
    id: "DOCKER_HUB_FIGURES_ARE_DATED",
    severity: "info",
    lens: "validity",
    title: `These numbers were checked on ${HUB_LIMITS_CHECKED}`,
    resource: "limits",
    detail:
      "Docker has changed the tiers and the numbers several times, and a page in your browser cannot ask Hub what your current limit is. Treat the arithmetic as the useful part and confirm the figures against Docker's pricing page.",
    fix: "Check your own limit with the ratelimitpreview endpoint, which returns the remaining count in a response header.",
  });

  return {
    verdict: {
      ok: overBy <= 0,
      title:
        overBy > 0
          ? `About ${Math.round(overBy)} pulls over`
          : `${Math.round(effective - pulls)} pulls of headroom`,
      detail: `Based on ${limit.pulls} per ${limit.hours} hours per ${limit.per}, as documented on ${HUB_LIMITS_CHECKED}.`,
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Budget",
    formattedNote: "A cached image still costs a pull, because the manifest request is what counts.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Registry storage
// ---------------------------------------------------------------------------

export const calculateRegistryStorage = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      "Give the sizes: base: 120MB, app: 15MB, tags: 50, and optionally images: 4.",
    );
  }

  const base = parseBinarySize(kv(src, "base") ?? "");
  const app = parseBinarySize(kv(src, "app") ?? kv(src, "layer") ?? "");
  const tags = num(kv(src, "tags")) ?? num(/(\d+)\s*tags?/i.exec(src)?.[1]) ?? 1;
  const images = num(kv(src, "images")) ?? 1;

  if (base === undefined && app === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No sizes given",
        detail:
          "Give at least one: base: 120MB for the shared layers, and app: 15MB for what changes per build.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const baseSize = base ?? 0;
  const appSize = app ?? 0;
  const naive = (baseSize + appSize) * tags * images;
  const shared = baseSize * images + appSize * tags * images;
  const saved = naive - shared;

  const rows = [
    `base layers, shared     ${human(baseSize)}`,
    `changing layer per tag  ${human(appSize)}`,
    `tags                    ${tags}${images > 1 ? ` x ${images} images` : ""}`,
    ``,
    `if nothing were shared  ${human(naive)}`,
    `actual, layers shared   ${human(shared)}`,
    `difference              ${human(saved)}`,
  ];

  add({
    id: "DOCKER_STORAGE_LAYERS_ARE_SHARED",
    severity: "info",
    lens: "cost",
    title: `${tags} tags cost ${human(shared)}, not ${human(naive)}`,
    resource: "blobs",
    detail:
      "A registry stores blobs by digest, so an identical base layer is stored once however many tags reference it. That is why fifty builds of the same application cost the base plus fifty small layers rather than fifty full images, and why changing the base image is far more expensive in storage than changing the application.",
    fix:
      "Order the Dockerfile so the things that change least come first. A dependency install above the source COPY keeps the expensive layer shared across every build.",
  });

  if (baseSize > 0 && appSize > 0 && baseSize / appSize > 5) {
    add({
      id: "DOCKER_STORAGE_BASE_DOMINATES",
      severity: "medium",
      lens: "cost",
      title: `The base is ${Math.round(baseSize / appSize)} times the changing layer`,
      resource: "base",
      detail:
        "So the storage is dominated by something that is identical in every tag, and the pull time for a cold client is too. This is the case where switching to a slimmer base pays back across every image and every puller at once.",
      fix:
        "Compare alpine, -slim and distroless for the same runtime. The saving multiplies by every image built on it.",
    });
  }

  add({
    id: "DOCKER_STORAGE_DELETE_DOES_NOT_FREE",
    severity: "critical",
    lens: "cost",
    title: "Deleting a tag frees nothing until garbage collection runs",
    resource: "garbage collection",
    detail:
      "Deleting a manifest removes the reference and leaves every blob in place. For the CNCF distribution registry, garbage collection is a separate command that must run with the registry in read-only mode, or it can delete a blob that an in-flight push is about to reference. So storage grows monotonically until somebody schedules a maintenance window, and the graphs show it growing while the tag count falls.",
    fix:
      "Schedule garbage collection with the registry read-only. On a managed registry, check whether its lifecycle policy actually reclaims storage or only hides tags.",
  });

  add({
    id: "DOCKER_STORAGE_COMPRESSED_NOT_EXTRACTED",
    severity: "info",
    lens: "cost",
    title: "A registry stores the compressed blobs",
    resource: "size",
    detail:
      "Which is smaller than what docker images reports, because that is the extracted size on disk. For registry cost use the compressed number; for node disk planning use the extracted one. Neither is wrong and they will never agree.",
    fix: "Take the sizes from a manifest rather than from docker images when working out registry cost.",
  });

  add({
    id: "DOCKER_STORAGE_MULTI_ARCH_MULTIPLIES",
    severity: "medium",
    lens: "cost",
    title: "Every extra platform is another full set of layers",
    resource: "platforms",
    detail:
      "Layers are shared by digest, and an arm64 layer is a different digest from the amd64 one even for identical source. So a two-platform image is close to twice the storage, plus the attestation blobs BuildKit adds. Multi-arch is worth having and is not free.",
    fix: "Build the platforms you actually deploy to. A third platform nobody runs is pure storage.",
  });

  return {
    verdict: {
      ok: true,
      title: `${human(shared)} for ${tags} tag${tags === 1 ? "" : "s"}${images > 1 ? ` across ${images} images` : ""}`,
      detail:
        "Layers are stored once per digest, so the shared base is counted once no matter how many tags reference it.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Storage",
    formattedNote: "Compressed sizes, which is what a registry actually holds.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Build context
// ---------------------------------------------------------------------------

export const analyzeBuildContext = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "analyze",
      "Paste a file list with sizes, e.g. from du -a . or find . -type f -printf '%s %p\\n'.",
    );
  }

  interface Entry {
    path: string;
    bytes: number;
  }

  const entries: Entry[] = [];
  for (const raw of src.split("\n")) {
    const text = raw.trim();
    if (text === "") continue;
    // `du -a` is "SIZE\tPATH" in blocks or with -h; find -printf is "BYTES PATH".
    const m = /^(\d+(?:\.\d+)?\s*[kmgtKMGT]?)\s+(.+)$/.exec(text);
    if (m === null) continue;
    const bytes = parseBinarySize(m[1]!);
    if (bytes === undefined) continue;
    entries.push({ path: m[2]!.replace(/^\.\//, ""), bytes });
  }

  if (entries.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No sized entries found",
        detail:
          "Each line needs a size and a path. du -a . or find . -type f -printf '%s %p\\n' both produce that shape.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  // Group by first path segment, which is the useful granularity. A name is a
  // directory only if something appeared beneath it: a single large file at the
  // top level is not something a .dockerignore entry should be suggested for,
  // and calling it a directory in the finding would be wrong.
  const byTop = new Map<string, number>();
  const isDir = new Set<string>();
  for (const e of entries) {
    const parts = e.path.split("/");
    const top = parts[0] ?? e.path;
    if (parts.length > 1) isDir.add(top);
    byTop.set(top, (byTop.get(top) ?? 0) + e.bytes);
  }
  const total = [...byTop.values()].reduce((n, v) => n + v, 0);
  const sorted = [...byTop.entries()].sort((a, b) => b[1] - a[1]);

  const rows = sorted
    .slice(0, 15)
    .map(([name, bytes]) => `${human(bytes).padStart(11)}  ${Math.round((bytes / total) * 100)
      .toString()
      .padStart(3)}%  ${name}`);

  const share = (name: string): number => (byTop.get(name) ?? 0) / (total || 1);

  if (share(".git") > 0.1) {
    add({
      id: "DOCKER_CONTEXT_GIT_DIRECTORY",
      severity: "critical",
      lens: "cost",
      title: `.git is ${human(byTop.get(".git")!)}, ${Math.round(share(".git") * 100)}% of the context`,
      resource: ".git",
      detail:
        "The whole repository history is uploaded to the daemon before the first instruction runs, on every build, and is never needed inside the image. On a repository with any age this is usually the largest single thing in the context and it dominates the pause before anything appears to happen.",
      fix: "Add .git to .dockerignore. It is the single highest-value line in that file.",
    });
  }

  if (share("node_modules") > 0.1) {
    add({
      id: "DOCKER_CONTEXT_NODE_MODULES",
      severity: "high",
      lens: "cost",
      title: `node_modules is ${human(byTop.get("node_modules")!)} of the context`,
      resource: "node_modules",
      detail:
        "It is slow to upload and wrong to copy: a local install may hold binaries built for a different platform than the image, which then fail at run time with an architecture error rather than an obvious one. The install belongs inside the build, where it also caches properly.",
      fix: "Add node_modules to .dockerignore and run npm ci in the Dockerfile.",
    });
  }

  const bulky = sorted.filter(
    ([name, bytes]) =>
      isDir.has(name) && bytes / total > 0.15 && name !== ".git" && name !== "node_modules",
  );
  if (bulky.length > 0) {
    add({
      id: "DOCKER_CONTEXT_LARGE_DIRECTORY",
      severity: "medium",
      lens: "cost",
      title: `${bulky.map(([n]) => n).join(", ")} ${bulky.length === 1 ? "is" : "are"} a large share of the context`,
      resource: bulky.map(([n]) => n).join(", "),
      detail:
        "Anything not consumed by a COPY is uploaded for nothing. Test fixtures, sample data, build output from a previous local run and documentation images are the usual culprits, and none of them belongs in a build context.",
      fix: "Check whether the Dockerfile actually copies these. If not, add them to .dockerignore.",
    });
  }

  add({
    id: "DOCKER_CONTEXT_UPLOADED_BEFORE_ANYTHING_RUNS",
    severity: "high",
    lens: "cost",
    title: `${human(total)} is transferred to the daemon before the first instruction`,
    resource: "context",
    detail:
      "The pause labelled sending build context is this, and it happens whether or not any of it is copied. On a remote daemon or Docker Desktop, where the daemon is across a VM boundary, it is slower again. BuildKit transfers incrementally and caches between builds, so the first build pays the full cost and later ones pay for what changed.",
    fix:
      "A .dockerignore is the only fix. Building from a subdirectory does not help, because the context is what you pass on the command line rather than what the Dockerfile reads.",
  });

  add({
    id: "DOCKER_CONTEXT_DOCKERIGNORE_IS_THE_LEVER",
    severity: "info",
    lens: "cost",
    title: "A .dockerignore is read before anything is sent",
    resource: ".dockerignore",
    detail:
      "The excluded files never leave your machine, so this is a real saving rather than a filter applied afterwards. It also makes the build cache more stable: a file that is not in the context cannot invalidate a COPY layer by changing.",
    fix: "Start with .git, node_modules, and any build output directory.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${human(total)} across ${entries.length} file${entries.length === 1 ? "" : "s"}`,
      detail:
        "All of it is uploaded before the build starts. Anything the Dockerfile does not COPY is pure cost.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Largest top-level entries",
    formattedApply: false,
  };
};
