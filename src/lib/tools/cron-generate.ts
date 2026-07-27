// Building a cron expression from a form, rather than reading one.
//
// The reason this is a separate tool from the explainer and not a mode of it:
// the two are used at different moments. You explain an expression somebody
// else wrote, and you build one when you know what you want and cannot
// remember the field order. Both end at the same place, which is why the
// generated expression is fed straight back into the explainer.
//
// It deliberately cannot produce the day-of-month plus day-of-week
// combination, because cron ORs those and no form UI can make that legible.

export type CronFrequency =
  | "minutes"
  | "hours"
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly";

export interface CronSpec {
  frequency: CronFrequency;
  /** For "minutes" and "hours": the step. */
  every: number;
  hour: number;
  minute: number;
  /** 0 = Sunday. Used by "weekly". */
  weekdays: number[];
  /** Day of month, used by "monthly" and "yearly". */
  day: number;
  /** 1-12, used by "yearly". */
  month: number;
  /** Wrap the schedule in a Kubernetes CronJob manifest. */
  asCronJob: boolean;
  jobName: string;
  namespace: string;
  image: string;
  /** IANA zone for spec.timeZone, empty for the UTC default. */
  timeZone: string;
}

export const DEFAULT_CRON_SPEC: CronSpec = {
  frequency: "daily",
  every: 15,
  hour: 3,
  minute: 0,
  weekdays: [1, 2, 3, 4, 5],
  day: 1,
  month: 1,
  asCronJob: false,
  jobName: "nightly-job",
  namespace: "default",
  image: "alpine:3.21",
  timeZone: "",
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(Math.max(Math.floor(value), min), max) : min;

/** Collapse a sorted day list into ranges: 1,2,3,4,5 becomes 1-5. */
const compressDays = (days: number[]): string => {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 0) return "*";
  if (sorted.length === 7) return "*";

  const parts: string[] = [];
  let start = sorted[0]!;
  let previous = start;

  for (let i = 1; i <= sorted.length; i++) {
    const current = sorted[i];
    if (current !== undefined && current === previous + 1) {
      previous = current;
      continue;
    }
    parts.push(
      start === previous
        ? String(start)
        : previous === start + 1
          ? `${start},${previous}`
          : `${start}-${previous}`,
    );
    if (current === undefined) break;
    start = current;
    previous = current;
  }

  return parts.join(",");
};

/** The five-field expression on its own. */
export const buildCronExpression = (input: CronSpec): string => {
  const minute = clamp(input.minute, 0, 59);
  const hour = clamp(input.hour, 0, 23);
  const day = clamp(input.day, 1, 28);
  const month = clamp(input.month, 1, 12);

  switch (input.frequency) {
    case "minutes": {
      const step = clamp(input.every, 1, 59);
      return step === 1 ? "* * * * *" : `*/${step} * * * *`;
    }
    case "hours": {
      const step = clamp(input.every, 1, 23);
      return step === 1 ? `${minute} * * * *` : `${minute} */${step} * * *`;
    }
    case "weekly":
      return `${minute} ${hour} * * ${compressDays(input.weekdays)}`;
    case "monthly":
      return `${minute} ${hour} ${day} * *`;
    case "yearly":
      return `${minute} ${hour} ${day} ${month} *`;
    case "daily":
    default:
      return `${minute} ${hour} * * *`;
  }
};

const pad = (value: number) => String(value).padStart(2, "0");

/** One line of English, used as the comment above the expression. */
export const describeCronSpec = (input: CronSpec): string => {
  const minute = clamp(input.minute, 0, 59);
  const hour = clamp(input.hour, 0, 23);
  const at = `${pad(hour)}:${pad(minute)}`;

  switch (input.frequency) {
    case "minutes": {
      const step = clamp(input.every, 1, 59);
      return step === 1 ? "Every minute" : `Every ${step} minutes`;
    }
    case "hours": {
      const step = clamp(input.every, 1, 23);
      return step === 1
        ? `Every hour at minute ${minute}`
        : `Every ${step} hours, at minute ${minute}`;
    }
    case "weekly": {
      const days = [...new Set(input.weekdays)].sort((a, b) => a - b);
      if (days.length === 0) return `At ${at}, but no days are selected`;
      if (days.length === 7) return `At ${at} every day`;
      const names = days.map((d) => DAY_NAMES[d] ?? String(d));
      const label =
        names.length === 1
          ? names[0]!
          : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
      return `At ${at} on ${label}`;
    }
    case "monthly":
      return `At ${at} on day ${clamp(input.day, 1, 28)} of every month`;
    case "yearly":
      return `At ${at} on ${clamp(input.day, 1, 28)} ${MONTH_NAMES[clamp(input.month, 1, 12) - 1]}, once a year`;
    case "daily":
    default:
      return `At ${at} every day`;
  }
};

const slug = (value: string, fallback: string): string => {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned === "" ? fallback : cleaned.slice(0, 52);
};

/**
 * What the output panel shows: either the bare expression with its
 * explanation as a comment, or a complete CronJob manifest.
 */
export const generateCron = (input: CronSpec): string => {
  const expression = buildCronExpression(input);
  const description = describeCronSpec(input);

  if (!input.asCronJob) {
    return `# ${description}\n${expression}\n`;
  }

  const name = slug(input.jobName, "scheduled-job");
  const namespace = slug(input.namespace, "default");
  const zone = input.timeZone.trim();

  // Defaults chosen to match the Kubernetes generator on this site, so the two
  // do not disagree about what a reasonable CronJob looks like.
  return `# ${description}
apiVersion: batch/v1
kind: CronJob
metadata:
  name: ${name}
  namespace: ${namespace}
spec:
  schedule: "${expression}"${zone ? `\n  timeZone: "${zone}"` : ""}
  concurrencyPolicy: Forbid
  startingDeadlineSeconds: 300
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      backoffLimit: 3
      template:
        spec:
          restartPolicy: OnFailure
          automountServiceAccountToken: false
          securityContext:
            runAsNonRoot: true
            runAsUser: 10001
            seccompProfile:
              type: RuntimeDefault
          containers:
            - name: ${name}
              image: ${input.image.trim() || "alpine:3.21"}
              imagePullPolicy: IfNotPresent
              command: ["/bin/sh", "-c", "echo replace me"]
              resources:
                requests:
                  cpu: 100m
                  memory: 128Mi
                limits:
                  memory: 256Mi
              securityContext:
                allowPrivilegeEscalation: false
                readOnlyRootFilesystem: true
                capabilities:
                  drop: [ALL]
              volumeMounts:
                - name: tmp
                  mountPath: /tmp
          volumes:
            - name: tmp
              emptyDir: {}
`;
};

export const cronNotes = (input: CronSpec): string[] => {
  const notes: string[] = [];

  if (input.frequency === "weekly" && input.weekdays.length === 0) {
    notes.push(
      "No days are selected, so the day-of-week field falls back to *, which means every day. Pick at least one day or use the Daily frequency instead.",
    );
  }

  if (input.frequency === "minutes" && clamp(input.every, 1, 59) < 5) {
    notes.push(
      "Running this often as a Kubernetes CronJob means a new pod every few minutes, each with image pull, scheduling and teardown. Past a certain rate a long-running Deployment with an internal timer is cheaper and more reliable.",
    );
  }

  if (
    (input.frequency === "minutes" && 60 % clamp(input.every, 1, 59) !== 0) ||
    (input.frequency === "hours" && 24 % clamp(input.every, 1, 23) !== 0)
  ) {
    const unit = input.frequency === "minutes" ? "hour" : "day";
    notes.push(
      `A step that does not divide evenly into the ${unit} restarts at the top of each ${unit}, so the last interval is shorter than the rest. */7 minutes fires at :00, :07 ... :56, then :00 again four minutes later. If the gap has to be even, pick a divisor.`,
    );
  }

  if (input.frequency === "monthly" || input.frequency === "yearly") {
    notes.push(
      "Day of month is capped at 28 on purpose. Days 29 to 31 do not exist in every month, so a schedule using them silently skips months and nothing reports it.",
    );
  }

  if (input.minute === 0 && input.frequency !== "minutes") {
    notes.push(
      "Scheduled exactly on the hour, which is where everyone else schedules too. Shared infrastructure and cloud APIs see a spike at :00. Moving to an arbitrary minute costs nothing and spreads the load.",
    );
  }

  if (input.asCronJob && input.timeZone.trim() === "") {
    notes.push(
      "With no timeZone set, Kubernetes interprets this schedule in UTC. If the time of day matters to a person, set spec.timeZone to an IANA name such as Europe/London. It needs Kubernetes 1.27 or later.",
    );
  }

  if (input.asCronJob) {
    notes.push(
      "The container command is a placeholder. Everything else is filled in to match the defaults our Kubernetes YAML validator expects: non-root, read-only root filesystem, resource requests, and concurrencyPolicy: Forbid so a slow run never overlaps the next one.",
    );
  } else {
    notes.push(
      "This is a standard five-field expression, which works in cron, Kubernetes CronJob, and most schedulers. Quartz and Spring want a sixth leading field for seconds.",
    );
  }

  return notes;
};
