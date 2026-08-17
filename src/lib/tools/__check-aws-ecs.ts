// Harness for aws-ecs.ts.
//
// The Fargate sizing table is asserted at each tier's boundaries rather than
// in the middle, because the whole value of the check is knowing that 256 CPU
// with 4096 MiB is rejected while 512 with 4096 is not. Every assertion about
// the environment array includes a leak check on a fragment of the value, since
// an excerpt leaks the front of a secret and passes a whole-string check.

import { analyzeTaskDefinition } from "./aws-ecs";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];

const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);

const surface = (r: AnalysisResult): string =>
  [
    r.verdict.title,
    r.verdict.detail,
    r.verdict.excerpt ?? "",
    r.formatted ?? "",
    r.formattedLabel ?? "",
    r.formattedNote ?? "",
    ...r.findings.flatMap((f) => [f.title, f.resource, f.detail, f.fix, f.evidence ?? ""]),
  ].join("\n");

/** A clean Fargate definition, so every check below changes exactly one thing. */
const container = (extra: Record<string, unknown> = {}) => ({
  name: "app",
  image: "111122223333.dkr.ecr.eu-west-1.amazonaws.com/app:1.4.2",
  essential: true,
  readonlyRootFilesystem: true,
  stopTimeout: 60,
  logConfiguration: {
    logDriver: "awslogs",
    options: { "awslogs-group": "/ecs/app", mode: "non-blocking", "max-buffer-size": "25m" },
  },
  ...extra,
});

const td = (extra: Record<string, unknown> = {}, containers = [container()]) =>
  analyzeTaskDefinition(
    JSON.stringify({
      family: "app",
      requiresCompatibilities: ["FARGATE"],
      networkMode: "awsvpc",
      cpu: "512",
      memory: "1024",
      executionRoleArn: "arn:aws:iam::111122223333:role/ecsTaskExecutionRole",
      taskRoleArn: "arn:aws:iam::111122223333:role/appTaskRole",
      containerDefinitions: containers,
      ...extra,
    }),
  );

ok("empty input is not an error", analyzeTaskDefinition("").findings.length === 0);
ok("bad JSON is reported", analyzeTaskDefinition("{oops").verdict.title === "Not valid JSON");
ok(
  "no containers is reported",
  analyzeTaskDefinition('{"family":"app"}').verdict.title === "No container definitions found",
);
// describe-task-definition wraps it, register-task-definition does not.
ok(
  "the wrapped shape is unwrapped",
  analyzeTaskDefinition(
    JSON.stringify({ taskDefinition: { family: "wrapped", containerDefinitions: [container()] } }),
  ).verdict.title.startsWith("wrapped"),
);

// A clean definition should raise nothing above low.
{
  const r = td();
  ok("a clean definition is ok", r.verdict.ok);
  ok(
    "and raises nothing above low",
    r.findings.every((f) => f.severity === "info" || f.severity === "low"),
  );
}

// The two roles.
fires("no execution role", td({ executionRoleArn: undefined }), "AWS_ECS_NO_EXECUTION_ROLE");
silent("an execution role", td(), "AWS_ECS_NO_EXECUTION_ROLE");
fires("no task role", td({ taskRoleArn: undefined }), "AWS_ECS_NO_TASK_ROLE");
silent("a task role", td(), "AWS_ECS_NO_TASK_ROLE");
ok(
  "the execution role finding explains it is the agent's, not the application's",
  (find(td({ executionRoleArn: undefined }), "AWS_ECS_NO_EXECUTION_ROLE")?.detail ?? "").includes(
    "ECS agent",
  ),
);
fires(
  "the same ARN for both",
  td({
    executionRoleArn: "arn:aws:iam::111122223333:role/shared",
    taskRoleArn: "arn:aws:iam::111122223333:role/shared",
  }),
  "AWS_ECS_ROLES_ARE_THE_SAME",
);
silent("two different ARNs", td(), "AWS_ECS_ROLES_ARE_THE_SAME");

// The Fargate sizing table, tier by tier.
const sized = (cpu: number, memory: number) => td({ cpu: String(cpu), memory: String(memory) });
const legal = (cpu: number, memory: number) =>
  silent(`${cpu} CPU with ${memory} MiB`, sized(cpu, memory), "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED");
const illegal = (cpu: number, memory: number) =>
  fires(`${cpu} CPU with ${memory} MiB`, sized(cpu, memory), "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED");

legal(256, 512);
legal(256, 1024);
legal(256, 2048);
// 1536 is the whole reason this row carries explicit values rather than a step.
// AWS documents 512 MiB, 1 GB and 2 GB at 0.25 vCPU and nothing between, so the
// row is NOT an arithmetic sequence. Modelled as {min: 512, step: 512} the tool
// called 1536 legal and RegisterTaskDefinition rejected it, which is a validity
// check failing in the direction that costs the visitor a deploy.
//
// The three assertions above all passed the whole time it was wrong. They were
// picked from the documented values, and the bug lived in the gap BETWEEN two
// of them, which is the case nobody thought to write down.
illegal(256, 1536);
illegal(256, 4096); // the next tier's territory
illegal(256, 256); // below the floor
illegal(256, 768); // between two legal values
legal(512, 1024);
legal(512, 4096);
illegal(512, 512); // legal at 256, not at 512
illegal(512, 5120); // above the ceiling
legal(1024, 2048);
legal(1024, 8192);
illegal(1024, 1024);
legal(2048, 16384);
illegal(2048, 17408);
legal(4096, 30720);
illegal(4096, 31744);
// 8192 steps in 4 GiB, so 20480 is legal and 17408 is not.
legal(8192, 16384);
legal(8192, 20480);
illegal(8192, 17408);
// 16384 steps in 8 GiB.
legal(16384, 32768);
legal(16384, 40960);
illegal(16384, 36864);

fires("a CPU value with no tier", sized(768, 2048), "AWS_ECS_FARGATE_CPU_NOT_ALLOWED");
silent("a CPU value with one", sized(1024, 2048), "AWS_ECS_FARGATE_CPU_NOT_ALLOWED");
ok(
  "the memory finding names the step",
  (find(sized(8192, 17408), "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED")?.detail ?? "").includes(
    "steps of 4096",
  ),
);
ok(
  "and the table is dated",
  (find(sized(8192, 17408), "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED")?.fix ?? "").includes("2026-08-17"),
);

// The same numbers written the way a console shows them. Asserted on the
// panel rather than on silence, because a value that fails to parse also
// produces no sizing finding and would pass a silence check.
{
  const r = td({ cpu: ".5 vCPU", memory: "1GB" });
  ok('".5 vCPU" is read as 512 units', (r.formatted ?? "").includes("512 units"));
  ok('"1GB" is read as 1024 MiB', (r.formatted ?? "").includes("1024 MiB"));
  silent("and the pairing is legal", r, "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED");
  silent("and the size is not reported as missing", r, "AWS_ECS_FARGATE_NO_TASK_SIZE");
}
{
  const r = td({ cpu: 512, memory: 1024 });
  ok("plain numbers work too", (r.formatted ?? "").includes("512 units"));
  silent("and are a legal pairing", r, "AWS_ECS_FARGATE_MEMORY_NOT_ALLOWED");
}

// None of the Fargate table applies to an EC2 task.
silent(
  "an EC2 task with an odd size",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge", cpu: "300", memory: "700" }),
  "AWS_ECS_FARGATE_CPU_NOT_ALLOWED",
);
fires("a Fargate task in bridge mode", td({ networkMode: "bridge" }), "AWS_ECS_FARGATE_NEEDS_AWSVPC");
silent(
  "an EC2 task in bridge mode",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge" }),
  "AWS_ECS_FARGATE_NEEDS_AWSVPC",
);
fires(
  "a Fargate task with no size",
  td({ cpu: undefined, memory: undefined }),
  "AWS_ECS_FARGATE_NO_TASK_SIZE",
);
silent(
  "an EC2 task with no size",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge", cpu: undefined, memory: undefined }),
  "AWS_ECS_FARGATE_NO_TASK_SIZE",
);

// awsvpc specifics.
fires(
  "links under awsvpc",
  td({}, [container({ links: ["db"] })]),
  "AWS_ECS_LINKS_IN_AWSVPC",
);
silent(
  "links under bridge",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge" }, [container({ links: ["db"] })]),
  "AWS_ECS_LINKS_IN_AWSVPC",
);
silent("no links", td(), "AWS_ECS_LINKS_IN_AWSVPC");
// An empty links array is the field being present and unused, not links.
silent(
  "an empty links array",
  td({}, [container({ links: [] })]),
  "AWS_ECS_LINKS_IN_AWSVPC",
);
fires(
  "a remapped host port under awsvpc",
  td({}, [container({ portMappings: [{ containerPort: 8080, hostPort: 80 }] })]),
  "AWS_ECS_HOST_PORT_MISMATCH",
);
silent(
  "a matching host port",
  td({}, [container({ portMappings: [{ containerPort: 8080, hostPort: 8080 }] })]),
  "AWS_ECS_HOST_PORT_MISMATCH",
);
silent(
  "no host port at all, which is the right shape",
  td({}, [container({ portMappings: [{ containerPort: 8080 }] })]),
  "AWS_ECS_HOST_PORT_MISMATCH",
);
silent(
  "a remapped host port under bridge, where it is the point",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge" }, [
    container({ portMappings: [{ containerPort: 8080, hostPort: 80 }] }),
  ]),
  "AWS_ECS_HOST_PORT_MISMATCH",
);

// Essential containers.
fires(
  "no essential container",
  td({}, [container({ essential: false })]),
  "AWS_ECS_NO_ESSENTIAL_CONTAINER",
);
silent("one essential container", td(), "AWS_ECS_NO_ESSENTIAL_CONTAINER");
silent(
  "a sidecar that is not essential, alongside one that is",
  td({}, [container(), container({ name: "sidecar", essential: false })]),
  "AWS_ECS_NO_ESSENTIAL_CONTAINER",
);

// Memory.
fires(
  "container limits over the task memory",
  td({ cpu: "512", memory: "1024" }, [container({ memory: 2048 })]),
  "AWS_ECS_CONTAINER_MEMORY_OVER_TASK",
);
silent(
  "container limits under it",
  td({ cpu: "512", memory: "1024" }, [container({ memory: 512, memoryReservation: 256 })]),
  "AWS_ECS_CONTAINER_MEMORY_OVER_TASK",
);
// The sum, not the largest, which is what the API checks.
fires(
  "two containers that individually fit and together do not",
  td({ cpu: "512", memory: "1024" }, [
    container({ memory: 768, memoryReservation: 256 }),
    container({ name: "sidecar", memory: 768, memoryReservation: 256 }),
  ]),
  "AWS_ECS_CONTAINER_MEMORY_OVER_TASK",
);
// Equal to the task memory is legal: it is the sum EXCEEDING it that is not.
silent(
  "container limits exactly equal to the task memory",
  td({ cpu: "512", memory: "1024" }, [container({ memory: 1024, memoryReservation: 256 })]),
  "AWS_ECS_CONTAINER_MEMORY_OVER_TASK",
);
fires(
  "a hard limit with no reservation",
  td({}, [container({ memory: 512 })]),
  "AWS_ECS_HARD_LIMIT_ONLY",
);
silent(
  "both limits set",
  td({}, [container({ memory: 512, memoryReservation: 256 })]),
  "AWS_ECS_HARD_LIMIT_ONLY",
);

// Image tags.
fires("a latest tag", td({}, [container({ image: "app:latest" })]), "AWS_ECS_MUTABLE_IMAGE_TAG");
fires("no tag at all", td({}, [container({ image: "app" })]), "AWS_ECS_MUTABLE_IMAGE_TAG");
silent("a pinned tag", td(), "AWS_ECS_MUTABLE_IMAGE_TAG");
silent(
  "a digest",
  td({}, [container({ image: "app@sha256:abc123" })]),
  "AWS_ECS_MUTABLE_IMAGE_TAG",
);

// Secrets, which must never leak.
{
  const r = td({}, [
    container({
      environment: [
        { name: "DB_PASSWORD", value: "hunter2-very-secret-value" },
        { name: "LOG_LEVEL", value: "debug" },
      ],
    }),
  ]);
  const out = surface(r);
  fires("a password in the environment array", r, "AWS_ECS_SECRET_IN_ENVIRONMENT");
  ok("the value is not echoed", !out.includes("hunter2-very-secret-value"));
  ok("nor a fragment of it", !out.includes("hunter2"));
  ok("but the name is named", out.includes("DB_PASSWORD"));
  ok("with a length", out.includes("25 chars"));
  ok("an innocent variable is listed too", out.includes("LOG_LEVEL"));
  ok("and its value is also withheld", !out.includes("debug"));
  ok(
    "and the fix says the EXECUTION role reads the secret, not the task role",
    (find(r, "AWS_ECS_SECRET_IN_ENVIRONMENT")?.fix ?? "").includes("EXECUTION role"),
  );
}
silent(
  "an environment with nothing secret-shaped",
  td({}, [container({ environment: [{ name: "LOG_LEVEL", value: "info" }] })]),
  "AWS_ECS_SECRET_IN_ENVIRONMENT",
);
for (const key of ["API_KEY", "STRIPE_SECRET", "AUTH_TOKEN", "PRIVATE_KEY", "AWS_ACCESS_KEY_ID"]) {
  fires(
    `${key} is recognised`,
    td({}, [container({ environment: [{ name: key, value: "x" }] })]),
    "AWS_ECS_SECRET_IN_ENVIRONMENT",
  );
}

// Logging.
fires(
  "no log configuration",
  td({}, [container({ logConfiguration: undefined })]),
  "AWS_ECS_NO_LOG_CONFIGURATION",
);
silent("a log configuration", td(), "AWS_ECS_NO_LOG_CONFIGURATION");
fires(
  "awslogs in the default blocking mode",
  td({}, [
    container({ logConfiguration: { logDriver: "awslogs", options: { "awslogs-group": "/ecs/app" } } }),
  ]),
  "AWS_ECS_AWSLOGS_BLOCKING",
);
silent("awslogs in non-blocking mode", td(), "AWS_ECS_AWSLOGS_BLOCKING");
// The blocking warning is specific to awslogs, not to every driver.
silent(
  "the firelens driver",
  td({}, [container({ logConfiguration: { logDriver: "awsfirelens" } })]),
  "AWS_ECS_AWSLOGS_BLOCKING",
);

// Stop timeouts.
fires(
  "no stopTimeout",
  td({}, [container({ stopTimeout: undefined })]),
  "AWS_ECS_DEFAULT_STOP_TIMEOUT",
);
silent("an explicit stopTimeout", td(), "AWS_ECS_DEFAULT_STOP_TIMEOUT");
fires(
  "a stopTimeout of 200 on Fargate",
  td({}, [container({ stopTimeout: 200 })]),
  "AWS_ECS_STOP_TIMEOUT_OVER_FARGATE_MAX",
);
silent("120 exactly", td({}, [container({ stopTimeout: 120 })]), "AWS_ECS_STOP_TIMEOUT_OVER_FARGATE_MAX");
silent(
  "200 on EC2, where the ceiling does not apply",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge" }, [container({ stopTimeout: 200 })]),
  "AWS_ECS_STOP_TIMEOUT_OVER_FARGATE_MAX",
);

// Privilege and the filesystem.
fires(
  "privileged on Fargate",
  td({}, [container({ privileged: true })]),
  "AWS_ECS_PRIVILEGED_ON_FARGATE",
);
silent(
  "privileged on EC2, which is supported",
  td({ requiresCompatibilities: ["EC2"], networkMode: "bridge" }, [container({ privileged: true })]),
  "AWS_ECS_PRIVILEGED_ON_FARGATE",
);
fires(
  "a writable root filesystem",
  td({}, [container({ readonlyRootFilesystem: undefined })]),
  "AWS_ECS_WRITABLE_ROOT_FILESYSTEM",
);
silent("a read-only one", td(), "AWS_ECS_WRITABLE_ROOT_FILESYSTEM");

// The panel.
ok("the panel names the family", (td().formatted ?? "").includes("Family        app"));
ok("and converts CPU units to vCPU", (td().formatted ?? "").includes("0.50 vCPU"));
ok("and lists each container", (td().formatted ?? "").includes("app: 111122223333"));
ok("the verdict counts containers", td().verdict.title.includes("1 container"));
ok(
  "two containers read as plural",
  td({}, [container(), container({ name: "sidecar" })]).verdict.title.includes("2 containers"),
);
ok("the verdict says values are withheld", td().verdict.detail.includes("length only"));
// A high finding has to move the verdict, or the headline contradicts the list.
ok(
  "a definition with no execution role is not reported as ok",
  !td({ executionRoleArn: undefined }).verdict.ok,
);
ok(
  "nor one with an illegal Fargate pairing",
  !sized(256, 4096).verdict.ok,
);

// ---------------------------------------------------------------------------

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} aws ecs checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${checks}/${checks} aws ecs checks passed`);
