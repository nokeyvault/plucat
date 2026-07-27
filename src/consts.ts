// Site-wide constants.
//
// Everything user-facing reads from SITE_NAME rather than hardcoding the brand,
// so a rename stays one line plus the logo mark.

export const SITE_NAME = "Plucat";
export const SITE_URL = "https://plucat.com";
export const SITE_TAGLINE = "Free browser tools for cloud config";
export const SITE_DESCRIPTION =
  "Validate, format and generate the config files cloud work runs on: Terraform, Kubernetes YAML, IAM and S3 policies, ARNs, CIDR blocks and cron. Everything runs in your browser. Nothing you paste is uploaded.";

/** The product these tools come from, linked from every page. */
export const PARENT_NAME = "Nuvozy";
export const PARENT_URL = "https://www.nuvozy.com";
export const PARENT_BLURB =
  "read-only cloud cost, security and compliance scanning";

export const NAV_LINKS = [
  { label: "Tools", href: "/" },
  { label: "Blog", href: "/blog/" },
  { label: "About", href: "/about/" },
];

/** Indexed by default; set PUBLIC_ALLOW_INDEX=false on a staging host. */
export const ALLOW_INDEX =
  (import.meta.env.PUBLIC_ALLOW_INDEX ?? "true") !== "false";
