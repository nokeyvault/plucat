// CPU and memory limits, which are the two places Docker's units and defaults
// are least like what people assume.
//
//   convertCpuLimits     - --cpus is sugar for a quota and a period, and the
//                          throttling that implies is invisible in average CPU
//                          usage. --cpu-shares is a weight that does nothing
//                          on an idle host.
//   calculateMemoryLimit - `-m 512m` on its own allows ONE GIGABYTE of memory
//                          plus swap, because --memory-swap defaults to twice
//                          the memory limit. That default is the single most
//                          surprising number in Docker.

import { type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

/** Docker's size suffixes are BINARY: b, k, m, g. */
export const parseSize = (text: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)\s*([bkmg])?$/i.exec(text.trim());
  if (m === null) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? "b").toLowerCase();
  const factor = unit === "g" ? 1024 ** 3 : unit === "m" ? 1024 ** 2 : unit === "k" ? 1024 : 1;
  return n * factor;
};

const human = (bytes: number): string => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${bytes} B`;
};

/** Pull `--flag value` and `--flag=value` out of whatever was pasted. */
const readFlags = (src: string): Map<string, string> => {
  const out = new Map<string, string>();
  const text = src.replace(/\n/g, " ");
  for (const m of text.matchAll(/--?([a-z][\w-]*)[=\s]+("[^"]*"|'[^']*'|[^\s]+)/gi)) {
    out.set(m[1]!.toLowerCase(), m[2]!.replace(/^["']|["']$/g, ""));
  }
  // Compose spelling: `cpus: "1.5"` and `mem_limit: 512m`.
  for (const m of text.matchAll(/\b(cpus|mem_limit|memswap_limit|cpu_shares|mem_reservation)\s*:\s*("[^"]*"|'[^']*'|[^\s,}]+)/gi)) {
    out.set(m[1]!.toLowerCase().replace(/_/g, "-"), m[2]!.replace(/^["']|["']$/g, ""));
  }
  return out;
};

// ---------------------------------------------------------------------------
// 1. CPU
// ---------------------------------------------------------------------------

const PERIOD_DEFAULT = 100_000; // microseconds

export const convertCpuLimits = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("convert", "Paste a CPU flag, e.g. --cpus=1.5 or --cpu-shares=512.");
  }

  const flags = readFlags(src);
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  const cpus = flags.get("cpus");
  const shares = flags.get("cpu-shares") ?? flags.get("c");
  const quota = flags.get("cpu-quota");
  const period = flags.get("cpu-period");
  const cpuset = flags.get("cpuset-cpus");

  if (cpus === undefined && shares === undefined && quota === undefined && cpuset === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No CPU flag found",
        detail:
          "Looking for --cpus, --cpu-shares, --cpu-quota with --cpu-period, or --cpuset-cpus. Compose spellings work too.",
      },
      findings,
    };
  }

  const periodValue = period === undefined ? PERIOD_DEFAULT : Number(period);

  if (cpus !== undefined) {
    const n = Number(cpus);
    if (!Number.isFinite(n) || n <= 0) {
      add({
        id: "DOCKER_CPU_BAD_VALUE",
        severity: "high",
        lens: "validity",
        title: `${cpus} is not a number of CPUs`,
        resource: cpus,
        detail: "--cpus takes a decimal number of cores, such as 0.5 or 1.5.",
        fix: "Write it as a decimal.",
      });
    } else {
      const q = Math.round(n * periodValue);
      rows.push(`--cpus=${n}`);
      rows.push(`  is exactly  --cpu-period=${periodValue} --cpu-quota=${q}`);
      rows.push(`  meaning     ${q} microseconds of CPU in every ${periodValue} microsecond window`);
      rows.push(`  Kubernetes  resources.limits.cpu: "${n}"  (or ${Math.round(n * 1000)}m)`);

      add({
        id: "DOCKER_CPU_QUOTA_IS_A_WINDOW",
        severity: "high",
        lens: "reliability",
        title: `A quota is enforced inside every ${periodValue / 1000}ms window, not on average`,
        resource: `--cpus=${n}`,
        detail:
          "Once the container has used its quota for the current period it is stopped until the next one begins. So a process that is idle for 80ms and then wants four cores for 20ms gets throttled hard, even though its average usage is well under the limit. The symptom is latency spikes with CPU usage graphs that look fine, and the evidence is nr_throttled in the cgroup's cpu.stat.",
        fix:
          "Check cpu.stat for throttling before raising the limit. A shorter --cpu-period reduces the size of each stall at the cost of more scheduler overhead.",
      });
    }
  }

  if (quota !== undefined) {
    const q = Number(quota);
    const effective = q / periodValue;
    rows.push(`--cpu-quota=${q} --cpu-period=${periodValue}`);
    rows.push(`  is exactly  --cpus=${effective}`);
    if (period === undefined) {
      add({
        id: "DOCKER_CPU_PERIOD_ASSUMED",
        severity: "medium",
        lens: "validity",
        title: "No --cpu-period given, so the default 100000 is assumed",
        resource: "--cpu-period",
        detail:
          "A quota means nothing without a period. The default is 100000 microseconds, so --cpu-quota=50000 is half a CPU. Setting the quota and forgetting the period is how people end up with a limit ten times what they intended.",
        fix: "Use --cpus instead. It is the same thing with the arithmetic done for you.",
      });
    }
  }

  if (shares !== undefined) {
    const s = Number(shares);
    rows.push(`--cpu-shares=${s}`);
    rows.push(`  is a WEIGHT, relative to 1024, and is not a limit`);
    rows.push(`  Kubernetes  resources.requests.cpu: "${(s / 1024).toFixed(3)}"  (approximately)`);

    add({
      id: "DOCKER_CPU_SHARES_ONLY_UNDER_CONTENTION",
      severity: "critical",
      lens: "reliability",
      title: "--cpu-shares does nothing at all on an idle host",
      resource: `--cpu-shares=${s}`,
      detail:
        "It is a proportional weight used only when containers are competing for the same core. A container with 2 shares on an otherwise idle host uses every CPU it can. So it constrains nothing on a quiet machine, and behaves completely differently the moment a noisy neighbour appears, which makes it the hardest kind of limit to test.",
      fix:
        "If you want a ceiling, use --cpus. Use shares only to express relative priority between containers you know will compete.",
    });

    if (cpus === undefined && quota === undefined) {
      add({
        id: "DOCKER_CPU_NO_CEILING",
        severity: "high",
        lens: "reliability",
        title: "Nothing here caps the container's CPU use",
        resource: "--cpu-shares",
        detail:
          "With only shares set, one container can consume the whole host. On a machine running anything else, including the Docker daemon and the SSH you would use to fix it, that is how a box becomes unreachable.",
        fix: "Add --cpus with a real ceiling.",
      });
    }
  }

  if (cpuset !== undefined) {
    const count = cpuset
      .split(",")
      .reduce((n, part) => {
        const range = /^(\d+)-(\d+)$/.exec(part.trim());
        return n + (range ? Number(range[2]) - Number(range[1]) + 1 : 1);
      }, 0);
    rows.push(`--cpuset-cpus=${cpuset}`);
    rows.push(`  pins the container to ${count} specific core${count === 1 ? "" : "s"}`);

    add({
      id: "DOCKER_CPU_CPUSET_IS_PINNING",
      severity: "medium",
      lens: "reliability",
      title: "--cpuset-cpus pins to specific cores rather than limiting how much CPU is used",
      resource: `--cpuset-cpus=${cpuset}`,
      detail:
        "The container can use 100% of the cores it is pinned to, so this is a ceiling only as a side effect of the core count. It also means the cores are named rather than counted: a cpuset referring to core 8 on a four-core machine fails to start, which is how an image that works on one host does not on another.",
      fix:
        "Use --cpus for a portable ceiling. Keep cpuset for NUMA locality or for isolating a latency-sensitive workload, where the pinning is the point.",
    });
  }

  add({
    id: "DOCKER_CPU_RUNTIME_SEES_THE_HOST",
    severity: "high",
    lens: "reliability",
    title: "Many runtimes still size their thread pools from the HOST's core count",
    resource: "runtime",
    detail:
      "A quota does not change what /proc/cpuinfo says. Modern JVMs read the cgroup and behave; Node's libuv thread pool, Go's GOMAXPROCS before 1.25, and most thread-pool defaults in Python and Ruby do not. So a container limited to one CPU on a 64-core host starts 64 workers, all of which then fight for one core's worth of quota and spend their time being throttled.",
    fix:
      "Set the concurrency explicitly: GOMAXPROCS, UV_THREADPOOL_SIZE, worker counts, and the JVM's -XX:ActiveProcessorCount where the version is old enough to need it.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title:
        cpus !== undefined
          ? `${cpus} CPU${Number(cpus) === 1 ? "" : "s"}`
          : quota !== undefined
            ? `${Number(quota) / periodValue} CPUs`
            : shares !== undefined
              ? "A weight, not a limit"
              : "Pinned to specific cores",
      detail:
        "--cpus is the only one of these that is a portable ceiling. The rest are either relative or tied to the host's layout.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Equivalents",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Memory
// ---------------------------------------------------------------------------

export const calculateMemoryLimit = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("calculate", "Paste a memory flag, e.g. -m 512m, and any --memory-swap with it.");
  }

  const flags = readFlags(src);
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const memText = flags.get("memory") ?? flags.get("m") ?? flags.get("mem-limit");
  const swapText = flags.get("memory-swap") ?? flags.get("memswap-limit");
  const reservation = flags.get("memory-reservation") ?? flags.get("mem-reservation");

  // A bare size with no flag at all is still worth answering.
  const bare = memText === undefined ? parseSize(src.trim().split(/\s+/)[0] ?? "") : undefined;
  const memory = memText === undefined ? bare : parseSize(memText);

  if (memory === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No memory limit found",
        detail:
          "Looking for -m or --memory, optionally with --memory-swap. A bare size like 512m works too.",
      },
      findings,
    };
  }

  const rows: string[] = [`memory limit        ${human(memory)}`];

  // --- the default that surprises everybody --------------------------------

  let swapTotal: number;
  let swapExplained: string;
  if (swapText === undefined) {
    swapTotal = memory * 2;
    swapExplained = "not set, so it defaults to TWICE the memory limit";
    add({
      id: "DOCKER_MEM_SWAP_DEFAULT_IS_DOUBLE",
      severity: "critical",
      lens: "reliability",
      title: `With no --memory-swap, this container may use ${human(memory * 2)} of memory plus swap`,
      resource: "--memory-swap",
      detail:
        "--memory-swap is the TOTAL of memory and swap, not the swap on its own, and it defaults to twice --memory. So -m 512m allows 512 MiB of RAM and a further 512 MiB of swap before anything is killed. A leaking process therefore runs on into swap, where it does not crash and does not get killed, it just becomes extraordinarily slow, and the symptom is a service that has not failed and is not responding.",
      fix: `Set --memory-swap equal to --memory to disable swap entirely: -m ${memText ?? human(memory)} --memory-swap ${memText ?? human(memory)}. Then hitting the limit is an immediate OOM kill, which is loud and diagnosable.`,
    });
  } else if (swapText === "-1") {
    swapTotal = Number.POSITIVE_INFINITY;
    swapExplained = "-1, which is unlimited swap";
    add({
      id: "DOCKER_MEM_SWAP_UNLIMITED",
      severity: "high",
      lens: "reliability",
      title: "--memory-swap=-1 gives the container unlimited swap",
      resource: "--memory-swap",
      detail:
        "The memory limit still applies to RAM, and everything past it goes to swap with no ceiling. The container is never OOM killed; it degrades until the host's swap is exhausted, taking the rest of the machine with it.",
      fix: "Set a real total, or set it equal to --memory to turn swap off.",
    });
  } else {
    const parsed = parseSize(swapText);
    if (parsed === undefined) {
      swapTotal = memory * 2;
      swapExplained = `${swapText}, which is not a size this page can read`;
    } else {
      swapTotal = parsed;
      swapExplained = `${human(parsed)} TOTAL, so ${human(Math.max(0, parsed - memory))} of swap`;
      if (parsed === memory) {
        add({
          id: "DOCKER_MEM_SWAP_DISABLED",
          severity: "info",
          lens: "reliability",
          title: "Swap is disabled, which is the right setting for a service",
          resource: "--memory-swap",
          detail:
            "With the total equal to the memory limit there is no swap available, so exceeding the limit is an immediate OOM kill rather than a slow slide into swap. Loud beats slow: exit 137 is diagnosable, a container that is merely very slow is not.",
          fix: "Nothing to change.",
        });
      }
      if (parsed < memory) {
        add({
          id: "DOCKER_MEM_SWAP_LESS_THAN_MEMORY",
          severity: "high",
          lens: "validity",
          title: "--memory-swap is smaller than --memory, which Docker rejects",
          resource: "--memory-swap",
          detail:
            "The value is the total of memory and swap, so it cannot be less than the memory limit on its own.",
          fix: `Set it to at least ${human(memory)}, or equal to it to disable swap.`,
        });
      }
    }
  }

  rows.push(`memory + swap total ${swapTotal === Number.POSITIVE_INFINITY ? "unlimited" : human(swapTotal)}`);
  rows.push(`  --memory-swap is  ${swapExplained}`);

  if (reservation !== undefined) {
    const r = parseSize(reservation);
    rows.push(`reservation         ${r === undefined ? reservation : human(r)}  (soft)`);
    add({
      id: "DOCKER_MEM_RESERVATION_IS_SOFT",
      severity: "medium",
      lens: "validity",
      title: "--memory-reservation is a soft limit and enforces nothing on a healthy host",
      resource: "--memory-reservation",
      detail:
        "It only takes effect when the host itself is under memory pressure, at which point the kernel tries to push the container back down towards it. It is a hint for the reclaim algorithm, not a cap, so it cannot be tested by running the container on its own.",
      fix: "Keep --memory as the real cap. Use the reservation to express what the container normally needs.",
    });
  }

  if (memory < 6 * 1024 ** 2) {
    add({
      id: "DOCKER_MEM_BELOW_MINIMUM",
      severity: "high",
      lens: "validity",
      title: `${human(memory)} is below Docker's 6 MiB minimum`,
      resource: "--memory",
      detail: "The daemon refuses to create a container with a memory limit under 6 MiB.",
      fix: "Raise it to at least 6m.",
    });
  }

  add({
    id: "DOCKER_MEM_OOM_IS_137",
    severity: "high",
    lens: "reliability",
    title: "Hitting the limit is a SIGKILL, with no chance for the process to react",
    resource: "OOMKilled",
    detail:
      "The kernel's OOM killer ends the largest process in the cgroup immediately. No signal handler runs, no buffer is flushed, no log line is written by the application, and the container exits 137. Because the kill is the kernel's, the application's own logs stop mid-sentence with nothing explaining why.",
    fix:
      "docker inspect --format '{{.State.OOMKilled}}' distinguishes this from a stop timeout, which also exits 137.",
  });

  add({
    id: "DOCKER_MEM_RUNTIME_HEAP_SIZING",
    severity: "high",
    lens: "reliability",
    title: "A runtime that sizes its heap from the HOST will exceed this limit and be killed",
    resource: "runtime",
    detail:
      `A JVM before 10, or one without UseContainerSupport, reads the host's total memory and sets a heap of about a quarter of it. On a 64 GiB host inside a ${human(memory)} container that is a 16 GiB heap, so the process grows happily until the kernel kills it, with a heap size it believes is entirely reasonable. Node has a similar problem with its default old-space size.`,
    fix:
      `Tell the runtime the limit: -XX:MaxRAMPercentage=75 for a JVM, --max-old-space-size for Node, and leave headroom, because the limit covers the whole process, not just the heap.`,
  });

  add({
    id: "DOCKER_MEM_BINARY_UNITS",
    severity: "info",
    lens: "validity",
    title: "Docker's suffixes are binary: 512m is 512 MiB, not 512 MB",
    resource: "units",
    detail: `So ${memText ?? human(memory)} is ${memory.toLocaleString("en-GB")} bytes. Kubernetes spells the same thing 512Mi and uses 512M for the decimal megabyte, which is where the two get mixed up when a manifest is translated by hand.`,
    fix: "Nothing to change here. Watch for it when moving values between Docker and Kubernetes.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${human(memory)} of RAM, ${swapTotal === Number.POSITIVE_INFINITY ? "unlimited" : human(swapTotal)} including swap`,
      detail:
        swapText === undefined
          ? "The swap total is the default, which is twice the memory limit. That is almost never what somebody setting -m intended."
          : "The memory limit is the RAM ceiling; --memory-swap is the total of RAM and swap.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Effective limits",
    formattedNote: "All suffixes are binary. 1g is 1 GiB, which is 1073741824 bytes.",
    formattedApply: false,
  };
};
