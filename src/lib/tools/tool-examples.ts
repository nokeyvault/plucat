// Loading a worked example into the tool above it.
//
// Deliberately tiny, and deliberately reading the sample out of the DOM rather
// than out of a data attribute. The `<pre>` is the single source of truth: it is
// visible, selectable and copyable, so somebody with JavaScript disabled, or a
// reader who just wants the text, gets the same thing the button loads. A copy
// in a data attribute would be a second source that could drift from the one on
// screen.

export function mountToolExamples(root: HTMLElement): void {
  const input = document.querySelector<HTMLTextAreaElement>("[data-tool-input]");
  const run = document.querySelector<HTMLButtonElement>("[data-tool-run]");
  if (input === null) return;

  for (const button of Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-example-load]"),
  )) {
    button.addEventListener("click", () => {
      const sample = button
        .closest("[data-example]")
        ?.querySelector<HTMLElement>("[data-example-input]");
      if (sample === null || sample === undefined) return;

      input.value = sample.textContent ?? "";
      // Some tools recompute on input rather than on the button, so fire both.
      input.dispatchEvent(new Event("input", { bubbles: true }));
      run?.click();

      // Send the reader back to the tool, which is above this section. Without
      // this the result appears off-screen and the button looks like it did
      // nothing, which is the whole reason someone clicks it twice.
      input.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }
}
