# Unix Timestamp Converter

> Seconds or milliseconds? It says which. Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone.

- Canonical page: https://www.cloudopstoolkit.com/unix-timestamp-converter/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The 2038 problem

A timestamp past the signed 32-bit limit, and what still breaks on it

```
2147483648
```

Produces: `TS_2038`

### Seconds against milliseconds

The same instant in both units, and how the digit count tells them apart

```
1700000000
1700000000000
```

Produces: `TS_UNIT_SECONDS`

## Common mistakes

### Reading a seconds timestamp as milliseconds

**Why it goes wrong.** It lands in January 1970, which looks like an uninitialised value and gets investigated as a bug rather than a unit mismatch.

**Instead.** Count the digits. Ten is seconds, thirteen is milliseconds, for any date in this era.

### Storing a time in a signed 32-bit field

**Why it goes wrong.** It overflows on 19 January 2038. This is not only old C code: some databases and file formats still use it.

**Instead.** Store 64-bit, and test with a date past 2038 rather than assuming.

### Treating a Unix timestamp as timezone-free

**Why it goes wrong.** It is UTC by definition, but almost every display converts to local time somewhere in the stack, which is where an off-by-hours bug enters.

**Instead.** Keep UTC end to end and convert only at the point of display.

## Others in Encode & decode

- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.
- [String Escape Converter](https://www.cloudopstoolkit.com/string-escape-converter.md): Escape a string for JSON, JavaScript, shell, SQL, regex and CSV at once, including the shell quote that is command injection when written the obvious way.
- [Punycode and IDN Converter](https://www.cloudopstoolkit.com/punycode-converter.md): Convert a domain between Unicode and punycode, and detect the mixed scripts that make one name render identically to another.
- [Base64 Encoder & Decoder](https://www.cloudopstoolkit.com/base64-encode-decode.md): Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.
- [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md): Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
