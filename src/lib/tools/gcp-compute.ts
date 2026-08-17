// GCP machine type names, which encode more than they appear to.
//
// `n2-standard-8` is a series, a memory family and a vCPU count, and two of the
// three carry a decision somebody made without noticing:
//
//   **A trailing letter on the series changes the processor architecture.**
//   `t2a` and `c4a` are ARM, so x86 binaries do not run and every container
//   image needs an arm64 build. `n2d`, `c2d` and `c3d` are AMD rather than
//   Intel, which is a price and performance difference rather than a
//   compatibility one. Nothing in the name says "architecture".
//
//   **e2-micro, e2-small and e2-medium are shared-core.** The vCPU count is
//   fractional and bursting: an e2-medium has 1 vCPU of guaranteed time on 2
//   virtual cores. It is the cheapest thing in the list and it is not a small
//   version of the others, it is a different product.
//
//   **A custom type has a memory band.** Memory must be a multiple of 256 MB
//   and between roughly 0.5 and 8 GB per vCPU on N series, and anything above
//   the band is billed as extended memory at a higher rate. A custom type
//   outside the band is rejected, and one just inside the top is expensive in a
//   way the name does not show.
//
// Nothing here calls Google. It reads the name and says what it means, which is
// a different question from whether the type exists in your zone.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export interface MachineSeries {
  id: string;
  label: string;
  processor: string;
  note: string;
  /** ARM means x86 binaries do not run at all. */
  arm?: boolean;
}

/**
 * The series, which is the first token.
 *
 * The processor column is the load-bearing one: the difference between `t2d`
 * and `t2a` is one letter and one instruction set.
 */
export const MACHINE_SERIES: MachineSeries[] = [
  { id: "e2", label: "cost optimised", processor: "Intel or AMD, whichever the host has", note: "No guaranteed CPU platform, so benchmarks vary between instances. The micro, small and medium sizes are shared-core." },
  { id: "n1", label: "first generation general purpose", processor: "Intel Skylake or older", note: "The only series most older GPU models attach to, which is the usual reason to still be on it." },
  { id: "n2", label: "general purpose", processor: "Intel Cascade Lake or Ice Lake", note: "The default general purpose choice on Intel." },
  { id: "n2d", label: "general purpose", processor: "AMD EPYC", note: "Usually cheaper per vCPU than n2 for comparable work." },
  { id: "n4", label: "general purpose", processor: "Intel Emerald Rapids", note: "Newer, and available in fewer regions." },
  { id: "c2", label: "compute optimised", processor: "Intel Cascade Lake", note: "Higher sustained clock. No shared-core sizes and no custom types." },
  { id: "c2d", label: "compute optimised", processor: "AMD EPYC Milan", note: "The largest per-vCPU cache in the compute optimised range." },
  { id: "c3", label: "compute optimised", processor: "Intel Sapphire Rapids", note: "Requires the newer network interface, and is region limited." },
  { id: "c3d", label: "compute optimised", processor: "AMD EPYC Genoa", note: "Region limited." },
  { id: "c4", label: "compute optimised", processor: "Intel Emerald Rapids", note: "Region limited." },
  { id: "c4a", label: "compute optimised", processor: "Google Axion, ARM", note: "ARM. Every binary and container image needs an arm64 build.", arm: true },
  { id: "t2a", label: "scale out", processor: "Ampere Altra, ARM", note: "ARM. Cheap per vCPU and only useful if the whole stack has arm64 builds.", arm: true },
  { id: "t2d", label: "scale out", processor: "AMD EPYC Milan", note: "x86, despite sitting next to t2a in every list." },
  { id: "m1", label: "memory optimised", processor: "Intel Skylake", note: "Up to about 4 TB of memory." },
  { id: "m2", label: "memory optimised", processor: "Intel Cascade Lake", note: "Ultramem, up to about 12 TB." },
  { id: "m3", label: "memory optimised", processor: "Intel Ice Lake", note: "Better price per GB than m2 at smaller sizes." },
  { id: "a2", label: "accelerator optimised", processor: "Intel Cascade Lake with NVIDIA A100", note: "GPUs are part of the machine type rather than attached, so the count is fixed by the size." },
  { id: "a3", label: "accelerator optimised", processor: "Intel Sapphire Rapids with NVIDIA H100", note: "GPUs are part of the machine type. Scarce and reserved well ahead." },
  { id: "g2", label: "accelerator optimised", processor: "Intel Cascade Lake with NVIDIA L4", note: "The inference oriented GPU option." },
];

export interface MemoryFamily {
  id: string;
  label: string;
  /** GB of memory per vCPU, approximately, for the N series. */
  gbPerVcpu?: number;
  note: string;
}

export const MEMORY_FAMILIES: MemoryFamily[] = [
  { id: "standard", label: "standard", gbPerVcpu: 4, note: "About 4 GB per vCPU." },
  { id: "highmem", label: "high memory", gbPerVcpu: 8, note: "About 8 GB per vCPU." },
  { id: "highcpu", label: "high CPU", gbPerVcpu: 1, note: "About 1 GB per vCPU. The cheapest per vCPU and the easiest to run out of memory on." },
  { id: "megamem", label: "mega memory", gbPerVcpu: 14, note: "Memory optimised series only." },
  { id: "ultramem", label: "ultra memory", gbPerVcpu: 24, note: "Memory optimised series only. The largest memory per vCPU available." },
  { id: "custom", label: "custom", note: "vCPU and memory chosen independently, within a band." },
  { id: "micro", label: "shared core", note: "A fraction of a vCPU with bursting. Not a small standard instance." },
  { id: "small", label: "shared core", note: "A fraction of a vCPU with bursting." },
  { id: "medium", label: "shared core", note: "One vCPU of guaranteed time spread over two virtual cores, with bursting." },
];

/** Custom machine types: memory must be a multiple of this many MB. */
export const CUSTOM_MEMORY_STEP_MB = 256;
/** And within this band of GB per vCPU, above which it is extended memory. */
export const CUSTOM_MIN_GB_PER_VCPU = 0.5;
export const CUSTOM_MAX_GB_PER_VCPU = 8;

export interface ParsedMachineType {
  raw: string;
  series: string;
  family: string;
  vcpus?: number;
  /** Custom types only, in MB. */
  memoryMb?: number;
  isCustom: boolean;
  isSharedCore: boolean;
}

/**
 * `n2-standard-8`, `e2-custom-4-8192`, `e2-medium` and `n2-custom-4-8192-ext`.
 *
 * The shared-core types have no vCPU count at all, which is the shape that
 * breaks a parser expecting three tokens. `e2-medium` is a complete name.
 */
export const parseMachineType = (raw: string): ParsedMachineType | null => {
  const value = raw.trim().toLowerCase();
  const custom = /^([a-z0-9]+)-custom-(\d+)-(\d+)(-ext)?$/.exec(value);
  if (custom !== null) {
    return {
      raw: raw.trim(),
      series: custom[1],
      family: "custom",
      vcpus: Number(custom[2]),
      memoryMb: Number(custom[3]),
      isCustom: true,
      isSharedCore: false,
    };
  }

  const shared = /^([a-z0-9]+)-(micro|small|medium)$/.exec(value);
  if (shared !== null) {
    return {
      raw: raw.trim(),
      series: shared[1],
      family: shared[2],
      isCustom: false,
      isSharedCore: true,
    };
  }

  const standard = /^([a-z0-9]+)-([a-z]+)-(\d+)$/.exec(value);
  if (standard !== null) {
    return {
      raw: raw.trim(),
      series: standard[1],
      family: standard[2],
      vcpus: Number(standard[3]),
      isCustom: false,
      isSharedCore: false,
    };
  }
  return null;
};

export function decodeMachineType(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to decode", detail: "Paste one or more machine type names, such as n2-standard-8 or e2-custom-4-8192. One per line." },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const rows: string[] = [];
  let decoded = 0;
  let single: ParsedMachineType | undefined;

  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;

    const t = parseMachineType(line);
    if (t === null) {
      findings.push(f(
        "MACHINE-UNRECOGNISED", "high", "validity",
        `"${line}" is not a machine type name this recognises`,
        line,
        "The shapes are SERIES-FAMILY-VCPUS, SERIES-custom-VCPUS-MEMORYMB, and the three shared-core names, which have no vCPU count at all. A name from an AWS or Azure habit, m5.large or Standard_D4s_v5, matches none of them.",
        "Check it against gcloud compute machine-types list, which is filtered per zone.",
        `line ${index + 1}`,
      ));
      continue;
    }

    decoded += 1;
    single = t;
    const series = MACHINE_SERIES.find((x) => x.id === t.series);
    const family = MEMORY_FAMILIES.find((x) => x.id === t.family);

    // --- THE finding: the architecture is a letter ---------------------------------
    if (series?.arm === true) {
      findings.push(f(
        "MACHINE-ARM", "high", "validity",
        `${t.raw} is ARM, not x86`,
        t.raw,
        `The ${t.series} series runs on ${series.processor}. x86 binaries do not run, every container image needs an arm64 build, and any agent or driver installed from a vendor's x86 repository will not install. It is usually cheaper per vCPU, which is why it gets chosen without the architecture being noticed, and ${t.series === "t2a" ? "t2d, which sits next to it in every list, is x86" : "the series without the trailing a is x86"}.`,
        "Confirm every image, package and agent has an arm64 build before moving. A multi-arch container image hides this until something in a base layer is not.",
      ));
    }

    if (t.isSharedCore) {
      findings.push(f(
        "MACHINE-SHARED-CORE", "medium", "reliability",
        `${t.raw} is shared-core, so the vCPU is fractional and bursting`,
        t.raw,
        "It is not a small version of a standard instance, it is a different product: a fraction of a vCPU with the ability to burst above it for a while. Sustained load falls back to the baseline, and the baseline is well below one core. Anything measured on it measures the burst rather than the steady state.",
        "For anything with a constant load, the smallest standard size costs more and behaves predictably. Shared-core is right for something idle most of the time.",
      ));
    }

    if (t.series === "e2" && !t.isSharedCore) {
      findings.push(f(
        "MACHINE-E2-NO-CPU-PLATFORM", "info", "reliability",
        `${t.raw} has no guaranteed CPU platform`,
        t.raw,
        "The e2 series runs on whichever host is available, Intel or AMD, and the platform is not selectable. So benchmarks vary between instances of the same type, and anything depending on a specific instruction set extension may or may not find it.",
        "Use n2, n2d or a c series when the CPU platform matters. e2 is the right choice when price is the thing being optimised.",
      ));
    }

    // --- custom types and their band --------------------------------------------------
    if (t.isCustom && t.vcpus !== undefined && t.memoryMb !== undefined) {
      if (t.memoryMb % CUSTOM_MEMORY_STEP_MB !== 0) {
        findings.push(f(
          "MACHINE-CUSTOM-MEMORY-STEP", "critical", "validity",
          `${t.memoryMb} MB is not a multiple of ${CUSTOM_MEMORY_STEP_MB}`,
          t.raw,
          "Custom memory is allocated in 256 MB increments and anything else is rejected. Asking for 8000 MB rather than 8192 is the common way to hit it, because 8000 looks like a round number and is not one here.",
          `Round to a multiple of ${CUSTOM_MEMORY_STEP_MB}: ${Math.round(t.memoryMb / CUSTOM_MEMORY_STEP_MB) * CUSTOM_MEMORY_STEP_MB} MB.`,
        ));
      }
      const gbPerVcpu = t.memoryMb / 1024 / t.vcpus;
      if (gbPerVcpu > CUSTOM_MAX_GB_PER_VCPU) {
        findings.push(f(
          "MACHINE-EXTENDED-MEMORY", "high", "cost",
          `${gbPerVcpu.toFixed(1)} GB per vCPU is above the ${CUSTOM_MAX_GB_PER_VCPU} GB band, so this is extended memory`,
          t.raw,
          "Memory above the band is available and is billed at a higher rate than memory inside it, which is what the -ext suffix marks. So the same total memory costs more here than it would on a size with more vCPUs, and the vCPUs might be cheaper than the premium.",
          `Compare against a highmem type or a custom type with more vCPUs: ${Math.ceil((t.memoryMb / 1024) / CUSTOM_MAX_GB_PER_VCPU)} vCPUs would hold this memory inside the band.`,
          `${t.memoryMb} MB over ${t.vcpus} vCPUs`,
        ));
      } else if (gbPerVcpu < CUSTOM_MIN_GB_PER_VCPU) {
        findings.push(f(
          "MACHINE-CUSTOM-TOO-LITTLE-MEMORY", "critical", "validity",
          `${gbPerVcpu.toFixed(2)} GB per vCPU is below the ${CUSTOM_MIN_GB_PER_VCPU} GB minimum`,
          t.raw,
          "There is a floor as well as a ceiling on the memory band, and a custom type below it is rejected rather than created.",
          `Ask for at least ${Math.ceil(t.vcpus * CUSTOM_MIN_GB_PER_VCPU * 1024 / CUSTOM_MEMORY_STEP_MB) * CUSTOM_MEMORY_STEP_MB} MB for ${t.vcpus} vCPUs.`,
        ));
      }
      if (t.vcpus > 1 && t.vcpus % 2 !== 0) {
        findings.push(f(
          "MACHINE-CUSTOM-ODD-VCPUS", "high", "validity",
          `${t.vcpus} vCPUs is not allowed on a custom type`,
          t.raw,
          "Above 1, a custom machine type takes an even number of vCPUs. An odd count is rejected, and 3 or 5 is what somebody asks for when sizing from a measured utilisation figure.",
          `Use ${t.vcpus + 1} vCPUs.`,
        ));
      }
      if (t.series === "c2" || t.series === "c2d" || t.series.startsWith("m")) {
        findings.push(f(
          "MACHINE-NO-CUSTOM", "critical", "validity",
          `The ${t.series} series does not support custom machine types`,
          t.raw,
          "Custom types exist on the general purpose series, e2, n1, n2 and n2d. The compute optimised and memory optimised series offer predefined sizes only, and a custom name against them is rejected.",
          "Use a predefined size in this series, or a custom type on n2 or n2d.",
        ));
      }
    }

    if (series === undefined) {
      findings.push(f(
        "MACHINE-UNKNOWN-SERIES", "medium", "validity",
        `"${t.series}" is not a series this page knows`,
        t.raw,
        "Google adds series regularly, so a newer one may simply not be listed here. It is also how a typo looks, and the two are indistinguishable from the name alone.",
        "Check gcloud compute machine-types list --zones ZONE, which is the authoritative list and is filtered to what exists where you are deploying.",
      ));
    }
    if (family === undefined && !t.isCustom && !t.isSharedCore) {
      findings.push(f(
        "MACHINE-UNKNOWN-FAMILY", "medium", "validity",
        `"${t.family}" is not a memory family this page knows`,
        t.raw,
        "The families are standard, highcpu, highmem, megamem, ultramem and custom.",
        "Check the spelling, or the type against gcloud compute machine-types list.",
      ));
    }

    const memory = t.isCustom && t.memoryMb !== undefined
      ? `${(t.memoryMb / 1024).toFixed(1)} GB`
      : family?.gbPerVcpu !== undefined && t.vcpus !== undefined
        ? `about ${family.gbPerVcpu * t.vcpus} GB`
        : "fractional";
    rows.push(`  ${t.raw.padEnd(24)} ${series?.label ?? "unknown series"}, ${series?.processor ?? "unknown processor"}, ${t.vcpus ?? "shared"} vCPU${t.vcpus === 1 ? "" : "s"}, ${memory}`);
  }

  if (decoded === 0) {
    return {
      verdict: { ok: false, title: "Nothing recognised", detail: "Expected names such as n2-standard-8, e2-medium or e2-custom-4-8192, one per line." },
      findings,
    };
  }

  const detail = decoded === 1 && single !== undefined
    ? (() => {
      const series = MACHINE_SERIES.find((x) => x.id === single!.series);
      const family = MEMORY_FAMILIES.find((x) => x.id === single!.family);
      return [
        "",
        `  Series      ${single!.series}  ${series?.label ?? "unknown"}`,
        `  Processor   ${series?.processor ?? "unknown"}`,
        `  Family      ${single!.family}  ${family?.note ?? ""}`,
        `  vCPUs       ${single!.vcpus ?? "fractional, shared core"}`,
        ...(single!.memoryMb !== undefined ? [`  Memory      ${single!.memoryMb} MB, ${(single!.memoryMb / 1024 / (single!.vcpus ?? 1)).toFixed(2)} GB per vCPU`] : []),
        `  Notes       ${series?.note ?? ""}`,
      ];
    })()
    : [];

  const serious = findings.filter((x) => x.severity === "critical" || x.severity === "high").length;
  return {
    verdict: {
      ok: true,
      title: serious > 0
        ? `${serious} thing${serious === 1 ? "" : "s"} about ${decoded === 1 ? "this type" : "these types"} worth knowing before deploying`
        : `${decoded} machine type${decoded === 1 ? "" : "s"} decoded`,
      detail: "The name is read, not the API. Whether the type exists in your zone, whether quota allows it, and what it costs there, are questions for gcloud compute machine-types list.",
    },
    findings,
    formatted: [...rows, ...detail].join("\n"),
    formattedLabel: "Machine types",
  };
}
