// Container image reference parsing, resolution and validation.
//
// An image reference looks like a URL and is not one. There is no scheme, the
// host is optional, and whether the first path component is a registry host or
// a namespace on Docker Hub is decided by a rule that is nowhere in the string
// itself: that component is a host only if it contains a "." or a ":", or is
// exactly "localhost". So `myregistry/app` is docker.io/myregistry/app and
// `myregistry.io/app` is a registry called myregistry.io. One dot is the
// difference between pulling from your own registry and a 404 from Docker Hub,
// and it is the reason this is a parser rather than a split on "/".
//
// The other half of the job is the defaults, because they are invisible and
// they change behaviour: an absent tag becomes `latest`, `latest` makes
// Kubernetes default imagePullPolicy to Always, any other tag defaults it to
// IfNotPresent, and a digest wins over a tag whenever both are written.
//
// Everything here is derived from the reference itself. The registry is never
// contacted, so nothing below claims an image exists, that a tag resolves, or
// what architecture a digest carries.

import type { AnalysisResult, Finding, Lens, Severity } from "./findings";

// --- grammar ---------------------------------------------------------------

// A host component: letters, digits and interior hyphens. Case is allowed
// because DNS is case-insensitive, unlike the repository path.
const HOST_COMPONENT = /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$/;

// A path component is lowercase alphanumeric runs joined by a single "." or
// "_", a double "__", or one or more "-". It can neither start nor end with a
// separator. This is the rule that makes an uppercase letter illegal.
const PATH_COMPONENT = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;

// [a-zA-Z0-9_] then up to 127 more of [a-zA-Z0-9._-]. Tags may carry uppercase
// even though repository names may not, which is its own small surprise.
const TAG = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/;

/** Length limit on the path, that is, the reference with the host removed. */
const PATH_MAX = 255;

/** Digest lengths in hex characters, by algorithm. */
const DIGEST_LENGTH: Record<string, number> = { sha256: 64, sha512: 128 };

// --- registries ------------------------------------------------------------

type RegistryKind =
  | "hub"
  | "ecr"
  | "ecr-public"
  | "gcr"
  | "artifact"
  | "ghcr"
  | "quay"
  | "acr"
  | "k8s"
  | "k8s-legacy"
  | "gh-legacy"
  | "mcr"
  | "local"
  | "other";

interface RegistryInfo {
  kind: RegistryKind;
  label: string;
  /** How many path components this registry requires, where it is fixed. */
  minPath?: number;
  /** The documented shape, quoted back when the path is the wrong length. */
  shape?: string;
  /** ECR only: the account id and region encoded in the hostname. */
  account?: string;
  region?: string;
}

const ECR_HOST = /^(\d+)\.dkr\.ecr(-fips)?\.([a-z0-9-]+)\.amazonaws\.com(\.cn)?$/;
const ARTIFACT_HOST = /^([a-z0-9-]+)-docker\.pkg\.dev$/;
const GCR_HOST = /^(?:[a-z0-9-]+\.)?gcr\.io$/;
const ACR_HOST = /^[a-zA-Z0-9]+\.azurecr\.io$/;
const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/;

const registryInfo = (hostname: string): RegistryInfo => {
  const h = hostname.toLowerCase();

  if (h === "docker.io") return { kind: "hub", label: "Docker Hub" };
  if (h === "ghcr.io") {
    return {
      kind: "ghcr",
      label: "GitHub Container Registry",
      minPath: 2,
      shape: "ghcr.io/OWNER/IMAGE",
    };
  }
  if (h === "quay.io") {
    return {
      kind: "quay",
      label: "Quay",
      minPath: 2,
      shape: "quay.io/ORGANISATION/IMAGE",
    };
  }
  if (h === "registry.k8s.io") {
    return { kind: "k8s", label: "the Kubernetes project registry" };
  }
  if (h === "k8s.gcr.io") {
    return { kind: "k8s-legacy", label: "the frozen Kubernetes registry" };
  }
  if (h === "docker.pkg.github.com") {
    return { kind: "gh-legacy", label: "the old GitHub Packages Docker registry" };
  }
  if (h === "mcr.microsoft.com") {
    return { kind: "mcr", label: "Microsoft Container Registry" };
  }
  if (h === "public.ecr.aws") {
    return {
      kind: "ecr-public",
      label: "Amazon ECR Public",
      minPath: 2,
      shape: "public.ecr.aws/REGISTRY-ALIAS/IMAGE",
    };
  }

  const ecr = ECR_HOST.exec(h);
  if (ecr) {
    return {
      kind: "ecr",
      label: "Amazon ECR",
      account: ecr[1],
      region: ecr[3],
    };
  }

  const artifact = ARTIFACT_HOST.exec(h);
  if (artifact) {
    return {
      kind: "artifact",
      label: `Google Artifact Registry in ${artifact[1]}`,
      minPath: 3,
      shape: "REGION-docker.pkg.dev/PROJECT/REPOSITORY/IMAGE",
    };
  }

  if (GCR_HOST.test(h)) {
    return {
      kind: "gcr",
      label: "Google Container Registry",
      minPath: 2,
      shape: "gcr.io/PROJECT/IMAGE",
    };
  }
  if (ACR_HOST.test(h)) return { kind: "acr", label: "Azure Container Registry" };
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") {
    return { kind: "local", label: "a registry on this machine" };
  }

  return { kind: "other", label: "a private or self-hosted registry" };
};

/**
 * First components that read as somebody's registry rather than as a Docker
 * Hub organisation. Used only to raise the severity of the "this went to
 * Docker Hub" note, never to invent one: the note is emitted either way.
 */
const REGISTRY_LOOKING = /(^|[-_.])(registry|harbor|nexus|artifactory)([-_.]|$)/;

// --- parsing ---------------------------------------------------------------

export interface ParsedImageRef {
  /** The reference exactly as written, after any prefix was stripped. */
  raw: string;
  /** 1-based line it was read from. */
  line: number;
  /** Other lines carrying the same reference, when the input repeats it. */
  repeats: number[];
  /** A scheme that should not be there, e.g. "https". */
  scheme: string;
  /** Whether a value is behind a template expression and cannot be checked. */
  templated: boolean;

  /** Host without the port. Resolved, so "docker.io" when none was written. */
  hostname: string;
  /** "" when no port was written. */
  port: string;
  /** True when the reference carried no host at all. */
  registryImplied: boolean;
  /** hostname, plus ":port" when there is one. */
  registry: string;

  /** The path as the visitor wrote it, host removed. */
  pathWritten: string;
  /** The resolved path, with "library/" added for official Hub images. */
  path: string;
  components: string[];
  /** Everything but the last component, "" when there is none. */
  namespace: string;
  /** The last path component. */
  repository: string;
  /** True when the namespace was written rather than implied. */
  namespaceWritten: boolean;

  /** Resolved tag: "latest" when nothing was written and there is no digest. */
  tag: string;
  tagWritten: boolean;
  /** Full digest as written, "" when absent. */
  digest: string;
  digestAlgorithm: string;
  digestHex: string;

  /** The fully-qualified form. */
  canonical: string;
  /** What Kubernetes would default imagePullPolicy to. */
  pullPolicy: "Always" | "IfNotPresent";
}

const TEMPLATE = /\{\{|\$\{|\$\(|%\{/;

/**
 * Split a reference into its parts and fill in every default. This never
 * throws and never rejects: an unparseable reference still yields a shape, and
 * the checks below are what say which field is wrong.
 */
export const parseImageRef = (
  input: string,
  line: number,
  repeats: number[] = [],
): ParsedImageRef => {
  let value = input.trim();
  let scheme = "";

  // A pasted registry URL keeps its scheme, and no container runtime accepts
  // one. Strip it so the rest of the fields still get explained.
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(value);
  if (schemeMatch) {
    scheme = schemeMatch[1];
    value = value.slice(schemeMatch[0].length);
  }

  const templated = TEMPLATE.test(value);

  // The digest is always last, so it comes off first. Splitting on "@" before
  // looking for a tag also keeps the digest's own colon out of the tag search.
  const at = value.indexOf("@");
  const namePart = at === -1 ? value : value.slice(0, at);
  const digest = at === -1 ? "" : value.slice(at + 1).trim();

  let digestAlgorithm = "";
  let digestHex = "";
  if (digest !== "") {
    const colon = digest.indexOf(":");
    if (colon === -1) {
      digestHex = digest;
    } else {
      digestAlgorithm = digest.slice(0, colon);
      digestHex = digest.slice(colon + 1);
    }
  }

  // Tag versus port. A colon is a tag separator only when it comes after the
  // last "/": in `localhost:5000/app` the colon is before the slash, so it is
  // a port on the host and not a tag on the repository.
  const lastColon = namePart.lastIndexOf(":");
  const lastSlash = namePart.lastIndexOf("/");
  const tagWritten = lastColon !== -1 && lastColon > lastSlash;
  const writtenTag = tagWritten ? namePart.slice(lastColon + 1) : "";
  const name = tagWritten ? namePart.slice(0, lastColon) : namePart;

  // The registry-detection rule, and the whole reason for this page.
  const firstSlash = name.indexOf("/");
  const first = firstSlash === -1 ? "" : name.slice(0, firstSlash);
  const looksLikeHost =
    firstSlash !== -1 &&
    (first.includes(".") || first.includes(":") || first === "localhost");

  let hostWritten = looksLikeHost ? first : "";
  let pathWritten = looksLikeHost ? name.slice(firstSlash + 1) : name;

  let hostname = hostWritten;
  let port = "";
  if (hostname.includes(":")) {
    const idx = hostname.lastIndexOf(":");
    port = hostname.slice(idx + 1);
    hostname = hostname.slice(0, idx);
  }

  const registryImplied = hostWritten === "";
  if (registryImplied) hostname = "docker.io";

  // index.docker.io and registry-1.docker.io are the same registry under its
  // API names. Docker itself normalises them, so the resolved form does too.
  const hubAlias =
    hostname.toLowerCase() === "index.docker.io" ||
    hostname.toLowerCase() === "registry-1.docker.io";
  if (hubAlias) hostname = "docker.io";

  // Docker Hub official images live under an implicit `library/` namespace.
  const isHub = hostname.toLowerCase() === "docker.io" && port === "";
  const namespaceWritten = pathWritten.includes("/");
  const path =
    isHub && !namespaceWritten && pathWritten !== ""
      ? `library/${pathWritten}`
      : pathWritten;

  const components = path === "" ? [] : path.split("/");
  const repository = components.length ? components[components.length - 1] : "";
  const namespace = components.slice(0, -1).join("/");

  // A digest suppresses the `latest` default: with content addressed directly,
  // there is nothing for a tag to resolve.
  const tag = tagWritten ? writtenTag : digest === "" ? "latest" : "";

  const registry = port === "" ? hostname : `${hostname}:${port}`;
  const canonical =
    `${registry}/${path}` +
    (tag === "" ? "" : `:${tag}`) +
    (digest === "" ? "" : `@${digest}`);

  // Kubernetes reads only the tag when defaulting imagePullPolicy, and it
  // applies the same `latest` default first. So a reference with a digest and
  // no tag defaults to IfNotPresent, and `:latest@sha256:...` defaults to
  // Always even though the content is pinned.
  const pullPolicy = tag === "latest" ? "Always" : "IfNotPresent";

  return {
    raw: value,
    line,
    repeats,
    scheme,
    templated,
    hostname,
    port,
    registryImplied,
    registry,
    pathWritten,
    path,
    components,
    namespace,
    repository,
    namespaceWritten,
    tag,
    tagWritten,
    digest,
    digestAlgorithm,
    digestHex,
    canonical,
    pullPolicy,
  };
};

// --- checks ----------------------------------------------------------------

/** Why one path component fails the grammar, in the words of the grammar. */
const pathComponentFault = (component: string): string | null => {
  if (component === "") return "it is empty, which means two slashes in a row";
  if (/[A-Z]/.test(component)) {
    return "it contains an uppercase letter, and repository names are lowercase only";
  }
  if (/^[._-]/.test(component)) {
    return `it starts with "${component[0]}", and a component must start with a letter or a digit`;
  }
  if (/[._-]$/.test(component)) {
    return `it ends with "${component[component.length - 1]}", and a component must end with a letter or a digit`;
  }
  const bad = [...new Set(component.split("").filter((c) => !/[a-z0-9._-]/.test(c)))];
  if (bad.length) {
    return `it contains ${bad.map((c) => `"${c}"`).join(", ")}, and only lowercase letters, digits, ".", "_" and "-" are allowed`;
  }
  if (!PATH_COMPONENT.test(component)) {
    return 'its separators are wrong: "." and "_" must be single and must sit between alphanumeric runs, "__" and runs of "-" are the only doubled forms';
  }
  return null;
};

const checkRef = (ref: ParsedImageRef): Finding[] => {
  const out: Finding[] = [];
  const resource = ref.raw.length > 70 ? `${ref.raw.slice(0, 67)}...` : ref.raw;

  const add = (
    id: string,
    severity: Severity,
    lens: Lens,
    title: string,
    detail: string,
    fix: string,
    evidence?: string,
  ): void => {
    out.push({ id, severity, lens, title, resource, line: ref.line, detail, fix, evidence });
  };

  // Nothing behind a template can be judged, so nothing is.
  if (ref.templated) {
    add(
      "IMG_TEMPLATED",
      "info",
      "validity",
      "This reference contains a template expression",
      "Part of the reference is filled in at render or build time, so what actually gets pulled is not in this text. The fields that are literal are still shown below.",
      "Check the rendered output, for example with helm template or after envsubst, rather than the source.",
    );
    return out;
  }

  const info = registryInfo(ref.hostname);

  if (ref.scheme !== "") {
    add(
      "IMG_SCHEME_PREFIX",
      "high",
      "validity",
      `An image reference has no scheme, and this one starts with "${ref.scheme}://"`,
      "References are not URLs. A runtime reads the whole string as a repository name, so the scheme becomes part of it and the pull fails with a name that is not what you meant.",
      `Drop the scheme: ${ref.raw}`,
    );
  }

  if (/\s/.test(ref.raw)) {
    add(
      "IMG_WHITESPACE",
      "high",
      "validity",
      "There is whitespace inside this reference",
      "A space usually arrives from a wrapped line or a copy out of a console. It is not a legal character anywhere in a reference.",
      "Remove the whitespace.",
    );
  }

  // --- host ---------------------------------------------------------------

  if (!ref.registryImplied) {
    for (const component of ref.hostname.split(".")) {
      if (!HOST_COMPONENT.test(component)) {
        add(
          "IMG_BAD_HOST",
          "high",
          "validity",
          `"${component}" is not a valid part of a registry hostname`,
          "Each dot-separated part of the host is letters, digits and interior hyphens. Anything else is not a hostname, so the reference cannot resolve.",
          "Correct the registry hostname.",
          ref.hostname,
        );
        break;
      }
    }
  }

  if (ref.port !== "") {
    if (!/^\d+$/.test(ref.port)) {
      add(
        "IMG_BAD_PORT",
        "high",
        "validity",
        `"${ref.port}" is not a port number`,
        'The colon before the last "/" is a port on the registry host, so what follows it has to be digits. If you meant a tag, it belongs after the repository name, not after the host.',
        `A tag goes at the end: ${ref.hostname}/REPOSITORY:${ref.port}`,
      );
    } else {
      const n = Number(ref.port);
      if (n < 1 || n > 65535) {
        add(
          "IMG_BAD_PORT",
          "high",
          "validity",
          `Port ${ref.port} is out of range`,
          "A TCP port is between 1 and 65535.",
          "Correct the registry port.",
        );
      }
    }
  }

  // The case where a host was pasted with nothing after it. Docker does not
  // reject this: it reads the host as a Docker Hub repository name and the
  // port as a tag, which is why the error names an image nobody wrote.
  if (ref.registryImplied && (ref.pathWritten.includes(".") || ref.raw.startsWith("localhost"))
      && !ref.pathWritten.includes("/")) {
    add(
      "IMG_HOST_WITHOUT_REPOSITORY",
      "high",
      "validity",
      `This looks like a registry host with no repository after it`,
      `There is no "/" in this reference, so nothing here can be a host. "${ref.pathWritten}" is read as a Docker Hub repository name${ref.tagWritten ? ` and "${ref.tag}" as its tag` : ""}, and the pull goes to Docker Hub.`,
      `Add the repository: ${ref.raw}/NAMESPACE/IMAGE`,
      `resolved to ${ref.canonical}`,
    );
  }

  // --- path ---------------------------------------------------------------

  if (ref.path === "") {
    add(
      "IMG_NO_REPOSITORY",
      "high",
      "validity",
      "There is no repository name",
      "Everything after the registry host and before the tag is the repository path, and it cannot be empty.",
      "Add the repository, for example registry.example.com/team/api.",
    );
  }

  for (const component of ref.components) {
    const fault = pathComponentFault(component);
    if (!fault) continue;

    const uppercase = /[A-Z]/.test(component);
    add(
      uppercase ? "IMG_UPPERCASE_REPOSITORY" : "IMG_BAD_REPOSITORY",
      "high",
      "validity",
      `"${component}" is not a valid repository path component: ${fault}`,
      uppercase
        ? `A repository name is lowercase only. An uppercase letter does not produce a "bad name" message from most tooling, it produces a name that does not exist, so the failure reads exactly like a missing image or a private repository you cannot see.${info.kind === "ghcr" ? " GitHub allows uppercase in owner and repository names, and GHCR does not, which is why this catches people on ghcr.io specifically." : ""}`
        : "The path is one or more components joined by slashes. Each is lowercase alphanumeric runs separated by a single dot, a single underscore, a double underscore, or one or more hyphens.",
      uppercase
        ? `Lowercase it: ${component.toLowerCase()}`
        : "Correct the component so it starts and ends with a letter or a digit.",
      ref.pathWritten,
    );
  }

  if (ref.pathWritten.length > PATH_MAX) {
    add(
      "IMG_PATH_TOO_LONG",
      "high",
      "validity",
      `The repository path is ${ref.pathWritten.length} characters, over the 255 limit`,
      "The limit applies to the path with the registry host removed.",
      "Shorten the path.",
    );
  }

  // --- tag ----------------------------------------------------------------

  if (ref.tagWritten) {
    const tag = ref.tag;
    if (tag === "") {
      add(
        "IMG_EMPTY_TAG",
        "high",
        "validity",
        "The tag is empty",
        "There is a colon at the end with nothing after it. An empty tag is not the same as no tag: it does not fall back to latest, it fails to parse.",
        "Remove the trailing colon, or name the tag.",
      );
    } else if (tag.includes("+")) {
      add(
        "IMG_TAG_PLUS",
        "high",
        "validity",
        `"${tag}" is not a valid tag: "+" is not a legal tag character`,
        'Semantic versioning writes build metadata after a "+", and the tag grammar does not include it: a tag is [a-zA-Z0-9_] then up to 127 of [a-zA-Z0-9._-]. CI that tags straight from a semver string produces this and the push is rejected.',
        `Substitute a legal separator: ${tag.replace(/\+/g, "_")} or ${tag.replace(/\+/g, "-")}.`,
      );
    } else if (/^[.-]/.test(tag)) {
      add(
        "IMG_TAG_LEADING_CHAR",
        "high",
        "validity",
        `A tag cannot start with "${tag[0]}"`,
        "The first character of a tag must be a letter, a digit or an underscore. Everything after it may also be a dot or a hyphen.",
        `Drop the leading character: ${tag.replace(/^[.-]+/, "")}`,
      );
    } else if (tag.length > 128) {
      add(
        "IMG_TAG_TOO_LONG",
        "high",
        "validity",
        `This tag is ${tag.length} characters, over the 128 limit`,
        "A tag is one leading character plus at most 127 more.",
        "Shorten the tag.",
      );
    } else if (!TAG.test(tag)) {
      const bad = [...new Set(tag.split("").filter((c) => !/[a-zA-Z0-9._-]/.test(c)))];
      add(
        "IMG_BAD_TAG",
        "high",
        "validity",
        `"${tag}" is not a valid tag`,
        bad.length
          ? `A tag may contain letters, digits, underscores, dots and hyphens. ${bad.map((c) => `"${c}"`).join(", ")} ${bad.length === 1 ? "is" : "are"} not among them.`
          : "A tag is [a-zA-Z0-9_] followed by up to 127 characters from [a-zA-Z0-9._-].",
        "Rewrite the tag using letters, digits, underscores, dots and hyphens.",
      );
    }
  }

  // --- digest -------------------------------------------------------------

  if (ref.raw.split("@").length > 2) {
    add(
      "IMG_MULTIPLE_DIGESTS",
      "high",
      "validity",
      'There is more than one "@" in this reference',
      "A reference carries at most one digest, and it is the last thing in the string.",
      "Keep a single @sha256:... at the end.",
    );
  }

  if (ref.digest !== "") {
    const expected = DIGEST_LENGTH[ref.digestAlgorithm];

    if (ref.digestAlgorithm === "") {
      add(
        "IMG_DIGEST_NO_ALGORITHM",
        "high",
        "validity",
        "The digest has no algorithm prefix",
        'A digest is an algorithm, a colon, then the hex. Without the "sha256:" prefix there is nothing to say how to interpret the bytes, and the reference does not parse.',
        `Write it as @sha256:${ref.digestHex}`,
      );
    } else if (expected === undefined) {
      add(
        "IMG_DIGEST_ALGORITHM",
        "medium",
        "validity",
        `"${ref.digestAlgorithm}" is not a digest algorithm registries use`,
        "In practice registries address content by sha256, and sha512 is the only other registered algorithm. Anything else will not be recognised.",
        "Use the sha256 digest the registry reported on push.",
      );
    } else if (/[A-Z]/.test(ref.digestHex)) {
      add(
        "IMG_DIGEST_CASE",
        "high",
        "validity",
        "This digest contains uppercase hex",
        "Digest hex is lowercase. An uppercase digest is compared as a different string and does not match the manifest it was copied from, which is easy to produce by pasting through a tool that shouts hex.",
        `Lowercase it: sha256:${ref.digestHex.toLowerCase()}`,
      );
    } else if (!/^[0-9a-f]*$/.test(ref.digestHex)) {
      const bad = [...new Set(ref.digestHex.split("").filter((c) => !/[0-9a-f]/.test(c)))];
      add(
        "IMG_DIGEST_ALPHABET",
        "high",
        "validity",
        "This digest contains characters that are not hex",
        `A digest is hexadecimal, so only 0 to 9 and a to f. This one contains ${bad.map((c) => `"${c}"`).join(", ")}.`,
        "Copy the digest again from the registry or from docker inspect.",
      );
    } else if (ref.digestHex.length !== expected) {
      add(
        "IMG_DIGEST_LENGTH",
        "high",
        "validity",
        `A ${ref.digestAlgorithm} digest is ${expected} hex characters, and this one is ${ref.digestHex.length}`,
        ref.digestHex.length === 12 || ref.digestHex.length === 10
          ? "Twelve characters is the short form of a local image ID, which docker images prints. An image ID is the digest of the image config on your machine, and it is not the manifest digest a registry addresses content by, so it can never be used in a reference."
          : "The hex is the wrong length, so this is a truncated paste rather than a digest the registry will recognise.",
        "Take the full digest from docker buildx imagetools inspect, from crane digest, or from the push output.",
        ref.digest,
      );
    }
  }

  // --- registry-specific shapes -------------------------------------------

  if (info.minPath !== undefined && ref.path !== "" && ref.components.length < info.minPath) {
    add(
      "IMG_REGISTRY_PATH_SHAPE",
      "high",
      "validity",
      `${info.label} needs ${info.minPath} path components, and this has ${ref.components.length}`,
      `This registry fixes the meaning of each path component, so a short path is not a shorter name, it is a name that does not exist.`,
      `The shape is ${info.shape}.`,
    );
  }

  if (info.kind === "ecr") {
    if (info.account !== undefined && info.account.length !== 12) {
      add(
        "IMG_ECR_ACCOUNT",
        "high",
        "validity",
        `"${info.account}" is not a 12-digit AWS account id`,
        "An ECR hostname begins with the account id that owns the registry, and it is always twelve digits. A short one is usually a leading zero lost to a spreadsheet.",
        "Pad the account id back to twelve digits.",
        ref.hostname,
      );
    }
    if (info.region !== undefined && !AWS_REGION.test(info.region)) {
      add(
        "IMG_ECR_REGION",
        "high",
        "validity",
        `"${info.region}" does not look like an AWS region`,
        "The segment between .ecr. and .amazonaws.com is the region, written like eu-west-1.",
        "Correct the region in the hostname.",
        ref.hostname,
      );
    }
    add(
      "IMG_ECR_ENVIRONMENT_SPECIFIC",
      "info",
      "reliability",
      "This ECR reference names one account and one region",
      `The hostname encodes account ${info.account} and region ${info.region}, so this reference is specific to that environment. The same manifest promoted to another account, or a cluster in another region, pulls from a registry it may have no permission on, and cross-region pulls add both latency and data transfer.`,
      "Keep the registry host in a variable or an overlay per environment, and replicate the repository, rather than hard-coding one account's hostname across environments.",
    );
  }

  if (info.kind === "k8s-legacy") {
    add(
      "IMG_K8S_GCR_FROZEN",
      "medium",
      "reliability",
      "k8s.gcr.io is frozen",
      "The Kubernetes project moved to registry.k8s.io and stopped publishing to k8s.gcr.io. Images already there still resolve, but nothing released since is available, so a version bump against this host fails to pull.",
      `Use registry.k8s.io/${ref.path}.`,
    );
  }

  if (info.kind === "gh-legacy") {
    add(
      "IMG_GITHUB_LEGACY_REGISTRY",
      "medium",
      "reliability",
      "docker.pkg.github.com is the superseded GitHub registry",
      "GitHub replaced the Packages Docker registry with GitHub Container Registry, which has a different hostname and a different path shape.",
      "Move to ghcr.io/OWNER/IMAGE.",
    );
  }

  if (info.kind === "gcr") {
    add(
      "IMG_GCR_SUPERSEDED",
      "info",
      "reliability",
      "gcr.io is Container Registry, which Artifact Registry replaced",
      "Google's newer registry is served from REGION-docker.pkg.dev and adds a repository level between the project and the image, so a migration changes the reference and not only the host.",
      "Plan the move to REGION-docker.pkg.dev/PROJECT/REPOSITORY/IMAGE.",
    );
  }

  // --- what the defaults did ----------------------------------------------

  if (ref.registryImplied && ref.namespaceWritten) {
    const suspicious = REGISTRY_LOOKING.test(ref.components[0] ?? "");
    add(
      "IMG_HUB_NAMESPACE_NOT_REGISTRY",
      suspicious ? "medium" : "info",
      "validity",
      `"${ref.components[0]}" is being read as a Docker Hub namespace, not a registry`,
      `The first component is treated as a registry host only when it contains a "." or a ":", or is exactly "localhost". "${ref.components[0]}" has none of those, so this resolves to ${ref.canonical} and the pull goes to Docker Hub.`,
      suspicious
        ? `If that is your registry, it needs its host name: ${ref.components[0]}.example.com/${ref.components.slice(1).join("/")} or ${ref.components[0]}:5000/${ref.components.slice(1).join("/")}.`
        : "Nothing to change if Docker Hub is where this image lives. If it is not, the registry host has to be written out in full.",
    );
  }

  if (ref.registryImplied && !ref.namespaceWritten && ref.path !== "") {
    add(
      "IMG_HUB_OFFICIAL_IMAGE",
      "info",
      "validity",
      `"${ref.pathWritten}" resolves to the official image docker.io/library/${ref.pathWritten}`,
      'A single-component name on Docker Hub gets an implicit "library/" namespace, which is where Docker\'s official images live. The name is not a local one and not one of your organisation\'s: it is whatever Docker publishes under that name. Anonymous pulls from Docker Hub are also rate limited by client IP, which is a common cause of ImagePullBackOff on a busy cluster.',
      "Nothing to change if you meant the official image. Write the host and namespace out in full if you meant your own copy, and consider a pull-through cache or a mirror for the rate limit.",
    );
  }

  if (ref.digest !== "" && ref.tagWritten) {
    add(
      "IMG_TAG_AND_DIGEST",
      "medium",
      "validity",
      `Both a tag and a digest are set, so the tag "${ref.tag}" decides nothing`,
      `When a reference carries both, the digest is what gets pulled and the tag is documentation. Editing the tag on a line like this changes nothing about which bytes run, which is the opposite of what most people expect while doing it.${ref.tag === "latest" ? " There is a second effect here: Kubernetes defaults imagePullPolicy from the tag alone, so :latest@sha256:... still defaults to Always even though the content is already pinned." : ""}`,
      "Change the digest when you want to change what runs, and keep the tag only as a human-readable label for it.",
    );
  }

  if (ref.digest !== "") {
    add(
      "IMG_DIGEST_PINNED",
      "info",
      "reliability",
      "This reference is pinned by digest",
      "A digest addresses the manifest content, so it always resolves to the same bytes and cannot be moved by anyone pushing to the registry. Two caveats: the digest of a multi-architecture index is not the digest of the per-platform manifest inside it, and a registry that garbage-collects untagged manifests can delete content that only a digest refers to.",
      "Keep a tag alongside it in the same commit so the pinned version is still readable, and keep a tag on the image in the registry so lifecycle policies do not collect it.",
    );
  }

  if (!ref.tagWritten && ref.digest === "" && ref.path !== "") {
    add(
      "IMG_IMPLICIT_LATEST",
      "medium",
      "reliability",
      "No tag, so this is :latest",
      'An absent tag is not "the newest image": it is the literal tag name "latest", which points at whatever was pushed to it last and can be moved at any time. Kubernetes then defaults imagePullPolicy to Always, because the tag resolves to latest, so every pod start re-resolves the tag.',
      `Pin a real version: ${ref.registry}/${ref.path}:1.2.3, or a digest for an exact one.`,
    );
  }

  if (ref.tagWritten && ref.tag === "latest") {
    add(
      "IMG_LATEST_TAG",
      "medium",
      "reliability",
      "The tag is :latest",
      "Two replicas of one Deployment scheduled a minute apart can resolve :latest to two different builds, because imagePullPolicy defaults to Always for this tag and the tag moved in between. The set of running images is then not knowable from the manifest, and there is no previous version recorded anywhere to roll back to.",
      `Pin a version or a digest: ${ref.registry}/${ref.path}:1.2.3 or ${ref.registry}/${ref.path}@sha256:...`,
    );
  }

  if (ref.tagWritten && ref.tag !== "latest" && ref.tag !== "" && ref.digest === "") {
    add(
      "IMG_MUTABLE_TAG",
      "low",
      "reliability",
      `":${ref.tag}" is a name, not a version of the content`,
      "A tag can be repointed at a new build at any time, and because imagePullPolicy defaults to IfNotPresent for anything other than latest, a node that already has this tag cached keeps running the old image after the tag moves. That produces a cluster where some nodes have the new build and some do not, with nothing in the manifest showing the difference.",
      "Use immutable tags in the registry if it supports them, and pin a digest where it matters which exact build runs.",
    );
  }

  return out;
};

// --- rendering -------------------------------------------------------------

// padEnd is not enough on its own: an ECR hostname or a full digest is longer
// than the column, and without an explicit gap the note runs straight into the
// value with no space between them.
const row = (label: string, value: string, note = ""): string => {
  const shown = value === "" ? "(none)" : value;
  const gap = shown.length >= 36 ? "  " : " ".repeat(36 - shown.length);
  return `  ${label.padEnd(16)}${shown}${note === "" ? "" : gap + note}`.trimEnd();
};

/** The fields that do not match the grammar, so the breakdown can say so too. */
interface RefFaults {
  namespace: string | null;
  repository: string | null;
  tag: boolean;
  digest: boolean;
  any: boolean;
}

const faultsOf = (ref: ParsedImageRef): RefFaults => {
  const namespace =
    ref.components
      .slice(0, -1)
      .map(pathComponentFault)
      .find((fault) => fault !== null) ?? null;
  const repository =
    ref.repository === "" ? null : pathComponentFault(ref.repository);
  const tag = ref.tagWritten && !TAG.test(ref.tag);
  const expected = DIGEST_LENGTH[ref.digestAlgorithm];
  const digest =
    ref.digest !== "" &&
    (expected === undefined ||
      ref.digestHex.length !== expected ||
      !/^[0-9a-f]+$/.test(ref.digestHex));

  return {
    namespace,
    repository,
    tag,
    digest,
    any: namespace !== null || repository !== null || tag || digest,
  };
};

/** A plain sentence saying what the reference points at. */
const describeRef = (ref: ParsedImageRef, faults: RefFaults): string => {
  const info = registryInfo(ref.hostname);
  if (ref.path === "") return "no repository, so this points at nothing";
  if (faults.any) {
    return "nothing: this does not parse, so no registry is ever asked for it";
  }
  if (ref.digest !== "") {
    return `one exact manifest of ${ref.path} on ${info.label}, addressed by content`;
  }
  return `whatever ${ref.path}:${ref.tag} points at on ${info.label} at the moment it is pulled`;
};

const decode = (ref: ParsedImageRef): string => {
  const info = registryInfo(ref.hostname);
  const faults = faultsOf(ref);
  const lines: string[] = [ref.raw];

  if (ref.repeats.length) {
    lines.push(row("also on lines", ref.repeats.join(", ")));
  }

  lines.push(row("resolves to", ref.canonical));

  lines.push(
    row(
      "registry",
      ref.registry,
      ref.registryImplied
        ? `implied: no "." or ":" in the first component, so Docker Hub`
        : info.label,
    ),
  );

  if (ref.port !== "") {
    lines.push(
      row(
        "port",
        ref.port,
        `a "/" follows this colon, so it is a port and not a tag`,
      ),
    );
  }

  lines.push(
    row(
      "namespace",
      ref.namespace,
      faults.namespace !== null
        ? `INVALID: ${faults.namespace}`
        : ref.namespace === "library" && !ref.namespaceWritten
          ? "implied: official images live under library/"
          : ref.namespace === ""
            ? "this registry takes a bare repository name"
            : "",
    ),
  );

  lines.push(
    row(
      "repository",
      ref.repository,
      faults.repository === null ? "" : `INVALID: ${faults.repository}`,
    ),
  );

  lines.push(
    row(
      "tag",
      ref.tag,
      faults.tag
        ? "INVALID: this does not match the tag grammar"
        : ref.tagWritten
          ? ref.digest === ""
            ? "as written, and it can be moved"
            : "as written, and ignored: the digest decides"
          : ref.digest === ""
            ? "implied: no tag means the literal tag latest"
            : "none written, and none is defaulted because a digest is set",
    ),
  );

  lines.push(
    row(
      "digest",
      ref.digest,
      ref.digest === ""
        ? "not pinned"
        : `${ref.digestHex.length} hex characters, ${
            faults.digest ? "which is not a valid digest" : "the right length"
          }`,
    ),
  );

  lines.push(
    row(
      "pull policy",
      ref.pullPolicy,
      ref.pullPolicy === "Always"
        ? "Kubernetes default, because the tag is latest"
        : ref.digest !== "" && !ref.tagWritten
          ? "Kubernetes default: no tag to re-resolve"
          : "Kubernetes default, because the tag is not latest",
    ),
  );

  if (info.kind === "ecr" && info.account) {
    lines.push(row("aws account", info.account, `region ${info.region}`));
  }

  lines.push(`  ${"=".padEnd(16)}${describeRef(ref, faults)}`);
  return lines.join("\n");
};

// --- extraction ------------------------------------------------------------

interface RawRef {
  value: string;
  line: number;
}

// `imagePullPolicy: Always` must not match, so the key is anchored exactly.
const IMAGE_KEY = /^\s*-?\s*["']?image["']?\s*:\s*(\S.*)$/;
const FROM_LINE = /^\s*FROM\s+(.+)$/i;
const DOCKER_CMD = /^docker\s+(?:image\s+)?(?:pull|push)\s+(.+)$/i;

/** Strip the quoting, the trailing comma and the trailing comment off a value. */
const cleanValue = (input: string): string => {
  const trimmed = input.trim();
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const end = trimmed.indexOf(quote, 1);
    if (end > 0) return trimmed.slice(1, end);
  }
  return trimmed
    .replace(/\s+#.*$/, "")
    .replace(/,\s*$/, "")
    .trim();
};

/**
 * Pull references out of whatever was pasted. Three shapes are recognised, in
 * order: a manifest with `image:` keys, a Dockerfile with FROM lines, and a
 * plain list of one reference per line. Being forgiving here matters more than
 * being strict, because the input is whatever was on somebody's clipboard.
 */
const extractReferences = (src: string): RawRef[] => {
  const lines = src.split("\n");
  const keyed: RawRef[] = [];
  const froms: RawRef[] = [];
  const stages = new Set<string>();

  lines.forEach((text, index) => {
    const keyMatch = IMAGE_KEY.exec(text);
    if (keyMatch) {
      const value = cleanValue(keyMatch[1]);
      if (value !== "") keyed.push({ value, line: index + 1 });
      return;
    }

    const fromMatch = FROM_LINE.exec(text);
    if (fromMatch) {
      const tokens = fromMatch[1]
        .trim()
        .split(/\s+/)
        .filter((token) => !token.startsWith("--"));
      const image = tokens[0] ?? "";
      const asIndex = tokens.findIndex((token) => token.toUpperCase() === "AS");
      if (asIndex !== -1 && tokens[asIndex + 1]) {
        stages.add(tokens[asIndex + 1].toLowerCase());
      }
      // `FROM builder` names an earlier build stage and `FROM scratch` names
      // the empty base. Neither is a registry reference, so neither is checked.
      if (
        image !== "" &&
        image.toLowerCase() !== "scratch" &&
        !stages.has(image.toLowerCase())
      ) {
        froms.push({ value: cleanValue(image), line: index + 1 });
      }
    }
  });

  if (keyed.length) return keyed;
  if (froms.length) return froms;

  const plain: RawRef[] = [];
  lines.forEach((text, index) => {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.startsWith("#")) return;

    const command = DOCKER_CMD.exec(trimmed);
    if (command) {
      const token = command[1]
        .trim()
        .split(/\s+/)
        .find((part) => !part.startsWith("-"));
      if (token) {
        plain.push({ value: token, line: index + 1 });
        return;
      }
    }

    plain.push({ value: trimmed, line: index + 1 });
  });

  return plain;
};

// --- entry point -----------------------------------------------------------

export const parseImageReferences = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to parse",
        detail:
          "Paste one image reference per line, or a manifest to pull the image: values out of.",
      },
      findings: [],
    };
  }

  const raw = extractReferences(src);

  if (raw.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No image references found",
        detail:
          "Nothing here reads as a reference. Paste one per line, or a manifest with image: keys, or a Dockerfile with FROM lines.",
      },
      findings: [],
    };
  }

  // Manifests repeat the same image across containers and documents, and one
  // finding per copy is noise. Identical references collapse to the first, and
  // the decode lists the other lines they appeared on.
  const order: string[] = [];
  const seen = new Map<string, number[]>();
  for (const item of raw) {
    const lines = seen.get(item.value);
    if (lines) lines.push(item.line);
    else {
      seen.set(item.value, [item.line]);
      order.push(item.value);
    }
  }

  const findings: Finding[] = [];
  const parsed: ParsedImageRef[] = [];
  let invalid = 0;

  for (const value of order) {
    const lines = seen.get(value) ?? [];
    const line = lines[0];

    // A reference never contains whitespace, so a line that does is prose,
    // a command we did not recognise, or two references on one line. A
    // template expression is the exception: `{{ .Values.tag }}` has spaces in
    // it and is the most ordinary thing to find on an `image:` line in a Helm
    // chart, so it goes through to the parser and reports as unknowable.
    if (/\s/.test(value) && !TEMPLATE.test(value)) {
      invalid++;
      findings.push({
        id: "IMG_NOT_A_REFERENCE",
        severity: "high",
        lens: "validity",
        title: "This line is not an image reference",
        resource: value.length > 70 ? `${value.slice(0, 67)}...` : value,
        line,
        detail:
          "A reference has no spaces anywhere in it. This line has one, so it is a sentence, a command, or two references that ran together.",
        fix: "Paste one reference per line, or paste the manifest and let the image: values be read out of it.",
      });
      continue;
    }

    const ref = parseImageRef(value, line, lines.slice(1));
    const refFindings = checkRef(ref);
    const structural = refFindings.some(
      (f) => f.lens === "validity" && (f.severity === "high" || f.severity === "critical"),
    );
    if (structural) invalid++;

    parsed.push(ref);
    findings.push(...refFindings);
  }

  const total = order.length;
  const risky = findings.filter(
    (f) => f.lens !== "validity" && (f.severity === "medium" || f.severity === "high"),
  ).length;

  const verdict =
    invalid > 0
      ? {
          ok: false,
          title: `${invalid} of ${total} reference${total === 1 ? "" : "s"} ${invalid === 1 ? "is" : "are"} invalid`,
          detail:
            "Each finding below names the component that is wrong and why. Most of these fail at pull time with a message about the image not being found, rather than one about the reference being malformed.",
        }
      : risky > 0
        ? {
            ok: false,
            title: `${total} reference${total === 1 ? "" : "s"} parsed, ${risky} worth changing`,
            detail:
              "Every reference is well-formed. The findings are about what the defaults resolved to, and about which of these will still pull the same image next week.",
          }
        : {
            ok: true,
            title: `${total} valid reference${total === 1 ? "" : "s"}`,
            detail:
              "Every component matches the grammar, and the registry, namespace, tag and digest resolve as shown. This checks the text of the reference: whether the image exists in the registry is a question only the registry can answer.",
          };

  return {
    verdict,
    findings,
    formatted: parsed.length ? parsed.map(decode).join("\n\n") : undefined,
    formattedLabel: "Resolved",
    formattedNote:
      "Field by field, with the implied values filled in. The registry is never contacted, so nothing here says the image exists, which tag a digest belongs to, or what platforms it was built for.",
    formattedApply: false,
  };
};
