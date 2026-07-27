// Behaviour for the reference pages.
//
// The reference pages (pod exit codes, CrashLoopBackOff, pod status) answer a
// question nobody wants to read a page for: they arrived from a search for
// "kubernetes 137" and want one row. So the whole page is a filter box over a
// table, the filter runs on every keystroke, and it matches every column
// rather than just the first, because people paste an error message, not a
// code.
//
// Markup lives in components/ReferenceTable.astro. This file is only the
// filtering, wired through data-reference-* attributes, the same split the
// workbench and the generators use.
//
// Everything goes through textContent. The filter string is user input and is
// reflected back in the "no matches" message, so it is treated exactly as
// carefully as anything a tool analyzes.

export interface ReferenceMountOptions {
  root: HTMLElement;
}

/** Fold case and strip punctuation so "OOMKilled" matches "oom killed". */
const normalise = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const mountReference = ({ root }: ReferenceMountOptions): void => {
  const input = root.querySelector<HTMLInputElement>("[data-reference-search]");
  const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-reference-row]"));
  const empty = root.querySelector<HTMLElement>("[data-reference-empty]");
  const count = root.querySelector<HTMLElement>("[data-reference-count]");
  const groups = Array.from(root.querySelectorAll<HTMLElement>("[data-reference-group]"));

  if (!input || rows.length === 0) return;

  // Precompute once. These pages have a few dozen rows and the filter runs on
  // every keystroke, so normalising in the loop would be wasted work.
  const haystacks = new Map<HTMLElement, string>();
  for (const row of rows) haystacks.set(row, normalise(row.textContent ?? ""));

  const total = rows.length;

  const apply = () => {
    const query = normalise(input.value);
    // Every whitespace-separated term must match, so "137 oom" narrows rather
    // than widening. Matching any term makes a two-word query useless.
    const terms = query === "" ? [] : query.split(" ").filter(Boolean);

    let shown = 0;
    for (const row of rows) {
      const haystack = haystacks.get(row) ?? "";
      const visible = terms.every((term) => haystack.includes(term));
      row.hidden = !visible;
      if (visible) shown += 1;
    }

    // A group heading with nothing under it reads as a bug, so hide it too.
    for (const group of groups) {
      const anyVisible = Array.from(
        group.querySelectorAll<HTMLElement>("[data-reference-row]"),
      ).some((row) => !row.hidden);
      group.hidden = !anyVisible;
    }

    if (empty) empty.hidden = shown > 0;
    if (count) {
      count.textContent =
        terms.length === 0
          ? `${total} entries`
          : `${shown} of ${total} entries`;
    }
  };

  input.addEventListener("input", apply);

  // Deep links: /kubernetes-exit-code-reference/#137 pre-fills the filter, so
  // a link from a blog post or an internal runbook lands on the one row.
  const fromHash = decodeURIComponent(window.location.hash.replace(/^#/, ""));
  if (fromHash !== "") {
    input.value = fromHash;
  }

  apply();
};
