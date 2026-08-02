// Site-wide constants.
//
// Everything user-facing reads from SITE_NAME rather than hardcoding the brand,
// so a rename stays one line plus the logo mark.

export const SITE_NAME = "CloudOps Toolkit";
export const SITE_URL = "https://www.cloudopstoolkit.com";
export const SITE_TAGLINE = "Free browser tools for cloud config";
export const SITE_DESCRIPTION =
  "Free browser tools for Kubernetes, Kafka, Redis, Docker and Terraform config. Validate, generate and decode. Nothing you paste is ever uploaded.";

/**
 * The contact address.
 *
 * A mailto rather than a form, and not for want of effort: a contact form needs
 * somewhere to POST, and the hard rule here is that nothing calls our own
 * server. A third-party form service would mean a script from another origin on
 * every page carrying it. A mailto costs nothing and keeps both promises.
 */
export const CONTACT_EMAIL = "admin@cloudopstoolkit.com";

export const NAV_LINKS = [
  { label: "Tools", href: "/" },
  { label: "Blog", href: "/blog" },
  { label: "About", href: "/about" },
];

/** The small-print row in the footer, kept out of the main nav. */
export const LEGAL_LINKS = [
  { label: "Privacy", href: "/privacy" },
  { label: "Terms", href: "/terms" },
  { label: "Contact", href: "/contact" },
];

/**
 * Indexed by default; set PUBLIC_ALLOW_INDEX=false on a staging host.
 *
 * The optional chain is load-bearing outside the site build. `import.meta.env`
 * is a Vite construct, so it is undefined when a `__check*.ts` harness runs
 * this module under a plain TypeScript runner, and a bare property read threw
 * before the first assertion. That took out every harness whose import chain
 * reaches findings.ts, which is most of them. Inside the build Vite still
 * substitutes the value, so behaviour there is unchanged.
 */
export const ALLOW_INDEX =
  (import.meta.env?.PUBLIC_ALLOW_INDEX ?? "true") !== "false";
