// Adapter between an analyzer and the form generator mount.
//
// Six tools on this site are a FORM, not a textarea: their input is a fixed set
// of choices rather than a document you paste. Those belong on `SpecForm.astro`
// and `mountFormGenerator`, which want `generate -> string` and
// `notes -> string[]`, while every analyzer here returns an `AnalysisResult`.
//
// Rather than write those tools twice, the form path serialises its fields into
// exactly the `key: value` text the analyzer already parses, and this file turns
// the result back into the three things the mount wants. The engine, and every
// assertion covering it, is untouched: the form is a different way of typing the
// same input, not a second implementation of the same rules.

import type { AnalysisResult, Finding } from "./findings";
import { SEVERITY_LABEL } from "./findings";

/** Serialise form fields to the `key: value` lines an analyzer parses. */
export const toParams = (pairs: Array<[string, string | number | boolean]>): string =>
  pairs
    .filter(([, v]) => v !== "" && v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${typeof v === "boolean" ? (v ? "yes" : "no") : v}`)
    .join("\n");

/**
 * The marker a note carries when the finding behind it is worth acting on.
 * `mountFormGenerator` has no severity concept, so it goes in the text.
 */
export const WARN = "!";

const noteFor = (f: Finding): string =>
  `${f.severity === "critical" || f.severity === "high" ? WARN + " " : ""}` +
  `${SEVERITY_LABEL[f.severity]}: ${f.title}. ${f.fix}`;

/**
 * The generated artefact, or the verdict when a tool has no artefact to emit.
 *
 * A calculator's `formatted` panel IS its answer, so it is used directly. A
 * validator with nothing to generate falls back to its verdict, because an
 * empty output panel reads as a broken page rather than as a clean result.
 */
export const reportOutput = (result: AnalysisResult): string => {
  if (result.formatted !== undefined && result.formatted.trim() !== "") {
    return result.formatted;
  }
  return `${result.verdict.title}\n\n${result.verdict.detail}\n`;
};

/** Findings as note lines, most severe first, already sorted by the analyzer. */
export const reportNotes = (result: AnalysisResult): string[] => [
  `${result.verdict.title} — ${result.verdict.detail}`,
  ...result.findings.map(noteFor),
];

/**
 * What the validation strip shows. `findings` counts only the ones that would
 * change what you do, so an info note does not turn the strip amber.
 */
export const reportValidation = (
  result: AnalysisResult,
): { ok: boolean; findings: number } => ({
  ok: result.verdict.ok,
  findings: result.findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length,
});
