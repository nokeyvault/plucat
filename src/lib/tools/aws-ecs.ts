// One tool about ECS task definitions, which is where the most expensive
// misunderstanding in ECS lives: the EXECUTION role and the TASK role are two
// different things, and a task that cannot pull its image fails before the
// application is ever asked to run.
//
// The other claim carrying this module is the Fargate CPU and memory table.
// Only certain pairs are legal, the API rejects everything else, and the error
// names the value rather than the pairing.
//
// Environment variable values are never echoed. Names and lengths only, per
// the rule in README.md, because putting a secret in `environment` is the very
// mistake this tool exists to find.

import { type AnalysisResult, type Finding } from "./findings";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

/**
 * The legal Fargate pairings, as CPU units to the legal memory values in MiB.
 * Checked against the AWS Fargate task definition documentation on this date.
 * Everything outside these is rejected by RegisterTaskDefinition.
 *
 * Six of the seven rows are a range on a fixed step. **The 0.25 vCPU row is
 * not**, and modelling it as one was a bug: AWS documents exactly 512 MiB, 1 GB
 * and 2 GB there, with no 1.5 GB. A `{min: 512, max: 2048, step: 512}` model
 * accepts 1536, so the tool called a task definition legal that
 * RegisterTaskDefinition rejects.
 *
 * That is the worst direction for this check to be wrong in. A false finding
 * costs trust; a missing finding on a VALIDITY question costs the visitor the
 * deploy they came here to avoid. So the row carries explicit values, and any
 * future row that is not an arithmetic sequence can do the same.
 */
const FARGATE_CHECKED = "2026-08-17";
type FargateRow = { values: number[] } | { min: number; max: number; step: number };
const FARGATE_SIZES: Record<number, FargateRow> = {
  256: { values: [512, 1024, 2048] },
  512: { min: 1024, max: 4096, step: 1024 },
  1024: { min: 2048, max: 8192, step: 1024 },
  2048: { min: 4096, max: 16384, step: 1024 },
  4096: { min: 8192, max: 30720, step: 1024 },
  8192: { min: 16384, max: 61440, step: 4096 },
  16384: { min: 32768, max: 122880, step: 8192 },
};

/** Whether a memory value is legal for a row, and how to describe the row. */
const fargateAllows = (row: FargateRow, memory: number): boolean =>
  "values" in row
    ? row.values.includes(memory)
    : memory >= row.min && memory <= row.max && (memory - row.min) % row.step === 0;

const fargateRange = (row: FargateRow): string =>
  "values" in row
    ? `only ${row.values.join(", ")} MiB are legal`
    : `memory runs from ${row.min} to ${row.max} MiB in steps of ${row.step}`;

const fargateFix = (row: FargateRow): string =>
  "values" in row
    ? `Use ${row.values.join(", ")} MiB, or raise the CPU.`
    : `Use a value in that range on a ${row.step} MiB step, or raise the CPU.`;

/** Environment variable names whose value does not belong in a task definition. */
const SECRET_NAME = /(pass(word|wd)?|secret|token|api[-_]?key|credential|private[-_]?key|access[-_]?key)/i;

/** 256 as a number whether it arrived as 256, "256" or ".25 vCPU". */
const cpuUnits = (v: unknown): number | null => {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return null;
  const vcpu = /^([\d.]+)\s*vcpu$/i.exec(v.trim());
  if (vcpu !== null) return Math.round(Number(vcpu[1]) * 1024);
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
};

/** 512 whether it arrived as 512, "512" or "0.5GB". */
const memoryMib = (v: unknown): number | null => {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return null;
  const gb = /^([\d.]+)\s*gb$/i.exec(v.trim());
  if (gb !== null) return Math.round(Number(gb[1]) * 1024);
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : null;
};

interface Container {
  name?: string;
  image?: string;
  essential?: boolean;
  memory?: number;
  memoryReservation?: number;
  cpu?: number;
  privileged?: boolean;
  readonlyRootFilesystem?: boolean;
  stopTimeout?: number;
  links?: unknown[];
  environment?: { name?: string; value?: string }[];
  secrets?: unknown[];
  logConfiguration?: { logDriver?: string; options?: Record<string, string> };
  portMappings?: { containerPort?: number; hostPort?: number }[];
  healthCheck?: unknown;
}

export const analyzeTaskDefinition = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "analyze",
      "Paste a task definition, or the output of aws ecs describe-task-definition. Environment variable values are never shown or exported.",
    );
  }

  let doc: Obj;
  try {
    doc = JSON.parse(src) as Obj;
  } catch (e) {
    return {
      verdict: {
        ok: false,
        title: "Not valid JSON",
        detail: `${e instanceof Error ? e.message : String(e)}. A task definition is JSON.`,
      },
      findings: [],
    };
  }

  // describe-task-definition wraps it; register-task-definition takes it bare.
  const td = isObj(doc.taskDefinition) ? doc.taskDefinition : doc;
  const family = typeof td.family === "string" ? td.family : "the task definition";

  const containers = Array.isArray(td.containerDefinitions)
    ? (td.containerDefinitions as Container[]).filter((c): c is Container => isObj(c))
    : [];

  if (containers.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No container definitions found",
        detail:
          "Expected a containerDefinitions array. A task definition with no containers is rejected at registration.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  const requiresList = Array.isArray(td.requiresCompatibilities)
    ? (td.requiresCompatibilities as unknown[]).map(String)
    : [];
  const fargate = requiresList.includes("FARGATE");
  const networkMode = typeof td.networkMode === "string" ? td.networkMode : null;
  const cpu = cpuUnits(td.cpu);
  const memory = memoryMib(td.memory);

  rows.push(`Family        ${family}`);
  rows.push(`Launch type   ${requiresList.length === 0 ? "not stated" : requiresList.join(", ")}`);
  rows.push(`Network mode  ${networkMode ?? "not stated, which means bridge"}`);
  if (cpu !== null) rows.push(`Task CPU      ${cpu} units, ${(cpu / 1024).toFixed(2)} vCPU`);
  if (memory !== null) rows.push(`Task memory   ${memory} MiB`);
  rows.push(`Execution role ${typeof td.executionRoleArn === "string" ? td.executionRoleArn : "not set"}`);
  rows.push(`Task role      ${typeof td.taskRoleArn === "string" ? td.taskRoleArn : "not set"}`);

  // The two roles, which is the misunderstanding this tool exists for.
  if (td.executionRoleArn === undefined) {
    add({
      id: "AWS_ECS_NO_EXECUTION_ROLE",
      severity: "high",
      lens: "reliability",
      title: "No execution role, so the agent cannot pull the image or write logs",
      resource: family,
      detail:
        "The execution role belongs to the ECS agent, not to your application. Without it the task fails before any container starts, with a CannotPullContainerError that reads like a registry or network problem.",
      fix: "Set executionRoleArn to a role with AmazonECSTaskExecutionRolePolicy. It is separate from taskRoleArn, which is what the application itself uses.",
    });
  }

  if (td.taskRoleArn === undefined) {
    add({
      id: "AWS_ECS_NO_TASK_ROLE",
      severity: "info",
      lens: "security",
      title: "No task role, so the application has no AWS identity of its own",
      resource: family,
      detail:
        "If the container calls AWS, it will fall back to whatever credentials it can find, which on EC2 is the instance role shared with every other task on that host. On Fargate it simply has none.",
      fix: "Set taskRoleArn to a role scoped to what this application does. It is not the execution role, and giving the execution role the application's permissions is the usual shortcut that goes wrong.",
    });
  }

  if (
    typeof td.executionRoleArn === "string" &&
    typeof td.taskRoleArn === "string" &&
    td.executionRoleArn === td.taskRoleArn
  ) {
    add({
      id: "AWS_ECS_ROLES_ARE_THE_SAME",
      severity: "medium",
      lens: "security",
      title: "The execution role and the task role are the same role",
      resource: family,
      detail:
        "It works, and it means the ECS agent holds every permission the application has, and the application holds every permission the agent has, including reading the secrets referenced in this definition.",
      fix: "Split them. The execution role needs ECR pull, CloudWatch Logs and any secret this definition references. The task role needs whatever the application calls.",
    });
  }

  // Fargate's sizing table.
  if (fargate) {
    if (networkMode !== "awsvpc") {
      add({
        id: "AWS_ECS_FARGATE_NEEDS_AWSVPC",
        severity: "high",
        lens: "validity",
        title: `Fargate requires networkMode awsvpc, not ${networkMode ?? "the bridge default"}`,
        resource: family,
        detail: "RegisterTaskDefinition rejects anything else for a Fargate task.",
        fix: 'Set "networkMode": "awsvpc". Each task then gets its own network interface and its own private address.',
      });
    }

    if (cpu === null || memory === null) {
      add({
        id: "AWS_ECS_FARGATE_NO_TASK_SIZE",
        severity: "high",
        lens: "validity",
        title: "Fargate needs task-level cpu and memory",
        resource: family,
        detail:
          "On EC2 these are optional and the container-level values are used. On Fargate they are required, because the task size is what is provisioned.",
        fix: "Set cpu and memory at the task level, using one of the legal pairings.",
      });
    } else {
      const size = FARGATE_SIZES[cpu];
      if (size === undefined) {
        add({
          id: "AWS_ECS_FARGATE_CPU_NOT_ALLOWED",
          severity: "high",
          lens: "validity",
          title: `${cpu} CPU units is not a Fargate task size`,
          resource: family,
          detail: `Fargate takes ${Object.keys(FARGATE_SIZES).join(", ")} and nothing between them.`,
          fix: `Use the next size up. Checked against the AWS documentation on ${FARGATE_CHECKED}.`,
        });
      } else if (!fargateAllows(size, memory)) {
        add({
          id: "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED",
          severity: "high",
          lens: "validity",
          title: `${memory} MiB is not a legal memory for ${cpu} CPU units`,
          resource: family,
          detail: `At ${cpu} units, ${fargateRange(size)}. The API rejects the registration with an error naming the memory value rather than the pairing, so it reads as though the number itself were wrong.`,
          fix: `${fargateFix(size)} Checked against the AWS documentation on ${FARGATE_CHECKED}.`,
        });
      }
    }
  }

  if (networkMode === "awsvpc") {
    const withLinks = containers.filter((c) => Array.isArray(c.links) && c.links.length > 0);
    if (withLinks.length > 0) {
      add({
        id: "AWS_ECS_LINKS_IN_AWSVPC",
        severity: "high",
        lens: "validity",
        title: "links are not supported with networkMode awsvpc",
        resource: withLinks.map((c) => c.name ?? "a container").join(", "),
        detail:
          "Every container in an awsvpc task shares one network interface, so they already reach each other on localhost. The registration is rejected rather than the links being ignored.",
        fix: "Remove links and use localhost with the container port.",
      });
    }
  }

  // Essential containers.
  const essential = containers.filter((c) => c.essential === true);
  if (essential.length === 0) {
    add({
      id: "AWS_ECS_NO_ESSENTIAL_CONTAINER",
      severity: "high",
      lens: "validity",
      title: "No container is marked essential",
      resource: family,
      detail:
        "Every task needs at least one. Without it the registration is rejected, and with the wrong one the task stays alive after the container that matters has died.",
      fix: 'Set "essential": true on the container whose exit should stop the task.',
    });
  }

  // Container memory against the task's.
  let containerMemorySum = 0;
  for (const c of containers) {
    const name = c.name ?? "a container";
    containerMemorySum += typeof c.memory === "number" ? c.memory : 0;

    rows.push(
      `  ${name}: ${c.image ?? "no image"}${c.essential === true ? ", essential" : ""}${
        typeof c.memory === "number" ? `, ${c.memory} MiB hard limit` : ""
      }`,
    );

    if (typeof c.image === "string" && (c.image.endsWith(":latest") || !c.image.includes(":"))) {
      add({
        id: "AWS_ECS_MUTABLE_IMAGE_TAG",
        severity: "medium",
        lens: "reliability",
        title: `${name} uses a tag that moves`,
        resource: name,
        detail:
          "Two tasks in the same service can end up running different code, because each pulls when it starts. A rollback to the previous task definition also rolls back to the same moving tag, so it changes nothing.",
        fix: "Pin an immutable tag or a digest. Enabling tag immutability on the ECR repository makes this impossible to get wrong.",
      });
    }

    if (typeof c.memory === "number" && c.memoryReservation === undefined) {
      add({
        id: "AWS_ECS_HARD_LIMIT_ONLY",
        severity: "info",
        lens: "reliability",
        title: `${name} has a hard memory limit and no reservation`,
        resource: name,
        detail:
          "memory is a hard limit: the container is killed the moment it crosses it, with an OOM that appears as an exit code rather than an ECS event. memoryReservation is the soft limit used for placement, and having only the hard one makes placement pessimistic on EC2.",
        fix: "Set memoryReservation to the expected usage and memory to the ceiling you can tolerate.",
      });
    }

    if (c.privileged === true && fargate) {
      add({
        id: "AWS_ECS_PRIVILEGED_ON_FARGATE",
        severity: "high",
        lens: "validity",
        title: `${name} is privileged, which Fargate does not support`,
        resource: name,
        detail: "The registration is rejected. There is no host to be privileged on.",
        fix: "Remove privileged. If the container genuinely needs it, this is an EC2 launch type task.",
      });
    }

    if (c.readonlyRootFilesystem !== true) {
      add({
        id: "AWS_ECS_WRITABLE_ROOT_FILESYSTEM",
        severity: "low",
        lens: "security",
        title: `${name} can write anywhere in its filesystem`,
        resource: name,
        detail:
          "A read-only root filesystem turns a remote code execution into a much smaller problem, because nothing can be dropped on disk and run.",
        fix: 'Set "readonlyRootFilesystem": true and mount a tmpfs or a volume for the paths that genuinely need writing.',
      });
    }

    // Secrets in the wrong field.
    const env = Array.isArray(c.environment) ? c.environment : [];
    const suspicious = env
      .map((e) => (typeof e?.name === "string" ? e.name : ""))
      .filter((n) => n !== "" && SECRET_NAME.test(n));
    if (suspicious.length > 0) {
      add({
        id: "AWS_ECS_SECRET_IN_ENVIRONMENT",
        severity: "high",
        lens: "security",
        title: `${suspicious.join(", ")} looks like a secret in ${name}'s environment`,
        resource: name,
        detail:
          "The environment array is returned in full by ecs:DescribeTaskDefinition, which every read-only role has, and it is stored in every revision of the definition forever. The values are not shown here and are not in the export.",
        fix: "Move it to the secrets array with a valueFrom pointing at Secrets Manager or Parameter Store, and give the EXECUTION role permission to read it, not the task role.",
      });
    }
    if (env.length > 0) {
      rows.push(
        `    env: ${env
          .map((e) => `${e?.name ?? "?"} (${String(e?.value ?? "").length} chars, not shown)`)
          .join(", ")}`,
      );
    }

    // Logging.
    const driver = c.logConfiguration?.logDriver;
    if (driver === undefined) {
      add({
        id: "AWS_ECS_NO_LOG_CONFIGURATION",
        severity: "high",
        lens: "reliability",
        title: `${name} has no log configuration, so its output is discarded`,
        resource: name,
        detail:
          "On Fargate there is no host to read logs from afterwards. A task that starts and stops leaves nothing behind at all, and the only evidence of why is a stopped reason.",
        fix: 'Add a logConfiguration with the awslogs driver. The EXECUTION role needs logs:CreateLogStream and logs:PutLogEvents for it.',
      });
    } else if (driver === "awslogs") {
      const mode = c.logConfiguration?.options?.["mode"];
      if (mode !== "non-blocking") {
        add({
          id: "AWS_ECS_AWSLOGS_BLOCKING",
          severity: "medium",
          lens: "reliability",
          title: `${name} blocks on log writes if CloudWatch is slow`,
          resource: name,
          detail:
            "The awslogs driver is blocking by default, so a CloudWatch Logs throttle or outage stops the application writing to stdout, which for most frameworks stops the application. A logging problem becomes an availability problem.",
          fix: 'Set "mode": "non-blocking" with a max-buffer-size in the log options. Logs are dropped under pressure instead of the application stopping, which is the trade you want.',
        });
      }
    }

    if (typeof c.stopTimeout === "number" && c.stopTimeout > 120 && fargate) {
      add({
        id: "AWS_ECS_STOP_TIMEOUT_OVER_FARGATE_MAX",
        severity: "medium",
        lens: "validity",
        title: `${name} has a stopTimeout of ${c.stopTimeout}, over the Fargate maximum of 120`,
        resource: name,
        detail: "Fargate caps it at 120 seconds and the registration is rejected.",
        fix: "Use 120 or less, and make the shutdown fit in it.",
      });
    } else if (c.stopTimeout === undefined) {
      add({
        id: "AWS_ECS_DEFAULT_STOP_TIMEOUT",
        severity: "info",
        lens: "reliability",
        title: `${name} gets 30 seconds between SIGTERM and SIGKILL`,
        resource: name,
        detail:
          "That is the default. A container that does not handle SIGTERM is killed outright, dropping whatever it was serving, and a deployment does this to every task in turn.",
        fix: "Handle SIGTERM and drain, and raise stopTimeout if draining takes longer. On Fargate the ceiling is 120 seconds.",
      });
    }

    // Port mappings under awsvpc.
    for (const p of c.portMappings ?? []) {
      if (
        networkMode === "awsvpc" &&
        typeof p?.hostPort === "number" &&
        typeof p?.containerPort === "number" &&
        p.hostPort !== p.containerPort
      ) {
        add({
          id: "AWS_ECS_HOST_PORT_MISMATCH",
          severity: "high",
          lens: "validity",
          title: `${name} maps host port ${p.hostPort} to container port ${p.containerPort}`,
          resource: name,
          detail:
            "With awsvpc there is no host to remap through, so hostPort must equal containerPort or be omitted. The registration is rejected.",
          fix: "Remove hostPort. It is only meaningful in bridge mode.",
        });
      }
    }
  }

  if (memory !== null && containerMemorySum > memory) {
    add({
      id: "AWS_ECS_CONTAINER_MEMORY_OVER_TASK",
      severity: "high",
      lens: "validity",
      title: `Container hard limits total ${containerMemorySum} MiB, above the task's ${memory}`,
      resource: family,
      detail:
        "The sum of the container-level memory values cannot exceed the task memory, and the registration is rejected.",
      fix: `Reduce the container limits, or raise the task memory to at least ${containerMemorySum} MiB using a legal pairing.`,
    });
  }

  const high = findings.filter((f) => f.severity === "high" || f.severity === "critical").length;
  return {
    verdict: {
      ok: high === 0,
      title: `${family}: ${containers.length} container${containers.length === 1 ? "" : "s"}`,
      detail:
        "Environment variable values are reported by length only and never appear in the output or the export.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Task definition",
  };
};
