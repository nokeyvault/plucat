// Three tools that finish the first AWS batch.
//
//   calculateDynamoCapacity - the arithmetic is easy and the two rules that
//                             ruin a table are not: a write costs a full WCU
//                             for EVERY global secondary index it touches, and
//                             a single partition tops out at 3000 RCU however
//                             much the table is provisioned.
//   validateResourceName    - the naming rules differ per service in ways that
//                             are only discoverable by being rejected, and an
//                             S3 bucket name containing a dot breaks TLS on
//                             the virtual-hosted URL rather than being refused.
//   analyzeAwsProfiles      - the `profile` prefix is required in config and
//                             forbidden in credentials, and an environment
//                             variable beats both silently.
//
// The profile analyzer reads a credentials file, so no secret value is ever
// put into a finding or the rendered panel. Name and length only, per the
// rule in README.md.

import { type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

// ---------------------------------------------------------------------------
// 1. DynamoDB capacity
// ---------------------------------------------------------------------------

/** A read capacity unit covers this much, for one strongly consistent read. */
const READ_UNIT_KB = 4;
/** A write capacity unit covers this much. */
const WRITE_UNIT_KB = 1;
/** The per-partition ceilings, which no amount of table capacity raises. */
const PARTITION_RCU = 3000;
const PARTITION_WCU = 1000;
/** The hard item size limit. */
const MAX_ITEM_KB = 400;

const readNumber = (src: string, keys: string[]): number | null => {
  for (const key of keys) {
    const re = new RegExp(`^\\s*${key}\\s*[:=]\\s*([\\d.]+)`, "im");
    const m = re.exec(src);
    if (m !== null && Number.isFinite(Number(m[1]))) return Number(m[1]);
  }
  return null;
};

export const calculateDynamoCapacity = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      "Describe the table, one setting per line: item size: 6, reads per second: 100, writes per second: 50, indexes: 2.",
    );
  }

  const itemKb = readNumber(src, ["item size", "item size kb", "average item size"]);
  const reads = readNumber(src, ["reads per second", "reads", "rps"]);
  const writes = readNumber(src, ["writes per second", "writes", "wps"]);
  const indexes = readNumber(src, ["indexes", "gsis", "global secondary indexes"]) ?? 0;
  const strong = /strong/i.test(src);
  const transactional = /transaction/i.test(src);

  if (itemKb === null) {
    return {
      verdict: {
        ok: false,
        title: "No item size given",
        detail:
          "Capacity is charged per unit of item size, so the size is the one number this cannot be worked out without. Write it as `item size: 6`, in kilobytes.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  // Reads round UP to a whole 4 KB unit; eventually consistent reads cost half
  // a unit, so the same size can cost 0.5, 1 or 2 depending on the mode.
  const readUnitsPerItem = Math.ceil(itemKb / READ_UNIT_KB);
  const readCost = transactional
    ? readUnitsPerItem * 2
    : strong
      ? readUnitsPerItem
      : readUnitsPerItem / 2;
  const writeUnitsPerItem = Math.ceil(itemKb / WRITE_UNIT_KB);
  const writeCost = transactional ? writeUnitsPerItem * 2 : writeUnitsPerItem;

  rows.push(`Item size            ${itemKb} KB`);
  rows.push(
    `Read mode            ${
      transactional ? "transactional" : strong ? "strongly consistent" : "eventually consistent"
    }`,
  );
  rows.push(`RCU per read         ${readCost}`);
  rows.push(`WCU per write        ${writeCost} to the table`);
  if (indexes > 0) {
    rows.push(`WCU per write, total ${writeCost * (indexes + 1)} across the table and ${indexes} index(es)`);
  }

  const totalRcu = reads === null ? null : Math.ceil(readCost * reads);
  const totalWcu = writes === null ? null : Math.ceil(writeCost * writes * (indexes + 1));
  if (totalRcu !== null) rows.push(`Provisioned RCU      ${totalRcu} for ${reads} reads per second`);
  if (totalWcu !== null) rows.push(`Provisioned WCU      ${totalWcu} for ${writes} writes per second`);

  if (itemKb > MAX_ITEM_KB) {
    add({
      id: "AWS_DDB_ITEM_OVER_MAXIMUM",
      severity: "critical",
      lens: "validity",
      title: `${itemKb} KB is over the 400 KB item limit`,
      resource: "the table",
      detail:
        "DynamoDB rejects the write outright. The limit counts the attribute names as well as the values, so it arrives sooner than the payload size suggests.",
      fix: "Store the body in S3 and keep a pointer in the item, which is the documented pattern for this.",
    });
  }

  // The rounding trap: 4.1 KB costs the same as 8 KB to read.
  const readWaste = readUnitsPerItem * READ_UNIT_KB - itemKb;
  if (readWaste > 0 && itemKb > READ_UNIT_KB) {
    add({
      id: "AWS_DDB_READ_ROUNDING",
      severity: "info",
      lens: "cost",
      title: `${itemKb} KB is charged as ${readUnitsPerItem * READ_UNIT_KB} KB on every read`,
      resource: "the table",
      detail: `Reads round up to a whole ${READ_UNIT_KB} KB unit, so ${readWaste} KB of every read is paid for and unused. Shaving an item just under a boundary is one of the few DynamoDB optimisations that is purely arithmetic.`,
      fix: "Shorten attribute names, which count toward the item size, or split rarely-read attributes into a separate item.",
    });
  }

  if (!strong && !transactional) {
    add({
      id: "AWS_DDB_EVENTUAL_IS_HALF_PRICE",
      severity: "info",
      lens: "cost",
      title: "Eventually consistent reads cost half as much, and are the default",
      resource: "the table",
      detail:
        "GetItem, Query and Scan are all eventually consistent unless ConsistentRead is set, so a table full of strongly consistent reads is usually a deliberate choice somebody made and then forgot. Consistency normally arrives within a second.",
      fix: "Leave ConsistentRead off unless a read-after-write guarantee is genuinely needed. Note that a global secondary index cannot be read strongly consistently at all.",
    });
  }

  if (indexes > 0) {
    add({
      id: "AWS_DDB_GSI_MULTIPLIES_WRITES",
      severity: "high",
      lens: "cost",
      title: `Each write costs ${writeCost * (indexes + 1)} WCU, not ${writeCost}`,
      resource: "the table",
      detail: `A write is charged once for the table and once for every global secondary index whose keys or projected attributes it touches. With ${indexes} index${indexes === 1 ? "" : "es"} the write cost is multiplied, and this is the usual reason a table's bill is several times what the write rate suggests.`,
      fix: "Project only the attributes each index needs, and drop indexes that exist for a query nobody runs. An index that projects ALL is charged on every write to the item.",
    });
    add({
      id: "AWS_DDB_GSI_THROTTLE_BACK_PRESSURE",
      severity: "medium",
      lens: "reliability",
      title: "A throttled index throttles writes to the table",
      resource: "the table",
      detail:
        "If a global secondary index runs out of write capacity, the back pressure reaches the base table and writes start failing there, even though the table's own capacity is untouched. The error names the table, not the index.",
      fix: "Provision the indexes at least as generously as the table, or use on-demand, where this cannot happen.",
    });
  }

  if (totalRcu !== null && totalRcu > PARTITION_RCU) {
    add({
      id: "AWS_DDB_PARTITION_READ_CEILING",
      severity: "high",
      lens: "reliability",
      title: `${totalRcu} RCU is above the ${PARTITION_RCU} RCU a single partition can serve`,
      resource: "the table",
      detail: `Table capacity is spread across partitions by partition key. If the traffic concentrates on one key it throttles at ${PARTITION_RCU} RCU regardless of how much the table has, and the error is a plain ProvisionedThroughputExceededException that says nothing about partitions.`,
      fix: "Check that the partition key spreads the load. If one key is genuinely hot, add a random suffix and fan the reads out, or put a cache in front of it.",
    });
  }

  if (totalWcu !== null && totalWcu > PARTITION_WCU) {
    add({
      id: "AWS_DDB_PARTITION_WRITE_CEILING",
      severity: "high",
      lens: "reliability",
      title: `${totalWcu} WCU is above the ${PARTITION_WCU} WCU a single partition can take`,
      resource: "the table",
      detail: `The same ceiling applies to writes, and a monotonically increasing partition key such as a timestamp sends every write to the same partition by construction.`,
      fix: "Avoid a sequential partition key. A key that includes a shard number, or a natural high-cardinality identifier, spreads the writes.",
    });
  }

  if (transactional) {
    add({
      id: "AWS_DDB_TRANSACTIONS_COST_DOUBLE",
      severity: "info",
      lens: "cost",
      title: "A transactional read or write costs twice a normal one",
      resource: "the table",
      detail:
        "The two-phase protocol needs a prepare and a commit. A transaction is also limited to 100 items or 4 MB, and it fails whole rather than partially.",
      fix: "Use a transaction where the atomicity is required and a conditional write where it is not. A ConditionExpression on a single item costs nothing extra.",
    });
  }

  if (/scan/i.test(src)) {
    add({
      id: "AWS_DDB_SCAN_READS_EVERYTHING",
      severity: "high",
      lens: "cost",
      title: "A filter on a Scan does not reduce what is read",
      resource: "the table",
      detail:
        "DynamoDB reads the whole table, charges for every item read, and then applies the FilterExpression before returning. A Scan that returns three items can consume the capacity of the entire table.",
      fix: "Design a key or an index that supports a Query. A Scan is a table design problem rather than a query problem.",
    });
  }

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title:
        totalRcu === null && totalWcu === null
          ? `${readCost} RCU per read, ${writeCost * (indexes + 1)} WCU per write`
          : `${totalRcu ?? 0} RCU and ${totalWcu ?? 0} WCU`,
      detail:
        "Capacity units only. Nothing here uses a price, because prices change per region and go stale in a page like this.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Capacity",
  };
};

// ---------------------------------------------------------------------------
// 2. Resource names
// ---------------------------------------------------------------------------

interface NameRule {
  label: string;
  min: number;
  max: number;
  check: (name: string) => { id: string; title: string; detail: string; fix: string }[];
}

const s3Checks = (name: string) => {
  const out: { id: string; title: string; detail: string; fix: string }[] = [];
  if (/[A-Z]/.test(name)) {
    out.push({
      id: "AWS_NAME_S3_UPPERCASE",
      title: "S3 bucket names cannot contain uppercase letters",
      detail:
        "Bucket names are part of a DNS name, and DNS is case insensitive. This was allowed in us-east-1 before 2018 and is not allowed anywhere now.",
      fix: `Use ${name.toLowerCase()}.`,
    });
  }
  if (name.includes("_")) {
    out.push({
      id: "AWS_NAME_S3_UNDERSCORE",
      title: "S3 bucket names cannot contain underscores",
      detail: "An underscore is not a legal DNS character.",
      fix: `Use ${name.replace(/_/g, "-")}.`,
    });
  }
  if (name.includes(".")) {
    out.push({
      id: "AWS_NAME_S3_DOT_BREAKS_TLS",
      title: "A dot in a bucket name breaks TLS on the virtual-hosted URL",
      detail:
        "The wildcard certificate for *.s3.amazonaws.com covers one label, so bucket.name.s3.amazonaws.com fails validation and every SDK falls back to the path style or errors. Transfer Acceleration and static website hosting behind CloudFront are also affected.",
      fix: `Use ${name.replace(/\./g, "-")}. Dots are still legal, which is why this is discovered at runtime rather than at creation.`,
    });
  }
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name)) {
    out.push({
      id: "AWS_NAME_S3_LOOKS_LIKE_AN_IP",
      title: "A bucket name cannot be formatted as an IP address",
      detail: "S3 refuses it, because the name has to be unambiguous in a URL.",
      fix: "Add a word to the name.",
    });
  }
  if (name.startsWith("-") || name.endsWith("-")) {
    out.push({
      id: "AWS_NAME_S3_EDGE_HYPHEN",
      title: "A bucket name cannot start or end with a hyphen",
      detail: "Nor with a dot. Both are rejected at creation.",
      fix: "Trim the hyphen.",
    });
  }
  if (name.startsWith("xn--") || name.startsWith("sthree-")) {
    out.push({
      id: "AWS_NAME_S3_RESERVED_PREFIX",
      title: `${name.startsWith("xn--") ? "xn--" : "sthree-"} is a reserved prefix`,
      detail: "S3 reserves several prefixes for its own use and rejects the name.",
      fix: "Choose a different prefix.",
    });
  }
  if (name.endsWith("-s3alias") || name.endsWith("--ol-s3")) {
    out.push({
      id: "AWS_NAME_S3_RESERVED_SUFFIX",
      title: "That suffix is reserved for access points",
      detail: "S3 rejects a bucket name ending in -s3alias or --ol-s3.",
      fix: "Choose a different suffix.",
    });
  }
  if (!/^[a-z0-9.\-]+$/.test(name)) {
    out.push({
      id: "AWS_NAME_S3_ILLEGAL_CHARACTER",
      title: "Only lowercase letters, numbers, hyphens and dots are allowed",
      detail: "Anything else is rejected at creation.",
      fix: "Remove the other characters.",
    });
  }
  return out;
};

const RULES: Record<string, NameRule> = {
  s3: {
    label: "an S3 bucket",
    min: 3,
    max: 63,
    check: s3Checks,
  },
  lambda: {
    label: "a Lambda function",
    min: 1,
    max: 64,
    check: (name) =>
      /^[a-zA-Z0-9\-_]+$/.test(name)
        ? []
        : [
            {
              id: "AWS_NAME_LAMBDA_ILLEGAL_CHARACTER",
              title: "Only letters, numbers, hyphens and underscores are allowed",
              detail:
                "The 64 character limit is on the name alone. A qualified ARN with an alias is longer and is not what is measured.",
              fix: "Remove the other characters.",
            },
          ],
  },
  dynamodb: {
    label: "a DynamoDB table",
    min: 3,
    max: 255,
    check: (name) =>
      /^[a-zA-Z0-9_.\-]+$/.test(name)
        ? []
        : [
            {
              id: "AWS_NAME_DDB_ILLEGAL_CHARACTER",
              title: "Only letters, numbers, underscores, hyphens and dots are allowed",
              detail: "Table names are case sensitive, unlike almost everything else here.",
              fix: "Remove the other characters.",
            },
          ],
  },
  iam: {
    label: "an IAM role or user",
    min: 1,
    max: 64,
    check: (name) => {
      const out: { id: string; title: string; detail: string; fix: string }[] = [];
      if (!/^[\w+=,.@\-]+$/.test(name)) {
        out.push({
          id: "AWS_NAME_IAM_ILLEGAL_CHARACTER",
          title: "Only letters, numbers and +=,.@-_ are allowed",
          detail: "A path is a separate field and is not part of the name.",
          fix: "Remove the other characters.",
        });
      }
      if (name.includes("/")) {
        out.push({
          id: "AWS_NAME_IAM_PATH_IN_NAME",
          title: "A slash belongs in the path, not the name",
          detail:
            "IAM roles have a Path field, and the ARN is built from the path and the name. Putting a slash in the name is rejected, and the error mentions neither field.",
          fix: 'Set Path to "/team/" and the name to the last segment.',
        });
      }
      return out;
    },
  },
  ecr: {
    label: "an ECR repository",
    min: 2,
    max: 256,
    check: (name) =>
      /^[a-z0-9]+(?:[._\-/][a-z0-9]+)*$/.test(name)
        ? []
        : [
            {
              id: "AWS_NAME_ECR_ILLEGAL",
              title: "Lowercase only, with single separators between segments",
              detail:
                "ECR follows the Docker repository naming rules, so uppercase is rejected and separators cannot repeat or sit at either end.",
              fix: `Try ${name.toLowerCase().replace(/[^a-z0-9._\-/]/g, "-")}.`,
            },
          ],
  },
  sqs: {
    label: "an SQS queue",
    min: 1,
    max: 80,
    check: (name) => {
      const out: { id: string; title: string; detail: string; fix: string }[] = [];
      const base = name.endsWith(".fifo") ? name.slice(0, -5) : name;
      if (!/^[a-zA-Z0-9_\-]+$/.test(base)) {
        out.push({
          id: "AWS_NAME_SQS_ILLEGAL_CHARACTER",
          title: "Only letters, numbers, hyphens and underscores are allowed",
          detail: "The one exception is the .fifo suffix on a FIFO queue.",
          fix: "Remove the other characters.",
        });
      }
      return out;
    },
  },
  cloudformation: {
    label: "a CloudFormation stack",
    min: 1,
    max: 128,
    check: (name) =>
      /^[a-zA-Z][a-zA-Z0-9\-]*$/.test(name)
        ? []
        : [
            {
              id: "AWS_NAME_CFN_ILLEGAL",
              title: "Must start with a letter and contain only letters, numbers and hyphens",
              detail: "No underscores, which is the usual surprise.",
              fix: "Start with a letter and replace underscores with hyphens.",
            },
          ],
  },
};

export const validateResourceName = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "validate",
      `Write one name per line as type: name. Supported types: ${Object.keys(RULES).join(", ")}.`,
    );
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];
  let checked = 0;

  for (const [i, raw] of src.split("\n").entries()) {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) continue;
    const m = /^([a-z0-9]+)\s*[:=]?\s+(.+)$/i.exec(text) ?? /^([a-z0-9]+)\s*:\s*(.+)$/i.exec(text);
    const type = m === null ? null : m[1].toLowerCase();
    const name = m === null ? null : m[2].trim();

    if (type === null || RULES[type] === undefined) {
      add({
        id: "AWS_NAME_UNKNOWN_TYPE",
        severity: "info",
        lens: "validity",
        title: `Cannot tell what kind of resource "${text}" names`,
        resource: text,
        line: i + 1,
        detail: `Each line needs a type. The rules differ enough per service that guessing would be worse than asking.`,
        fix: `Write it as one of: ${Object.keys(RULES)
          .map((t) => `${t}: ${text}`)
          .slice(0, 3)
          .join(", ")}, and so on.`,
      });
      continue;
    }

    const rule = RULES[type];
    checked += 1;
    const problems = rule.check(name as string);
    const len = (name as string).length;

    if (len < rule.min || len > rule.max) {
      add({
        id: "AWS_NAME_LENGTH",
        severity: "high",
        lens: "validity",
        title: `${len} characters is outside the ${rule.min} to ${rule.max} allowed for ${rule.label}`,
        resource: name as string,
        line: i + 1,
        detail: "The API rejects it at creation.",
        fix: `Use between ${rule.min} and ${rule.max} characters.`,
      });
    }

    for (const p of problems) {
      add({
        // A dot in a bucket name is legal and still a mistake, so it is the one
        // problem here that is not a validity failure.
        id: p.id,
        severity: p.id === "AWS_NAME_S3_DOT_BREAKS_TLS" ? "medium" : "high",
        lens: p.id === "AWS_NAME_S3_DOT_BREAKS_TLS" ? "reliability" : "validity",
        title: p.title,
        resource: name as string,
        line: i + 1,
        detail: p.detail,
        fix: p.fix,
      });
    }

    const clean = problems.length === 0 && len >= rule.min && len <= rule.max;
    rows.push(`${clean ? "ok" : "no"}  ${type}: ${name} (${len} chars)`);

    if (type === "s3" && clean) {
      add({
        id: "AWS_NAME_S3_GLOBAL_NAMESPACE",
        severity: "info",
        lens: "validity",
        title: "S3 bucket names are global across every AWS account",
        resource: name as string,
        line: i + 1,
        detail:
          "A valid name can still fail with BucketAlreadyExists because somebody else in another account has it. That is also why a predictable name based on your company alone is worth avoiding.",
        fix: "Include the account id or a random suffix. Nothing in this page checks availability, which needs a call to AWS.",
      });
    }
  }

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title: `${checked} name${checked === 1 ? "" : "s"} checked`,
      detail:
        "Format only. Whether a name is already taken needs a call to AWS, which this page does not make.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Names",
  };
};

// ---------------------------------------------------------------------------
// 3. AWS CLI profiles
// ---------------------------------------------------------------------------

interface Section {
  header: string;
  keys: Record<string, string>;
  line: number;
}

const parseIni = (src: string): Section[] => {
  const out: Section[] = [];
  let current: Section | null = null;
  for (const [i, raw] of src.split("\n").entries()) {
    const text = raw.trim();
    if (text === "" || text.startsWith("#") || text.startsWith(";")) continue;
    const header = /^\[(.+)\]$/.exec(text);
    if (header !== null) {
      current = { header: header[1].trim(), keys: {}, line: i + 1 };
      out.push(current);
      continue;
    }
    const kv = /^([^=]+)=(.*)$/.exec(text);
    if (kv !== null && current !== null) {
      current.keys[kv[1].trim().toLowerCase()] = kv[2].trim();
    }
  }
  return out;
};

/** Keys whose value must never reach a finding or the rendered panel. */
const SECRET_KEYS = new Set(["aws_secret_access_key", "aws_session_token", "password"]);

export const analyzeAwsProfiles = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "analyze",
      "Paste ~/.aws/config, ~/.aws/credentials, or both. Secret values are never shown or exported.",
    );
  }

  const sections = parseIni(src);
  if (sections.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No sections found",
        detail:
          "Expected an ini file with [default] or [profile name] headers. Both AWS CLI files use this format.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const rows: string[] = [];

  // Which file is this? A section carrying a secret key is the credentials
  // file, and the prefix rule is opposite in the two.
  const looksLikeCredentials = sections.some((s) =>
    Object.keys(s.keys).some((k) => SECRET_KEYS.has(k)),
  );

  const names = new Set<string>();

  for (const s of sections) {
    const isSsoSession = s.header.startsWith("sso-session ");
    const isServices = s.header.startsWith("services ");
    const prefixed = s.header.startsWith("profile ");
    const name = prefixed ? s.header.slice(8).trim() : s.header;

    const shown = Object.entries(s.keys)
      .map(([k, v]) => (SECRET_KEYS.has(k) ? `${k} = (${v.length} chars, not shown)` : `${k} = ${v}`))
      .join("\n  ");
    rows.push(`[${s.header}]\n  ${shown}`);

    if (isSsoSession || isServices) continue;

    if (names.has(name)) {
      add({
        id: "AWS_PROFILE_DUPLICATE",
        severity: "high",
        lens: "validity",
        title: `${name} is defined twice`,
        resource: name,
        line: s.line,
        detail:
          "The AWS CLI takes the last one and says nothing, so an edit to the first has no effect and no error.",
        fix: "Merge the two sections.",
      });
    }
    names.add(name);

    // The prefix rule, which is opposite between the two files.
    if (looksLikeCredentials && prefixed) {
      add({
        id: "AWS_PROFILE_PREFIX_IN_CREDENTIALS",
        severity: "high",
        lens: "validity",
        title: `[${s.header}] should be [${name}] in the credentials file`,
        resource: name,
        line: s.line,
        detail:
          "The credentials file takes a bare profile name and the config file requires the profile prefix. With the prefix here, the CLI looks for a profile literally called \"profile name\" and reports the real one as not found.",
        fix: `Change the header to [${name}].`,
      });
    }
    if (!looksLikeCredentials && !prefixed && name !== "default") {
      add({
        id: "AWS_PROFILE_MISSING_PREFIX_IN_CONFIG",
        severity: "high",
        lens: "validity",
        title: `[${name}] should be [profile ${name}] in the config file`,
        resource: name,
        line: s.line,
        detail:
          "Every section in the config file except [default] needs the prefix. Without it the profile is not found, and the error suggests the profile does not exist rather than that its header is wrong.",
        fix: `Change the header to [profile ${name}].`,
      });
    }

    const k = s.keys;
    if (k.source_profile !== undefined && k.credential_source !== undefined) {
      add({
        id: "AWS_PROFILE_TWO_CREDENTIAL_SOURCES",
        severity: "high",
        lens: "validity",
        title: "source_profile and credential_source cannot both be set",
        resource: name,
        line: s.line,
        detail:
          "They are two answers to the same question: where the credentials for the assume-role call come from. The CLI errors rather than choosing.",
        fix: "Keep source_profile for another profile's credentials, or credential_source for the environment or an instance role.",
      });
    }

    if (k.role_arn !== undefined && k.source_profile === undefined && k.credential_source === undefined) {
      add({
        id: "AWS_PROFILE_ROLE_WITHOUT_SOURCE",
        severity: "high",
        lens: "validity",
        title: "role_arn with nothing to assume it from",
        resource: name,
        line: s.line,
        detail:
          "Assuming a role needs a starting credential. Without source_profile or credential_source the CLI has nothing to sign the AssumeRole call with.",
        fix: "Add source_profile = default, or credential_source = Ec2InstanceMetadata on an instance.",
      });
    }

    if (k.source_profile !== undefined && k.source_profile === name) {
      add({
        id: "AWS_PROFILE_SELF_REFERENCE",
        severity: "high",
        lens: "validity",
        title: `${name} uses itself as its source profile`,
        resource: name,
        line: s.line,
        detail: "The CLI follows the chain and finds a loop.",
        fix: "Point source_profile at the profile holding the long-lived or SSO credentials.",
      });
    }

    if (k.role_arn !== undefined && k.mfa_serial === undefined) {
      add({
        id: "AWS_PROFILE_NO_MFA_ON_ROLE",
        severity: "info",
        lens: "security",
        title: "No mfa_serial on a role profile",
        resource: name,
        line: s.line,
        detail:
          "If the role's trust policy requires MFA, the CLI can prompt for the code and cache the session, but only if it knows the device ARN.",
        fix: "Add mfa_serial with the device ARN. It is only useful if the trust policy asks for it.",
      });
    }

    if (k.region === undefined && !looksLikeCredentials && k.sso_session === undefined) {
      add({
        id: "AWS_PROFILE_NO_REGION",
        severity: "medium",
        lens: "reliability",
        title: `${name} has no region`,
        resource: name,
        line: s.line,
        detail:
          "The CLI falls back to AWS_REGION, then AWS_DEFAULT_REGION, then errors. A command that worked in one shell and not another is usually this.",
        fix: "Add region to the profile so it does not depend on the environment.",
      });
    }

    if (k.aws_access_key_id !== undefined && k.aws_secret_access_key !== undefined) {
      const keyId = k.aws_access_key_id;
      if (keyId.startsWith("AKIA")) {
        add({
          id: "AWS_PROFILE_LONG_LIVED_KEY",
          severity: "medium",
          lens: "security",
          title: `${name} holds a permanent access key on disk`,
          resource: name,
          line: s.line,
          detail:
            "An AKIA key never expires, and ~/.aws/credentials is a plain text file that backup tools, editors and container mounts all copy. The secret is not shown here and is not in the export.",
          fix: "Use aws sso login, or a role profile with source_profile, so nothing permanent is written to disk.",
        });
      }
    }
  }

  add({
    id: "AWS_PROFILE_ENVIRONMENT_WINS",
    severity: "info",
    lens: "reliability",
    title: "AWS_PROFILE and AWS_ACCESS_KEY_ID in the environment beat all of this",
    resource: "the files",
    detail:
      "The CLI checks command line options, then environment variables, then these files. A stale AWS_ACCESS_KEY_ID exported in a shell profile years ago silently overrides every profile here and points every command at the wrong account.",
    fix: "Run env | grep AWS_ when a profile appears to be ignored. aws sts get-caller-identity says which principal is actually in use.",
  });

  return {
    verdict: {
      ok: findings.filter((f) => f.severity === "high" || f.severity === "critical").length === 0,
      title: `${names.size} profile${names.size === 1 ? "" : "s"} read`,
      detail: `Read as ${
        looksLikeCredentials ? "a credentials file" : "a config file"
      }, because ${looksLikeCredentials ? "a section holds a secret key" : "no section holds one"}. Secret values are reported by length only.`,
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Profiles",
  };
};
