// Terraform rules: security misconfigurations, plus the cost mistakes that
// only show up on the bill three months later.
//
// Design notes that keep this honest as a public tool:
//   * A rule only fires on a literal value. If an attribute is `var.x` or an
//     interpolation, the parser reports it as unknown and the rule stays
//     quiet. Shouting at someone about a value we cannot see is how a scanner
//     loses its audience.
//   * "Missing companion resource" rules (a bucket with no public access
//     block) match by reference: the companion's attributes must mention the
//     bucket's address. That is how Terraform actually wires them together.
//   * Cost rules carry the same weight as security ones, because in practice
//     the gp2 volumes and the retention-less log groups are what people find
//     first and act on fastest.

import type { AnalysisResult, Finding, Lens, Severity } from "./findings";
import { checkHclSyntax, formatHcl, lintHclFormat } from "./hcl-lint";
import { analyzePolicyDocument } from "./iam";
import {
  address,
  bool,
  child,
  children,
  descendants,
  num,
  parseHcl,
  str,
  strList,
  type HclBlock,
} from "./hcl";

interface Ctx {
  resources: HclBlock[];
  byType: Map<string, HclBlock[]>;
  src: string;
}

type Add = (f: {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
  lens?: Lens;
  line?: number;
  evidence?: string;
  resource?: string;
}) => void;

// --- shared knowledge ------------------------------------------------------

const OPEN_CIDRS = new Set(["0.0.0.0/0", "::/0"]);

const SENSITIVE_PORTS: Array<[number, string]> = [
  [22, "SSH"],
  [23, "Telnet"],
  [135, "Windows RPC"],
  [139, "NetBIOS"],
  [445, "SMB"],
  [1433, "SQL Server"],
  [1521, "Oracle"],
  [2375, "Docker daemon"],
  [2379, "etcd"],
  [3306, "MySQL"],
  [3389, "RDP"],
  [5432, "PostgreSQL"],
  [5601, "Kibana"],
  [6379, "Redis"],
  [8020, "HDFS"],
  [9200, "Elasticsearch"],
  [11211, "Memcached"],
  [27017, "MongoDB"],
];

/** Previous-generation instance families: newer ones cost less per unit work. */
const OLD_GENERATION =
  /^(t1|t2|m1|m2|m3|m4|c1|c3|c4|cc2|cr1|r3|r4|i2|hi1|hs1|d2|g2|p2)\./i;

const SECRET_ATTR =
  /(password|secret|token|private_key|access_key|api_key|passwd|credential)/i;

/** Values that are obviously not a real secret. */
const PLACEHOLDER = /^(|changeme|change-me|password|todo|xxx+|\.\.\.|<[^>]*>)$/i;

const AWS_ACCESS_KEY = /\b(AKIA|ASIA)[0-9A-Z]{16}\b/;

const openCidrs = (cidrs: string[] | undefined): string[] =>
  (cidrs ?? []).filter((c) => OPEN_CIDRS.has(c.trim()));

const sensitiveInRange = (from: number, to: number): Array<[number, string]> =>
  SENSITIVE_PORTS.filter(([port]) => port >= from && port <= to);

/** Does any resource of `type` reference `target` in one of its attributes? */
const linkedTo = (ctx: Ctx, type: string, target: string): boolean =>
  (ctx.byType.get(type) ?? []).some((resource) =>
    Object.values(resource.attrs).some((a) => a.raw.includes(`${target}.`)),
  );

/** Walk every attribute of a block and its nested blocks. */
const walkAttrs = (
  block: HclBlock,
  visit: (path: string, name: string, value: unknown, raw: string, line: number) => void,
  prefix = "",
): void => {
  for (const [name, a] of Object.entries(block.attrs)) {
    visit(prefix ? `${prefix}.${name}` : name, name, a.value, a.raw, a.line);
  }
  for (const nested of block.blocks) {
    walkAttrs(nested, visit, prefix ? `${prefix}.${nested.type}` : nested.type);
  }
};

// --- AWS -------------------------------------------------------------------

const scanAwsSecurityGroups = (r: HclBlock, ctx: Ctx, add: Add): void => {
  const type = r.labels[0];

  /** Shared handling once we have a direction, port range and CIDR list. */
  const check = (
    scope: HclBlock,
    from: number | undefined,
    to: number | undefined,
    cidrs: string[],
    protocol: string | undefined,
  ) => {
    const open = openCidrs(cidrs);
    if (open.length === 0) return;

    const isAllPorts =
      protocol === "-1" || (from === 0 && (to === 0 || to === 65535));
    const exposed =
      from !== undefined && to !== undefined ? sensitiveInRange(from, to) : [];

    if (isAllPorts) {
      add({
        id: "AWS_SG_ALL_PORTS_OPEN",
        severity: "critical",
        title: "Every port is open to the entire internet",
        detail:
          "This rule allows all protocols and all ports from any address. Anything the instances behind it run, including management agents and databases bound to 0.0.0.0, is directly reachable.",
        fix: "Narrow the rule to the specific ports the service needs and to the CIDRs or security groups that should reach it.",
        line: scope.line,
        evidence: `protocol = ${protocol ?? "-1"}\ncidr_blocks = ${JSON.stringify(open)}`,
      });
      return;
    }

    if (exposed.length > 0) {
      const names = exposed.map(([port, name]) => `${name} (${port})`);
      add({
        id: "AWS_SG_SENSITIVE_PORT_OPEN",
        severity: "critical",
        title: `${names[0]} is open to the entire internet`,
        detail: `Port range ${from}-${to} is reachable from 0.0.0.0/0 and includes ${names.join(", ")}. These are the ports that get found by internet-wide scanners within minutes of being opened.`,
        fix: "Put the service behind a bastion, VPN or SSM Session Manager, or restrict the rule to your egress CIDRs.",
        line: scope.line,
        evidence: `from_port = ${from}\nto_port = ${to}\ncidr_blocks = ${JSON.stringify(open)}`,
      });
      return;
    }

    add({
      id: "AWS_SG_OPEN_INGRESS",
      severity: "high",
      title: `Ingress on ${from}-${to} is open to the entire internet`,
      detail:
        "Public ingress is sometimes correct for a load balancer, but on an instance or database security group it usually means a rule that was widened for a debugging session and never narrowed again.",
      fix: "Confirm this is a public-facing listener. If not, restrict cidr_blocks or reference the calling security group instead.",
      line: scope.line,
      evidence: `cidr_blocks = ${JSON.stringify(open)}`,
    });
  };

  if (type === "aws_security_group") {
    for (const ingress of children(r, "ingress")) {
      check(
        ingress,
        num(ingress, "from_port"),
        num(ingress, "to_port"),
        [...(strList(ingress, "cidr_blocks") ?? []), ...(strList(ingress, "ipv6_cidr_blocks") ?? [])],
        str(ingress, "protocol"),
      );
    }
  }

  if (type === "aws_security_group_rule" && str(r, "type") === "ingress") {
    check(
      r,
      num(r, "from_port"),
      num(r, "to_port"),
      [...(strList(r, "cidr_blocks") ?? []), ...(strList(r, "ipv6_cidr_blocks") ?? [])],
      str(r, "protocol"),
    );
  }

  if (type === "aws_vpc_security_group_ingress_rule") {
    const cidr = str(r, "cidr_ipv4") ?? str(r, "cidr_ipv6");
    check(
      r,
      num(r, "from_port"),
      num(r, "to_port"),
      cidr ? [cidr] : [],
      str(r, "ip_protocol"),
    );
  }
};

const scanAws = (r: HclBlock, ctx: Ctx, add: Add): void => {
  const type = r.labels[0] ?? "";
  const self = address(r);

  scanAwsSecurityGroups(r, ctx, add);

  // --- S3 ----------------------------------------------------------------

  if (type === "aws_s3_bucket" || type === "aws_s3_bucket_acl") {
    const acl = str(r, "acl");
    if (acl === "public-read" || acl === "public-read-write") {
      add({
        id: "AWS_S3_PUBLIC_ACL",
        severity: "critical",
        title: `Bucket ACL is set to ${acl}`,
        detail:
          acl === "public-read-write"
            ? "Anyone on the internet can list, read and write objects in this bucket, including replacing files your application serves."
            : "Anyone on the internet can list and read every object in this bucket.",
        fix: 'Set acl = "private" and grant access through a bucket policy or presigned URLs.',
        line: r.attrs.acl?.line,
      });
    }
  }

  if (type === "aws_s3_bucket") {
    if (!linkedTo(ctx, "aws_s3_bucket_public_access_block", self)) {
      add({
        id: "AWS_S3_NO_PUBLIC_ACCESS_BLOCK",
        severity: "high",
        title: "Bucket has no public access block",
        detail:
          "Without an aws_s3_bucket_public_access_block, a future ACL or bucket policy can make this bucket public and nothing will stop it. The block is the backstop that survives someone else's change.",
        fix: `Add a resource "aws_s3_bucket_public_access_block" for ${self} with all four flags set to true.`,
        line: r.line,
      });
    }

    const hasInlineEncryption = child(r, "server_side_encryption_configuration");
    if (
      !hasInlineEncryption &&
      !linkedTo(ctx, "aws_s3_bucket_server_side_encryption_configuration", self)
    ) {
      add({
        id: "AWS_S3_NO_SSE",
        severity: "medium",
        title: "Bucket has no explicit server-side encryption configuration",
        detail:
          "S3 applies SSE-S3 by default now, but nothing in this configuration pins that, and an audit asking which key protects the data has no answer here.",
        fix: "Add aws_s3_bucket_server_side_encryption_configuration, using aws:kms with a customer-managed key if the data is regulated.",
        line: r.line,
      });
    }

    if (!linkedTo(ctx, "aws_s3_bucket_versioning", self) && !child(r, "versioning")) {
      add({
        id: "AWS_S3_NO_VERSIONING",
        severity: "low",
        title: "Bucket versioning is not configured",
        detail:
          "Without versioning, an overwrite or a delete is final. It is the difference between an hour and a week of recovery after ransomware or a bad deploy.",
        fix: "Add aws_s3_bucket_versioning with status = \"Enabled\", plus a lifecycle rule to expire old versions so the cost stays bounded.",
        line: r.line,
      });
    }

    if (
      !linkedTo(ctx, "aws_s3_bucket_lifecycle_configuration", self) &&
      !child(r, "lifecycle_rule")
    ) {
      add({
        id: "AWS_S3_NO_LIFECYCLE",
        severity: "low",
        lens: "cost",
        title: "Bucket has no lifecycle configuration",
        detail:
          "Objects stay in Standard storage forever, including incomplete multipart uploads, which are invisible in the console and billed indefinitely.",
        fix: "Add a lifecycle configuration that aborts incomplete multipart uploads after 7 days and transitions cold prefixes to Intelligent-Tiering or Glacier.",
        line: r.line,
      });
    }
  }

  if (type === "aws_s3_bucket_public_access_block") {
    const flags = [
      "block_public_acls",
      "block_public_policy",
      "ignore_public_acls",
      "restrict_public_buckets",
    ];
    const disabled = flags.filter((f) => bool(r, f) === false);
    const missing = flags.filter((f) => r.attrs[f] === undefined);

    if (disabled.length > 0) {
      add({
        id: "AWS_S3_PAB_DISABLED",
        severity: "high",
        title: `Public access block has ${disabled.length} setting${disabled.length === 1 ? "" : "s"} turned off`,
        detail:
          "Each of these flags is a separate door. With any of them false, a bucket policy or ACL elsewhere in the account can expose the bucket.",
        fix: `Set ${disabled.join(", ")} to true unless you are deliberately hosting public content.`,
        line: r.line,
        evidence: disabled.map((f) => `${f} = false`).join("\n"),
      });
    } else if (missing.length > 0) {
      add({
        id: "AWS_S3_PAB_INCOMPLETE",
        severity: "medium",
        title: `Public access block leaves ${missing.length} setting${missing.length === 1 ? "" : "s"} unset`,
        detail:
          "An unset flag defaults to false in this resource, so the protection is only partial.",
        fix: `Add ${missing.join(", ")} = true.`,
        line: r.line,
      });
    }
  }

  // --- databases ---------------------------------------------------------

  if (type === "aws_db_instance" || type === "aws_rds_cluster") {
    if (bool(r, "publicly_accessible") === true) {
      add({
        id: "AWS_RDS_PUBLIC",
        severity: "critical",
        title: "Database is publicly accessible",
        detail:
          "The instance gets a public endpoint resolvable from anywhere. From that point the only thing between the internet and your data is a security group and the database password.",
        fix: "Set publicly_accessible = false and reach the database over VPC peering, a VPN, or RDS Proxy from inside the VPC.",
        line: r.attrs.publicly_accessible?.line,
      });
    }

    if (bool(r, "storage_encrypted") === false || (r.attrs.storage_encrypted === undefined && type === "aws_db_instance")) {
      add({
        id: "AWS_RDS_UNENCRYPTED",
        severity: "high",
        title: "Database storage is not encrypted at rest",
        detail:
          "Encryption cannot be turned on in place: fixing this later means a snapshot, a restore and downtime. It is also a hard requirement in most compliance frameworks.",
        fix: "Set storage_encrypted = true and kms_key_id to a customer-managed key, before this is created.",
        line: r.attrs.storage_encrypted?.line ?? r.line,
      });
    }

    const retention = num(r, "backup_retention_period");
    if (retention === 0) {
      add({
        id: "AWS_RDS_NO_BACKUP",
        severity: "high",
        title: "Automated backups are disabled",
        detail:
          "backup_retention_period = 0 turns off automated backups and point-in-time recovery entirely. There is nothing to restore from after a bad migration.",
        fix: "Set backup_retention_period to at least 7, and 35 for anything customer-facing.",
        line: r.attrs.backup_retention_period?.line,
      });
    }

    if (bool(r, "deletion_protection") !== true) {
      add({
        id: "AWS_RDS_NO_DELETION_PROTECTION",
        severity: "medium",
        lens: "reliability",
        title: "Deletion protection is off",
        detail:
          "A rename, a taint, or a change to an immutable field will happily destroy and recreate this database on the next apply.",
        fix: "Set deletion_protection = true and add a lifecycle { prevent_destroy = true } block.",
        line: r.line,
      });
    }
  }

  if (type === "aws_db_instance" && bool(r, "auto_minor_version_upgrade") === false) {
    add({
      id: "AWS_RDS_NO_MINOR_UPGRADES",
      severity: "low",
      title: "Automatic minor version upgrades are disabled",
      detail:
        "Minor versions are where database security patches ship. With this off, patching becomes a ticket someone has to remember to file.",
      fix: "Set auto_minor_version_upgrade = true and pin a maintenance window instead.",
      line: r.attrs.auto_minor_version_upgrade?.line,
    });
  }

  if (type === "aws_redshift_cluster") {
    if (bool(r, "publicly_accessible") === true) {
      add({
        id: "AWS_REDSHIFT_PUBLIC",
        severity: "critical",
        title: "Redshift cluster is publicly accessible",
        detail:
          "A data warehouse with a public endpoint is the single highest-value target in most accounts, because it holds everything the operational databases hold, joined together.",
        fix: "Set publicly_accessible = false and reach it from inside the VPC.",
        line: r.attrs.publicly_accessible?.line,
      });
    }
    if (bool(r, "encrypted") !== true) {
      add({
        id: "AWS_REDSHIFT_UNENCRYPTED",
        severity: "high",
        title: "Redshift cluster is not encrypted",
        detail:
          "Warehouse storage holds the widest copy of your data and is not encrypted by default in this configuration.",
        fix: "Set encrypted = true with a kms_key_id.",
        line: r.line,
      });
    }
  }

  if (type === "aws_dynamodb_table") {
    if (!child(r, "server_side_encryption")) {
      add({
        id: "AWS_DYNAMODB_DEFAULT_KEY",
        severity: "low",
        title: "Table uses the AWS-owned encryption key",
        detail:
          "Data is encrypted, but with a key you cannot audit, rotate or revoke. For regulated data an auditor will ask for a key you control.",
        fix: "Add a server_side_encryption block with enabled = true and kms_key_arn set to a customer-managed key.",
        line: r.line,
      });
    }
    const pitr = child(r, "point_in_time_recovery");
    if (!pitr || bool(pitr, "enabled") !== true) {
      add({
        id: "AWS_DYNAMODB_NO_PITR",
        severity: "medium",
        lens: "reliability",
        title: "Point-in-time recovery is not enabled",
        detail:
          "Without PITR the only recovery from a bad write is whatever on-demand backup happens to exist. DynamoDB has no undo.",
        fix: "Add point_in_time_recovery { enabled = true }.",
        line: r.line,
      });
    }
    if (str(r, "billing_mode") === "PROVISIONED" && !child(r, "autoscaling")) {
      add({
        id: "AWS_DYNAMODB_PROVISIONED",
        severity: "low",
        lens: "cost",
        title: "Table is on provisioned capacity with no autoscaling",
        detail:
          "Provisioned capacity bills for the ceiling around the clock. For spiky or low-traffic tables, on-demand is usually cheaper and never throttles.",
        fix: "Switch to billing_mode = \"PAY_PER_REQUEST\", or attach aws_appautoscaling_target to the table.",
        line: r.line,
      });
    }
  }

  // --- compute and storage ------------------------------------------------

  if (type === "aws_ebs_volume" || type === "aws_ebs_snapshot") {
    if (bool(r, "encrypted") !== true) {
      add({
        id: "AWS_EBS_UNENCRYPTED",
        severity: "high",
        title: "EBS volume is not encrypted",
        detail:
          "An unencrypted volume leaves its data readable in every snapshot taken from it, and snapshots are the thing that gets shared across accounts by mistake.",
        fix: "Set encrypted = true. Enabling EBS encryption by default at the account level covers everything else.",
        line: r.line,
      });
    }
  }

  if (type === "aws_ebs_volume" && str(r, "type") === "gp2") {
    add({
      id: "AWS_EBS_GP2",
      severity: "low",
      lens: "cost",
      title: "Volume uses gp2 instead of gp3",
      detail:
        "gp3 costs about 20% less per GB than gp2, delivers a 3,000 IOPS baseline regardless of size, and lets you buy throughput separately. There is no workload where gp2 is the better default.",
      fix: 'Change type = "gp3". The switch is an online modification with no downtime.',
      line: r.attrs.type?.line,
    });
  }

  if (type === "aws_instance") {
    const instanceType = str(r, "instance_type");
    if (instanceType && OLD_GENERATION.test(instanceType)) {
      add({
        id: "AWS_EC2_OLD_GENERATION",
        severity: "medium",
        lens: "cost",
        title: `${instanceType} is a previous-generation instance type`,
        detail:
          "Current-generation equivalents are typically 10-20% cheaper for the same or better performance, and Graviton variants more than that. Old families are also first in line for capacity problems.",
        fix: `Move to the current generation (for example the m7i, c7i or r7i families, or Graviton m7g) and re-benchmark.`,
        line: r.attrs.instance_type?.line,
      });
    }

    if (bool(r, "associate_public_ip_address") === true) {
      add({
        id: "AWS_EC2_PUBLIC_IP",
        severity: "medium",
        title: "Instance gets a public IP address",
        detail:
          "A public IP puts the instance on the internet directly, where its security group is the only control. It also means egress traffic bypasses any NAT-based inspection.",
        fix: "Place the instance in a private subnet and reach it through SSM Session Manager or a load balancer.",
        line: r.attrs.associate_public_ip_address?.line,
      });
    }

    const metadata = child(r, "metadata_options");
    if (!metadata || str(metadata, "http_tokens") !== "required") {
      add({
        id: "AWS_EC2_IMDSV1",
        severity: "high",
        title: "Instance metadata service v1 is still allowed",
        detail:
          "IMDSv1 answers any process that can make an HTTP request, which is how a server-side request forgery bug turns into stolen role credentials. IMDSv2 requires a token that SSRF cannot obtain.",
        fix: 'Add metadata_options { http_tokens = "required", http_endpoint = "enabled" }.',
        line: r.line,
      });
    }

    for (const device of [
      ...children(r, "root_block_device"),
      ...children(r, "ebs_block_device"),
    ]) {
      if (bool(device, "encrypted") !== true) {
        add({
          id: "AWS_EC2_UNENCRYPTED_BLOCK_DEVICE",
          severity: "high",
          title: `${device.type} is not encrypted`,
          detail:
            "The root volume usually holds application logs, cached credentials and configuration, and it is not encrypted here.",
          fix: "Set encrypted = true on the block device.",
          line: device.line,
        });
      }
      if (str(device, "volume_type") === "gp2") {
        add({
          id: "AWS_EBS_GP2",
          severity: "low",
          lens: "cost",
          title: `${device.type} uses gp2 instead of gp3`,
          detail:
            "gp3 is roughly 20% cheaper per GB with a higher baseline IOPS floor.",
          fix: 'Set volume_type = "gp3".',
          line: device.line,
        });
      }
    }
  }

  if (type === "aws_efs_file_system" && bool(r, "encrypted") !== true) {
    add({
      id: "AWS_EFS_UNENCRYPTED",
      severity: "high",
      title: "EFS file system is not encrypted",
      detail:
        "EFS encryption at rest can only be set at creation. Changing it later means creating a new file system and copying the data.",
      fix: "Set encrypted = true and kms_key_id now, before this is applied.",
      line: r.line,
    });
  }

  // --- logging and keys ----------------------------------------------------

  if (type === "aws_cloudwatch_log_group" && r.attrs.retention_in_days === undefined) {
    add({
      id: "AWS_LOGS_NO_RETENTION",
      severity: "medium",
      lens: "cost",
      title: "Log group retains logs forever",
      detail:
        "With no retention_in_days, CloudWatch keeps every log line indefinitely and bills for the storage each month. This is one of the most common slow-growing line items on an AWS bill.",
      fix: "Set retention_in_days (30 for application logs, 365 or more for anything an auditor reads), and export to S3 if you need it cheaper for longer.",
      line: r.line,
    });
  }

  if (type === "aws_kms_key" && bool(r, "enable_key_rotation") !== true) {
    add({
      id: "AWS_KMS_NO_ROTATION",
      severity: "medium",
      title: "KMS key rotation is not enabled",
      detail:
        "Annual rotation is a single flag, costs nothing, and is checked by CIS, PCI DSS and SOC 2 alike. Without it, one key protects the data forever.",
      fix: "Set enable_key_rotation = true.",
      line: r.line,
    });
  }

  if (type === "aws_cloudtrail") {
    if (bool(r, "is_multi_region_trail") !== true) {
      add({
        id: "AWS_CLOUDTRAIL_SINGLE_REGION",
        severity: "high",
        title: "Trail only covers one region",
        detail:
          "Activity in every other region goes unrecorded, and unused regions are exactly where an attacker prefers to work.",
        fix: "Set is_multi_region_trail = true.",
        line: r.line,
      });
    }
    if (bool(r, "enable_log_file_validation") !== true) {
      add({
        id: "AWS_CLOUDTRAIL_NO_VALIDATION",
        severity: "medium",
        title: "Log file integrity validation is off",
        detail:
          "Without validation there is no way to prove that the audit log was not edited after the fact, which undermines the log's value in exactly the situation you need it.",
        fix: "Set enable_log_file_validation = true.",
        line: r.line,
      });
    }
  }

  // --- networking ----------------------------------------------------------

  if (type === "aws_lb_listener") {
    const protocol = str(r, "protocol");
    if (protocol === "HTTP") {
      const action = child(r, "default_action");
      const redirect = action ? child(action, "redirect") : undefined;
      const redirectsToHttps = redirect && str(redirect, "protocol") === "HTTPS";
      if (!redirectsToHttps) {
        add({
          id: "AWS_LB_PLAINTEXT_LISTENER",
          severity: "medium",
          title: "Load balancer listener serves plain HTTP",
          detail:
            "Traffic between clients and the load balancer is unencrypted, including session cookies and any credentials in request bodies.",
          fix: "Terminate TLS on a 443 listener, and make this listener a redirect to HTTPS.",
          line: r.line,
        });
      }
    }
    const policy = str(r, "ssl_policy");
    if (policy && /TLS-1-0|TLS-1-1|2015-05|2016-08/.test(policy)) {
      add({
        id: "AWS_LB_WEAK_TLS",
        severity: "medium",
        title: `SSL policy ${policy} permits TLS 1.0/1.1`,
        detail:
          "TLS below 1.2 is deprecated and fails PCI DSS. Browsers and most SDKs have not needed it for years.",
        fix: 'Use ssl_policy = "ELBSecurityPolicy-TLS13-1-2-2021-06".',
        line: r.attrs.ssl_policy?.line,
      });
    }
  }

  if ((type === "aws_lb" || type === "aws_alb") && !child(r, "access_logs")) {
    add({
      id: "AWS_LB_NO_ACCESS_LOGS",
      severity: "low",
      title: "Load balancer access logs are not configured",
      detail:
        "Access logs are the only record of who reached the application. Without them an incident investigation starts with no request history at all.",
      fix: "Add an access_logs block pointing at an S3 bucket, with enabled = true.",
      line: r.line,
    });
  }

  if (type === "aws_ecr_repository") {
    const scanning = child(r, "image_scanning_configuration");
    if (!scanning || bool(scanning, "scan_on_push") !== true) {
      add({
        id: "AWS_ECR_NO_SCAN",
        severity: "medium",
        title: "Images are not scanned on push",
        detail:
          "Nothing checks pushed images for known CVEs, so a vulnerable base image ships to production unnoticed.",
        fix: "Add image_scanning_configuration { scan_on_push = true }, or enable ECR enhanced scanning at the registry level.",
        line: r.line,
      });
    }
    if (str(r, "image_tag_mutability") !== "IMMUTABLE") {
      add({
        id: "AWS_ECR_MUTABLE_TAGS",
        severity: "low",
        title: "Image tags are mutable",
        detail:
          "A mutable tag means the image running in production can be replaced without any deployment happening, and rollbacks stop being reproducible.",
        fix: 'Set image_tag_mutability = "IMMUTABLE" and deploy by digest.',
        line: r.line,
      });
    }
  }

  if (type === "aws_sqs_queue" && r.attrs.kms_master_key_id === undefined) {
    add({
      id: "AWS_SQS_NO_CMK",
      severity: "low",
      title: "Queue uses the default encryption key",
      detail:
        "Messages are encrypted, but with a key you cannot audit or revoke. Queues frequently carry personal data in message bodies.",
      fix: "Set kms_master_key_id to a customer-managed key, or enable sqs_managed_sse_enabled explicitly.",
      line: r.line,
    });
  }

  if (
    (type === "aws_elasticsearch_domain" || type === "aws_opensearch_domain")
  ) {
    const rest = child(r, "encrypt_at_rest");
    if (!rest || bool(rest, "enabled") !== true) {
      add({
        id: "AWS_SEARCH_UNENCRYPTED",
        severity: "high",
        title: "Search domain is not encrypted at rest",
        detail:
          "Search indexes hold a denormalised copy of the data they index, which usually means the most sensitive fields in the easiest-to-read form.",
        fix: "Add encrypt_at_rest { enabled = true } and node_to_node_encryption { enabled = true }.",
        line: r.line,
      });
    }
  }

  // --- IAM -----------------------------------------------------------------

  if (
    type === "aws_iam_policy" ||
    type === "aws_iam_role_policy" ||
    type === "aws_iam_user_policy" ||
    type === "aws_iam_group_policy" ||
    type === "aws_iam_role"
  ) {
    const attrName =
      type === "aws_iam_role" ? "assume_role_policy" : "policy";
    const document = str(r, attrName);
    if (document) {
      try {
        const parsed = JSON.parse(document);
        const findings = analyzePolicyDocument(parsed, {
          resource: `${self}.${attrName}`,
          idPrefix: "TF_IAM",
        });
        for (const f of findings) {
          add({
            id: f.id,
            severity: f.severity,
            lens: f.lens,
            title: f.title,
            detail: f.detail,
            fix: f.fix,
            evidence: f.evidence,
            resource: f.resource,
            line: r.attrs[attrName]?.line,
          });
        }
      } catch {
        // Not JSON we can read: leave it alone rather than guess.
      }
    }
  }

  if (
    type === "aws_iam_role_policy_attachment" ||
    type === "aws_iam_user_policy_attachment" ||
    type === "aws_iam_group_policy_attachment"
  ) {
    const arn = str(r, "policy_arn") ?? r.attrs.policy_arn?.raw ?? "";
    if (/AdministratorAccess|PowerUserAccess|IAMFullAccess/.test(arn)) {
      const name = arn.split("/").pop() ?? arn;
      add({
        id: "AWS_IAM_ADMIN_ATTACHMENT",
        severity: arn.includes("AdministratorAccess") ? "critical" : "high",
        title: `AWS managed policy ${name} is attached`,
        detail:
          arn.includes("AdministratorAccess")
            ? "This is unrestricted access to the entire account. Attached to a role that any workload can assume, it makes every other control in this configuration cosmetic."
            : "This grants everything except IAM, which in practice still includes reading every bucket, database snapshot and secret in the account.",
        fix: "Replace it with a policy scoped to the services this identity uses. IAM Access Analyzer can generate one from the last 90 days of CloudTrail.",
        line: r.line,
      });
    }
  }

  // --- Kubernetes on AWS ----------------------------------------------------

  if (type === "aws_eks_cluster") {
    const vpc = child(r, "vpc_config");
    if (vpc && bool(vpc, "endpoint_public_access") !== false) {
      const cidrs = strList(vpc, "public_access_cidrs");
      if (!cidrs || openCidrs(cidrs).length > 0) {
        add({
          id: "AWS_EKS_PUBLIC_ENDPOINT",
          severity: "high",
          title: "EKS API server is reachable from the internet",
          detail:
            "The Kubernetes API endpoint is public with no CIDR restriction. Authentication still applies, but the control plane is exposed to credential stuffing and to every API-level CVE the moment one lands.",
          fix: "Set endpoint_public_access = false and endpoint_private_access = true, or restrict public_access_cidrs to your egress ranges.",
          line: vpc.line,
        });
      }
    }
    const logs = strList(r, "enabled_cluster_log_types") ?? [];
    if (!logs.includes("audit")) {
      add({
        id: "AWS_EKS_NO_AUDIT_LOG",
        severity: "medium",
        title: "EKS audit logging is not enabled",
        detail:
          "Without the audit log there is no record of what any workload or user asked the API server to do, which makes a cluster compromise effectively uninvestigable.",
        fix: 'Add "audit" (and "authenticator") to enabled_cluster_log_types.',
        line: r.line,
      });
    }
  }
};

// --- Azure -----------------------------------------------------------------

const scanAzure = (r: HclBlock, _ctx: Ctx, add: Add): void => {
  const type = r.labels[0] ?? "";

  if (type === "azurerm_storage_account") {
    if (
      bool(r, "allow_nested_items_to_be_public") === true ||
      bool(r, "allow_blob_public_access") === true
    ) {
      add({
        id: "AZURE_STORAGE_PUBLIC_BLOBS",
        severity: "critical",
        title: "Storage account allows public blob access",
        detail:
          "Any container in the account can be flipped to public, and anonymous callers can then read blobs directly over HTTPS with no credential at all.",
        fix: "Set allow_nested_items_to_be_public = false and serve content through SAS tokens or a CDN origin identity.",
        line: r.line,
      });
    }
    if (bool(r, "https_traffic_only_enabled") === false || bool(r, "enable_https_traffic_only") === false) {
      add({
        id: "AZURE_STORAGE_HTTP",
        severity: "high",
        title: "Storage account accepts plain HTTP",
        detail:
          "Requests, including the shared key or SAS token in the URL, can travel unencrypted.",
        fix: "Set https_traffic_only_enabled = true.",
        line: r.line,
      });
    }
    const tls = str(r, "min_tls_version");
    if (tls && tls !== "TLS1_2" && tls !== "TLS1_3") {
      add({
        id: "AZURE_STORAGE_WEAK_TLS",
        severity: "medium",
        title: `Storage account allows ${tls}`,
        detail:
          "TLS 1.0 and 1.1 are deprecated and will fail a PCI DSS assessment.",
        fix: 'Set min_tls_version = "TLS1_2".',
        line: r.attrs.min_tls_version?.line,
      });
    }
  }

  if (type === "azurerm_network_security_rule") {
    const direction = str(r, "direction") ?? "Inbound";
    const access = str(r, "access") ?? "Allow";
    const source = str(r, "source_address_prefix");
    const sources = strList(r, "source_address_prefixes") ?? [];
    const all = [source, ...sources].filter((s): s is string => !!s);
    const isOpen = all.some((s) => s === "*" || s === "Internet" || OPEN_CIDRS.has(s));

    if (direction === "Inbound" && access === "Allow" && isOpen) {
      const port = str(r, "destination_port_range") ?? "";
      const ports = port.split("-").map((p) => Number(p.trim()));
      const from = Number.isFinite(ports[0]) ? ports[0]! : 0;
      const to = Number.isFinite(ports[1]) ? ports[1]! : from;
      const exposed = port === "*" ? SENSITIVE_PORTS : sensitiveInRange(from, to);

      add({
        id: exposed.length > 0 ? "AZURE_NSG_SENSITIVE_PORT_OPEN" : "AZURE_NSG_OPEN",
        severity: exposed.length > 0 ? "critical" : "high",
        title:
          exposed.length > 0
            ? `${exposed[0]![1]} (${exposed[0]![0]}) is open to the internet`
            : "Inbound rule allows traffic from any source",
        detail:
          exposed.length > 0
            ? "Management and database ports reachable from the internet are found by mass scanners within minutes and are the most common initial access route into Azure subscriptions."
            : "This rule allows inbound traffic from any address. On a subnet or NIC that is not a public front end, that is wider than intended.",
        fix: "Set source_address_prefix to your own ranges, or use Azure Bastion and Private Endpoints instead of public exposure.",
        line: r.line,
        evidence: `direction = "${direction}"\nsource = ${JSON.stringify(all)}\ndestination_port_range = "${port}"`,
      });
    }
  }

  if (type === "azurerm_mssql_server" || type === "azurerm_postgresql_flexible_server" || type === "azurerm_mysql_flexible_server") {
    if (str(r, "public_network_access_enabled") === "true" || bool(r, "public_network_access_enabled") === true) {
      add({
        id: "AZURE_DB_PUBLIC",
        severity: "critical",
        title: "Database server accepts public network access",
        detail:
          "The server is reachable from outside your virtual network, leaving the firewall rules and the password as the only controls.",
        fix: "Set public_network_access_enabled = false and use a Private Endpoint.",
        line: r.line,
      });
    }
  }

  if (type === "azurerm_key_vault") {
    if (bool(r, "purge_protection_enabled") !== true) {
      add({
        id: "AZURE_KV_NO_PURGE_PROTECTION",
        severity: "medium",
        title: "Key vault has no purge protection",
        detail:
          "Without it, a deleted vault or key can be permanently purged inside the soft-delete window, which makes every secret and every encrypted disk it protects unrecoverable.",
        fix: "Set purge_protection_enabled = true and soft_delete_retention_days = 90.",
        line: r.line,
      });
    }
    if (bool(r, "public_network_access_enabled") === true) {
      add({
        id: "AZURE_KV_PUBLIC",
        severity: "high",
        title: "Key vault is reachable from public networks",
        detail:
          "The vault holding your certificates and secrets answers requests from the internet, so a leaked service principal is enough to read it.",
        fix: "Set public_network_access_enabled = false, add a Private Endpoint, and set network_acls default_action = \"Deny\".",
        line: r.line,
      });
    }
  }

  if (type === "azurerm_kubernetes_cluster") {
    if (bool(r, "role_based_access_control_enabled") === false) {
      add({
        id: "AZURE_AKS_NO_RBAC",
        severity: "critical",
        title: "AKS cluster has RBAC disabled",
        detail:
          "Every authenticated identity gets full cluster access. There is no way to separate a namespace owner from a cluster administrator.",
        fix: "Set role_based_access_control_enabled = true and integrate Azure AD for cluster authentication.",
        line: r.line,
      });
    }
    const api = child(r, "api_server_access_profile");
    if (!api && bool(r, "private_cluster_enabled") !== true) {
      add({
        id: "AZURE_AKS_PUBLIC_API",
        severity: "high",
        title: "AKS API server is public with no IP restriction",
        detail:
          "The Kubernetes control plane is reachable from anywhere, with no authorised IP range narrowing who can attempt to authenticate.",
        fix: "Set private_cluster_enabled = true, or add api_server_access_profile with authorized_ip_ranges.",
        line: r.line,
      });
    }
  }

  if (type === "azurerm_managed_disk" && r.attrs.disk_encryption_set_id === undefined) {
    add({
      id: "AZURE_DISK_PLATFORM_KEY",
      severity: "low",
      title: "Managed disk uses a platform-managed key",
      detail:
        "The disk is encrypted, but with a Microsoft-held key. For regulated data, auditors expect a key you can rotate and revoke.",
      fix: "Create an azurerm_disk_encryption_set and set disk_encryption_set_id.",
      line: r.line,
    });
  }
};

// --- GCP -------------------------------------------------------------------

const scanGcp = (r: HclBlock, _ctx: Ctx, add: Add): void => {
  const type = r.labels[0] ?? "";

  if (
    type === "google_storage_bucket_iam_member" ||
    type === "google_storage_bucket_iam_binding" ||
    type === "google_project_iam_member" ||
    type === "google_project_iam_binding"
  ) {
    const members = [
      str(r, "member"),
      ...(strList(r, "members") ?? []),
    ].filter((m): m is string => !!m);
    const public_ = members.filter(
      (m) => m === "allUsers" || m === "allAuthenticatedUsers",
    );

    if (public_.length > 0) {
      const isBucket = type.startsWith("google_storage_bucket");
      add({
        id: isBucket ? "GCP_BUCKET_PUBLIC" : "GCP_PROJECT_PUBLIC_IAM",
        severity: "critical",
        title: isBucket
          ? "Bucket is granted to the entire internet"
          : "Project role is granted to the entire internet",
        detail:
          public_.includes("allUsers")
            ? "allUsers means anonymous, unauthenticated callers. Anyone with the URL has this role."
            : "allAuthenticatedUsers means anyone with any Google account, including accounts created for the purpose thirty seconds ago.",
        fix: "Grant the role to a specific service account or group instead, and enable domain restricted sharing in the org policy so this cannot recur.",
        line: r.line,
        evidence: public_.join("\n"),
      });
    }

    const roles = [str(r, "role"), ...(strList(r, "roles") ?? [])].filter(
      (role): role is string => !!role,
    );
    const primitive = roles.filter((role) =>
      ["roles/owner", "roles/editor"].includes(role),
    );
    if (primitive.length > 0 && type.startsWith("google_project")) {
      add({
        id: "GCP_PRIMITIVE_ROLE",
        severity: "high",
        title: `Primitive role ${primitive[0]} granted at project level`,
        detail:
          "Owner and Editor are pre-IAM legacy roles that span every service in the project, including ones added later. Editor alone can create service account keys and impersonate other identities.",
        fix: "Replace it with predefined roles for the specific services the identity uses, e.g. roles/storage.objectViewer.",
        line: r.line,
      });
    }
  }

  if (type === "google_storage_bucket") {
    if (bool(r, "uniform_bucket_level_access") !== true) {
      add({
        id: "GCP_BUCKET_NO_UBLA",
        severity: "medium",
        title: "Uniform bucket-level access is not enabled",
        detail:
          "Legacy per-object ACLs stay active, so an object can be public even when the bucket IAM policy is not. This is the single most common reason a GCS audit finds surprises.",
        fix: "Set uniform_bucket_level_access = true.",
        line: r.line,
      });
    }
    if (!child(r, "versioning") && !child(r, "lifecycle_rule")) {
      add({
        id: "GCP_BUCKET_NO_LIFECYCLE",
        severity: "low",
        lens: "cost",
        title: "Bucket has no lifecycle rules",
        detail:
          "Objects stay in Standard storage indefinitely. Nearline and Coldline are a fraction of the price for data nobody reads after 30 days.",
        fix: "Add a lifecycle_rule that transitions objects to NEARLINE or COLDLINE by age.",
        line: r.line,
      });
    }
  }

  if (type === "google_compute_firewall") {
    const ranges = strList(r, "source_ranges") ?? [];
    const open = openCidrs(ranges);
    const direction = str(r, "direction") ?? "INGRESS";

    if (open.length > 0 && direction === "INGRESS" && !child(r, "deny")) {
      const allows = children(r, "allow");
      const ports = allows.flatMap((a) => strList(a, "ports") ?? []);
      const exposed = ports.flatMap((p) => {
        const [from, to] = p.split("-").map((n) => Number(n.trim()));
        return sensitiveInRange(from ?? 0, to ?? from ?? 0);
      });
      const allProtocols = allows.some((a) => str(a, "protocol") === "all");
      const noPorts = allows.length > 0 && ports.length === 0;

      add({
        id:
          exposed.length > 0 || allProtocols || noPorts
            ? "GCP_FIREWALL_SENSITIVE_OPEN"
            : "GCP_FIREWALL_OPEN",
        severity: exposed.length > 0 || allProtocols ? "critical" : "high",
        title: allProtocols
          ? "Firewall allows all protocols from the internet"
          : exposed.length > 0
            ? `${exposed[0]![1]} (${exposed[0]![0]}) is open to the internet`
            : "Firewall rule allows ingress from any address",
        detail:
          "GCP firewall rules apply by network tag or service account, so a rule this wide usually reaches more instances than whoever wrote it expected.",
        fix: "Narrow source_ranges to known CIDRs, and use Identity-Aware Proxy for administrative access instead of opening ports.",
        line: r.line,
        evidence: `source_ranges = ${JSON.stringify(open)}${ports.length ? `\nports = ${JSON.stringify(ports)}` : ""}`,
      });
    }
  }

  if (type === "google_sql_database_instance") {
    const settings = child(r, "settings");
    const ip = settings ? child(settings, "ip_configuration") : undefined;
    if (ip) {
      for (const network of children(ip, "authorized_networks")) {
        if (openCidrs([str(network, "value") ?? ""]).length > 0) {
          add({
            id: "GCP_SQL_PUBLIC",
            severity: "critical",
            title: "Cloud SQL instance is open to every address",
            detail:
              "An authorized network of 0.0.0.0/0 means the database endpoint accepts connections from anywhere on the internet.",
            fix: "Remove the 0.0.0.0/0 entry and use Private IP with the Cloud SQL Auth Proxy.",
            line: network.line,
          });
        }
      }
      if (bool(ip, "require_ssl") === false) {
        add({
          id: "GCP_SQL_NO_SSL",
          severity: "high",
          title: "Cloud SQL does not require SSL",
          detail:
            "Connections, including the credentials that open them, can be made in plaintext.",
          fix: "Set require_ssl = true (or ssl_mode = \"ENCRYPTED_ONLY\").",
          line: ip.line,
        });
      }
    }
    if (settings && bool(settings, "deletion_protection_enabled") !== true && bool(r, "deletion_protection") !== true) {
      add({
        id: "GCP_SQL_NO_DELETION_PROTECTION",
        severity: "medium",
        lens: "reliability",
        title: "Cloud SQL instance has no deletion protection",
        detail:
          "A change to an immutable setting will destroy and recreate the instance on the next apply, taking the data with it.",
        fix: "Set deletion_protection = true.",
        line: r.line,
      });
    }
  }

  if (type === "google_container_cluster") {
    if (bool(r, "enable_legacy_abac") === true) {
      add({
        id: "GCP_GKE_LEGACY_ABAC",
        severity: "critical",
        title: "GKE cluster has legacy ABAC enabled",
        detail:
          "Legacy ABAC grants broad permissions that bypass Kubernetes RBAC entirely, which means namespace-level restrictions do not hold.",
        fix: "Set enable_legacy_abac = false and rely on RBAC.",
        line: r.line,
      });
    }
    if (!child(r, "private_cluster_config")) {
      add({
        id: "GCP_GKE_PUBLIC_NODES",
        severity: "medium",
        title: "GKE cluster is not private",
        detail:
          "Nodes get public IPs and the control plane endpoint is public, so both the workloads and the API server are directly addressable from the internet.",
        fix: "Add private_cluster_config with enable_private_nodes = true, plus master_authorized_networks_config.",
        line: r.line,
      });
    }
  }

  if (type === "google_compute_instance") {
    for (const network of children(r, "network_interface")) {
      if (children(network, "access_config").length > 0) {
        add({
          id: "GCP_VM_PUBLIC_IP",
          severity: "medium",
          title: "Instance has an external IP address",
          detail:
            "An access_config block assigns a public IP, putting the VM on the internet with only firewall rules in front of it.",
          fix: "Remove the access_config block and use Cloud NAT for egress, IAP for administrative access.",
          line: network.line,
        });
      }
    }
    const shielded = child(r, "shielded_instance_config");
    if (!shielded || bool(shielded, "enable_secure_boot") !== true) {
      add({
        id: "GCP_VM_NO_SHIELDED",
        severity: "low",
        title: "Shielded VM secure boot is not enabled",
        detail:
          "Without secure boot and integrity monitoring there is no detection of a rootkit or bootloader tamper on this instance.",
        fix: "Add shielded_instance_config { enable_secure_boot = true, enable_vtpm = true, enable_integrity_monitoring = true }.",
        line: r.line,
      });
    }
    const machine = str(r, "machine_type");
    if (machine && /^(n1-|f1-|g1-)/.test(machine)) {
      add({
        id: "GCP_VM_OLD_MACHINE_TYPE",
        severity: "medium",
        lens: "cost",
        title: `${machine} is a first-generation machine type`,
        detail:
          "N2, N2D and T2D deliver noticeably more performance per dollar than N1, and the migration is a machine_type change plus a restart.",
        fix: "Move to an equivalent n2- or t2d- machine type and re-check the sizing while you are there.",
        line: r.attrs.machine_type?.line,
      });
    }
  }
};

// --- provider-agnostic ------------------------------------------------------

const scanSecrets = (r: HclBlock, ctx: Ctx, add: Add): void => {
  walkAttrs(r, (path, name, value, raw, line) => {
    if (typeof value !== "string") {
      // Even non-literals can leak a key that was pasted into an expression.
      if (AWS_ACCESS_KEY.test(raw)) {
        add({
          id: "TF_HARDCODED_AWS_KEY",
          severity: "critical",
          title: "An AWS access key ID appears in the configuration",
          detail:
            "Anything committed to version control is compromised the moment the repository is cloned, forked or made public, and rotating it is the only remedy.",
          fix: "Remove the key, rotate it in IAM immediately, and use an assumed role or a secrets manager reference instead.",
          line,
          evidence: `${path} = ${raw.slice(0, 80)}`,
        });
      }
      return;
    }

    if (AWS_ACCESS_KEY.test(value)) {
      add({
        id: "TF_HARDCODED_AWS_KEY",
        severity: "critical",
        title: "An AWS access key ID is hardcoded",
        detail:
          "This credential is in the configuration in plaintext, which means it is in git history, in every developer's checkout, and in the state file.",
        fix: "Rotate the key in IAM now, then switch to a role assumed by the provider block or to a secrets manager data source.",
        line,
        evidence: `${path} = "${value.slice(0, 8)}..."`,
      });
      return;
    }

    if (SECRET_ATTR.test(name) && !PLACEHOLDER.test(value) && value.length >= 6) {
      add({
        id: "TF_HARDCODED_SECRET",
        severity: "critical",
        title: `${name} is set to a literal value`,
        detail:
          "A secret written into the configuration ends up in version control and in the Terraform state file, which is rarely encrypted as carefully as the secret itself.",
        fix: "Move the value into AWS Secrets Manager, Azure Key Vault, GCP Secret Manager or Vault, and read it through a data source at apply time.",
        line,
        evidence: `${path} = "${value.slice(0, 3)}${"*".repeat(Math.min(value.length - 3, 12))}"`,
      });
    }
  });
};

const scanState = (blocks: HclBlock[], add: Add): void => {
  for (const terraform of blocks.filter((b) => b.type === "terraform")) {
    for (const backend of children(terraform, "backend")) {
      const kind = backend.labels[0];
      if (kind === "local") {
        add({
          id: "TF_LOCAL_BACKEND",
          severity: "medium",
          lens: "reliability",
          title: "State is stored locally",
          detail:
            "A local state file cannot be shared, cannot be locked, and is lost with the laptop. Two people applying at once will corrupt the infrastructure record.",
          fix: "Move to a remote backend (S3 with DynamoDB locking, Azure Storage, GCS, or Terraform Cloud).",
          resource: "terraform.backend.local",
          line: backend.line,
        });
      }
      if (kind === "s3" && bool(backend, "encrypt") !== true) {
        add({
          id: "TF_STATE_UNENCRYPTED",
          severity: "high",
          title: "S3 state backend does not set encrypt = true",
          detail:
            "The state file contains every value Terraform touched in plaintext, including database passwords and generated keys. It deserves at least as much protection as the resources it describes.",
          fix: "Set encrypt = true and kms_key_id on the backend, and enable versioning on the state bucket.",
          resource: "terraform.backend.s3",
          line: backend.line,
        });
      }
    }
  }
};

// --- entry point ------------------------------------------------------------

export const analyzeTerraform = (src: string): AnalysisResult => {
  const empty: AnalysisResult = {
    verdict: {
      ok: false,
      title: "Nothing to check",
      detail: "Paste a Terraform configuration to validate it.",
    },
    findings: [],
  };
  if (src.trim() === "") return empty;

  // Step 1: does it parse at all, and is it formatted the way fmt would write
  // it? Both answers are useful even when the rest of the analysis cannot run.
  const verdict = checkHclSyntax(src);
  const formatted = formatHcl(src);
  const formatFindings = lintHclFormat(src, formatted);
  const formattedDiffers = formatted !== src.replace(/\r\n/g, "\n");

  const withFormatting = (
    result: Omit<AnalysisResult, "formatted" | "formattedLabel" | "formattedNote">,
  ): AnalysisResult => ({
    ...result,
    formatted: formattedDiffers ? formatted : undefined,
    formattedLabel: "Formatted (terraform fmt style)",
    formattedNote:
      "Whitespace only: two-space indentation, aligned assignments, no tabs or trailing spaces. Comments, ordering and expressions are untouched.",
  });

  if (!verdict.ok) {
    return withFormatting({ verdict, findings: formatFindings });
  }

  let blocks: HclBlock[];
  try {
    blocks = parseHcl(src);
  } catch (err) {
    return withFormatting({
      verdict: {
        ok: false,
        title: "Could not read the configuration",
        detail:
          err instanceof Error
            ? err.message
            : "The file is structurally balanced but could not be read.",
      },
      findings: formatFindings,
    });
  }

  const resources = blocks.filter((b) => b.type === "resource");
  const byType = new Map<string, HclBlock[]>();
  for (const resource of resources) {
    const type = resource.labels[0] ?? "";
    byType.set(type, [...(byType.get(type) ?? []), resource]);
  }

  const ctx: Ctx = { resources, byType, src };
  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (const resource of resources) {
    const self = address(resource);
    const add: Add = (f) => {
      // A rule can legitimately fire twice on one resource (two block devices);
      // dedupe on rule + resource + line so the list stays readable.
      const key = `${f.id}|${f.resource ?? self}|${f.line ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      findings.push({
        id: f.id,
        severity: f.severity,
        lens: f.lens ?? "security",
        title: f.title,
        resource: f.resource ?? self,
        line: f.line,
        detail: f.detail,
        fix: f.fix,
        evidence: f.evidence,
      });
    };

    const provider = (resource.labels[0] ?? "").split("_")[0];
    if (provider === "aws") scanAws(resource, ctx, add);
    else if (provider === "azurerm" || provider === "azuread") scanAzure(resource, ctx, add);
    else if (provider === "google") scanGcp(resource, ctx, add);

    scanSecrets(resource, ctx, add);
  }

  const globalAdd: Add = (f) => {
    findings.push({
      id: f.id,
      severity: f.severity,
      lens: f.lens ?? "security",
      title: f.title,
      resource: f.resource ?? "terraform",
      line: f.line,
      detail: f.detail,
      fix: f.fix,
      evidence: f.evidence,
    });
  };
  scanState(blocks, globalAdd);

  const kinds = [...new Set(blocks.map((b) => b.type))].sort();
  const summary =
    resources.length > 0
      ? `${blocks.length} block${blocks.length === 1 ? "" : "s"} parsed, including ${resources.length} resource${resources.length === 1 ? "" : "s"}.`
      : `${blocks.length} block${blocks.length === 1 ? "" : "s"} parsed (${kinds.join(", ")}). No resources are declared here, so only the formatting checks apply.`;

  return withFormatting({
    verdict: {
      ...verdict,
      detail: `${summary} ${verdict.detail}`,
    },
    findings: [...formatFindings, ...findings],
  });
};
