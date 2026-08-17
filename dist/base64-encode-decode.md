# Base64 Encoder & Decoder

> Both directions, UTF-8 done right. Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.

- Canonical page: https://www.cloudopstoolkit.com/base64-encode-decode/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### URL-safe base64

The - and _ variant with no padding, which a standard decoder rejects

```
aGVsbG8_d29ybGQ
```

Produces: `B64_URL_SAFE`

### Standard base64

Ordinary padded base64 decoded back to text

```
aGVsbG8gd29ybGQ=
```

Produces: `undefined`

## Common mistakes

### Using standard base64 in a URL

**Why it goes wrong.** + and / are not URL-safe and get percent-encoded or mangled by proxies.

**Instead.** Use the URL-safe alphabet with - and _, which is what JWTs use.

### Assuming base64 is encryption

**Why it goes wrong.** It is an encoding with no key. Anyone can decode it instantly.

**Instead.** Encrypt if the content is sensitive. Base64 only makes bytes transport-safe.

### Rejecting unpadded input

**Why it goes wrong.** URL-safe base64 usually drops the = padding, and a strict decoder fails on it.

**Instead.** Pad to a multiple of four before decoding, or use a decoder that tolerates it.

## Others in Encode & decode

- [Unix Timestamp Converter](https://www.cloudopstoolkit.com/unix-timestamp-converter.md): Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone.
- [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md): Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.
- [URL Encoder and Decoder](https://www.cloudopstoolkit.com/url-encoder-decoder.md): Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.
- [HTML Entity Encoder and Decoder](https://www.cloudopstoolkit.com/html-entity-encoder-decoder.md): Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.
- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
