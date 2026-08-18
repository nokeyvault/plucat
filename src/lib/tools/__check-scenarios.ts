// Every scenario in tool-scenarios.ts, run through the real evaluator.
//
// This is the scenario half of __check-examples.ts, and it exists for the same
// reason: a worked example is only worth having if something enforces that it
// still demonstrates what its label claims. A scenario labelled "an explicit
// Deny wins" that evaluates to allowed is worse than no scenario at all,
// because a reader will believe it.
//
// The evaluator is a pure function over (policies, request), so this needs no
// DOM. What it cannot check is that the loader puts the values into the right
// fields; that is what the data-eval attribute assertions below are for, read
// straight out of the component's markup.

import { readFileSync } from "node:fs";
import { evaluate, type PolicyInput, type PolicyKind } from "./iam-evaluate";
import { TOOL_SCENARIOS, type FormScenario } from "../../data/tool-scenarios";
import {
  REDIS_CONF_SECTIONS, redisConfForm, generateRedisConf,
  REDIS_ACL_SECTIONS, redisAclForm, generateAcl,
  REDIS_MAXMEMORY_SECTIONS, redisMaxmemoryForm, generateMaxmemory,
  REDIS_PERSISTENCE_SECTIONS, redisPersistenceForm, generatePersistence,
  REDIS_LUA_SECTIONS, redisLuaForm, generateLuaScript,
  REDIS_TLS_SECTIONS, redisTlsForm, generateTls,
  REDIS_SENTINEL_SECTIONS, redisSentinelForm, generateSentinel,
  REDIS_CLUSTER_SECTIONS, redisClusterForm, generateCluster,
  REDIS_COMPOSE_SECTIONS, redisComposeForm, generateCompose,
  REDIS_CLIENT_SECTIONS, redisClientForm, generateClientConfig,
} from "./redis-generate";
import {
  REDIS_SET_SECTIONS, redisSetForm, buildSetCommand,
  REDIS_ZRANGE_SECTIONS, redisZrangeForm, buildZrange,
} from "./redis-command-build";
import { STS_ASSUME_ROLE_SECTIONS, stsAssumeRoleForm, buildAssumeRole } from "./aws-identity";
import { OCI_LABELS_SECTIONS, ociLabelsForm, generateOciLabels } from "./docker-config-gen";
import { VRAM_SECTIONS, planVram } from "./llm-vram";
import {
  WHAT_CAN_I_RUN_SECTIONS, planWhatCanIRun, SPEED_SECTIONS, estimateSpeed,
  QUANT_COMPARE_SECTIONS, compareQuants,
} from "./llm-hardware";
import { CORS_SECTIONS, analyzeCors } from "./cors";
import { CHUNKING_SECTIONS, planChunking } from "./rag-chunking";
import { ACTIONS_COST_SECTIONS, estimateActionsCost } from "./github-actions";
import { POOL_SECTIONS, planConnectionPool } from "./postgres";
import { CHAT_TEMPLATE_SECTIONS, renderChatTemplate } from "./chat-template";
import { SCAFFOLD_SECTIONS, generateMcpServer } from "./mcp-scaffold";
import { VECTOR_DB_SECTIONS, sizeVectorStore } from "./vector-db";
import { AGENT_LOOP_SECTIONS, simulateAgentLoop } from "./agent-loop";
import { FINE_TUNING_SECTIONS, estimateFineTuningCost } from "./fine-tuning";
import {
  LITELLM_SECTIONS, generateLiteLlmConfig,
  VLLM_SECTIONS, generateVllmCommand,
  OLLAMA_SECTIONS, generateOllamaModelfile,
} from "./llm-serving";
import { COSMOS_SECTIONS, planCosmosThroughput } from "./azure-sizing";
import { formGeneratorFor } from "./spec-form";
import type { SpecSection } from "./spec-form";

let checks = 0;
const failures: string[] = [];

const ok = (label: string, condition: boolean) => {
  checks += 1;
  if (!condition) failures.push(label);
};

// --- form scenarios ---------------------------------------------------------
//
// The generator registry, keyed by slug, the same shape as the analyzer registry
// in __check-examples.ts and for the same reason: a scenario is only worth having
// if something enforces that it still demonstrates what its label claims.
//
// The scenario's fields go through a real FormData and the tool's real readSpec,
// so this covers the SERIALISER as well as the engine. A field named in a scenario
// but absent from the schema would be silently dropped by paramsFromForm and the
// engine would use its default, producing a scenario that quietly demonstrates
// nothing. That is what the schema cross-check below catches.
interface FormTool {
  sections: SpecSection[];
  readSpec: (data: FormData) => string;
  generate: (spec: string) => string;
  analyze: (input: string) => { findings: Array<{ id: string }> };
}

/** One entry per converted tool. The triple is (schema, adapters, engine). */
const reg = (
  sections: SpecSection[],
  form: { readSpec: (d: FormData) => string; generate: (s: string) => string },
  analyze: (input: string) => { findings: Array<{ id: string }> },
): FormTool => ({ sections, readSpec: form.readSpec, generate: form.generate, analyze });

const FORM_TOOLS: Record<string, FormTool> = {
  "redis-conf-generator": reg(REDIS_CONF_SECTIONS, redisConfForm, generateRedisConf),
  "redis-acl-generator": reg(REDIS_ACL_SECTIONS, redisAclForm, generateAcl),
  "redis-maxmemory-config-generator": reg(REDIS_MAXMEMORY_SECTIONS, redisMaxmemoryForm, generateMaxmemory),
  "redis-persistence-config-generator": reg(REDIS_PERSISTENCE_SECTIONS, redisPersistenceForm, generatePersistence),
  "redis-lua-script-generator": reg(REDIS_LUA_SECTIONS, redisLuaForm, generateLuaScript),
  "redis-tls-config-generator": reg(REDIS_TLS_SECTIONS, redisTlsForm, generateTls),
  "redis-sentinel-config-generator": reg(REDIS_SENTINEL_SECTIONS, redisSentinelForm, generateSentinel),
  "redis-cluster-config-generator": reg(REDIS_CLUSTER_SECTIONS, redisClusterForm, generateCluster),
  "redis-docker-compose-generator": reg(REDIS_COMPOSE_SECTIONS, redisComposeForm, generateCompose),
  "redis-client-config-generator": reg(REDIS_CLIENT_SECTIONS, redisClientForm, generateClientConfig),
  "redis-set-command-builder": reg(REDIS_SET_SECTIONS, redisSetForm, buildSetCommand),
  "redis-zrange-builder": reg(REDIS_ZRANGE_SECTIONS, redisZrangeForm, buildZrange),
  "sts-assume-role-builder": reg(STS_ASSUME_ROLE_SECTIONS, stsAssumeRoleForm, buildAssumeRole),
  "oci-image-labels-generator": reg(OCI_LABELS_SECTIONS, ociLabelsForm, generateOciLabels),
  "llm-vram-calculator": reg(VRAM_SECTIONS, formGeneratorFor(VRAM_SECTIONS, planVram), planVram),
  "what-llm-can-i-run": reg(WHAT_CAN_I_RUN_SECTIONS, formGeneratorFor(WHAT_CAN_I_RUN_SECTIONS, planWhatCanIRun), planWhatCanIRun),
  "llm-inference-speed-calculator": reg(SPEED_SECTIONS, formGeneratorFor(SPEED_SECTIONS, estimateSpeed), estimateSpeed),
  "llm-quantization-comparison": reg(QUANT_COMPARE_SECTIONS, formGeneratorFor(QUANT_COMPARE_SECTIONS, compareQuants), compareQuants),
  "cors-preflight-explainer": reg(CORS_SECTIONS, formGeneratorFor(CORS_SECTIONS, analyzeCors), analyzeCors),
  "rag-chunking-planner": reg(CHUNKING_SECTIONS, formGeneratorFor(CHUNKING_SECTIONS, planChunking), planChunking),
  "github-actions-minutes-calculator": reg(ACTIONS_COST_SECTIONS, formGeneratorFor(ACTIONS_COST_SECTIONS, estimateActionsCost), estimateActionsCost),
  "postgres-connection-pool-calculator": reg(POOL_SECTIONS, formGeneratorFor(POOL_SECTIONS, planConnectionPool), planConnectionPool),
  "chat-template-renderer": reg(CHAT_TEMPLATE_SECTIONS, formGeneratorFor(CHAT_TEMPLATE_SECTIONS, renderChatTemplate), renderChatTemplate),
  "mcp-server-scaffolding-generator": reg(SCAFFOLD_SECTIONS, formGeneratorFor(SCAFFOLD_SECTIONS, generateMcpServer), generateMcpServer),
  "vector-database-sizing-calculator": reg(VECTOR_DB_SECTIONS, formGeneratorFor(VECTOR_DB_SECTIONS, sizeVectorStore), sizeVectorStore),
  "llm-agent-cost-calculator": reg(AGENT_LOOP_SECTIONS, formGeneratorFor(AGENT_LOOP_SECTIONS, simulateAgentLoop), simulateAgentLoop),
  "llm-fine-tuning-cost-calculator": reg(FINE_TUNING_SECTIONS, formGeneratorFor(FINE_TUNING_SECTIONS, estimateFineTuningCost), estimateFineTuningCost),
  "litellm-config-generator": reg(LITELLM_SECTIONS, formGeneratorFor(LITELLM_SECTIONS, generateLiteLlmConfig), generateLiteLlmConfig),
  "vllm-server-config-generator": reg(VLLM_SECTIONS, formGeneratorFor(VLLM_SECTIONS, generateVllmCommand), generateVllmCommand),
  "ollama-modelfile-generator": reg(OLLAMA_SECTIONS, formGeneratorFor(OLLAMA_SECTIONS, generateOllamaModelfile), generateOllamaModelfile),
  "azure-cosmos-throughput-calculator": reg(COSMOS_SECTIONS, formGeneratorFor(COSMOS_SECTIONS, planCosmosThroughput), planCosmosThroughput),
};

const checkFormScenario = (slug: string, s: FormScenario, where: string): void => {
  const tool = FORM_TOOLS[slug];
  ok(`${where} has a generator registered in __check-scenarios.ts`, tool !== undefined);
  if (tool === undefined) return;

  // Every field named must exist in the schema, or the value goes nowhere.
  const known = new Set(tool.sections.flatMap((sec) => sec.fields.map((fl) => fl.name)));
  for (const name of Object.keys(s.fields)) {
    ok(`${where} names a field the form has: ${name}`, known.has(name));
  }

  // A real FormData, matching what the browser submits: an unchecked checkbox is
  // ABSENT rather than false, so a false boolean must not be appended at all.
  const data = new FormData();
  for (const [name, value] of Object.entries(s.fields)) {
    if (typeof value === "boolean") {
      if (value) data.append(name, "on");
    } else {
      data.append(name, value);
    }
  }

  const spec = tool.readSpec(data);
  const output = tool.generate(spec);
  ok(`${where} generates a non-empty output`, output.trim() !== "");

  if (s.expectFinding !== undefined) {
    const ids = tool.analyze(spec).findings.map((fi) => fi.id);
    ok(
      `${where} produces ${s.expectFinding}, got: ${ids.join(", ")}`,
      ids.includes(s.expectFinding),
    );
  }
  for (const needle of s.expectOutput ?? []) {
    ok(`${where} output contains ${JSON.stringify(needle)}`, output.includes(needle));
  }
  for (const needle of s.expectAbsent ?? []) {
    ok(`${where} output omits ${JSON.stringify(needle)}`, !output.includes(needle));
  }

  // A scenario with no claim at all is decoration, and would pass forever.
  ok(
    `${where} makes at least one checkable claim`,
    s.expectFinding !== undefined ||
      (s.expectOutput ?? []).length > 0 ||
      (s.expectAbsent ?? []).length > 0,
  );
};

let scenarioCount = 0;

for (const [slug, scenarios] of Object.entries(TOOL_SCENARIOS)) {
  ok(`${slug} has at least one scenario`, scenarios.length > 0);

  // A slug has one kind or the other. ToolScenarios.astro renders them in
  // separate lists and the loader writes into one form, so a mixed slug would
  // ship two Examples lists driving one form.
  ok(
    `${slug} does not mix scenario kinds`,
    new Set(scenarios.map((s) => s.kind)).size === 1,
  );

  for (const s of scenarios) {
    scenarioCount += 1;
    const where = `${slug} / "${s.label}"`;

    ok(`${where} has a label`, s.label.trim() !== "");
    ok(`${where} says what it shows`, s.shows.trim().length > 20);

    if (s.kind === "form") {
      checkFormScenario(slug, s, where);
      continue;
    }

    const policies: PolicyInput[] = (
      Object.entries(s.policies) as [PolicyKind, string][]
    ).map(([kind, text]) => ({ kind, text }));

    ok(`${where} supplies at least one policy`, policies.length > 0);

    const result = evaluate(policies, {
      action: s.request.action,
      resource: s.request.resource,
      principal: s.request.principal,
      sameAccount: s.request.sameAccount,
      context: s.request.context ?? {},
    });

    // The claim. This is the whole point of the file.
    ok(
      `${where} evaluates to ${s.expectOutcome}, not ${result.outcome}`,
      result.outcome === s.expectOutcome,
    );

    // A scenario whose policies do not parse would still produce an outcome,
    // and it would be the wrong one for the wrong reason.
    ok(`${where} has no policy parse errors: ${result.errors.join("; ")}`, result.errors.length === 0);

    // Every policy supplied should have produced at least one trace, or the
    // scenario is showing a policy that had no bearing on the answer.
    for (const p of policies) {
      ok(
        `${where} traces its ${p.kind} policy`,
        result.traces.some((t) => t.kind === p.kind),
      );
    }

  }
}

ok("there are scenarios to check at all", scenarioCount > 0);

// --- the loader's markup contract -------------------------------------------
//
// The loader writes into data-eval-* fields it does not own. If the component
// is renamed or restructured, every scenario button silently stops working and
// no unit test would notice, so the contract is asserted against the real file.

const component = readFileSync("src/components/PolicyEvaluator.astro", "utf8");
for (const attr of [
  "data-eval-action",
  "data-eval-resource",
  "data-eval-principal",
  "data-eval-same-account",
  "data-eval-add-context",
  "data-eval-context-rows",
  "data-eval-context-key",
  "data-eval-context-value",
]) {
  ok(`PolicyEvaluator.astro still has ${attr}`, component.includes(attr));
}
for (const kind of ["identity", "resource", "scp", "boundary"]) {
  ok(
    `PolicyEvaluator.astro still has a ${kind} policy field`,
    component.includes(`data-eval-policy="${kind}"`),
  );
}

// And the scenario markup the loader reads back out of the page.
const scenarioComponent = readFileSync("src/components/ToolScenarios.astro", "utf8");
for (const attr of [
  "data-tool-scenarios",
  "data-scenario",
  "data-scenario-load",
  "data-scenario-field",
  "data-scenario-policy",
  "data-scenario-context",
  // The form half. data-scenario-kind is what the loader branches on, and
  // data-scenario-input is where it reads a form scenario's values from.
  "data-scenario-kind",
  "data-scenario-input",
]) {
  ok(`ToolScenarios.astro still has ${attr}`, scenarioComponent.includes(attr));
}

// The form loader writes into SpecForm's markup, which it does not own either.
const specForm = readFileSync("src/components/SpecForm.astro", "utf8");
for (const attr of ["data-generator-form", "data-generator-output"]) {
  ok(`SpecForm.astro still has ${attr}`, specForm.includes(attr));
}

// Every policy kind a scenario uses must be a kind the form can hold.
const KINDS = new Set(["identity", "resource", "scp", "boundary"]);
for (const [slug, scenarios] of Object.entries(TOOL_SCENARIOS)) {
  for (const s of scenarios) {
    if (s.kind !== "policy") continue;
    for (const kind of Object.keys(s.policies)) {
      ok(`${slug} / "${s.label}" uses a real policy kind: ${kind}`, KINDS.has(kind));
    }
  }
}

if (failures.length > 0) {
  console.error(`${failures.length} of ${checks} scenario checks FAILED:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`${scenarioCount} scenarios, ${checks}/${checks} scenario checks passed`);
