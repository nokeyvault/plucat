// imagePullSecret generator.
//
// The structure is small and almost nobody gets it right from memory, because
// every part of it fails silently. A pull secret that is wrong in any of these
// four ways produces the same symptom: ImagePullBackOff with a message that
// reads as though the image does not exist.
//
//  - **The registry key must match what the image reference resolves to.**
//    Docker Hub is `https://index.docker.io/v1/`, not `docker.io` and not
//    `index.docker.io`. This is the single most common cause and there is no
//    warning anywhere: the kubelet simply finds no credential for the registry
//    it is talking to and pulls anonymously.
//  - **The type must be `kubernetes.io/dockerconfigjson` and the key must be
//    `.dockerconfigjson`, with the leading dot.** Either one wrong and the
//    kubelet ignores the Secret entirely.
//  - **`auth` is what most registries actually read.** It is base64 of
//    `username:password`; the separate username and password fields are often
//    ignored. A hand-written config with the two fields filled in and no
//    `auth` works against some registries and not others.
//  - **The Secret is namespaced.** The same private image used in five
//    namespaces needs the Secret in five namespaces, because imagePullSecrets
//    resolves names within the pod's own namespace and nowhere else.
//
// On the emission: the JSON goes into `stringData`, not base64 into `data`.
// That is the same call `env-configmap.ts` made and the same reasoning. Base64
// reads as protection and is none, and this project has already decided once
// that the Secret decoder does not encode. The output says plainly what it is
// and points at the command that does not produce a file at all.

import {
  readMultiline,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface PullSecretSpec {
  name: string;
  namespace: string;
  registry: string;
  credentialKind: string;
  username: string;
  password: string;
  email: string;
  attach: string;
  serviceAccountName: string;
  image: string;
}

/**
 * The Docker Hub credential key. Docker Hub is the only registry whose key is
 * a URL rather than a host, because this string is a leftover from the v1
 * registry API and the whole ecosystem kept it for compatibility. Anything
 * else here and authentication to Docker Hub does not happen.
 */
export const DOCKER_HUB_KEY = "https://index.docker.io/v1/";

/**
 * Everything people type when they mean Docker Hub. `registry-1.docker.io` is
 * the host the pull actually goes to, `index.docker.io` is the auth endpoint,
 * and `docker.io` is what the image reference says. None of the three work as
 * a credential key.
 */
const DOCKER_HUB_ALIASES = new Set([
  "docker.io",
  "www.docker.io",
  "index.docker.io",
  "registry-1.docker.io",
  "registry.hub.docker.com",
  "hub.docker.com",
]);

/**
 * The key to write into `auths`, given whatever the visitor typed.
 *
 * The path is kept when there is one: a Harbor or GitLab project path such as
 * `registry.example.com/team` is a legitimate key, and the kubelet matches
 * longest prefix first. Only the host is lowercased, since that part is DNS
 * and case-insensitive while a repository path is not.
 */
export const canonicalRegistry = (input: string): string => {
  const trimmed = input.trim();
  if (trimmed === "") return DOCKER_HUB_KEY;

  const withoutScheme = trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const slash = withoutScheme.indexOf("/");
  const host = (slash === -1 ? withoutScheme : withoutScheme.slice(0, slash)).toLowerCase();

  if (DOCKER_HUB_ALIASES.has(host)) return DOCKER_HUB_KEY;
  return slash === -1 ? host : host + withoutScheme.slice(slash);
};

/**
 * Which registry an image reference resolves to, by Docker's own rule: the
 * part before the first slash is a registry host only if it contains a dot or
 * a colon, or is exactly `localhost`. So `myuser/app` is Docker Hub and
 * `myhost:5000/app` is not, and that single rule is why `nginx` and
 * `mycompany/nginx` both need the index.docker.io key.
 */
export const registryFromImage = (reference: string): string => {
  const ref = reference.trim();
  if (ref === "") return "";

  const slash = ref.indexOf("/");
  if (slash === -1) return DOCKER_HUB_KEY;

  const first = ref.slice(0, slash);
  const isHost = first.includes(".") || first.includes(":") || first === "localhost";
  return isHost ? canonicalRegistry(first) : DOCKER_HUB_KEY;
};

export const PULL_SECRET_SECTIONS: SpecSection[] = [
  {
    legend: "Secret",
    fields: [
      { name: "name", label: "Name", value: "regcred" },
      {
        name: "namespace",
        label: "Namespace",
        value: "default",
        hint: "The Secret has to live in the same namespace as the pod. imagePullSecrets is resolved inside the pod's namespace and nowhere else.",
      },
    ],
  },
  {
    legend: "Registry credential",
    hint: "Nothing here leaves the browser. The value you type is written into the output below in plain text, because that is what a Secret manifest is.",
    fields: [
      {
        name: "registry",
        label: "Registry",
        value: "docker.io",
        wide: true,
        hint: "Docker Hub is the trap: the key inside the file has to be https://index.docker.io/v1/. Type docker.io or index.docker.io and this rewrites it for you.",
      },
      {
        name: "credentialKind",
        label: "Credential type",
        type: "select",
        value: "password",
        options: [
          { value: "password", label: "Username and password, or an access token" },
          { value: "jsonKey", label: "Google service account JSON key (_json_key)" },
        ],
        hint: "GCR and Artifact Registry take the whole key file as the password, with the username literally _json_key.",
      },
      {
        name: "username",
        label: "Username",
        placeholder: "myuser",
        hint: "For a Google JSON key this is forced to _json_key and the field is hidden.",
      },
      {
        name: "password",
        label: "Password, token or key file",
        type: "textarea",
        rows: 3,
        placeholder: "dckr_pat_...",
        hint: "Leading and trailing whitespace is stripped, which is what you want after pasting a token out of a terminal. Use a scoped access token rather than an account password wherever the registry offers one.",
      },
      {
        name: "email",
        label: "Email (optional)",
        placeholder: "you@example.com",
        hint: "A field from the v1 registry API. Every current registry ignores it and kubectl still has the flag. Left out of the output when empty.",
      },
    ],
  },
  {
    legend: "Attach it",
    fields: [
      {
        name: "attach",
        label: "How pods get it",
        type: "select",
        value: "both",
        options: [
          { value: "both", label: "Both: ServiceAccount object plus the pod spec snippet" },
          { value: "serviceAccount", label: "ServiceAccount: every pod that uses it" },
          { value: "pod", label: "Pod spec: this one workload" },
        ],
        hint: "The ServiceAccount route is the less known one and usually the one wanted: it covers pods created by controllers you did not write the manifest for.",
      },
      {
        name: "serviceAccountName",
        label: "ServiceAccount name",
        value: "default",
        hint: "Patching default covers every pod in the namespace that does not name another ServiceAccount.",
      },
    ],
  },
  {
    legend: "Check it against the image you are pulling",
    hint: "Not part of the output. Used to check that the registry key matches what the image reference resolves to.",
    fields: [
      {
        name: "image",
        label: "Image reference",
        value: "myuser/private-app:1.0",
        wide: true,
        hint: "An image with no registry host in it resolves to Docker Hub, so it needs the index.docker.io key rather than a docker.io one.",
      },
    ],
  },
];

export const readPullSecretSpec = (data: FormData): PullSecretSpec => ({
  name: readText(data, "name", "regcred"),
  namespace: readText(data, "namespace", "default"),
  registry: readText(data, "registry", "docker.io"),
  credentialKind: readText(data, "credentialKind", "password"),
  username: readText(data, "username"),
  // Trimmed on purpose. A token pasted from a terminal carries a trailing
  // newline far more often than a password legitimately ends in a space, and
  // an invisible trailing byte on a credential fails as a plain 401.
  // A Google service-account key file is a whole JSON document, so this
  // one field genuinely spans lines. Everything else is single line.
  password: readMultiline(data, "password"),
  email: readText(data, "email"),
  attach: readText(data, "attach", "both"),
  serviceAccountName: readText(data, "serviceAccountName", "default"),
  image: readText(data, "image"),
});

/** Google's key-file flow authenticates as this fixed username. */
const effectiveUsername = (spec: PullSecretSpec): string =>
  spec.credentialKind === "jsonKey" ? "_json_key" : spec.username;

/**
 * base64 of arbitrary text, through UTF-8.
 *
 * `btoa` takes bytes disguised as a string and throws on anything above
 * U+00FF, so a password with an accented character or an em space in it fails
 * outright rather than encoding wrong. Registry passwords are user-chosen and
 * do contain those, so the bytes are produced explicitly first.
 */
const base64Utf8 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

interface DockerAuth {
  username: string;
  password: string;
  email?: string;
  /** base64 of `username:password`. What most registries actually read. */
  auth: string;
}

/**
 * The object that becomes the file. This is the same shape as
 * `~/.docker/config.json`, which is why `kubectl create secret generic
 * --from-file=.dockerconfigjson=$HOME/.docker/config.json` also works.
 */
const dockerConfig = (spec: PullSecretSpec): { auths: Record<string, DockerAuth> } => {
  const username = effectiveUsername(spec);
  const entry: DockerAuth = {
    username,
    password: spec.password,
    auth: base64Utf8(`${username}:${spec.password}`),
  };
  // Omitted when empty, the way kubectl omits it without --docker-email.
  if (spec.email !== "") entry.email = spec.email;

  return { auths: { [canonicalRegistry(spec.registry)]: entry } };
};

/**
 * Two cases the shared `yamlScalar` does not cover, found by fuzzing every
 * field in the schema above: a value beginning with `- `, which YAML reads as
 * a sequence entry rather than a scalar, and a value containing a newline,
 * which ends the line and drops the remainder into the document as YAML.
 * Neither is reachable from a browser input, and neither needs to be: this is
 * a pure function of strings and it must never emit YAML that does not parse.
 *
 * Handled here rather than in spec-form.ts, because every other generator
 * depends on that helper's current behaviour and this is not the place to
 * change it for them.
 */
const scalar = (value: string): string => {
  if (/^-($|\s)/.test(value) || /[\r\n]/.test(value)) {
    return `"${value
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")}"`;
  }
  return yamlScalar(value);
};

/**
 * Safe to interpolate into a `#` comment line.
 *
 * generate() is a pure function of strings and must never emit unparseable
 * YAML, whatever is in the spec. A newline inside a value would end the
 * comment and drop the rest of the text into the document as YAML, which is
 * the class of bug the schema fuzz over the other generators found.
 *
 * The whole C0 range and DEL go, not only `\r\n`. A fuzz of 29,758 generator
 * cases found 11 failures with one cause: a U+0000 in a spec value reaching a
 * comment line, after which js-yaml refuses the entire document with "null byte
 * is not allowed in input". Probing js-yaml one code point at a time shows it
 * rejects exactly 0x00, 0x0a and 0x0d inside a comment and tolerates the other
 * control characters, so stripping `[\x00\r\n]` would fix today's failure.
 * That was rejected: it is the deny-list mistake `yamlScalar` already recorded
 * having made twice, a deny-list is only as good as the last person's
 * imagination, and the next parser in the chain is Kubernetes' Go one, where
 * the YAML spec's rule is that no non-printable character is legal anywhere. So
 * the range matches `escapeDoubleQuoted` in spec-form.ts, `code < 0x20 ||
 * code === 0x7f`, and the cost is that a tab inside a value becomes a space in
 * a comment.
 *
 * Exported because three other generators interpolate spec values into comment
 * lines and had the same hole. A shared home in spec-form.ts was rejected for
 * the reason recorded on `scalar` above, that every generator depends on that
 * module's current behaviour, and a new module for one line was rejected as
 * more indirection than it removes. It lives here because this is the generator
 * that needed it first and carries the reasoning.
 */
export const inComment = (text: string): string =>
  text.replace(/[\x00-\x1f\x7f]+/g, " ");

export const generatePullSecret = (spec: PullSecretSpec): string => {
  const registry = canonicalRegistry(spec.registry);
  const username = effectiveUsername(spec);
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  // Pretty-printed rather than compact. It is the same JSON either way, and
  // the shape is the thing worth seeing: which key is the registry, and that
  // `auth` sits beside the username rather than replacing it.
  const json = JSON.stringify(dockerConfig(spec), null, 2);

  p("apiVersion: v1");
  p("kind: Secret");
  p("metadata:");
  p(`  name: ${scalar(spec.name)}`);
  p(`  namespace: ${scalar(spec.namespace)}`);
  p("# Both of the next two lines are exact. The type has to be");
  p("# kubernetes.io/dockerconfigjson and the key has to carry the leading");
  p("# dot. Get either wrong and the kubelet does not report an error: it");
  p("# ignores the Secret, pulls anonymously, and the pod sits in");
  p("# ImagePullBackOff with a message that reads as though the image is");
  p("# missing.");
  p("type: kubernetes.io/dockerconfigjson");
  p("stringData:");
  p("  # Plain text, deliberately. base64 in `data` is what kubectl writes and");
  p("  # it is an encoding, not encryption, so it would only make this file");
  p("  # look protected. It is exactly as sensitive either way.");
  p("  .dockerconfigjson: |-");
  // A block scalar takes the JSON verbatim: no quoting, no escaping, and no
  // way for a quote or a backslash in the password to break out of it.
  json.split("\n").forEach((line) => p(`    ${line}`));

  if (spec.attach !== "pod") {
    p("---");
    p("apiVersion: v1");
    p("kind: ServiceAccount");
    p("metadata:");
    p(`  name: ${scalar(spec.serviceAccountName)}`);
    p(`  namespace: ${scalar(spec.namespace)}`);
    p("# imagePullSecrets sits at the top level of a ServiceAccount, not under");
    p("# a spec, and it is a list of objects with a name, not a list of");
    p("# strings. Every pod that uses this ServiceAccount gets it.");
    p("imagePullSecrets:");
    p(`  - name: ${scalar(spec.name)}`);
  }

  p("");
  if (spec.attach !== "serviceAccount") {
    p("# Attach it to one workload instead. imagePullSecrets goes on the pod");
    p("# spec, beside containers, never on a container.");
    p("#");
    p("#   spec:");
    p("#     imagePullSecrets:");
    p(`#       - name: ${inComment(spec.name)}`);
    p("#     containers:");
    p("#       - name: app");
    p(`#         image: ${inComment(spec.image || "myuser/private-app:1.0")}`);
    p("#");
  }
  p("# Or attach it to a ServiceAccount, which covers every pod using that");
  p("# account, including the ones created by a controller whose manifest you");
  p("# do not own:");
  p("#");
  p(
    `#   kubectl patch serviceaccount ${inComment(spec.serviceAccountName)} -n ${inComment(spec.namespace)} \\`,
  );
  p(`#     -p '{"imagePullSecrets":[{"name":"${inComment(spec.name)}"}]}'`);
  p("#");
  p("# A ServiceAccount's imagePullSecrets are copied onto a pod when the pod");
  p("# is created, so patching it does nothing for pods that already exist.");
  p("# They have to be recreated.");
  p("#");
  p("# ---------------------------------------------------------------------");
  p("#");
  p("# The better route. This builds the same Secret and the credential never");
  p("# lands in a file at all:");
  p("#");
  p(`#   kubectl create secret docker-registry ${inComment(spec.name)} \\`);
  p(`#     --docker-server=${inComment(registry)} \\`);
  p(`#     --docker-username=${inComment(username || "myuser")} \\`);
  p(
    spec.credentialKind === "jsonKey"
      ? '#     --docker-password="$(cat key.json)" \\'
      : '#     --docker-password="$REGISTRY_TOKEN" \\',
  );
  if (spec.email !== "") p(`#     --docker-email=${inComment(spec.email)} \\`);
  p(`#     -n ${inComment(spec.namespace)}`);
  p("#");
  p("# The password is left as a shell substitution on purpose. Filling in the");
  p("# real one would put the credential back into a file, which is the whole");
  p("# reason this route is better than the manifest above it.");
  p("#");
  p("# Add --dry-run=client -o yaml to see what kubectl builds: the same JSON,");
  p("# base64 into `data` rather than plain into `stringData`. Neither is");
  p("# encryption.");

  return `${out.join("\n")}\n`;
};

export const pullSecretNotes = (spec: PullSecretSpec): string[] => {
  const notes: string[] = [];
  const typed = spec.registry.trim();
  const registry = canonicalRegistry(spec.registry);
  const fromImage = registryFromImage(spec.image);
  const username = effectiveUsername(spec);
  const isEcr = /^[0-9]+\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/.test(registry);
  const isGoogle = /(^|\.)gcr\.io|(^|\.)pkg\.dev/.test(registry);

  notes.push(
    "This file is as sensitive as the password in it. The value is written to stringData rather than base64 into data because base64 would only make it look protected, and reversing it is one command. Do not commit it: apply it once and delete it, or keep the credential out of git entirely with Sealed Secrets, the External Secrets Operator or SOPS, all three of which leave something encrypted in the repository instead.",
  );

  notes.push(
    `The command at the bottom of the output is the better path. kubectl create secret docker-registry builds exactly this object from arguments, so the credential goes from your shell to the API server without passing through a file that can be committed, backed up or pasted. This page exists to show you what that command produces and why each field is shaped the way it is.`,
  );

  if (typed !== "" && typed !== registry) {
    notes.push(
      `The registry key was rewritten from ${typed} to ${registry}. Docker Hub is the one registry whose credential key is a URL and not a host, a leftover from the v1 registry API that the whole ecosystem kept. A secret keyed on docker.io or index.docker.io is accepted by the API server, mounted by the kubelet and matched against nothing, so the pull falls back to anonymous and fails as though the repository were missing.`,
    );
  }

  if (fromImage !== "" && fromImage !== registry) {
    notes.push(
      `${spec.image} resolves to ${fromImage}, and this Secret is keyed on ${registry}. The kubelet looks up the credential by the registry the image reference resolves to, finds nothing, and pulls anonymously. There is no event and no log line saying the Secret did not match: the pod reports ImagePullBackOff and the message is a 401 or a "not found" from the registry.`,
    );
  }

  if (fromImage !== "" && fromImage === registry && fromImage === DOCKER_HUB_KEY) {
    notes.push(
      `${spec.image} carries no registry host, so it resolves to Docker Hub. That is Docker's rule rather than a default anyone chose: the part before the first slash counts as a registry only if it contains a dot or a colon, or is exactly localhost. So myuser/app is a Docker Hub repository and myhost:5000/app is not.`,
    );
  }

  notes.push(
    `The auth field is base64 of ${username === "" ? "username" : username}:password, and it is what most registries actually read. The separate username and password fields are frequently ignored, which is why a hand-written config with those two filled in works against one registry and returns 401 from another. Both are written here, the way kubectl writes them. base64 is present because the format asks for it, not because it protects anything.`,
  );

  if (spec.username === "" && spec.credentialKind !== "jsonKey") {
    notes.push(
      "The username is empty, so the auth field encodes a leading colon and the registry sees an anonymous or malformed credential. Docker Hub returns 401 for it, some registries return 403, and both surface as ImagePullBackOff.",
    );
  }

  if (spec.password === "") {
    notes.push(
      "The password is empty. The object is still valid and still applies, and the pull still fails: an empty credential is not the same as no credential, and the error you get back from the registry rarely says which of the two it received.",
    );
  }

  notes.push(
    `A Secret is namespaced, and so is the imagePullSecrets reference to it. The same private image used in five namespaces needs this object in five namespaces. There is no cluster-scoped pull secret; the closest things are copying it in with a controller such as Reflector or Kyverno's generate rule, or configuring credentials at the node level.`,
  );

  notes.push(
    spec.attach === "pod"
      ? `Attached to a pod spec, this covers only the pods whose template lists it. Pods created by an operator, a Job you did not write or a Helm chart you do not control will not have it. The ServiceAccount route covers all of them, because ${spec.serviceAccountName} is consulted at pod creation for every pod that uses it.`
      : `Adding imagePullSecrets to the ${spec.serviceAccountName} ServiceAccount means every pod using that account gets it, including pods created by controllers whose manifests you do not own. The catch is timing: the list is copied onto the pod when the pod is created, so existing pods keep whatever they had and have to be recreated before the change takes effect.`,
  );

  if (isEcr) {
    notes.push(
      "This is an ECR registry, and an ECR authorization token expires 12 hours after it is issued. A static Secret built from one works today and fails tomorrow, usually overnight and usually on a pod that rescheduled rather than on anything anybody changed. The supported answers are the node's IAM role, which the kubelet uses through the ECR credential provider on EKS with no Secret at all, the amazon-ecr-credential-helper, or a CronJob that recreates this Secret every few hours.",
    );
  }

  if (isGoogle || spec.credentialKind === "jsonKey") {
    notes.push(
      "GCR and Artifact Registry with a service account key use the username _json_key and the entire key file as the password, newlines and all, which is why it looks wrong and works. The key does not expire, which makes it the opposite trade to ECR: it keeps working until somebody leaks it. Workload Identity removes the key altogether on GKE and is the better answer where it is available.",
    );
  }

  if (registry === DOCKER_HUB_KEY) {
    notes.push(
      "For Docker Hub, use a personal access token rather than the account password. A token is scoped to read-only, is revocable on its own, and does not hand over the account. Authenticated pulls also count against a much higher rate limit than anonymous ones, which is the other reason a pull secret is worth having even on public images.",
    );
  }

  if (spec.email !== "") {
    notes.push(
      "The email field belongs to the v1 registry API. No current registry reads it, kubectl still accepts the flag, and it is included here because you filled it in. Leaving it out changes nothing.",
    );
  }

  notes.push(
    "The kubelet also has credentials of its own: a config.json on the node, or a cloud credential provider such as the ECR or Artifact Registry plugin. That is why an identical manifest pulls on one cluster and gets ImagePullBackOff on another, and why a missing pull secret can go unnoticed for months on a managed cluster and then break the day a workload lands on a node built differently.",
  );

  return notes;
};
