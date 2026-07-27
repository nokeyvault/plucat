// Probe, rollout and shutdown timing.
//
// All of this is arithmetic, and all of it is arithmetic nobody does. The
// numbers sit in five different fields, the units are seconds in some places
// and counts in others, and the consequence of getting them wrong shows up as
// a restart loop or a stuck node drain rather than as an error.
//
// The three results worth having:
//
//   1. How long a container may take to start before the liveness probe kills
//      it. An app that needs 45 seconds under a probe that gives it 30 restarts
//      forever, and the logs show a healthy startup every time.
//   2. How much capacity a rollout actually removes. maxUnavailable rounds DOWN
//      and maxSurge rounds UP, which is not symmetric and surprises people.
//   3. Whether a PodDisruptionBudget permits a node drain at all. minAvailable
//      equal to the replica count blocks it forever, with no error, and the
//      drain simply never completes.

import { loadAll } from "js-yaml";
import type { AnalysisResult, Finding } from "./findings";

interface Probe {
  kind: "startup" | "liveness" | "readiness";
  container: string;
  initialDelaySeconds: number;
  periodSeconds: number;
  timeoutSeconds: number;
  failureThreshold: number;
  successThreshold: number;
}

const PROBE_DEFAULTS = {
  initialDelaySeconds: 0,
  periodSeconds: 10,
  timeoutSeconds: 1,
  failureThreshold: 3,
  successThreshold: 1,
};

const num = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The entries of a manifest list that are actually objects.
 *
 * A bare `- ` under `containers:` parses to null, and it is what a Helm
 * conditional renders when its branch is false, so it arrives in real files.
 * Guarding the list with Array.isArray and then trusting the elements is what
 * threw here. The null is dropped rather than reported: it carries no probe and
 * no lifecycle hook, so there is no timing to state about it, and a finding
 * about a line the template produced would be noise on a page that answers a
 * different question.
 */
const records = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** Kubernetes rounds maxSurge up and maxUnavailable down. Not symmetric. */
const resolveCount = (
  value: unknown,
  replicas: number,
  roundUp: boolean,
): number => {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.endsWith("%")) {
    const pct = Number(value.slice(0, -1));
    if (!Number.isFinite(pct)) return 0;
    const raw = (replicas * pct) / 100;
    return roundUp ? Math.ceil(raw) : Math.floor(raw);
  }
  return 0;
};

const fmt = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
};

interface Workload {
  kind: string;
  name: string;
  replicas: number;
  probes: Probe[];
  hasPreStop: boolean;
  grace: number;
  strategy: string;
  maxSurge: unknown;
  maxUnavailable: unknown;
}

export const analyzeK8sTiming = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to time",
        detail:
          "Paste a Deployment or StatefulSet, and its PodDisruptionBudget if it has one. Probe settings, rollout strategy and grace period are all read from the manifest.",
      },
      findings: [],
    };
  }

  const docs: Record<string, any>[] = [];
  try {
    loadAll(src, (doc) => {
      if (doc && typeof doc === "object") docs.push(doc as Record<string, any>);
    });
  } catch (err) {
    return {
      verdict: {
        ok: false,
        title: "Could not parse the YAML",
        detail: err instanceof Error ? err.message : String(err),
      },
      findings: [],
    };
  }

  const workloads: Workload[] = [];
  const budgets: Array<{ name: string; minAvailable?: unknown; maxUnavailable?: unknown }> = [];

  for (const doc of docs) {
    const kind = String(doc.kind ?? "");

    if (kind === "PodDisruptionBudget") {
      budgets.push({
        name: String(doc.metadata?.name ?? "(unnamed)"),
        minAvailable: doc.spec?.minAvailable,
        maxUnavailable: doc.spec?.maxUnavailable,
      });
      continue;
    }

    if (!["Deployment", "StatefulSet", "DaemonSet", "Pod"].includes(kind)) continue;

    const spec = kind === "Pod" ? doc.spec : doc.spec?.template?.spec;
    if (!spec) continue;

    const containers = records(spec.containers);
    const probes: Probe[] = [];

    for (const c of containers) {
      for (const [key, label] of [
        ["startupProbe", "startup"],
        ["livenessProbe", "liveness"],
        ["readinessProbe", "readiness"],
      ] as const) {
        const p = c[key];
        if (!p || typeof p !== "object") continue;
        probes.push({
          kind: label,
          container: String(c.name ?? "(unnamed)"),
          initialDelaySeconds: num(p.initialDelaySeconds, PROBE_DEFAULTS.initialDelaySeconds),
          periodSeconds: num(p.periodSeconds, PROBE_DEFAULTS.periodSeconds),
          timeoutSeconds: num(p.timeoutSeconds, PROBE_DEFAULTS.timeoutSeconds),
          failureThreshold: num(p.failureThreshold, PROBE_DEFAULTS.failureThreshold),
          successThreshold: num(p.successThreshold, PROBE_DEFAULTS.successThreshold),
        });
      }
    }

    const rolling = doc.spec?.strategy?.rollingUpdate ?? doc.spec?.updateStrategy?.rollingUpdate ?? {};

    workloads.push({
      kind,
      name: String(doc.metadata?.name ?? "(unnamed)"),
      replicas: num(doc.spec?.replicas, 1),
      probes,
      hasPreStop: containers.some(
        (c: Record<string, any>) => c.lifecycle?.preStop !== undefined,
      ),
      grace: num(spec.terminationGracePeriodSeconds, 30),
      strategy: String(doc.spec?.strategy?.type ?? doc.spec?.updateStrategy?.type ?? "RollingUpdate"),
      maxSurge: rolling.maxSurge ?? "25%",
      maxUnavailable: rolling.maxUnavailable ?? "25%",
    });
  }

  if (workloads.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No workload found",
        detail:
          "Nothing here is a Deployment, StatefulSet, DaemonSet or Pod. A PodDisruptionBudget on its own cannot be evaluated without knowing the replica count.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const lines: string[] = [];

  for (const w of workloads) {
    const id = `${w.kind}/${w.name}`;
    lines.push(id, "-".repeat(id.length), "");

    // --- probe timing -------------------------------------------------------

    const startup = w.probes.find((p) => p.kind === "startup");
    const liveness = w.probes.find((p) => p.kind === "liveness");
    const readiness = w.probes.find((p) => p.kind === "readiness");

    if (w.probes.length === 0) {
      lines.push("  no probes: the container is considered ready the instant it starts.", "");
      findings.push({
        id: "K8STIME_NO_PROBES",
        severity: "medium",
        lens: "reliability",
        title: `${id} has no probes`,
        resource: id,
        detail:
          "Without a readiness probe the pod receives traffic the moment the process starts, which for most applications is before it can serve anything. During a rollout that means requests are routed into pods still warming up.",
        fix: "Add a readiness probe that checks whatever the application needs before it can answer, such as a database connection.",
      });
    }

    if (startup) {
      const budget = startup.initialDelaySeconds + startup.failureThreshold * startup.periodSeconds;
      lines.push(
        `  startup probe   allows ${fmt(budget)} to start`,
        `                  ${startup.initialDelaySeconds}s delay + ${startup.failureThreshold} x ${startup.periodSeconds}s`,
      );
    }

    if (liveness) {
      const kill = liveness.initialDelaySeconds + liveness.failureThreshold * liveness.periodSeconds;
      lines.push(
        `  liveness probe  kills at ${fmt(kill)}${startup ? " after startup succeeds" : " from container start"}`,
        `                  ${liveness.initialDelaySeconds}s delay + ${liveness.failureThreshold} x ${liveness.periodSeconds}s`,
      );

      // The trap. Without a startup probe, the liveness clock runs from
      // container start, so a slow boot is indistinguishable from a hang.
      if (!startup && kill < 60) {
        findings.push({
          id: "K8STIME_LIVENESS_TOO_SOON",
          severity: "high",
          lens: "reliability",
          title: `${id} kills the container ${fmt(kill)} after it starts`,
          resource: id,
          detail: `With no startup probe, the liveness clock starts when the container does. Anything that takes longer than ${fmt(kill)} to become healthy, a JVM warming up, a migration, a large cache load, is killed and restarted before it ever finishes, forever. The logs show a normal startup every time, which is what makes it hard to spot.`,
          fix: "Add a startupProbe with a generous failureThreshold. The liveness probe then only begins once startup has succeeded, so you can keep its threshold tight without punishing a slow boot.",
        });
      }

      if (liveness.successThreshold !== 1) {
        findings.push({
          id: "K8STIME_SUCCESS_THRESHOLD",
          severity: "high",
          lens: "validity",
          title: `${id} sets successThreshold on the liveness probe`,
          resource: id,
          detail:
            "successThreshold must be 1 for liveness and startup probes. The API server rejects any other value, so this manifest does not apply.",
          fix: "Remove it, or set it to 1. Only a readiness probe may use a higher value.",
        });
      }
    }

    if (readiness) {
      const ready = readiness.initialDelaySeconds + readiness.successThreshold * readiness.periodSeconds;
      const outOfRotation = readiness.failureThreshold * readiness.periodSeconds;
      lines.push(
        `  readiness probe traffic after ~${fmt(ready)} at the earliest`,
        `                  removed from endpoints after ${fmt(outOfRotation)} of failures`,
      );
    }

    for (const probe of w.probes) {
      if (probe.timeoutSeconds > probe.periodSeconds) {
        findings.push({
          id: "K8STIME_TIMEOUT_OVER_PERIOD",
          severity: "medium",
          lens: "reliability",
          title: `${id}: the ${probe.kind} probe times out after longer than its period`,
          resource: id,
          detail: `timeoutSeconds is ${probe.timeoutSeconds} and periodSeconds is ${probe.periodSeconds}, so a slow response is still outstanding when the next check is due. The checks overlap and the effective failure detection time is longer than the arithmetic suggests.`,
          fix: "Set periodSeconds higher than timeoutSeconds.",
        });
      }
    }

    lines.push("");

    // --- rollout ------------------------------------------------------------

    if (w.kind === "Deployment" || w.kind === "StatefulSet") {
      const surge = resolveCount(w.maxSurge, w.replicas, true);
      const unavailable = resolveCount(w.maxUnavailable, w.replicas, false);
      const minUp = w.replicas - unavailable;
      const maxPods = w.replicas + surge;

      lines.push(
        `  rollout         ${w.replicas} replicas, strategy ${w.strategy}`,
        `                  maxSurge ${String(w.maxSurge)} -> ${surge} extra pod${surge === 1 ? "" : "s"} (rounds up)`,
        `                  maxUnavailable ${String(w.maxUnavailable)} -> ${unavailable} (rounds down)`,
        `                  between ${minUp} and ${maxPods} pods exist during a rollout`,
        "",
      );

      if (w.strategy === "Recreate") {
        findings.push({
          id: "K8STIME_RECREATE",
          severity: "high",
          lens: "reliability",
          title: `${id} uses the Recreate strategy`,
          resource: id,
          detail:
            "Every pod is terminated before any replacement starts, so there is a full outage on every deploy lasting as long as shutdown plus startup. It is the correct choice when two versions cannot run at once, such as an exclusive database lock, and a mistake otherwise.",
          fix: "Use RollingUpdate unless two versions genuinely cannot coexist.",
        });
      } else if (minUp <= 0) {
        findings.push({
          id: "K8STIME_ROLLOUT_OUTAGE",
          severity: "critical",
          lens: "reliability",
          title: `${id} can drop to zero pods during a rollout`,
          resource: id,
          detail: `With ${w.replicas} replica${w.replicas === 1 ? "" : "s"} and maxUnavailable resolving to ${unavailable}, nothing guarantees a single pod stays up. Every deploy is an outage, and with one replica it is an outage regardless of the setting.`,
          fix:
            w.replicas === 1
              ? "Run at least two replicas, and set maxUnavailable to 0 with maxSurge to 1 so the new pod is ready before the old one goes."
              : "Set maxUnavailable to 0 and maxSurge to 1.",
        });
      } else if (unavailable > 0 && w.replicas <= 3) {
        findings.push({
          id: "K8STIME_ROLLOUT_CAPACITY",
          severity: "medium",
          lens: "reliability",
          title: `${id} loses ${Math.round((unavailable / w.replicas) * 100)}% of capacity during a rollout`,
          resource: id,
          detail: `${unavailable} of ${w.replicas} pods can be down at once. On a small replica count a percentage maxUnavailable is coarse: 25% of 2 replicas rounds down to 0, but 25% of 3 rounds down to 0 as well, so the setting often does nothing until the count grows.`,
          fix: "Set maxUnavailable to 0 and maxSurge to 1 for a zero-capacity-loss rollout, if you have room for one extra pod.",
        });
      }

      // --- disruption budget ------------------------------------------------

      for (const pdb of budgets) {
        const minAvailable =
          pdb.minAvailable !== undefined
            ? resolveCount(pdb.minAvailable, w.replicas, true)
            : undefined;
        const pdbMaxUnavailable =
          pdb.maxUnavailable !== undefined
            ? resolveCount(pdb.maxUnavailable, w.replicas, false)
            : undefined;

        if (minAvailable !== undefined) {
          lines.push(
            `  PDB ${pdb.name}   minAvailable ${String(pdb.minAvailable)} -> ${minAvailable} of ${w.replicas}`,
          );
          if (minAvailable >= w.replicas) {
            findings.push({
              id: "K8STIME_PDB_BLOCKS_DRAIN",
              severity: "critical",
              lens: "reliability",
              title: `${pdb.name} makes a node drain impossible`,
              resource: pdb.name,
              detail: `minAvailable resolves to ${minAvailable} and there are ${w.replicas} replicas, so evicting even one pod would breach the budget. kubectl drain does not fail: it retries forever, and a cluster upgrade or an autoscaler scale-down hangs indefinitely with no error explaining why.`,
              fix: `Set minAvailable below the replica count, or raise the replica count. With ${w.replicas} replicas, minAvailable of ${Math.max(1, w.replicas - 1)} still guarantees availability while permitting a drain.`,
            });
          }
        }

        if (pdbMaxUnavailable !== undefined) {
          lines.push(
            `  PDB ${pdb.name}   maxUnavailable ${String(pdb.maxUnavailable)} -> ${pdbMaxUnavailable} of ${w.replicas}`,
          );
          if (pdbMaxUnavailable === 0) {
            findings.push({
              id: "K8STIME_PDB_BLOCKS_DRAIN",
              severity: "critical",
              lens: "reliability",
              title: `${pdb.name} permits no disruption at all`,
              resource: pdb.name,
              detail:
                "maxUnavailable resolves to 0, so no pod may ever be evicted voluntarily. Node drains block forever and the cluster cannot be upgraded or scaled down while this is in place.",
              fix: "Set maxUnavailable to at least 1.",
            });
          }
        }
      }

      if (budgets.length === 0 && w.replicas > 1) {
        findings.push({
          id: "K8STIME_NO_PDB",
          severity: "low",
          lens: "reliability",
          title: `${id} has no PodDisruptionBudget`,
          resource: id,
          detail:
            "Without one, a node drain can evict every replica at once, since the eviction API has nothing telling it to stop. Rollouts are protected by maxUnavailable; drains and autoscaler scale-downs are not.",
          fix: `Add a PodDisruptionBudget with minAvailable of ${Math.max(1, w.replicas - 1)}.`,
        });
      }

      lines.push("");
    }

    // --- shutdown -----------------------------------------------------------

    lines.push(
      `  shutdown        SIGTERM, then SIGKILL after ${fmt(w.grace)}`,
      `                  preStop hook: ${w.hasPreStop ? "present" : "none"}`,
      "",
    );

    if (!w.hasPreStop) {
      findings.push({
        id: "K8STIME_NO_PRESTOP",
        severity: "medium",
        lens: "reliability",
        title: `${id} has no preStop hook, so it will drop in-flight requests`,
        resource: id,
        detail:
          "Removing a pod from the Service endpoints and sending it SIGTERM happen in parallel, not in order. Every kubelet and kube-proxy has to observe the endpoint removal, and until they do, traffic keeps arriving at a pod that has already begun shutting down. Those requests fail.",
        fix: 'Add a preStop hook that sleeps a few seconds before the process exits: lifecycle.preStop.exec.command: ["sleep", "5"]. The container keeps serving during the sleep, which is exactly the point.',
      });
    }

    if (w.grace < 30) {
      findings.push({
        id: "K8STIME_SHORT_GRACE",
        severity: "low",
        lens: "reliability",
        title: `${id} allows only ${fmt(w.grace)} to shut down`,
        resource: id,
        detail:
          "The grace period covers the preStop hook and the process draining together. If the hook sleeps for five seconds, the application has the remainder to finish in-flight work before SIGKILL takes it.",
        fix: "Raise terminationGracePeriodSeconds above the longest request the service serves, plus the preStop sleep.",
      });
    }
  }

  const critical = findings.filter((f) => f.severity === "critical").length;
  const high = findings.filter((f) => f.severity === "high").length;

  return {
    verdict: {
      ok: critical === 0 && high === 0,
      title:
        critical > 0
          ? "These settings will cause an outage"
          : high > 0
            ? "These settings will cause restarts"
            : `Timing checks out across ${workloads.length} workload${workloads.length === 1 ? "" : "s"}`,
      detail:
        critical > 0 || high > 0
          ? "The arithmetic is below. None of these produce an error at apply time, which is why they are usually found in production."
          : "Startup budget, rollout capacity, disruption budget and shutdown all resolve to sensible numbers. The figures are below so you can check them against how the application actually behaves.",
    },
    findings,
    formatted: lines.join("\n").trimEnd(),
    formattedLabel: "Timing",
    formattedNote:
      "Probe defaults are applied where a field is omitted: periodSeconds 10, timeoutSeconds 1, failureThreshold 3, initialDelaySeconds 0. maxSurge rounds up and maxUnavailable rounds down, which is Kubernetes' own behaviour and not symmetric.",
    formattedApply: false,
  };
};
