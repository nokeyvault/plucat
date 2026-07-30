// Harness for docker-convert.ts.
//
// What is pinned:
//
//   1. Compose gives DNS by service name and docker run does not, so the
//      conversion MUST create a network and attach every container. Emitting
//      commands without it would produce a stack that cannot resolve itself.
//   2. The top-level `version:` key is obsolete. The migration output must
//      actually remove it.
//   3. Services on a shared network reach each other on ANY port, published or
//      not, and `expose` restricts nothing. Both halves are asserted, because
//      people believe the opposite of each at different times.
//   4. --privileged, --pid=host, --network host and the Docker socket mount are
//      all critical or high, and a plain command produces none of them.

import {
  convertComposeToRun,
  migrateComposeVersion,
  viewComposeNetworks,
  explainDockerCommand,
} from "./docker-convert";
import type { AnalysisResult } from "./findings";

let passed = 0;
const failures: string[] = [];
const ok = (label: string, cond: boolean) => {
  if (cond) passed++;
  else failures.push(label);
};
const has = (r: AnalysisResult, id: string) => r.findings.some((f) => f.id === id);
const find = (r: AnalysisResult, id: string) => r.findings.find((f) => f.id === id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} fires`, has(r, id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label}: ${id} stays silent`, !has(r, id));
const out = (r: AnalysisResult) => r.formatted ?? "";

// ===========================================================================
// 1. Compose to docker run
// ===========================================================================

ok("empty is not ok", !convertComposeToRun("").verdict.ok);
ok("empty has no findings", convertComposeToRun("").findings.length === 0);
ok(
  "no services is reported",
  convertComposeToRun("name: nothing\n").verdict.title === "Could not read the compose file",
);

const simple = convertComposeToRun(`services:
  web:
    image: nginx:alpine
    ports:
      - "8080:80"
    environment:
      - NODE_ENV=production
    restart: unless-stopped
`);
ok("the verdict counts services", simple.verdict.title === "1 service");
ok("a network is created first", out(simple).startsWith("# Compose creates a network"));
ok("the create command is there", out(simple).includes("docker network create myproject_default"));
ok("every container joins it", out(simple).includes("--network myproject_default"));
ok("the name is set", out(simple).includes("--name web"));
ok("ports carry across", out(simple).includes("-p 8080:80"));
ok("environment carries across", out(simple).includes("-e NODE_ENV=production"));
ok("the restart policy carries across", out(simple).includes("--restart unless-stopped"));
ok("the image is last before arguments", out(simple).includes("nginx:alpine"));

fires("any conversion", simple, "COMPOSE2RUN_NETWORK_IS_NOT_AUTOMATIC");
ok("it is critical", find(simple, "COMPOSE2RUN_NETWORK_IS_NOT_AUTOMATIC")?.severity === "critical");
ok(
  "it says the default bridge has no DNS",
  find(simple, "COMPOSE2RUN_NETWORK_IS_NOT_AUTOMATIC")?.detail.includes("does not provide name resolution") === true,
);
fires("any conversion", simple, "COMPOSE2RUN_ONE_WAY");
ok(
  "it says this direction loses structure",
  find(simple, "COMPOSE2RUN_ONE_WAY")?.detail.includes("somebody's head") === true,
);
silent("no depends_on", simple, "COMPOSE2RUN_NO_DEPENDS_ON");
silent("no relative paths", simple, "COMPOSE2RUN_RELATIVE_PATHS_MOVE");
silent("no interpolation", simple, "COMPOSE2RUN_INTERPOLATION_IS_COMPOSE");

const withDeps = convertComposeToRun(`services:
  web:
    image: myapp
    depends_on:
      db:
        condition: service_healthy
  db:
    image: postgres:16
`);
fires("depends_on", withDeps, "COMPOSE2RUN_NO_DEPENDS_ON");
ok(
  "the health condition is called out",
  find(withDeps, "COMPOSE2RUN_NO_DEPENDS_ON")?.detail.includes("no docker run flag for that at all") === true,
);
// The short form is a weaker claim and must say so.
const shortDeps = convertComposeToRun(`services:
  web:
    image: myapp
    depends_on:
      - db
  db:
    image: postgres:16
`);
ok(
  "the short form is described as start-only",
  find(shortDeps, "COMPOSE2RUN_NO_DEPENDS_ON")?.detail.includes("never a readiness guarantee") === true,
);

fires(
  "a relative volume",
  convertComposeToRun('services:\n  a:\n    image: x\n    volumes:\n      - "./data:/data"\n'),
  "COMPOSE2RUN_RELATIVE_PATHS_MOVE",
);
fires(
  "an interpolation",
  convertComposeToRun('services:\n  a:\n    image: "app:${TAG}"\n'),
  "COMPOSE2RUN_INTERPOLATION_IS_COMPOSE",
);
ok(
  "a build-only service is flagged in the output",
  out(convertComposeToRun("services:\n  a:\n    build: .\n")).includes("this service is BUILT"),
);

// ===========================================================================
// 2. Compose version migration
// ===========================================================================

ok("empty is not ok", !migrateComposeVersion("").verdict.ok);

const versioned = migrateComposeVersion(`version: "3.8"
services:
  web:
    image: nginx
`);
fires("a version key", versioned, "COMPOSE_VERSION_KEY_OBSOLETE");
ok("it is high", find(versioned, "COMPOSE_VERSION_KEY_OBSOLETE")?.severity === "high");
ok("it is not ok", !versioned.verdict.ok);
ok("the version is named", find(versioned, "COMPOSE_VERSION_KEY_OBSOLETE")?.title.includes('"3.8"') === true);
ok(
  "it says v2 warns on every command",
  find(versioned, "COMPOSE_VERSION_KEY_OBSOLETE")?.detail.includes("every up, down and config") === true,
);
// The output must actually remove the line.
ok("the version line is removed", !out(versioned).includes("version:"));
ok("and the rest survives", out(versioned).includes("image: nginx"));
ok("the result can be applied", versioned.formattedApply === true);

const noVersion = migrateComposeVersion("services:\n  web:\n    image: nginx\n");
silent("no version key", noVersion, "COMPOSE_VERSION_KEY_OBSOLETE");
ok("it is ok", noVersion.verdict.ok);
ok("and says so", noVersion.verdict.title === "No version key, which is correct");
ok("nothing is emitted", noVersion.formatted === undefined);

const legacy = migrateComposeVersion(`version: "2"
services:
  web:
    image: nginx
    container_name: my-web
    links:
      - db
    depends_on:
      - db
    deploy:
      replicas: 3
  db:
    image: postgres:16
`);
fires("links", legacy, "COMPOSE_LINKS_DEPRECATED");
ok(
  "it says name resolution already works",
  find(legacy, "COMPOSE_LINKS_DEPRECATED")?.detail.includes("resolve each other by service name") === true,
);
fires("a short depends_on", legacy, "COMPOSE_DEPENDS_ON_SHORT_FORM");
ok(
  "it describes the exact failure",
  find(legacy, "COMPOSE_DEPENDS_ON_SHORT_FORM")?.detail.includes("fails to connect, and exits") === true,
);
fires("container_name", legacy, "COMPOSE_CONTAINER_NAME_BLOCKS_SCALE");
ok(
  "it says two projects collide",
  find(legacy, "COMPOSE_CONTAINER_NAME_BLOCKS_SCALE")?.detail.includes("two unrelated stacks") === true,
);
fires("a deploy block with replicas", legacy, "COMPOSE_DEPLOY_IS_MOSTLY_SWARM");
ok(
  "it says resources IS honoured",
  find(legacy, "COMPOSE_DEPLOY_IS_MOSTLY_SWARM")?.detail.includes("deploy.resources IS honoured") === true,
);
// deploy.resources alone must NOT be flagged.
silent(
  "deploy with only resources",
  migrateComposeVersion("services:\n  a:\n    image: x\n    deploy:\n      resources:\n        limits:\n          cpus: '1'\n"),
  "COMPOSE_DEPLOY_IS_MOSTLY_SWARM",
);
// A long-form depends_on must NOT be flagged as the short form.
silent(
  "a long-form depends_on",
  migrateComposeVersion("services:\n  a:\n    image: x\n    depends_on:\n      b:\n        condition: service_healthy\n  b:\n    image: y\n"),
  "COMPOSE_DEPENDS_ON_SHORT_FORM",
);
fires("any file", legacy, "COMPOSE_SPEC_IS_THE_TARGET");
ok(
  "it explains why the split existed",
  find(legacy, "COMPOSE_SPEC_IS_THE_TARGET")?.detail.includes("written for Swarm") === true,
);

// ===========================================================================
// 3. Compose networks
// ===========================================================================

ok("empty is not ok", !viewComposeNetworks("").verdict.ok);

const flat = viewComposeNetworks(`services:
  web:
    image: nginx
    ports:
      - "8080:80"
  db:
    image: postgres:16
    expose:
      - "5432"
`);
ok("both services are listed", out(flat).includes("web") && out(flat).includes("db"));
ok("published ports are shown", out(flat).includes("published: 8080:80"));
ok("expose is labelled documentation", out(flat).includes("documentation only"));

fires("two services on one network", flat, "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING");
ok("it is high", find(flat, "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING")?.severity === "high");
ok(
  "it says publishing is about the host",
  find(flat, "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING")?.detail.includes("about the HOST") === true,
);
ok(
  "the fix names separate networks",
  find(flat, "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING")?.fix.includes("backend") === true,
);
fires("a port with no host address", flat, "COMPOSE_NET_PUBLISHED_ON_EVERY_INTERFACE");
ok("it is critical", find(flat, "COMPOSE_NET_PUBLISHED_ON_EVERY_INTERFACE")?.severity === "critical");
ok("it is not ok", !flat.verdict.ok);
ok(
  "it names the firewall bypass",
  find(flat, "COMPOSE_NET_PUBLISHED_ON_EVERY_INTERFACE")?.detail.includes("default-deny") === true,
);
fires("any file", flat, "COMPOSE_NET_EXPOSE_DOES_NOTHING");
ok(
  "it says expose blocks nothing either",
  find(flat, "COMPOSE_NET_EXPOSE_DOES_NOTHING")?.detail.includes("does not restrict access") === true,
);
fires("no internal network", flat, "COMPOSE_NET_NO_INTERNAL_NETWORK");
ok(
  "it says a database can exfiltrate",
  find(flat, "COMPOSE_NET_NO_INTERNAL_NETWORK")?.detail.includes("exfiltrate") === true,
);

// A bound port must not produce the firewall finding.
const bound = viewComposeNetworks('services:\n  db:\n    image: postgres\n    ports:\n      - "127.0.0.1:5432:5432"\n');
silent("a bound port", bound, "COMPOSE_NET_PUBLISHED_ON_EVERY_INTERFACE");
ok("one service does not warn about sharing", !has(bound, "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING"));
ok("a single bound service is ok", bound.verdict.ok);

const internal = viewComposeNetworks(`services:
  web:
    image: nginx
    networks: [front]
  db:
    image: postgres:16
    networks: [back]
networks:
  front: {}
  back:
    internal: true
`);
fires("an internal network", internal, "COMPOSE_NET_INTERNAL_BLOCKS_EGRESS");
silent("an internal network", internal, "COMPOSE_NET_NO_INTERNAL_NETWORK");
ok(
  "it warns that egress is gone entirely",
  find(internal, "COMPOSE_NET_INTERNAL_BLOCKS_EGRESS")?.detail.includes("cannot reach the internet") === true,
);
ok("separate networks are shown", out(internal).includes("front") && out(internal).includes("back"));
silent("services on separate networks", internal, "COMPOSE_NET_EVERYTHING_REACHES_EVERYTHING");

// ===========================================================================
// 4. Command explainer
// ===========================================================================

ok("empty is not ok", !explainDockerCommand("").verdict.ok);

const plain = explainDockerCommand("docker run -d --name web -p 8080:80 -v /srv:/data nginx:alpine");
ok("flags are explained", out(plain).includes("detach"));
ok("the publish flag is explained", out(plain).includes("publish a container port on the host"));
ok("the image is named", out(plain).includes("image") && out(plain).includes("nginx:alpine"));
ok("a plain command is ok", plain.verdict.ok);
ok("and says nothing was handed over", plain.verdict.title.includes("nothing that hands over the host"));

const privileged = explainDockerCommand("docker run --privileged --name x alpine");
fires("--privileged", privileged, "DOCKER_EXPLAIN_PRIVILEGED");
ok("it is critical", find(privileged, "DOCKER_EXPLAIN_PRIVILEGED")?.severity === "critical");
ok("it is not ok", !privileged.verdict.ok);
ok(
  "it says it can mount the host filesystem",
  find(privileged, "DOCKER_EXPLAIN_PRIVILEGED")?.detail.includes("mount the host filesystem") === true,
);

const socket = explainDockerCommand("docker run -v /var/run/docker.sock:/var/run/docker.sock:ro --name x alpine");
fires("the docker socket", socket, "DOCKER_EXPLAIN_SOCKET_MOUNT");
ok("it is critical", find(socket, "DOCKER_EXPLAIN_SOCKET_MOUNT")?.severity === "critical");
ok(
  "it says read-only does not help",
  find(socket, "DOCKER_EXPLAIN_SOCKET_MOUNT")?.detail.includes("read-only does not stop a write") === true,
);
silent("an ordinary volume", plain, "DOCKER_EXPLAIN_SOCKET_MOUNT");

const hostNet = explainDockerCommand("docker run --network host --name x alpine");
fires("--network host", hostNet, "DOCKER_EXPLAIN_NETWORK_HOST");
ok(
  "it says -p stops working",
  find(hostNet, "DOCKER_EXPLAIN_NETWORK_HOST")?.detail.includes("-p does nothing") === true,
);
ok(
  "it names the loopback services",
  find(hostNet, "DOCKER_EXPLAIN_NETWORK_HOST")?.detail.includes("127.0.0.1") === true,
);
// A named network must NOT trigger it.
silent(
  "a named network",
  explainDockerCommand("docker run --network mynet --name x alpine"),
  "DOCKER_EXPLAIN_NETWORK_HOST",
);

const pidHost = explainDockerCommand("docker run --pid host --name x alpine");
fires("--pid host", pidHost, "DOCKER_EXPLAIN_PID");
ok(
  "it says it can read other processes' environments",
  find(pidHost, "DOCKER_EXPLAIN_PID")?.detail.includes("environment variables") === true,
);

const caps = explainDockerCommand("docker run --cap-add SYS_ADMIN --name x alpine");
fires("--cap-add", caps, "DOCKER_EXPLAIN_CAP_ADD");
ok(
  "it singles out SYS_ADMIN",
  find(caps, "DOCKER_EXPLAIN_CAP_ADD")?.detail.includes("SYS_ADMIN") === true,
);
ok(
  "the fix names cap-drop ALL",
  find(caps, "DOCKER_EXPLAIN_CAP_ADD")?.fix.includes("--cap-drop=ALL") === true,
);

const seccomp = explainDockerCommand("docker run --security-opt seccomp=unconfined --name x alpine");
fires("--security-opt", seccomp, "DOCKER_EXPLAIN_SECURITY_OPT");
ok(
  "it says what seccomp blocks",
  find(seccomp, "DOCKER_EXPLAIN_SECURITY_OPT")?.detail.includes("syscall filter") === true,
);

// ===========================================================================

console.log(`${passed}/${passed + failures.length} docker convert checks passed`);
if (failures.length > 0) {
  console.log("\nFAILED:");
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
