# CORS Preflight Explainer

> Why the browser blocked it. Work out whether a browser will let your JavaScript read a cross-origin response, whether it preflights first, and which header is the reason if not.

- Canonical page: https://www.cloudopstoolkit.com/cors-preflight-explainer/
- Category: Web security
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### The wildcard that blocks a credentialed request

The commonest CORS failure. The server allowed every origin, and because the request carries cookies the browser rejects the wildcard outright. The error message says nothing about credentials.

```
origin: https://app.example.com
method: GET
credentials: true
allow-origin: *
allow-credentials: true
```

Produces: `CORS-WILDCARD-CREDENTIALS`

### A JSON POST with no OPTIONS answer

application/json triggers a preflight where the same body as a form post would not. Without Allow-Methods the preflight fails and the real request is never sent, so the server logs show nothing at all.

```
origin: https://app.example.com
method: POST
content-type: application/json
allow-origin: *
```

Produces: `CORS-NO-ALLOW-METHODS`

### Authorization not listed in Allow-Headers

It feels like part of the protocol rather than a header you added, which is why it is the one people forget. It both triggers the preflight and has to be named in the response.

```
origin: https://app.example.com
method: POST
content-type: application/json
request-headers: authorization
allow-origin: *
allow-methods: POST
max-age: 600
```

Produces: `CORS-HEADER-NOT-ALLOWED`

### An echoed origin with no Vary

A shared cache stores the first origin's response and serves it to the next, which breaks that origin and can hand one tenant a response authorised for another.

```
origin: https://app.example.com
method: GET
allow-origin: https://app.example.com
```

Produces: `CORS-NO-VARY-ORIGIN`

### A header the browser will not let you read

Only seven response headers are readable cross-origin. The rest are visible in the network tab and return null from headers.get(), which reads as the server not sending them.

```
origin: https://app.example.com
method: GET
allow-origin: *
read-headers: x-request-id
```

Produces: `CORS-HEADER-NOT-EXPOSED`

## Common mistakes

### Using a wildcard origin on a request that sends credentials

**Why it goes wrong.** The browser rejects `Access-Control-Allow-Origin: *` outright when credentials are involved, so the response is blocked even though the server allowed everyone. The error mentions none of this.

**Instead.** Echo the origin literally, set `Access-Control-Allow-Credentials: true`, and add `Vary: Origin`.

### Not routing OPTIONS on the path

**Why it goes wrong.** A JSON content type triggers a preflight, and a router that only handles POST answers the preflight with 404 or 405. The real request is never sent, so the server logs show nothing at all.

**Instead.** Handle OPTIONS on every path a browser calls cross-origin, and set `Access-Control-Max-Age` so it is not repeated per request.

### Forgetting to list `Authorization` in Allow-Headers

**Why it goes wrong.** It is a non-safelisted request header like any other. It both triggers the preflight and has to be named in the response, and it feels like part of the protocol rather than something you added.

**Instead.** List every custom header explicitly. With credentials, `*` is taken literally and matches nothing.

### Echoing the origin without `Vary: Origin`

**Why it goes wrong.** Any shared cache stores the first origin's response and serves it to the next. That breaks the second origin and can hand one tenant a response authorised for another.

**Instead.** Send `Vary: Origin` whenever the allowed origin is computed from the request.

### Expecting to read any response header from JavaScript

**Why it goes wrong.** Only seven are readable cross-origin. Everything else is on the wire and visible in the network tab while `headers.get()` returns null, which reads as the server not sending it.

**Instead.** Add the header to `Access-Control-Expose-Headers`.

## Others in Web security

- [CSP Evaluator](https://www.cloudopstoolkit.com/csp-evaluator.md): Paste a Content-Security-Policy header and find out what it really enforces.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
