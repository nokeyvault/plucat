// CronJob generator.
//
// The combined YAML generator can already emit a CronJob. This page exists
// because a CronJob has a set of failure modes nothing else in Kubernetes
// has, and they do not fit in a shared form:
//
//  - Without spec.timeZone the schedule runs in UTC, not in the timezone of
//    whoever wrote it. This is the single most common reason a job runs at
//    the wrong hour.
//  - With startingDeadlineSeconds unset, the controller counts every missed
//    schedule since the last successful one, and if that count passes 100 it
//    stops scheduling the CronJob entirely. It logs one line and gives up.
//    A cluster outage over a weekend is enough to trip it on a per-minute job.
//  - concurrencyPolicy defaults to Allow, so a job that runs longer than its
//    interval piles up rather than queues.
//  - The name has a 52 character limit, not 63, because the controller
//    appends a timestamp to build each Job name.
//
// Each is checked or defaulted here, and named in the notes beside the output.

import { analyzeCron } from "./cron";
import {
  readBool,
  readList,
  readNumber,
  readText,
  yamlScalar,
  type SpecSection,
} from "./spec-form";

export interface CronJobSpec {
  name: string;
  namespace: string;
  schedule: string;
  timeZone: string;
  image: string;
  command: string[];
  concurrencyPolicy: string;
  startingDeadlineSeconds: number;
  suspend: boolean;
  successfulJobsHistoryLimit: number;
  failedJobsHistoryLimit: number;
  backoffLimit: number;
  activeDeadlineSeconds: number;
  ttlSecondsAfterFinished: number;
  restartPolicy: string;
  cpuRequest: string;
  memoryRequest: string;
  cpuLimit: string;
  memoryLimit: string;
  serviceAccountName: string;
  harden: boolean;
}

/**
 * A CronJob name is limited to 52 characters, where most objects get 63.
 * The controller builds each Job name as `<cronjob>-<unix-minute>`, which
 * adds up to 11 characters, and a Job name over 63 is rejected. The CronJob
 * itself applies cleanly and then never successfully creates a Job.
 */
export const CRONJOB_NAME_LIMIT = 52;

/**
 * The controller gives up after this many missed schedules when
 * startingDeadlineSeconds is unset. Hardcoded upstream, not configurable.
 */
export const MISSED_SCHEDULE_LIMIT = 100;

export const CRONJOB_SECTIONS: SpecSection[] = [
  {
    legend: "Job",
    fields: [
      { name: "name", label: "Name", value: "nightly-report", hint: "52 characters at most, not the usual 63." },
      { name: "namespace", label: "Namespace", value: "default" },
      {
        name: "image",
        label: "Image",
        value: "busybox:1.36",
        wide: true,
        hint: "Pin a tag. A CronJob that pulls :latest can run a different build every night.",
      },
      {
        name: "command",
        label: "Command",
        type: "textarea",
        rows: 2,
        value: "/bin/sh\n-c\necho hello",
        hint: "One argument per line. This becomes command, replacing the image's ENTRYPOINT.",
      },
      { name: "serviceAccountName", label: "ServiceAccount", placeholder: "default" },
    ],
  },
  {
    legend: "Schedule",
    hint: "Five fields, and the day-of-month and day-of-week columns are ORed together when both are set.",
    fields: [
      { name: "schedule", label: "Cron expression", value: "0 3 * * *" },
      {
        name: "timeZone",
        label: "Time zone",
        placeholder: "Etc/UTC",
        hint: "Leave empty and the schedule runs in UTC, whatever your cluster's location.",
      },
      {
        name: "concurrencyPolicy",
        label: "If the previous run is still going",
        type: "select",
        value: "Forbid",
        options: [
          { value: "Allow", label: "Allow: start anyway (the default)" },
          { value: "Forbid", label: "Forbid: skip this run" },
          { value: "Replace", label: "Replace: kill the old one" },
        ],
      },
      {
        name: "startingDeadlineSeconds",
        label: "Starting deadline (seconds)",
        type: "number",
        min: 0,
        value: 300,
        hint: "How late a run may start. Leave at 0 to omit, which enables the 100 missed schedules trap.",
      },
      { name: "suspend", label: "Suspend (created but not scheduled)", type: "checkbox" },
    ],
  },
  {
    legend: "Retries and cleanup",
    fields: [
      {
        name: "restartPolicy",
        label: "Restart policy",
        type: "select",
        value: "OnFailure",
        options: ["OnFailure", "Never"],
        hint: "Always is rejected on a Job. Those are the only two choices.",
      },
      { name: "backoffLimit", label: "Backoff limit", type: "number", min: 0, value: 3 },
      {
        name: "activeDeadlineSeconds",
        label: "Active deadline (seconds)",
        type: "number",
        min: 0,
        value: 3600,
        hint: "Hard timeout for the whole job. 0 omits it, and a hung job then runs forever.",
      },
      {
        name: "ttlSecondsAfterFinished",
        label: "Delete finished jobs after (seconds)",
        type: "number",
        min: 0,
        value: 86400,
      },
      { name: "successfulJobsHistoryLimit", label: "Keep successful jobs", type: "number", min: 0, value: 3 },
      { name: "failedJobsHistoryLimit", label: "Keep failed jobs", type: "number", min: 0, value: 1 },
    ],
  },
  {
    legend: "Resources",
    fields: [
      { name: "cpuRequest", label: "CPU request", value: "50m" },
      { name: "memoryRequest", label: "Memory request", value: "64Mi" },
      { name: "cpuLimit", label: "CPU limit", value: "500m" },
      { name: "memoryLimit", label: "Memory limit", value: "256Mi" },
      { name: "harden", label: "Hardened security context", type: "checkbox", checked: true },
    ],
  },
];

export const readCronJobSpec = (data: FormData): CronJobSpec => ({
  name: readText(data, "name", "job"),
  namespace: readText(data, "namespace", "default"),
  schedule: readText(data, "schedule", "0 3 * * *"),
  timeZone: readText(data, "timeZone"),
  image: readText(data, "image", "busybox:1.36"),
  command: readList(data, "command"),
  concurrencyPolicy: readText(data, "concurrencyPolicy", "Forbid"),
  startingDeadlineSeconds: readNumber(data, "startingDeadlineSeconds", 0),
  suspend: readBool(data, "suspend"),
  successfulJobsHistoryLimit: readNumber(data, "successfulJobsHistoryLimit", 3),
  failedJobsHistoryLimit: readNumber(data, "failedJobsHistoryLimit", 1),
  backoffLimit: readNumber(data, "backoffLimit", 3),
  activeDeadlineSeconds: readNumber(data, "activeDeadlineSeconds", 0),
  ttlSecondsAfterFinished: readNumber(data, "ttlSecondsAfterFinished", 0),
  restartPolicy: readText(data, "restartPolicy", "OnFailure"),
  cpuRequest: readText(data, "cpuRequest", "50m"),
  memoryRequest: readText(data, "memoryRequest", "64Mi"),
  cpuLimit: readText(data, "cpuLimit", "500m"),
  memoryLimit: readText(data, "memoryLimit", "256Mi"),
  serviceAccountName: readText(data, "serviceAccountName"),
  harden: readBool(data, "harden"),
});

export const generateCronJob = (spec: CronJobSpec): string => {
  const out: string[] = [];
  const p = (line: string) => out.push(line);

  p("apiVersion: batch/v1");
  p("kind: CronJob");
  p("metadata:");
  p(`  name: ${yamlScalar(spec.name)}`);
  p(`  namespace: ${yamlScalar(spec.namespace)}`);
  p("spec:");
  p(`  schedule: ${yamlScalar(spec.schedule)}`);
  if (spec.timeZone !== "") p(`  timeZone: ${yamlScalar(spec.timeZone)}`);
  p(`  concurrencyPolicy: ${yamlScalar(spec.concurrencyPolicy)}`);
  if (spec.startingDeadlineSeconds > 0) {
    p(`  startingDeadlineSeconds: ${spec.startingDeadlineSeconds}`);
  }
  if (spec.suspend) p("  suspend: true");
  p(`  successfulJobsHistoryLimit: ${spec.successfulJobsHistoryLimit}`);
  p(`  failedJobsHistoryLimit: ${spec.failedJobsHistoryLimit}`);
  p("  jobTemplate:");
  p("    spec:");
  p(`      backoffLimit: ${spec.backoffLimit}`);
  if (spec.activeDeadlineSeconds > 0) {
    p(`      activeDeadlineSeconds: ${spec.activeDeadlineSeconds}`);
  }
  if (spec.ttlSecondsAfterFinished > 0) {
    p(`      ttlSecondsAfterFinished: ${spec.ttlSecondsAfterFinished}`);
  }
  p("      template:");
  p("        metadata:");
  p("          labels:");
  p(`            app.kubernetes.io/name: ${yamlScalar(spec.name)}`);
  p("        spec:");
  p(`          restartPolicy: ${yamlScalar(spec.restartPolicy)}`);
  if (spec.serviceAccountName !== "") {
    p(`          serviceAccountName: ${yamlScalar(spec.serviceAccountName)}`);
  }
  if (spec.harden) {
    p("          securityContext:");
    p("            runAsNonRoot: true");
    p("            runAsUser: 1000");
    p("            seccompProfile:");
    p("              type: RuntimeDefault");
  }
  p("          containers:");
  p(`            - name: ${yamlScalar(spec.name)}`);
  p(`              image: ${yamlScalar(spec.image)}`);
  if (spec.command.length > 0) {
    p("              command:");
    spec.command.forEach((arg) => p(`                - ${yamlScalar(arg)}`));
  }
  p("              resources:");
  p("                requests:");
  p(`                  cpu: ${yamlScalar(spec.cpuRequest)}`);
  p(`                  memory: ${yamlScalar(spec.memoryRequest)}`);
  p("                limits:");
  p(`                  cpu: ${yamlScalar(spec.cpuLimit)}`);
  p(`                  memory: ${yamlScalar(spec.memoryLimit)}`);
  if (spec.harden) {
    p("              securityContext:");
    p("                allowPrivilegeEscalation: false");
    p("                readOnlyRootFilesystem: true");
    p("                capabilities:");
    p('                  drop: ["ALL"]');
    // Same reasoning as the main generator: a read-only root filesystem
    // without a writable /tmp kills most images on their first temp file.
    p("              volumeMounts:");
    p("                - name: tmp");
    p("                  mountPath: /tmp");
  }
  if (spec.harden) {
    p("          volumes:");
    p("            - name: tmp");
    p("              emptyDir: {}");
  }

  return `${out.join("\n")}\n`;
};

export const cronJobNotes = (spec: CronJobSpec): string[] => {
  const notes: string[] = [];

  if (spec.name.length > CRONJOB_NAME_LIMIT) {
    notes.push(
      `The name is ${spec.name.length} characters and the limit for a CronJob is ${CRONJOB_NAME_LIMIT}, not the usual 63. The controller builds each Job name by appending a timestamp, and a Job name over 63 characters is rejected. The CronJob applies cleanly and then never successfully creates a Job.`,
    );
  }

  if (spec.timeZone === "") {
    notes.push(
      "No timeZone is set, so this runs in UTC. That is what the controller uses regardless of where the cluster or you are, and it is the most common reason a job appears to run at the wrong hour. Set a name from the IANA database, such as Europe/London, to pin it.",
    );
  } else {
    notes.push(
      `spec.timeZone is honoured from Kubernetes 1.27. On an older cluster the field is silently dropped and the schedule runs in UTC, so check the version before relying on ${spec.timeZone}.`,
    );
  }

  if (spec.startingDeadlineSeconds === 0) {
    notes.push(
      `startingDeadlineSeconds is not set. When it is absent, the controller counts every missed schedule since the last successful run, and once that count passes ${MISSED_SCHEDULE_LIMIT} it stops scheduling this CronJob permanently. It logs one line about being unable to determine whether a job needs starting, and nothing else reports it. A weekend of downtime is enough on a frequent schedule. Setting a deadline caps how far back it counts.`,
    );
  } else if (spec.startingDeadlineSeconds < 10) {
    notes.push(
      `A starting deadline of ${spec.startingDeadlineSeconds} seconds is very tight. The controller checks on a roughly 10 second cycle, so a deadline shorter than that can cause runs to be skipped as late before they are ever attempted.`,
    );
  }

  if (spec.concurrencyPolicy === "Allow") {
    notes.push(
      "concurrencyPolicy is Allow, which is the default and means a new run starts even if the previous one is still going. For anything that can take longer than its interval this stacks up, and the usual result is a database under load from six copies of the same report query.",
    );
  }

  if (spec.restartPolicy === "OnFailure") {
    notes.push(
      "With restartPolicy: OnFailure the container is restarted inside the same pod, and backoffLimit counts those restarts. With Never a new pod is created each time and the failed ones stay around, which is better for reading logs after the fact and worse for clutter.",
    );
  }

  if (spec.activeDeadlineSeconds === 0) {
    notes.push(
      "No activeDeadlineSeconds, so a job that hangs rather than fails runs indefinitely. backoffLimit does not help here: it counts failures, and a hung job has not failed. This is what turns a stuck job into a permanently held Forbid lock.",
    );
  }

  if (spec.ttlSecondsAfterFinished === 0) {
    notes.push(
      "Finished Jobs are kept until the history limits push them out. On a frequent schedule that is a lot of Job and Pod objects in etcd. ttlSecondsAfterFinished deletes them on a timer instead.",
    );
  }

  // The schedule itself gets the full cron treatment from the existing parser
  // rather than a second, weaker implementation here.
  const cron = analyzeCron(spec.schedule);
  if (!cron.verdict.ok) {
    notes.push(`The schedule does not parse: ${cron.verdict.detail}`);
  } else {
    notes.push(`Schedule: ${cron.verdict.detail}`);
    for (const finding of cron.findings.slice(0, 2)) {
      notes.push(`${finding.title}. ${finding.detail}`);
    }
  }

  return notes;
};
