# Punycode and IDN Converter

> The domain that is not what it looks like. Convert a domain between Unicode and punycode, and detect the mixed scripts that make one name render identically to another.

- Canonical page: https://www.cloudopstoolkit.com/punycode-converter/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A label mixing two scripts

The homograph pattern: it renders like a name you trust and resolves elsewhere

```
аpple.com
```

Produces: `IDN-MIXED-SCRIPT`

### Already encoded

Decoding shows what a user would have seen in the address bar

```
xn--mnchen-3ya.de
```

Produces: `IDN-ALREADY-PUNYCODE`

## Common mistakes

### Checking the length of the Unicode form

**Why it goes wrong.** The 63-byte label limit and the 253-byte name limit apply to the punycode form, and punycode often more than doubles non-ASCII text. A name that looks short can be too long.

**Instead.** Measure the encoded form. This page shows both lengths against their limits.

### Flagging every internationalised domain as suspicious

**Why it goes wrong.** A name entirely in one script is exactly what IDN is for. A check that warns on all of them is noise and gets switched off, taking the real signal with it.

**Instead.** Flag MIXED scripts within a single label. That is the homograph pattern and it has no legitimate use.

### Assuming a working IDN domain means a working IDN mailbox

**Why it goes wrong.** IDNA covers the domain part. A non-ASCII local part needs SMTPUTF8 at every hop, and a server without it rejects the address rather than encoding it.

**Instead.** Test the mailbox separately from the domain.

## Others in Encode & decode

- [Unix Timestamp Converter](https://www.cloudopstoolkit.com/unix-timestamp-converter.md): Convert a Unix timestamp or a date into every other representation, in UTC and your own timezone.
- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.
- [String Escape Converter](https://www.cloudopstoolkit.com/string-escape-converter.md): Escape a string for JSON, JavaScript, shell, SQL, regex and CSV at once, including the shell quote that is command injection when written the obvious way.
- [Base64 Encoder & Decoder](https://www.cloudopstoolkit.com/base64-encode-decode.md): Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.
- [JWT Decoder & Inspector](https://www.cloudopstoolkit.com/jwt-decoder.md): Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
