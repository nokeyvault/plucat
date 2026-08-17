# LiteLLM Proxy Config Generator

> The prefix decides where it goes. Generate a LiteLLM config.yaml with the provider prefix that routes the request, keys as environment variable names, and a load-balanced deployment group.

- Canonical page: https://www.cloudopstoolkit.com/litellm-config-generator/
- Category: AI infrastructure
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked scenarios

### Anthropic behind an alias

The alias is named after the role, so swapping the model behind it is a config edit rather than a deploy. The prefix is what routes the request.

```
alias: smart
provider: anthropic
model: claude-sonnet-5
key-var: ANTHROPIC_API_KEY
deployments: 1
routing-strategy: simple-shuffle
num-retries: 2
fallback-alias: fast
drop-params: false
```

### Azure, which is awkward twice

The model field is a deployment name you chose rather than the model, and api_base and api_version are both mandatory with no defaults.

```
alias: smart
provider: azure
model: prod-gpt4o
api-base: https://my-resource.openai.azure.com
api-version: 2024-10-21
key-var: AZURE_API_KEY
deployments: 1
routing-strategy: simple-shuffle
num-retries: 2
fallback-alias: fast
```

Produces: `LITELLM-AZURE-DEPLOYMENT`

### A local server, and the way to send it to OpenAI by mistake

The openai/ prefix is the wire format, not the company. With no api_base every request leaves your network and is billed by somebody else.

```
alias: local
provider: openai_compatible
model: Llama-3.1-8B-Instruct
key-var: LOCAL_API_KEY
deployments: 1
routing-strategy: simple-shuffle
num-retries: 2
fallback-alias: smart
```

Produces: `LITELLM-NO-API-BASE`

### Three deployments under one alias

A repeated model_name is a load-balanced group rather than a duplicate key. Each entry gets its own numbered credential, because they are different endpoints.

```
alias: smart
provider: anthropic
model: claude-sonnet-5
key-var: ANTHROPIC_API_KEY
deployments: 3
routing-strategy: usage-based-routing-v2
rpm: 1000
tpm: 200000
num-retries: 2
fallback-alias: fast
```

## Common mistakes

### Leaving the provider prefix off the model string

**Why it goes wrong.** LiteLLM routes on it. Without `anthropic/` or `azure/` the request goes to OpenAI, which returns a 404 naming a model that genuinely exists elsewhere. The error points at the model, not at the routing.

**Instead.** Prefix every non-OpenAI model. OpenAI is the one with an empty prefix, because it is the default.

### Putting the Azure model name in the model field

**Why it goes wrong.** Azure serves models under a deployment you named, and that name is usually not the model's. `azure/gpt-4o` against a deployment called `prod-gpt4o` gives a DeploymentNotFound, and nothing suggests this field means something different on this provider.

**Instead.** Use the deployment name from the portal, and set api_base and api_version as well: both are mandatory on Azure and neither has a default.

### Treating a repeated `model_name` as a duplicate key

**Why it goes wrong.** It is how LiteLLM declares a load-balanced deployment group, and the router picks between the entries per request. Removing the repeat removes the load balancing, which people then reimplement in application code.

**Instead.** Repeat it deliberately, and give each entry its own credentials, its own api_base and its own rpm and tpm.

### Using an `openai/` model with no api_base

**Why it goes wrong.** The prefix means the OpenAI wire format, not the OpenAI company. Without an api_base pointing at your vLLM or Ollama server, every request leaves your network and is billed by somebody else.

**Instead.** Set api_base to your endpoint, usually ending in /v1, which is where most OpenAI-compatible servers mount.

### Writing a literal API key into config.yaml

**Why it goes wrong.** The file gets committed. A key in git history is not removed by rotating it afterwards, and it is in every clone.

**Instead.** Use `os.environ/NAME`. LiteLLM resolves it at load time, which keeps the file safe to commit.

## Related, and why

| Tool | Why |
|---|---|
| [vLLM Server Config Generator](https://www.cloudopstoolkit.com/vllm-server-config-generator.md) | if the endpoint behind the proxy is your own, because an openai/ model without an api_base goes to OpenAI instead |
| [LLM API Cost Calculator](https://www.cloudopstoolkit.com/llm-api-cost-calculator.md) | to price what routes through it, since a proxy makes changing model a config edit and the bill follows |

## Others in AI infrastructure

- [Ollama Modelfile Generator](https://www.cloudopstoolkit.com/ollama-modelfile-generator.md): Generate an Ollama Modelfile with num_ctx set deliberately, plus the server variables that decide the rest, including the one that divides context between requests.
- [LLM SSE Stream Decoder](https://www.cloudopstoolkit.com/llm-sse-stream-decoder.md): Decode a raw LLM SSE stream from the Anthropic or OpenAI API, reassemble the message, and see exactly where a truncated response stopped.
- [LLM Tool Definition Converter](https://www.cloudopstoolkit.com/llm-tool-definition-converter.md): Convert an LLM tool definition between Anthropic, OpenAI and MCP formats, with the fields that have no equivalent named rather than dropped.
- [LLM JSON Schema Strict Mode Checker](https://www.cloudopstoolkit.com/llm-json-schema-strict-checker.md): Check whether an LLM JSON schema survives strict structured output: recursion, minimum and maxLength are rejected, additionalProperties must be false.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
