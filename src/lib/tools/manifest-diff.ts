// Behaviour for the two-pane manifest diff.
//
// The markup contract is the data-diff-* attributes in ManifestDiff.astro. The
// comparison itself is k8s-diff.ts, which is pure and is where the logic is
// tested. This file only moves text around and reuses the shared finding
// renderer so the cards look the same as every other tool's.

import { renderFindings, renderVerdict } from "./findings";
import { diffManifests } from "./k8s-diff";

export const mountManifestDiff = (root: HTMLElement): void => {
  const q = <T extends HTMLElement>(name: string) =>
    root.querySelector<T>(`[data-diff-${name}]`);

  const before = q<HTMLTextAreaElement>("before");
  const after = q<HTMLTextAreaElement>("after");
  const results = q("results");
  const verdictHost = q("verdict");
  const output = q("output");
  const note = q("note");
  const list = q<HTMLUListElement>("list");

  if (!before || !after || !results || !list) return;

  let current = "";

  const run = () => {
    if (before.value.trim() === "" && after.value.trim() === "") {
      before.focus();
      return;
    }

    const result = diffManifests(before.value, after.value);
    current = result.formatted ?? "";

    results.hidden = false;
    if (verdictHost) renderVerdict(verdictHost, result.verdict);
    if (output) output.textContent = current;
    if (note) {
      note.textContent = result.formattedNote ?? "";
      note.hidden = !result.formattedNote;
    }

    renderFindings(list, result.findings);
    results.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  q("run")?.addEventListener("click", run);

  // Swapping is genuinely useful: "what did I remove" and "what did I add" are
  // the same comparison read in opposite directions.
  q("swap")?.addEventListener("click", () => {
    const held = before.value;
    before.value = after.value;
    after.value = held;
    if (!results.hidden) run();
  });

  for (const field of [before, after]) {
    field.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        run();
      }
    });
  }

  const copy = q<HTMLButtonElement>("copy");
  copy?.addEventListener("click", async () => {
    const original = copy.textContent;
    try {
      await navigator.clipboard.writeText(current);
      copy.textContent = "Copied";
    } catch {
      copy.textContent = "Copy failed";
    }
    window.setTimeout(() => {
      copy.textContent = original;
    }, 1800);
  });
};
