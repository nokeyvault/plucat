// Java `.properties` parsing, which is what every Kafka config actually is.
//
// Written once here because seven Kafka tools need it: the producer and consumer
// linters, the config diff, the config explorer, the deprecated-config checker,
// the client.properties generator and the broker config generator. Two of those
// were about to be written in parallel and would each have grown their own
// parser, which is how the credential classifier ended up declared twice in this
// codebase already.
//
// Why not `key.split("=")`: because the format is not that, and every shortcut
// version of it silently mis-reads a real Kafka config.
//
//   sasl.jaas.config=org.apache.kafka...PlainLoginModule required username="a" \
//     password="b";
//
// That is one property spanning two lines, its value contains `=` twice, and the
// continuation is only a continuation because the backslash count is odd. A
// naive split returns `sasl.jaas.config` -> `org.apache.kafka...` and drops the
// credential half, which is the single most-pasted multi-line value in Kafka.
//
// What Java's `Properties.load` actually specifies, and this implements:
//
//   - `=`, `:` or bare whitespace separates key from value, whichever comes
//     first unescaped. `a b` is the property `a` with value `b`.
//   - `#` or `!` starts a comment, but only as the first non-blank character of
//     a *logical* line. A `#` inside a value is data.
//   - A line ending in an odd number of backslashes continues onto the next.
//     Leading whitespace on the continuation is stripped, trailing whitespace
//     before the backslash is kept.
//   - `\t`, `\n`, `\r`, `\f`, `\uXXXX` are escapes. Any other `\x` is just `x`,
//     which is how `\=` and `\:` put a separator inside a key.
//   - Whitespace around the separator is dropped. Trailing whitespace on a value
//     is KEPT, because `Properties.load` keeps it and this parser's job is to
//     hand over what Java would see.
//
//     Do NOT build a finding on that alone. Kafka's own `ConfigDef.parseType`
//     trims a string before parsing it, and the LIST type splits on `\s*,\s*`
//     after trimming, so a stray trailing space on `bootstrap.servers` is
//     harmless to the Java client. An earlier version of this comment claimed it
//     was a cause of a host that would not resolve, which would have justified a
//     false-positive rule in every tool reading this module.
//   - A duplicate key is last-wins, silently, in Java. Here it is retained and
//     reported, because two `acks` lines in one file is a fact worth surfacing
//     rather than a fact to quietly resolve.

/** One parsed property, with enough position to attach a finding to it. */
export interface PropertyEntry {
  key: string;
  value: string;
  /** 1-based line where the logical line starts. */
  line: number;
  /** 1-based column of the first character of the value, for a caret. */
  valueColumn: number;
  /** The raw logical line, joined, before escapes were resolved. */
  raw: string;
  /** True when a later entry has the same key, so this one is overridden. */
  overridden: boolean;
}

export interface PropertiesParseResult {
  /** Every entry in file order, including ones a later duplicate overrides. */
  entries: PropertyEntry[];
  /**
   * Effective config: last value wins, matching `Properties.load`. This is what
   * a client would actually see, so it is what linters should read.
   */
  effective: Map<string, PropertyEntry>;
  /** Keys that appeared more than once, in first-seen order. */
  duplicates: string[];
  /** 1-based lines that were comments or blank, for "nothing to check" cases. */
  commentLines: number[];
  /**
   * The source began with a UTF-8 byte order mark, which has been stripped.
   *
   * Exposed rather than handled silently because it is worth reporting and the
   * consequence is severe: Java loads a `.properties` file as ISO-8859-1, so a
   * BOM becomes three characters glued to the front of the first key, and
   * `bootstrap.servers` on line 1 is simply not the setting the client reads. The
   * symptom is one missing config with no error anywhere.
   *
   * Stripping it here rather than in each tool means no tool silently loses its
   * first setting. Reporting it is the caller's job, because a parser that
   * returned findings would be two things at once.
   */
  hadBom: boolean;
}

const isWhitespace = (ch: string): boolean =>
  ch === " " || ch === "\t" || ch === "\f";

/**
 * Count the backslashes ending a physical line. Odd means the line continues.
 * `a=b\\` is a value ending in one literal backslash, not a continuation, and
 * getting this wrong merges two unrelated properties into one.
 */
const trailingBackslashes = (text: string): number => {
  let n = 0;
  for (let i = text.length - 1; i >= 0 && text[i] === "\\"; i -= 1) n += 1;
  return n;
};

/**
 * Resolve Java's escapes. Anything not a recognised escape drops the backslash
 * and keeps the character, which is the specified behaviour and is what makes
 * `\=` a literal `=` inside a key.
 */
const unescape = (text: string): string => {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "\\") {
      out += text[i];
      continue;
    }
    i += 1;
    if (i >= text.length) break;
    const ch = text[i];
    if (ch === "t") out += "\t";
    else if (ch === "n") out += "\n";
    else if (ch === "r") out += "\r";
    else if (ch === "f") out += "\f";
    else if (ch === "u") {
      const hex = text.slice(i + 1, i + 5);
      // A malformed \u is left as the literal characters rather than throwing.
      // This parser reports; it is not the thing that decides the file is
      // unusable, and a truncated escape at end of input is common in a paste.
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        out += "u";
      }
    } else out += ch;
  }
  return out;
};

/**
 * Split a logical line into key and value at the first unescaped separator.
 *
 * Returns the value's offset within the logical line as well, so a finding can
 * point a caret at the value rather than at the start of the line. A config
 * linter's whole job is saying which value is wrong, and `line` alone puts the
 * caret under the key.
 */
const splitEntry = (logical: string): { key: string; value: string; valueOffset: number } => {
  let i = 0;
  let key = "";

  // The key runs to the first unescaped separator or whitespace.
  while (i < logical.length) {
    const ch = logical[i]!;
    if (ch === "\\") {
      key += ch + (logical[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (ch === "=" || ch === ":" || isWhitespace(ch)) break;
    key += ch;
    i += 1;
  }

  // Whitespace, then at most one `=` or `:`, then whitespace again. `a = b` and
  // `a b` and `a:b` are the same property.
  while (i < logical.length && isWhitespace(logical[i]!)) i += 1;
  if (i < logical.length && (logical[i] === "=" || logical[i] === ":")) i += 1;
  while (i < logical.length && isWhitespace(logical[i]!)) i += 1;

  return { key: unescape(key), value: unescape(logical.slice(i)), valueOffset: i };
};

/**
 * Parse a `.properties` file.
 *
 * This never throws and never rejects a file. A Kafka config is not a format
 * with a validity question the way JSON is: a line that makes no sense is a
 * property with an odd name, not a parse error, and Java would load it. Tools
 * built on this report on the *contents*, so the parser's job is to hand over
 * what Java would see, with positions attached.
 */
export const parseProperties = (src: string): PropertiesParseResult => {
  // Strip a leading BOM before anything else. See `hadBom` above for why this
  // belongs here and not in each tool.
  const hadBom = src.charCodeAt(0) === 0xfeff;
  const body = hadBom ? src.slice(1) : src;

  // A bare `\r` is a line terminator here, matching `Properties.load`. Note for
  // callers: `buildExcerpt` in findings.ts splits on `\n` only, so passing the
  // raw source to it for a CR-only file puts the caret on the wrong line.
  // Normalise line endings before building an excerpt from the same string.
  const lines = body.split(/\r\n|\n|\r/);
  const entries: PropertyEntry[] = [];
  const commentLines: number[] = [];

  let i = 0;
  while (i < lines.length) {
    const startLine = i + 1;
    let physical = lines[i] ?? "";
    const trimmed = physical.replace(/^[ \t\f]+/, "");

    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("!")) {
      commentLines.push(startLine);
      i += 1;
      continue;
    }

    // Join continuations. The backslash itself is dropped, and leading
    // whitespace on the next physical line goes with it, per the spec.
    let logical = physical;
    while (trailingBackslashes(logical) % 2 === 1 && i + 1 < lines.length) {
      logical = logical.slice(0, -1) + (lines[i + 1] ?? "").replace(/^[ \t\f]+/, "");
      i += 1;
    }

    const leading = logical.length - logical.replace(/^[ \t\f]+/, "").length;
    const body = logical.slice(leading);
    const { key, value, valueOffset } = splitEntry(body);

    if (key !== "") {
      entries.push({
        key,
        value,
        line: startLine,
        valueColumn: leading + valueOffset + 1,
        raw: logical,
        overridden: false,
      });
    }
    i += 1;
  }

  // Last wins, and mark the losers rather than dropping them.
  const effective = new Map<string, PropertyEntry>();
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry.key) && !duplicates.includes(entry.key)) duplicates.push(entry.key);
    seen.add(entry.key);
    const previous = effective.get(entry.key);
    if (previous) previous.overridden = true;
    effective.set(entry.key, entry);
  }

  return { entries, effective, duplicates, commentLines, hadBom };
};

/** The effective string value of a key, or undefined when it is absent. */
export const valueOf = (parsed: PropertiesParseResult, key: string): string | undefined =>
  parsed.effective.get(key)?.value;

/**
 * A key's value as a number, or undefined when absent or not a number.
 *
 * Deliberately strict: Kafka's own `ConfigDef` refuses a non-numeric value for
 * an int setting and the broker fails to start, so a linter that quietly read
 * `linger.ms=10ms` as 10 would be hiding the actual fault. `10ms` is not a
 * number here, and the caller reports it.
 */
export const numberOf = (
  parsed: PropertiesParseResult,
  key: string,
): number | undefined => {
  const raw = valueOf(parsed, key);
  if (raw === undefined || raw.trim() === "") return undefined;
  if (!/^[+-]?\d+(\.\d+)?$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
};

/**
 * A key's value as an integer, or undefined when it is absent or not written as
 * one.
 *
 * Separate from `numberOf` because `numberOf` accepts a decimal, which is correct
 * for nothing Kafka actually defines as an int. `Number("3.0")` is `3`, so
 * `replication.factor=3.0` would read as a valid 3 here while `Integer.parseInt`
 * refuses it and the broker rejects the config. Every tool reading an int
 * setting was otherwise going to re-derive this `/^[+-]?\d+$/` guard locally,
 * which is how the same rule ends up written five slightly different ways.
 *
 * Use this for `replication.factor`, `min.insync.replicas`, `partitions`,
 * `max.poll.records` and friends. Use `numberOf` only where a decimal is
 * genuinely allowed.
 */
export const intOf = (
  parsed: PropertiesParseResult,
  key: string,
): number | undefined => {
  const raw = valueOf(parsed, key);
  if (raw === undefined || raw.trim() === "") return undefined;
  if (!/^[+-]?\d+$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
};

/**
 * A key's value as a boolean, or undefined when it is absent or not a boolean.
 *
 * Case-insensitive, because Kafka accepts `TRUE`. Anything else returns
 * undefined so the caller can report it.
 *
 * An earlier version of this comment said a non-boolean is "silently false",
 * citing `Boolean.parseBoolean`. That is true of `java.lang` and false of Kafka:
 * `ConfigDef` throws `ConfigException("Expected value to be either true or
 * false")`, so `unclean.leader.election.enable=yes` is a broker that does not
 * start, not a value quietly read as false. The distinction matters because it
 * changes what a linter should say: that config is a startup failure, not a
 * silent misconfiguration.
 */
export const booleanOf = (
  parsed: PropertiesParseResult,
  key: string,
): boolean | undefined => {
  const raw = valueOf(parsed, key)?.trim().toLowerCase();
  if (raw === undefined || raw === "") return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
};

/** Re-emit a config as canonical `key=value` text, sorted, for diffing. */
export const formatProperties = (parsed: PropertiesParseResult): string =>
  [...parsed.effective.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((e) => `${e.key}=${e.value}`)
    .join("\n");
