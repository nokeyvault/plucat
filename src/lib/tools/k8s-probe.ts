// Liveness, readiness and startup probe generator.
//
// Probes are five numbers per probe, three probes per container, and the units
// are seconds in some fields and counts in others. Nothing here is rejected at
// apply time. Every mistake surfaces later as a restart loop, a burst of 502s
// on every deploy, or an outage that spreads from one dependency to every
// replica at once.
//
// The four things this form is shaped around:
//
//  - **The three probes do different jobs.** startupProbe holds the other two
//    off while the container boots. readinessProbe decides whether the pod is
//    in the Service endpoints. livenessProbe RESTARTS the container. Writing a
//    dependency check into the liveness probe is how a thirty second database
//    blip becomes every replica restarting at the same moment.
//  - **The startup budget is failureThreshold x periodSeconds.** That product
//    is the whole answer to "how long does my container get to boot", and
//    almost nobody computes it. It is printed here, compared against how long
//    the app actually takes, and drawn on a time axis.
//  - **initialDelaySeconds is not a substitute for a startup probe.** It is
//    dead time: the probe learns nothing during it and it is paid in full on
//    every restart, where a startupProbe stops the moment the app answers.
//  - **The defaults are tighter than they look.** timeoutSeconds is 1 second,
//    and a timeout counts as a failure exactly like a 500 does.

import type { Diagram } from "./diagram";
import {
  readBool,
  readList,
  readNumber,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface ProbeSpec {
  name: string;
  namespace: string;
  image: string;
  replicas: number;
  containerPort: number;

  handler: "httpGet" | "tcpSocket" | "exec";
  scheme: string;
  probePort: number;
  execCommand: string[];

  startup: boolean;
  startupPath: string;
  startupDelay: number;
  startupPeriod: number;
  startupTimeout: number;
  startupFailure: number;

  readiness: boolean;
  readinessPath: string;
  readinessDelay: number;
  readinessPeriod: number;
  readinessTimeout: number;
  readinessFailure: number;
  readinessSuccess: number;

  liveness: boolean;
  livenessPath: string;
  livenessDelay: number;
  livenessPeriod: number;
  livenessTimeout: number;
  livenessFailure: number;
  livenessGrace: number;

  gracePeriod: number;
  preStopSeconds: number;

  appStartSeconds: number;
}

export const PROBE_SECTIONS: SpecSection[] = [
  {
    legend: "Workload",
    hint: "The probes are emitted on a complete Deployment so the file applies as it stands.",
    fields: [
      { name: "name", label: "Name", value: "api" },
      { name: "namespace", label: "Namespace", value: "default" },
      {
        name: "image",
        label: "Image",
        value: "ghcr.io/example/api:1.9.4",
        wide: true,
      },
      { name: "containerPort", label: "Container port", type: "number", min: 1, value: 8080 },
      { name: "replicas", label: "Replicas", type: "number", min: 1, value: 3 },
    ],
  },
  {
    legend: "What the probes call",
    hint: "An httpGet probe is made by the kubelet on the node, to the pod IP. It does not go through the Service and it is not localhost.",
    fields: [
      {
        name: "handler",
        label: "Probe type",
        type: "select",
        value: "httpGet",
        options: [
          { value: "httpGet", label: "httpGet: an HTTP request from the kubelet" },
          { value: "tcpSocket", label: "tcpSocket: open a connection and close it" },
          { value: "exec", label: "exec: run a command inside the container" },
        ],
        hint: "exec forks a process on every period, in every container, on every replica. httpGet costs the kubelet one connection.",
      },
      {
        name: "probePort",
        label: "Probe port",
        type: "number",
        min: 1,
        placeholder: "same as the container port",
        hint: "May differ from the traffic port. A separate admin port keeps health checks out of the queue that is already saturated.",
      },
      {
        name: "scheme",
        label: "Scheme",
        type: "select",
        value: "HTTP",
        options: ["HTTP", "HTTPS"],
        hint: "HTTPS probes do not verify the certificate, so a self-signed one is fine here.",
      },
      { name: "startupPath", label: "Startup path", value: "/healthz" },
      { name: "livenessPath", label: "Liveness path", value: "/healthz" },
      {
        name: "readinessPath",
        label: "Readiness path",
        value: "/readyz",
        hint: "Readiness may check the dependencies the app needs to serve. Liveness must not.",
      },
      {
        name: "execCommand",
        label: "Exec command",
        type: "textarea",
        rows: 3,
        value: "/bin/sh\n-c\nwget -q -O /dev/null http://127.0.0.1:8080/healthz",
        hint: "One argument per line. This runs inside the container, so 127.0.0.1 is the app itself.",
      },
    ],
  },
  {
    legend: "startupProbe: how long the container gets to boot",
    hint: "While this probe is running, the liveness and readiness probes are held off entirely.",
    fields: [
      { name: "startup", label: "Emit a startupProbe", type: "checkbox", checked: true },
      { name: "startupPeriod", label: "periodSeconds", type: "number", min: 1, value: 5 },
      {
        name: "startupFailure",
        label: "failureThreshold",
        type: "number",
        min: 1,
        value: 30,
        hint: "failureThreshold x periodSeconds is the boot budget. A high threshold costs nothing when the app is fast: the probe stops at the first success.",
      },
      { name: "startupTimeout", label: "timeoutSeconds", type: "number", min: 1, value: 2 },
      {
        name: "startupDelay",
        label: "initialDelaySeconds",
        type: "number",
        min: 0,
        value: 0,
        hint: "Usually 0 here. There is no point waiting to ask when a failed answer costs one period.",
      },
    ],
  },
  {
    legend: "readinessProbe: decides whether traffic arrives",
    hint: "Failing this removes the pod from the Service endpoints. It never restarts anything.",
    fields: [
      { name: "readiness", label: "Emit a readinessProbe", type: "checkbox", checked: true },
      { name: "readinessPeriod", label: "periodSeconds", type: "number", min: 1, value: 5 },
      {
        name: "readinessFailure",
        label: "failureThreshold",
        type: "number",
        min: 1,
        value: 3,
        hint: "How long a wedged pod keeps being sent requests: failureThreshold x periodSeconds, plus endpoint propagation.",
      },
      { name: "readinessTimeout", label: "timeoutSeconds", type: "number", min: 1, value: 2 },
      {
        name: "readinessSuccess",
        label: "successThreshold",
        type: "number",
        min: 1,
        value: 1,
        hint: "The only probe where this may exceed 1. Raising it makes a flapping pod wait before it is sent traffic again.",
      },
      { name: "readinessDelay", label: "initialDelaySeconds", type: "number", min: 0, value: 0 },
    ],
  },
  {
    legend: "livenessProbe: restarts the container",
    hint: "This one kills things. It should test whether the process itself is wedged, and nothing else.",
    fields: [
      { name: "liveness", label: "Emit a livenessProbe", type: "checkbox", checked: true },
      { name: "livenessPeriod", label: "periodSeconds", type: "number", min: 1, value: 10 },
      {
        name: "livenessFailure",
        label: "failureThreshold",
        type: "number",
        min: 1,
        value: 3,
        hint: "Consecutive failures before the container is killed. One slow response does not restart anything, three in a row do.",
      },
      { name: "livenessTimeout", label: "timeoutSeconds", type: "number", min: 1, value: 2 },
      {
        name: "livenessDelay",
        label: "initialDelaySeconds",
        type: "number",
        min: 0,
        value: 0,
        hint: "Leave at 0 when a startupProbe exists. Use the startup budget for slow boots, not this.",
      },
      {
        name: "livenessGrace",
        label: "terminationGracePeriodSeconds on this probe",
        type: "number",
        min: 0,
        value: 0,
        hint: "0 omits it. Kubernetes 1.25 and later. Shortens the wait between a failed liveness check and the restart, without shortening it for ordinary shutdowns.",
      },
    ],
  },
  {
    legend: "Pod shutdown",
    fields: [
      {
        name: "gracePeriod",
        label: "terminationGracePeriodSeconds",
        type: "number",
        min: 0,
        value: 30,
      },
      {
        name: "preStopSeconds",
        label: "preStop sleep (seconds)",
        type: "number",
        min: 0,
        value: 5,
        hint: "0 omits the hook. Endpoint removal is asynchronous, so a pod keeps receiving traffic for a few seconds after it starts shutting down.",
      },
    ],
  },
  {
    legend: "Check it against your app",
    hint: "Not part of the output. Used to work out whether the boot budget above is actually enough.",
    fields: [
      {
        name: "appStartSeconds",
        label: "Seconds to the first successful health check",
        type: "number",
        min: 0,
        value: 45,
        wide: true,
        hint: "Measure the slow case, not the laptop case: a cold JVM on a busy node, with a cold page cache and a connection pool to fill.",
      },
    ],
  },
];

/**
 * Kubernetes requires periodSeconds, timeoutSeconds, failureThreshold and
 * successThreshold to be at least 1, and rejects the object otherwise. The
 * promise of this page is that the output applies, so a 0 typed into a number
 * field is clamped here rather than emitted and then explained.
 */
const atLeast = (value: number, min: number): number =>
  Number.isFinite(value) ? Math.max(Math.floor(value), min) : min;

export const readProbeSpec = (data: FormData): ProbeSpec => {
  const containerPort = atLeast(readNumber(data, "containerPort", 8080), 1);

  return {
    name: readText(data, "name", "api"),
    namespace: readText(data, "namespace", "default"),
    image: readText(data, "image", "ghcr.io/example/api:1.9.4"),
    replicas: atLeast(readNumber(data, "replicas", 3), 1),
    containerPort,

    handler: readText(data, "handler", "httpGet") as ProbeSpec["handler"],
    scheme: readText(data, "scheme", "HTTP"),
    // An empty probe port means "the same port the app serves on", which is
    // the common case and saves the visitor typing the number twice.
    probePort: atLeast(readNumber(data, "probePort", containerPort), 1),
    execCommand: readList(data, "execCommand"),

    startup: readBool(data, "startup"),
    startupPath: readText(data, "startupPath", "/healthz"),
    startupDelay: atLeast(readNumber(data, "startupDelay", 0), 0),
    startupPeriod: atLeast(readNumber(data, "startupPeriod", 5), 1),
    startupTimeout: atLeast(readNumber(data, "startupTimeout", 2), 1),
    startupFailure: atLeast(readNumber(data, "startupFailure", 30), 1),

    readiness: readBool(data, "readiness"),
    readinessPath: readText(data, "readinessPath", "/readyz"),
    readinessDelay: atLeast(readNumber(data, "readinessDelay", 0), 0),
    readinessPeriod: atLeast(readNumber(data, "readinessPeriod", 5), 1),
    readinessTimeout: atLeast(readNumber(data, "readinessTimeout", 2), 1),
    readinessFailure: atLeast(readNumber(data, "readinessFailure", 3), 1),
    readinessSuccess: atLeast(readNumber(data, "readinessSuccess", 1), 1),

    liveness: readBool(data, "liveness"),
    livenessPath: readText(data, "livenessPath", "/healthz"),
    livenessDelay: atLeast(readNumber(data, "livenessDelay", 0), 0),
    livenessPeriod: atLeast(readNumber(data, "livenessPeriod", 10), 1),
    livenessTimeout: atLeast(readNumber(data, "livenessTimeout", 2), 1),
    livenessFailure: atLeast(readNumber(data, "livenessFailure", 3), 1),
    livenessGrace: atLeast(readNumber(data, "livenessGrace", 0), 0),

    gracePeriod: atLeast(readNumber(data, "gracePeriod", 30), 0),
    preStopSeconds: atLeast(readNumber(data, "preStopSeconds", 5), 0),

    appStartSeconds: atLeast(readNumber(data, "appStartSeconds", 45), 0),
  };
};

/**
 * How long the container may take to answer its first successful check before
 * something kills it.
 *
 * With a startupProbe that is the startup budget. Without one the liveness
 * probe is armed from container start, so its own threshold becomes the boot
 * budget by accident, which is the single most common cause of a container
 * that restarts forever while logging a perfectly healthy startup.
 */
export const bootDeadline = (
  spec: ProbeSpec,
): { seconds: number; source: "startup" | "liveness" } | null => {
  if (spec.startup) {
    return {
      seconds: spec.startupDelay + spec.startupFailure * spec.startupPeriod,
      source: "startup",
    };
  }
  if (spec.liveness) {
    return {
      seconds: spec.livenessDelay + spec.livenessFailure * spec.livenessPeriod,
      source: "liveness",
    };
  }
  return null;
};

const secs = (value: number): string => {
  if (value < 60) return `${value}s`;
  const m = Math.floor(value / 60);
  const s = value % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
};

/**
 * Seconds first, minutes in brackets. Every one of these numbers is compared
 * against a field measured in seconds, so converting to minutes and stopping
 * there makes the reader do the conversion back before they can use it.
 */
const secsLong = (value: number): string =>
  value < 60 ? `${value}s` : `${value}s (${secs(value)})`;

// --- diagram ---------------------------------------------------------------

/**
 * The boot budget on a time axis.
 *
 * This is a diagram rather than a number because the answer is a position in
 * time: whether the bar for "how long the app needs" ends before or after the
 * bar for "how long it is allowed" is the entire question, and reading two
 * numbers off a table does not make it obvious the way two lanes on one axis
 * does. Tracks rather than segments for the same reason: these are offsets,
 * not proportions of a whole.
 */
export const probeDiagram = (spec: ProbeSpec): Diagram | null => {
  const deadline = bootDeadline(spec);
  // With neither a startupProbe nor a livenessProbe there is no deadline, so
  // there is no shape to draw. Returning null hides the host entirely.
  if (!deadline) return null;

  const budget = spec.startup ? spec.startupDelay + spec.startupFailure * spec.startupPeriod : 0;
  const livenessWindow = spec.livenessFailure * spec.livenessPeriod;
  // Worst case for when the liveness probe is armed. With a startupProbe it is
  // held off until that probe passes, which is at the latest the full budget.
  const livenessArmed = spec.startup ? budget : spec.livenessDelay;
  const livenessKill = spec.liveness ? livenessArmed + livenessWindow : 0;

  const appStart = spec.appStartSeconds;
  // A little slack on the right so the last block does not touch the edge.
  const axisSize = Math.max(
    1,
    Math.ceil(Math.max(appStart, budget, livenessKill, 1) * 1.08),
  );

  const rows = [
    {
      label: "app boot",
      spans: [
        {
          start: 0,
          size: appStart,
          tone: "sky" as const,
          title: `You said the container needs ${secs(appStart)} to answer its first successful check`,
        },
      ],
    },
    {
      label: "startupProbe",
      spans: [
        {
          start: 0,
          size: budget,
          tone: "emerald" as const,
          title: `${spec.startupDelay}s initialDelay + ${spec.startupFailure} x ${spec.startupPeriod}s = ${secs(budget)} before the container is restarted`,
        },
      ],
    },
    {
      label: "livenessProbe",
      spans: [
        {
          start: livenessArmed,
          size: spec.liveness ? livenessWindow : 0,
          tone: "violet" as const,
          title: spec.startup
            ? `Armed once the startupProbe passes, at the latest ${secs(livenessArmed)}. ${spec.livenessFailure} x ${spec.livenessPeriod}s of consecutive failures then restarts the container`
            : `Armed at ${secs(livenessArmed)}. ${spec.livenessFailure} x ${spec.livenessPeriod}s of consecutive failures then restarts the container`,
        },
      ],
    },
  ]
    // A zero-length span renders as a hairline with no meaning, and a lane with
    // no spans is an unexplained empty row, so both are dropped.
    .map((row) => ({ ...row, spans: row.spans.filter((span) => span.size > 0) }))
    .filter((row) => row.spans.length > 0);

  const legend = [
    { label: "Time the app needs", tone: "sky" as const },
    { label: "startupProbe budget", tone: "emerald" as const },
    { label: "livenessProbe failure window", tone: "violet" as const },
  ].filter((entry) => {
    if (entry.tone === "sky") return appStart > 0;
    if (entry.tone === "emerald") return budget > 0;
    return spec.liveness && livenessWindow > 0;
  });

  const killer =
    deadline.source === "startup" ? "the startupProbe" : "the livenessProbe";

  return {
    start: "0s, container starts",
    end: `${axisSize}s`,
    segments: [],
    tracks: { axisStart: 0, axisSize, rows },
    legend,
    caption:
      appStart > deadline.seconds
        ? `The app needs ${secsLong(appStart)} and ${killer} restarts the container at ${secsLong(deadline.seconds)}. Every replica dies at that mark, restarts, and dies again, and the logs show a normal startup every time.`
        : `The app needs ${secsLong(appStart)} and has ${secs(deadline.seconds - appStart)} of headroom before ${killer} would restart the container at ${secsLong(deadline.seconds)}.`,
  };
};

// --- generation ------------------------------------------------------------

interface ProbeTiming {
  delay: number;
  period: number;
  timeout: number;
  failure: number;
  /** Readiness only. Omitted when 1, which is the default and the only legal
   *  value for the liveness and startup probes. */
  success?: number;
  /** Liveness only, and only when set. */
  grace?: number;
}

/**
 * One probe block. The handler comes first because that is how these are read:
 * what it calls, then how patiently.
 */
const probeBlock = (
  key: string,
  spec: ProbeSpec,
  path: string,
  timing: ProbeTiming,
  indent: string,
): string[] => {
  const out: string[] = [`${indent}${key}:`];
  const inner = `${indent}  `;

  if (spec.handler === "httpGet") {
    out.push(`${inner}httpGet:`);
    out.push(`${inner}  path: ${yamlScalar(path)}`);
    out.push(`${inner}  port: ${spec.probePort}`);
    // HTTP is the default, so it is only worth a line when it is not HTTP.
    if (spec.scheme === "HTTPS") out.push(`${inner}  scheme: HTTPS`);
  } else if (spec.handler === "tcpSocket") {
    out.push(`${inner}tcpSocket:`);
    out.push(`${inner}  port: ${spec.probePort}`);
  } else {
    out.push(`${inner}exec:`);
    out.push(`${inner}  command:`);
    const command =
      spec.execCommand.length > 0 ? spec.execCommand : ["/bin/true"];
    command.forEach((arg) => out.push(`${inner}    - ${yamlScalar(arg)}`));
  }

  if (timing.delay > 0) out.push(`${inner}initialDelaySeconds: ${timing.delay}`);
  out.push(`${inner}periodSeconds: ${timing.period}`);
  out.push(`${inner}timeoutSeconds: ${timing.timeout}`);
  out.push(`${inner}failureThreshold: ${timing.failure}`);
  if (timing.success !== undefined && timing.success > 1) {
    out.push(`${inner}successThreshold: ${timing.success}`);
  }
  if (timing.grace !== undefined && timing.grace > 0) {
    out.push(`${inner}terminationGracePeriodSeconds: ${timing.grace}`);
  }

  return out;
};

export const generateProbe = (spec: ProbeSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);
  const label = yamlScalar(spec.name);

  p("apiVersion: apps/v1");
  p("kind: Deployment");
  p("metadata:");
  p(`  name: ${label}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("  labels:");
  p(`    app.kubernetes.io/name: ${label}`);
  p("spec:");
  p(`  replicas: ${spec.replicas}`);
  p("  selector:");
  p("    matchLabels:");
  p(`      app.kubernetes.io/name: ${label}`);
  p("  template:");
  p("    metadata:");
  p("      labels:");
  p(`        app.kubernetes.io/name: ${label}`);
  p("    spec:");
  p(`      terminationGracePeriodSeconds: ${spec.gracePeriod}`);
  p("      automountServiceAccountToken: false");
  p("      securityContext:");
  p("        runAsNonRoot: true");
  p("        runAsUser: 10001");
  p("        seccompProfile:");
  p("          type: RuntimeDefault");
  p("      containers:");
  p(`        - name: ${label}`);
  p(`          image: ${yamlScalar(spec.image)}`);
  p("          ports:");
  p("            - name: http");
  p(`              containerPort: ${spec.containerPort}`);
  if (spec.probePort !== spec.containerPort) {
    // A named port is what a probe should normally reference, but the probe
    // port only exists in the manifest if the container declares it.
    p("            - name: probe");
    p(`              containerPort: ${spec.probePort}`);
  }
  p("          resources:");
  p("            # Placeholders. Set these from observed usage, not from here.");
  p("            requests:");
  p("              cpu: 100m");
  p("              memory: 256Mi");
  p("            limits:");
  p("              memory: 512Mi");

  // Emitted in the order they take effect: startup holds the other two off,
  // readiness gates traffic, liveness is the one that can restart anything.
  if (spec.startup) {
    out.push(
      ...probeBlock("startupProbe", spec, spec.startupPath, {
        delay: spec.startupDelay,
        period: spec.startupPeriod,
        timeout: spec.startupTimeout,
        failure: spec.startupFailure,
      }, "          "),
    );
  }
  if (spec.readiness) {
    out.push(
      ...probeBlock("readinessProbe", spec, spec.readinessPath, {
        delay: spec.readinessDelay,
        period: spec.readinessPeriod,
        timeout: spec.readinessTimeout,
        failure: spec.readinessFailure,
        success: spec.readinessSuccess,
      }, "          "),
    );
  }
  if (spec.liveness) {
    out.push(
      ...probeBlock("livenessProbe", spec, spec.livenessPath, {
        delay: spec.livenessDelay,
        period: spec.livenessPeriod,
        timeout: spec.livenessTimeout,
        failure: spec.livenessFailure,
        grace: spec.livenessGrace,
      }, "          "),
    );
  }

  if (spec.preStopSeconds > 0) {
    p("          lifecycle:");
    p("            preStop:");
    p("              exec:");
    p(`                command: ["sleep", "${spec.preStopSeconds}"]`);
  }

  p("          securityContext:");
  p("            allowPrivilegeEscalation: false");
  p("            readOnlyRootFilesystem: true");
  p("            capabilities:");
  p('              drop: ["ALL"]');
  // Same rule as the other generators: a read-only root filesystem with no
  // writable /tmp kills most images on their first temp file.
  p("          volumeMounts:");
  p("            - name: tmp");
  p("              mountPath: /tmp");
  p("      volumes:");
  p("        - name: tmp");
  p("          emptyDir: {}");

  return `${out.join("\n")}\n`;
};

// --- notes -----------------------------------------------------------------

export const probeNotes = (spec: ProbeSpec): string[] => {
  const notes: string[] = [];

  const budget = spec.startupDelay + spec.startupFailure * spec.startupPeriod;
  const deadline = bootDeadline(spec);

  // The arithmetic first. It is the question people arrive with.
  if (spec.startup) {
    notes.push(
      `Startup budget: ${spec.startupFailure} x ${spec.startupPeriod}s${
        spec.startupDelay > 0 ? ` plus ${spec.startupDelay}s of initialDelaySeconds` : ""
      } = ${secsLong(budget)}. That is how long this container has to answer its first successful check. Miss it and the kubelet restarts the container, records "Startup probe failed" against the pod, and starts the same clock again from zero.`,
    );
  } else {
    notes.push(
      "No startupProbe. The liveness and readiness probes are therefore armed from container start, which means the liveness threshold is now doubling as the boot budget. A container that is merely slow looks exactly like a container that is wedged.",
    );
  }

  if (deadline) {
    const killer = deadline.source === "startup" ? "the startupProbe" : "the livenessProbe";
    if (spec.appStartSeconds > deadline.seconds) {
      const needed = Math.ceil(
        (spec.appStartSeconds * 1.5 - (deadline.source === "startup" ? spec.startupDelay : spec.livenessDelay)) /
          (deadline.source === "startup" ? spec.startupPeriod : spec.livenessPeriod),
      );
      notes.push(
        `You said the container needs ${secsLong(spec.appStartSeconds)} and ${killer} restarts it at ${secsLong(deadline.seconds)}. This is a restart loop, and it hits every replica at once because they all boot on the same clock. A failureThreshold of about ${Math.max(needed, 1)} at the current period would give it ${secs(spec.appStartSeconds)} plus half again in headroom.`,
      );
    } else {
      notes.push(
        `Headroom: the container needs ${secsLong(spec.appStartSeconds)} and has until ${secsLong(deadline.seconds)}, so ${secs(deadline.seconds - spec.appStartSeconds)} of slack. Check that against the slowest case you have seen, not the median: a cold cache, a busy node, or a dependency that is itself restarting.`,
      );
    }
  }

  if (spec.startup && spec.livenessDelay > 0) {
    notes.push(
      `The livenessProbe has initialDelaySeconds: ${spec.livenessDelay} as well as a startupProbe, which is redundant and worse than it looks. initialDelaySeconds is measured from container start, it is dead time in which the probe learns nothing, and the full amount is paid again on every restart. A startupProbe stops the moment the app answers, so the budget costs nothing when the app is fast.`,
    );
  }

  if (!spec.startup && spec.liveness && spec.livenessDelay > 0) {
    notes.push(
      `initialDelaySeconds: ${spec.livenessDelay} is not a boot budget. It only moves the first check; the app then gets ${spec.livenessFailure} x ${spec.livenessPeriod}s and no more. Raising it further is how a slow app ends up with a liveness probe that does not check anything for two minutes, which is exactly when a hang would be worth catching.`,
    );
  }

  if (spec.liveness) {
    notes.push(
      "Whatever the livenessProbe calls must not touch a database, a cache, a queue or another service. A dependency that goes away for thirty seconds then fails this probe on every replica at the same time, and Kubernetes restarts all of them together, which drops the connections that were still working and turns a partial outage into a total one. Liveness answers one question: is this process still able to run its own event loop.",
    );

    if (spec.readiness && spec.livenessPath === spec.readinessPath && spec.handler === "httpGet") {
      notes.push(
        `The liveness and readiness probes both call ${spec.livenessPath}. That is only safe if the endpoint checks nothing outside the process. The moment somebody adds a database ping to it, and they will, because it is the endpoint the monitoring team asked for, the liveness probe inherits it and a database blip becomes a cluster-wide restart.`,
      );
    }

    const restartAfter = spec.livenessFailure * spec.livenessPeriod;
    const totalKill = restartAfter + (spec.livenessGrace > 0 ? spec.livenessGrace : spec.gracePeriod);
    notes.push(
      `A wedged process takes ${secs(restartAfter)} to be detected, ${spec.livenessFailure} consecutive failures at ${spec.livenessPeriod}s, and then the container is sent SIGTERM with ${secs(spec.livenessGrace > 0 ? spec.livenessGrace : spec.gracePeriod)} to exit before SIGKILL. Total time from wedge to a running container again is at least ${secs(totalKill)} plus the boot time.`,
    );

    if (spec.livenessGrace > 0) {
      notes.push(
        `terminationGracePeriodSeconds on the probe is honoured from Kubernetes 1.25. Older clusters ignore the field silently and use the pod's ${spec.gracePeriod}s instead. It exists so a hung process can be killed quickly without shortening the grace period for ordinary shutdowns, where in-flight requests still need to finish.`,
      );
    }

    notes.push(
      "successThreshold must be 1 for the liveness and startup probes. The API server rejects any other value, so it is not offered here. Only the readiness probe may have a higher one.",
    );
  } else {
    notes.push(
      "No livenessProbe. Nothing will restart a process that is running but wedged: a deadlocked thread pool, an exhausted connection pool that never recovers, an event loop blocked on a call with no timeout. The pod stays Running and, without a readiness probe, stays in the Service endpoints.",
    );
  }

  if (spec.readiness) {
    const outOfRotation = spec.readinessFailure * spec.readinessPeriod;
    notes.push(
      `Failing readiness takes ${secs(outOfRotation)} to register, ${spec.readinessFailure} x ${spec.readinessPeriod}s, and then removes the pod from the Service endpoints. That removal is asynchronous: the EndpointSlice change has to reach kube-proxy on every node before that node stops forwarding, so requests keep arriving at an unready pod for a few seconds after Kubernetes considers it out of rotation. Readiness is a signal, not a switch.`,
    );

    if (spec.readinessSuccess > 1) {
      notes.push(
        `successThreshold: ${spec.readinessSuccess} means the pod must pass ${spec.readinessSuccess} checks in a row before traffic returns, so recovery takes at least ${secs(spec.readinessSuccess * spec.readinessPeriod)}. That is the right trade when the app flaps, and the wrong one when it is simply slow to warm up.`,
      );
    }
  } else {
    notes.push(
      "No readinessProbe. The pod is added to the Service endpoints as soon as the container starts, so during every rolling update requests are routed into pods that are still opening database connections. This is the usual explanation for a burst of 502s on each deploy.",
    );
  }

  if (spec.preStopSeconds > 0) {
    notes.push(
      `The preStop hook sleeps for ${spec.preStopSeconds}s before the process is signalled, which covers the same endpoint propagation delay from the other side: the container keeps serving while every node learns the pod is going away. It needs a sleep binary in the image, which distroless and scratch images do not have. From Kubernetes 1.30 there is lifecycle.preStop.sleep.seconds, which needs no binary at all. The sleep is charged against terminationGracePeriodSeconds, so ${spec.preStopSeconds}s of the pod's ${spec.gracePeriod}s is spent before the app is even asked to stop.`,
    );
  } else {
    notes.push(
      "No preStop hook. Removal from the Service endpoints and the SIGTERM happen in parallel, not in order, so in-flight requests are dropped on every rollout. A preStop sleep of a few seconds keeps the container serving while the endpoint change propagates.",
    );
  }

  const timeouts = [
    spec.startup ? spec.startupTimeout : null,
    spec.readiness ? spec.readinessTimeout : null,
    spec.liveness ? spec.livenessTimeout : null,
  ].filter((value): value is number => value !== null);

  // Always said, in one of two forms. timeoutSeconds is the field people leave
  // out, and its default is the one that fires only under load, which is the
  // worst time to be discovering a probe setting.
  notes.push(
    timeouts.some((value) => value <= 1)
      ? "timeoutSeconds is 1 second here, which is also what it defaults to when the field is left out. A timeout counts as a failure in exactly the same way a 500 does. One second is generous for a handler that returns a constant and short for a JVM in a GC pause, or for any container being throttled against its CPU limit. Probe failures that only appear under load are almost always this."
      : "timeoutSeconds is set explicitly above rather than left out, which matters because the default is 1 second and a timeout counts as a failure exactly like a 500 does. That default is short for an HTTP endpoint on a container that is being throttled against its CPU limit, and it is why probes start failing under load and pass every time you test them by hand.",
  );

  const overlapping = [
    spec.startup && spec.startupTimeout >= spec.startupPeriod ? "startup" : null,
    spec.readiness && spec.readinessTimeout >= spec.readinessPeriod ? "readiness" : null,
    spec.liveness && spec.livenessTimeout >= spec.livenessPeriod ? "liveness" : null,
  ].filter((value): value is string => value !== null);

  if (overlapping.length > 0) {
    notes.push(
      `timeoutSeconds is at or above periodSeconds on the ${overlapping.join(" and ")} probe. A slow check is then still outstanding when the next one is due, so the real detection time is longer than failureThreshold x periodSeconds suggests. Keep the period above the timeout.`,
    );
  }

  if (spec.handler === "httpGet") {
    notes.push(
      `The kubelet on the node makes this request to the pod IP on port ${spec.probePort}. It is not localhost, so an app bound to 127.0.0.1 fails every probe while working fine from inside the container, and it does not pass through the Service, so a Service misconfiguration is invisible to it. Any 2xx or 3xx counts as success, which means a health endpoint that redirects to a login page passes.`,
    );
    if (spec.scheme === "HTTPS") {
      notes.push(
        "With scheme: HTTPS the kubelet does not verify the certificate: no chain check, no hostname check. A self-signed certificate is fine, and the probe tells you nothing about whether the certificate the rest of the world sees is valid.",
      );
    }
  } else if (spec.handler === "tcpSocket") {
    notes.push(
      "A tcpSocket probe opens a connection and closes it. It proves a listener is bound and nothing else. Most frameworks bind the port before the application is able to serve, so a TCP readiness probe usually goes green while the app is still warming up, which is the failure it was meant to prevent.",
    );
  } else {
    const perMinute = [
      spec.startup ? 60 / spec.startupPeriod : 0,
      spec.readiness ? 60 / spec.readinessPeriod : 0,
      spec.liveness ? 60 / spec.livenessPeriod : 0,
    ].reduce((sum, value) => sum + value, 0);
    notes.push(
      `An exec probe forks a process inside the container on every period. At these settings that is about ${Math.round(perMinute)} processes a minute per container, ${Math.round(perMinute * spec.replicas)} across ${spec.replicas} replica${spec.replicas === 1 ? "" : "s"}, each one paying full process startup and counting against the container's CPU limit. httpGet costs the kubelet one connection and the container one handler. Use exec when there is no port to ask.`,
    );
    notes.push(
      "The command runs inside the container, so 127.0.0.1 is the application itself here. A non-zero exit is a failure, and the shell you invoke has to exist in the image. There is no timeout enforcement beyond timeoutSeconds, and a probe process that hangs is a process that stays.",
    );
  }

  return notes;
};
