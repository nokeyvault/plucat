// A ksqlDB statement builder, and the six rules that decide whether it runs.
//
// ## Why this is a builder rather than a linter
//
// ksqlDB's SQL looks like SQL and is not, and almost every mistake is a rule
// that has no equivalent in a database. The useful thing is therefore not to
// check a statement somebody wrote, it is to produce one that already obeys
// the rules, with the rule stated beside the choice that triggers it.
//
// The six that actually bite:
//
//   1. **`EMIT CHANGES` makes it a push query, and its absence makes it a
//      pull query.** A push query never completes: it streams for as long as
//      the client stays connected. A pull query returns rows and finishes. A
//      `CREATE ... AS SELECT` is always a push query, and running one from a
//      CLI expecting it to end is the commonest first surprise.
//   2. **A pull query can only read a materialised table**, by key, and cannot
//      read a stream at all. There is no way to make a stream answer one.
//   3. **A join needs co-partitioned inputs**: the same key and the same
//      partition count on both sides. ksqlDB does not check the partition count
//      for you and produces missing rows rather than an error when it is wrong.
//   4. **A stream-stream join must have a `WITHIN` clause.** There is no
//      unbounded stream-stream join, because it would need unbounded state.
//   5. **`PARTITION BY` changes the key and therefore causes a repartition**,
//      which is a whole extra topic and a round trip through the broker.
//   6. **`KEY_FORMAT` and `VALUE_FORMAT` are separate**, and the key format
//      defaults to `KAFKA`, which is not what somebody who set
//      `VALUE_FORMAT='AVRO'` usually expects.

import type { Finding } from "./findings";
import { readBool, readNumber, readText } from "./spec-form";

// ---------------------------------------------------------------------------
// The spec
// ---------------------------------------------------------------------------

export type SourceKind = "STREAM" | "TABLE";
export type QueryShape = "create" | "select";
export type JoinKind = "none" | "INNER" | "LEFT" | "FULL";
export type WindowKind = "none" | "TUMBLING" | "HOPPING" | "SESSION";

export interface KsqlSpec {
  shape: QueryShape;
  /** What is being created, for the `create` shape. */
  targetKind: SourceKind;
  targetName: string;
  /** The left-hand input. */
  sourceKind: SourceKind;
  sourceName: string;
  sourceAlias: string;
  columns: string;
  where: string;

  joinKind: JoinKind;
  joinKind2: SourceKind;
  joinName: string;
  joinAlias: string;
  joinOn: string;
  /** `WITHIN` for a stream-stream join. */
  withinBefore: string;
  withinAfter: string;

  groupBy: string;
  havingClause: string;
  windowKind: WindowKind;
  windowSize: string;
  windowAdvance: string;
  windowGrace: string;

  partitionBy: string;
  emitChanges: boolean;
  emitFinal: boolean;

  valueFormat: string;
  keyFormat: string;
  partitions: number;
  replicas: number;
  timestampColumn: string;
}

export const DEFAULT_KSQL_SPEC: KsqlSpec = {
  shape: "create",
  targetKind: "TABLE",
  targetName: "orders_per_customer",
  sourceKind: "STREAM",
  sourceName: "orders",
  sourceAlias: "o",
  columns: "customer_id, COUNT(*) AS order_count",
  where: "",
  joinKind: "none",
  joinKind2: "TABLE",
  joinName: "customers",
  joinAlias: "c",
  joinOn: "o.customer_id = c.id",
  withinBefore: "1 HOURS",
  withinAfter: "1 HOURS",
  groupBy: "customer_id",
  havingClause: "",
  windowKind: "none",
  windowSize: "1 HOURS",
  windowAdvance: "10 MINUTES",
  windowGrace: "10 MINUTES",
  partitionBy: "",
  emitChanges: true,
  emitFinal: false,
  valueFormat: "AVRO",
  keyFormat: "KAFKA",
  partitions: 6,
  replicas: 3,
  timestampColumn: "",
};

export const readKsqlSpec = (data: FormData): KsqlSpec => ({
  shape: readText(data, "shape", "create") as QueryShape,
  targetKind: readText(data, "targetKind", "TABLE") as SourceKind,
  targetName: readText(data, "targetName"),
  sourceKind: readText(data, "sourceKind", "STREAM") as SourceKind,
  sourceName: readText(data, "sourceName"),
  sourceAlias: readText(data, "sourceAlias"),
  columns: readText(data, "columns", "*"),
  where: readText(data, "where"),
  joinKind: readText(data, "joinKind", "none") as JoinKind,
  joinKind2: readText(data, "joinKind2", "TABLE") as SourceKind,
  joinName: readText(data, "joinName"),
  joinAlias: readText(data, "joinAlias"),
  joinOn: readText(data, "joinOn"),
  withinBefore: readText(data, "withinBefore"),
  withinAfter: readText(data, "withinAfter"),
  groupBy: readText(data, "groupBy"),
  havingClause: readText(data, "havingClause"),
  windowKind: readText(data, "windowKind", "none") as WindowKind,
  windowSize: readText(data, "windowSize"),
  windowAdvance: readText(data, "windowAdvance"),
  windowGrace: readText(data, "windowGrace"),
  partitionBy: readText(data, "partitionBy"),
  emitChanges: readBool(data, "emitChanges"),
  emitFinal: readBool(data, "emitFinal"),
  valueFormat: readText(data, "valueFormat", "AVRO"),
  keyFormat: readText(data, "keyFormat", "KAFKA"),
  partitions: readNumber(data, "partitions", 6),
  replicas: readNumber(data, "replicas", 3),
  timestampColumn: readText(data, "timestampColumn"),
});

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

const identifier = (value: string, fallback: string): string => {
  const trimmed = value.trim();
  if (trimmed === "") return fallback;
  // ksqlDB folds unquoted identifiers to upper case. A name needing anything
  // else has to be back-quoted, and quoting it here is what makes a
  // lower-case topic name work rather than silently becoming upper case.
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed) ? trimmed : `\`${trimmed}\``;
};

const isAggregate = (spec: KsqlSpec): boolean =>
  spec.groupBy !== "" || spec.windowKind !== "none";

/** Is this a stream-stream join, the one that must be windowed? */
export const isStreamStreamJoin = (spec: KsqlSpec): boolean =>
  spec.joinKind !== "none" && spec.sourceKind === "STREAM" && spec.joinKind2 === "STREAM";

export const generateKsql = (spec: KsqlSpec): string => {
  const lines: string[] = [];
  const source = identifier(spec.sourceName, "source_stream");
  const sourceAlias = spec.sourceAlias.trim();
  const sourceRef = sourceAlias === "" ? source : `${source} ${sourceAlias}`;

  if (spec.shape === "create") {
    const target = identifier(spec.targetName, "output");
    lines.push(`CREATE ${spec.targetKind} ${target}`);

    const withClauses: string[] = [];
    withClauses.push(`KAFKA_TOPIC='${spec.targetName || "output"}'`);
    withClauses.push(`PARTITIONS=${spec.partitions}`);
    withClauses.push(`REPLICAS=${spec.replicas}`);
    withClauses.push(`VALUE_FORMAT='${spec.valueFormat}'`);
    // Always written out, even at its default, because the default is KAFKA and
    // somebody who set VALUE_FORMAT='AVRO' rarely means the key to stay raw.
    withClauses.push(`KEY_FORMAT='${spec.keyFormat}'`);
    if (spec.timestampColumn !== "") {
      withClauses.push(`TIMESTAMP='${spec.timestampColumn}'`);
    }

    lines.push(`  WITH (${withClauses.join(", ")})`);
    lines.push("AS SELECT");
  } else {
    lines.push("SELECT");
  }

  lines.push(`  ${spec.columns || "*"}`);
  lines.push(`FROM ${sourceRef}`);

  if (spec.joinKind !== "none") {
    const joined = identifier(spec.joinName, "other");
    const joinAlias = spec.joinAlias.trim();
    const joinRef = joinAlias === "" ? joined : `${joined} ${joinAlias}`;
    let clause = `  ${spec.joinKind} JOIN ${joinRef}`;
    if (isStreamStreamJoin(spec)) {
      const before = spec.withinBefore || "1 HOURS";
      const after = spec.withinAfter || "1 HOURS";
      clause +=
        before === after ? `\n    WITHIN ${before}` : `\n    WITHIN (${before}, ${after})`;
    }
    clause += `\n    ON ${spec.joinOn || "left.key = right.key"}`;
    lines.push(clause);
  }

  if (spec.windowKind !== "none") {
    let window = `  WINDOW ${spec.windowKind}`;
    if (spec.windowKind === "SESSION") {
      window += ` (GAP ${spec.windowSize || "1 HOURS"}`;
    } else if (spec.windowKind === "HOPPING") {
      window += ` (SIZE ${spec.windowSize || "1 HOURS"}, ADVANCE BY ${spec.windowAdvance || "10 MINUTES"}`;
    } else {
      window += ` (SIZE ${spec.windowSize || "1 HOURS"}`;
    }
    if (spec.windowGrace !== "") window += `, GRACE PERIOD ${spec.windowGrace}`;
    window += ")";
    lines.push(window);
  }

  if (spec.where !== "") lines.push(`  WHERE ${spec.where}`);
  if (spec.partitionBy !== "") lines.push(`  PARTITION BY ${spec.partitionBy}`);
  if (spec.groupBy !== "") lines.push(`  GROUP BY ${spec.groupBy}`);
  if (spec.havingClause !== "") lines.push(`  HAVING ${spec.havingClause}`);

  // EMIT. A CREATE ... AS SELECT is always a push query, so EMIT CHANGES is
  // written whatever the checkbox says, and the note explains why.
  if (spec.shape === "create") {
    lines.push(spec.emitFinal && spec.windowKind !== "none" ? "  EMIT FINAL" : "  EMIT CHANGES");
  } else if (spec.emitChanges) {
    lines.push(spec.emitFinal && spec.windowKind !== "none" ? "  EMIT FINAL" : "  EMIT CHANGES");
  }

  return `${lines.join("\n")};`;
};

// ---------------------------------------------------------------------------
// Notes, which are the product
// ---------------------------------------------------------------------------

export const ksqlNotes = (spec: KsqlSpec): string[] => {
  const notes: string[] = [];

  if (spec.shape === "create") {
    notes.push(
      "A CREATE ... AS SELECT is always a push query, so EMIT CHANGES is written whatever else is set. It runs until you terminate it, and terminating the CLI does not stop it: the query keeps running on the server until TERMINATE.",
    );
  } else if (!spec.emitChanges) {
    notes.push(
      "Without EMIT CHANGES this is a pull query, which returns rows and finishes. A pull query can only read a materialised TABLE, and only by key: it cannot read a stream at all, and it cannot scan a table without a key predicate on older versions.",
    );
  } else {
    notes.push(
      "EMIT CHANGES makes this a push query. It never completes: it streams results for as long as the client stays connected, which is why running one from a script that waits for the end hangs.",
    );
  }

  if (spec.joinKind !== "none") {
    notes.push(
      "A join needs both sides co-partitioned: the same key, and the SAME PARTITION COUNT. ksqlDB does not verify the partition count and a mismatch produces missing rows rather than an error, which is the hardest ksqlDB bug to find.",
    );
    if (isStreamStreamJoin(spec)) {
      notes.push(
        "A stream-stream join must have a WITHIN clause, because an unbounded one would need unbounded state. WITHIN also decides how much state is retained, so a wide window is a memory and disk cost on every instance.",
      );
    }
    if (spec.joinKind === "FULL" && (spec.sourceKind !== spec.joinKind2)) {
      notes.push(
        "FULL OUTER is only available between two streams or between two tables. A stream-table join supports INNER and LEFT only.",
      );
    }
  }

  if (spec.windowKind !== "none") {
    notes.push(
      "A windowed result is keyed by the window as well as by the GROUP BY columns, so the key of the output table is a composite and reading it back needs the window bounds too.",
    );
    if (spec.windowGrace === "") {
      notes.push(
        "No GRACE PERIOD is set, so ksqlDB uses its default and late records may be counted into a window you already considered closed. Setting it explicitly is what makes the trade-off between latency and correctness a decision rather than an accident.",
      );
    }
    if (spec.emitFinal) {
      notes.push(
        "EMIT FINAL emits one row per window when it closes rather than on every update. It only works on a windowed aggregation, and it delays every result by the grace period.",
      );
    }
  }

  if (spec.partitionBy !== "") {
    notes.push(
      "PARTITION BY changes the key, which means a repartition: ksqlDB writes the data to a new topic and reads it back. That is a full round trip through the broker per record, and it is the largest cost this statement can carry.",
    );
  }

  if (spec.targetKind === "TABLE" && spec.shape === "create" && !isAggregate(spec)) {
    notes.push(
      "A TABLE created without a GROUP BY has to get its key from somewhere. Either aggregate, or create it directly over a topic with a declared PRIMARY KEY rather than with AS SELECT.",
    );
  }

  if (spec.keyFormat === "KAFKA" && spec.valueFormat !== "KAFKA") {
    notes.push(
      `KEY_FORMAT is KAFKA while VALUE_FORMAT is ${spec.valueFormat}. That is the default and it is usually not what is wanted: the key stays a raw serialised primitive with no schema, so a consumer reading the key through a schema-aware deserialiser fails. Set KEY_FORMAT='${spec.valueFormat}' if the key should carry a schema too.`,
    );
  }

  if (spec.shape === "create") {
    notes.push(
      `PARTITIONS and REPLICAS only take effect when ksqlDB creates the topic. If ${spec.targetName || "the output topic"} already exists they are ignored silently, and the existing partition count is what a downstream join has to co-partition against.`,
    );
  }

  return notes;
};

// ---------------------------------------------------------------------------
// Validation of our own output
// ---------------------------------------------------------------------------

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix });

/**
 * Check the statement this tool just produced.
 *
 * Every generator on this site runs its own output through a check, and this is
 * the one place a ksqlDB statement can be checked without a server: the
 * structural rules that make a statement invalid whatever the data looks like.
 */
export const analyzeKsql = (statement: string, spec: KsqlSpec): Finding[] => {
  const findings: Finding[] = [];
  const upper = statement.toUpperCase();

  if (!statement.trimEnd().endsWith(";")) {
    findings.push(finding(
      "KSQL001", "critical", "validity",
      "The statement does not end with a semicolon",
      "(statement)",
      "ksqlDB needs a terminating semicolon and reports a parse error without one.",
      "Add `;` to the end.",
    ));
  }

  if (isStreamStreamJoin(spec) && !upper.includes("WITHIN")) {
    findings.push(finding(
      "KSQL002", "critical", "validity",
      "A stream-stream join with no WITHIN clause",
      "JOIN",
      "There is no unbounded stream-stream join: it would need unbounded state. ksqlDB rejects the statement.",
      "Add a WITHIN clause giving the time bound on both sides.",
    ));
  }

  if (spec.shape === "select" && !spec.emitChanges && spec.sourceKind === "STREAM") {
    findings.push(finding(
      "KSQL003", "critical", "validity",
      "A pull query against a STREAM",
      spec.sourceName,
      "A pull query reads materialised state, and a stream has none. Only a TABLE can answer one.",
      "Add EMIT CHANGES to make it a push query, or query a table instead.",
    ));
  }

  if (spec.emitFinal && spec.windowKind === "none") {
    findings.push(finding(
      "KSQL004", "critical", "validity",
      "EMIT FINAL on a query with no window",
      "EMIT FINAL",
      "EMIT FINAL emits a row when a window closes, so it only means anything on a windowed aggregation.",
      "Add a WINDOW clause, or use EMIT CHANGES.",
    ));
  }

  if (spec.groupBy !== "" && spec.shape === "create" && spec.targetKind === "STREAM") {
    findings.push(finding(
      "KSQL005", "critical", "validity",
      "CREATE STREAM with a GROUP BY",
      spec.targetName,
      "An aggregation produces a changing value per key, which is a table. ksqlDB refuses to create a stream from one.",
      "Use CREATE TABLE instead.",
    ));
  }

  if (spec.havingClause !== "" && spec.groupBy === "") {
    findings.push(finding(
      "KSQL006", "critical", "validity",
      "HAVING with no GROUP BY",
      "HAVING",
      "HAVING filters aggregated groups, so it needs a GROUP BY to have groups to filter.",
      "Add a GROUP BY, or move the condition into WHERE.",
    ));
  }

  if (spec.windowKind !== "none" && spec.groupBy === "") {
    findings.push(finding(
      "KSQL007", "high", "validity",
      "A WINDOW with no GROUP BY",
      "WINDOW",
      "Windowing applies to an aggregation. Without a GROUP BY there is nothing to aggregate over the window.",
      "Add a GROUP BY, or remove the WINDOW clause.",
    ));
  }

  return findings;
};
