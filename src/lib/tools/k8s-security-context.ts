// Pod and container securityContext generation.
//
// The reason this earns a page of its own, rather than being three checkboxes
// on the combined manifest generator: `securityContext` is two different
// schemas that share a name, and the failure mode is silence. A field written
// at the wrong level is either rejected with a decoding error or dropped and
// applied without it, so the object looks hardened in git and is not hardened
// in the cluster.
//
// The four traps the form is shaped around:
//
//  - **Pod level and container level are different types.** `fsGroup`,
//    `supplementalGroups` and `seccompProfile` exist only on the pod;
//    `allowPrivilegeEscalation`, `readOnlyRootFilesystem`, `capabilities` and
//    `privileged` exist only on the container. `runAsUser`, `runAsGroup` and
//    `runAsNonRoot` exist in both, and the container wins for that container.
//  - **`runAsNonRoot: true` sets no user.** It is a kubelet admission check,
//    and it cannot resolve a `USER` given as a name, so a perfectly good image
//    fails with CreateContainerConfigError before any code runs.
//  - **`readOnlyRootFilesystem: true` breaks most images on their first temp
//    file**, so the writable paths get an emptyDir here rather than being left
//    as an exercise.
//  - **Pod Security Admission is namespace labels.** Nothing in a pod opts
//    into `baseline` or `restricted`, which is why the Namespace object is
//    part of the output.

import {
  readBool,
  readList,
  readNumber,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface SecurityContextSpec {
  name: string;
  namespace: string;
  image: string;
  port: number;
  healthPath: string;

  // Pod level.
  runAsNonRoot: boolean;
  runAsUser: string;
  runAsGroup: string;
  fsGroup: string;
  fsGroupChangePolicy: string;
  supplementalGroups: string[];
  seccompProfile: string;

  // Container level.
  allowPrivilegeEscalation: boolean;
  readOnlyRootFilesystem: boolean;
  writablePaths: string[];
  dropAll: boolean;
  addCapabilities: string[];
  privileged: boolean;

  // Namespace.
  includeNamespace: boolean;
  psaLevel: string;
}

export const SECURITY_CONTEXT_SECTIONS: SpecSection[] = [
  {
    legend: "Workload",
    hint: "A Deployment is emitted so the result is something you can apply and we can check. Only the security fields below are parameterised; the rest is the minimum that makes the object valid.",
    fields: [
      { name: "name", label: "Name", value: "api" },
      {
        name: "namespace",
        label: "Namespace",
        value: "apps",
        hint: "Which namespace matters as much as the pod spec: the Pod Security Admission profile is set here, not on the workload.",
      },
      {
        name: "image",
        label: "Image",
        value: "ghcr.io/example/api:1.4.2",
        wide: true,
        hint: "The uid the image builds with decides whether runAsNonRoot passes. A USER given as a name rather than a number is the case that fails.",
      },
      {
        name: "port",
        label: "Container port",
        type: "number",
        min: 1,
        max: 65535,
        value: 8080,
        hint: "Anything below 1024 needs the NET_BIND_SERVICE capability. Listening on 8080 and mapping it in the Service is the smaller change.",
      },
      {
        name: "healthPath",
        label: "Health check path",
        value: "/healthz",
        hint: "Used for the readiness and liveness probes, which are here so the manifest is a workload rather than a snippet.",
      },
    ],
  },
  {
    legend: "Pod-level securityContext",
    hint: "spec.template.spec.securityContext. fsGroup, supplementalGroups and seccompProfile exist only here. Written on a container instead, they are unknown fields.",
    fields: [
      {
        name: "runAsNonRoot",
        label: "runAsNonRoot: true",
        type: "checkbox",
        checked: true,
        hint: "Makes the kubelet refuse to start the container if the image's user resolves to uid 0. It does not choose a user, and it cannot resolve a USER written as a name.",
      },
      {
        name: "runAsUser",
        label: "runAsUser",
        type: "number",
        min: 0,
        value: 10001,
        hint: "Set this as well as runAsNonRoot. The pair is what makes the outcome independent of what the image happens to declare.",
      },
      {
        name: "runAsGroup",
        label: "runAsGroup",
        type: "number",
        min: 0,
        value: 10001,
        hint: "Leave it unset and the primary group is whatever the image says, which for most images is gid 0.",
      },
      {
        name: "fsGroup",
        label: "fsGroup",
        type: "number",
        min: 0,
        value: "",
        placeholder: "unset",
        hint: "Only needed when a mounted volume has to be group-writable. It rewrites ownership across the whole volume, so it is not free.",
      },
      {
        name: "fsGroupChangePolicy",
        label: "fsGroupChangePolicy",
        type: "select",
        value: "OnRootMismatch",
        options: [
          { value: "OnRootMismatch", label: "OnRootMismatch: skip the walk when the top level already matches" },
          { value: "Always", label: "Always: chown everything on every start (the default)" },
          { value: "", label: "Omit" },
        ],
        hint: "Emitted only when fsGroup is set. Without OnRootMismatch, a volume with a lot of files adds minutes to every pod start.",
      },
      {
        name: "supplementalGroups",
        label: "supplementalGroups",
        value: "",
        placeholder: "2000, 3000",
        hint: "Numeric gids only, comma separated. The kubelet does not read names out of the image's /etc/group.",
      },
      {
        name: "seccompProfile",
        label: "seccompProfile.type",
        type: "select",
        value: "RuntimeDefault",
        options: [
          { value: "RuntimeDefault", label: "RuntimeDefault: the container runtime's own filter" },
          { value: "Unconfined", label: "Unconfined: no syscall filtering" },
          { value: "", label: "Omit" },
        ],
        hint: "The old seccomp.security.alpha.kubernetes.io annotation stopped being honoured in 1.25, and is ignored rather than rejected.",
      },
    ],
  },
  {
    legend: "Container-level securityContext",
    hint: "spec.containers[].securityContext. These four exist only here. Where a field exists at both levels, the container value wins for that container.",
    fields: [
      {
        name: "allowPrivilegeEscalation",
        label: "allowPrivilegeEscalation: false",
        type: "checkbox",
        checked: true,
        hint: "Sets no_new_privs, so a setuid binary in the image cannot gain privileges the process did not start with.",
      },
      {
        name: "readOnlyRootFilesystem",
        label: "readOnlyRootFilesystem: true",
        type: "checkbox",
        checked: true,
        hint: "Most images write a temp file within the first second of running, so this needs the writable paths below to be right.",
      },
      {
        name: "writablePaths",
        label: "Paths the process writes to",
        type: "textarea",
        rows: 2,
        value: "/tmp",
        hint: "One path per line. Each becomes an emptyDir mount. /tmp is the minimum; caches, pid files and unix sockets under /var/run are the usual extras.",
      },
      {
        name: "dropAll",
        label: "capabilities: drop ALL",
        type: "checkbox",
        checked: true,
        hint: "Removes the set every container starts with, including NET_RAW, which on its own permits ARP spoofing of other pods.",
      },
      {
        name: "addCapabilities",
        label: "Capabilities to add back",
        value: "",
        placeholder: "NET_BIND_SERVICE",
        hint: "Comma separated, applied after the drop. Add back only what demonstrably fails without it.",
      },
      {
        name: "privileged",
        label: "privileged: true",
        type: "checkbox",
        hint: "Every capability, every host device, and no seccomp or AppArmor confinement. This is a root shell on the node with extra steps.",
      },
    ],
  },
  {
    legend: "Namespace and Pod Security Admission",
    hint: "The baseline and restricted profiles are enforced by labels on the namespace. Nothing inside a pod opts into one, and an unlabelled namespace enforces nothing at all.",
    fields: [
      {
        name: "includeNamespace",
        label: "Include the Namespace object",
        type: "checkbox",
        checked: true,
        hint: "Turn it off if the namespace already exists. The pod is still checked against the profile you pick below.",
      },
      {
        name: "psaLevel",
        label: "Profile to enforce",
        type: "select",
        value: "restricted",
        options: [
          { value: "restricted", label: "restricted: the hardened profile" },
          { value: "baseline", label: "baseline: blocks known privilege escalation only" },
          { value: "privileged", label: "privileged: no restrictions" },
        ],
        hint: "restricted requires runAsNonRoot, allowPrivilegeEscalation: false, capabilities drop ALL and a seccompProfile.",
      },
    ],
  },
];

/**
 * Clamped rather than defaulted, because the probes reference this port: a
 * zero or a blank there produces an object the API server rejects, and the
 * generator should not be able to emit one.
 */
const clampPort = (port: number): number =>
  Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 8080;

/** A uid or gid is emitted only when it is a whole non-negative number. */
const isId = (value: string): boolean => /^\d+$/.test(value);

export const readSecurityContextSpec = (data: FormData): SecurityContextSpec => ({
  name: readText(data, "name", "api"),
  namespace: readText(data, "namespace", "default"),
  image: readText(data, "image", "ghcr.io/example/api:1.4.2"),
  port: clampPort(readNumber(data, "port", 8080)),
  healthPath: readText(data, "healthPath", "/healthz"),

  runAsNonRoot: readBool(data, "runAsNonRoot"),
  runAsUser: readText(data, "runAsUser"),
  runAsGroup: readText(data, "runAsGroup"),
  fsGroup: readText(data, "fsGroup"),
  fsGroupChangePolicy: readText(data, "fsGroupChangePolicy"),
  supplementalGroups: readList(data, "supplementalGroups").filter(isId),
  seccompProfile: readText(data, "seccompProfile"),

  allowPrivilegeEscalation: readBool(data, "allowPrivilegeEscalation"),
  readOnlyRootFilesystem: readBool(data, "readOnlyRootFilesystem"),
  writablePaths: readList(data, "writablePaths"),
  dropAll: readBool(data, "dropAll"),
  addCapabilities: readList(data, "addCapabilities"),
  privileged: readBool(data, "privileged"),

  includeNamespace: readBool(data, "includeNamespace"),
  psaLevel: readText(data, "psaLevel", "restricted"),
});

// --- helpers ---------------------------------------------------------------

/**
 * Capability names are emitted uppercase and without the CAP_ prefix, because
 * that is the form the API takes: `CAP_NET_BIND_SERVICE` is what the kernel
 * and `getcap` call it, and Kubernetes rejects it. Anything that is not a
 * plausible capability name is dropped rather than emitted, so a stray comma
 * cannot produce an object that fails to apply.
 */
const addedCapabilities = (spec: SecurityContextSpec): string[] => {
  const seen = new Set<string>();
  return spec.addCapabilities
    .map((raw) => raw.trim().toUpperCase().replace(/^CAP_/, ""))
    .filter((name) => /^[A-Z][A-Z0-9_]*$/.test(name))
    .filter((name) => (seen.has(name) ? false : (seen.add(name), true)));
};

/**
 * Mount path to volume name. Volume names are DNS-1123 labels, so `/var/run`
 * has to become `var-run`, and two different paths can collide on the same
 * label. A duplicate volume name is valid YAML and an invalid object, which
 * is exactly the class of bug a generator should not be able to produce, so
 * collisions are suffixed instead.
 */
const writableMounts = (spec: SecurityContextSpec): Array<{ path: string; name: string }> => {
  const paths = new Set<string>();
  const names = new Set<string>();
  const mounts: Array<{ path: string; name: string }> = [];

  for (const raw of spec.writablePaths) {
    const path = raw.startsWith("/") ? raw : `/${raw}`;
    if (paths.has(path)) continue;
    paths.add(path);

    const base =
      path
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50) || "scratch";
    let name = base;
    let suffix = 2;
    while (names.has(name)) name = `${base}-${suffix++}`;
    names.add(name);

    mounts.push({ path, name });
  }

  return mounts;
};

/** Capabilities baseline permits a container to add. Restricted allows only NET_BIND_SERVICE. */
const BASELINE_CAPABILITIES = new Set([
  "AUDIT_WRITE",
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "FSETID",
  "KILL",
  "MKNOD",
  "NET_BIND_SERVICE",
  "SETFCAP",
  "SETGID",
  "SETPCAP",
  "SETUID",
  "SYS_CHROOT",
]);

/**
 * What the chosen Pod Security Admission profile would reject about this pod.
 *
 * This is the check that makes the namespace label mean something on the page.
 * PSA rejects the *pod*, not the Deployment, so getting it wrong in a cluster
 * looks like a successful apply followed by a Deployment stuck at 0 ready,
 * with the real message buried in the ReplicaSet's events.
 */
const psaViolations = (spec: SecurityContextSpec): string[] => {
  if (spec.psaLevel === "privileged") return [];

  const out: string[] = [];
  const caps = addedCapabilities(spec);
  const restricted = spec.psaLevel === "restricted";

  if (spec.privileged) out.push("privileged: true is refused by baseline and by restricted");

  const outsideBaseline = caps.filter((cap) => !BASELINE_CAPABILITIES.has(cap));
  if (outsideBaseline.length > 0) {
    out.push(`the capability ${outsideBaseline.join(", ")} is outside the set baseline permits`);
  }

  if (spec.seccompProfile === "Unconfined") {
    out.push("seccompProfile.type: Unconfined is an explicit opt-out of syscall filtering");
  }

  if (!restricted) return out;

  if (!spec.dropAll) out.push("capabilities.drop must contain ALL");
  const outsideRestricted = caps.filter((cap) => cap !== "NET_BIND_SERVICE");
  if (outsideRestricted.length > 0) {
    out.push(`restricted permits adding NET_BIND_SERVICE and nothing else, so ${outsideRestricted.join(", ")} fails`);
  }
  if (!spec.allowPrivilegeEscalation) out.push("allowPrivilegeEscalation must be set to false");
  if (!spec.runAsNonRoot) out.push("runAsNonRoot must be true");
  if (spec.runAsUser === "0") out.push("runAsUser: 0 is refused outright");
  if (spec.seccompProfile === "") out.push("a seccompProfile of RuntimeDefault or Localhost is required");

  return out;
};

// --- generation ------------------------------------------------------------

export const generateSecurityContext = (spec: SecurityContextSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  const caps = addedCapabilities(spec);
  const mounts = writableMounts(spec);
  const name = spec.name;

  if (spec.includeNamespace) {
    p("apiVersion: v1");
    p("kind: Namespace");
    p("metadata:");
    p(`  name: ${yamlScalar(spec.namespace)}`);
    p("  labels:");
    p("    # Pod Security Admission reads these labels and nothing else. No");
    p("    # field inside a pod opts it into a profile.");
    p(`    pod-security.kubernetes.io/enforce: ${yamlScalar(spec.psaLevel)}`);
    // `latest` tracks the API server, so an upgrade can start rejecting pods
    // that applied yesterday. Pinning a minor moves that to a date you choose.
    p("    # latest tracks the API server, so an upgrade can start enforcing");
    p("    # checks that did not exist before. Pin a minor, v1.31, to control when.");
    p("    pod-security.kubernetes.io/enforce-version: latest");
    p(`    pod-security.kubernetes.io/audit: ${yamlScalar(spec.psaLevel)}`);
    p(`    pod-security.kubernetes.io/warn: ${yamlScalar(spec.psaLevel)}`);
    p("---");
  }

  // Pod level and container level are built as separate line lists so that
  // "nothing to say at this level" omits the key entirely. An empty
  // `securityContext:` with no children parses as null and reads, wrongly,
  // like a setting.
  const podSecurity: string[] = [];
  if (spec.runAsNonRoot) podSecurity.push("runAsNonRoot: true");
  if (isId(spec.runAsUser)) podSecurity.push(`runAsUser: ${spec.runAsUser}`);
  if (isId(spec.runAsGroup)) podSecurity.push(`runAsGroup: ${spec.runAsGroup}`);
  if (isId(spec.fsGroup)) {
    podSecurity.push(`fsGroup: ${spec.fsGroup}`);
    // Only meaningful alongside fsGroup, so it is not emitted on its own.
    if (spec.fsGroupChangePolicy !== "") {
      podSecurity.push(`fsGroupChangePolicy: ${spec.fsGroupChangePolicy}`);
    }
  }
  if (spec.supplementalGroups.length > 0) {
    podSecurity.push("supplementalGroups:");
    spec.supplementalGroups.forEach((gid) => podSecurity.push(`  - ${gid}`));
  }
  if (spec.seccompProfile !== "") {
    podSecurity.push("seccompProfile:");
    // Through yamlScalar rather than interpolated raw. A <select> cannot
    // submit an arbitrary value in a browser, but generate() takes a
    // string and must not be able to emit YAML that does not parse.
    podSecurity.push(`  type: ${yamlScalar(spec.seccompProfile)}`);
  }

  const containerSecurity: string[] = [];
  if (spec.privileged) containerSecurity.push("privileged: true");
  if (spec.allowPrivilegeEscalation) containerSecurity.push("allowPrivilegeEscalation: false");
  if (spec.readOnlyRootFilesystem) containerSecurity.push("readOnlyRootFilesystem: true");
  if (spec.dropAll || caps.length > 0) {
    containerSecurity.push("capabilities:");
    if (spec.dropAll) {
      containerSecurity.push("  drop:");
      containerSecurity.push("    - ALL");
    }
    if (caps.length > 0) {
      containerSecurity.push("  add:");
      caps.forEach((cap) => containerSecurity.push(`    - ${cap}`));
    }
  }

  p("apiVersion: apps/v1");
  p("kind: Deployment");
  p("metadata:");
  p(`  name: ${yamlScalar(name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("  labels:");
  p(`    app: ${yamlScalar(name)}`);
  p("spec:");
  p("  # Two replicas so a node drain is not an outage. Everything on this");
  p("  # object other than the security context is the minimum that makes it");
  p("  # applyable.");
  p("  replicas: 2");
  p("  selector:");
  p("    matchLabels:");
  p(`      app: ${yamlScalar(name)}`);
  p("  template:");
  p("    metadata:");
  p("      labels:");
  p(`        app: ${yamlScalar(name)}`);
  p("    spec:");
  p("      # Nothing here calls the Kubernetes API, so a mounted token would");
  p("      # only be a credential waiting for a code execution bug.");
  p("      automountServiceAccountToken: false");
  if (podSecurity.length > 0) {
    p("      securityContext:");
    podSecurity.forEach((line) => p(`        ${line}`));
  }
  p("      containers:");
  p(`        - name: ${yamlScalar(name)}`);
  p(`          image: ${yamlScalar(spec.image)}`);
  p("          ports:");
  p(`            - containerPort: ${spec.port}`);
  if (containerSecurity.length > 0) {
    p("          securityContext:");
    containerSecurity.forEach((line) => p(`            ${line}`));
  }
  p("          # Requests, limits and probes are not what this page is about.");
  p("          # They are here because a Deployment without them is flagged by");
  p("          # our own validator, and because they are placeholders: size");
  p("          # them from what the workload actually uses.");
  p("          resources:");
  p("            requests:");
  p("              cpu: 100m");
  p("              memory: 128Mi");
  p("            limits:");
  p("              memory: 256Mi");
  p("          readinessProbe:");
  p("            httpGet:");
  p(`              path: ${yamlScalar(spec.healthPath)}`);
  p(`              port: ${spec.port}`);
  p("            initialDelaySeconds: 5");
  p("            periodSeconds: 10");
  p("          livenessProbe:");
  p("            httpGet:");
  p(`              path: ${yamlScalar(spec.healthPath)}`);
  p(`              port: ${spec.port}`);
  p("            initialDelaySeconds: 15");
  p("            periodSeconds: 20");
  if (mounts.length > 0) {
    p("          volumeMounts:");
    mounts.forEach((mount) => {
      p(`            - name: ${mount.name}`);
      p(`              mountPath: ${yamlScalar(mount.path)}`);
    });
  }
  if (mounts.length > 0) {
    p("      volumes:");
    p("        # sizeLimit is not a default. Without it a runaway temp file");
    p("        # fills the node's disk, and the kubelet starts evicting pods");
    p("        # that belong to somebody else.");
    mounts.forEach((mount) => {
      p(`        - name: ${mount.name}`);
      p("          emptyDir:");
      p("            sizeLimit: 64Mi");
    });
  }

  return `${out.join("\n")}\n`;
};

// --- notes -----------------------------------------------------------------

export const securityContextNotes = (spec: SecurityContextSpec): string[] => {
  const notes: string[] = [];
  const caps = addedCapabilities(spec);
  const mounts = writableMounts(spec);

  notes.push(
    "Pod-level and container-level securityContext are different schemas that share a name. fsGroup, fsGroupChangePolicy, supplementalGroups and seccompProfile exist only on the pod. allowPrivilegeEscalation, readOnlyRootFilesystem, capabilities and privileged exist only on the container. runAsUser, runAsGroup and runAsNonRoot exist in both, and the container value wins for that container. A field at the wrong level is not a warning: kubectl 1.25 and later rejects it with \"strict decoding error: unknown field\", and an older client, or --validate=false, drops it and applies the object without it.",
  );

  if (spec.runAsNonRoot && !isId(spec.runAsUser)) {
    notes.push(
      "runAsNonRoot: true does not set a user. It tells the kubelet to refuse to start the container when the image's user resolves to uid 0, and that is all it does. If the image's USER is numeric the check passes; if it is a name, the kubelet cannot resolve it and the pod fails with CreateContainerConfigError before your process runs. Set runAsUser to a specific uid as well, so the outcome does not depend on how the image was written.",
    );
  } else if (spec.runAsNonRoot && spec.runAsUser === "0") {
    notes.push(
      "runAsUser: 0 with runAsNonRoot: true contradicts itself, and the kubelet catches it at container creation rather than at apply time. The Deployment applies, the pods stay in CreateContainerConfigError, and the event reads \"container has runAsNonRoot and image will run as root\".",
    );
  } else if (!spec.runAsNonRoot) {
    notes.push(
      "Without runAsNonRoot: true, nothing stops this container running as uid 0. Most images still default to root, so the absence of the field usually means it does, and runAsUser on its own is a request the image can undo by dropping privileges back or by being replaced with a different tag.",
    );
  }

  if (isId(spec.runAsUser) && spec.runAsUser !== "0") {
    notes.push(
      `uid ${spec.runAsUser} has to be able to read the image's own files. An image built to run as root often has its config and its data directories owned by root at mode 0640, so the container starts and then fails on its first read. That is fixed in the Dockerfile, with a numeric USER and a chown, not in the pod spec.`,
    );
  }

  if (spec.readOnlyRootFilesystem && mounts.length === 0) {
    notes.push(
      "readOnlyRootFilesystem: true with no writable mount breaks nearly every image on its first temp file, and the failure is an EROFS error from inside the application rather than anything Kubernetes reports. Add at least /tmp above.",
    );
  } else if (spec.readOnlyRootFilesystem) {
    notes.push(
      `The root filesystem is read-only, so an emptyDir is mounted at ${mounts.map((m) => m.path).join(", ")}. Anything else the process writes needs its own mount: a cache directory, a pid file, a unix socket under /var/run, or the extracted templates of whatever framework it uses. Each one surfaces as a read-only filesystem error at runtime, not at apply time.`,
    );
  } else if (mounts.length > 0) {
    notes.push(
      `The root filesystem is writable, so anything that achieves code execution can drop a binary and modify the image's own files. The emptyDir mounts at ${mounts.map((m) => m.path).join(", ")} still keep those writes off the container layer, which is worth having on its own.`,
    );
  }

  if (spec.dropAll && caps.length === 0) {
    notes.push(
      "Dropping ALL removes the capability set every container starts with, which includes CHOWN, SETUID, SETGID and NET_RAW. NET_RAW alone lets a compromised container craft raw packets and ARP spoof other pods on the same node, and almost no application uses any of them.",
    );
  }

  if (caps.includes("NET_BIND_SERVICE")) {
    notes.push(
      "NET_BIND_SERVICE is needed only to bind a port below 1024. Changing the application to listen on 8080 and letting the Service map 80 to it removes the capability entirely, and it is usually a one-line change to a config file rather than a security argument.",
    );
  } else if (spec.port < 1024) {
    notes.push(
      `Port ${spec.port} is below 1024, so a non-root process cannot bind it without NET_BIND_SERVICE. The better fix is to listen on 8080 and map the port in the Service: the container port and the port clients use do not have to match.`,
    );
  }

  if (!spec.dropAll) {
    notes.push(
      "Without capabilities.drop: [ALL] the container keeps the runtime's default set. Start from ALL dropped and add back only what demonstrably fails, rather than the other way round: the default set is a list nobody reviews and it changes between runtimes.",
    );
  }

  if (spec.allowPrivilegeEscalation && spec.privileged) {
    notes.push(
      "allowPrivilegeEscalation: false together with privileged: true is rejected by the API server outright, so this object will not apply. privileged already grants everything the flag exists to prevent.",
    );
  } else if (spec.allowPrivilegeEscalation) {
    notes.push(
      "allowPrivilegeEscalation: false sets the kernel's no_new_privs bit, so a setuid binary inside the image cannot gain privileges the process did not start with. Dropping ALL and running non-root implies it in practice, and it is still set explicitly: the implication is a property of the current capability set, not something the API server records.",
    );
  } else {
    notes.push(
      "Nothing here sets allowPrivilegeEscalation: false, so a setuid binary in the image can still gain privileges the process did not start with. That is the mechanism that undoes running as a non-root user, and the field is the one line that closes it.",
    );
  }

  if (spec.privileged) {
    notes.push(
      "privileged: true grants every capability, all host devices under /dev, and lifts the runtime's seccomp and AppArmor confinement. Every other field on this object is decoration next to it. If a workload needs one kernel feature, grant that one capability and write down why; if it needs the node, it is a node agent and belongs in a separately reviewed DaemonSet.",
    );
  }

  if (spec.seccompProfile === "RuntimeDefault") {
    notes.push(
      "seccompProfile.type: RuntimeDefault applies the container runtime's own syscall filter, which blocks the obscure calls most container escapes are built on. Note what it replaced: the seccomp.security.alpha.kubernetes.io/pod annotation stopped being honoured in 1.25. It is not rejected, it is ignored, so a pod carrying only the annotation runs with no seccomp profile at all and nothing says so.",
    );
  } else if (spec.seccompProfile === "Unconfined") {
    notes.push(
      "seccompProfile.type: Unconfined turns off syscall filtering deliberately. It is occasionally needed, for a debugger or an old runtime that calls something the default profile blocks, and it is the single setting that fails a restricted namespace on its own.",
    );
  } else {
    notes.push(
      "With no seccompProfile the container runs unfiltered unless the kubelet was started with --seccomp-default=RuntimeDefault, which is off by default on every managed distribution. The old seccomp.security.alpha.kubernetes.io annotation is not a substitute: it stopped being honoured in 1.25 and is now silently ignored.",
    );
  }

  if (isId(spec.fsGroup)) {
    notes.push(
      spec.fsGroupChangePolicy === "OnRootMismatch"
        ? `fsGroup: ${spec.fsGroup} changes the group ownership of every file on every mounted volume, recursively, on every pod start. fsGroupChangePolicy: OnRootMismatch checks the group of the volume's top-level directory first and skips the walk when it already matches, which is what keeps a large volume from adding minutes of ContainerCreating to each restart. Note also that fsGroup does not apply to hostPath, and CSI drivers opt in or out through fsGroupPolicy, so it is not a guarantee that a volume ends up writable.`
        : `fsGroup: ${spec.fsGroup} chowns every file on every mounted volume on every pod start. On a volume with a lot of files that is minutes spent in ContainerCreating, every restart, and it is the usual explanation for a pod that used to start quickly and no longer does. Set fsGroupChangePolicy: OnRootMismatch unless you have a reason not to.`,
    );
  } else {
    notes.push(
      "fsGroup is not set, which is right here: an emptyDir is created world-writable by the kubelet, so the process can write to it whatever uid it runs as. Set fsGroup only when a real volume has to be group-writable, and set fsGroupChangePolicy: OnRootMismatch with it, because the default is a recursive chown of the whole volume on every pod start.",
    );
  }

  const violations = psaViolations(spec);
  if (spec.psaLevel !== "privileged" && violations.length > 0) {
    notes.push(
      `This pod does not satisfy the ${spec.psaLevel} profile: ${violations.join("; ")}. Pod Security Admission rejects the pod, not the Deployment, so the apply succeeds and the workload sits at 0 ready. The real message is on the ReplicaSet, from kubectl describe replicaset, not on the Deployment.`,
    );
  }

  if (
    spec.includeNamespace &&
    spec.psaLevel !== "privileged" &&
    (spec.namespace === "default" || spec.namespace.startsWith("kube-"))
  ) {
    notes.push(
      `The Namespace object here labels ${spec.namespace}, which is not a namespace this workload owns. A profile applied there applies to everything already running in it and to anything a controller creates in it later, so the first thing it breaks is usually somebody else's pod. Put the workload in its own namespace and label that.`,
    );
  }

  notes.push(
    "The baseline and restricted profiles are enforced by pod-security.kubernetes.io labels on the namespace. Nothing in a pod spec opts into either, so a perfect security context in an unlabelled namespace is enforced by nobody, and the same manifest behaves differently in two namespaces of the same cluster. Note that readOnlyRootFilesystem is not part of restricted: it is worth setting, and the profile does not ask for it.",
  );

  notes.push(
    "Every container carries its own securityContext, and that includes initContainers and the ephemeral container kubectl debug attaches. Pod Security Admission checks all of them, so an init container that runs as root fails the namespace even when the main container is clean, and a debug container inherits nothing from the container it is attached to.",
  );

  return notes;
};
