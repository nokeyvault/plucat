// Exact token counting, in the browser, with a real BPE vocabulary.
//
// **This reverses a decision.** On 2026-07-30 a token counter was declined and
// the reasoning was recorded in NEXT-SESSION.md: an exact one needs roughly a
// megabyte of vocabulary against a largest chunk of 108 kB, and an approximate
// one fails the quality bar. Both halves of that were right. What changed is
// the delivery, not the arithmetic:
//
//   - The vocabulary is a DYNAMIC import, so it is fetched when somebody clicks
//     Count and never on page load. That is the same pattern the nav already
//     uses for its search index, which was the change that took first-load
//     JavaScript from 127 kB to under 1 kB.
//   - Measured rather than assumed: cl100k_base is 352 kB brotli and
//     o200k_base is 866 kB. The WASM build of tiktoken, which is the usual
//     recommendation, is 1,624 kB and therefore the WORST option, because the
//     binary carries a runtime the pure-JS ranks do not need.
//
// The approximation stays rejected, and it is now measured rather than asserted.
// Characters divided by four, against the true count:
//
//     English prose   +24%      JSON policy   -25%
//     YAML manifest   -16%      minified JS   -28%
//     base64 blob     -66%      Japanese      -69%
//
// A number that wrong is worse than no number, which is why every other AI tool
// on this site takes token counts as input rather than guessing at them. This
// page is where those counts come from.
//
// **What it cannot do, stated here because the page has to say it too.** These
// are OpenAI's tokenizers. Anthropic does not publish a vocabulary for Claude 3
// and later, and Google does not publish one for Gemini; both provide a
// server-side counting endpoint instead. So this counts GPT models exactly and
// cannot count Claude or Gemini at all. Saying "approximately" for those would
// be the same error this tool exists to avoid.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export interface EncodingFacts {
  id: string;
  label: string;
  /** Models known to use it. Deliberately conservative: no guesses. */
  models: string;
  /** Measured brotli transfer size of the rank table, in kB. */
  transferKb: number;
}

export const ENCODINGS: EncodingFacts[] = [
  {
    id: "o200k_base",
    label: "o200k_base",
    models: "GPT-4o, GPT-4o mini, and the o-series reasoning models",
    transferKb: 866,
  },
  {
    id: "cl100k_base",
    label: "cl100k_base",
    models: "GPT-4, GPT-4 Turbo, GPT-3.5 Turbo, and the text-embedding-3 and ada-002 embedding models",
    transferKb: 352,
  },
];

export const findEncoding = (id: string): EncodingFacts =>
  ENCODINGS.find((e) => e.id === id) ?? ENCODINGS[0];

interface Encoder {
  encode: (text: string, options?: { allowedSpecial?: Set<string> }) => number[];
}

/**
 * Load a vocabulary, once per encoding, on demand.
 *
 * The two `import()` calls are written out as literals rather than built from a
 * variable, because that is what lets the bundler split them into separate
 * chunks. A template-string import would defeat the whole point and ship both
 * tables to anyone who loads either.
 */
const cache = new Map<string, Promise<Encoder>>();

export const loadEncoder = (id: string): Promise<Encoder> => {
  const existing = cache.get(id);
  if (existing !== undefined) return existing;
  const loading: Promise<Encoder> = id === "cl100k_base"
    ? import("gpt-tokenizer/encoding/cl100k_base")
    : import("gpt-tokenizer/encoding/o200k_base");
  cache.set(id, loading);
  return loading;
};

/** `<|endoftext|>` and friends, written out in text rather than encoded. */
const SPECIAL_LITERAL = /<\|[a-z_]+\|>/gi;

const int = (n: number): string => Math.round(n).toLocaleString("en-US");

/**
 * The share of a string that is not plain ASCII.
 *
 * Used to explain a bad characters-per-token ratio rather than to guess at one.
 * A BPE vocabulary trained mostly on English spends several tokens on a single
 * CJK character, which is the largest source of surprise in a token count.
 */
const nonAsciiShare = (text: string): number => {
  if (text.length === 0) return 0;
  let count = 0;
  for (const ch of text) if (ch.codePointAt(0)! > 127) count += 1;
  return count / [...text].length;
};

export async function countTokens(input: string, encodingId: string): Promise<AnalysisResult> {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to count", detail: "Paste the text you want measured." },
      findings: [],
    };
  }

  const encoding = findEncoding(encodingId);
  let encoder: Encoder;
  try {
    encoder = await loadEncoder(encoding.id);
  } catch {
    // A vocabulary that will not load is the one failure this tool cannot work
    // around, and it must not present as a token count of zero.
    return {
      verdict: {
        ok: false,
        title: "The vocabulary could not be loaded",
        detail: `The ${encoding.label} table is fetched when you press Count, and that request did not complete. It is a static file from this site and nothing was sent anywhere; try again, or reload the page.`,
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];

  // Special-token literals. Two separate problems, and the encoder refusing to
  // run is the smaller of them.
  const specials = [...input.matchAll(SPECIAL_LITERAL)].map((m) => m[0]);
  const unique = [...new Set(specials)];

  let tokens: number[];
  if (unique.length > 0) {
    // The default encoder THROWS on these rather than counting them, so a
    // visitor pasting a real prompt that mentions <|im_start|> would otherwise
    // get a stack trace instead of an answer. They are counted as the special
    // tokens they are, which is what the model would do with them.
    tokens = encoder.encode(input, { allowedSpecial: new Set(unique) });
    findings.push(f(
      "TOKENS-SPECIAL-LITERAL", "high", "security",
      `${unique.length === 1 ? "A special token literal" : `${unique.length} special token literals`} in the text: ${unique.join(", ")}`,
      "input",
      "These are the delimiters the model uses to separate roles and messages. Written out in ordinary text they encode to a single control token rather than to their letters, so they cost almost nothing to count and can terminate or restructure a prompt. Text arriving from a user or a document is where this matters.",
      "Strip or escape them before they reach a prompt. Most SDKs refuse to encode them by default, which is a guard rather than a solution: the text still needs handling.",
      `Counted as ${unique.length} special token${unique.length === 1 ? "" : "s"} rather than as ${unique.join("").length} characters`,
    ));
  } else {
    tokens = encoder.encode(input);
  }

  const count = tokens.length;
  const chars = [...input].length;
  const ratio = chars / count;

  // The heuristic, measured against the truth on this exact input.
  const heuristic = Math.ceil(input.length / 4);
  const heuristicError = ((heuristic - count) / count) * 100;
  findings.push(f(
    "TOKENS-VS-HEURISTIC", Math.abs(heuristicError) > 15 ? "medium" : "info", "validity",
    `Characters divided by four would say ${int(heuristic)}, which is ${heuristicError >= 0 ? "over" : "under"} by ${Math.abs(heuristicError).toFixed(0)}%`,
    "estimate",
    "The rule of thumb is calibrated on English prose and is wrong in both directions on anything else: it overestimates plain English and badly underestimates code, JSON, base64 and non-Latin scripts.",
    Math.abs(heuristicError) > 15
      ? "On text like this the approximation is not usable for a budget. Use the number above."
      : "The approximation happens to be close on this input. That is a property of this text, not of the rule.",
    `${int(count)} actual against ${int(heuristic)} estimated, from ${int(chars)} characters`,
  ));

  // Why the ratio is what it is, when it is unusual.
  const nonAscii = nonAsciiShare(input);
  if (nonAscii > 0.15) {
    findings.push(f(
      "TOKENS-NON-ASCII", "info", "cost",
      `${(nonAscii * 100).toFixed(0)}% of the characters are not ASCII, at ${ratio.toFixed(2)} characters per token`,
      "input",
      "BPE vocabularies are trained mostly on English, so a CJK character often costs a whole token or more and an emoji can cost several. The same sentence can cost two or three times as much in one language as in another.",
      "Nothing to change in the text. Budget for it: non-English content is genuinely more expensive per character, and o200k_base is noticeably better at it than cl100k_base.",
    ));
  } else if (ratio < 3) {
    findings.push(f(
      "TOKENS-DENSE", "info", "cost",
      `${ratio.toFixed(2)} characters per token, well below the ~4 that prose averages`,
      "input",
      "Structured text fragments into more tokens than prose. Punctuation, indentation, identifiers in camelCase or snake_case, and long base64 or hex runs all split into pieces the vocabulary has no single entry for.",
      "If this is a document being embedded or cached, expect the token cost to be well above what a character count suggests.",
    ));
  }

  // Whitespace, which is where code and pretty-printed JSON lose.
  const indented = /\n[ \t]{2,}/.test(input);
  if (indented) {
    const collapsed = encoder.encode(input.replace(/\n[ \t]+/g, "\n"), { allowedSpecial: new Set(unique) }).length;
    const saved = count - collapsed;
    if (saved > 0) {
      findings.push(f(
        "TOKENS-INDENTATION", saved / count > 0.1 ? "medium" : "info", "cost",
        `Leading indentation is ${int(saved)} tokens, ${((saved / count) * 100).toFixed(0)}% of the total`,
        "whitespace",
        "Runs of spaces are their own tokens. A deeply indented JSON document or a code file pays for its formatting on every request, and on a cached prefix it pays once and then on every cache read.",
        saved / count > 0.1
          ? "For machine-read content, minified JSON or de-indented code costs materially less and reads identically to the model."
          : "Small here, but it grows with document size and nesting depth.",
        `${int(count)} tokens with indentation, ${int(collapsed)} without`,
      ));
    }
  }

  // The limit that decides how this page is framed.
  findings.push(f(
    "TOKENS-OPENAI-ONLY", "info", "validity",
    "This counts OpenAI models exactly, and cannot count Claude or Gemini at all",
    encoding.label,
    "Anthropic does not publish a vocabulary for Claude 3 and later, and Google does not publish one for Gemini. Both provide a server-side token counting endpoint instead, and there is no honest way to compute their counts in a browser.",
    "For Claude use the Anthropic count_tokens endpoint, and for Gemini use countTokens on the model. Do not scale a GPT count as a substitute: the vocabularies differ most on exactly the code and non-English text where the number matters.",
  ));

  findings.push(f(
    "TOKENS-ENCODING", "info", "validity",
    `${encoding.label} covers ${encoding.models}`,
    encoding.label,
    `The vocabulary is ${encoding.transferKb} kB and is fetched only when you press Count, never on page load. Nothing is uploaded: the text is encoded here, in this tab.`,
    ENCODINGS.filter((e) => e.id !== encoding.id)
      .map((e) => `Switch to ${e.label} for ${e.models}.`)
      .join(" "),
  ));

  const preview = tokens.slice(0, 24).join(", ");
  return {
    verdict: {
      ok: true,
      title: `${int(count)} token${count === 1 ? "" : "s"}`,
      detail: `${int(chars)} characters at ${ratio.toFixed(2)} characters per token, using ${encoding.label}.`,
    },
    findings,
    formatted: [
      `Encoding      ${encoding.label}`,
      `Tokens        ${int(count)}`,
      `Characters    ${int(chars)}`,
      `Ratio         ${ratio.toFixed(2)} characters per token`,
      `Words         ${int(input.trim().split(/\s+/).filter(Boolean).length)}`,
      "",
      `First token ids: ${preview}${tokens.length > 24 ? ", ..." : ""}`,
    ].join("\n"),
    formattedLabel: "Count",
  };
}
