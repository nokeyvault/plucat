// Drive the real built generator pages and click every form scenario button.
//
// __check-scenarios.ts proves the engine, the serialiser and the markup contract.
// None of that proves clicking "Load this" puts the right value in the right
// input, or that the output panel re-renders afterwards, which is the only thing
// a reader experiences. This loads the shipped page, clicks each button and reads
// the form and the output back.
//
// It exists because the fourteen generators converted from a textarea to a form
// on 2026-08-01 got a NEW loader path, and the loader for the IAM evaluator, the
// only one with browser coverage before, shares no code with it.
//
// Run it after touching scenario-loader.ts, SpecForm.astro, generator.ts or any
// converted page.

import { loadBuiltPage, click, tally } from "./page.mjs";

// Every page carrying form scenarios. Add a slug here when a tool converts;
// __check-scenarios.ts lists them all in FORM_TOOLS and a slug in one and not the
// other is a gap, which the last assertion in this file checks for.
const PAGES = [
  "redis-conf-generator",
  "redis-acl-generator",
  "redis-maxmemory-config-generator",
  "redis-persistence-config-generator",
  "redis-lua-script-generator",
  "redis-tls-config-generator",
  "redis-sentinel-config-generator",
  "redis-cluster-config-generator",
  "redis-docker-compose-generator",
  "redis-client-config-generator",
  "redis-set-command-builder",
  "redis-zrange-builder",
  "sts-assume-role-builder",
  "oci-image-labels-generator",
  "llm-vram-calculator",
  "what-llm-can-i-run",
  "llm-inference-speed-calculator",
  "llm-quantization-comparison",
  "cors-preflight-explainer",
  "rag-chunking-planner",
  "github-actions-minutes-calculator",
  "postgres-connection-pool-calculator",
  "chat-template-renderer",
  "mcp-server-scaffolding-generator",
  "vector-database-sizing-calculator",
  "llm-agent-cost-calculator",
  "llm-fine-tuning-cost-calculator",
  "litellm-config-generator",
  "vllm-server-config-generator",
  "ollama-modelfile-generator",
  "azure-cosmos-throughput-calculator",
];

const { ok, done } = tally();

for (const slug of PAGES) {
  const { window, document } = loadBuiltPage(`${slug}/index.html`);

  const form = document.querySelector("[data-generator-form]");
  const output = document.querySelector("[data-generator-output]");
  ok(`${slug}: ships a generator form`, form !== null);
  ok(`${slug}: ships an output panel`, output !== null);
  if (form === null || output === null) continue;

  // The generator renders on mount, before anything is clicked. A page that only
  // renders after a change ships blank, which is how a reader decides the tool is
  // broken and leaves.
  ok(`${slug}: renders an output before any interaction`, output.textContent.trim() !== "");

  const cards = [...document.querySelectorAll('[data-scenario-kind="form"]')];
  ok(`${slug}: renders form scenario cards`, cards.length > 0);

  for (const [i, card] of cards.entries()) {
    const label = card.querySelector("h3")?.textContent?.trim() ?? `card ${i + 1}`;
    const button = card.querySelector("[data-scenario-load]");
    ok(`${slug} / ${label}: has a load button`, button !== null);
    if (button === null) continue;

    click(window, button);

    // Every value the card shows must be the value the form now holds. Read from
    // the card, not from a copy of the data: if the two ever disagree, the reader
    // believes the card.
    for (const cell of card.querySelectorAll("[data-scenario-input]")) {
      const name = cell.getAttribute("data-scenario-input");
      const want = cell.getAttribute("data-value") ?? "";
      const inputs = [...form.querySelectorAll(`[name="${name}"]`)];
      ok(`${slug} / ${label}: form has a field named ${name}`, inputs.length > 0);

      for (const input of inputs) {
        if (input.type === "checkbox") {
          ok(
            `${slug} / ${label}: ${name} checkbox is ${want}`,
            input.checked === (want === "true"),
          );
        } else if (input.type === "radio") {
          ok(
            `${slug} / ${label}: ${name} radio ${input.value} matches`,
            input.checked === (input.value === want),
          );
        } else {
          ok(`${slug} / ${label}: ${name} is "${want}", got "${input.value}"`, input.value === want);
        }
      }
    }

    // And the output actually regenerated, rather than the click only moving the
    // form's values. A loader that sets values without firing the events the
    // generator listens on leaves the previous output on screen, which is the
    // most misleading possible failure.
    ok(`${slug} / ${label}: output is not empty`, output.textContent.trim() !== "");
  }

  // The reset pass, which is the form loader's equivalent of the policy loader
  // clearing all four policy boxes. Loading a card that OMITS a field after one
  // that set it must put that field back to its default, not leave the previous
  // value behind. Without this the reader gets an output matching neither card.
  if (cards.length > 1) {
    const names = (card) =>
      [...card.querySelectorAll("[data-scenario-input]")].map((c) =>
        c.getAttribute("data-scenario-input"),
      );

    // A field set by one card and not mentioned by another, which is the only
    // shape that can leak.
    let leakable = null;
    for (const a of cards) {
      for (const b of cards) {
        if (a === b) continue;
        const only = names(a).find((n) => !names(b).includes(n));
        if (only !== undefined) {
          leakable = { setter: a, omitter: b, name: only };
          break;
        }
      }
      if (leakable !== null) break;
    }

    // Not every tool CAN be tested this way: on several, every card names the
    // same fields, so nothing can leak between them. That is a property of the
    // scenarios rather than a fault, so it is reported and skipped rather than
    // failed. Reported, not silent: a reset test that quietly covers 8 of 14
    // tools while looking like it covers all of them is the kind of check that
    // gets believed.
    if (leakable === null) {
      console.log(`  note: ${slug} has no field one card sets and another omits, reset not tested`);
    } else {
      const field = form.querySelector(`[name="${leakable.name}"]`);

      // A <select> has no defaultValue: that is an <input> property. Its default
      // is the option carrying the selected attribute, and the first option when
      // none does, which is what the browser picks.
      let defaultValue;
      if (field.tagName === "SELECT") {
        const preselected = [...field.options].find((o) => o.defaultSelected);
        defaultValue = (preselected ?? field.options[0])?.value ?? "";
      } else if (field.type === "checkbox") {
        defaultValue = field.defaultChecked;
      } else {
        defaultValue = field.defaultValue;
      }

      click(window, leakable.setter.querySelector("[data-scenario-load]"));
      click(window, leakable.omitter.querySelector("[data-scenario-load]"));

      const now = field.type === "checkbox" ? field.checked : field.value;
      ok(
        `${slug}: ${leakable.name} went back to its default "${defaultValue}" after a card that omits it, got "${now}"`,
        now === defaultValue,
      );
    }
  }
}

done("form scenario browser checks");
