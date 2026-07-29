// Amount selection for the support modal.
//
// This is a pure module on purpose, because the interesting part is not the
// dialog, it is one awkward constraint:
//
//   A Stripe Payment Link cannot be handed an amount in the URL.
//
// Payment Links accept `prefilled_email`, `client_reference_id`,
// `prefilled_promo_code` and locale, and that is the list. There is no
// `?amount=500`. So a modal that lets somebody type "7" cannot forward 7 to a
// fixed-price link, and pretending otherwise would produce a button that
// silently charges the wrong number, which is the worst possible bug on a page
// that handles money.
//
// The shape that actually works, and the one implemented here:
//
//   - Each preset amount gets its own Payment Link, matched exactly.
//   - Any other amount routes to a single "customer chooses what to pay" link,
//     where the visitor types it on Stripe's page. The modal says so rather
//     than implying the typed number carries over.
//
// resolveAmount() returns which of those two happened, so the UI can be honest
// about it. Nothing here knows about Stripe specifically: a tier is an amount
// and a URL, so Ko-fi, Razorpay, Polar or a plain donate page all drop in.

/** A preset amount with its own dedicated checkout URL. */
export interface SupportTier {
  /** Whole currency units, as shown on the button. */
  amount: number;
  url: string;
}

export interface AmountResolution {
  /** Minor units (cents), or null when the input cannot be used. */
  cents: number | null;
  /** Where the confirm button should go, or null when the input is unusable. */
  url: string | null;
  /** True when a dedicated tier link matched, so the amount is already fixed. */
  exact: boolean;
  /** Set when the input is unusable. The confirm button is disabled. */
  error: string | null;
  /**
   * Set when the amount is valid but not a preset, so it has to be re-entered
   * on the checkout page. The UI shows this so the hand-off is not a surprise.
   */
  note: string | null;
}

/** Anything above this is almost certainly a typo, not generosity. */
export const MAX_SUPPORT_AMOUNT = 10000;

/**
 * Parse a typed amount into minor units.
 *
 * Deliberately forgiving about presentation and strict about value. A leading
 * currency symbol, thousands separators and surrounding space are all things
 * people genuinely type into a box like this, and rejecting them teaches
 * nothing. A negative number or three decimal places is a different matter,
 * because there is no correct charge to derive from it.
 *
 * Returns minor units rather than a float because the value ends up compared
 * against tier amounts, and 0.1 + 0.2 is not 0.3.
 */
export function parseAmount(raw: string): number | null {
  const cleaned = raw.trim().replace(/^[$₹€£]\s*/, "").replace(/,/g, "");
  if (cleaned === "") return null;

  // Reject anything that is not a plain decimal number before Number() gets a
  // chance to be clever. Number("0x10") is 16, Number("1e3") is 1000, and
  // Number("Infinity") is Infinity, none of which anybody meant to donate.
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;

  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value > MAX_SUPPORT_AMOUNT) return null;

  // Round rather than truncate: the regex already caps at two decimals, so this
  // only absorbs float representation error, never a real third digit.
  return Math.round(value * 100);
}

/** Format minor units for display, dropping ".00" on whole amounts. */
export function formatAmount(cents: number, symbol: string): string {
  const whole = cents % 100 === 0;
  return symbol + (cents / 100).toFixed(whole ? 0 : 2);
}

/**
 * Work out where a given typed amount should send the visitor.
 *
 * `fallbackUrl` is the pay-what-you-want link. When it is empty, an amount that
 * does not match a tier is unusable rather than silently sent to a tier that
 * charges something else, which is the failure mode this whole module exists to
 * prevent.
 */
export function resolveAmount(
  raw: string,
  tiers: SupportTier[],
  fallbackUrl: string,
  symbol = "$",
): AmountResolution {
  const cents = parseAmount(raw);

  if (cents === null) {
    const trimmed = raw.trim();
    return {
      cents: null,
      url: null,
      exact: false,
      error:
        trimmed === ""
          ? "Enter an amount."
          : `"${trimmed}" is not an amount between ${symbol}0.01 and ${formatAmount(MAX_SUPPORT_AMOUNT * 100, symbol)}.`,
      note: null,
    };
  }

  const tier = tiers.find((t) => Math.round(t.amount * 100) === cents);
  if (tier !== undefined && tier.url !== "") {
    return { cents, url: tier.url, exact: true, error: null, note: null };
  }

  if (fallbackUrl === "") {
    return {
      cents,
      url: null,
      exact: false,
      error: `Only the preset amounts are set up right now. Pick one of ${tiers.map((t) => formatAmount(t.amount * 100, symbol)).join(", ")}.`,
      note: null,
    };
  }

  return {
    cents,
    url: fallbackUrl,
    exact: false,
    error: null,
    note: `Enter ${formatAmount(cents, symbol)} on the next page: the checkout page asks for the amount itself.`,
  };
}
