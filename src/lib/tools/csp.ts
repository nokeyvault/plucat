// Content-Security-Policy analysis.
//
// This is the only tool from the security list that a browser can honestly do,
// because a CSP is a string and evaluating it needs no network access at all.
//
// The rule that matters most here is not a rule about syntax. It is that CSP
// has two classes of directive: the ones that fall back to default-src when
// absent, and the ones that do not. Almost every real CSP gap is a directive
// from the second group that the author assumed default-src covered. Getting
// that distinction right is most of the value of this page.

import { type AnalysisResult, type Finding } from "./findings";

interface Directive {
  name: string;
  sources: string[];
  /** 1-based position in the policy, for ordering findings. */
  index: number;
}

/**
 * Directives that fall back to default-src when they are absent. Anything not
 * in this set is simply unrestricted if you leave it out, whatever default-src
 * says — which is the single most common misunderstanding about CSP.
 */
const FALLS_BACK_TO_DEFAULT = new Set([
  "script-src", "style-src", "img-src", "connect-src", "font-src",
  "media-src", "object-src", "frame-src", "child-src", "worker-src",
  "manifest-src", "prefetch-src", "script-src-elem", "script-src-attr",
  "style-src-elem", "style-src-attr",
]);

/** Every directive a current browser understands. Anything else is ignored. */
const KNOWN = new Set([
  ...FALLS_BACK_TO_DEFAULT,
  "default-src", "base-uri", "form-action", "frame-ancestors", "sandbox",
  "report-uri", "report-to", "upgrade-insecure-requests",
  "block-all-mixed-content", "require-trusted-types-for", "trusted-types",
]);

const DEPRECATED: Record<string, string> = {
  "report-uri": "report-to, though report-uri is still worth keeping alongside it for older browsers",
  "block-all-mixed-content": "upgrade-insecure-requests",
  "plugin-types": "nothing — plugins are gone, use object-src 'none'",
  "referrer": "the Referrer-Policy header",
};

const parse = (src: string): Directive[] => {
  // A header may arrive with its name attached, or wrapped across lines.
  const body = src
    .replace(/^\s*content-security-policy(-report-only)?\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();

  const directives: Directive[] = [];

  body.split(";").forEach((chunk, index) => {
    const parts = chunk.trim().split(" ").filter(Boolean);
    if (parts.length === 0) return;
    directives.push({
      name: parts[0]!.toLowerCase(),
      sources: parts.slice(1),
      index,
    });
  });

  return directives;
};

const hasNonceOrHash = (sources: string[]): boolean =>
  sources.some((s) => /^'(nonce-|sha(256|384|512)-)/i.test(s));

export const analyzeCsp = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to evaluate",
        detail:
          "Paste a Content-Security-Policy header value. The header name can be included or left off.",
      },
      findings: [],
    };
  }

  const directives = parse(src);

  if (directives.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No directives found",
        detail:
          "A CSP is a list of directives separated by semicolons, each one a name followed by its allowed sources.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const byName = new Map(directives.map((d) => [d.name, d]));

  const reportOnly = /content-security-policy-report-only/i.test(src);

  // --- syntax --------------------------------------------------------------

  const seen = new Set<string>();
  for (const directive of directives) {
    if (seen.has(directive.name)) {
      add({
        id: "CSP_DUPLICATE_DIRECTIVE",
        severity: "high",
        lens: "validity",
        title: `${directive.name} appears more than once`,
        resource: directive.name,
        detail:
          "Browsers keep the first occurrence and ignore every later one. They do not merge, so the sources in the second copy have no effect at all and the policy is weaker or narrower than it looks.",
        fix: `Merge the source lists into a single ${directive.name} directive.`,
      });
    }
    seen.add(directive.name);

    // Deprecation is checked first and independently of KNOWN, because some
    // deprecated directives are still recognised by browsers (report-uri) and
    // others are not (plugin-types). Both deserve the deprecation message
    // rather than being called a typo.
    const superseded = DEPRECATED[directive.name];

    if (superseded) {
      add({
        id: "CSP_DEPRECATED_DIRECTIVE",
        severity: "low",
        lens: "validity",
        title: `${directive.name} is deprecated`,
        resource: directive.name,
        detail: `Superseded by ${superseded}.`,
        fix: `Migrate to ${superseded}.`,
      });
    } else if (!KNOWN.has(directive.name)) {
      add({
        id: "CSP_UNKNOWN_DIRECTIVE",
        severity: "high",
        lens: "validity",
        title: `Unknown directive ${directive.name}, silently ignored`,
        resource: directive.name,
        detail:
          "Browsers ignore directives they do not recognise, without any error. A typo here means the protection you think you have is simply absent, and nothing anywhere will tell you.",
        fix: "Check the spelling against the CSP specification. script-src, style-src, frame-ancestors and base-uri are the ones most often mistyped.",
      });
    }
  }

  // --- the directives that do not fall back --------------------------------

  const scriptSrc = byName.get("script-src") ?? byName.get("default-src");
  const defaultSrc = byName.get("default-src");

  if (!defaultSrc && !byName.get("script-src")) {
    add({
      id: "CSP_NO_SCRIPT_RESTRICTION",
      severity: "critical",
      lens: "security",
      title: "Neither default-src nor script-src is set",
      resource: "script-src",
      detail:
        "Nothing restricts where scripts may load from, which is the one thing CSP exists to do. Whatever else this policy contains, it is not providing XSS mitigation.",
      fix: "Start with default-src 'self' and narrow from there.",
    });
  }

  if (!byName.has("base-uri")) {
    add({
      id: "CSP_NO_BASE_URI",
      severity: "high",
      lens: "security",
      title: "base-uri is missing, and it does not fall back to default-src",
      resource: "base-uri",
      detail:
        "Without it, an attacker who can inject a single <base> tag changes where every relative script URL resolves to — pointing your own script tags at their server, while the page's script-src still appears to be satisfied. This is the gap most often left open by policies that otherwise look strict.",
      fix: "Add base-uri 'none' if the page has no <base> tag, or base-uri 'self'.",
    });
  }

  if (!byName.has("frame-ancestors")) {
    add({
      id: "CSP_NO_FRAME_ANCESTORS",
      severity: "medium",
      lens: "security",
      title: "frame-ancestors is missing, and it does not fall back either",
      resource: "frame-ancestors",
      detail:
        "This is what prevents your page being framed by someone else's, which is the modern replacement for X-Frame-Options. Neither default-src nor frame-src covers it, so leaving it out means the page can be framed and clickjacked.",
      fix: "Add frame-ancestors 'none' if nothing should frame the page, or frame-ancestors 'self'.",
    });
  }

  if (!byName.has("form-action")) {
    add({
      id: "CSP_NO_FORM_ACTION",
      severity: "low",
      lens: "security",
      title: "form-action is missing, and it does not fall back",
      resource: "form-action",
      detail:
        "An injected or rewritten form can post to any origin, which turns an HTML injection into credential exfiltration without needing script execution at all.",
      fix: "Add form-action 'self', listing any third-party endpoints you genuinely post to.",
    });
  }

  if (!byName.has("object-src") && !defaultSrc) {
    add({
      id: "CSP_NO_OBJECT_SRC",
      severity: "medium",
      lens: "security",
      title: "object-src is unrestricted",
      resource: "object-src",
      detail:
        "It falls back to default-src, and there is no default-src here either. Legacy plugin content is still a script execution vector in some browsers, and there is essentially never a reason to allow it.",
      fix: "Add object-src 'none'.",
    });
  }

  // --- source values -------------------------------------------------------

  for (const directive of directives) {
    const { name, sources } = directive;
    const isScript = name === "script-src" || name === "default-src" || name === "script-src-elem";
    const isStyle = name === "style-src" || name === "style-src-elem";

    for (const source of sources) {
      const value = source.toLowerCase();

      if (value === "'unsafe-inline'" && (isScript || isStyle)) {
        // CSP3 browsers ignore 'unsafe-inline' when a nonce or hash is present,
        // so the same token means two very different things. Saying it is a
        // hole when it is a deliberate fallback would be a false positive.
        const neutralised = hasNonceOrHash(sources);

        add({
          id: neutralised ? "CSP_UNSAFE_INLINE_NEUTRALISED" : "CSP_UNSAFE_INLINE",
          severity: neutralised ? "info" : isScript ? "critical" : "medium",
          lens: "security",
          title: neutralised
            ? `'unsafe-inline' in ${name} is ignored, because a nonce or hash is also present`
            : `'unsafe-inline' in ${name} defeats the policy`,
          resource: name,
          detail: neutralised
            ? "Any browser that understands nonces and hashes ignores 'unsafe-inline' entirely when one is present. Keeping it is the standard backwards-compatibility pattern for very old browsers, and it is not weakening this policy."
            : isScript
              ? "This allows every inline <script> and every inline event handler to run, which is exactly what an XSS payload is. A policy with 'unsafe-inline' in script-src provides essentially no protection against the attack it exists to stop."
              : "Inline styles are allowed. Lower risk than scripts, but style injection can still be used to exfiltrate data through attribute selectors and background images.",
          fix: neutralised
            ? "Nothing to do. Remove it only when you no longer support browsers that predate CSP Level 2."
            : "Move inline code into files, or attach a per-request nonce to the tags that must stay inline. 'strict-dynamic' with a nonce is the modern shape.",
        });
      }

      if (value === "'unsafe-eval'" && isScript) {
        add({
          id: "CSP_UNSAFE_EVAL",
          severity: "high",
          lens: "security",
          title: `'unsafe-eval' in ${name}`,
          resource: name,
          detail:
            "Allows eval, new Function and string arguments to setTimeout. It turns any injected string that reaches one of those into script execution, and it is usually present because of a templating library rather than deliberate choice.",
          fix: "Find what needs it — often a legacy template engine or a bundler in development mode — and use a build that does not.",
        });
      }

      if (value === "*") {
        add({
          id: "CSP_WILDCARD",
          severity: isScript ? "critical" : "medium",
          lens: "security",
          title: `${name} allows any origin`,
          resource: name,
          detail: isScript
            ? "Any host on the internet may serve script to this page. This is the same as having no script restriction at all."
            : "Any origin may supply this resource type. It is not a script execution path, but it does allow data to be pulled from or sent to anywhere.",
          fix: "List the origins you actually use. If the list is long, that is worth knowing on its own.",
        });
      }

      if (value === "data:" && isScript) {
        add({
          id: "CSP_DATA_URI_SCRIPT",
          severity: "critical",
          lens: "security",
          title: `data: is allowed in ${name}`,
          resource: name,
          detail:
            "A data: URI carries its own content, so allowing it as a script source means an attacker who can inject a script tag supplies the script inline in the URL. It bypasses the entire origin allowlist.",
          fix: "Remove data: from script sources. It is occasionally legitimate in img-src and font-src, and never in script-src.",
        });
      }

      if (/^http:\/\//.test(value)) {
        add({
          id: "CSP_HTTP_SOURCE",
          severity: "medium",
          lens: "security",
          title: `${name} allows a plain HTTP origin`,
          resource: source,
          detail:
            "Anything loaded over HTTP can be modified in transit, so an allowlisted http:// origin is an allowlisted man-in-the-middle. Browsers block most mixed content on an HTTPS page anyway, which means this entry is either ineffective or a real weakness.",
          fix: "Use the https:// origin, and add upgrade-insecure-requests if legacy URLs are unavoidable.",
        });
      }
    }
  }

  // 'strict-dynamic' is the good pattern and worth confirming rather than
  // leaving the reader to wonder whether the host allowlist still applies.
  if (scriptSrc?.sources.some((s) => s.toLowerCase() === "'strict-dynamic'")) {
    add({
      id: "CSP_STRICT_DYNAMIC",
      severity: "info",
      lens: "security",
      title: "'strict-dynamic' is set, so host allowlists in script-src are ignored",
      resource: "script-src",
      detail:
        "Trust flows from a nonce or hash to whatever that script loads, and every host and scheme source in this directive is discarded by browsers that support it. This is the recommended modern shape, and it means any domain listed here is doing nothing except serving older browsers.",
      fix: "Nothing to fix. Just do not expect the host list to be enforced where 'strict-dynamic' applies.",
    });
  }

  if (!byName.has("report-to") && !byName.has("report-uri")) {
    add({
      id: "CSP_NO_REPORTING",
      severity: "info",
      lens: "reliability",
      title: "No reporting endpoint",
      resource: "report-to",
      detail:
        "Without one you find out a policy is too strict when a user reports a broken page, and you never find out about the injection attempts it blocked.",
      fix: "Add report-to with a Reporting-Endpoints header, and report-uri alongside it for older browsers.",
    });
  }

  if (reportOnly) {
    add({
      id: "CSP_REPORT_ONLY",
      severity: "medium",
      lens: "validity",
      title: "This is a report-only policy and blocks nothing",
      resource: "Content-Security-Policy-Report-Only",
      detail:
        "Violations are reported and then allowed. That is the right way to trial a policy, and it means everything below is advisory until the header is renamed.",
      fix: "Once the reports are clean, serve the same value as Content-Security-Policy.",
    });
  }

  // --- verdict -------------------------------------------------------------

  const critical = findings.filter((f) => f.severity === "critical").length;
  const high = findings.filter((f) => f.severity === "high").length;

  const verdict =
    critical > 0
      ? {
          ok: false,
          title: "This policy does not stop XSS",
          detail: `${directives.length} directives parsed. ${critical} critical finding${critical === 1 ? "" : "s"}: the parts of the policy meant to restrict script execution can be worked around.`,
        }
      : high > 0
        ? {
            ok: false,
            title: "Valid policy with real gaps",
            detail: `${directives.length} directives parsed, ${high} high-severity finding${high === 1 ? "" : "s"}. Most are directives that do not inherit from default-src and were left out.`,
          }
        : {
            ok: true,
            title: `Solid policy, ${directives.length} directives`,
            detail:
              "Nothing here allows script execution to be worked around, and the directives that do not fall back to default-src are all present.",
          };

  return { verdict, findings };
};
