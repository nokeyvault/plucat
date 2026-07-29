// Site-wide constants.
//
// Everything user-facing reads from SITE_NAME rather than hardcoding the brand,
// so a rename stays one line plus the logo mark.

export const SITE_NAME = "CloudOps Toolkit";
export const SITE_URL = "https://cloudopstoolkit.com";
export const SITE_TAGLINE = "Free browser tools for cloud config";
export const SITE_DESCRIPTION =
  "Validate, format and generate the config files cloud work runs on: Kubernetes YAML, Kafka and Avro, Terraform, IAM and S3 policies, ARNs, CIDR blocks and cron. Everything runs in your browser. Nothing you paste is uploaded.";

/**
 * Where support goes.
 *
 * PLAIN LINKS and nothing else. Embedding Stripe.js, or any payment widget,
 * would put a third-party script and an outbound request into a shipped chunk,
 * which is exactly what the client-side checks in `src/lib/tools/README.md`
 * exist to catch and what every tool page promises does not happen. A hosted
 * payment link is an `<a href>` to the processor's own page: the visitor
 * leaves, pays there, and this site never sees a request. That keeps the
 * guarantee whole and costs nothing.
 *
 * ONE LINK PER AMOUNT, and this is not a style choice. A hosted payment link
 * cannot be handed an amount in the URL: Stripe accepts `prefilled_email`,
 * `client_reference_id`, `prefilled_promo_code` and locale, and that is the
 * list. There is no `?amount=`. So each preset needs its own link, and any
 * other amount goes to SUPPORT_URL, which must be a "customer chooses what to
 * pay" link where the visitor types the number themselves. The modal says so
 * instead of pretending the typed amount carries over. See
 * `src/lib/tools/support-amount.ts`.
 *
 * SUPPORT_URL is also the no-JavaScript fallback: every support button is a
 * real anchor pointing here, and the modal only intercepts the click.
 *
 * Replace the placeholders before launch. The buttons render unconditionally
 * and `npm run check` FAILS while any of these is a placeholder, so an
 * unconfigured link cannot ship by accident. That is deliberate: hiding the
 * feature instead would turn a config gap into a silent product decision,
 * which is what the earliest version did.
 */
export const SUPPORT_CURRENCY_SYMBOL = "$";

export const SUPPORT_TIERS = [
  { amount: 1, url: "https://buy.stripe.com/REPLACE_TIER_1" },
  { amount: 2, url: "https://buy.stripe.com/REPLACE_TIER_2" },
  { amount: 5, url: "https://buy.stripe.com/REPLACE_TIER_5" },
  { amount: 10, url: "https://buy.stripe.com/REPLACE_TIER_10" },
];

/** The "customer chooses what to pay" link, and the no-JavaScript fallback. */
export const SUPPORT_URL = "https://buy.stripe.com/REPLACE_WITH_PAYMENT_LINK";


/**
 * The contact address.
 *
 * A mailto rather than a form, and not for want of effort: a contact form needs
 * somewhere to POST, and the hard rule here is that nothing calls our own
 * server. A third-party form service would mean a script from another origin on
 * every page carrying it. A mailto costs nothing and keeps both promises.
 */
export const CONTACT_EMAIL = "hello@cloudopstoolkit.com";

export const NAV_LINKS = [
  { label: "Tools", href: "/" },
  { label: "Blog", href: "/blog/" },
  { label: "About", href: "/about/" },
  { label: "Support", href: "/support/" },
];

/** The small-print row in the footer, kept out of the main nav. */
export const LEGAL_LINKS = [
  { label: "Privacy", href: "/privacy/" },
  { label: "Terms", href: "/terms/" },
  { label: "Contact", href: "/contact/" },
];

/** Indexed by default; set PUBLIC_ALLOW_INDEX=false on a staging host. */
export const ALLOW_INDEX =
  (import.meta.env.PUBLIC_ALLOW_INDEX ?? "true") !== "false";
