// AWS ARN parsing, validation and explanation.
//
// An ARN is six colon-separated fields, and almost every mistake people make
// with them is one of four things: the wrong partition for the region, a
// region or account filled in for a global service that wants them empty, an
// account id that is not twelve digits, or an S3 object ARN missing its `/*`.
// All four are invisible until IAM silently denies something, so the decoder
// checks for them rather than only splitting the string up.

import type { AnalysisResult, Finding, Severity } from "./findings";

export interface ParsedArn {
  raw: string;
  partition: string;
  service: string;
  region: string;
  account: string;
  /** Everything after the fifth colon, unsplit. */
  resource: string;
  /** `role` in `role/AppRole`, when the resource carries a type. */
  resourceType: string;
  /** `AppRole` in `role/AppRole`. */
  resourceId: string;
  /** The separator that was used, `/` or `:`, or "" when there is no type. */
  separator: string;
  /** 1-based line in the pasted input. */
  line: number;
}

// --- knowledge -------------------------------------------------------------

const PARTITIONS: Record<string, string> = {
  aws: "Standard AWS regions",
  "aws-cn": "China (Beijing, Ningxia)",
  "aws-us-gov": "AWS GovCloud (US)",
  "aws-iso": "US ISO (air-gapped)",
  "aws-iso-b": "US ISO-B (air-gapped)",
  "aws-iso-e": "EU ISO (air-gapped)",
  "aws-iso-f": "US ISO-F (air-gapped)",
};

/** Services whose ARNs carry no region, because the service is global. */
const GLOBAL_SERVICES = new Set([
  "iam",
  "s3",
  "cloudfront",
  "route53",
  "organizations",
  "waf",
  "artifact",
  "support",
  "globalaccelerator",
  "budgets",
  "ce",
  "health",
  "sts",
]);

/** Services whose ARNs carry no account id. */
const NO_ACCOUNT_SERVICES = new Set(["s3"]);

const SERVICES: Record<string, string> = {
  s3: "Simple Storage Service",
  iam: "Identity and Access Management",
  sts: "Security Token Service",
  kms: "Key Management Service",
  ec2: "Elastic Compute Cloud",
  ecs: "Elastic Container Service",
  eks: "Elastic Kubernetes Service",
  ecr: "Elastic Container Registry",
  lambda: "Lambda",
  rds: "Relational Database Service",
  dynamodb: "DynamoDB",
  sns: "Simple Notification Service",
  sqs: "Simple Queue Service",
  secretsmanager: "Secrets Manager",
  ssm: "Systems Manager",
  logs: "CloudWatch Logs",
  cloudwatch: "CloudWatch",
  events: "EventBridge",
  states: "Step Functions",
  apigateway: "API Gateway",
  execute_api: "API Gateway (execute)",
  cloudformation: "CloudFormation",
  cloudfront: "CloudFront",
  route53: "Route 53",
  elasticloadbalancing: "Elastic Load Balancing",
  autoscaling: "EC2 Auto Scaling",
  elasticache: "ElastiCache",
  es: "OpenSearch Service (legacy prefix)",
  opensearch: "OpenSearch Service",
  redshift: "Redshift",
  glue: "Glue",
  athena: "Athena",
  firehose: "Data Firehose",
  kinesis: "Kinesis Data Streams",
  codebuild: "CodeBuild",
  codepipeline: "CodePipeline",
  codecommit: "CodeCommit",
  cognito_idp: "Cognito User Pools",
  organizations: "Organizations",
  efs: "Elastic File System",
  elasticfilesystem: "Elastic File System",
  acm: "Certificate Manager",
  waf: "WAF (classic)",
  wafv2: "WAF v2",
  sagemaker: "SageMaker",
  batch: "Batch",
  mq: "Amazon MQ",
  backup: "Backup",
  config: "Config",
  cloudtrail: "CloudTrail",
  guardduty: "GuardDuty",
  securityhub: "Security Hub",
  inspector2: "Inspector",
  access_analyzer: "IAM Access Analyzer",
  sso: "IAM Identity Center",
};

/** Plain-language description of what a given resource type actually is. */
const RESOURCE_TYPES: Record<string, string> = {
  "iam:role": "an IAM role",
  "iam:user": "an IAM user",
  "iam:group": "an IAM group",
  "iam:policy": "a customer-managed IAM policy",
  "iam:instance-profile": "an EC2 instance profile",
  "iam:oidc-provider": "an OIDC identity provider",
  "iam:saml-provider": "a SAML identity provider",
  "iam:server-certificate": "a server certificate",
  "iam:mfa": "an MFA device",
  "iam:root": "the account root user",
  "ec2:instance": "an EC2 instance",
  "ec2:volume": "an EBS volume",
  "ec2:snapshot": "an EBS snapshot",
  "ec2:security-group": "a security group",
  "ec2:subnet": "a subnet",
  "ec2:vpc": "a VPC",
  "ec2:image": "an AMI",
  "ec2:network-interface": "an elastic network interface",
  "ec2:natgateway": "a NAT gateway",
  "ec2:vpc-endpoint": "a VPC endpoint",
  "lambda:function": "a Lambda function",
  "lambda:layer": "a Lambda layer",
  "dynamodb:table": "a DynamoDB table",
  "rds:db": "an RDS database instance",
  "rds:cluster": "an Aurora or RDS cluster",
  "rds:snapshot": "an RDS snapshot",
  "kms:key": "a KMS key, addressed by key id",
  "kms:alias": "a KMS key alias",
  "secretsmanager:secret": "a secret",
  "ssm:parameter": "an SSM parameter",
  "logs:log-group": "a CloudWatch log group",
  "ecs:cluster": "an ECS cluster",
  "ecs:service": "an ECS service",
  "ecs:task-definition": "an ECS task definition",
  "eks:cluster": "an EKS cluster",
  "ecr:repository": "an ECR repository",
  "sns:": "an SNS topic",
  "sqs:": "an SQS queue",
  "states:stateMachine": "a Step Functions state machine",
  "cloudformation:stack": "a CloudFormation stack",
  "elasticloadbalancing:loadbalancer": "a load balancer",
  "elasticloadbalancing:targetgroup": "a target group",
  "acm:certificate": "an ACM certificate",
  "cloudfront:distribution": "a CloudFront distribution",
  "route53:hostedzone": "a Route 53 hosted zone",
  "codebuild:project": "a CodeBuild project",
  "glue:database": "a Glue database",
  "glue:table": "a Glue table",
  "sagemaker:endpoint": "a SageMaker endpoint",
  "es:domain": "an OpenSearch domain",
  "opensearch:domain": "an OpenSearch domain",
  "efs:file-system": "an EFS file system",
  "elasticfilesystem:file-system": "an EFS file system",
};

const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d+$/;

// --- parsing ---------------------------------------------------------------

/** Split an ARN into its six fields. Returns null when it is not one at all. */
export const parseArn = (raw: string, line: number): ParsedArn | null => {
  const value = raw.trim();
  if (!value.toLowerCase().startsWith("arn:")) return null;

  // Only the first five colons are separators; the resource may contain more.
  const parts = value.split(":");
  if (parts.length < 6) return null;

  const [, partition = "", service = "", region = "", account = ""] = parts;
  const resource = parts.slice(5).join(":");

  let resourceType = "";
  let resourceId = resource;
  let separator = "";

  const slash = resource.indexOf("/");
  const colon = resource.indexOf(":");

  if (slash !== -1 && (colon === -1 || slash < colon)) {
    resourceType = resource.slice(0, slash);
    resourceId = resource.slice(slash + 1);
    separator = "/";
  } else if (colon !== -1) {
    resourceType = resource.slice(0, colon);
    resourceId = resource.slice(colon + 1);
    separator = ":";
  }

  return {
    raw: value,
    partition,
    service,
    region,
    account,
    resource,
    resourceType,
    resourceId,
    separator,
    line,
  };
};

/** "an IAM role named AppRole", when we can say it. */
export const describeArn = (arn: ParsedArn): string => {
  const service = SERVICES[arn.service.replace(/-/g, "_")] ?? SERVICES[arn.service];
  const kind =
    RESOURCE_TYPES[`${arn.service}:${arn.resourceType}`] ??
    RESOURCE_TYPES[`${arn.service}:`];

  if (arn.service === "s3") {
    if (arn.resource.includes("/")) {
      const [bucket = "", ...rest] = arn.resource.split("/");
      const key = rest.join("/");
      return key === "*"
        ? `every object in the S3 bucket "${bucket}"`
        : `the S3 object "${key}" in bucket "${bucket}"`;
    }
    return arn.resource === "*"
      ? "every S3 bucket"
      : `the S3 bucket "${arn.resource}" itself, not its objects`;
  }

  if (kind) {
    return arn.resourceId === "*"
      ? `every ${kind.replace(/^an? /, "")}`
      : `${kind} named "${arn.resourceId}"`;
  }

  if (service) {
    return arn.resourceType
      ? `a ${service} ${arn.resourceType} named "${arn.resourceId}"`
      : `a ${service} resource: ${arn.resource}`;
  }

  return arn.resource;
};

// --- checks ----------------------------------------------------------------

const finding = (
  id: string,
  severity: Severity,
  title: string,
  detail: string,
  fix: string,
  arn: ParsedArn,
): Finding => ({
  id,
  severity,
  lens: "validity",
  title,
  resource: arn.raw.length > 70 ? `${arn.raw.slice(0, 67)}...` : arn.raw,
  line: arn.line,
  detail,
  fix,
});

const checkArn = (arn: ParsedArn): Finding[] => {
  const out: Finding[] = [];
  const isGlobal = GLOBAL_SERVICES.has(arn.service);

  if (!PARTITIONS[arn.partition]) {
    out.push(
      finding(
        "ARN_BAD_PARTITION",
        "high",
        `"${arn.partition}" is not a known partition`,
        "The second field is the partition, and there are only a handful: aws, aws-cn, aws-us-gov and the ISO ones. A service name here usually means a colon was dropped.",
        "Use arn:aws:... for standard regions.",
        arn,
      ),
    );
  }

  // Partition and region have to agree, and this is the mistake that produces
  // a policy which silently matches nothing.
  if (arn.region.startsWith("cn-") && arn.partition !== "aws-cn") {
    out.push(
      finding(
        "ARN_PARTITION_REGION_MISMATCH",
        "high",
        `Region ${arn.region} is in the China partition, but the ARN says "${arn.partition}"`,
        "China regions live in the aws-cn partition. An ARN with the wrong partition matches nothing, and IAM reports no error: the request is simply denied.",
        `Use arn:aws-cn:${arn.service}:${arn.region}:...`,
        arn,
      ),
    );
  }
  if (arn.region.startsWith("us-gov-") && arn.partition !== "aws-us-gov") {
    out.push(
      finding(
        "ARN_PARTITION_REGION_MISMATCH",
        "high",
        `Region ${arn.region} is GovCloud, but the ARN says "${arn.partition}"`,
        "GovCloud regions live in the aws-us-gov partition. The wrong partition matches nothing, silently.",
        `Use arn:aws-us-gov:${arn.service}:${arn.region}:...`,
        arn,
      ),
    );
  }

  if (arn.service === "") {
    out.push(
      finding(
        "ARN_NO_SERVICE",
        "high",
        "The service field is empty",
        "The third field names the service, for example s3 or iam. An empty one is almost always an extra colon.",
        "Fill in the service namespace.",
        arn,
      ),
    );
  }

  if (arn.region !== "" && !REGION_PATTERN.test(arn.region) && arn.region !== "*") {
    out.push(
      finding(
        "ARN_BAD_REGION",
        "medium",
        `"${arn.region}" does not look like a region`,
        "Regions are written like eu-west-1 or ap-southeast-2. A value in this field that is not one is usually a field that has slipped left after a missing colon.",
        "Check the colon count: an ARN has five separator colons before the resource.",
        arn,
      ),
    );
  }

  if (isGlobal && arn.region !== "") {
    out.push(
      finding(
        "ARN_REGION_ON_GLOBAL_SERVICE",
        "high",
        `${arn.service} ARNs have no region, but this one has "${arn.region}"`,
        `${arn.service} is a global service, so the region field is always empty. With a region set, this ARN matches nothing and any policy using it silently fails to apply.`,
        `Leave the field empty: arn:${arn.partition}:${arn.service}::${arn.account}:${arn.resource}`,
        arn,
      ),
    );
  }

  if (NO_ACCOUNT_SERVICES.has(arn.service) && arn.account !== "") {
    out.push(
      finding(
        "ARN_ACCOUNT_ON_S3",
        "high",
        `S3 ARNs have no account id, but this one has "${arn.account}"`,
        "Bucket names are globally unique, so an S3 ARN carries neither region nor account. With one set, the ARN matches nothing.",
        `Write it as arn:${arn.partition}:s3:::${arn.resource}`,
        arn,
      ),
    );
  }

  if (
    arn.account !== "" &&
    arn.account !== "*" &&
    arn.account !== "aws" &&
    !/^\d{12}$/.test(arn.account)
  ) {
    out.push(
      finding(
        "ARN_BAD_ACCOUNT",
        "high",
        `"${arn.account}" is not a 12-digit account id`,
        "The fifth field is the account, and it is always twelve digits (or empty, or the literal aws for AWS-managed resources). A short one is usually a leading zero dropped by a spreadsheet.",
        "Pad it back to twelve digits, and store account ids as text rather than numbers.",
        arn,
      ),
    );
  }

  if (arn.resource === "") {
    out.push(
      finding(
        "ARN_NO_RESOURCE",
        "high",
        "The resource field is empty",
        "Everything after the fifth colon identifies the resource, and it cannot be blank.",
        "Add the resource, e.g. role/MyRole or my-bucket/*.",
        arn,
      ),
    );
  }

  // The S3 object-vs-bucket distinction, which is the most common S3 policy bug.
  if (arn.service === "s3" && arn.resource !== "" && !arn.resource.includes("/")) {
    out.push(
      finding(
        "ARN_S3_BUCKET_ONLY",
        "info",
        `This names the bucket itself, not the objects in it`,
        "arn:aws:s3:::bucket matches bucket-level operations such as ListBucket. Object operations such as GetObject need arn:aws:s3:::bucket/* and will be denied without it.",
        `If you meant the objects, add /*: ${arn.raw}/*`,
        arn,
      ),
    );
  }

  if (arn.service === "iam" && arn.resourceType === "role" && arn.resourceId.includes("/")) {
    out.push(
      finding(
        "ARN_IAM_ROLE_PATH",
        "info",
        "This role ARN includes a path",
        "Paths are part of the role's identity, so a policy referencing the same role without its path will not match it.",
        "Keep the path everywhere the role is referenced, or create roles at the root path.",
        arn,
      ),
    );
  }

  if (/\s/.test(arn.raw)) {
    out.push(
      finding(
        "ARN_WHITESPACE",
        "medium",
        "There is whitespace inside this ARN",
        "A space usually arrives from a wrapped line in a console or a PDF, and it makes the ARN match nothing.",
        "Remove the whitespace.",
        arn,
      ),
    );
  }

  return out;
};

// --- rendering -------------------------------------------------------------

const row = (label: string, value: string, note: string): string => {
  const shown = value === "" ? "(empty)" : value;
  return `  ${label.padEnd(12)}${shown.padEnd(28)}${note}`;
};

const decode = (arn: ParsedArn): string => {
  const lines: string[] = [arn.raw];

  lines.push(
    row("partition", arn.partition, PARTITIONS[arn.partition] ?? "unknown partition"),
  );
  lines.push(
    row(
      "service",
      arn.service,
      SERVICES[arn.service.replace(/-/g, "_")] ?? SERVICES[arn.service] ?? "",
    ),
  );
  lines.push(
    row(
      "region",
      arn.region,
      arn.region === ""
        ? GLOBAL_SERVICES.has(arn.service)
          ? `correct, ${arn.service} is global`
          : "no region set"
        : "",
    ),
  );
  lines.push(
    row(
      "account",
      arn.account,
      arn.account === ""
        ? NO_ACCOUNT_SERVICES.has(arn.service)
          ? `correct, ${arn.service} ARNs carry no account`
          : "no account set"
        : arn.account === "aws"
          ? "an AWS-managed resource"
          : "",
    ),
  );

  if (arn.resourceType !== "") {
    lines.push(row("type", arn.resourceType, `separated by "${arn.separator}"`));
    lines.push(row("id", arn.resourceId, ""));
  } else {
    lines.push(row("resource", arn.resource, ""));
  }

  lines.push(`  ${"=".padEnd(12)}${describeArn(arn)}`);
  return lines.join("\n");
};

// --- entry point -----------------------------------------------------------

export const analyzeArns = (src: string): AnalysisResult => {
  const lines = src.split("\n");
  const parsed: ParsedArn[] = [];
  const findings: Finding[] = [];
  let nonEmpty = 0;

  lines.forEach((raw, index) => {
    const value = raw.trim();
    if (value === "" || value.startsWith("#")) return;
    nonEmpty++;

    const arn = parseArn(value, index + 1);
    if (!arn) {
      findings.push({
        id: "ARN_NOT_AN_ARN",
        severity: "high",
        lens: "validity",
        title: value.toLowerCase().startsWith("arn:")
          ? "This ARN has too few fields"
          : "This line is not an ARN",
        resource: value.length > 70 ? `${value.slice(0, 67)}...` : value,
        line: index + 1,
        detail: value.toLowerCase().startsWith("arn:")
          ? "An ARN has six colon-separated fields: arn, partition, service, region, account and resource. This one has fewer, so a separator is missing."
          : "An ARN always begins with arn: followed by the partition. Paste one ARN per line.",
        fix: "Use the shape arn:aws:service:region:account-id:resource. Global services leave region empty, and S3 leaves both region and account empty.",
      });
      return;
    }

    parsed.push(arn);
    findings.push(...checkArn(arn));
  });

  if (nonEmpty === 0) {
    return {
      verdict: {
        ok: false,
        title: "Nothing to decode",
        detail: "Paste one or more ARNs, one per line.",
      },
      findings: [],
    };
  }

  const broken = nonEmpty - parsed.length;
  const serious = findings.filter(
    (f) => f.severity === "critical" || f.severity === "high",
  ).length;

  const verdict =
    broken > 0
      ? {
          ok: false,
          title: `${broken} of ${nonEmpty} lines are not valid ARNs`,
          detail:
            "An ARN is six colon-separated fields. The findings below name each line that does not parse.",
        }
      : serious > 0
        ? {
            ok: false,
            title: `${nonEmpty} ARN${nonEmpty === 1 ? "" : "s"} parsed, ${serious} with a problem`,
            detail:
              "Each one splits into six fields, but some fields are wrong in ways that make the ARN match nothing at all. IAM does not report these: the request is simply denied.",
          }
        : {
            ok: true,
            title: `${nonEmpty} valid ARN${nonEmpty === 1 ? "" : "s"}`,
            detail:
              "Every field is well-formed, and the region and account fields agree with what each service expects. The breakdown is below.",
          };

  return {
    verdict,
    findings,
    formatted: parsed.length ? parsed.map(decode).join("\n\n") : undefined,
    formattedLabel: "Decoded",
    formattedNote:
      "Field by field, with what each one means. The last line says what the ARN actually points at.",
    formattedApply: false,
  };
};
