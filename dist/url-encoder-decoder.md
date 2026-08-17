# URL Encoder and Decoder

> Which of the two functions you actually want. Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.

- Canonical page: https://www.cloudopstoolkit.com/url-encoder-decoder/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A value with a slash

encodeURI leaves the slash, so the value adds a path segment; encodeURIComponent escapes it

```
a/b?c=d&e
```

Produces: `URL-WHICH-FUNCTION`

### Encoded twice

Escapes survive one decode, which means a value was encoded by the app and again by the client

```
a%2520b
```

Produces: `URL-DOUBLE-ENCODED`

## Common mistakes

### Using encodeURI on a query parameter value

**Why it goes wrong.** encodeURI preserves & and / so the URL keeps its structure. A value containing either therefore ADDS structure: one parameter becomes two, or a path segment appears. Nothing errors and the request succeeds meaning something else.

**Instead.** encodeURIComponent for any single value. encodeURI only for a whole URL you assembled yourself.

### Assuming encodeURIComponent is RFC 3986 compliant

**Why it goes wrong.** It leaves ! ' ( ) * unescaped. That is fine until a receiver canonicalises the URL or a signature is computed over it, and AWS SigV4 and OAuth 1.0 both do. The failure reports a credentials error, not an encoding one.

**Instead.** Escape those five yourself when signing. The strict form on this page shows the result.

### Expecting decodeURIComponent to turn + into a space

**Why it goes wrong.** It does not. Plus means space only in form-encoded bodies; in a path or fragment it is a literal plus. So the same string decodes differently depending on where it came from.

**Instead.** Encode space as %20 and a literal plus as %2B. Both are unambiguous everywhere.

## Others in Encode & decode

- [HTML Entity Encoder and Decoder](https://www.cloudopstoolkit.com/html-entity-encoder-decoder.md): Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.
- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.
- [Base32 Encoder and Decoder](https://www.cloudopstoolkit.com/base32-encoder-decoder.md): Encode or decode base32 in both the RFC 4648 and Crockford alphabets, which overlap enough that one string is valid in both.
- [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md): Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.
- [Base64 Encoder & Decoder](https://www.cloudopstoolkit.com/base64-encode-decode.md): Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
