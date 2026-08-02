// Scratch harness for the two capacity calculators. Not part of the build.
//
// Run:
//   npx tsx src/lib/tools/__check-capacity.ts
//
// Or every harness at once, which is what the deploy script does:
//   npm run harness
//
// This used to need an esbuild bundle with --define:import.meta.env='{}',
// because importing a value from findings.ts pulls in src/consts.ts, which
// read import.meta.env at module load. src/consts.ts now reads it with an
// optional chain, so a plain runner works.
//
// The generators are driven from their own exported schemas, which is the test
// the engine README asks for, because it also catches a schema and a readSpec
// that have drifted apart.

import type { Diagram } from "./diagram";
import type { SpecSection } from "./spec-form";
import {
  CAPACITY_SECTIONS,
  MAXPODS_SECTIONS,
  capacityDiagram,
  capacityNotes,
  generateCapacityReport,
  generateMaxPodsReport,
  maxPodsNotes,
  readCapacitySpec,
  readMaxPodsSpec,
} from "./k8s-capacity";

let failures = 0;
let checks = 0;

const check = (label: string, condition: boolean, detail = ""): void => {
  checks += 1;
  if (condition) return;
  failures += 1;
  console.log(`FAIL  ${label}${detail === "" ? "" : `\n      ${detail}`}`);
};

// --- driving the forms from their schemas ----------------------------------

type Overrides = Record<string, string | number | null>;

/**
 * The FormData a browser would submit for these sections, with overrides.
 *
 * An unchecked checkbox is absent from FormData rather than false, so the
 * checkbox branch has to omit rather than send "". `null` in the overrides means
 * "leave this field out entirely", which is how a cleared text input arrives.
 */
const formDataFor = (sections: SpecSection[], overrides: Overrides = {}): FormData => {
  const data = new FormData();
  for (const section of sections) {
    for (const field of section.fields) {
      const override = Object.prototype.hasOwnProperty.call(overrides, field.name)
        ? overrides[field.name]
        : undefined;

      if (field.type === "checkbox") {
        const on = override === undefined ? field.checked === true : override !== null;
        if (on) data.append(field.name, "on");
        continue;
      }

      const value = override === undefined ? field.value : override;
      if (value === null) continue;
      data.append(field.name, value === undefined ? "" : String(value));
    }
  }
  return data;
};

const capacitySpec = (overrides: Overrides = {}) =>
  readCapacitySpec(formDataFor(CAPACITY_SECTIONS, overrides));

const maxPodsSpec = (overrides: Overrides = {}) =>
  readMaxPodsSpec(formDataFor(MAXPODS_SECTIONS, overrides));

// --- the two validate() implementations, mirrored from the pages -----------
//
// These are copies of the FINDINGS tables in
// src/pages/kubernetes-node-capacity-calculator.astro and
// src/pages/kubernetes-max-pods-calculator.astro. A page's <script> cannot be
// imported from here, so a copy is the only way to assert the markers still
// fire. If a marker below stops matching, the page is silently showing a green
// tick, which is the whole reason these assertions exist.

const CAPACITY_FINDINGS = [
  "# Nothing was calculated",
  "Not one of these pods fits on this node",
  "bound by pod slots",
];

const MAXPODS_FINDINGS = ["bound by the address ceiling", "short by"];

const validateFrom = (markers: string[]) => (output: string) => ({
  ok: output.trim() !== "",
  findings: markers.filter((marker) => output.includes(marker)).length,
});

const validateCapacity = validateFrom(CAPACITY_FINDINGS);
const validateMaxPods = validateFrom(MAXPODS_FINDINGS);

// --- diagram invariants ----------------------------------------------------

const MI = 1024 ** 2;
const GI = 1024 ** 3;

/** The byte count behind an `end` label like "16Gi advertised". Null if rounded. */
const parseEnd = (end: string): number | null => {
  const match = /^(\d+(?:\.\d+)?)(Gi|Mi|Ki)? advertised$/.exec(end);
  if (!match) return null;
  const unit = match[2] === "Gi" ? GI : match[2] === "Mi" ? MI : match[2] === "Ki" ? 1024 : 1;
  return Number(match[1]) * unit;
};

/**
 * Every segment positive, and the bar summing to exactly the advertised total.
 *
 * Both are the things the engine README says to keep right about a diagram:
 * zero-size segments filtered out so the bar has no empty labelled blocks, and
 * clamped against the total so nothing goes negative or overflows.
 */
const checkDiagram = (label: string, diagram: Diagram | null): void => {
  if (diagram === null) return;

  const bars: Array<[string, Diagram["segments"]]> = [
    [`${label} memory bar`, diagram.segments],
  ];
  if (diagram.zoom) bars.push([`${label} cpu bar`, diagram.zoom.segments]);

  for (const [name, segments] of bars) {
    check(`${name}: has segments`, segments.length > 0);
    for (const segment of segments) {
      check(
        `${name}: segment "${segment.label}" positive and finite`,
        Number.isFinite(segment.size) && segment.size > 0,
        `size=${segment.size}`,
      );
    }
  }

  const total = parseEnd(diagram.end);
  if (total === null) return;
  const sum = diagram.segments.reduce((acc, segment) => acc + segment.size, 0);
  check(
    `${label} memory bar sums to the advertised total`,
    Math.abs(sum - total) < 1,
    `sum=${sum} total=${total} end=${diagram.end}`,
  );
};

// U+2014 is the em dash, written as an escape so the character itself never
// appears in this repository. The house rule is that it appears nowhere, and a
// detector that has to contain the thing it detects is not a reason to break it.
const BAD_TEXT = ["NaN", "undefined", "Infinity", "\u2014", "&mdash;"];

/**
 * No arithmetic leaked into the prose, and no em dash anywhere.
 *
 * `injected` is the fuzz value that produced this text. A marker contained in it
 * is skipped, because the reports echo the instance type and the field names
 * back: feeding the literal string "NaN" through a select and then finding "NaN"
 * in the output is the tool quoting the visitor, not arithmetic going wrong.
 */
const checkText = (label: string, text: string, injected = ""): void => {
  for (const bad of BAD_TEXT) {
    if (injected.includes(bad)) continue;
    check(`${label}: no "${bad}"`, !text.includes(bad));
  }
};

// --- node capacity ---------------------------------------------------------

{
  const spec = capacitySpec();
  const report = generateCapacityReport(spec);
  const notes = capacityNotes(spec);
  const diagram = capacityDiagram(spec);

  check("capacity defaults: report is not empty", report.trim() !== "");
  check(
    "capacity defaults: report is the worked calculation",
    report.startsWith("# Node capacity, worked from the numbers in the form."),
  );
  check(
    "capacity defaults: report says nothing was measured",
    report.includes("This is arithmetic, not a measurement. No cluster was contacted."),
  );
  checkText("capacity defaults report", report);
  notes.forEach((note, i) => checkText(`capacity defaults note ${i}`, note));
  check("capacity defaults: notes present", notes.length >= 5);

  // The figures the explainer copy quotes. 16Gi, EKS at 110 pods, so
  // 255 + 11 x 110 = 1465Mi reserved and a 100Mi eviction threshold.
  check(
    "capacity defaults: allocatable is 14819Mi",
    report.includes("14819Mi"),
    report,
  );
  check("capacity defaults: 7 pods fit, bound by CPU", report.includes("bound by CPU"));
  check("capacity defaults: stranded memory is 7151Mi", report.includes("7151Mi"));
  check("capacity defaults: 1465Mi reserved", report.includes("-1465Mi"));

  check("capacity defaults: diagram drawn", diagram !== null);
  checkDiagram("capacity defaults", diagram);

  const result = validateCapacity(report);
  check(
    "capacity defaults: feasible plan validates clean",
    result.ok && result.findings === 0,
    JSON.stringify(result),
  );
}

{
  // Nothing fits: a 100Gi pod on a 16Gi node.
  const spec = capacitySpec({ podMemory: "100Gi" });
  const report = generateCapacityReport(spec);
  const result = validateCapacity(report);

  check(
    "capacity: nothing fits is reported",
    report.includes("Not one of these pods fits on this node"),
  );
  check(
    "capacity: nothing fits counts as one finding",
    result.ok && result.findings === 1,
    JSON.stringify(result),
  );
  checkText("capacity nothing-fits report", report);
  checkDiagram("capacity nothing fits", capacityDiagram(spec));
  check(
    "capacity: nothing fits still draws a diagram",
    capacityDiagram(spec) !== null,
  );
}

{
  // A reservation larger than the node. Allocatable clamps to zero rather than
  // going negative, and the diagram must not produce a negative segment.
  const spec = capacitySpec({
    reservation: "manual",
    kubeReservedMemory: "100Gi",
    kubeReservedCpu: "40",
    systemReservedMemory: "8Gi",
    systemReservedCpu: "8",
  });
  const report = generateCapacityReport(spec);
  const diagram = capacityDiagram(spec);

  check("capacity: over-reserved report is not empty", report.trim() !== "");
  checkText("capacity over-reserved report", report);
  check(
    "capacity: over-reserved allocatable is zero",
    /allocatable\s+0m\s+0\s/.test(report),
    report,
  );
  checkDiagram("capacity over-reserved", diagram);
  check(
    "capacity: over-reserved bar is one clamped reserved block",
    diagram !== null && diagram.segments.length === 1 && diagram.segments[0].size === 16 * GI,
    JSON.stringify(diagram?.segments.map((s) => [s.label, s.size])),
  );
}

{
  // A quantity the parser refuses. "16GB" is the canonical one: it is not a
  // Kubernetes suffix, and the API server rejects it too.
  const spec = capacitySpec({ nodeMemory: "16GB" });
  const report = generateCapacityReport(spec);
  const notes = capacityNotes(spec);
  const result = validateCapacity(report);

  check(
    "capacity: 16GB is refused rather than guessed",
    report.startsWith("# Nothing was calculated, because a value could not be read."),
  );
  check(
    "capacity: the refusal is one finding, not a parse failure on our side",
    result.ok && result.findings === 1,
    JSON.stringify(result),
  );
  check("capacity: the notes name the field", notes.some((n) => n.startsWith("Memory:")));
  check("capacity: no diagram without numbers", capacityDiagram(spec) === null);
  checkText("capacity refused report", report);
}

{
  // Pod slots binding first: --max-pods 8 with 6 DaemonSet pods leaves 2.
  const spec = capacitySpec({ maxPods: 8, podCpu: "100m", podMemory: "100Mi" });
  const report = generateCapacityReport(spec);
  const result = validateCapacity(report);

  check("capacity: pod slots bind", report.includes("bound by pod slots"));
  check(
    "capacity: the pod ceiling binding is one finding",
    result.ok && result.findings === 1,
    JSON.stringify(result),
  );
  checkDiagram("capacity pod slots", capacityDiagram(spec));
}

{
  // A BestEffort pod has no request, so only the slot count constrains it. The
  // lib treats a zero request as no limit rather than dividing by zero.
  const spec = capacitySpec({ podCpu: null, podMemory: null });
  const report = generateCapacityReport(spec);
  check("capacity: zero requests read as no limit", report.includes("no limit"));
  checkText("capacity best-effort report", report);
  check(
    "capacity: best effort is bound by pod slots",
    report.includes("bound by pod slots"),
  );
}

{
  // Every reservation formula produces a report and a drawable node.
  for (const reservation of ["eks", "gke", "aks", "manual", "none"]) {
    const spec = capacitySpec({ reservation });
    const report = generateCapacityReport(spec);
    check(`capacity ${reservation}: report is not empty`, report.trim() !== "");
    checkText(`capacity ${reservation} report`, report);
    capacityNotes(spec).forEach((note, i) =>
      checkText(`capacity ${reservation} note ${i}`, note),
    );
    checkDiagram(`capacity ${reservation}`, capacityDiagram(spec));
    const result = validateCapacity(report);
    check(`capacity ${reservation}: validate ok`, result.ok);
  }

  const none = generateCapacityReport(capacitySpec({ reservation: "none" }));
  check(
    "capacity none: no reservation row is printed",
    !none.includes("kube + system reserved"),
  );
}

// --- max pods --------------------------------------------------------------

{
  const spec = maxPodsSpec();
  const report = generateMaxPodsReport(spec);
  const notes = maxPodsNotes(spec);
  const result = validateMaxPods(report);

  check("max pods defaults: report is not empty", report.trim() !== "");
  check(
    "max pods defaults: report says nothing was measured",
    report.includes("This is arithmetic, not a measurement. No cluster was contacted."),
  );
  checkText("max pods defaults report", report);
  notes.forEach((note, i) => checkText(`max pods defaults note ${i}`, note));

  // The figures the explainer copy quotes: m5.large is (3 x 9) + 2 = 29, the
  // node takes 30 addresses, 20 of them need 600, and a /24 holds 251.
  check("max pods defaults: ceiling is 29", report.includes("29 pods"));
  check("max pods defaults: subnet holds 251", report.includes("251"));
  check("max pods defaults: demand is 600", report.includes("600"));
  check("max pods defaults: short by 349", report.includes("349"));
  check(
    "max pods defaults: the ContainerCreating failure is named",
    report.includes("ContainerCreating"),
  );
  check(
    "max pods defaults: both findings fire on the default form",
    result.ok && result.findings === 2,
    JSON.stringify(result),
  );
}

{
  // A configuration that fits: m5.xlarge is 58, the flag matches it, and four
  // nodes at 59 addresses each is 236 against 251 usable.
  const spec = maxPodsSpec({ instanceType: "m5.xlarge", maxPodsFlag: 58, nodes: 4 });
  const report = generateMaxPodsReport(spec);
  const result = validateMaxPods(report);

  check("max pods: 58 is the ceiling", report.includes("58 pods"));
  check("max pods: bound by both equally", report.includes("bound by both, equally"));
  check("max pods: headroom rather than short", report.includes("headroom"));
  check(
    "max pods: a feasible plan validates clean",
    result.ok && result.findings === 0,
    JSON.stringify(result),
  );
  checkText("max pods feasible report", report);
}

{
  // Prefix delegation multiplies the ceiling: (3 x (9 x 16)) + 2 = 434, so the
  // kubelet flag binds instead, and the worst case is 433 addresses per node.
  const spec = maxPodsSpec({ prefixDelegation: 1, nodes: 1, subnetPrefix: 22 });
  const report = generateMaxPodsReport(spec);

  check("max pods: prefix delegation gives 434", report.includes("434"));
  check("max pods: the flag binds after prefix delegation", report.includes("bound by the kubelet flag"));
  check("max pods: worst case is 433 addresses", report.includes("433"));
  check("max pods: steady state is 111 addresses", report.includes("111"));
  checkText("max pods prefix report", report);
}

{
  // Every platform produces a report, and the two that take pod addresses from
  // elsewhere must not claim an address ceiling.
  for (const platform of ["eks", "gke", "aks-azure-cni", "aks-kubenet", "other"]) {
    const spec = maxPodsSpec({ platform });
    const report = generateMaxPodsReport(spec);
    check(`max pods ${platform}: report is not empty`, report.trim() !== "");
    checkText(`max pods ${platform} report`, report);
    maxPodsNotes(spec).forEach((note, i) =>
      checkText(`max pods ${platform} note ${i}`, note),
    );
    check(`max pods ${platform}: validate ok`, validateMaxPods(report).ok);
  }

  const other = generateMaxPodsReport(maxPodsSpec({ platform: "other" }));
  check(
    "max pods other: no address ceiling is claimed",
    other.includes("pod addresses do not come from the node subnet"),
  );
  check(
    "max pods other: the kubelet flag is the only limit",
    other.includes("bound by the kubelet flag") && validateMaxPods(other).findings === 0,
  );

  // kubenet takes one address per node, so the steady state and the worst case
  // are the same number and the report suppresses the worst-case row. The
  // explanation lives in the notes instead.
  const kubenetSpec = maxPodsSpec({ platform: "aks-kubenet" });
  const kubenet = generateMaxPodsReport(kubenetSpec);
  check(
    "max pods kubenet: no address ceiling, and one address per node",
    kubenet.includes("pod addresses do not come from the node subnet") &&
      kubenet.includes("per node"),
  );
  check(
    "max pods kubenet: the route table limit is the one that bites",
    maxPodsNotes(kubenetSpec).some((note) => note.includes("400")),
  );
}

{
  // GKE halves the per-node block: a /24 is 256 addresses and 128 pods, a /25
  // is 64 and caps the node below the kubelet flag.
  const wide = generateMaxPodsReport(maxPodsSpec({ platform: "gke", nodeCidrPrefix: 24 }));
  const narrow = generateMaxPodsReport(maxPodsSpec({ platform: "gke", nodeCidrPrefix: 25 }));

  check("max pods gke /24: 128 pods, so the flag binds", wide.includes("128 pods"));
  check("max pods gke /24: no finding", validateMaxPods(wide).findings === 0);
  check("max pods gke /25: 64 pods", narrow.includes("64 pods"));
  check(
    "max pods gke /25: the block is the binding constraint",
    validateMaxPods(narrow).findings === 1,
    JSON.stringify(validateMaxPods(narrow)),
  );
  check(
    "max pods gke: the pod range is not the node subnet",
    wide.includes("These blocks come out of the cluster pod range, not the node subnet."),
  );
}

// --- fuzz every field in both schemas --------------------------------------
//
// The engine README's rule is to drive each generator from its own exported
// schema and push a hostile value through every field, because that catches a
// schema and a readSpec that have drifted apart as well as the obvious crashes.
// These outputs are reports rather than YAML, so there is nothing to parse back:
// what is asserted instead is that a report still comes out, that it never
// contains NaN, undefined or Infinity, and that the diagram stays drawable.

const HOSTILE = [
  "",
  " ",
  ": ",
  "*",
  "- x",
  "#",
  "16GB",
  "-4",
  "abc",
  "0",
  "0.0001",
  "999999999",
  "1e30",
  "NaN",
  "-1",
  "1Ei",
  "500m",
  "true",
  "a\nb",
];

for (const section of CAPACITY_SECTIONS) {
  for (const field of section.fields) {
    for (const value of HOSTILE) {
      const label = `capacity fuzz ${field.name}=${JSON.stringify(value)}`;
      const spec = capacitySpec({ [field.name]: value });
      let report = "";
      try {
        report = generateCapacityReport(spec);
      } catch (error) {
        check(`${label}: does not throw`, false, String(error));
        continue;
      }
      check(`${label}: report is not empty`, report.trim() !== "");
      checkText(label, report, value);

      try {
        capacityNotes(spec).forEach((note, i) => {
          check(`${label}: note ${i} is a string`, typeof note === "string" && note !== "");
          checkText(`${label} note ${i}`, note, value);
        });
      } catch (error) {
        check(`${label}: notes do not throw`, false, String(error));
      }

      try {
        checkDiagram(label, capacityDiagram(spec));
      } catch (error) {
        check(`${label}: diagram does not throw`, false, String(error));
      }
    }
  }
}

for (const section of MAXPODS_SECTIONS) {
  for (const field of section.fields) {
    for (const value of HOSTILE) {
      const label = `max pods fuzz ${field.name}=${JSON.stringify(value)}`;
      const spec = maxPodsSpec({ [field.name]: value });
      let report = "";
      try {
        report = generateMaxPodsReport(spec);
      } catch (error) {
        check(`${label}: does not throw`, false, String(error));
        continue;
      }
      check(`${label}: report is not empty`, report.trim() !== "");
      checkText(label, report, value);

      try {
        maxPodsNotes(spec).forEach((note, i) => {
          check(`${label}: note ${i} is a string`, typeof note === "string" && note !== "");
          checkText(`${label} note ${i}`, note, value);
        });
      } catch (error) {
        check(`${label}: notes do not throw`, false, String(error));
      }
    }
  }
}

// --- the figures quoted in the module's own header comment -----------------
//
// That comment used to claim the capacity-to-allocatable gap is "15% to 20% on
// a small node". It is not a single percentage at all: on EKS the reservation is
// flat, 255MiB plus 11MiB per pod slot, so the *share* of the node it takes
// shrinks as the node grows. The old figure was wrong at both ends, understating
// a 4Gi node badly and overstating a 16Gi one.
//
// These pin the numbers the corrected comment quotes. A comment nobody can
// verify is how the wrong one survived, and this file is the place to verify it,
// because the alternative is re-deriving it by hand every time somebody reads
// the header.

const gapShare = (nodeMemoryGi: number, reservation: string): number => {
  const report = generateCapacityReport(
    capacitySpec({
      nodeCpu: "4",
      nodeMemory: `${nodeMemoryGi}Gi`,
      reservation,
      maxPods: 110,
      daemonSetPods: 0,
      daemonSetCpu: "",
      daemonSetMemory: "",
      podCount: 0,
    }),
  );
  // The report prints the share on its "gone before you start" line, which is
  // the same number a visitor reads, so this asserts the output rather than a
  // private recalculation of it.
  const line = report.split("\n").find((l) => l.includes("gone before you start"));
  // The line carries CPU then memory, e.g. "80m (2%)  1465Mi (9%)". The last
  // percentage is the memory one, which is the figure the header quotes.
  const memoryPercent = line ? [...line.matchAll(/\((\d+(?:\.\d+)?)%\)/g)].at(-1)?.[1] : undefined;
  return memoryPercent === undefined ? NaN : Number(memoryPercent);
};

const eks4 = gapShare(4, "eks");
const eks8 = gapShare(8, "eks");
const eks16 = gapShare(16, "eks");

check(
  "EKS: the allocatable gap shrinks as the node grows, it is not one percentage",
  eks4 > eks8 && eks8 > eks16,
  `4Gi ${eks4}%, 8Gi ${eks8}%, 16Gi ${eks16}%`,
);
check(
  "EKS 4Gi is around 36%, not the 15-20% the header used to claim",
  eks4 >= 34 && eks4 <= 38,
  `${eks4}%`,
);
check("EKS 8Gi is around 18%", eks8 >= 16 && eks8 <= 20, `${eks8}%`);
check("EKS 16Gi is around 9%", eks16 >= 8 && eks16 <= 11, `${eks16}%`);

// The regressive schedule takes a different shape, which is the other half of
// why no single number was ever going to be right.
const gke4 = gapShare(4, "gke");
const gke16 = gapShare(16, "gke");
check(
  "GKE is regressive and also shrinks with node size",
  gke4 > gke16,
  `4Gi ${gke4}%, 16Gi ${gke16}%`,
);

// --- observations rather than assertions -----------------------------------
//
// k8s-capacity.ts is read-only for this change, so anything found in it that is
// odd but harmless is printed rather than asserted.

const hugeGke = generateMaxPodsReport(
  maxPodsSpec({ platform: "gke", nodeCidrPrefix: 16, nodes: 100000 }),
);
if (/\/-\d/.test(hugeGke)) {
  console.log(
    "NOTE  gke, /16 per node x 100000 nodes prints a negative prefix, because\n" +
      "      32 - ceil(log2(demand)) goes below zero past 2^32 addresses. Not\n" +
      "      reachable from the form's own limits in any realistic combination.",
  );
}

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) {
  console.log(`${failures} FAILED`);
  // Reached through globalThis because this project's types are the browser
  // ones: there is no @types/node here, and the harness only runs under node.
  const host = globalThis as { process?: { exitCode?: number } };
  if (host.process) host.process.exitCode = 1;
}
