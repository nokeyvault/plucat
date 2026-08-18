// Harness for the worked examples on tool pages.
//
// This is the check that makes an example worth having. Anyone can put a sample
// string on a page; the question is whether it still demonstrates what its
// label claims. Thresholds move, rule ids get renamed, an analyzer is
// refactored, and the example silently becomes a sample that shows nothing
// while the label keeps promising it does.
//
// So every example declaring `expectFinding` is run through the REAL analyzer
// the page uses, and the finding must fire. Nothing here is mocked.
//
// What is asserted:
//
//   1. **Every expectFinding actually fires.** The core claim.
//   2. **Every example produces a verdict** with a non-empty title, so no
//      example lands the visitor on an empty or broken-looking result.
//   3. **Every slug maps to a real tool page**, so an example cannot be
//      orphaned by a rename.
//   4. **The line ceiling holds.** An example that needs scrolling is filler.
//   5. **At least one example per tool shows a PROBLEM**, because a page whose
//      only example is "this input is fine" demonstrates nothing.
//
// Run:
//   npx tsx src/lib/tools/__check-examples.ts
//
// Or every harness at once, which is what the deploy script does:
//   npm run harness

import { MAX_EXAMPLE_LINES, TOOL_EXAMPLES } from "../../data/tool-examples";
import type { AnalysisResult } from "./findings";
import {
  analyzeHashSlot,
  analyzeHashTag,
  analyzeResp,
  analyzeResp3,
  analyzeCommandToResp,
  analyzeGlob,
  analyzeRedisUrl,
  analyzeMemoryUnit,
  analyzeTtl,
  analyzeStreamId,
} from "./redis-analyze";
import {
  generateDynamicBlocks,
  generateCheckBlocks,
  generateVariablesFile,
  lintUnusedDeclarations,
  generateAtlantisConfig,
} from "./terraform-blocks";
import {
  evaluateHclExpression,
  testForExpression,
  testInterpolation,
  testTemplateFile,
  calculateExpansion,
} from "./terraform-expr";
import {
  convertCountToForEach,
  generateMovedBlocks,
  buildStateMvCommands,
  buildTargetFlags,
} from "./terraform-refactor";
import {
  generateTerraformOutputs,
  generateRemoteStateSource,
  generateProviderBlocks,
  checkTerraformGitignore,
} from "./terraform-generate";
import {
  checkOpenTofuMigration,
  convertTfvarsToJson,
} from "./terraform-migrate";
import {
  parseVersionConstraints,
  parseResourceAddresses,
  calculateCidrFunctions,
  generateImportBlocks,
} from "./terraform-refs";
import {
  viewLockFile,
  checkVariables,
  convertTfvarsToEnv,
  checkTerraformDeprecations,
} from "./terraform-files";
import {
  viewState,
  viewPlanJson,
} from "./terraform-json";
import { analyzeTaskDefinition } from "./aws-ecs";
import {
  analyzeLifecyclePolicy,
  decodePresignedUrl,
} from "./aws-s3-tools";
import {
  analyzeLambdaConfig,
  calculateVisibilityTimeout,
  testEventBridgePattern,
} from "./aws-serverless";
import {
  calculateDynamoCapacity,
  validateResourceName,
  analyzeAwsProfiles,
} from "./aws-misc";
import {
  analyzeTrustPolicy,
  identifyAccessKey,
  buildAssumeRole,
  analyzeKmsKeyPolicy,
} from "./aws-identity";
import {
  analyzeSecurityGroups,
  checkNaclReturnTraffic,
} from "./aws-network";
import {
  generateLoggingConfig,
  generateNonRootUser,
  generateOciLabels,
} from "./docker-config-gen";
import {
  calculateHubRateLimit,
  calculateRegistryStorage,
  analyzeBuildContext,
} from "./docker-capacity";
import {
  convertComposeToRun,
  migrateComposeVersion,
  viewComposeNetworks,
  explainDockerCommand,
} from "./docker-convert";
import {
  generateCacheMounts,
  generateSecretMounts,
  testDockerignorePattern,
} from "./docker-build";
import {
  viewImageManifest,
  viewImageConfig,
  decodeRegistryToken,
} from "./docker-registry";
import {
  generateHealthcheck,
  calculateNetworkSubnets,
  analyzeDockerHistory,
  convertRunToCompose,
} from "./docker-ops";
import {
  testCmdEntrypoint,
  testPortMapping,
  convertVolumeMounts,
  simulateRestartPolicy,
  explainExitCode,
} from "./docker-runtime";
import {
  convertCpuLimits,
  calculateMemoryLimit,
} from "./docker-limits";
import {
  testComposeInterpolation,
  testEnvPrecedence,
  previewComposeMerge,
} from "./compose-vars";
import { analyzeMultiStage, analyzeDockerignore } from "./docker-inspect";
import {
  convertHclToJson, validateModuleSources, decodeBackendConfig, validateNaming,
} from "./terraform-inspect";
import {
  convertUrlEncoding, convertHtmlEntities, convertHex,
  convertBase32, convertStringEscape, convertPunycode,
} from "./codec";
import { identifyHash, inspectPasswordHash } from "./crypto-inspect";
import { generateServerConfig, validateServerConfig } from "./mcp-config";
import {
  validateJsonRpcMessage, debugStdioSession, checkCapabilityNegotiation,
} from "./mcp-protocol";
import {
  validateToolSchema, lintToolDefinitions, validateResourceUri,
} from "./mcp-schema";
import { scanToolPoisoning } from "./mcp-poison";
import { checkToolResult } from "./mcp-result";
import { analyzeMcpOAuth, analyzeMcpTransport } from "./mcp-http";
import { decodeRateLimitHeaders } from "./llm-rate-limit-headers";
import { decodeSseStream, convertToolDefinition, checkStrictSchema } from "./llm-wire";
import {
  planContextWindow, planPromptCaching, calculateApiCost, planRateLimits,
} from "./llm-budget";
import { calculateCloudWaste, validateTaggingPolicy } from "./cloud-cost";
import { analyzeSampleData, analyzeJsonSchemaToAvro, analyzeJsonToAvro } from "./avro-generate";
import { analyzeHelmChart, analyzeValuesDiff } from "./k8s-overlay";
import { analyzeConfigToStrimzi, analyzeZkToKraft } from "./kafka-migrate";
import { analyzeGroupAssignment, analyzePartitionAssignment } from "./kafka-assign";
import { testNodeAffinity, checkApiVersions, encodeK8sSecret } from "./k8s-cluster";
import { analyzeK8sResources } from "./k8s-resources";
import { analyzeK8sTiming } from "./k8s-timing";
import { testLabelSelector, testTaintTolerations } from "./k8s-scheduling";
import { analyzeJsonPath } from "./jsonpath";
import { analyzeHash } from "./hash";
import {
  analyzeMemory, analyzeKeyMemory, analyzeEncodingThreshold, analyzeBitmap,
  analyzeHyperloglog, analyzeClusterSizing, analyzePersistenceSize,
  analyzeReplicationBandwidth, analyzeConnectionPool, analyzePipeline,
  analyzeCacheHitRate, analyzeEviction, analyzeCost,
} from "./redis-capacity";
import { analyzeProtobufAvro, analyzeProtobufJson } from "./protobuf-analyze";
import { analyzeAvroBinary, analyzeAvroJson } from "./avro-analyze";
import { analyzeYamlDocument, convertYamlJson } from "./yaml-tools";
import { analyzeKubernetes } from "./kubernetes";
import { analyzeS3Policy } from "./s3-policy";
import { analyzeBase64 } from "./base64";
import { analyzeKustomizeBuild } from "./k8s-overlay";
import { analyzeProtobufBinary } from "./protobuf-analyze";
import { analyzeKafkaPropertiesToYaml, analyzeKafkaTimestamp, analyzeStreamsTopics } from "./kafka-convert";
import { analyzeKafkaOauthToken, analyzeRecordHeaders, analyzeTopicRegex, analyzeKafkaAcls } from "./kafka-inspect";
import { analyzeGroupIds, analyzeConnectorConfig } from "./kafka-validate";
import { analyzeSmtPredicates } from "./kafka-smt-predicate";
import { splitManifests } from "./k8s-split";
import { analyzeKafkaPayload } from "./kafka-convert";
import { analyzeKafkaUnits } from "./kafka-convert";
import { analyzeKafkaJaas } from "./kafka-jaas";
import { analyzeKafkaConsumerConfig } from "./kafka-consumer-lint";
import { analyzeStreamsTopology, analyzeConnectPipeline } from "./kafka-visualize";
import { analyzeConfluentWire } from "./confluent-wire";
import { analyzeKafkaCrc } from "./kafka-crc-analyze";
import { checkDeprecations } from "./k8s-deprecations";
import { decodeK8sSecret } from "./k8s-secret";
import { decodeServiceAccountToken } from "./sa-token";
import { analyzeTopology } from "./k8s-topology";
import { analyzeServiceWiring } from "./k8s-service";
import { analyzeNetworkPolicies } from "./netpol";
import { analyzeRbac } from "./rbac";
import { analyzeKubeconfig } from "./kubeconfig";
import { analyzeJson } from "./json-tools";
import { convertEnvFile } from "./env-configmap";
import { parseImageReferences } from "./image-ref";
import { analyzeIngressToGateway } from "./gateway-api";
import { analyzeDockerfile } from "./dockerfile";
import { analyzeIamPolicy } from "./iam";
import { analyzeJwt } from "./jwt";
import { countTokens } from "./llm-tokens";
import { traceRelabel } from "./prometheus-relabel";
import { lintPromQL } from "./promql";
import { analyzeOtelConfig } from "./otel-collector";
import { analyzeSpf, analyzeDmarc, analyzeDkim } from "./email-auth";
import { analyzeZone } from "./dns-records";
import { analyzeNsgRules } from "./azure-network";
import { analyzeFirewallRules } from "./gcp-network";
import { validateAzureNames } from "./azure-naming";
import { analyzeBlobLifecyclePolicy } from "./azure-storage";
import { parseGcpResourceName } from "./gcp-resource";
import { analyzeCloudRunService, analyzePubSubSubscription } from "./gcp-serverless";
import { analyzeStorageAccount } from "./azure-storage";
import { decodeVmSize } from "./azure-sizing";
import { analyzeBucket, decodeSignedUrl } from "./gcp-storage";
import { decodeMachineType } from "./gcp-compute";
import { lintWorkflow } from "./github-actions";
import { readExplain } from "./postgres";
import { runJq } from "./jq";
import { analyzeAzureRole, analyzeResourceId, analyzeSas } from "./azure";
import { analyzeGcpIamPolicy, analyzeServiceAccountKey } from "./gcp";
import { analyzeCron } from "./cron";
import { analyzeCidrs } from "./cidr";
import { analyzeArns } from "./arn";
import { analyzeCsp } from "./csp";
import { analyzeTerraform } from "./terraform";
import { validateLabels, validateResourceNames } from "./k8s-names";
import { analyzeQuantities } from "./k8s-quantity";
import { analyzeQosClass } from "./k8s-qos";
import { analyzeKafkaProducerConfig } from "./kafka-producer-lint";
import { analyzeKafkaReplication } from "./kafka-replication";
import { analyzeKafkaPartitioner } from "./kafka-partitioner";
import { validateKafkaTopicNames } from "./kafka-topic-name";
import { analyzeAvroSchema } from "./avro-analyze";
import { analyzeTimestamp } from "./timestamp";
import { analyzeCompose } from "./compose";
import { analyzeDockerRun } from "./docker-run";
import {
  analyzeConfValidate,
  analyzeConfLint,
  analyzeConfToConfigSet,
  analyzeAclDecode,
  analyzeAclValidate,
  analyzeInfo,
  analyzeSlowlog,
  analyzeClusterNodes,
  analyzeClusterSlots,
  analyzeKeyspaceFlags,
} from "./redis-ops-analyze";
import {
  analyzeMemoryStats, analyzeBigkeys, analyzeClientList, analyzeLatency, analyzeKeyspace,
} from "./redis-inspect";
import {
  buildSetCommand, buildZrange, planScan, validateKeyNames, checkClusterCompatibility,
} from "./redis-command-build";
import {
  generateRedisConf, generateAcl, generateMaxmemory, generatePersistence,
  generateLuaScript, generateTls, generateSentinel, generateCluster,
  generateCompose, generateClientConfig,
} from "./redis-generate";

const failures: string[] = [];
let pass = 0;

function ok(label: string, condition: boolean): void {
  if (condition) pass += 1;
  else failures.push(label);
}

/**
 * Slug to the analyzer that slug's page mounts.
 *
 * Hand-maintained, and deliberately so: the alternative is importing the page
 * files, which are .astro and cannot be bundled here. A slug in TOOL_EXAMPLES
 * with no entry here is reported rather than skipped, so the map cannot fall
 * behind silently.
 */
const ANALYZERS: Record<string, (input: string) => AnalysisResult | Promise<AnalysisResult>> = {
  "redis-hash-slot-calculator": (i) => analyzeHashSlot(i),
  "redis-hash-tag-tester": analyzeHashTag,
  "resp-protocol-decoder": analyzeResp,
  "resp3-decoder": analyzeResp3,
  "redis-command-to-resp": analyzeCommandToResp,
  // The glob tester takes its pattern from a second control, so the example
  // input is the key list and the pattern is the one its page ships with.
  "redis-glob-pattern-tester": (i) => analyzeGlob(i, "*"),
  "redis-url-parser": analyzeRedisUrl,
  "redis-memory-unit-converter": analyzeMemoryUnit,
  "redis-ttl-converter": (i) => analyzeTtl(i, "seconds"),
  "redis-stream-id-parser": analyzeStreamId,
  "redis-conf-validator": analyzeConfValidate,
  // The fourteen generators converted to forms on 2026-08-01 moved to
  // __check-scenarios.ts, which runs their FormScenarios through the same engines
  // by way of each tool readSpec, so the form contract is covered as well.
  // redis-conf-generator moved to __check-scenarios.ts on 2026-08-01, when it
  // became a form. Its examples are FormScenarios now and the same
  // generateRedisConf still runs them, through readSpec so the form contract is
  // covered too.
  "redis-memory-stats-analyzer": analyzeMemoryStats,
  "terraform-dynamic-block-generator": generateDynamicBlocks,
  "terraform-check-block-generator": generateCheckBlocks,
  "terraform-variables-generator": generateVariablesFile,
  "terraform-linter": lintUnusedDeclarations,
  "atlantis-yaml-generator": generateAtlantisConfig,
  "terraform-function-tester": evaluateHclExpression,
  "terraform-for-expression-tester": testForExpression,
  "terraform-interpolation-tester": testInterpolation,
  "terraform-templatefile-tester": testTemplateFile,
  "terraform-resource-count-calculator": calculateExpansion,
  "terraform-count-to-foreach": convertCountToForEach,
  "terraform-moved-block-generator": generateMovedBlocks,
  "terraform-state-mv-builder": buildStateMvCommands,
  "terraform-target-flag-builder": buildTargetFlags,
  "terraform-outputs-generator": generateTerraformOutputs,
  "terraform-remote-state-generator": generateRemoteStateSource,
  "terraform-provider-block-generator": generateProviderBlocks,
  "terraform-gitignore-generator": checkTerraformGitignore,
  "terraform-to-opentofu-migration": checkOpenTofuMigration,
  "tfvars-to-json-converter": convertTfvarsToJson,
  "terraform-version-constraint-parser": parseVersionConstraints,
  "terraform-resource-address-parser": parseResourceAddresses,
  "terraform-cidrsubnet-calculator": calculateCidrFunctions,
  "terraform-import-block-generator": generateImportBlocks,
  "terraform-lock-file-viewer": viewLockFile,
  "terraform-variables-checker": checkVariables,
  "tfvars-to-env-vars": convertTfvarsToEnv,
  "terraform-deprecation-checker": checkTerraformDeprecations,
  "terraform-state-viewer": viewState,
  "terraform-plan-json-viewer": viewPlanJson,
  "ecs-task-definition-analyzer": analyzeTaskDefinition,
  "s3-lifecycle-policy-analyzer": analyzeLifecyclePolicy,
  "s3-presigned-url-decoder": decodePresignedUrl,
  "lambda-config-analyzer": analyzeLambdaConfig,
  "sqs-visibility-timeout-calculator": calculateVisibilityTimeout,
  "eventbridge-pattern-tester": testEventBridgePattern,
  "dynamodb-capacity-calculator": calculateDynamoCapacity,
  "aws-resource-name-validator": validateResourceName,
  "aws-cli-profile-analyzer": analyzeAwsProfiles,
  "iam-trust-policy-analyzer": analyzeTrustPolicy,
  "aws-access-key-identifier": identifyAccessKey,
  "kms-key-policy-analyzer": analyzeKmsKeyPolicy,
  "aws-security-group-analyzer": analyzeSecurityGroups,
  "aws-nacl-return-traffic-checker": checkNaclReturnTraffic,
  "docker-logging-driver-generator": generateLoggingConfig,
  "dockerfile-nonroot-user-generator": generateNonRootUser,
  "docker-hub-rate-limit-calculator": calculateHubRateLimit,
  "docker-registry-storage-calculator": calculateRegistryStorage,
  "docker-build-context-analyzer": analyzeBuildContext,
  "compose-to-docker-run": convertComposeToRun,
  "compose-version-migrator": migrateComposeVersion,
  "compose-network-viewer": viewComposeNetworks,
  "docker-command-explainer": explainDockerCommand,
  "buildkit-cache-mount-generator": generateCacheMounts,
  "buildkit-secret-mount-generator": generateSecretMounts,
  "dockerignore-pattern-tester": testDockerignorePattern,
  "docker-manifest-viewer": viewImageManifest,
  "docker-image-config-viewer": viewImageConfig,
  "docker-registry-token-decoder": decodeRegistryToken,
  "docker-healthcheck-generator": generateHealthcheck,
  "docker-network-subnet-calculator": calculateNetworkSubnets,
  "docker-history-analyzer": analyzeDockerHistory,
  "docker-run-to-compose": convertRunToCompose,
  "docker-cmd-entrypoint-tester": testCmdEntrypoint,
  "docker-port-mapping-tester": testPortMapping,
  "docker-volume-mount-converter": convertVolumeMounts,
  "docker-restart-policy-simulator": simulateRestartPolicy,
  "docker-exit-code-reference": explainExitCode,
  "docker-cpu-limit-converter": convertCpuLimits,
  "docker-memory-limit-calculator": calculateMemoryLimit,
  "compose-variable-interpolation-tester": testComposeInterpolation,
  "docker-env-precedence-tester": testEnvPrecedence,
  "compose-override-merge-previewer": previewComposeMerge,
  "dockerfile-multi-stage-analyzer": analyzeMultiStage,
  "dockerignore-validator": analyzeDockerignore,
  "hcl-to-json-converter": convertHclToJson,
  "terraform-module-source-validator": validateModuleSources,
  "terraform-backend-config-decoder": decodeBackendConfig,
  "terraform-naming-convention-validator": validateNaming,
  "url-encoder-decoder": convertUrlEncoding,
  "html-entity-encoder-decoder": convertHtmlEntities,
  "hex-encoder-decoder": convertHex,
  "base32-encoder-decoder": convertBase32,
  "string-escape-converter": convertStringEscape,
  "punycode-converter": convertPunycode,
  "hash-identifier": identifyHash,
  "password-hash-inspector": inspectPasswordHash,
  "mcp-server-config-validator": validateServerConfig,
  "mcp-jsonrpc-message-validator": validateJsonRpcMessage,
  "mcp-stdio-session-debugger": debugStdioSession,
  "mcp-capability-negotiation-checker": checkCapabilityNegotiation,
  "mcp-tool-schema-validator": validateToolSchema,
  "mcp-tool-definition-linter": lintToolDefinitions,
  "mcp-tool-poisoning-scanner": scanToolPoisoning,
  "mcp-structured-output-validator": checkToolResult,
  "mcp-resource-uri-validator": validateResourceUri,
  "llm-sse-stream-decoder": decodeSseStream,
  "llm-tool-definition-converter": convertToolDefinition,
  "llm-json-schema-strict-checker": checkStrictSchema,
  "mcp-oauth-debugger": analyzeMcpOAuth,
  "mcp-transport-checker": analyzeMcpTransport,
  "llm-rate-limit-header-decoder": decodeRateLimitHeaders,
  "cloud-tagging-policy-validator": validateTaggingPolicy,
  "redis-bigkeys-analyzer": analyzeBigkeys,
  "redis-client-list-analyzer": analyzeClientList,
  "redis-latency-analyzer": analyzeLatency,
  "redis-keyspace-analyzer": analyzeKeyspace,
  "redis-scan-planner": planScan,
  "redis-key-name-validator": validateKeyNames,
  "redis-cluster-compatibility-checker": checkClusterCompatibility,
  "redis-config-linter": analyzeConfLint,
  "redis-conf-to-config-set": analyzeConfToConfigSet,
  "redis-acl-decoder": analyzeAclDecode,
  "redis-acl-validator": analyzeAclValidate,
  "redis-info-analyzer": analyzeInfo,
  "redis-slowlog-analyzer": analyzeSlowlog,
  "redis-cluster-nodes-parser": analyzeClusterNodes,
  "redis-cluster-slot-visualizer": analyzeClusterSlots,
  "redis-keyspace-notification-flags": analyzeKeyspaceFlags,
  "dockerfile-linter": analyzeDockerfile,
  "iam-policy-analyzer": analyzeIamPolicy,
  "jwt-decoder": analyzeJwt,
  "llm-token-counter": (input: string) => countTokens(input, "o200k_base"),
  "prometheus-relabel-tester": traceRelabel,
  "promql-linter": (input: string) => lintPromQL(input),
  "otel-collector-config-validator": analyzeOtelConfig,
  "spf-record-checker": analyzeSpf,
  "dkim-record-checker": analyzeDkim,
  "dns-record-checker": analyzeZone,
  "azure-nsg-rule-analyzer": analyzeNsgRules,
  "gcp-firewall-rule-analyzer": analyzeFirewallRules,
  "azure-resource-name-validator": validateAzureNames,
  "azure-blob-lifecycle-policy-analyzer": analyzeBlobLifecyclePolicy,
  "gcp-resource-name-parser": parseGcpResourceName,
  "gcp-cloud-run-config-analyzer": analyzeCloudRunService,
  "gcp-pubsub-subscription-analyzer": analyzePubSubSubscription,
  "azure-storage-account-security-analyzer": analyzeStorageAccount,
  "azure-vm-size-decoder": decodeVmSize,
  "gcp-storage-bucket-analyzer": analyzeBucket,
  "gcp-signed-url-decoder": decodeSignedUrl,
  "gcp-machine-type-decoder": decodeMachineType,
  "dmarc-record-checker": analyzeDmarc,
  "github-actions-linter": lintWorkflow,
  "postgres-explain-reader": readExplain,
  "jq-filter-tester": runJq,
  "azure-rbac-role-analyzer": analyzeAzureRole,
  "azure-resource-id-parser": analyzeResourceId,
  "azure-sas-token-decoder": analyzeSas,
  "gcp-iam-policy-analyzer": analyzeGcpIamPolicy,
  "gcp-service-account-key-analyzer": analyzeServiceAccountKey,
  "cron-expression-parser": analyzeCron,
  "cidr-calculator": analyzeCidrs,
  "csp-evaluator": analyzeCsp,
  "terraform-scanner": analyzeTerraform,
  "kubernetes-label-validator": validateLabels,
  "kubernetes-name-validator": validateResourceNames,
  "kubernetes-quantity-parser": analyzeQuantities,
  "kubernetes-qos-class-calculator": analyzeQosClass,
  "kafka-producer-config-linter": analyzeKafkaProducerConfig,
  "kafka-replication-safety-checker": analyzeKafkaReplication,
  "kafka-key-partition-mapper": analyzeKafkaPartitioner,
  "kafka-topic-name-validator": validateKafkaTopicNames,
  "avro-schema-validator": analyzeAvroSchema,
  "unix-timestamp-converter": analyzeTimestamp,
  "aws-arn-decoder": analyzeArns,
  "docker-compose-to-kubernetes": analyzeCompose,
  "docker-run-to-kubernetes": analyzeDockerRun,
  "kafka-unit-converter": analyzeKafkaUnits,
  "kafka-jaas-config-decoder": analyzeKafkaJaas,
  "kafka-consumer-config-linter": (i) => analyzeKafkaConsumerConfig(i),
  "kafka-streams-topology-viewer": analyzeStreamsTopology,
  "kafka-connect-pipeline-visualizer": analyzeConnectPipeline,
  "confluent-wire-format-decoder": analyzeConfluentWire,
  "kafka-crc32c-calculator": (i) => analyzeKafkaCrc(i),
  "kafka-message-decoder": (i) => analyzeKafkaPayload(i),
  "kubernetes-api-deprecation-checker": (i) => checkDeprecations(i),
  "kubernetes-secret-decoder": decodeK8sSecret,
  "kubernetes-service-account-token-decoder": decodeServiceAccountToken,
  "kubernetes-manifest-visualizer": analyzeTopology,
  "kubernetes-service-checker": analyzeServiceWiring,
  "kubernetes-network-policy-viewer": analyzeNetworkPolicies,
  "kubernetes-rbac-viewer": analyzeRbac,
  "kubeconfig-viewer": (i) => analyzeKubeconfig(i),
  "json-validator": analyzeJson,
  "env-to-configmap": convertEnvFile,
  "container-image-reference-parser": parseImageReferences,
  "ingress-to-gateway-api": analyzeIngressToGateway,
  "avro-binary-decoder": (i) => analyzeAvroBinary({ schema: "{\"type\":\"record\",\"name\":\"U\",\"fields\":[{\"name\":\"id\",\"type\":\"int\"},{\"name\":\"email\",\"type\":[\"null\",\"string\"],\"default\":null}]}", payload: i, stripWireHeader: "auto" }),
  "avro-to-json-converter": (i) => analyzeAvroJson({ schema: "{\"type\":\"record\",\"name\":\"U\",\"fields\":[{\"name\":\"id\",\"type\":\"int\"},{\"name\":\"email\",\"type\":[\"null\",\"string\"],\"default\":null}]}", document: i, direction: "auto" }),
  "yaml-validator": analyzeYamlDocument,
  "yaml-json-converter": convertYamlJson,
  "kubernetes-yaml-validator": analyzeKubernetes,
  "s3-bucket-policy-analyzer": analyzeS3Policy,
  "base64-encode-decode": analyzeBase64,
  "kustomize-build": analyzeKustomizeBuild,
  "protobuf-binary-decoder": (i) => analyzeProtobufBinary({ schema: "", payload: i, messageName: "", stripWireHeader: "auto" }),
  "kafka-properties-to-yaml": (i) => analyzeKafkaPropertiesToYaml(i, { shape: "plain", name: "kafka-config" }),
  "kafka-timestamp-converter": (i) => analyzeKafkaTimestamp(i),
  "kafka-streams-topic-predictor": (i) => analyzeStreamsTopics("orders-enrichment", i),
  "kafka-oauth-token-decoder": (i) => analyzeKafkaOauthToken({ token: i, subClaim: "sub", scopeClaim: "scope", now: 1800000000 }),
  "kafka-record-header-viewer": (i) => analyzeRecordHeaders({ src: i, maxMessageBytes: 1048576 }),
  "kafka-topic-regex-tester": (i) => analyzeTopicRegex({ pattern: "orders\\..*", topics: i.split("\n").map((l) => l.trim()).filter((l) => l !== "") }),
  "kafka-acl-viewer": (i) => analyzeKafkaAcls({ src: i, version: "4.1" }),
  "kafka-group-id-validator": (i) => analyzeGroupIds({ ids: i.split("\n").map((l) => l.trim()).filter((l) => !l.startsWith("#")), offsetsPartitions: 50, brokers: 3 }),
  "kafka-connect-config-validator": (i) => analyzeConnectorConfig({ src: i, partitions: 6, brokers: 3 }),
  "kafka-smt-predicate-tester": (i) => analyzeSmtPredicates({ config: i, record: "" }),
  "kubernetes-yaml-splitter": splitManifests,
  "avro-schema-to-sample-data": (i) => analyzeSampleData({ schema: i, count: 5, format: "avro", fillOptional: false }),
  "json-schema-to-avro": (i) => analyzeJsonSchemaToAvro({ document: i, recordName: "Record", namespace: "" }),
  "json-to-avro-schema": (i) => analyzeJsonToAvro({ samples: i, recordName: "Record", namespace: "", widen: false, allOptional: false }),
  "helm-chart-validator": (i) => analyzeHelmChart({ chart: i, values: "", schema: "" }),
  "helm-values-diff": (i) => analyzeValuesDiff({ left: 'replicas: 1\nimage:\n  tag: "1.0"\nresources:\n  limits:\n    memory: 128Mi', right: i, leftLabel: "the first", rightLabel: "the second" }),
  "kafka-config-to-strimzi": (i) => analyzeConfigToStrimzi({ src: i, clusterName: "my-cluster", namespace: "kafka", replicas: 3, storageGiB: 100 }),
  "zookeeper-to-kraft-converter": (i) => analyzeZkToKraft({ src: i, controllers: 3, combined: false }),
  "kafka-consumer-assignment-visualizer": (i) => analyzeGroupAssignment({ members: i.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#")), topics: new Map([["orders", 6]]), assignor: "range" }),
  "kafka-partition-assignment-visualizer": (i) => analyzePartitionAssignment({ src: i, racks: new Map([[1, "a"], [2, "a"], [3, "b"]]) }),
  "kubernetes-node-affinity-tester": (i) => testNodeAffinity({ nodes: "node-a: {zone: eu-west-1a, type: spot}\nnode-b: {zone: eu-west-1b, type: on-demand}", pod: i }),
  "kubernetes-api-version-checker": (i) => checkApiVersions({ manifest: i, targetVersion: "1.29" }),
  "kubernetes-resource-calculator": analyzeK8sResources,
  "kubernetes-rollout-timing": analyzeK8sTiming,
  "kubernetes-label-selector-tester": testLabelSelector,
  "kubernetes-taint-toleration-tester": testTaintTolerations,
  "kubectl-jsonpath-tester": analyzeJsonPath,
  "kubernetes-secret-encoder": (i) => encodeK8sSecret({ name: "my-secret", namespace: "", type: "Opaque", data: i, stringData: false }),
  "protobuf-to-avro-schema": (i) => analyzeProtobufAvro({ schema: i, messageName: "" }),
  "protobuf-to-json-converter": (i) => analyzeProtobufJson({ document: i, schema: "syntax = \"proto3\";\nmessage User {\n  int32 id = 1;\n  string email_address = 2;\n}", messageName: "User" }),
  "hash-generator": analyzeHash,
  "redis-memory-calculator": analyzeMemory,
  "redis-key-memory-calculator": analyzeKeyMemory,
  "redis-encoding-threshold-calculator": analyzeEncodingThreshold,
  "redis-bitmap-memory-calculator": analyzeBitmap,
  "redis-hyperloglog-calculator": analyzeHyperloglog,
  "redis-cluster-sizing-calculator": analyzeClusterSizing,
  "redis-persistence-size-calculator": analyzePersistenceSize,
  "redis-replication-bandwidth-calculator": analyzeReplicationBandwidth,
  "redis-connection-pool-calculator": analyzeConnectionPool,
  "redis-pipeline-calculator": analyzePipeline,
  "redis-cache-hit-rate-calculator": analyzeCacheHitRate,
  "redis-eviction-simulator": analyzeEviction,
  "redis-cost-estimator": analyzeCost,
};

const slugs = Object.keys(TOOL_EXAMPLES);
let exampleCount = 0;

for (const slug of slugs) {
  const examples = TOOL_EXAMPLES[slug];
  const analyze = ANALYZERS[slug];

  ok(`${slug} has an analyzer in the map`, analyze !== undefined);
  ok(`${slug} has at least two examples`, examples.length >= 2 || slug === "redis-conf-to-config-set");
  ok(
    `${slug} has at least one example showing a problem`,
    examples.some((e) => e.expectFinding !== undefined),
  );

  if (analyze === undefined) continue;

  for (const example of examples) {
    exampleCount += 1;
    const where = `${slug} / "${example.label}"`;

    ok(`${where} has a non-empty input`, example.input.trim() !== "");
    ok(`${where} has a shows line`, example.shows.trim().length > 10);
    ok(
      `${where} is within ${MAX_EXAMPLE_LINES} lines`,
      example.input.split("\n").length <= MAX_EXAMPLE_LINES,
    );

    let result: AnalysisResult | null = null;
    try {
      result = await analyze(example.input);
    } catch (error) {
      failures.push(`${where} THREW\n       ${String(error)}`);
      continue;
    }

    ok(`${where} produces a verdict title`, result.verdict.title.trim() !== "");
    ok(`${where} produces a verdict detail`, result.verdict.detail.trim() !== "");

    if (example.expectFinding !== undefined) {
      const fired = result.findings.some((f) => f.id === example.expectFinding);
      if (!fired) {
        failures.push(
          `${where} does not produce ${example.expectFinding}\n` +
            `       findings were: ${result.findings.map((f) => f.id).join(", ") || "(none)"}`,
        );
      } else {
        pass += 1;
      }
    }
  }
}

// An example whose slug has no page would render nowhere, and an analyzer
// mapped for a slug with no examples is dead weight in the map.
for (const slug of Object.keys(ANALYZERS)) {
  ok(`${slug} in the analyzer map has examples`, TOOL_EXAMPLES[slug] !== undefined);
}

// ---------------------------------------------------------------------------

console.log("");
console.log(`${slugs.length} tools, ${exampleCount} examples`);
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} example checks passed`
    : `${pass}/${pass + failures.length} example checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
