// Builds docs/tools-review.html, a two-tab review page: every tool that is live
// now, and every tool the scale plan proposes.
//
// GENERATED OUTPUT. Do not hand-edit docs/tools-review.html; edit this and
// re-run. The live half is read from src/data/tools.ts through esbuild, and the
// already-triaged half from the same arrays scripts/roadmap-status.mjs uses, so
// neither can drift from the tree. That is the same reasoning as the generated
// README category table: a hand-kept list of 362 names is wrong within a week.
//
//   node scripts/build-tools-review.mjs
//
// The PLANNED catalogue below is the one hand-written part, because it does not
// exist anywhere else yet. It is the batch tables in SCALE-PLAN.md expanded from
// examples into full named lists. Counts per batch match that file on purpose;
// if you change one, change both.

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// --- the planned catalogue ---------------------------------------------------

const PLANNED = [
  {
    wave: "Wave 1",
    title: "Cheap breadth: platforms an existing parser already covers",
    why: "YAML or INI config, so js-yaml plus a short line parser is the whole foundation. Eight platforms with zero tools today.",
    batches: [
      {
        name: "GitLab CI",
        foundation: "YAML, existing",
        tools: [
          "GitLab CI Pipeline Linter",
          "GitLab CI rules Evaluator",
          "only/except to rules Converter",
          "GitLab CI needs DAG Checker",
          "GitLab CI extends Merge Resolver",
          "GitLab CI include Resolver",
          "GitLab CI Cache Key Tester",
          "GitLab CI Artifact Expiry Analyzer",
          "GitLab CI Variable Precedence Resolver",
          "GitLab Runner Tag Matcher",
          "GitLab CI Child Pipeline Tracer",
          "GitLab CI workflow:rules Tester",
          "GitLab CI Environment and Deployment Analyzer",
          "GitLab CI Minutes Cost Calculator",
        ],
      },
      {
        name: "Jenkins and other CI",
        foundation: "Groovy-lite and YAML",
        tools: [
          "Jenkinsfile Declarative Pipeline Linter",
          "Jenkins when Condition Evaluator",
          "Jenkins Agent Label Expression Matcher",
          "Jenkins Credentials Binding Checker",
          "CircleCI Config Validator",
          "CircleCI Orb and Parameter Resolver",
          "Azure Pipelines YAML Validator",
          "Azure Pipelines Expression Tester",
          "Bitbucket Pipelines Validator",
          "Buildkite Pipeline Validator",
          "Drone and Woodpecker Config Validator",
          "CI Matrix Expansion Calculator",
        ],
      },
      {
        name: "GitHub Actions deepening",
        foundation: "YAML, existing. Two tools today",
        tools: [
          "Reusable Workflow Input Checker",
          "Actions permissions Analyzer",
          "GITHUB_TOKEN Scope Explainer",
          "Actions OIDC Trust Condition Builder",
          "Actions Concurrency and Cancellation Tracer",
          "Actions Path and Branch Filter Tester",
          "Actions Matrix include and exclude Tester",
          "Composite Action Linter",
          "Actions Cache Key and Restore Order Tester",
          "Actions Artifact Retention Cost Calculator",
          "Actions Environment and Approval Gate Checker",
          "Actions Context Expression Tester",
          "Actions Runner Label and Group Matcher",
          "Actions Secret and Variable Scope Resolver",
        ],
      },
      {
        name: "Ansible",
        foundation: "YAML, existing",
        tools: [
          "Ansible Playbook Linter",
          "Ansible Variable Precedence Resolver",
          "Ansible Inventory Pattern Tester",
          "Jinja2 Expression Tester",
          "Ansible when Condition Evaluator",
          "Ansible Loop Expansion Viewer",
          "Ansible Handler and notify Tracer",
          "Ansible Vault Payload Inspector",
          "Ansible Role Dependency Graph",
          "Ansible Galaxy Requirements Validator",
          "Ansible Tag and skip-tags Selector",
          "Ansible Module Deprecation Checker",
          "Ansible become and Privilege Escalation Checker",
        ],
      },
      {
        name: "Policy as code",
        foundation: "JSON plus a Rego subset",
        tools: [
          "Rego Policy Linter",
          "Rego input and data Path Checker",
          "OPA Decision Tracer",
          "OPA Bundle Manifest Validator",
          "Conftest Bundle Analyzer",
          "Kyverno Policy Validator",
          "Kyverno Match and Exclude Tester",
          "Gatekeeper ConstraintTemplate Checker",
          "Gatekeeper Constraint Match Tester",
          "CEL Expression Tester",
          "ValidatingAdmissionPolicy Validator",
          "Admission Webhook Match Tester",
          "Mutating Patch Order Tracer",
          "Policy Conflict Detector",
          "Pod Security Standards Checker",
          "Policy Exemption and Namespace Selector Tester",
        ],
      },
      {
        name: "systemd and Linux host",
        foundation: "INI, cheap",
        tools: [
          "systemd Unit File Validator",
          "systemd Dependency and Ordering Tracer",
          "systemd Timer Calendar Tester",
          "systemd Service Type and Readiness Checker",
          "systemd Restart Policy Explainer",
          "systemd Resource Limit Calculator",
          "systemd Path and Socket Unit Validator",
          "systemd Environment and EnvironmentFile Resolver",
          "systemd Sandboxing Directive Analyzer",
          "journald Config Analyzer",
          "sysctl Config Analyzer",
          "cgroup v2 Limit Reader",
          "ulimit Calculator",
          "Linux Capability Decoder",
          "seccomp Profile Analyzer",
          "AppArmor and SELinux Context Reader",
        ],
      },
      {
        name: "Proxies and web servers",
        foundation: "Cheap block parsers",
        tools: [
          "nginx Config Linter",
          "nginx location Match Order Tester",
          "nginx try_files Tracer",
          "nginx Rewrite and Return Tracer",
          "nginx Proxy Header Checker",
          "nginx Rate Limit Zone Calculator",
          "nginx Upstream and Health Check Analyzer",
          "nginx Worker and Connection Calculator",
          "nginx SSL Config Analyzer",
          "Apache VirtualHost Generator",
          "Apache RewriteRule Tester",
          ".htaccess Directive Analyzer",
          "Caddyfile Generator",
          "Caddyfile Validator",
          "HAProxy Config Linter",
          "HAProxy ACL and Backend Tracer",
          "Traefik Dynamic Config Validator",
          "Traefik Router Priority Tester",
        ],
      },
      {
        name: "API contracts",
        foundation: "JSON and YAML, existing",
        tools: [
          "OpenAPI Validator",
          "OpenAPI Breaking Change Detector",
          "OpenAPI $ref Resolver",
          "OpenAPI Example and Schema Conformance Checker",
          "OpenAPI to JSON Schema Extractor",
          "Swagger 2.0 to OpenAPI 3 Converter",
          "AsyncAPI Validator",
          "JSON Schema Instance Validator",
          "JSON Schema Diff",
          "JSON Schema Draft Migration Checker",
          "GraphQL Schema Linter",
          "GraphQL Schema Breaking Change Detector",
          "GraphQL Query Cost Calculator",
          "Protobuf Descriptor Reader",
          "gRPC Service Definition Analyzer",
        ],
      },
    ],
  },
  {
    wave: "Wave 2",
    title: "Rebalance the clouds",
    why: "AWS has 20 tools against Kafka's 73, and it is the closest fit to what Nuvozy sells. Azure and Google Cloud have nine each.",
    batches: [
      {
        name: "AWS IAM and identity",
        foundation: "The existing IAM policy engine",
        tools: [
          "IAM Condition Key Evaluator",
          "Service Control Policy Simulator",
          "Permission Boundary Evaluator",
          "IAM Cross-Account Chain Tracer",
          "IRSA Trust Policy Builder",
          "Session Policy Evaluator",
          "IAM Action Wildcard Expander",
          "IAM NotAction and NotResource Explainer",
          "IAM Policy Diff",
          "IAM Policy Variable Resolver",
          "Managed vs Inline Policy Analyzer",
          "IAM Policy Size and Quota Checker",
          "STS Session and Token Decoder",
          "Organizations Policy Inheritance Tracer",
        ],
      },
      {
        name: "AWS networking and compute",
        foundation: "CIDR and rule-order engines that exist",
        tools: [
          "VPC Route Table Tracer",
          "VPC Subnet Planner",
          "VPC Peering and CIDR Overlap Checker",
          "Transit Gateway Route Analyzer",
          "ALB Listener Rule Order Tester",
          "NLB and Target Group Health Analyzer",
          "VPC Endpoint Policy Analyzer",
          "Security Group Reference Graph",
          "EC2 Instance Type Decoder",
          "Auto Scaling Policy Tracer",
          "EBS Volume Throughput Calculator",
          "EC2 User Data Validator",
          "Route 53 Routing Policy Explainer",
          "CloudFront Behaviour Match Order Tester",
          "Reserved IP and Subnet Size Calculator",
          "NAT Gateway and Elastic IP Cost Calculator",
        ],
      },
      {
        name: "AWS data and serverless",
        foundation: "Per-service config models",
        tools: [
          "RDS Parameter Group Analyzer",
          "Aurora Capacity and Scaling Calculator",
          "DynamoDB Key and Index Designer",
          "DynamoDB Hot Partition Analyzer",
          "Step Functions ASL Validator",
          "Step Functions State Path Tester",
          "API Gateway Mapping Template Tester",
          "API Gateway Authorizer Config Checker",
          "Lambda Layer and Package Size Checker",
          "Lambda Concurrency and Throttle Calculator",
          "Kinesis Shard Calculator",
          "SQS to Lambda Batch and Retry Modeller",
          "S3 Event Notification Overlap Checker",
          "Athena and Glue Partition Calculator",
        ],
      },
      {
        name: "CloudFormation and CDK",
        foundation: "One template parser",
        tools: [
          "CloudFormation Template Validator",
          "CloudFormation Intrinsic Function Tester",
          "CloudFormation Change Set Reader",
          "CloudFormation Dependency Graph",
          "CloudFormation Parameter and Condition Resolver",
          "CloudFormation Drift-Prone Resource Detector",
          "CloudFormation Export and Import Checker",
          "CloudFormation Stack Policy Analyzer",
          "CloudFormation Resource Quota Checker",
          "SAM Template Linter",
          "CDK Synthesized Template Analyzer",
          "CloudFormation to Terraform Import Helper",
        ],
      },
      {
        name: "Azure",
        foundation: "ARM and Bicep resource models",
        tools: [
          "Azure Policy Definition Analyzer",
          "Azure Policy Alias and Effect Explainer",
          "Key Vault Access Model Checker",
          "Azure Functions Config Analyzer",
          "ARM Template Validator",
          "Bicep Template Validator",
          "Bicep to ARM Converter",
          "Managed Identity Trust Checker",
          "App Service Config Analyzer",
          "AKS Cluster Config Analyzer",
          "AKS Node Pool Sizing Calculator",
          "Front Door Rule Tracer",
          "Application Gateway Rule Tracer",
          "Azure Load Balancer Rule Analyzer",
          "Azure Route Table Tracer",
          "Private Endpoint and DNS Checker",
          "Service Bus Config Analyzer",
          "Event Hubs Throughput Calculator",
          "Azure SQL Database Sizing Calculator",
          "Reservation and Savings Plan Calculator",
          "Log Analytics Ingestion Cost Calculator",
          "Resource Lock and Tag Inheritance Checker",
          "Management Group Hierarchy Tracer",
          "Diagnostic Setting Coverage Checker",
        ],
      },
      {
        name: "Google Cloud",
        foundation: "GCP resource and IAM models",
        tools: [
          "Cloud SQL Config Analyzer",
          "BigQuery Query Cost Estimator",
          "BigQuery Partition and Cluster Advisor",
          "GKE Cluster Config Analyzer",
          "GKE Node Pool Sizing Calculator",
          "Workload Identity Binding Checker",
          "GCP Org Policy Analyzer",
          "VPC Service Controls Perimeter Checker",
          "Cloud Armor Rule Tracer",
          "GCP Load Balancer Config Analyzer",
          "GCP Route and Priority Tracer",
          "Cloud Functions Config Analyzer",
          "Cloud Build Config Validator",
          "GCP IAM Conditions Tester",
          "Service Account Impersonation Chain Tracer",
          "Cloud Storage Lifecycle Policy Analyzer",
          "Cloud Spanner Sizing Calculator",
          "Memorystore Sizing Calculator",
          "Committed Use Discount Calculator",
          "Cloud Logging Sink and Filter Tester",
          "Cloud NAT Port Allocation Calculator",
          "GCP Quota and Limit Checker",
          "GCP Label and Tag Policy Validator",
          "Cloud Scheduler Cron Validator",
        ],
      },
      {
        name: "Cloudflare and edge",
        foundation: "Rule-order engine, shared with the proxy batch",
        tools: [
          "Cloudflare Workers Config Validator",
          "Cloudflare Cache Rule Tracer",
          "Cloudflare Page Rule Order Tester",
          "Cloudflare Transform Rule Tester",
          "Cloudflare Redirect Rule Tester",
          "Cloudflare WAF Rule Tester",
          "Cloudflare Rate Limit Rule Analyzer",
          "Cloudflare DNS Proxy Behaviour Explainer",
          "Cloudflare Zero Trust Policy Checker",
          "Workers KV and R2 Cost Calculator",
        ],
      },
    ],
  },
  {
    wave: "Wave 3",
    title: "Platforms with real depth and no presence",
    why: "Each of these is a whole ecosystem the site has zero or near-zero coverage of today.",
    batches: [
      {
        name: "Observability",
        foundation: "PromQL, LogQL and the OTel config model. Three tools today, all Prometheus relabeling",
        tools: [
          "Alertmanager Route Tracer",
          "Alertmanager Inhibition Rule Checker",
          "Alertmanager Grouping and Timing Explainer",
          "Alertmanager Silence Matcher",
          "Prometheus Recording Rule Linter",
          "Prometheus Alert Rule Linter",
          "PromQL Query Cost Estimator",
          "Prometheus Cardinality Calculator",
          "Prometheus Scrape Budget Calculator",
          "Prometheus Histogram Bucket Planner",
          "Prometheus Retention and Storage Calculator",
          "Prometheus Federation Config Checker",
          "Prometheus Service Discovery Config Validator",
          "Grafana Dashboard JSON Validator",
          "Grafana Variable and Template Resolver",
          "Grafana Panel Query Extractor",
          "Grafana Alert Rule Migration Checker",
          "LogQL Query Linter",
          "Loki Config Analyzer",
          "Loki Label and Stream Cardinality Calculator",
          "OTel Collector Pipeline Tracer",
          "OTel Processor and Sampler Analyzer",
          "OTel Semantic Convention Checker",
          "Trace Sampling Rate Calculator",
          "SLO and Error Budget Calculator",
          "Burn Rate Alert Calculator",
        ],
      },
      {
        name: "Databases beyond Redis",
        foundation: "One plan reader and one config-analyzer shape per engine",
        tools: [
          "Postgres Index Advisor from a Plan",
          "Postgres Vacuum and Bloat Calculator",
          "Postgres Lock Conflict Matrix",
          "postgresql.conf Analyzer",
          "Autovacuum Tuning Calculator",
          "WAL and Checkpoint Calculator",
          "Postgres Partition Strategy Planner",
          "PgBouncer Pool Mode Explainer",
          "Postgres Replication Lag Calculator",
          "Postgres Version Upgrade Checker",
          "my.cnf Analyzer",
          "MySQL EXPLAIN Reader",
          "InnoDB Buffer Pool Calculator",
          "MySQL Index Advisor",
          "Binlog and Replication Config Checker",
          "MySQL Character Set and Collation Checker",
          "MySQL Slow Query Log Analyzer",
          "MySQL Connection and Thread Calculator",
          "MongoDB Index Advisor",
          "MongoDB Aggregation Pipeline Analyzer",
          "MongoDB Connection String Parser",
          "Replica Set Config Validator",
          "MongoDB Shard Key Advisor",
          "MongoDB Working Set Calculator",
          "Read and Write Concern Explainer",
          "MongoDB Schema Validator Builder",
          "Elasticsearch Mapping Validator",
          "Shard and Index Sizing Calculator",
          "Query DSL Linter",
          "Analyzer and Tokenizer Tester",
          "Index Template and Alias Resolver",
          "ILM Policy Analyzer",
          "Elasticsearch Cluster Sizing Calculator",
          "Bulk Request Size Calculator",
        ],
      },
      {
        name: "Messaging beyond Kafka",
        foundation: "The delivery-semantics model built for Kafka",
        tools: [
          "RabbitMQ Exchange and Binding Tracer",
          "RabbitMQ Queue Config Analyzer",
          "RabbitMQ Policy Matcher",
          "Shovel and Federation Config Checker",
          "RabbitMQ Dead Letter Path Tracer",
          "Quorum Queue Sizing Calculator",
          "AMQP URI Parser",
          "NATS Subject Wildcard Matcher",
          "JetStream Stream Config Analyzer",
          "JetStream Consumer Config Analyzer",
          "NATS Account and Permission Checker",
          "JetStream Storage Calculator",
          "SQS Queue Policy Analyzer",
          "SQS Redrive and DLQ Tracer",
          "SQS FIFO Group and Dedup Checker",
          "SNS Subscription Filter Policy Tester",
          "SNS Delivery Retry Explainer",
          "EventBridge to Target Path Tracer",
          "Pub/Sub Push Endpoint and Ack Analyzer",
          "Pub/Sub Ordering Key Checker",
          "Cross-Broker Delivery Semantics Comparison",
          "Message Retry and Backoff Modeller",
        ],
      },
      {
        name: "Service mesh",
        foundation: "One route-match-order engine, shared with the proxy batch",
        tools: [
          "Istio VirtualService Route Tracer",
          "Istio DestinationRule and Subset Checker",
          "Istio Gateway and Host Match Tester",
          "Istio mTLS Mode Checker",
          "Istio AuthorizationPolicy Evaluator",
          "Istio Sidecar Resource Calculator",
          "Istio Telemetry and Sampling Config Checker",
          "Envoy Config Dump Reader",
          "Envoy Listener and Filter Chain Match Tester",
          "Envoy Route Match Order Tester",
          "Envoy Cluster and Endpoint Analyzer",
          "Envoy Retry and Timeout Policy Explainer",
          "Gateway API HTTPRoute Match Tester",
          "Gateway API Policy Attachment Resolver",
          "Linkerd Config Analyzer",
          "Mesh Header Propagation Checker",
        ],
      },
      {
        name: "IaC beyond Terraform",
        foundation: "The HCL and YAML parsers already here",
        tools: [
          "Pulumi Stack Config Validator",
          "Pulumi Resource Option Explainer",
          "Packer Template Validator",
          "Packer Provisioner Order Tracer",
          "Crossplane Composition Tracer",
          "Crossplane Claim and XR Resolver",
          "Helm Chart Values Schema Validator",
          "Helm Dependency and Alias Resolver",
          "Helm Hook and Weight Order Tracer",
          "Helm Release Upgrade Diff Planner",
          "Kustomize Patch Strategy Tester",
          "Kustomize Component and Overlay Resolver",
          "Kustomize Name Reference Tracer",
          "Bicep Module and Scope Validator",
          "CDK for Terraform Config Checker",
          "Terragrunt Config Resolver",
          "Terraform Workspace and Backend Key Planner",
          "Terraform Provider Version Matrix Planner",
          "cloud-init Config Validator",
          "Nomad Job Spec Validator",
        ],
      },
      {
        name: "Secrets and identity",
        foundation: "The JWT and policy-evaluation engines that exist",
        tools: [
          "Vault Policy Evaluator",
          "Vault Path and Capability Matcher",
          "Vault Auth Method Config Checker",
          "Vault Token and Lease Explainer",
          "Vault Transit Key Config Analyzer",
          "OIDC Discovery Document Validator",
          "OIDC and OAuth Flow Tracer",
          "JWKS Endpoint and Key Matcher",
          "JWT Claim and Audience Validator",
          "OAuth Scope and Consent Analyzer",
          "PKCE Parameter Checker",
          "SAML Assertion Reader",
          "SAML Metadata Validator",
          "Token Exchange Request Builder",
          "Sealed Secret Structure Reader",
          "SOPS File Structure Reader",
          "External Secrets Operator Config Checker",
          "ServiceAccount Token Projection Checker",
          "mTLS Client Certificate Chain Checker",
          "SSH Certificate and Principal Reader",
        ],
      },
      {
        name: "Supply chain",
        foundation: "SPDX and CycloneDX document models",
        tools: [
          "SPDX SBOM Validator",
          "CycloneDX SBOM Validator",
          "SBOM Diff",
          "SBOM Coverage and Gap Analyzer",
          "cosign Signature and Bundle Reader",
          "SLSA Provenance Reader",
          "in-toto Attestation Validator",
          "Sigstore Rekor Entry Reader",
          "Image Signature Policy Checker",
          "Base Image Provenance Checker",
          "npm Lockfile Analyzer",
          "Python Lockfile and Constraint Analyzer",
          "Go Module Graph Analyzer",
          "Maven and Gradle Dependency Tree Analyzer",
          "Dependabot Config Validator",
          "Renovate Config Validator",
          "CVSS Vector Calculator",
          "Trivy Config and Ignore File Validator",
        ],
      },
      {
        name: "Networking and TLS",
        foundation: "The X.509 decoder that already ships",
        tools: [
          "Certificate Chain Builder and Validator",
          "X.509 Extension Reader",
          "CSR Decoder",
          "Certificate Expiry and Rotation Planner",
          "Cipher Suite Analyzer",
          "TLS Version and Extension Explainer",
          "OCSP and CRL Config Checker",
          "SSH Config Resolver",
          "SSH known_hosts and Key Type Checker",
          "SSH authorized_keys Option Analyzer",
          "WireGuard Config Generator",
          "WireGuard AllowedIPs Overlap Checker",
          "IPsec and IKE Proposal Checker",
          "BGP Path Attribute Reader",
          "BGP Route Policy Tester",
          "HTTP Cache-Control Analyzer",
          "HTTP Security Header Analyzer",
          "Redirect Chain Explainer",
          "MTU and Path MTU Calculator",
          "iptables and nftables Rule Tracer",
        ],
      },
      {
        name: "Cost and FinOps",
        foundation: "Visitor-supplied rates only. The no-bundled-price-list rule holds",
        tools: [
          "EC2 Rightsizing Calculator from Utilization",
          "Kubernetes Rightsizing Calculator from Requests",
          "Commitment Coverage and Break-Even Calculator",
          "Savings Plan vs Reserved Instance Comparator",
          "Spot Interruption Risk Modeller",
          "Egress and Cross-AZ Cost Tracer",
          "Storage Tier and Lifecycle Cost Modeller",
          "Snapshot and Backup Cost Calculator",
          "Load Balancer Capacity Unit Calculator",
          "NAT Gateway Cost Tracer",
          "Log Ingestion and Retention Cost Modeller",
          "Tag and Allocation Coverage Analyzer",
          "Idle and Orphaned Resource Checklist Builder",
          "Cost per Request Unit Economics Calculator",
          "Multi-Cloud Rate Card Comparator",
          "Budget and Anomaly Threshold Planner",
        ],
      },
    ],
  },
  {
    wave: "Wave 4",
    title: "AI and LLM, where the growth is",
    why: "The only category where the whole field is younger than the site. No runtime fetching is a feature here: everyone else's LLM tools call an API.",
    batches: [
      {
        name: "MCP protocol holes",
        foundation: "The MCP engines that exist. These surfaces are classified but unvalidated today",
        tools: [
          "MCP Pagination Cursor Validator",
          "MCP Progress Notification Validator",
          "MCP Resumability and Last-Event-ID Checker",
          "MCP resourceLink Validator",
          "MCP prompts Capability Validator",
          "MCP sampling Request Validator",
          "MCP roots Capability Checker",
          "MCP elicitation Flow Validator",
          "MCP completion Request Validator",
          "MCP Resource Subscription Tracer",
          "MCP Cancellation and Timeout Checker",
          "MCP Capability Negotiation Diff",
        ],
      },
      {
        name: "Provider wire formats",
        foundation: "One canonical message model, converters either side",
        tools: [
          "Anthropic to OpenAI Request Converter",
          "OpenAI to Anthropic Request Converter",
          "Gemini Request and Response Converter",
          "Bedrock Invoke Payload Converter",
          "Vertex AI Request Converter",
          "Anthropic Streaming Event Decoder",
          "OpenAI Streaming Event Decoder",
          "Gemini Streaming Event Decoder",
          "Tool and Function Call Shape Converter",
          "Tool Result Block Validator",
          "Multimodal Content Block Validator",
          "Stop Reason and Finish Reason Explainer",
          "Refusal and Safety Block Explainer",
          "Provider Error Response Decoder",
          "Structured Output Schema Compatibility Checker",
          "Batch API Request File Validator",
        ],
      },
      {
        name: "Agents and evaluation",
        foundation: "The tool-schema and token-accounting engines",
        tools: [
          "Agent Loop Trace Analyzer",
          "Context Window Budget Tracer",
          "Tool Schema Token Cost Calculator",
          "Tool Definition Linter",
          "Agent Retry and Timeout Policy Modeller",
          "Conversation Truncation Planner",
          "Function Calling Loop Termination Checker",
          "Multi-Agent Handoff Contract Checker",
          "Agent Memory and State Size Calculator",
          "Agent Cost per Task Calculator",
          "Eval Set Validator",
          "Eval Rubric and Scoring Checker",
          "LLM Judge Prompt Contract Checker",
          "Guardrail Policy Tester",
          "Prompt Injection Surface Scanner",
          "System Prompt Diff",
        ],
      },
      {
        name: "RAG and vector",
        foundation: "The chunk planner and vector sizing tools that exist",
        tools: [
          "Chunking Strategy Comparison",
          "Chunk Overlap and Boundary Inspector",
          "Markdown and PDF Chunk Boundary Checker",
          "Embedding Dimension and Index Sizing Calculator",
          "Vector Index Type Comparator",
          "HNSW Parameter Planner",
          "Recall and Cost Tradeoff Modeller",
          "Hybrid Search Weight Tester",
          "Reranker Budget Calculator",
          "Metadata Filter Tester",
          "Embedding Cost Calculator",
          "Retrieval Prompt Budget Planner",
          "Vector Distance Metric Explainer",
          "Index Refresh and Staleness Planner",
        ],
      },
      {
        name: "Serving and training",
        foundation: "llm-hardware.ts and the 103-model dataset",
        tools: [
          "Triton Model Config Generator",
          "KServe InferenceService Generator",
          "TGI Launch Config Generator",
          "SGLang Server Config Generator",
          "Tensor Parallel Planner",
          "Pipeline Parallel Planner",
          "LoRA Memory Calculator",
          "QLoRA Memory Calculator",
          "Fine-Tune Dataset Token Calculator",
          "Continuous Batching Throughput Planner",
          "KV Cache Paging and Block Calculator",
          "Speculative Decoding Modeller",
          "Quantization Method Comparator",
          "Multi-GPU Topology Checker",
          "Inference Autoscaling Planner",
          "GPU Node Pool Sizing Calculator",
        ],
      },
      {
        name: "Observability for LLMs",
        foundation: "OTel GenAI conventions plus the existing cost engines",
        tools: [
          "OTel GenAI Span Validator",
          "LLM Trace Cost Attributer",
          "Token Accounting Reconciler",
          "Prompt Version Diff",
          "LLM Latency Percentile Calculator",
          "Streaming TTFT and ITL Analyzer",
          "LLM Error and Retry Rate Analyzer",
          "Prompt Cache Hit Rate and Savings Analyzer",
          "Eval Regression Detector",
          "LLM Usage Quota Planner",
        ],
      },
    ],
  },
];

// --- the live registry, read through esbuild ---------------------------------

const dumpRegistry = () => {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  const entry = join(ROOT, "__review-dump.ts");
  writeFileSync(
    entry,
    `import { TOOLS, TOOL_CATEGORIES } from "./src/data/tools";
console.log(JSON.stringify({
  categories: TOOL_CATEGORIES.map((c) => ({ key: c.key, name: c.name, blurb: c.blurb })),
  tools: TOOLS.map((t) => ({ slug: t.slug, name: t.name, tagline: t.tagline, category: t.category, status: t.status })),
}));`,
  );
  try {
    const out = join(dir, "dump.mjs");
    execFileSync(
      "npx",
      ["esbuild", entry, "--bundle", "--platform=node", "--format=esm",
       "--define:import.meta.env={}", `--outfile=${out}`, "--log-level=error"],
      { cwd: ROOT, shell: true },
    );
    return JSON.parse(execFileSync("node", [out], { encoding: "utf8" }));
  } finally {
    rmSync(entry, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
};

// --- the already-triaged backlog, from the roadmap arrays --------------------

const dumpBacklog = (liveSlugs) => {
  const src = readFileSync(join(ROOT, "scripts", "roadmap-status.mjs"), "utf8");
  const tmp = join(ROOT, "scripts", "__review-roadmap.mjs");
  writeFileSync(
    tmp,
    src + `\nconsole.log("@@@" + JSON.stringify({ Kafka: KAFKA, Kubernetes: K8S_PENDING, Docker: DOCKER, Terraform: TERRAFORM, Redis: REDIS }));\n`,
  );
  try {
    const out = execFileSync("node", [tmp], { encoding: "utf8", cwd: ROOT });
    const line = out.split("\n").find((l) => l.startsWith("@@@"));
    const raw = JSON.parse(line.slice(3));
    const batches = [];
    for (const [platform, groups] of Object.entries(raw)) {
      const tools = [];
      for (const [, items] of groups) {
        for (const [name, slug, meta] of items) {
          if (liveSlugs.has(slug)) continue;
          if (meta.declined || meta.conflict) continue;
          tools.push(name);
        }
      }
      if (tools.length) {
        batches.push({
          name: `${platform} remainder`,
          foundation: "Already triaged in the generated roadmap. Cheapest to build, lowest marginal value",
          tools,
        });
      }
    }
    return batches;
  } finally {
    rmSync(tmp, { force: true });
  }
};

// --- render ------------------------------------------------------------------

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const registry = dumpRegistry();
const liveSlugs = new Set(registry.tools.map((t) => t.slug));
const backlog = dumpBacklog(liveSlugs);

const waves = [
  ...PLANNED,
  {
    wave: "Backlog",
    title: "Already triaged, deliberately last",
    why: "The Docker, Terraform, Redis, Kafka and Kubernetes rows the generated roadmaps already approved. Cheapest to build and lowest marginal value, because they compete with this site's own existing pages.",
    batches: backlog,
  },
];

const liveByCategory = registry.categories.map((c) => ({
  ...c,
  tools: registry.tools.filter((t) => t.category === c.key),
})).filter((c) => c.tools.length);

const liveCount = registry.tools.length;
const plannedCount = waves.reduce(
  (n, w) => n + w.batches.reduce((m, b) => m + b.tools.length, 0), 0,
);

const card = (title, sub, body) => `
  <section class="mb-8 break-inside-avoid rounded-xl border border-slate-200 bg-white shadow-sm" data-group>
    <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-slate-100 px-5 py-3">
      <h3 class="text-base font-semibold text-slate-900">${title}</h3>
      ${sub ? `<p class="text-xs text-slate-500">${sub}</p>` : ""}
    </header>
    <ul class="grid gap-x-6 gap-y-1 px-5 py-4 sm:grid-cols-2 lg:grid-cols-3">${body}</ul>
  </section>`;

const liveHtml = liveByCategory.map((c) =>
  card(
    `${esc(c.name)} <span class="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">${c.tools.length}</span>`,
    esc(c.blurb ?? ""),
    c.tools.map((t) => `
      <li data-name="${esc(t.name.toLowerCase())} ${esc(t.slug)}" class="text-sm leading-6">
        <a class="text-slate-700 underline-offset-2 hover:text-orange-700 hover:underline"
           href="https://www.cloudopstoolkit.com/${esc(t.slug)}" target="_blank" rel="noreferrer"
           title="${esc(t.tagline ?? "")}">${esc(t.name)}</a>
      </li>`).join(""),
  ),
).join("");

const plannedHtml = waves.map((w) => {
  const n = w.batches.reduce((m, b) => m + b.tools.length, 0);
  return `
  <div class="mb-10">
    <div class="mb-4 border-l-4 border-orange-500 pl-4">
      <h2 class="text-lg font-bold text-slate-900">${esc(w.wave)}: ${esc(w.title)}
        <span class="ml-1 rounded bg-orange-100 px-1.5 py-0.5 text-xs font-semibold text-orange-800">${n} tools</span>
      </h2>
      <p class="mt-1 max-w-3xl text-sm text-slate-600">${esc(w.why)}</p>
    </div>
    ${w.batches.map((b) => card(
      `${esc(b.name)} <span class="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">${b.tools.length}</span>`,
      `Foundation: ${esc(b.foundation)}`,
      b.tools.map((t) => `
        <li data-name="${esc(t.toLowerCase())}" class="text-sm leading-6 text-slate-700">${esc(t)}</li>`).join(""),
    )).join("")}
  </div>`;
}).join("");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>CloudOps Toolkit: tools we have, tools we plan</title>
<script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-50 text-slate-900 antialiased">
<div class="mx-auto max-w-7xl px-4 py-8 sm:px-6">

  <header class="mb-6">
    <p class="text-xs font-semibold uppercase tracking-wider text-orange-700">Internal review, not a shipped page</p>
    <h1 class="mt-1 text-2xl font-bold tracking-tight sm:text-3xl">CloudOps Toolkit tool inventory</h1>
    <p class="mt-2 max-w-3xl text-sm text-slate-600">
      The left tab is read from <code class="rounded bg-slate-200 px-1 text-xs">src/data/tools.ts</code>, so it cannot drift
      from the tree. The right tab is <code class="rounded bg-slate-200 px-1 text-xs">SCALE-PLAN.md</code> expanded from batch
      examples into full named lists. Regenerate with
      <code class="rounded bg-slate-200 px-1 text-xs">node scripts/build-tools-review.mjs</code>.
    </p>
  </header>

  <div class="mb-5 grid grid-cols-2 gap-3 sm:max-w-lg">
    <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <p class="text-2xl font-bold tabular-nums">${liveCount}</p>
      <p class="text-xs text-slate-500">live today, ${liveByCategory.length} categories</p>
    </div>
    <div class="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <p class="text-2xl font-bold tabular-nums text-orange-700">${plannedCount}</p>
      <p class="text-xs text-slate-500">proposed, taking the site to ${liveCount + plannedCount}</p>
    </div>
  </div>

  <div class="sticky top-0 z-10 -mx-4 mb-6 border-b border-slate-200 bg-slate-50/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
    <div class="flex flex-wrap items-center gap-3">
      <div class="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
        <button data-tab="live" class="tab rounded-md px-4 py-1.5 text-sm font-medium">Live now (${liveCount})</button>
        <button data-tab="planned" class="tab rounded-md px-4 py-1.5 text-sm font-medium">Planned (${plannedCount})</button>
      </div>
      <input id="q" type="search" placeholder="Filter tool names..."
        class="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-1.5 text-sm shadow-sm focus:border-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-500">
      <span id="count" class="text-xs text-slate-500"></span>
    </div>
  </div>

  <div id="panel-live">${liveHtml}</div>
  <div id="panel-planned" class="hidden">${plannedHtml}</div>

</div>
<script>
  const tabs = document.querySelectorAll(".tab");
  const panels = { live: document.getElementById("panel-live"), planned: document.getElementById("panel-planned") };
  const q = document.getElementById("q");
  const count = document.getElementById("count");
  let active = "live";

  const paint = () => {
    tabs.forEach((t) => {
      const on = t.dataset.tab === active;
      t.className = "tab rounded-md px-4 py-1.5 text-sm font-medium " +
        (on ? "bg-slate-900 text-white" : "text-slate-600 hover:text-slate-900");
    });
    panels.live.classList.toggle("hidden", active !== "live");
    panels.planned.classList.toggle("hidden", active !== "planned");
    filter();
  };

  const filter = () => {
    const term = q.value.trim().toLowerCase();
    const panel = panels[active];
    let shown = 0;
    panel.querySelectorAll("li[data-name]").forEach((li) => {
      const hit = !term || li.dataset.name.includes(term);
      li.classList.toggle("hidden", !hit);
      if (hit) shown += 1;
    });
    panel.querySelectorAll("[data-group]").forEach((g) => {
      g.classList.toggle("hidden", !g.querySelector("li[data-name]:not(.hidden)"));
    });
    count.textContent = term ? shown + " matching" : "";
  };

  tabs.forEach((t) => t.addEventListener("click", () => { active = t.dataset.tab; paint(); }));
  q.addEventListener("input", filter);
  paint();
</script>
</body>
</html>
`;

mkdirSync(join(ROOT, "docs"), { recursive: true });
writeFileSync(join(ROOT, "docs", "tools-review.html"), html);
console.log(`docs/tools-review.html written: ${liveCount} live, ${plannedCount} planned, ${liveCount + plannedCount} total`);
for (const w of waves) {
  const n = w.batches.reduce((m, b) => m + b.tools.length, 0);
  console.log(`  ${w.wave.padEnd(8)} ${String(n).padStart(3)} tools in ${w.batches.length} batches`);
}
