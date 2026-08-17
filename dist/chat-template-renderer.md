# LLM Chat Template Renderer

> What the model actually sees. Render messages into the exact prompt string for ChatML, Llama 3, Mistral or Gemma, and catch the doubled BOS token that quietly degrades output.

- Canonical page: https://www.cloudopstoolkit.com/chat-template-renderer/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### The doubled BOS token

Llama 3's template emits <|begin_of_text|> itself, and add_special_tokens defaults to True, so the model gets two of a token it never saw twice in training. Nothing errors; the output is merely worse.

```
template: llama3
generation-prompt: true
tokenizer-adds-bos: true
messages: system: You are terse.
user: Why does this matter?
```

Produces: `CHAT-DOUBLE-BOS`

### A system prompt with nowhere to go

Mistral's v1 and v3 templates have no system role. The instruction is folded into the first user turn or dropped, and which one happens is a property of the library rather than the model.

```
template: mistral
generation-prompt: true
tokenizer-adds-bos: false
messages: system: Answer in one sentence.
user: What is a chat template?
```

Produces: `CHAT-NO-SYSTEM-ROLE`

### Gemma does not have an assistant

Gemma calls the model's turns model. A message with role assistant is either a template error or a silently skipped turn, and a skipped turn loses the model's own previous answer.

```
template: gemma
generation-prompt: true
tokenizer-adds-bos: false
messages: user: Hi
assistant: Hello
user: Still there?
```

Produces: `CHAT-ROLE-NAME`

### No generation prompt

The trailing header is what tells the model it is its turn. Without it generation continues the last message, which reads as the model impersonating the user.

```
template: chatml
generation-prompt: false
tokenizer-adds-bos: false
messages: user: Summarise this in one line.
```

Produces: `CHAT-NO-GENERATION-PROMPT`

## Common mistakes

### Tokenizing the rendered string with `add_special_tokens=True`

**Why it goes wrong.** Most templates emit their own BOS, so the tokenizer adds a second one the model never saw in training. Nothing errors and the output is merely worse, which makes it the hardest prompt bug to attribute: the same messages through a different library appear to work better for no visible reason.

**Instead.** Render with the template, then tokenize with `add_special_tokens=False`. Apply one or the other, never both.

### Assuming a system message survives every format

**Why it goes wrong.** Mistral v1 and v3 and Gemma have no system role at all. Depending on the library the message is folded into the first user turn or dropped silently, so an instruction that works in one stack disappears in another.

**Instead.** Put the instruction at the top of the first user message yourself when the format has no system role. Then the behaviour is the same everywhere.

### Using the role name `assistant` with Gemma

**Why it goes wrong.** Gemma calls the model's turns `model`. A mismatched role is either a template error or a silently skipped turn, and a skipped turn drops the model's own previous answer from the conversation while everything still appears to work.

**Instead.** Map roles per format rather than assuming the OpenAI names carry across.

### Trusting the format definition over your own checkpoint

**Why it goes wrong.** Fine-tunes routinely ship a modified template and merged models sometimes ship the wrong one entirely, so the canonical Llama 3 template can be wrong for the Llama 3 fine-tune you are running.

**Instead.** Compare against `apply_chat_template` on the tokenizer you are actually about to use. `tokenizer_config.json` is the authority for your checkpoint.

## Related, and why

| Tool | Why |
|---|---|
| [LLM Token Counter](https://www.cloudopstoolkit.com/llm-token-counter.md) | to count the rendered string, because the template adds control tokens that a count of the message text alone misses |

## Others in AI infrastructure

- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.
- [LLM Rate Limit Header Decoder](https://www.cloudopstoolkit.com/llm-rate-limit-header-decoder.md): Decode Anthropic and OpenAI rate limit headers: which bucket is closest to empty, when it refills, and which of the two reset formats you are reading.
- [LiteLLM Proxy Config Generator](https://www.cloudopstoolkit.com/litellm-config-generator.md): Generate a LiteLLM config.yaml with the provider prefix that routes the request, keys as environment variable names, and a load-balanced deployment group.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
