# HTML Entity Encoder and Decoder

> Five characters, not four hundred. Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.

- Canonical page: https://www.cloudopstoolkit.com/html-entity-encoder-decoder/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An entity missing its semicolon

Browsers accept it and strict XML parsers do not, which is a sanitiser bypass

```
a &amp b
```

Produces: `HTML-UNTERMINATED-ENTITY`

### Escaped twice

&amp;amp; shows as a literal ampersand on the page, from a template escaping an already-escaped value

```
&amp;lt;script&amp;gt;
```

Produces: `HTML-DOUBLE-ESCAPED`

## Common mistakes

### Replacing the ampersand last

**Why it goes wrong.** Escaping < to &lt; and then escaping & turns it into &amp;lt;. Any input without an ampersand looks correct, which is most test input, so this ships.

**Instead.** Replace & first, then the other four.

### Converting every non-ASCII character to a named entity

**Why it goes wrong.** That was a workaround for legacy document encodings. In UTF-8 it makes the markup larger, harder to read and harder to search, and buys nothing.

**Instead.** Escape the five that matter, declare UTF-8, and write everything else as itself.

### Treating HTML escaping as universal

**Why it goes wrong.** The five escapes are safe for element content and quoted attributes only. Inside a script block, inside CSS, or in an href where a javascript: scheme is the risk, they do nothing. This is the classic XSS.

**Instead.** Escape for the context. Use a template engine that tracks context rather than escaping by hand.

## Others in Encode & decode

- [URL Encoder and Decoder](https://www.cloudopstoolkit.com/url-encoder-decoder.md): Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.
- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.
- [Base32 Encoder and Decoder](https://www.cloudopstoolkit.com/base32-encoder-decoder.md): Encode or decode base32 in both the RFC 4648 and Crockford alphabets, which overlap enough that one string is valid in both.
- [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md): Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.
- [Base64 Encoder & Decoder](https://www.cloudopstoolkit.com/base64-encode-decode.md): Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
