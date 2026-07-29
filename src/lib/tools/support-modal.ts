// The support modal: pick an amount, then hand off to the checkout page.
//
// Built on the native <dialog> element rather than a hand-rolled overlay. That
// is not laziness, it is the difference between correct and nearly correct:
// showModal() gives the focus trap, the ESC handler, the top layer and the
// inert background for free, and every hand-written version of those gets at
// least one of them wrong. The only thing it does not give is backdrop-click to
// dismiss, which is the one behaviour added below.
//
// Progressive enhancement is deliberate. Every trigger is a real <a> pointing
// at the pay-what-you-want URL, and this script intercepts the click. With no
// JavaScript, or if this module fails to load, the button is still a working
// link to a page where somebody can pay. The modal is an improvement on that
// path, never a prerequisite for it.
//
// Nothing here loads a payment script. The visitor stays on a static page until
// they click confirm, at which point they leave for the processor's own domain.
// That is what keeps the "nothing you do here is uploaded" promise true on a
// page that is, unavoidably, about money.

import {
  formatAmount,
  resolveAmount,
  type SupportTier,
} from "./support-amount";

export interface SupportModalConfig {
  tiers: SupportTier[];
  fallbackUrl: string;
  symbol: string;
}

export function mountSupportModal(
  root: HTMLElement,
  config: SupportModalConfig,
): void {
  const dialog = root as HTMLDialogElement;
  const input = root.querySelector<HTMLInputElement>("[data-support-input]");
  const confirm = root.querySelector<HTMLAnchorElement>("[data-support-confirm]");
  const message = root.querySelector<HTMLElement>("[data-support-message]");
  const presets = Array.from(
    root.querySelectorAll<HTMLButtonElement>("[data-support-preset]"),
  );

  if (input === null || confirm === null || message === null) return;

  // If <dialog> is not supported the triggers stay plain links, which is
  // exactly the no-JavaScript path and needs no extra handling.
  if (typeof dialog.showModal !== "function") return;

  const confirmLabel = confirm.querySelector<HTMLElement>("[data-support-confirm-label]");

  function sync(): void {
    const state = resolveAmount(
      input!.value,
      config.tiers,
      config.fallbackUrl,
      config.symbol,
    );

    const usable = state.url !== null;
    confirm!.setAttribute("aria-disabled", usable ? "false" : "true");
    confirm!.classList.toggle("pointer-events-none", !usable);
    confirm!.classList.toggle("opacity-40", !usable);
    if (usable) confirm!.href = state.url!;
    else confirm!.removeAttribute("href");

    if (confirmLabel !== null) {
      confirmLabel.textContent =
        state.cents === null
          ? "Continue"
          : `Continue with ${formatAmount(state.cents, config.symbol)}`;
    }

    const text = state.error ?? state.note ?? "";
    message!.textContent = text;
    message!.hidden = text === "";
    message!.classList.toggle("text-rose-600", state.error !== null);
    message!.classList.toggle("text-ink-500", state.error === null);

    // Highlight whichever preset matches what is currently typed, including
    // when it was typed by hand rather than clicked.
    for (const preset of presets) {
      const active =
        state.cents !== null &&
        Math.round(Number(preset.dataset.supportPreset) * 100) === state.cents;
      preset.setAttribute("aria-pressed", active ? "true" : "false");
      preset.classList.toggle("border-brand-500", active);
      preset.classList.toggle("bg-brand-50", active);
      preset.classList.toggle("text-brand-700", active);
      preset.classList.toggle("border-ink-200", !active);
      preset.classList.toggle("text-ink-700", !active);
    }
  }

  for (const preset of presets) {
    preset.addEventListener("click", () => {
      input.value = preset.dataset.supportPreset ?? "";
      sync();
      input.focus();
      input.select();
    });
  }

  input.addEventListener("input", sync);

  // Enter in the amount box should confirm, not submit anything. There is no
  // form here precisely because there is nowhere on this site to submit to.
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && confirm.getAttribute("aria-disabled") === "false") {
      event.preventDefault();
      confirm.click();
    }
  });

  for (const closer of Array.from(
    root.querySelectorAll<HTMLElement>("[data-support-close]"),
  )) {
    closer.addEventListener("click", () => dialog.close());
  }

  // Backdrop click. The dialog fills the top layer, so a click whose target is
  // the dialog itself landed outside the panel inside it.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  for (const trigger of Array.from(
    document.querySelectorAll<HTMLElement>("[data-support-open]"),
  )) {
    trigger.addEventListener("click", (event) => {
      // Leave modified clicks alone so "open in new tab" on the fallback link
      // keeps working the way the visitor expects.
      const mouse = event as MouseEvent;
      if (mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.button > 0) {
        return;
      }
      event.preventDefault();
      sync();
      dialog.showModal();
      input.focus();
      input.select();
    });
  }

  sync();
}
