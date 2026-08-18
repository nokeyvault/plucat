// Three generators for running models: a LiteLLM proxy config, a vLLM server
// command, and an Ollama Modelfile.
//
// One file because they are the same job at three layers, and because each one
// exists for a single misconception that costs a whole afternoon:
//
//   **LiteLLM: `model_name` is the alias, `litellm_params.model` is the real
//   one, and the real one needs a provider prefix.** Without `anthropic/` or
//   `azure/` in front, LiteLLM assumes OpenAI and sends the request to the
//   wrong API, which comes back as a 404 naming a model that does exist. Two
//   entries sharing a `model_name` is not a mistake either: that is how you
//   declare a load-balanced group, and it is the feature people reimplement in
//   their own code because it looks like a duplicate key.
//
//   **vLLM: `--max-model-len` is a KV cache promise, not a limit.** vLLM
//   preallocates the cache at startup for `max_model_len` times `max_num_seqs`
//   tokens, and refuses to start if it does not fit. The error names the
//   sequence length rather than the concurrency, so the fix people reach for is
//   lowering the context when raising the memory fraction or lowering the batch
//   would have done. The arithmetic is the same as the VRAM calculator's and is
//   imported from it rather than restated.
//
//   **Ollama: `num_ctx` defaults low, and silently truncates.** The model card
//   says 128k, Ollama gives you a few thousand unless told otherwise, and
//   everything past that is dropped with no error and no warning. Then
//   `OLLAMA_NUM_PARALLEL` DIVIDES that number between concurrent requests, so a
//   server sized for one user quietly gives each of four a quarter of it.
//
// Nothing here is executed and nothing is fetched. A key pasted into a field is
// never written into the generated output, the same rule mcp-config.ts follows,
// because the output is the thing that gets committed.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import {
  MODELS as ARCHITECTURES, QUANTS, findModel, findQuant,
  kvCacheBytes, weightBytes, effectiveKvHeads, ARCH_CHECKED,
} from "./llm-vram";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

const GIB = 1024 ** 3;

const num = (p: Map<string, string>, key: string, fallback: number): number => {
  const raw = p.get(key);
  if (raw === undefined || raw.trim() === "") return fallback;
  const cleaned = raw.replace(/[_,\s]/g, "");
  const m = /^(-?\d+(?:\.\d+)?)\s*([km])?$/i.exec(cleaned);
  if (m === null) return fallback;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return fallback;
  const unit = (m[2] ?? "").toLowerCase();
  return unit === "k" ? value * 1024 : unit === "m" ? value * 1024 * 1024 : value;
};

const str = (p: Map<string, string>, key: string, fallback: string): string =>
  (p.get(key) ?? fallback).trim();

const yes = (p: Map<string, string>, key: string, fallback: boolean): boolean => {
  const raw = p.get(key);
  return raw === undefined ? fallback : /^(yes|true|1|on)$/i.test(raw.trim());
};

/**
 * A name safe to use as an environment variable.
 *
 * Every generator here refers to credentials by variable name and never by
 * value, so this is the only thing a secret-shaped field is allowed to produce.
 */
const envName = (raw: string): string =>
  raw.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "API_KEY";

// =============================================================================
// 1. LiteLLM proxy config
// =============================================================================

export interface LiteLlmProvider {
  id: string;
  label: string;
  /** The prefix LiteLLM needs in front of the model name. Empty for OpenAI. */
  prefix: string;
  /** Environment variable the provider's SDK reads. */
  envVar: string;
  /** Azure needs an api_base and an api_version; most do not. */
  needsBase: boolean;
  needsApiVersion: boolean;
  /** What goes after the prefix: a model id, or something else entirely. */
  modelNote: string;
  example: string;
}

/**
 * Providers, by what LiteLLM needs from each.
 *
 * The prefix is the load-bearing column. LiteLLM routes on it, and its absence
 * is not an error: the request goes to OpenAI, which returns a 404 for a model
 * name that exists somewhere else. Azure is the awkward one twice over, because
 * the "model" is a DEPLOYMENT name you chose and the api_version is mandatory.
 */
export const LITELLM_PROVIDERS: LiteLlmProvider[] = [
  {
    id: "openai", label: "OpenAI", prefix: "", envVar: "OPENAI_API_KEY",
    needsBase: false, needsApiVersion: false,
    modelNote: "The model id. No prefix, because OpenAI is the default.",
    example: "gpt-4o-mini",
  },
  {
    id: "anthropic", label: "Anthropic", prefix: "anthropic/", envVar: "ANTHROPIC_API_KEY",
    needsBase: false, needsApiVersion: false,
    modelNote: "The model id, behind the anthropic/ prefix.",
    example: "anthropic/claude-sonnet-5",
  },
  {
    id: "azure", label: "Azure OpenAI", prefix: "azure/", envVar: "AZURE_API_KEY",
    needsBase: true, needsApiVersion: true,
    modelNote: "Your DEPLOYMENT name, not the model name. They are often different and nothing warns you when they are.",
    example: "azure/my-gpt4o-deployment",
  },
  {
    id: "bedrock", label: "AWS Bedrock", prefix: "bedrock/", envVar: "AWS_ACCESS_KEY_ID",
    needsBase: false, needsApiVersion: false,
    modelNote: "The Bedrock model id, which carries its own vendor prefix and a version suffix.",
    example: "bedrock/anthropic.claude-3-5-sonnet-20241022-v2:0",
  },
  {
    id: "vertex_ai", label: "Google Vertex AI", prefix: "vertex_ai/", envVar: "GOOGLE_APPLICATION_CREDENTIALS",
    needsBase: false, needsApiVersion: false,
    modelNote: "The Vertex model id. Authentication is a service account file rather than a key.",
    example: "vertex_ai/gemini-2.5-pro",
  },
  {
    id: "gemini", label: "Google AI Studio", prefix: "gemini/", envVar: "GEMINI_API_KEY",
    needsBase: false, needsApiVersion: false,
    modelNote: "The model id, behind the gemini/ prefix. Different product from Vertex, different key.",
    example: "gemini/gemini-2.5-flash",
  },
  {
    id: "openai_compatible", label: "OpenAI-compatible endpoint (vLLM, Ollama, LM Studio)", prefix: "openai/", envVar: "LOCAL_API_KEY",
    needsBase: true, needsApiVersion: false,
    modelNote: "Whatever the server calls it. The openai/ prefix plus an api_base is what makes LiteLLM talk to your endpoint instead of OpenAI's.",
    example: "openai/meta-llama/Llama-3.1-8B-Instruct",
  },
];

export const findLiteLlmProvider = (id: string): LiteLlmProvider =>
  LITELLM_PROVIDERS.find((p) => p.id === id) ?? LITELLM_PROVIDERS[0];

export interface LiteLlmSpec {
  alias: string;
  provider: string;
  model: string;
  apiBase: string;
  apiVersion: string;
  keyVar: string;
  rpm: number;
  tpm: number;
  deployments: number;
  routingStrategy: string;
  fallbackAlias: string;
  numRetries: number;
  dropParams: boolean;
  masterKeyVar: string;
  cache: boolean;
}

export const readLiteLlmSpec = (input: string): LiteLlmSpec => {
  const p = parseParams(input);
  const provider = findLiteLlmProvider(str(p, "provider", "anthropic"));
  return {
    alias: str(p, "alias", "gpt-4o"),
    provider: provider.id,
    model: str(p, "model", ""),
    apiBase: str(p, "api-base", ""),
    apiVersion: str(p, "api-version", "2024-10-21"),
    keyVar: str(p, "key-var", provider.envVar),
    rpm: num(p, "rpm", 0),
    tpm: num(p, "tpm", 0),
    deployments: Math.max(1, Math.round(num(p, "deployments", 1))),
    routingStrategy: str(p, "routing-strategy", "simple-shuffle"),
    fallbackAlias: str(p, "fallback-alias", ""),
    numRetries: Math.max(0, Math.round(num(p, "num-retries", 2))),
    dropParams: yes(p, "drop-params", false),
    masterKeyVar: str(p, "master-key-var", "LITELLM_MASTER_KEY"),
    cache: yes(p, "cache", false),
  };
};

/** The model string LiteLLM routes on, prefix included. */
export const litellmModelString = (s: LiteLlmSpec): string => {
  const provider = findLiteLlmProvider(s.provider);
  const raw = s.model.trim() === "" ? provider.example.replace(provider.prefix, "") : s.model.trim();
  // A model the visitor already prefixed correctly is left alone. Prefixing it
  // twice produces "anthropic/anthropic/claude-...", which routes nowhere.
  if (provider.prefix !== "" && raw.startsWith(provider.prefix)) return raw;
  return `${provider.prefix}${raw}`;
};

export function generateLiteLlmConfig(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to generate", detail: "Name the alias your clients will call, and pick the provider behind it." },
      findings: [],
    };
  }

  const s = readLiteLlmSpec(input);
  const provider = findLiteLlmProvider(s.provider);
  const findings: Finding[] = [];
  const model = litellmModelString(s);

  const lines: string[] = ["model_list:"];
  for (let i = 0; i < s.deployments; i += 1) {
    lines.push(`  - model_name: ${s.alias}`);
    lines.push("    litellm_params:");
    lines.push(`      model: ${model}`);
    lines.push(`      api_key: os.environ/${envName(s.keyVar)}${s.deployments > 1 ? `_${i + 1}` : ""}`);
    if (provider.needsBase || s.apiBase.trim() !== "") {
      lines.push(`      api_base: ${s.apiBase.trim() === "" ? "os.environ/AZURE_API_BASE" : s.apiBase.trim()}`);
    }
    if (provider.needsApiVersion) lines.push(`      api_version: "${s.apiVersion}"`);
    if (s.rpm > 0) lines.push(`      rpm: ${Math.round(s.rpm)}`);
    if (s.tpm > 0) lines.push(`      tpm: ${Math.round(s.tpm)}`);
  }

  lines.push("", "router_settings:");
  lines.push(`  routing_strategy: ${s.routingStrategy}`);
  lines.push(`  num_retries: ${s.numRetries}`);
  if (s.fallbackAlias.trim() !== "") {
    lines.push("  fallbacks:");
    lines.push(`    - ${s.alias}: ["${s.fallbackAlias.trim()}"]`);
  }

  lines.push("", "litellm_settings:");
  lines.push(`  drop_params: ${s.dropParams}`);
  if (s.cache) {
    lines.push("  cache: true");
    lines.push("  cache_params:");
    lines.push("    type: redis");
    lines.push("    host: os.environ/REDIS_HOST");
    lines.push("    port: os.environ/REDIS_PORT");
    lines.push("    password: os.environ/REDIS_PASSWORD");
  }

  lines.push("", "general_settings:");
  lines.push(`  master_key: os.environ/${envName(s.masterKeyVar)}`);

  // --- findings ----------------------------------------------------------------
  if (s.alias === model) {
    findings.push(f(
      "LITELLM-ALIAS-EQUALS-MODEL", "info", "validity",
      "The alias and the real model name are the same string",
      "model_name",
      "That works and it gives up the point of the proxy. The alias is what your application calls; the real model is what LiteLLM calls. Keeping them separate is what lets you change providers without touching application code, which is the reason to run a proxy at all.",
      "Name the alias after the ROLE, something like fast, smart or summariser, rather than after today's model.",
    ));
  }

  if (provider.prefix !== "" && !model.startsWith(provider.prefix)) {
    findings.push(f(
      "LITELLM-NO-PREFIX", "critical", "validity",
      `The model string has no ${provider.prefix} prefix, so LiteLLM will send this to OpenAI`,
      "model",
      "LiteLLM routes on the prefix. Without it the request goes to the OpenAI API, which returns a 404 for a model name that exists at another provider. The error names a model you know is real, which is why this one takes so long to spot.",
      `Write it as ${provider.prefix}${s.model.trim() === "" ? provider.example.replace(provider.prefix, "") : s.model.trim()}.`,
    ));
  }

  if (s.provider === "azure") {
    findings.push(f(
      "LITELLM-AZURE-DEPLOYMENT", "high", "validity",
      "On Azure the model is your DEPLOYMENT name, not the model name",
      "model",
      "Azure OpenAI serves models under a deployment you named yourself, and that name is often not the model's. Putting gpt-4o here when the deployment is called prod-gpt4o produces a DeploymentNotFound, and nothing in the message suggests the field means something different on this provider than on every other one.",
      "Take the name from the Azure portal's deployments list. It is the same string you would put in the deployment_id of a direct call.",
      `currently azure/${s.model.trim() === "" ? "my-gpt4o-deployment" : s.model.trim()}`,
    ));
    if (s.apiBase.trim() === "") {
      findings.push(f(
        "LITELLM-AZURE-NO-BASE", "high", "validity",
        "Azure needs an api_base and none was given",
        "api_base",
        "Every Azure OpenAI resource has its own endpoint host. Without api_base there is nowhere to send the request, and the config is written here with an environment variable placeholder rather than a guess.",
        "Set api_base to https://YOUR-RESOURCE.openai.azure.com, or leave the placeholder and set AZURE_API_BASE in the environment.",
      ));
    }
  }

  if (s.provider === "openai_compatible" && s.apiBase.trim() === "") {
    findings.push(f(
      "LITELLM-NO-API-BASE", "critical", "validity",
      "An openai/ model with no api_base goes to OpenAI",
      "api_base",
      "The openai/ prefix means the OpenAI wire format, not the OpenAI company. It is the api_base that points it at your vLLM or Ollama server, and without one the request leaves your network entirely and is billed by somebody else.",
      "Set api_base to your server, for example http://localhost:8000/v1. The /v1 matters: most OpenAI-compatible servers mount there.",
    ));
  }

  if (s.deployments > 1) {
    findings.push(f(
      "LITELLM-LOAD-BALANCED", "info", "reliability",
      `${s.deployments} entries share the model_name ${s.alias}, which is a load-balanced group`,
      "model_list",
      "Repeating model_name is not a duplicate key, it is how LiteLLM declares a deployment group, and the router picks between them. Each entry needs its own credentials and its own api_base, which is why the key variables here are numbered.",
      `Set ${envName(s.keyVar)}_1 through ${envName(s.keyVar)}_${s.deployments} in the environment, and give each entry the api_base of its own endpoint.`,
    ));
    if (s.rpm === 0 && s.tpm === 0 && s.routingStrategy === "usage-based-routing-v2") {
      findings.push(f(
        "LITELLM-NO-LIMITS", "medium", "reliability",
        "usage-based routing with no rpm or tpm on any deployment",
        "router_settings",
        "The usage-based strategies route by how much of each deployment's quota is left. With no limits declared there is nothing to compare, so it falls back to picking whichever it can and the strategy does nothing.",
        "Set rpm and tpm per deployment, from each endpoint's own quota rather than from the total.",
      ));
    }
  }

  if (s.dropParams) {
    findings.push(f(
      "LITELLM-DROP-PARAMS", "medium", "reliability",
      "drop_params silently removes parameters the target model does not support",
      "litellm_settings",
      "It is what makes one client work across providers, and it means a request asking for a JSON response format, a seed or a tool choice can have that requirement quietly deleted rather than rejected. The response comes back looking fine and not obeying the constraint you set.",
      "Keep it if you genuinely route one call across several providers. Turn it off while developing, so an unsupported parameter is an error you see rather than a behaviour you do not.",
    ));
  }

  if (s.fallbackAlias.trim() === "") {
    findings.push(f(
      "LITELLM-NO-FALLBACK", "low", "reliability",
      "No fallback, so a provider outage is an outage",
      "router_settings",
      "Retries handle a failed request against the same deployment. A fallback handles the deployment being gone, which is the failure a proxy is best placed to absorb and the one it does nothing about by default.",
      "Add a fallback to a different provider under a different alias. It is one line and it is most of the value of running this.",
    ));
  }

  findings.push(f(
    "LITELLM-NO-SECRETS", "info", "security",
    "Every credential here is a variable name, never a value",
    "api_key",
    "This config is a file that gets committed. A literal key in it is a key in your history, and rotating it afterwards does not remove it from the clones. LiteLLM reads os.environ/NAME at load time, so the file stays safe to commit.",
    "Set the variables in the environment or in a secret manager. Nothing you type into this page is written into the output.",
  ));

  const criticals = findings.filter((x) => x.severity === "critical").length;
  return {
    verdict: {
      ok: true,
      title: criticals > 0
        ? `${criticals} problem${criticals === 1 ? "" : "s"} that will send this to the wrong API`
        : `${s.alias} routed to ${model}`,
      detail: `Start it with: litellm --config config.yaml. Clients then call model="${s.alias}" against the proxy, and never name the real model.`,
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "config.yaml",
  };
}

// =============================================================================
// 2. vLLM server command
// =============================================================================

/**
 * Hugging Face repository paths, by the architecture table's model id.
 *
 * Deliberately NOT a field on ModelArch. That table is architecture, which is
 * fixed once a model ships and is verified by recomputing its own parameter
 * count. A repository path is a name on somebody else's website: it can be
 * renamed, gated or moved, and it has no oracle. Keeping it here means the
 * table that carries a correctness guarantee is not diluted with a string that
 * cannot have one, and a wrong entry costs a corrected command rather than a
 * wrong memory calculation.
 */
/**
 * Canonical repository names, where they differ from the one the architecture
 * was read from.
 *
 * This used to be the ONLY source of a path, and a map keyed on eleven
 * hand-written model ids. The architecture table is generated now and every row
 * carries the repository it came from, so this is an override rather than a
 * lookup: it exists because gated repositories are read through mirrors, and
 * `vllm serve unsloth/Meta-Llama-3.1-8B-Instruct` would be a working command
 * that names the wrong publisher. Anything not listed falls back to the row's
 * own repository, so a model added by the fetch script needs no entry here.
 */
export const HF_PATHS: Record<string, string> = {
  "llama-3.2-1b-instruct": "meta-llama/Llama-3.2-1B-Instruct",
  "llama-3.2-3b-instruct": "meta-llama/Llama-3.2-3B-Instruct",
  "llama-3.1-8b-instruct": "meta-llama/Llama-3.1-8B-Instruct",
  "llama-3.1-70b-instruct": "meta-llama/Llama-3.1-70B-Instruct",
  "llama-3.3-70b-instruct": "meta-llama/Llama-3.3-70B-Instruct",
  "llama-4-scout-17b-16e": "meta-llama/Llama-4-Scout-17B-16E-Instruct",
  "gemma-2-2b": "google/gemma-2-2b-it",
  "gemma-2-9b": "google/gemma-2-9b-it",
  "gemma-2-27b": "google/gemma-2-27b-it",
  "gemma-3-270m": "google/gemma-3-270m",
  "gemma-3-1b": "google/gemma-3-1b-it",
  "gemma-3-4b": "google/gemma-3-4b-it",
  "gemma-3-12b": "google/gemma-3-12b-it",
  "gemma-3-27b": "google/gemma-3-27b-it",
};

export interface VllmSpec {
  model: string;
  hfPath: string;
  servedName: string;
  gpuCount: number;
  gpuVramGib: number;
  maxModelLen: number;
  maxNumSeqs: number;
  gpuMemoryUtilization: number;
  quant: string;
  kvDtype: string;
  prefixCaching: boolean;
  host: string;
  port: number;
  apiKeyVar: string;
  toolCalling: boolean;
}

export const readVllmSpec = (input: string): VllmSpec => {
  const p = parseParams(input);
  return {
    model: str(p, "model", "llama-3.1-8b-instruct"),
    hfPath: str(p, "hf-path", ""),
    servedName: str(p, "served-name", ""),
    gpuCount: Math.max(1, Math.round(num(p, "gpu-count", 1))),
    gpuVramGib: Math.max(1, num(p, "gpu-vram", 80)),
    maxModelLen: Math.max(1, Math.round(num(p, "max-model-len", 8192))),
    maxNumSeqs: Math.max(1, Math.round(num(p, "max-num-seqs", 256))),
    gpuMemoryUtilization: Math.min(1, Math.max(0.1, num(p, "gpu-memory-utilization", 0.9))),
    quant: str(p, "quant", "fp16"),
    kvDtype: str(p, "kv-dtype", "auto"),
    prefixCaching: yes(p, "prefix-caching", true),
    host: str(p, "host", "127.0.0.1"),
    port: Math.round(num(p, "port", 8000)),
    apiKeyVar: str(p, "api-key-var", "VLLM_API_KEY"),
    toolCalling: yes(p, "tool-calling", false),
  };
};

export interface VllmFit {
  /** Bytes the weights occupy across all GPUs. */
  weights: number;
  /** Bytes vLLM is allowed to use in total, after the utilisation fraction. */
  budget: number;
  /** What is left for the KV cache after the weights. */
  kvAvailable: number;
  /** Bytes of KV cache the requested max_model_len times max_num_seqs needs. */
  kvRequested: number;
  /** Sequences that actually fit at max_model_len. */
  concurrentSequences: number;
  /** The longest max_model_len that fits at max_num_seqs 1. */
  maxLenAtOne: number;
  fits: boolean;
}

/**
 * Whether the requested vLLM configuration will start.
 *
 * vLLM allocates `gpu_memory_utilization` of each card, subtracts the weights,
 * and turns the rest into KV cache blocks. If the result cannot hold ONE
 * sequence of `max_model_len` tokens it refuses to start, with an error that
 * names the sequence length and not the two settings that actually decide it.
 *
 * The KV arithmetic is imported from llm-vram.ts rather than restated, so a
 * correction to grouped-query attention or to tensor-parallel head replication
 * lands in both places at once. That replication is why adding GPUs can shrink
 * the usable KV cache per card rather than growing it.
 */
export const vllmFit = (s: VllmSpec): VllmFit | null => {
  const arch = findModel(s.model);
  if (arch === undefined) return null;
  const quant = findQuant(QUANTS, s.quant) ?? QUANTS[0];
  const kvBpw = s.kvDtype === "fp8" ? 8 : 16;

  const weights = weightBytes(arch, quant.bpw);
  const budget = s.gpuVramGib * GIB * s.gpuCount * s.gpuMemoryUtilization;
  const kvAvailable = budget - weights;
  const heads = effectiveKvHeads(arch, s.gpuCount);
  const perTokenPerSeq = kvCacheBytes(arch, 1, 1, kvBpw, heads);
  const kvRequested = perTokenPerSeq * s.maxModelLen * s.maxNumSeqs;

  return {
    weights,
    budget,
    kvAvailable,
    kvRequested,
    concurrentSequences: kvAvailable <= 0
      ? 0
      : Math.floor(kvAvailable / (perTokenPerSeq * s.maxModelLen)),
    maxLenAtOne: kvAvailable <= 0 ? 0 : Math.floor(kvAvailable / perTokenPerSeq),
    fits: kvAvailable > perTokenPerSeq * s.maxModelLen,
  };
};

const human = (bytes: number): string => {
  if (bytes <= 0) return "0";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value < 10 ? value.toFixed(2) : value < 100 ? value.toFixed(1) : value.toFixed(0)} ${units[unit]}`;
};

export function generateVllmCommand(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to generate", detail: "Pick a model and say how many GPUs it has to run on." },
      findings: [],
    };
  }

  const s = readVllmSpec(input);
  const arch = findModel(s.model);
  const quant = findQuant(QUANTS, s.quant) ?? QUANTS[0];
  const findings: Finding[] = [];

  const path = s.hfPath.trim() !== "" ? s.hfPath.trim() : (HF_PATHS[s.model] ?? findModel(s.model)?.repo ?? s.model);
  const served = s.servedName.trim() !== "" ? s.servedName.trim() : "";

  const args: string[] = [`vllm serve ${path}`];
  if (served !== "") args.push(`  --served-model-name ${served}`);
  if (s.gpuCount > 1) args.push(`  --tensor-parallel-size ${s.gpuCount}`);
  args.push(`  --max-model-len ${s.maxModelLen}`);
  args.push(`  --max-num-seqs ${s.maxNumSeqs}`);
  args.push(`  --gpu-memory-utilization ${s.gpuMemoryUtilization}`);
  // No --quantization flag for AWQ or GPTQ. vLLM reads quantization_config out
  // of the checkpoint's own config.json and picks the right kernel, and forcing
  // the flag is a guess between two formats this page cannot tell apart: naming
  // awq on a GPTQ checkpoint fails at load. fp8 is different, because there it
  // is an instruction to quantise on the fly rather than a description of the
  // weights already on disk.
  if (s.quant === "fp8") args.push("  --quantization fp8");
  if (s.kvDtype !== "auto") args.push(`  --kv-cache-dtype ${s.kvDtype}`);
  if (s.prefixCaching) args.push("  --enable-prefix-caching");
  if (s.toolCalling) {
    args.push("  --enable-auto-tool-choice");
    args.push("  --tool-call-parser hermes");
  }
  args.push(`  --host ${s.host}`);
  args.push(`  --port ${s.port}`);
  args.push(`  --api-key "$${envName(s.apiKeyVar)}"`);

  const command = args.join(" \\\n");

  const fit = vllmFit(s);
  const panel = [command];
  if (fit !== null && arch !== undefined) {
    // Labels vary in length with the model and the settings, so the column is
    // computed rather than spaced by hand: a table that only lines up for the
    // default inputs is worse than one that never does.
    const rows: Array<[string, string]> = [
      [`weights at ${quant.label}`, human(fit.weights)],
      [`budget at ${s.gpuMemoryUtilization} of ${s.gpuCount} x ${s.gpuVramGib} GiB`, human(fit.budget)],
      ["left for the KV cache", human(fit.kvAvailable)],
      [`needed for ${s.maxNumSeqs} x ${s.maxModelLen} tokens`, human(fit.kvRequested)],
      ["sequences that actually fit", String(fit.concurrentSequences)],
      ["longest context at one sequence", `${fit.maxLenAtOne.toLocaleString("en")} tokens`],
    ];
    const width = Math.max(...rows.map(([label]) => label.length));
    panel.push(
      "",
      "# memory, from the architecture rather than a rule of thumb",
      ...rows.map(([label, value]) => `#   ${label.padEnd(width)}  ${value}`),
    );
  }

  // --- findings -------------------------------------------------------------------
  if (arch === undefined) {
    findings.push(f(
      "VLLM-UNKNOWN-MODEL", "info", "validity",
      "No architecture for this model, so the memory check is skipped",
      "model",
      "The command below is still correct. What cannot be computed is whether it will start, because that depends on layer count, KV head count and head dimension, and this page only carries those for the models in its table.",
      "Pick a model from the list to get the fit check, or run the command and read the KV cache line vLLM prints at startup.",
    ));
  } else if (fit !== null) {
    if (fit.kvAvailable <= 0) {
      findings.push(f(
        "VLLM-WEIGHTS-DO-NOT-FIT", "critical", "reliability",
        `The weights alone are ${human(fit.weights)} and the budget is ${human(fit.budget)}`,
        "--gpu-memory-utilization",
        "There is no KV cache to allocate because the model does not fit in the first place. vLLM fails at load rather than at the first request, which at least makes it obvious, and no amount of lowering max-model-len will help.",
        `Add GPUs, or quantise. At ${s.gpuVramGib} GiB per card this needs at least ${Math.ceil(fit.weights / (s.gpuVramGib * GIB * s.gpuMemoryUtilization))} of them for the weights alone, before any KV cache.`,
        `${human(fit.weights)} against ${human(fit.budget)}`,
      ));
    } else if (!fit.fits) {
      findings.push(f(
        "VLLM-KV-TOO-SMALL", "critical", "reliability",
        `max-model-len ${s.maxModelLen} does not fit: the KV cache holds ${fit.maxLenAtOne.toLocaleString("en")} tokens`,
        "--max-model-len",
        "This is the error vLLM refuses to start with, and it names the sequence length, which sends people to lower the context. The context is only one of the three terms: the memory fraction and the weights decide how much cache there is at all.",
        `Either lower max-model-len to ${fit.maxLenAtOne.toLocaleString("en")} or below, raise gpu-memory-utilization if the card has room, quantise the weights, or add GPUs.`,
        `needs ${human(fit.kvRequested / s.maxNumSeqs)} for one sequence, has ${human(fit.kvAvailable)}`,
      ));
    } else if (fit.concurrentSequences < s.maxNumSeqs) {
      findings.push(f(
        "VLLM-CONCURRENCY-CAPPED", "high", "reliability",
        `max-num-seqs is ${s.maxNumSeqs} and the KV cache holds ${fit.concurrentSequences} sequences at full length`,
        "--max-num-seqs",
        "vLLM starts and serves. What it does under load is queue, because a request only runs when there are free KV blocks for it, so the effective concurrency is the cache size rather than the setting. Requests shorter than max-model-len use fewer blocks, so the real number sits between these two and moves with your traffic.",
        `Treat ${fit.concurrentSequences} as the floor at full context. Raise it by lowering max-model-len, quantising the KV cache with --kv-cache-dtype fp8, or adding memory.`,
        `${fit.concurrentSequences} against a declared ${s.maxNumSeqs}`,
      ));
    }

    if (arch.heads % s.gpuCount !== 0 && s.gpuCount > 1) {
      findings.push(f(
        "VLLM-TP-NOT-DIVISOR", "critical", "validity",
        `tensor-parallel-size ${s.gpuCount} does not divide ${arch.label}'s ${arch.heads} attention heads`,
        "--tensor-parallel-size",
        "Tensor parallelism splits the heads across devices, so the count has to divide evenly. vLLM refuses to start, and the requirement is a property of the model rather than of your hardware.",
        `Use a size that divides ${arch.heads}: ${[1, 2, 4, 8].filter((n) => arch.heads % n === 0).join(", ")}.`,
      ));
    }
    if (s.gpuCount > arch.kvHeads) {
      findings.push(f(
        "VLLM-KV-HEAD-REPLICATION", "medium", "cost",
        `${s.gpuCount} GPUs against ${arch.kvHeads} KV heads, so the KV cache is replicated`,
        "--tensor-parallel-size",
        "A KV head cannot be split across two devices, so when there are more devices than heads the heads are duplicated. The total KV cache grows rather than staying constant, which means adding a GPU can leave you with less usable context per card than before.",
        `Keep tensor-parallel-size at or below ${arch.kvHeads} and use pipeline parallelism beyond that, or accept the replication deliberately.`,
      ));
    }
  }

  if (s.gpuMemoryUtilization >= 0.95) {
    findings.push(f(
      "VLLM-UTILIZATION-HIGH", "medium", "reliability",
      `gpu-memory-utilization ${s.gpuMemoryUtilization} leaves almost nothing for anything else`,
      "--gpu-memory-utilization",
      "The fraction is of TOTAL card memory, not of free memory, and vLLM preallocates it. Anything else on the card, another process, a display server, a monitoring agent, is now competing for what is left, and the failure is an out of memory error partway through a request rather than at startup.",
      "0.90 is the default for a reason. Raise it only on a card doing nothing else, and remember that the CUDA context itself is outside this fraction.",
    ));
  }

  if (s.host === "0.0.0.0") {
    findings.push(f(
      "VLLM-BOUND-EVERYWHERE", "high", "security",
      "Binding to 0.0.0.0 exposes the server on every interface",
      "--host",
      "The OpenAI-compatible API has no authentication unless --api-key is set, and even with a key it is a single shared secret. A GPU server reachable from the network is a GPU somebody else can use, and the request bodies are whatever your users typed.",
      "Bind to 127.0.0.1 and put it behind a proxy that terminates TLS and authenticates, or restrict it at the network. Keep --api-key set either way.",
    ));
  }

  if (!s.prefixCaching) {
    findings.push(f(
      "VLLM-NO-PREFIX-CACHING", "low", "cost",
      "Prefix caching is off",
      "--enable-prefix-caching",
      "It reuses the KV blocks of a shared prompt prefix across requests, which is most of the win on any workload with a common system prompt or a few-shot block. It costs nothing when there is nothing to share, because the blocks are reference counted rather than duplicated.",
      "Turn it on unless you have measured it hurting. The one case where it does is a workload with no shared prefix at all and heavy memory pressure.",
    ));
  }

  return {
    verdict: {
      ok: true,
      title: fit === null || arch === undefined
        ? `A vLLM command for ${path}`
        : fit.fits
          ? `Fits: ${human(fit.kvAvailable)} of KV cache, ${fit.concurrentSequences} sequence${fit.concurrentSequences === 1 ? "" : "s"} at ${s.maxModelLen} tokens`
          : `Will not start: the KV cache holds ${fit.maxLenAtOne.toLocaleString("en")} tokens and max-model-len is ${s.maxModelLen}`,
      detail: `Memory is computed from the architecture table, checked ${ARCH_CHECKED}. It is the same arithmetic as the VRAM calculator on this site and it excludes activation buffers and the CUDA context, which sit outside the utilisation fraction.`,
    },
    findings,
    formatted: panel.join("\n"),
    formattedLabel: "Command",
  };
}

// =============================================================================
// 3. Ollama Modelfile
// =============================================================================

export interface OllamaSpec {
  base: string;
  numCtx: number;
  numPredict: number;
  temperature: number;
  topP: number;
  repeatPenalty: number;
  stopTokens: string;
  system: string;
  numParallel: number;
  keepAlive: string;
  host: string;
  modelContextLimit: number;
}

/**
 * Ollama's default context length.
 *
 * This is the number the whole tool exists for. It has moved between releases,
 * which is itself the point: whatever it is on the version you are running, it
 * is far below what the model supports, and exceeding it truncates the prompt
 * from the front with no error and no warning. `ollama show <model>` prints the
 * value your installation is actually using.
 */
export const OLLAMA_DEFAULT_NUM_CTX = 4096;

export const readOllamaSpec = (input: string): OllamaSpec => {
  const p = parseParams(input);
  return {
    base: str(p, "base", "llama3.1:8b"),
    numCtx: Math.max(1, Math.round(num(p, "num-ctx", OLLAMA_DEFAULT_NUM_CTX))),
    numPredict: Math.round(num(p, "num-predict", -1)),
    temperature: num(p, "temperature", 0.7),
    topP: num(p, "top-p", 0.9),
    repeatPenalty: num(p, "repeat-penalty", 1.1),
    stopTokens: str(p, "stop-tokens", ""),
    system: str(p, "system", ""),
    numParallel: Math.max(1, Math.round(num(p, "num-parallel", 1))),
    keepAlive: str(p, "keep-alive", "5m"),
    host: str(p, "host", "127.0.0.1"),
    modelContextLimit: Math.max(0, Math.round(num(p, "model-context-limit", 131072))),
  };
};

export function generateOllamaModelfile(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to generate", detail: "Name the base model to build on, for example llama3.1:8b." },
      findings: [],
    };
  }

  const s = readOllamaSpec(input);
  const findings: Finding[] = [];

  const lines: string[] = [`FROM ${s.base}`, ""];
  lines.push(`PARAMETER num_ctx ${s.numCtx}`);
  if (s.numPredict >= 0) lines.push(`PARAMETER num_predict ${s.numPredict}`);
  lines.push(`PARAMETER temperature ${s.temperature}`);
  lines.push(`PARAMETER top_p ${s.topP}`);
  lines.push(`PARAMETER repeat_penalty ${s.repeatPenalty}`);
  const stops = s.stopTokens.split(",").map((x) => x.trim()).filter(Boolean);
  for (const stop of stops) lines.push(`PARAMETER stop "${stop}"`);
  if (s.system.trim() !== "") {
    lines.push("", `SYSTEM """${s.system.trim()}"""`);
  }

  const perRequest = Math.floor(s.numCtx / s.numParallel);
  lines.push(
    "",
    "# Build and run:",
    "#   ollama create my-model -f Modelfile",
    "#   ollama run my-model",
    "#",
    "# Environment, on the SERVER rather than in this file:",
    `#   OLLAMA_HOST=${s.host}:11434`,
    `#   OLLAMA_NUM_PARALLEL=${s.numParallel}`,
    `#   OLLAMA_KEEP_ALIVE=${s.keepAlive}`,
  );

  // --- findings -------------------------------------------------------------------
  if (s.numCtx <= OLLAMA_DEFAULT_NUM_CTX && s.modelContextLimit > s.numCtx * 2) {
    findings.push(f(
      "OLLAMA-DEFAULT-CTX", "critical", "reliability",
      `num_ctx is ${s.numCtx} and the model supports ${s.modelContextLimit.toLocaleString("en")}`,
      "num_ctx",
      "Ollama does not use the model's context length, it uses its own default, and anything past it is dropped from the FRONT of the prompt. No error, no warning, no field in the response saying it happened. The symptom is a model that has forgotten your system prompt or the beginning of a document, which reads as the model being bad rather than as the prompt being cut.",
      `Set num_ctx to what you actually need. Raising it costs KV cache memory, which is why the default is low, so set it to the real requirement rather than to the model's maximum.`,
      `${s.numCtx} of ${s.modelContextLimit.toLocaleString("en")}`,
    ));
  }

  if (s.numParallel > 1) {
    findings.push(f(
      "OLLAMA-PARALLEL-DIVIDES-CTX", "high", "reliability",
      `OLLAMA_NUM_PARALLEL=${s.numParallel} splits num_ctx, so each request gets ${perRequest.toLocaleString("en")} tokens`,
      "OLLAMA_NUM_PARALLEL",
      "The context is allocated once and divided between the concurrent slots. A server configured for 16k and four parallel requests gives each request 4k, and the truncation is the same silent one as the default. This catches people out because both settings look correct on their own.",
      `Set num_ctx to ${s.numParallel} times what one request needs, which here would be ${(s.numParallel * s.numCtx).toLocaleString("en")} for ${s.numCtx.toLocaleString("en")} each, and check the memory that costs before committing to it.`,
      `${s.numCtx} / ${s.numParallel} = ${perRequest}`,
    ));
  }

  if (s.numCtx > 32768) {
    findings.push(f(
      "OLLAMA-CTX-MEMORY", "medium", "cost",
      `num_ctx ${s.numCtx.toLocaleString("en")} is a large KV cache allocation`,
      "num_ctx",
      "The cache is allocated up front and scales linearly with this. When the model plus the cache no longer fit on the GPU, Ollama does not fail: it moves layers to the CPU and keeps serving, an order of magnitude slower, with nothing in the output to say so. A model that suddenly got slow after a config change is almost always this.",
      "Check the split with ollama ps, which prints the GPU and CPU percentages. If it is not 100% GPU, lower num_ctx or use a smaller quantisation.",
    ));
  }

  if (stops.length === 0) {
    findings.push(f(
      "OLLAMA-NO-STOP", "low", "reliability",
      "No stop tokens declared",
      "PARAMETER stop",
      "The base model's template usually supplies them, and a custom SYSTEM block or a fine-tune with a different template can leave the model running past the end of its turn, generating the next user message itself. Declaring them here overrides whatever the base carried.",
      "If the output ever contains a turn the model should not have written, add the template's end token as a stop parameter.",
    ));
  }

  if (s.temperature === 0) {
    findings.push(f(
      "OLLAMA-TEMPERATURE-ZERO", "info", "reliability",
      "temperature 0 is near-deterministic and not deterministic",
      "temperature",
      "It makes sampling greedy, which removes one source of variation. Floating point non-determinism on a GPU, batching effects, and any change in the surrounding context still move the output. Treating it as a guarantee is how a test suite becomes flaky in a way nobody can reproduce locally.",
      "Use it for consistency rather than for reproducibility, and pin the model tag as well: a tag like llama3.1:8b moves when the registry does.",
    ));
  }

  if (s.host === "0.0.0.0") {
    findings.push(f(
      "OLLAMA-EXPOSED", "critical", "security",
      "OLLAMA_HOST=0.0.0.0 exposes an API with no authentication",
      "OLLAMA_HOST",
      "Ollama has no authentication at all. Bound to every interface it lets anyone on the network run inference, pull models onto your disk, and delete the ones you have. There is no key to set, so the network is the only control.",
      "Keep it on 127.0.0.1 and put a reverse proxy in front if it needs to be reachable. If it must bind wider, restrict the port at the firewall rather than relying on nobody looking.",
    ));
  }

  if (s.keepAlive.trim() === "0" || /^0[a-z]*$/i.test(s.keepAlive.trim())) {
    findings.push(f(
      "OLLAMA-KEEP-ALIVE-ZERO", "medium", "cost",
      "keep_alive 0 unloads the model after every request",
      "OLLAMA_KEEP_ALIVE",
      "It frees the memory immediately, and the next request pays the full load time again, which for a large model on a slow disk is tens of seconds. It is the right setting for a shared machine and the wrong one for anything serving traffic.",
      "Use a duration that covers the gaps in your traffic, or -1 to keep it resident indefinitely on a dedicated machine.",
    ));
  }

  return {
    verdict: {
      ok: true,
      title: s.numParallel > 1
        ? `${s.numCtx.toLocaleString("en")} tokens of context, ${perRequest.toLocaleString("en")} per concurrent request`
        : `${s.numCtx.toLocaleString("en")} tokens of context on ${s.base}`,
      detail: "Ollama's own default context is far below what any current model supports, and going past it truncates the prompt from the front with no error. Setting it explicitly is most of what this file is for.",
    },
    findings,
    formatted: lines.join("\n"),
    formattedLabel: "Modelfile",
  };
}

// =============================================================================
// Form schemas
// =============================================================================

export const LITELLM_SECTIONS: SpecSection[] = [
  {
    legend: "The model entry",
    fields: [
      {
        name: "alias", label: "Alias, what your clients call", type: "text", value: "smart",
        hint: "Name it after the role rather than the model. Changing providers should not mean changing application code, which is the reason to run a proxy.",
      },
      {
        name: "provider", label: "Provider", type: "select", value: "anthropic",
        options: LITELLM_PROVIDERS.map((p) => ({ value: p.id, label: p.label })),
      },
      {
        name: "model", label: "Real model name", type: "text", placeholder: "from the provider",
        hint: "The provider prefix is added for you if it is missing. On Azure this is the DEPLOYMENT name, not the model name.",
      },
      {
        name: "api-base", label: "API base URL", type: "text", placeholder: "required for Azure and local endpoints",
        hint: "For a local server this is what stops the request going to OpenAI. Most OpenAI-compatible servers mount at /v1.",
      },
      { name: "api-version", label: "Azure API version", type: "text", value: "2024-10-21" },
      {
        name: "key-var", label: "Environment variable holding the key", type: "text", value: "ANTHROPIC_API_KEY",
        hint: "A NAME, never a value. Nothing typed on this page is written into the generated config.",
      },
    ],
  },
  {
    legend: "Routing",
    fields: [
      {
        name: "deployments", label: "Deployments under this alias", type: "number", min: 1, value: 1,
        hint: "More than one entry sharing a model_name is a load-balanced group, not a duplicate key. That is how LiteLLM declares one.",
      },
      {
        name: "routing-strategy", label: "Routing strategy", type: "select", value: "simple-shuffle",
        options: [
          { value: "simple-shuffle", label: "simple-shuffle" },
          { value: "least-busy", label: "least-busy" },
          { value: "usage-based-routing-v2", label: "usage-based-routing-v2" },
          { value: "latency-based-routing", label: "latency-based-routing" },
        ],
      },
      { name: "rpm", label: "Requests per minute, per deployment", type: "number", min: 0, placeholder: "optional" },
      { name: "tpm", label: "Tokens per minute, per deployment", type: "number", min: 0, placeholder: "optional" },
      {
        name: "fallback-alias", label: "Fall back to this alias", type: "text", placeholder: "optional",
        hint: "Retries cover a failed request. A fallback covers the provider being gone, which is the failure a proxy is best placed to absorb.",
      },
      { name: "num-retries", label: "Retries", type: "number", min: 0, value: 2 },
    ],
  },
  {
    legend: "Proxy settings",
    fields: [
      {
        name: "drop-params", label: "Drop unsupported parameters", type: "checkbox", checked: false,
        hint: "Makes one client work across providers, and silently deletes a response_format or a seed the target does not support rather than erroring.",
      },
      { name: "cache", label: "Enable the Redis response cache", type: "checkbox", checked: false },
      { name: "master-key-var", label: "Environment variable holding the master key", type: "text", value: "LITELLM_MASTER_KEY" },
    ],
  },
];

export const VLLM_SECTIONS: SpecSection[] = [
  {
    legend: "Model",
    hint: `Architectures checked against published configs on ${ARCH_CHECKED}. The memory check needs them, so it is skipped for a model not in this list.`,
    fields: [
      {
        name: "model", label: "Model", type: "select", value: "llama-3.1-8b-instruct",
        options: ARCHITECTURES.map((m) => ({ value: m.id, label: m.label })),
      },
      { name: "hf-path", label: "Hugging Face path, if different", type: "text", placeholder: "from the model" },
      {
        name: "served-name", label: "Served model name", type: "text", placeholder: "optional",
        hint: "The short alias clients use in the model field. Without it they have to send the full repository path.",
      },
      {
        name: "quant", label: "Weight precision", type: "select", value: "fp16",
        options: QUANTS.filter((q) => ["fp16", "fp8", "gptq-4bit"].includes(q.id))
          .map((q) => ({ value: q.id, label: q.label })),
        hint: "vLLM serves fp16, fp8 and AWQ or GPTQ 4-bit. GGUF quantisations are llama.cpp and Ollama territory, not vLLM's.",
      },
    ],
  },
  {
    legend: "Hardware and memory",
    fields: [
      { name: "gpu-count", label: "GPUs", type: "number", min: 1, value: 1 },
      { name: "gpu-vram", label: "VRAM per GPU, GiB", type: "number", min: 1, value: 80 },
      {
        name: "gpu-memory-utilization", label: "GPU memory utilisation", type: "number", min: 0.1, step: 0.05, value: 0.9,
        hint: "A fraction of TOTAL card memory, not of free memory, and vLLM preallocates it. Anything else on the card competes for the rest.",
      },
      {
        name: "max-model-len", label: "max-model-len, tokens", type: "number", min: 1, value: 8192,
        hint: "A KV cache promise rather than a limit: vLLM refuses to start if the cache cannot hold one sequence this long.",
      },
      {
        name: "max-num-seqs", label: "max-num-seqs", type: "number", min: 1, value: 256,
        hint: "Concurrent sequences. Multiplied by max-model-len this is what the KV cache has to hold.",
      },
      {
        name: "kv-dtype", label: "KV cache dtype", type: "select", value: "auto",
        options: [
          { value: "auto", label: "auto (matches the weights)" },
          { value: "fp8", label: "fp8 (halves the cache)" },
        ],
      },
    ],
  },
  {
    legend: "Server",
    fields: [
      { name: "prefix-caching", label: "Enable prefix caching", type: "checkbox", checked: true },
      { name: "tool-calling", label: "Enable automatic tool choice", type: "checkbox", checked: false },
      {
        name: "host", label: "Bind address", type: "select", value: "127.0.0.1",
        options: [
          { value: "127.0.0.1", label: "127.0.0.1, loopback only" },
          { value: "0.0.0.0", label: "0.0.0.0, every interface" },
        ],
      },
      { name: "port", label: "Port", type: "number", min: 1, value: 8000 },
      { name: "api-key-var", label: "Environment variable holding the API key", type: "text", value: "VLLM_API_KEY" },
    ],
  },
];

export const OLLAMA_SECTIONS: SpecSection[] = [
  {
    legend: "Model",
    fields: [
      {
        name: "base", label: "Base model", type: "text", value: "llama3.1:8b",
        hint: "Pin the tag. A bare name follows :latest, which moves under you when the registry updates.",
      },
      {
        name: "model-context-limit", label: "Context the model really supports", type: "number", min: 1, value: 131072,
        hint: "From the model card. It is here so the gap between it and num_ctx can be pointed at, because that gap is where prompts disappear.",
      },
      {
        name: "system", label: "System prompt", type: "textarea", placeholder: "optional",
        hint: "Baked into the model, so every caller gets it without sending it. That also means changing it means rebuilding.",
      },
    ],
  },
  {
    legend: "Context and sampling",
    fields: [
      {
        name: "num-ctx", label: "num_ctx", type: "number", min: 1, value: 8192,
        hint: `Ollama's own default is around ${OLLAMA_DEFAULT_NUM_CTX} regardless of what the model supports, and everything past it is dropped from the front with no error.`,
      },
      { name: "num-predict", label: "num_predict, output cap", type: "number", min: -1, value: -1 },
      { name: "temperature", label: "temperature", type: "number", min: 0, step: 0.05, value: 0.7 },
      { name: "top-p", label: "top_p", type: "number", min: 0, step: 0.05, value: 0.9 },
      { name: "repeat-penalty", label: "repeat_penalty", type: "number", min: 0, step: 0.05, value: 1.1 },
      {
        name: "stop-tokens", label: "Stop tokens, comma separated", type: "text", placeholder: "optional",
        hint: "Override the base template's. Needed when a custom template leaves the model writing the next turn itself.",
      },
    ],
  },
  {
    legend: "Server",
    fields: [
      {
        name: "num-parallel", label: "OLLAMA_NUM_PARALLEL", type: "number", min: 1, value: 1,
        hint: "Concurrent requests. This DIVIDES num_ctx between them, so raising it silently shortens every request's context.",
      },
      {
        name: "keep-alive", label: "OLLAMA_KEEP_ALIVE", type: "text", value: "5m",
        hint: "How long the model stays resident after the last request. 0 unloads immediately and pays the load time again; -1 keeps it forever.",
      },
      {
        name: "host", label: "OLLAMA_HOST bind address", type: "select", value: "127.0.0.1",
        options: [
          { value: "127.0.0.1", label: "127.0.0.1, loopback only" },
          { value: "0.0.0.0", label: "0.0.0.0, every interface" },
        ],
      },
    ],
  },
];
