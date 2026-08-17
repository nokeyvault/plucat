# Base32 Encoder and Decoder

> Two alphabets that decode differently. Encode or decode base32 in both the RFC 4648 and Crockford alphabets, which overlap enough that one string is valid in both.

- Canonical page: https://www.cloudopstoolkit.com/base32-encoder-decoder/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### Valid in both alphabets

RFC 4648 and Crockford share these symbols and decode them to different bytes

```
MZXW6
```

Produces: `B32-AMBIGUOUS-ALPHABET`

### Unpadded, as a TOTP secret arrives

Legal for its format and rejected by a strict RFC 4648 decoder, which pads to a multiple of eight

```
MZXW6YTBOI
```

Produces: `B32-NO-PADDING`

## Common mistakes

### Assuming there is one base32 alphabet

**Why it goes wrong.** RFC 4648 and Crockford overlap enough that a string can be valid in both and decode to different bytes, with nothing in the string to say which produced it.

**Instead.** Find out from the source. TOTP secrets and DNS records are RFC 4648; Crockford appears in identifiers meant to be read aloud.

### Rejecting an unpadded string as invalid

**Why it goes wrong.** RFC 4648 requires padding unless the specification using base32 says otherwise, and TOTP secrets and many identifier schemes drop it. A strict decoder refuses input that is perfectly correct for its format.

**Instead.** Accept unpadded input and pad it yourself before decoding, or use a decoder that tolerates it.

### Choosing base32 over base64 without a reason

**Why it goes wrong.** It is about 60% larger for the same data. The size is the cost of surviving case folding, hand transcription and DNS labels.

**Instead.** If the value never leaves a machine, use base64. If a human types it or DNS carries it, base32 earns the extra bytes.

## Others in Encode & decode

- [URL Encoder and Decoder](https://www.cloudopstoolkit.com/url-encoder-decoder.md): Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.
- [HTML Entity Encoder and Decoder](https://www.cloudopstoolkit.com/html-entity-encoder-decoder.md): Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.
- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.
- [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md): Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.
- [Base64 Encoder & Decoder](https://www.cloudopstoolkit.com/base64-encode-decode.md): Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
