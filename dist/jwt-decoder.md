# JWT Decoder & Inspector

> Read the claims, and what is wrong with them. Decode a JWT header and payload in your browser, with every timestamp turned into a real date and a plain answer on whether it has expired.

- Canonical page: https://www.cloudopstoolkit.com/jwt-decoder/
- Category: Encode & decode
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### alg: none

A token asking to be trusted with no signature at all

```
eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.
```

Produces: `JWT_ALG_NONE`

### An expired token

The exp claim read as a date, which is the check people do by eye and get wrong

```
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiZXhwIjoxNTE2MjM5MDIyfQ.abc
```

Produces: `JWT_EXPIRED`

## Common mistakes

### Trusting a decoded payload

**Why it goes wrong.** Decoding is not verification. Anyone can craft a token with any claims; only checking the signature against the expected key makes them meaningful.

**Instead.** Verify the signature server-side, and reject alg: none outright.

### Putting personal data in the payload

**Why it goes wrong.** A JWT is base64, not encrypted. Anything in it is readable by anyone holding the token, including browser extensions and proxy logs.

**Instead.** Carry an opaque subject id and look the rest up server-side.

### Relying on exp alone for logout

**Why it goes wrong.** A token stays valid until it expires. There is no way to revoke one without server-side state.

**Instead.** Keep expiry short and pair with a refresh token you can revoke.

## Related, and why

| Tool | Why |
|---|---|
| [Kafka OAuth Bearer Token Decoder](https://www.cloudopstoolkit.com/kafka-oauth-token-decoder.md) | if the token is a Kafka SASL/OAUTHBEARER one, because that also checks which claim supplies the principal for ACLs |
| [Kubernetes ServiceAccount Token Decoder](https://www.cloudopstoolkit.com/kubernetes-service-account-token-decoder.md) | if it came out of a Kubernetes pod, because that also tells you whether it is a bound or a legacy token |
| [Docker Registry Token Decoder](https://www.cloudopstoolkit.com/docker-registry-token-decoder.md) | if it came from a registry login, because that decodes the repository and action scopes it grants |

## Others in Encode & decode

- [URL Encoder and Decoder](https://www.cloudopstoolkit.com/url-encoder-decoder.md): Encode or decode a URL, and see the difference between encodeURI and encodeURIComponent that turns one query parameter into two.
- [HTML Entity Encoder and Decoder](https://www.cloudopstoolkit.com/html-entity-encoder-decoder.md): Encode or decode HTML entities, with the escaping context that decides whether five characters are enough or nowhere near.
- [Hex Encoder and Decoder](https://www.cloudopstoolkit.com/hex-encoder-decoder.md): Convert text to hex or hex to text, with a byte dump, and the UTF-8 byte count that is not the character count.
- [Base32 Encoder and Decoder](https://www.cloudopstoolkit.com/base32-encoder-decoder.md): Encode or decode base32 in both the RFC 4648 and Crockford alphabets, which overlap enough that one string is valid in both.
- [Base64 Encoder & Decoder](https://www.cloudopstoolkit.com/base64-encode-decode.md): Encode or decode base64 with the direction detected for you. Non-ASCII survives the round trip and both alphabets are handled.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
