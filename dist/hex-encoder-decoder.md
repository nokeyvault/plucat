# Hex Encoder and Decoder

> Bytes, with a hex dump. Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.

- Canonical page: https://www.cloudopstoolkit.com/hex-encoder-decoder/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### An odd digit count

One digit is missing, and front-padding and back-padding give different bytes

```
68656c6c6
```

Produces: `HEX-ODD-LENGTH`

### Bytes that are not text

Control bytes mean this is binary, so the text column is a rendering rather than a value

```
00010203ff
```

Produces: `HEX-NOT-TEXT`

## Common mistakes

### Assuming the hex length matches the character count

**Why it goes wrong.** UTF-8 is variable width: accented Latin is two bytes, most CJK three, emoji four or more. A field with a byte limit rejects input that looks well within a character limit.

**Instead.** Count bytes when the limit is in bytes. This page shows both.

### Padding an odd number of hex digits

**Why it goes wrong.** Some decoders pad the front and some the back, and the two produce completely different bytes. Neither is a safe guess.

**Instead.** Find the missing digit. A dropped leading zero from a formatter is the usual cause.

### Copying the text column of a binary dump

**Why it goes wrong.** If the bytes contain control characters the text is a rendering, not a value, and it will not round-trip.

**Instead.** Use the hex, or base64 if you need to move the bytes around as text.

## Others in Encode & decode

- [URL Encoder and Decoder](https://www.cloudopstoolkit.com/url-encoder-decoder.md): Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.
- [HTML Entity Encoder and Decoder](https://www.cloudopstoolkit.com/html-entity-encoder-decoder.md): Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.
- [Base32 Encoder and Decoder](https://www.cloudopstoolkit.com/base32-encoder-decoder.md): Encode or decode base32 in both the RFC 4648 and Crockford alphabets, which overlap enough that one string is valid in both.
- [Unix Timestamp Converter](https://www.cloudopstoolkit.com/unix-timestamp-converter.md): Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone.
- [String Escape Converter](https://www.cloudopstoolkit.com/string-escape-converter.md): Escape a string for JSON, JavaScript, shell, SQL, regex and CSV at once, including the shell quote that is command injection when written the obvious way.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
