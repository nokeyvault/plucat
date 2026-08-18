// Harness for llm-serving.ts: the LiteLLM config, the vLLM command and the
// Ollama Modelfile.
//
// Two things are worth checking here and they are not the same kind of thing.
//
// The GENERATED TEXT is asserted on exact substrings, because a config that is
// nearly right is the failure mode: `anthropic/claude-sonnet-5` and
// `claude-sonnet-5` differ by nine characters and route to different companies.
//
// The vLLM MEMORY CHECK is asserted against numbers derived by hand in the
// comments below. It is the only part of this file that can be quietly wrong
// rather than loudly wrong, because it produces a plausible number whatever it
// computes. The arithmetic comes from llm-vram.ts, which has its own harness
// verifying each architecture reproduces its published parameter count, so what
// is checked here is that this module APPLIES it correctly: the utilisation
// fraction, the weights subtraction, and the max_num_seqs multiplier.
//
// And one rule with no arithmetic behind it at all, asserted on every one of the
// three generators: no credential typed into a field ever reaches the output.

import {
  generateLiteLlmConfig, generateVllmCommand, generateOllamaModelfile,
  readLiteLlmSpec, readVllmSpec, readOllamaSpec,
  litellmModelString, vllmFit, findLiteLlmProvider,
  LITELLM_PROVIDERS, HF_PATHS, OLLAMA_DEFAULT_NUM_CTX,
} from "./llm-serving";
import { MODELS, findModel } from "./llm-vram";
import type { AnalysisResult } from "./findings";

let checks = 0;
const failures: string[] = [];
const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};
const near = (label: string, actual: number, expected: number, tolerance: number) =>
  ok(`${label} (got ${actual}, expected ${expected})`, Math.abs(actual - expected) <= tolerance);
const ids = (r: AnalysisResult): string[] => r.findings.map((f) => f.id);
const fires = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} fires ${id}`, ids(r).includes(id));
const silent = (label: string, r: AnalysisResult, id: string) =>
  ok(`${label} does not fire ${id}`, !ids(r).includes(id));
const has = (label: string, r: AnalysisResult, text: string) =>
  ok(`${label} emits "${text}"`, (r.formatted ?? "").includes(text));
const lacks = (label: string, r: AnalysisResult, text: string) =>
  ok(`${label} does not emit "${text}"`, !(r.formatted ?? "").includes(text));

const GIB = 1024 ** 3;

// =============================================================================
// 1. LiteLLM
// =============================================================================

const litellm = (extra: string) => generateLiteLlmConfig(
  `alias: smart\nprovider: anthropic\nmodel: claude-sonnet-5\nkey-var: ANTHROPIC_API_KEY\ndeployments: 1\nrouting-strategy: simple-shuffle\nnum-retries: 2\n${extra}`,
);

ok("empty input is a refusal", generateLiteLlmConfig("").verdict.ok === false);

// --- the prefix, which is what routing turns on ---------------------------------
{
  const s = readLiteLlmSpec("provider: anthropic\nmodel: claude-sonnet-5");
  ok("the provider prefix is added", litellmModelString(s) === "anthropic/claude-sonnet-5");
  // Already prefixed, and prefixing again produces anthropic/anthropic/... which
  // routes nowhere. That is a real paste: people copy the example from the docs.
  const already = readLiteLlmSpec("provider: anthropic\nmodel: anthropic/claude-sonnet-5");
  ok("an already-prefixed model is left alone", litellmModelString(already) === "anthropic/claude-sonnet-5");
  // OpenAI has an EMPTY prefix, so nothing is added and nothing is doubled.
  const openai = readLiteLlmSpec("provider: openai\nmodel: gpt-4o-mini");
  ok("OpenAI needs no prefix", litellmModelString(openai) === "gpt-4o-mini");
}
has("an Anthropic entry", litellm(""), "model: anthropic/claude-sonnet-5");
has("an Anthropic entry", litellm(""), "model_name: smart");
ok("every provider except OpenAI carries a prefix",
  LITELLM_PROVIDERS.filter((p) => p.id !== "openai").every((p) => p.prefix.endsWith("/")));
ok("OpenAI's prefix is empty", findLiteLlmProvider("openai").prefix === "");
ok("an unknown provider falls back rather than throwing", findLiteLlmProvider("nope").id === "openai");

// --- credentials are names, never values -------------------------------------------
{
  // The rule this whole file is checked against: the generated config gets
  // committed, so a literal key in it is a key in the git history forever.
  const r = generateLiteLlmConfig(
    "alias: smart\nprovider: anthropic\nmodel: claude-sonnet-5\nkey-var: sk-ant-api03-REALSECRETVALUE\nmaster-key-var: sk-1234",
  );
  lacks("a key pasted into the variable field", r, "sk-ant-api03-REALSECRETVALUE");
  lacks("a key pasted into the master key field", r, "sk-1234");
  has("a key pasted into the variable field", r, "api_key: os.environ/");
  fires("every config", r, "LITELLM-NO-SECRETS");
}
has("the master key", litellm(""), "master_key: os.environ/LITELLM_MASTER_KEY");

// --- Azure, which is awkward twice ------------------------------------------------
{
  const r = generateLiteLlmConfig("alias: smart\nprovider: azure\nmodel: my-deployment\napi-base: https://x.openai.azure.com\napi-version: 2024-10-21");
  has("an Azure entry", r, "model: azure/my-deployment");
  has("an Azure entry", r, "api_version: \"2024-10-21\"");
  has("an Azure entry", r, "api_base: https://x.openai.azure.com");
  fires("an Azure entry", r, "LITELLM-AZURE-DEPLOYMENT");
  silent("an Azure entry with a base", r, "LITELLM-AZURE-NO-BASE");
  fires("an Azure entry without a base", generateLiteLlmConfig("alias: s\nprovider: azure\nmodel: d"), "LITELLM-AZURE-NO-BASE");
}
{
  // openai/ means the WIRE FORMAT, not the company. Without an api_base the
  // request leaves your network and is billed by somebody else, which is the
  // most expensive thing this tool can catch.
  const r = generateLiteLlmConfig("alias: local\nprovider: openai_compatible\nmodel: Llama-3.1-8B-Instruct");
  fires("an openai/ model with no base", r, "LITELLM-NO-API-BASE");
  silent("an openai/ model with a base", generateLiteLlmConfig("alias: local\nprovider: openai_compatible\nmodel: Llama-3.1-8B-Instruct\napi-base: http://localhost:8000/v1"), "LITELLM-NO-API-BASE");
}

// --- load balancing, which looks like a duplicate key --------------------------------
{
  const r = litellm("deployments: 3");
  const entries = (r.formatted ?? "").split("model_name: smart").length - 1;
  ok("three deployments produce three entries sharing one model_name", entries === 3);
  has("three deployments", r, "api_key: os.environ/ANTHROPIC_API_KEY_1");
  has("three deployments", r, "api_key: os.environ/ANTHROPIC_API_KEY_3");
  fires("three deployments", r, "LITELLM-LOAD-BALANCED");
  // One deployment must NOT number its variable, because ANTHROPIC_API_KEY_1 is
  // not what anyone has set.
  lacks("one deployment", litellm(""), "ANTHROPIC_API_KEY_1");
  silent("one deployment", litellm(""), "LITELLM-LOAD-BALANCED");
}
fires("usage-based routing with no limits", litellm("deployments: 2\nrouting-strategy: usage-based-routing-v2"), "LITELLM-NO-LIMITS");
silent("usage-based routing with limits", litellm("deployments: 2\nrouting-strategy: usage-based-routing-v2\nrpm: 100\ntpm: 100000"), "LITELLM-NO-LIMITS");
silent("simple shuffle with no limits", litellm("deployments: 2"), "LITELLM-NO-LIMITS");

fires("no fallback", litellm(""), "LITELLM-NO-FALLBACK");
silent("a fallback", litellm("fallback-alias: fast"), "LITELLM-NO-FALLBACK");
has("a fallback", litellm("fallback-alias: fast"), 'smart: ["fast"]');
fires("drop_params on", litellm("drop-params: on"), "LITELLM-DROP-PARAMS");
silent("drop_params off", litellm(""), "LITELLM-DROP-PARAMS");
fires("an alias equal to the model string", generateLiteLlmConfig("alias: gpt-4o-mini\nprovider: openai\nmodel: gpt-4o-mini"), "LITELLM-ALIAS-EQUALS-MODEL");
silent("an alias naming the role", litellm(""), "LITELLM-ALIAS-EQUALS-MODEL");
has("the cache option", litellm("cache: on"), "type: redis");
lacks("no cache option", litellm(""), "type: redis");

// =============================================================================
// 2. vLLM
// =============================================================================

const vllm = (extra: string) => generateVllmCommand(
  `model: llama-3.1-8b-instruct\ngpu-count: 1\ngpu-vram: 80\nmax-model-len: 8192\nmax-num-seqs: 256\ngpu-memory-utilization: 0.9\nquant: fp16\nkv-dtype: auto\nhost: 127.0.0.1\nport: 8000\n${extra}`,
);

ok("empty input is a refusal", generateVllmCommand("").verdict.ok === false);
// Every row can name a repository, whether or not it has an override. The map
// used to be the only source and had to cover the table; it is now a correction
// for models read through a mirror, so the assertion is that nothing is left
// without a path rather than that everything is listed.
ok("every architecture resolves to a repository",
  MODELS.every((m) => (HF_PATHS[m.id] ?? m.repo ?? "").includes("/")));
ok("a gated model names its canonical publisher, not the mirror it was read from",
  HF_PATHS["llama-3.1-8b-instruct"] === "meta-llama/Llama-3.1-8B-Instruct");
has("a Llama 3.1 8B command", vllm(""), "vllm serve meta-llama/Llama-3.1-8B-Instruct");
has("a custom path", vllm("hf-path: my-org/my-model"), "vllm serve my-org/my-model");

// --- the memory arithmetic, by hand -------------------------------------------------
{
  // Llama 3.1 8B: 8,030,261,248 params at fp16 = 16,060,522,496 bytes.
  //
  // The exact count, not 8.03e9. The architecture table used to be typed by
  // hand with a rounded figure, and it is generated from the safetensors index
  // now, so the parameter count is exact and a rounded literal here misses by
  // half a megabyte. The count is read from the row for that reason; the KV
  // arithmetic below stays hand-worked, because that is the part being tested.
  // Budget: 0.9 x 80 GiB = 72 GiB = 77,309,411,328 bytes.
  // KV per token per sequence: 2 x 32 layers x 8 kvHeads x 128 headDim x 2 bytes
  //   = 131,072 bytes, which is 128 KiB. That is THE number: with kvHeads read
  //   as heads (32) it would be 512 KiB and every conclusion below moves by 4x.
  const params8b = findModel("llama-3.1-8b-instruct")!.params;
  const fit = vllmFit(readVllmSpec("model: llama-3.1-8b-instruct\ngpu-count: 1\ngpu-vram: 80\ngpu-memory-utilization: 0.9\nmax-model-len: 8192\nmax-num-seqs: 256\nquant: fp16\nkv-dtype: auto"));
  ok("the fit is computed", fit !== null);
  if (fit !== null) {
    near("fp16 weights", fit.weights, params8b * 2, 1);
    near("the budget", fit.budget, 0.9 * 80 * GIB, 1);
    near("what is left for the KV cache", fit.kvAvailable, 0.9 * 80 * GIB - params8b * 2, 1);
    // 256 sequences x 8192 tokens x 131,072 bytes = 274,877,906,944 bytes = 256 GiB.
    near("the KV cache 256 x 8192 needs", fit.kvRequested, 256 * 8192 * 131072, 1);
    ok("which does not fit in 57 GiB", fit.kvRequested > fit.kvAvailable);
    // Sequences that fit: 61,249,411,328 / (8192 x 131072) = 57.0
    near("sequences that fit at 8192 tokens", fit.concurrentSequences,
      Math.floor((0.9 * 80 * GIB - params8b * 2) / (8192 * 131072)), 0);
    // One sequence at a time: 61,249,411,328 / 131,072 = 467,286 tokens.
    near("the longest context at one sequence", fit.maxLenAtOne,
      Math.floor((0.9 * 80 * GIB - params8b * 2) / 131072), 0);
    ok("so one sequence fits at 8192", fit.fits);
  }
}
{
  // fp8 KV halves the cache, so both the sequence count and the max length
  // double. Checked as a RATIO rather than a value, because that is the claim.
  const auto = vllmFit(readVllmSpec("model: llama-3.1-8b-instruct\ngpu-count: 1\ngpu-vram: 80\nmax-model-len: 8192\nmax-num-seqs: 1\nkv-dtype: auto"));
  const fp8 = vllmFit(readVllmSpec("model: llama-3.1-8b-instruct\ngpu-count: 1\ngpu-vram: 80\nmax-model-len: 8192\nmax-num-seqs: 1\nkv-dtype: fp8"));
  // Within one token, because both sides are floored independently and
  // floor(2x) and 2*floor(x) differ by at most one.
  ok("fp8 KV doubles the context that fits",
    fp8 !== null && auto !== null && Math.abs(fp8.maxLenAtOne - auto.maxLenAtOne * 2) <= 1);
}
{
  // 70B at fp16 is 141.1e9 bytes, which is 131.4 GiB. On one 80 GiB card at 0.9
  // the budget is 72 GiB, so the weights alone do not fit and there is no KV
  // cache at all. The finding must be about the weights and NOT about the
  // context, because lowering max-model-len cannot help.
  const r = generateVllmCommand("model: llama-3.1-70b-instruct\ngpu-count: 1\ngpu-vram: 80\nmax-model-len: 8192\nmax-num-seqs: 256\ngpu-memory-utilization: 0.9\nquant: fp16");
  fires("70B fp16 on one 80 GiB card", r, "VLLM-WEIGHTS-DO-NOT-FIT");
  silent("70B fp16 on one 80 GiB card", r, "VLLM-KV-TOO-SMALL");
}
{
  // The KV cache holds 467,286 tokens, so 500,000 does not fit for one sequence.
  const r = vllm("max-model-len: 500000\nmax-num-seqs: 1");
  fires("a max-model-len larger than the whole cache", r, "VLLM-KV-TOO-SMALL");
  ok("the verdict says it will not start", r.verdict.title.startsWith("Will not start"));
}
fires("max-num-seqs above what the cache holds", vllm(""), "VLLM-CONCURRENCY-CAPPED");
silent("max-num-seqs the cache can hold", vllm("max-num-seqs: 8"), "VLLM-CONCURRENCY-CAPPED");

// --- tensor parallelism -----------------------------------------------------------------
{
  // Llama 3.1 8B has 32 attention heads, so 3 does not divide it and 4 does.
  fires("a tensor-parallel size that does not divide the heads", vllm("gpu-count: 3\ngpu-vram: 24"), "VLLM-TP-NOT-DIVISOR");
  silent("a tensor-parallel size that does", vllm("gpu-count: 4\ngpu-vram: 24"), "VLLM-TP-NOT-DIVISOR");
  silent("one GPU", vllm(""), "VLLM-TP-NOT-DIVISOR");
  has("two GPUs", vllm("gpu-count: 2"), "--tensor-parallel-size 2");
  lacks("one GPU", vllm(""), "--tensor-parallel-size");
}
{
  // 8 KV heads against 16 GPUs means each head is replicated, so the total KV
  // cache DOUBLES. Adding GPUs making things worse is the counterintuitive part.
  fires("more GPUs than KV heads", vllm("gpu-count: 16\ngpu-vram: 24"), "VLLM-KV-HEAD-REPLICATION");
  silent("as many GPUs as KV heads", vllm("gpu-count: 8\ngpu-vram: 24"), "VLLM-KV-HEAD-REPLICATION");
  const one = vllmFit(readVllmSpec("model: llama-3.1-8b-instruct\ngpu-count: 8\ngpu-vram: 24\nmax-model-len: 4096\nmax-num-seqs: 1"));
  const two = vllmFit(readVllmSpec("model: llama-3.1-8b-instruct\ngpu-count: 16\ngpu-vram: 24\nmax-model-len: 4096\nmax-num-seqs: 1"));
  ok("and the replication doubles the per-token cost",
    one !== null && two !== null && two.kvRequested === one.kvRequested * 2);
}

// --- flags and exposure --------------------------------------------------------------------
has("prefix caching on", vllm(""), "--enable-prefix-caching");
lacks("prefix caching off", vllm("prefix-caching: off"), "--enable-prefix-caching");
fires("prefix caching off", vllm("prefix-caching: off"), "VLLM-NO-PREFIX-CACHING");
has("fp8 weights", vllm("quant: fp8"), "--quantization fp8");
{
  // vLLM reads AWQ and GPTQ out of the checkpoint's own config, so forcing the
  // flag is a guess between two formats and naming the wrong one fails at load.
  lacks("AWQ or GPTQ weights", vllm("quant: gptq-4bit"), "--quantization");
}
has("tool calling on", vllm("tool-calling: on"), "--enable-auto-tool-choice");
has("a served model name", vllm("served-name: fast"), "--served-model-name fast");
lacks("no served model name", vllm(""), "--served-model-name");
fires("binding to every interface", vllm("host: 0.0.0.0"), "VLLM-BOUND-EVERYWHERE");
silent("binding to loopback", vllm(""), "VLLM-BOUND-EVERYWHERE");
fires("a utilisation of 0.98", vllm("gpu-memory-utilization: 0.98"), "VLLM-UTILIZATION-HIGH");
silent("the default utilisation", vllm(""), "VLLM-UTILIZATION-HIGH");
{
  const r = generateVllmCommand("model: something-not-in-the-table\ngpu-count: 1\ngpu-vram: 80");
  fires("an unknown model", r, "VLLM-UNKNOWN-MODEL");
  ok("and the command is still produced", (r.formatted ?? "").includes("vllm serve"));
  ok("but no memory table is", !(r.formatted ?? "").includes("left for the KV cache"));
}
{
  const r = generateVllmCommand("model: llama-3.1-8b-instruct\napi-key-var: sk-REALSECRET");
  lacks("a key pasted into the variable field", r, "sk-REALSECRET");
  has("a key pasted into the variable field", r, "SK_REALSECRET");
}

// =============================================================================
// 3. Ollama
// =============================================================================

const ollama = (extra: string) => generateOllamaModelfile(
  `base: llama3.1:8b\nnum-ctx: 8192\nnum-parallel: 1\nkeep-alive: 5m\nhost: 127.0.0.1\ntemperature: 0.7\ntop-p: 0.9\nrepeat-penalty: 1.1\nmodel-context-limit: 131072\n${extra}`,
);

ok("empty input is a refusal", generateOllamaModelfile("").verdict.ok === false);
has("a Modelfile", ollama(""), "FROM llama3.1:8b");
has("a Modelfile", ollama(""), "PARAMETER num_ctx 8192");
has("a Modelfile", ollama(""), "PARAMETER temperature 0.7");

// --- THE finding: the default context ------------------------------------------------------
{
  const r = ollama(`num-ctx: ${OLLAMA_DEFAULT_NUM_CTX}`);
  fires("num_ctx at Ollama's own default", r, "OLLAMA-DEFAULT-CTX");
  silent("num_ctx raised well above the default", ollama("num-ctx: 32768"), "OLLAMA-DEFAULT-CTX");
  // A model that really only supports a short context is not a finding: the gap
  // is the point, not the absolute number.
  silent("a short context on a model with a short limit", ollama(`num-ctx: ${OLLAMA_DEFAULT_NUM_CTX}\nmodel-context-limit: 4096`), "OLLAMA-DEFAULT-CTX");
}
{
  // The second half, which catches people who already fixed the first: parallel
  // requests SHARE num_ctx rather than each getting it.
  const r = ollama("num-ctx: 8192\nnum-parallel: 4");
  fires("four parallel requests", r, "OLLAMA-PARALLEL-DIVIDES-CTX");
  ok("and the per-request figure is num_ctx divided by the parallelism", r.verdict.title.includes("2,048"));
  silent("one request at a time", ollama(""), "OLLAMA-PARALLEL-DIVIDES-CTX");
  has("four parallel requests", r, "OLLAMA_NUM_PARALLEL=4");
}
fires("a very large context", ollama("num-ctx: 65536"), "OLLAMA-CTX-MEMORY");
silent("a moderate context", ollama(""), "OLLAMA-CTX-MEMORY");

// --- the rest -------------------------------------------------------------------------------
fires("no stop tokens", ollama(""), "OLLAMA-NO-STOP");
silent("stop tokens declared", ollama("stop-tokens: <|eot_id|>"), "OLLAMA-NO-STOP");
has("stop tokens declared", ollama("stop-tokens: <|eot_id|>,<|end|>"), 'PARAMETER stop "<|eot_id|>"');
has("stop tokens declared", ollama("stop-tokens: <|eot_id|>,<|end|>"), 'PARAMETER stop "<|end|>"');
fires("temperature zero", ollama("temperature: 0"), "OLLAMA-TEMPERATURE-ZERO");
silent("a normal temperature", ollama(""), "OLLAMA-TEMPERATURE-ZERO");
fires("binding to every interface", ollama("host: 0.0.0.0"), "OLLAMA-EXPOSED");
silent("binding to loopback", ollama(""), "OLLAMA-EXPOSED");
fires("keep_alive 0", ollama("keep-alive: 0"), "OLLAMA-KEEP-ALIVE-ZERO");
silent("keep_alive 5m", ollama(""), "OLLAMA-KEEP-ALIVE-ZERO");
has("a system prompt", ollama("system: Be terse."), 'SYSTEM """Be terse."""');
lacks("no system prompt", ollama(""), "SYSTEM");
has("num_predict set", ollama("num-predict: 512"), "PARAMETER num_predict 512");
lacks("num_predict left at -1", ollama(""), "num_predict");

// --- house style, all three -------------------------------------------------------------------
{
  const dashes = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
  const results = [
    litellm("deployments: 2\ndrop-params: on"),
    generateLiteLlmConfig("alias: s\nprovider: azure\nmodel: d"),
    vllm("host: 0.0.0.0\ngpu-memory-utilization: 0.98"),
    generateVllmCommand("model: llama-3.1-70b-instruct\ngpu-count: 1\ngpu-vram: 80"),
    ollama("num-parallel: 4\nhost: 0.0.0.0\nnum-ctx: 65536"),
    ollama(""),
  ];
  const all = results.flatMap((r) => [
    r.formatted ?? "", r.verdict.title, r.verdict.detail,
    ...r.findings.flatMap((x) => [x.title, x.detail, x.fix, x.evidence ?? ""]),
  ]).join("\n");
  ok("no em or en dashes anywhere in the output", !dashes.test(all));
  ok("nothing renders NaN", !/NaN/.test(all));
  ok("nothing renders undefined", !/undefined/.test(all));
  ok("every result carries a panel", results.every((r) => (r.formatted ?? "").trim() !== ""));
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} checks failed:`);
  for (const x of failures) console.error(`  - ${x}`);
  process.exit(1);
}
console.log(`all ${checks} llm-serving checks pass`);
