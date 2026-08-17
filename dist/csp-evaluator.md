# CSP Evaluator

> Does this policy actually stop anything?. Paste a Content-Security-Policy header and find out what it really enforces.

- Canonical page: https://www.cloudopstoolkit.com/csp-evaluator/
- Category: Web security
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### unsafe-inline

The directive that makes the rest of the policy close to decorative against XSS

```
default-src 'self'; script-src 'self' 'unsafe-inline'
```

Produces: `CSP_UNSAFE_INLINE`

### No default-src

Directives that do not fall back, so everything unlisted is unrestricted

```
script-src 'self'
```

Produces: `CSP_NO_OBJECT_SRC`

## Common mistakes

### Keeping 'unsafe-inline' in script-src

**Why it goes wrong.** It permits exactly the injection CSP exists to stop, so the rest of the policy is close to decorative against XSS.

**Instead.** Use a nonce or a hash. 'strict-dynamic' with a nonce is the modern shape.

### Setting only script-src

**Why it goes wrong.** Directives without a value do not fall back to script-src, only to default-src. Without default-src, object-src, base-uri and form-action are unrestricted.

**Instead.** Set default-src 'none' and open up only what the page needs.

### Forgetting base-uri

**Why it goes wrong.** An injected <base> tag rewrites every relative URL on the page, including script sources, which routes around a script-src allowlist.

**Instead.** Set base-uri 'self' or 'none'.

## Others in Web security

- [CORS Preflight Explainer](https://www.cloudopstoolkit.com/cors-preflight-explainer.md): Work out whether a browser will let your JavaScript read a cross-origin response, whether it preflights first, and which header is the reason if not.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
