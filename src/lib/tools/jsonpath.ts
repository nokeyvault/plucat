// kubectl's JSONPath dialect, implemented rather than approximated.
//
// The whole reason this file exists: `kubectl -o jsonpath=` is not standard
// JSONPath. It is k8s.io/client-go/util/jsonpath, a Go implementation with its
// own parser, its own filter grammar and its own printer. Every generic
// JSONPath tester on the web will answer a different question, and the answers
// disagree in ways that matter: `['app.kubernetes.io/name']` is one key in
// standard JSONPath and four path segments here, `?(@.a=="x" && @.b=="y")` is
// ordinary in most libraries and a syntax error here, and the output is
// space-separated text rather than a JSON array.
//
// So this is a port of that Go package rather than a JSONPath engine with
// Kubernetes flavouring. The parser mirrors parser.go (the same terminator set,
// the same regexes for slices and bracket keys, the same "strip every
// backslash" field rule) and the evaluator mirrors jsonpath.go (the same range
// bookkeeping, the same out-of-bounds errors, the same forked text/template
// comparison rules). Where kubectl errors, this reports an error. Where kubectl
// silently prints nothing, this says so loudly, because a typo that prints
// nothing and exits 0 is the failure the page exists to catch.
//
// allowMissingKeys is true throughout, because `kubectl get` sets
// --allow-missing-template-keys=true by default. That single default is why a
// misspelled field is silent.
//
// Nothing here throws: analyzeJsonPath returns a verdict. Malformed expressions
// are the normal case for this tool, not the exception.

import {
  buildExcerpt,
  type AnalysisResult,
  type Finding,
  type Verdict,
} from "./findings";
import { parseJson } from "./json-lint";
import { parseYaml } from "./yaml-lint";

// Budgets. The expression is attacker-controlled and so is the document, and
// `{..*}` over a large object is a genuine combinatorial hazard, so every loop
// that can grow is bounded and reports the bound rather than hanging.
const MAX_EXPRESSION = 4000;
const MAX_DOCUMENT = 4_000_000;
const MAX_RESULTS = 50_000;
const MAX_OUTPUT = 300_000;
const MAX_WALK_STEPS = 400_000;
const MAX_RECURSION_DEPTH = 200;
const MAX_PARSE_DEPTH = 24;
const MAX_FORMAT_DEPTH = 40;

// --- node model -------------------------------------------------------------

interface Param {
  value: number;
  known: boolean;
  /** Set for the end of a single `[n]` subscript. evalArray needs to tell
   *  `[0]` (which means [0:1]) from `[0:]` (which means [0:len]). */
  derived: boolean;
}

type Params = [Param, Param, Param];

export type PathNode =
  /** Literal output: text outside the braces, or a quoted string inside them. */
  | { kind: "text"; text: string }
  /** One `{...}` group, or a sub-expression parsed for a filter or a union. */
  | { kind: "list"; nodes: PathNode[] }
  | { kind: "field"; name: string }
  | { kind: "wildcard" }
  | { kind: "array"; params: Params; source: string }
  | { kind: "union"; branches: PathNode[][] }
  | { kind: "recursive" }
  | { kind: "filter"; left: PathNode[]; right: PathNode[]; op: string; source: string }
  /** `range` or `end`. Anything else is rejected at evaluation time. */
  | { kind: "identifier"; name: string }
  | { kind: "int"; value: number }
  | { kind: "float"; value: number }
  | { kind: "bool"; value: boolean };

/** A bracket key written as `['x']`, kept so the linter can judge the raw text. */
interface BracketKey {
  raw: string;
  /** The field the bracket was applied to, when there was one. */
  after: string;
  offset: number;
}

export interface ParseResult {
  nodes: PathNode[];
  /** Set when kubectl's parser would refuse the expression. */
  error?: { message: string; offset: number };
  /** Observations the linter needs that the node tree no longer carries. */
  notes: {
    bracketKeys: BracketKey[];
    /** `["x"]`, which kubectl rejects: its bracket key regex is single-quote only. */
    doubleQuotedKeys: string[];
    quotedLiterals: string[];
  };
}

const isDigit = (r: string) => r >= "0" && r <= "9";

// Go's isAlphaNumeric, which is what decides where an identifier such as
// `range` ends.
const isAlphaNumeric = (r: string) =>
  r === "_" || /[\p{L}\p{Nd}]/u.test(r || "\u0000");

// parser.go's isTerminator. This set is the reason a dot inside a key has to be
// escaped: `.` ends a field name, so `kubernetes.io/change-cause` is three
// segments unless the dots are written `\.`. Note that `,` and `/` are not
// terminators, which is why the slash in an annotation key needs no escape.
const TERMINATORS = new Set(["[", "]", "$", "@", "{", "}", ".", "(", ")"]);
const isTerminator = (r: string) =>
  r === "" || /\s/.test(r) || TERMINATORS.has(r);

const DICT_KEY = /^'([^']*)'$/;
const SLICE_OPERATOR = /^(-?\d*)(:(-?\d*))?(:(-?\d*))?$/;
const FILTER_SPLIT = /^([^!<>=]+)([!<>=]+)(.+?)$/;

class PathSyntaxError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

/** Go's UnquoteExtend, reduced to the escapes that appear in real templates. */
const unquote = (raw: string, offset: number): string => {
  if (raw.length < 2 || raw[0] !== raw[raw.length - 1]) {
    throw new PathSyntaxError(`unquote string ${raw} error invalid syntax`, offset);
  }
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "\\") {
      out += body[i];
      continue;
    }
    i++;
    const escape = body[i];
    const simple: Record<string, string> = {
      n: "\n",
      t: "\t",
      r: "\r",
      a: "\x07",
      b: "\b",
      f: "\f",
      v: "\v",
      "\\": "\\",
      "'": "'",
      '"': '"',
    };
    if (escape === undefined) {
      throw new PathSyntaxError(`unquote string ${raw} error invalid syntax`, offset);
    }
    if (simple[escape] !== undefined) {
      out += simple[escape];
      continue;
    }
    if (escape === "x" || escape === "u" || escape === "U") {
      const width = escape === "x" ? 2 : escape === "u" ? 4 : 8;
      const hex = body.slice(i + 1, i + 1 + width);
      if (hex.length !== width || !/^[0-9a-fA-F]+$/.test(hex)) {
        throw new PathSyntaxError(`unquote string ${raw} error invalid syntax`, offset);
      }
      out += String.fromCodePoint(parseInt(hex, 16));
      i += width;
      continue;
    }
    throw new PathSyntaxError(`unquote string ${raw} error invalid syntax`, offset);
  }
  return out;
};

class PathParser {
  private pos = 0;
  private start = 0;
  private width = 0;
  readonly notes: ParseResult["notes"] = {
    bracketKeys: [],
    doubleQuotedKeys: [],
    quotedLiterals: [],
  };

  constructor(
    private readonly input: string,
    private readonly depth = 0,
  ) {}

  private next(): string {
    if (this.pos >= this.input.length) {
      this.width = 0;
      return "";
    }
    this.width = 1;
    return this.input[this.pos++] ?? "";
  }

  private backup(): void {
    this.pos -= this.width;
  }

  private peek(): string {
    return this.input[this.pos] ?? "";
  }

  private consumeText(): string {
    const text = this.input.slice(this.start, this.pos);
    this.start = this.pos;
    return text;
  }

  private fail(message: string): never {
    throw new PathSyntaxError(message, this.start);
  }

  parse(): PathNode[] {
    const root: PathNode[] = [];
    this.parseText(root);
    return root;
  }

  /**
   * Everything outside `{}` is literal output. This is how people build
   * formatted lines, and it is also why a bare `.items[0].metadata.name` with
   * no braces is echoed back rather than evaluated.
   */
  private parseText(cur: PathNode[]): void {
    for (;;) {
      if (this.input.startsWith("{", this.pos)) {
        if (this.pos > this.start) {
          cur.push({ kind: "text", text: this.consumeText() });
        }
        this.pos += 1;
        this.start = this.pos;
        const list: PathNode = { kind: "list", nodes: [] };
        cur.push(list);
        this.parseInsideAction(list.nodes);
        continue;
      }
      if (this.next() === "") break;
    }
    if (this.pos > this.start) {
      cur.push({ kind: "text", text: this.consumeText() });
    }
  }

  /**
   * Go's parseInsideAction recurses per token. Written as a loop here because
   * the expression is user input and a 4000 character path would otherwise be
   * 4000 stack frames.
   */
  private parseInsideAction(cur: PathNode[]): void {
    for (;;) {
      if (this.input.startsWith("}", this.pos)) {
        this.pos += 1;
        this.consumeText();
        return;
      }
      if (this.input.startsWith("[?(", this.pos)) {
        this.parseFilter(cur);
        continue;
      }
      if (this.input.startsWith("..", this.pos)) {
        this.parseRecursive(cur);
        continue;
      }

      const r = this.next();

      if (r === "" || r === "\n") this.fail("unclosed action");
      if (r === " ") {
        this.consumeText();
        continue;
      }
      // `@` is the current object and `$` is the root. Both are no-ops: the
      // walk always starts from the root of the document anyway.
      if (r === "@" || r === "$") {
        this.consumeText();
        continue;
      }
      if (r === "[") {
        this.parseArray(cur);
        continue;
      }
      if (r === '"' || r === "'") {
        this.parseQuote(cur, r);
        continue;
      }
      if (r === ".") {
        this.parseField(cur);
        continue;
      }
      if (r === "+" || r === "-" || isDigit(r)) {
        this.backup();
        this.parseNumber(cur);
        continue;
      }
      if (isAlphaNumeric(r)) {
        this.backup();
        this.parseIdentifier(cur);
        continue;
      }
      this.fail(`unrecognized character in action: ${JSON.stringify(r)}`);
    }
  }

  /** Scans to the next unescaped terminator, so `\.` stays inside the name. */
  private advance(): boolean {
    const r = this.next();
    if (r === "\\") {
      this.next();
      return true;
    }
    if (isTerminator(r)) {
      this.backup();
      return false;
    }
    return true;
  }

  private parseField(cur: PathNode[]): void {
    this.consumeText();
    while (this.advance()) {
      /* scan */
    }
    const value = this.consumeText();
    if (value === "*") {
      cur.push({ kind: "wildcard" });
      return;
    }
    // Go strips every backslash, not just the ones before a dot. That is why
    // `kubernetes\.io/change-cause` and `kubernetes\\.io/x` both arrive
    // without any backslashes at all.
    cur.push({ kind: "field", name: value.replace(/\\/g, "") });
  }

  private parseIdentifier(cur: PathNode[]): void {
    this.consumeText();
    while (isAlphaNumeric(this.peek())) this.next();
    const value = this.consumeText();
    if (value === "true" || value === "false") {
      cur.push({ kind: "bool", value: value === "true" });
      return;
    }
    cur.push({ kind: "identifier", name: value });
  }

  private parseNumber(cur: PathNode[]): void {
    this.consumeText();
    if (this.peek() === "+" || this.peek() === "-") this.next();
    let sawDot = false;
    for (;;) {
      const r = this.peek();
      if (isDigit(r)) {
        this.next();
        continue;
      }
      if (r === "." && !sawDot) {
        sawDot = true;
        this.next();
        continue;
      }
      break;
    }
    const text = this.consumeText();
    if (!sawDot && /^[+-]?\d+$/.test(text)) {
      cur.push({ kind: "int", value: Number(text) });
      return;
    }
    const asFloat = Number(text);
    if (Number.isFinite(asFloat) && /^[+-]?\d*\.?\d+$/.test(text)) {
      cur.push({ kind: "float", value: asFloat });
      return;
    }
    this.fail(`cannot parse number ${text}`);
  }

  private parseQuote(cur: PathNode[], end: string): void {
    for (;;) {
      const r = this.next();
      if (r === "" || r === "\n") this.fail("unterminated quoted string");
      if (r === "\\") {
        this.next();
        continue;
      }
      if (r === end) break;
    }
    const raw = this.consumeText();
    const text = unquote(raw, this.pos - raw.length);
    this.notes.quotedLiterals.push(text);
    cur.push({ kind: "text", text });
  }

  private parseRecursive(cur: PathNode[]): void {
    const last = cur[cur.length - 1];
    if (last && last.kind === "recursive") this.fail("invalid syntax");
    this.pos += 2;
    this.consumeText();
    cur.push({ kind: "recursive" });
    if (isAlphaNumeric(this.peek())) this.parseField(cur);
  }

  private parseAction(text: string): PathNode[] {
    if (this.depth >= MAX_PARSE_DEPTH) {
      this.fail("expression nests too deeply to evaluate");
    }
    const inner = new PathParser(`{${text}}`, this.depth + 1);
    const nodes = inner.parse();
    this.notes.bracketKeys.push(...inner.notes.bracketKeys);
    this.notes.doubleQuotedKeys.push(...inner.notes.doubleQuotedKeys);
    this.notes.quotedLiterals.push(...inner.notes.quotedLiterals);
    const first = nodes[0];
    if (!first || first.kind !== "list") this.fail(`invalid expression ${text}`);
    return first.nodes;
  }

  private parseArray(cur: PathNode[]): void {
    for (;;) {
      const r = this.next();
      if (r === "" || r === "\n") this.fail("unterminated array");
      if (r === "]") break;
    }
    const bracketOffset = this.start;
    let text = this.consumeText();
    text = text.slice(1, -1);
    if (text === "*") text = ":";

    // Union: `['metadata.name', 'status.capacity']`. Each branch is parsed as
    // its own path, which is why the dots inside those keys act as separators.
    if (text.includes(",")) {
      const branches: PathNode[][] = [];
      for (const part of text.split(",")) {
        branches.push(this.parseAction(`[${part.trim()}]`));
      }
      cur.push({ kind: "union", branches });
      return;
    }

    const dict = DICT_KEY.exec(text);
    if (dict) {
      const key = dict[1] ?? "";
      const previous = cur[cur.length - 1];
      this.notes.bracketKeys.push({
        raw: key,
        after: previous && previous.kind === "field" ? previous.name : "",
        offset: bracketOffset,
      });
      // The bracket form is not a quoted literal key: Go re-parses the contents
      // as a path, so `['a.b']` is `.a.b` and only `['a\.b']` is one key.
      for (const node of this.parseAction(`.${key}`)) cur.push(node);
      return;
    }

    const slice = SLICE_OPERATOR.exec(text);
    if (!slice) {
      if (/^"[^"]*"$/.test(text)) {
        this.notes.doubleQuotedKeys.push(text.slice(1, -1));
      }
      this.fail(`invalid array index ${text}`);
    }

    const numbers = [slice[1] ?? "", slice[3] ?? "", slice[5] ?? ""];
    const hasEnd = (slice[2] ?? "") !== "";
    const hasStep = (slice[4] ?? "") !== "";
    const params: Params = [
      { value: 0, known: false, derived: false },
      { value: 0, known: false, derived: false },
      { value: 0, known: false, derived: false },
    ];

    if (numbers[0] !== "") {
      params[0] = { value: Number(numbers[0]), known: true, derived: false };
    }
    if (numbers[1] !== "") {
      params[1] = { value: Number(numbers[1]), known: true, derived: false };
    } else if (!hasEnd) {
      // `[2]` means [2:3]. The derived flag carries the "and it was a single
      // subscript" fact through to evalArray, which needs it to make `[-1]`
      // mean the last element rather than an empty slice.
      params[1] = { value: params[0].value + 1, known: true, derived: true };
    }
    if (numbers[2] !== "" && hasStep) {
      params[2] = { value: Number(numbers[2]), known: true, derived: false };
    }

    cur.push({ kind: "array", params, source: `[${text}]` });
  }

  private parseFilter(cur: PathNode[]): void {
    this.pos += 3;
    this.consumeText();

    // Quote tracking taken from the Go parser: a `)` inside a quoted value does
    // not close the filter, and the pairing is by the opening quote character.
    let begin = false;
    let end = false;
    let pair = "";
    for (;;) {
      const r = this.next();
      if (r === "" || r === "\n") this.fail("unterminated filter");
      if (r === '"' || r === "'") {
        if (!begin) {
          begin = true;
          pair = r;
          continue;
        }
        if (this.input[this.pos - 2] !== "\\" && r === pair) end = true;
        continue;
      }
      if (r === ")" && begin === end) break;
    }
    if (this.next() !== "]") this.fail("unclosed array expect ]");

    let text = this.consumeText();
    text = text.slice(0, -2);

    const parts = FILTER_SPLIT.exec(text);
    if (!parts) {
      // No comparison operator: the filter keeps the items where the path
      // exists at all, which is how `[?(@.spec.nodeName)]` works.
      cur.push({
        kind: "filter",
        left: this.parseAction(text),
        right: [],
        op: "exists",
        source: `?(${text})`,
      });
      return;
    }

    const left = this.parseAction(parts[1] ?? "");
    const right = this.parseAction(parts[3] ?? "");
    cur.push({
      kind: "filter",
      left,
      right,
      op: parts[2] ?? "",
      source: `?(${text})`,
    });
  }
}

export const parseJsonPath = (expression: string): ParseResult => {
  const parser = new PathParser(expression);
  try {
    return { nodes: parser.parse(), notes: parser.notes };
  } catch (err) {
    if (err instanceof PathSyntaxError) {
      return {
        nodes: [],
        error: { message: err.message, offset: err.offset },
        notes: parser.notes,
      };
    }
    return {
      nodes: [],
      error: {
        message: err instanceof Error ? err.message : String(err),
        offset: 0,
      },
      notes: parser.notes,
    };
  }
};

// --- printing ---------------------------------------------------------------

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const own = (value: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

/**
 * Go's %v for a number. Integral values reach the evaluator as int64 in
 * kubectl, because apimachinery's JSON decoder converts whole numbers rather
 * than leaving them as float64, so those print with no exponent at any
 * magnitude a Kubernetes object contains. Fractional values go through
 * strconv 'g', which switches to exponent form below 1e-4 where JavaScript
 * would still print zeros.
 */
const goNumber = (n: number): string => {
  if (Number.isNaN(n)) return "NaN";
  if (!Number.isFinite(n)) return n > 0 ? "+Inf" : "-Inf";
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);
  if (n !== 0 && Math.abs(n) < 1e-4) {
    return n.toExponential().replace(/e([+-])(\d)$/, "e$10$2");
  }
  return String(n).replace(/e([+-])(\d)$/, "e$10$2");
};

/**
 * How kubectl renders one matched value, which is Go's fmt.Fprint. This is the
 * part people do not expect: an object prints as `map[cpu:4 memory:8Gi]` with
 * the keys sorted, a list prints as `[a b c]`, and a JSON null prints as
 * `<nil>`. None of it is JSON and none of it can be fed to another tool.
 */
export const goFormat = (value: unknown, depth = 0): string => {
  if (depth > MAX_FORMAT_DEPTH) return "...";
  if (value === null || value === undefined) return "<nil>";
  if (typeof value === "string") return value;
  if (typeof value === "number") return goNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) {
    return `[${value.map((item) => goFormat(item, depth + 1)).join(" ")}]`;
  }
  if (isPlainObject(value)) {
    // fmt sorts map keys, so this order is stable even though Go map iteration
    // is not. The random order shows up in wildcards, not in printing.
    const keys = Object.keys(value).sort();
    return `map[${keys.map((k) => `${k}:${goFormat(value[k], depth + 1)}`).join(" ")}]`;
  }
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

// --- evaluation -------------------------------------------------------------

/** Why a step produced nothing, so "matched nothing" can name the cause. */
export interface Trace {
  /** The step that emptied the result set, e.g. `.annotationz` or `[7]`. */
  step: string;
  /** What it was applied to: an object, a list, or a scalar. */
  shape: "object" | "list" | "scalar";
  /** Keys present on the object it was applied to, capped. */
  available: string[];
  /** Length, when it was applied to a list. */
  length?: number;
}

interface EvalState {
  beginRange: number;
  inRange: number;
  endRange: number;
  lastEnd: PathNode | null;
  steps: number;
  /** First step that turned a non-empty set into an empty one. */
  trace: Trace | null;
  /** True when a wildcard or `..` expanded an object, whose order Go randomises. */
  mapExpanded: boolean;
  /** True when a field was asked for on a list, the missing-`[*]` mistake. */
  fieldOnList: string | null;
}

class EvalFailure extends Error {}

// Declared as a function rather than a const arrow on purpose: TypeScript only
// narrows control flow through a never-returning call when it can see the
// signature at the call site, and an arrow assigned to an untyped const does
// not qualify. Without that, every `if (!Array.isArray(value)) evalFail(...)`
// leaves `value` unnarrowed below it.
function evalFail(message: string): never {
  throw new EvalFailure(message);
}

const keysOf = (values: unknown[]): string[] => {
  const out: string[] = [];
  for (const value of values) {
    if (!isPlainObject(value)) continue;
    for (const key of Object.keys(value)) {
      if (!out.includes(key)) out.push(key);
      if (out.length >= 40) return out;
    }
  }
  return out;
};

const shapeOf = (values: unknown[]): Trace["shape"] => {
  for (const value of values) {
    if (isPlainObject(value)) return "object";
    if (Array.isArray(value)) return "list";
  }
  return "scalar";
};

const noteEmpty = (st: EvalState, step: string, input: unknown[]): void => {
  if (st.trace !== null || input.length === 0) return;
  const shape = shapeOf(input);
  const first = input.find((v) => Array.isArray(v));
  st.trace = {
    step,
    shape,
    available: keysOf(input),
    length: Array.isArray(first) ? first.length : undefined,
  };
};

const walk = (input: unknown[], node: PathNode, st: EvalState): unknown[] => {
  st.steps += 1;
  if (st.steps > MAX_WALK_STEPS) {
    evalFail(
      "the expression expanded past the limit this page will evaluate. A recursive descent combined with a wildcard over a large document is the usual cause.",
    );
  }

  switch (node.kind) {
    case "list":
      return evalList(input, node.nodes, st);
    case "text":
      return [node.text];
    case "int":
    case "float":
      return [node.value];
    case "bool":
      return [node.value];
    case "field":
      return evalField(input, node.name, st);
    case "wildcard":
      return evalWildcard(input, st);
    case "recursive":
      return evalRecursive(input, st, 0);
    case "array":
      return evalArray(input, node, st);
    case "union":
      return evalUnion(input, node, st);
    case "filter":
      return evalFilter(input, node, st);
    case "identifier":
      return evalIdentifier(input, node, st);
  }
};

const evalList = (input: unknown[], nodes: PathNode[], st: EvalState): unknown[] => {
  let cur = input;
  for (const node of nodes) cur = walk(cur, node, st);
  return cur;
};

const evalField = (input: unknown[], name: string, st: EvalState): unknown[] => {
  // Go looks for a field on structs and maps only, so a list yields nothing at
  // all. That is the missing `[*]` mistake and it is silent. Only recorded when
  // the field was applied to a single list, because a recursive descent puts
  // every list in the document into the input and would otherwise trip it.
  if (st.fieldOnList === null && input.length === 1 && Array.isArray(input[0])) {
    st.fieldOnList = name;
  }

  const results: unknown[] = [];
  for (const value of input) {
    if (value === null || value === undefined) continue;
    if (!isPlainObject(value)) continue;
    if (own(value, name)) results.push(value[name]);
  }
  // allowMissingKeys is true, so an absent key is not an error. It is the
  // entire reason a typo in a jsonpath prints nothing and exits 0.
  if (results.length === 0) noteEmpty(st, `.${name}`, input);
  return results;
};

const pushLimited = (results: unknown[], value: unknown): void => {
  if (results.length >= MAX_RESULTS) {
    evalFail(
      `the expression matched more than ${MAX_RESULTS} values, which is past the limit this page will evaluate.`,
    );
  }
  results.push(value);
};

const evalWildcard = (input: unknown[], st: EvalState): unknown[] => {
  const results: unknown[] = [];
  for (const value of input) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) pushLimited(results, item);
      continue;
    }
    if (isPlainObject(value)) {
      const keys = Object.keys(value);
      if (keys.length > 1) st.mapExpanded = true;
      for (const key of keys) pushLimited(results, value[key]);
    }
    // Strings are deliberately skipped. Go would yield one byte per character,
    // which contributes nothing to any following step and is never what
    // anybody meant by `*`.
  }
  if (results.length === 0) noteEmpty(st, ".*", input);
  return results;
};

const evalRecursive = (input: unknown[], st: EvalState, depth: number): unknown[] => {
  if (depth > MAX_RECURSION_DEPTH) {
    evalFail(
      `the document nests deeper than ${MAX_RECURSION_DEPTH} levels, which is past the limit this page will walk.`,
    );
  }
  const results: unknown[] = [];
  for (const value of input) {
    if (value === null || value === undefined) continue;

    // Go includes any value that has children, itself plus everything under
    // it. A non-empty string has children (its bytes), so it is included but
    // never descended into: the bytes have no fields and change no answer.
    if (typeof value === "string") {
      if (value.length > 0) pushLimited(results, value);
      continue;
    }

    let children: unknown[] = [];
    if (Array.isArray(value)) {
      children = value;
    } else if (isPlainObject(value)) {
      const keys = Object.keys(value);
      if (keys.length > 1) st.mapExpanded = true;
      children = keys.map((key) => value[key]);
    }
    if (children.length === 0) continue;

    pushLimited(results, value);
    for (const nested of evalRecursive(children, st, depth + 1)) {
      pushLimited(results, nested);
    }
  }
  return results;
};

const evalArray = (
  input: unknown[],
  node: Extract<PathNode, { kind: "array" }>,
  st: EvalState,
): unknown[] => {
  const results: unknown[] = [];
  for (const value of input) {
    if (value === null || value === undefined) continue;
    if (!Array.isArray(value)) {
      // kubectl errors here rather than printing nothing, so a subscript on a
      // mapping is one of the few loud failures in the dialect.
      evalFail(`${isPlainObject(value) ? "map[string]interface {}" : typeof value} is not array or slice`);
    }

    const length = value.length;
    let from = node.params[0].known ? node.params[0].value : 0;
    if (from < 0) from += length;
    let to = node.params[1].known ? node.params[1].value : length;
    if (to < 0 || (to === 0 && node.params[1].derived)) to += length;

    if (to === from) continue;
    if (from >= length || from < 0) {
      evalFail(`array index out of bounds: index ${from}, length ${length}`);
    }
    if (to > length || to < 0) {
      evalFail(`array index out of bounds: index ${to - 1}, length ${length}`);
    }
    if (from > to) {
      evalFail(`starting index ${from} is greater than ending index ${to}`);
    }

    let step = 1;
    if (node.params[2].known) {
      if (node.params[2].value <= 0) evalFail("step must be > 0");
      step = node.params[2].value;
    }
    for (let i = from; i < to; i += step) pushLimited(results, value[i]);
  }
  if (results.length === 0) noteEmpty(st, node.source, input);
  return results;
};

const evalUnion = (
  input: unknown[],
  node: Extract<PathNode, { kind: "union" }>,
  st: EvalState,
): unknown[] => {
  const results: unknown[] = [];
  for (const branch of node.branches) {
    for (const value of evalList(input, branch, st)) pushLimited(results, value);
  }
  return results;
};

/** Go's basicKind, which decides whether two values can be compared at all. */
type BasicKind = "bool" | "int" | "float" | "string";

const basicKind = (value: unknown): BasicKind | null => {
  if (typeof value === "boolean") return "bool";
  if (typeof value === "string") return "string";
  if (typeof value === "number") {
    // A whole JSON number arrives as int64 in kubectl and a fractional one as
    // float64, and the forked text/template refuses to compare the two kinds.
    return Number.isInteger(value) ? "int" : "float";
  }
  return null;
};

export const FILTER_OPERATORS = ["==", "!=", "<", "<=", ">", ">="];

const compare = (op: string, left: unknown, right: unknown): boolean => {
  const k1 = basicKind(left);
  const k2 = basicKind(right);
  if (k1 === null || k2 === null) {
    evalFail("invalid type for comparison");
  }
  if (k1 !== k2) {
    evalFail("incompatible types for comparison");
  }
  if (op === "==") return left === right;
  if (op === "!=") return left !== right;
  if (k1 === "bool") {
    evalFail("invalid type for comparison");
  }
  const a = left as number | string;
  const b = right as number | string;
  if (op === "<") return a < b;
  if (op === "<=") return a <= b;
  if (op === ">") return a > b;
  if (op === ">=") return a >= b;
  return evalFail(`unrecognized filter operator ${op}`);
};

const evalFilter = (
  input: unknown[],
  node: Extract<PathNode, { kind: "filter" }>,
  st: EvalState,
): unknown[] => {
  const results: unknown[] = [];
  for (const value of input) {
    if (!Array.isArray(value)) {
      evalFail(`${goFormat(value)} is not array or slice and cannot be filtered`);
    }
    for (const item of value) {
      const lefts = evalList([item], node.left, st);

      if (node.op === "exists") {
        if (lefts.length > 0) pushLimited(results, item);
        continue;
      }

      if (lefts.length === 0) continue;
      if (lefts.length > 1) evalFail("can only compare one element at a time");
      const rights = evalList([item], node.right, st);
      if (rights.length === 0) continue;
      if (rights.length > 1) evalFail("can only compare one element at a time");

      if (compare(node.op, lefts[0], rights[0])) pushLimited(results, item);
    }
  }
  if (results.length === 0) noteEmpty(st, node.source, input);
  return results;
};

const evalIdentifier = (
  input: unknown[],
  node: Extract<PathNode, { kind: "identifier" }>,
  st: EvalState,
): unknown[] => {
  if (node.name === "range") {
    st.beginRange += 1;
    return input;
  }
  if (node.name === "end") {
    if (st.inRange > 0) {
      st.endRange += 1;
      return input;
    }
    return evalFail("not in range, nothing to end");
  }
  return evalFail(`unrecognized identifier ${node.name}`);
};

export interface PrintGroup {
  values: unknown[];
  /**
   * True when the group is only literal output: text outside the braces, or a
   * group holding nothing but quoted strings. Tracked because a separator is
   * not a match, and counting `{"\n"}` as a matched value would make a
   * three-row range report twelve results.
   */
  literal: boolean;
}

const isLiteralNode = (node: PathNode): boolean =>
  node.kind === "text" ||
  (node.kind === "list" &&
    node.nodes.length > 0 &&
    node.nodes.every((n) => n.kind === "text"));

/**
 * A port of FindResults, range bookkeeping included. Each top-level group is
 * evaluated against the root, and each group's results become one print group,
 * which is what makes the values inside a group space-separated and the groups
 * themselves run together with no separator at all.
 */
const findResults = (
  data: unknown,
  nodes: PathNode[],
  st: EvalState,
): PrintGroup[] => {
  const full: PrintGroup[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const results = walk([data], node, st);

    if (st.endRange > 0 && st.endRange <= st.inRange) {
      st.endRange -= 1;
      st.lastEnd = node;
      break;
    }

    if (st.beginRange > 0) {
      st.beginRange -= 1;
      st.inRange += 1;
      const body = nodes.slice(i + 1);
      if (results.length > 0) {
        for (const value of results) {
          for (const group of findResults(value, body, st)) full.push(group);
        }
      } else {
        // An empty range still has to run its body once, so the position
        // advances past the matching end. Nothing is printed.
        findResults(null, body, st);
      }
      st.inRange -= 1;
      for (let k = i + 1; k < nodes.length; k++) {
        if (nodes[k] === st.lastEnd) {
          i = k;
          break;
        }
      }
      continue;
    }

    full.push({ values: results, literal: isLiteralNode(node) });
  }

  return full;
};

export interface EvaluateResult {
  /** Exactly the bytes kubectl would write to stdout. */
  output: string;
  /** One entry per print group, in order. */
  groups: PrintGroup[];
  /** Every matched value, flattened, separators excluded. */
  values: unknown[];
  /** How many values the widest single print group held. */
  widestGroup: number;
  /** How many groups were nothing but literal output. */
  literalGroups: number;
  /** The message kubectl would print, when kubectl would fail. */
  error?: string;
  trace: Trace | null;
  mapExpanded: boolean;
  fieldOnList: string | null;
  truncated: boolean;
}

export const evaluateJsonPath = (
  nodes: PathNode[],
  data: unknown,
): EvaluateResult => {
  const st: EvalState = {
    beginRange: 0,
    inRange: 0,
    endRange: 0,
    lastEnd: null,
    steps: 0,
    trace: null,
    mapExpanded: false,
    fieldOnList: null,
  };

  let groups: PrintGroup[] = [];
  let error: string | undefined;

  try {
    groups = findResults(data, nodes, st);
  } catch (err) {
    error =
      err instanceof EvalFailure || err instanceof Error
        ? err.message
        : String(err);
    groups = [];
  }

  let output = "";
  let truncated = false;
  let widestGroup = 0;
  let literalGroups = 0;
  const values: unknown[] = [];

  for (const group of groups) {
    if (group.literal) {
      literalGroups += 1;
    } else {
      widestGroup = Math.max(widestGroup, group.values.length);
    }
    for (let i = 0; i < group.values.length; i++) {
      if (!group.literal) values.push(group.values[i]);
      if (output.length < MAX_OUTPUT) {
        output += goFormat(group.values[i]);
        if (i !== group.values.length - 1) output += " ";
      } else {
        truncated = true;
      }
    }
  }

  return {
    output,
    groups,
    values,
    widestGroup,
    literalGroups,
    error,
    trace: st.trace,
    mapExpanded: st.mapExpanded,
    fieldOnList: st.fieldOnList,
    truncated,
  };
};

// --- input splitting --------------------------------------------------------

interface Split {
  expression: string;
  /** 1-based line the expression was taken from. */
  line: number;
  /** 1-based column the expression starts at, so a parse error points at it. */
  column: number;
  document: string;
  /** Lines before the document, added to the document parser's line numbers. */
  offset: number;
}

const MARKER = /jsonpath\s*=\s*/;

const stripQuotes = (text: string): { text: string; shift: number } => {
  const trimmed = text.trim();
  const quote = trimmed[0];
  if (
    (quote === "'" || quote === '"') &&
    trimmed.length >= 2 &&
    trimmed[trimmed.length - 1] === quote
  ) {
    return { text: trimmed.slice(1, -1), shift: 1 };
  }
  return { text: trimmed, shift: 0 };
};

/** Lines that can only be the start of a pasted document, never an expression. */
const looksLikeDocument = (line: string): boolean =>
  /^\{\s*("|\}|$)/.test(line) ||
  /^\[/.test(line) ||
  /^---\s*$/.test(line) ||
  /^-(\s|$)/.test(line) ||
  /^#/.test(line) ||
  /^["']?[A-Za-z_][\w.\-/]*["']?\s*:(\s|$)/.test(line);

const splitInput = (src: string): Split | null => {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length && (lines[index] ?? "").trim() === "") index += 1;
  if (index >= lines.length) return null;

  const raw = lines[index] ?? "";
  const document = lines.slice(index + 1).join("\n");
  const offset = index + 1;

  const marker = MARKER.exec(raw);
  if (marker) {
    const after = raw.slice(marker.index + marker[0].length);
    const { text, shift } = stripQuotes(after);
    const column =
      marker.index + marker[0].length + (after.length - after.trimStart().length) + shift + 1;
    return { expression: text, line: index + 1, column, document, offset };
  }

  const trimmed = raw.trim();
  const indent = raw.length - raw.trimStart().length;

  // A brace whose next character is not a quote is an action, not JSON. This
  // is what lets the first line be `{.items[*].metadata.name}` and the second
  // line be `{` opening the document.
  const isAction = /^\{[^"\s]/.test(trimmed) || /^\{\s*[^"\s}]/.test(trimmed);
  if (!isAction && !/^\.{1,2}[A-Za-z_*[]/.test(trimmed) && looksLikeDocument(trimmed)) {
    return null;
  }

  const { text, shift } = stripQuotes(trimmed);
  return {
    expression: text,
    line: index + 1,
    column: indent + shift + 1,
    document,
    offset,
  };
};

// --- findings ---------------------------------------------------------------

const finding = (
  id: string,
  severity: Finding["severity"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  extra: { line?: number; evidence?: string } = {},
): Finding => ({
  id,
  severity,
  lens: "validity",
  title,
  resource,
  detail,
  fix,
  line: extra.line,
  evidence: extra.evidence,
});

/** Every field name in a group, in order, for the unescaped-dot rule. */
const fieldRuns = (nodes: PathNode[]): string[][] => {
  const runs: string[][] = [];
  const walkNodes = (list: PathNode[]) => {
    let run: string[] = [];
    for (const node of list) {
      if (node.kind === "field") {
        run.push(node.name);
        continue;
      }
      if (run.length > 0) {
        runs.push(run);
        run = [];
      }
      if (node.kind === "list") walkNodes(node.nodes);
      if (node.kind === "union") for (const branch of node.branches) walkNodes(branch);
      if (node.kind === "filter") {
        walkNodes(node.left);
        walkNodes(node.right);
      }
    }
    if (run.length > 0) runs.push(run);
  };
  walkNodes(nodes);
  return runs;
};

/** The fields whose values are a flat map of dotted keys. */
const DOTTED_KEY_PARENTS = new Set(["annotations", "labels", "matchLabels", "nodeSelector"]);

const collectFilters = (nodes: PathNode[]): Extract<PathNode, { kind: "filter" }>[] => {
  const out: Extract<PathNode, { kind: "filter" }>[] = [];
  const visit = (list: PathNode[]) => {
    for (const node of list) {
      if (node.kind === "filter") {
        out.push(node);
        visit(node.left);
        visit(node.right);
        continue;
      }
      if (node.kind === "list") visit(node.nodes);
      if (node.kind === "union") for (const branch of node.branches) visit(branch);
    }
  };
  visit(nodes);
  return out;
};

const countIdentifiers = (nodes: PathNode[], name: string): number => {
  let total = 0;
  const visit = (list: PathNode[]) => {
    for (const node of list) {
      if (node.kind === "identifier" && node.name === name) total += 1;
      if (node.kind === "list") visit(node.nodes);
    }
  };
  visit(nodes);
  return total;
};

const hasLiteralText = (nodes: PathNode[]): boolean => {
  for (const node of nodes) {
    if (node.kind === "text") return true;
    if (node.kind === "list" && node.nodes.some((n) => n.kind === "text")) return true;
  }
  return false;
};

/** Cheap bounded edit distance, used only to suggest a nearby key. */
const closeEnough = (a: string, b: string): boolean => {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, i) => i);
  for (let i = 1; i < rows; i++) {
    const current = [i];
    for (let j = 1; j < cols; j++) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return (previous[cols - 1] ?? 99) <= 2;
};

/** What would have matched instead, when we can say so honestly. */
const nearest = (step: string, available: string[]): string[] => {
  const wanted = step.replace(/^\./, "");
  if (wanted === "") return [];
  const lower = wanted.toLowerCase();
  const hits = available.filter(
    (key) =>
      key !== wanted &&
      (key.toLowerCase() === lower ||
        key.split(/[./]/)[0] === wanted ||
        key.startsWith(`${wanted}.`) ||
        closeEnough(key, wanted)),
  );
  return hits.slice(0, 4);
};

// --- the analyzer -----------------------------------------------------------

const nothingToCheck = (title: string, detail: string): AnalysisResult => ({
  verdict: { ok: false, title, detail },
  findings: [],
});

const analyze = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return nothingToCheck(
      "Nothing to check",
      "Put the JSONPath expression on the first line, then paste the JSON or YAML it should run against underneath.",
    );
  }

  if (src.length > MAX_DOCUMENT) {
    return nothingToCheck(
      "That input is too large",
      `This page evaluates up to ${Math.round(MAX_DOCUMENT / 1_000_000)} MB in the browser. Narrow the kubectl get down to one namespace or one object.`,
    );
  }

  const split = splitInput(src);
  if (!split) {
    return nothingToCheck(
      "No JSONPath expression found",
      "The first line is read as the expression and everything under it as the document, and the first line here is the start of a document. Put the expression on its own first line, with or without a jsonpath= prefix.",
    );
  }

  if (split.expression.length > MAX_EXPRESSION) {
    return nothingToCheck(
      "That expression is too long",
      `The first line is read as the expression and it is ${split.expression.length} characters. kubectl templates are short: if the document ended up on line one, move it below the expression.`,
    );
  }

  const findings: Finding[] = [];
  const expression = split.expression;
  const parsed = parseJsonPath(expression);

  // --- expression lint, which runs whether or not there is a document -------

  if (/&&|\|\|/.test(expression)) {
    findings.push(
      finding(
        "JSONPATH_FILTER_LOGIC",
        "high",
        "kubectl filters have no && or ||",
        expression,
        "A filter is exactly one comparison. There is no AND, no OR and no grouping, so the parser stops at the ampersand with an unrecognized character error. Most JSONPath libraries do support this, which is why the expression looks reasonable.",
        "Chain two filters instead, as in [?(@.a==\"x\")] applied to a result that a previous filter already narrowed, or pipe -o json into jq when the condition genuinely needs two clauses.",
        { line: split.line },
      ),
    );
  }

  if (/=~/.test(expression)) {
    findings.push(
      finding(
        "JSONPATH_FILTER_REGEX",
        "high",
        "kubectl filters cannot match a regular expression",
        expression,
        "=~ is not part of this dialect. The operator is read as a bare = and the evaluation fails with an unrecognized filter operator, so nothing is printed and nothing explains why.",
        "Use jq for pattern matching: kubectl get pods -o json | jq -r '.items[] | select(.metadata.name | test(\"^web-\")).metadata.name'.",
        { line: split.line },
      ),
    );
  }

  for (const key of parsed.notes.doubleQuotedKeys) {
    findings.push(
      finding(
        "JSONPATH_BRACKET_DOUBLE_QUOTE",
        "high",
        `["${key}"] has to be written ['${key}']`,
        expression,
        "The bracket key form is matched against a single-quote-only pattern in kubectl's parser. A double-quoted key falls through to the array-subscript pattern, does not match that either, and is rejected as an invalid array index.",
        `Write ['${key}'] with single quotes. Under a Windows shell, quote the whole template with double quotes so the single quotes survive.`,
        { line: split.line },
      ),
    );
  }

  for (const bracket of parsed.notes.bracketKeys) {
    const dotted = /(^|[^\\])\./.test(bracket.raw);
    const keyish =
      bracket.raw.includes("/") || DOTTED_KEY_PARENTS.has(bracket.after);
    if (dotted && keyish) {
      const fixed = bracket.raw.replace(/(^|[^\\])\./g, "$1\\.");
      findings.push(
        finding(
          "JSONPATH_BRACKET_UNESCAPED_DOT",
          "high",
          `The dots in ['${bracket.raw}'] are path separators, not part of the key`,
          expression,
          "This is the difference that catches everyone: the bracket form is not a quoted literal. kubectl re-parses the contents as a path, so ['app.kubernetes.io/name'] asks for .app then .kubernetes then .io/name and matches nothing.",
          `Escape every dot inside the brackets: ['${fixed}'].`,
          { line: split.line },
        ),
      );
    }
  }

  // Keys already reported through the bracket rule, so one mistake written as
  // ['a.b'] does not produce two findings saying the same thing.
  const bracketReported = new Set(
    parsed.notes.bracketKeys.map((b) => b.raw.replace(/\\/g, "")),
  );

  for (const run of fieldRuns(parsed.nodes)) {
    for (let i = 0; i < run.length - 2; i++) {
      const parent = run[i] ?? "";
      if (!DOTTED_KEY_PARENTS.has(parent)) continue;
      const key = run.slice(i + 1).join(".");
      if (bracketReported.has(key)) break;
      findings.push(
        finding(
          "JSONPATH_UNESCAPED_DOT",
          "high",
          `The dots in ${parent}.${key} are being read as path separators`,
          expression,
          `${parent} is a flat map of strings, so it has no nested levels for a path to descend into. Every dot after it belongs to the key and has to be escaped, or kubectl looks for a field called ${run[i + 1]} and prints nothing.`,
          `Write .${parent}.${key.replace(/\./g, "\\.")} with a backslash before each dot, or .${parent}['${key.replace(/\./g, "\\.")}'].`,
          { line: split.line },
        ),
      );
      break;
    }
  }

  if (/(^|[^\\])\\[nt]/.test(expression) && !/["'][^"']*\\[nt]/.test(expression)) {
    findings.push(
      finding(
        "JSONPATH_LITERAL_ESCAPE",
        "medium",
        "A \\n or \\t outside the braces is two literal characters",
        expression,
        "Text outside the braces is copied to stdout byte for byte, with no escape processing at all. A trailing \\n written outside a brace group prints a backslash and the letter n, so every row of your output runs onto one line.",
        'Move the separator inside its own brace group as a quoted string: {"\\n"} and {"\\t"}.',
        { line: split.line },
      ),
    );
  }

  if (/\s/.test(expression)) {
    findings.push(
      finding(
        "JSONPATH_SHELL_QUOTING",
        "info",
        "This template contains a space, which decides how you have to quote it",
        expression,
        "In bash and zsh the whole template goes in single quotes, so the double quotes around \\n survive. cmd.exe and PowerShell do not strip single quotes, so the same command sends kubectl a template with literal quote characters in it and the parse fails.",
        "bash and zsh: -o jsonpath='{range .items[*]}{.metadata.name}{\"\\n\"}{end}'. PowerShell and cmd: -o jsonpath=\"{range .items[*]}{.metadata.name}{'\\n'}{end}\".",
        { line: split.line },
      ),
    );
  }

  const hasAction = parsed.nodes.some((node) => node.kind === "list");
  if (!hasAction && parsed.error === undefined) {
    findings.push(
      finding(
        "JSONPATH_NO_BRACES",
        "high",
        "The expression has no braces, so kubectl treats all of it as literal text",
        expression,
        "kubectl's templates are brace-delimited and anything outside a brace group is copied to stdout unchanged. So this does not evaluate: kubectl prints your expression back to you verbatim and exits 0, which reads exactly like a tool that ignored the flag.",
        `Wrap the path in braces: {${expression.trim()}}.`,
        { line: split.line },
      ),
    );
  }

  const ranges = countIdentifiers(parsed.nodes, "range");
  const ends = countIdentifiers(parsed.nodes, "end");

  if (ranges > ends) {
    findings.push(
      finding(
        "JSONPATH_RANGE_NO_END",
        "high",
        `${ranges === 1 ? "The range block is" : `${ranges - ends} range blocks are`} never closed with {end}`,
        expression,
        "range and end are two separate brace groups, not a block the parser balances for you. Without the matching {end} the loop body is never bounded, so the template does not iterate the way it reads and the output has no relationship to the rows you expected.",
        "Add {end} as the last group: {range .items[*]}{.metadata.name}{\"\\n\"}{end}.",
        { line: split.line },
      ),
    );
  }

  if (ends > ranges) {
    findings.push(
      finding(
        "JSONPATH_END_NO_RANGE",
        "high",
        "{end} appears without a {range} to close",
        expression,
        "kubectl fails outright here with \"not in range, nothing to end\", which is one of the few loud errors in this dialect.",
        "Remove the stray {end}, or add the {range ...} group it was meant to close.",
        { line: split.line },
      ),
    );
  }

  if (ranges > 0 && ranges === ends && !hasLiteralText(parsed.nodes)) {
    findings.push(
      finding(
        "JSONPATH_RANGE_NO_SEPARATOR",
        "medium",
        "This range emits nothing between iterations",
        expression,
        "Each brace group is printed as its own batch and nothing at all is inserted between batches, so a range with no literal in it concatenates every iteration into one unbroken string. This is not the same as the space you get from a plain wildcard, which separates values inside a single batch.",
        'Add the separators explicitly: {range .items[*]}{.metadata.name}{"\\t"}{.status.phase}{"\\n"}{end}.',
        { line: split.line },
      ),
    );
  }

  for (const filter of collectFilters(parsed.nodes)) {
    if (filter.op === "exists" || FILTER_OPERATORS.includes(filter.op)) continue;
    findings.push(
      finding(
        "JSONPATH_FILTER_OPERATOR",
        "high",
        `${filter.op} is not a kubectl filter operator`,
        filter.source,
        `The parser accepts any run of ! < > = characters as an operator and only the evaluator rejects it, so ${filter.op} parses cleanly and then fails with "unrecognized filter operator ${filter.op}". The six it knows are == != < <= > >=.`,
        filter.op === "="
          ? "Use == for equality. A single = is the most common version of this and the error never mentions the extra character."
          : "Use one of == != < <= > >=.",
        { line: split.line },
      ),
    );
  }

  // --- the expression has to parse before anything can be evaluated ---------

  if (parsed.error) {
    const column = split.column + Math.min(parsed.error.offset, expression.length);
    return {
      verdict: {
        ok: false,
        title: "kubectl would refuse this expression",
        detail: `${parsed.error.message}. kubectl reports this before it reads any input, as "error: error parsing jsonpath ${expression}".`,
        line: split.line,
        column,
        excerpt: buildExcerpt(src, split.line, column),
      },
      findings,
    };
  }

  if (expression.trim() === "") {
    return nothingToCheck(
      "No JSONPath expression found",
      "The first line carries a jsonpath= prefix with nothing after it. Put the template there, braces included.",
    );
  }

  // An expression with no braces is not evaluated at all, so there is nothing
  // to run against the document. Returning here keeps the verdict honest: a
  // green "matched 1 value" for an echoed string would be the wrong answer.
  if (!hasAction) {
    return {
      verdict: {
        ok: false,
        title: "kubectl would echo this back rather than evaluate it",
        detail: `Nothing here is inside braces, so all ${expression.length} characters are literal output. kubectl prints them and exits 0, which is why this failure looks like the flag being ignored.`,
        line: split.line,
      },
      findings,
      formatted: expression,
      formattedLabel: "What kubectl prints",
      formattedApply: false,
      formattedNote:
        "The expression itself, verbatim. Text outside the braces is copied to stdout and never evaluated.",
    };
  }

  if (ranges !== ends) {
    return {
      verdict: {
        ok: false,
        title: ranges > ends ? "The range block is not closed" : "There is an {end} with no {range}",
        detail:
          ranges > ends
            ? "kubectl does not report an unclosed range as a syntax error, and what it prints is not the loop the template appears to describe. Add the matching {end} and run it again."
            : 'kubectl fails with "not in range, nothing to end".',
        line: split.line,
      },
      findings,
    };
  }

  // --- the document --------------------------------------------------------

  if (split.document.trim() === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to evaluate the expression against",
        detail:
          "The expression was read from line 1 and parses. Paste the document under it, as kubectl get ... -o json output or the equivalent YAML.",
        line: split.line,
      },
      findings,
    };
  }

  const looksJson = /^\s*[[{]/.test(split.document);
  let data: unknown;

  if (looksJson) {
    const document = parseJson(split.document);
    if (!document.verdict.ok) {
      const line =
        document.verdict.line === undefined
          ? undefined
          : document.verdict.line + split.offset;
      return {
        verdict: {
          ...document.verdict,
          line,
          excerpt:
            line === undefined
              ? undefined
              : buildExcerpt(src, line, document.verdict.column),
        },
        findings,
      };
    }
    data = document.value;
  } else {
    const document = parseYaml(split.document);
    if (!document.verdict.ok) {
      const line =
        document.verdict.line === undefined
          ? undefined
          : document.verdict.line + split.offset;
      return {
        verdict: {
          ...document.verdict,
          line,
          excerpt:
            line === undefined
              ? undefined
              : buildExcerpt(src, line, document.verdict.column),
        },
        findings,
      };
    }
    const real = document.documents.filter((d) => d !== null && d !== undefined);
    if (real.length === 0) {
      return {
        verdict: {
          ok: false,
          title: "The document is empty",
          detail: "It parses as YAML, but there is nothing in it to match against.",
        },
        findings,
      };
    }
    // kubectl reads one object at a time. A multi-document paste is closest to
    // `kubectl get -o json` on a list, so the documents become the items of one.
    data =
      real.length === 1
        ? real[0]
        : { apiVersion: "v1", kind: "List", items: real };
    if (real.length > 1) {
      findings.push(
        finding(
          "JSONPATH_MULTI_DOCUMENT",
          "info",
          `${real.length} YAML documents were wrapped in a v1 List`,
          "document",
          "kubectl evaluates one object per template run, and a multi-object get gives you a List with the objects under .items. That is what these documents were turned into, so .items[*] works the way it would against real kubectl output.",
          "Nothing to fix. If you meant to test against a single object, paste one document.",
        ),
      );
    }
  }

  // --- evaluate ------------------------------------------------------------

  const result = evaluateJsonPath(parsed.nodes, data);

  if (result.error) {
    // Suppressed when a rule above already named the exact cause, because two
    // findings for one mistake reads as two mistakes.
    const alreadyNamed = findings.some((f) => f.id === "JSONPATH_FILTER_OPERATOR");
    if (!alreadyNamed) {
      findings.push(
        finding(
          "JSONPATH_EVALUATION_ERROR",
          "high",
          "kubectl exits non-zero on this expression",
          expression,
          `The evaluator stops with "${result.error}". This is one of the cases the dialect does report: an out-of-range subscript, a subscript on something that is not a list, a comparison between two different types, or an operator the filter does not know.`,
          "Fix the step named in the message. An index past the end of a list is an error here, not an empty result, so a slice such as [0:3] over two items also fails.",
          { line: split.line },
        ),
      );
    }
    return {
      verdict: {
        ok: false,
        title: "kubectl would fail with an error",
        detail: `error executing jsonpath "${expression}": ${result.error}`,
        line: split.line,
      },
      findings,
    };
  }

  const matched = result.values.length;

  if (matched === 0) {
    const trace = result.trace;
    const suggestions = trace ? nearest(trace.step, trace.available) : [];
    const evidence = trace
      ? trace.shape === "object"
        ? `${trace.step} matched nothing.\nkeys present at that point: ${trace.available.slice(0, 12).join(", ") || "(none)"}`
        : trace.shape === "list"
          ? `${trace.step} was applied to a list of ${trace.length ?? 0} items.`
          : `${trace.step} was applied to a scalar, which has no fields.`
      : undefined;

    if (trace && trace.shape === "list" && result.fieldOnList) {
      findings.push(
        finding(
          "JSONPATH_LIST_NEEDS_INDEX",
          "high",
          `.${result.fieldOnList} was asked for on a list`,
          expression,
          "A field step only looks inside a mapping. Applied to a list it matches nothing at all rather than mapping over the elements, which is the opposite of what most JSONPath libraries do and is why a path copied from one of them prints nothing here.",
          `Add a subscript before the field: [*].${result.fieldOnList} for every element, or [0].${result.fieldOnList} for the first.`,
          { line: split.line },
        ),
      );
    }

    findings.push(
      finding(
        "JSONPATH_NO_MATCH",
        "high",
        "The expression matched nothing, and kubectl would not tell you",
        expression,
        `kubectl runs with --allow-missing-template-keys=true by default, so a field that does not exist is not an error. It prints an empty line and exits 0, which is indistinguishable from a field that exists and is empty.${
          suggestions.length > 0
            ? ` The nearest key that does exist is ${suggestions.map((s) => `"${s}"`).join(" or ")}.`
            : ""
        }`,
        suggestions.length > 0
          ? (suggestions[0] ?? "").includes(".")
            ? `The key is ${suggestions[0]}, and every dot in it has to be escaped: ${(suggestions[0] ?? "").replace(/\./g, "\\.")}.`
            : `Use ${suggestions[0]} instead.`
          : "Work outwards from the root one step at a time until the output stops being empty, or pass --allow-missing-template-keys=false so kubectl reports the missing field instead of printing nothing.",
        { line: split.line, evidence },
      ),
    );

    return {
      verdict: {
        ok: false,
        title:
          result.output === ""
            ? "kubectl would print nothing and exit 0"
            : "kubectl would print only the separators and exit 0",
        detail: trace
          ? `No value matched. The expression stops producing values at ${trace.step}.`
          : "No value matched. kubectl treats a missing key as an empty result rather than an error, so this is silent on the command line.",
        line: split.line,
      },
      findings,
      formatted: result.output,
      formattedLabel: "What kubectl prints",
      formattedApply: false,
      formattedNote:
        result.output === ""
          ? "Empty. Not an error, not a warning, and exit status 0, which is why a typo in a jsonpath survives into a script."
          : `${result.output.length} characters, all of them from the literal separators in the template. Every value step matched nothing, and the exit status is still 0.`,
    };
  }

  // --- the shape of the output, which is the other half of the answer ------

  const structural = result.values.length === 1 ? result.values[0] : result.values;

  const crowded = result.widestGroup > 1;

  findings.push(
    finding(
      "JSONPATH_OUTPUT_NOT_JSON",
      crowded ? "medium" : "info",
      crowded
        ? `${result.widestGroup} values come out of one brace group, space separated`
        : "The output is text, not JSON",
      expression,
      crowded
        ? "Values inside one brace group are joined with a single space and nothing is written between groups. There are no quotes and no brackets, so a value that itself contains a space is indistinguishable from two values, and splitting the output in a shell gives the wrong count."
        : "The value is written with Go's default formatting and no quoting, so the output is not parseable JSON even when the value came from JSON.",
      crowded
        ? 'Emit one value per line with a range: {range .items[*]}{.metadata.name}{"\\n"}{end}. For machine-readable output use -o jsonpath-as-json, which prints the same values as a JSON array.'
        : "Use -o jsonpath-as-json when the output has to be parsed rather than read.",
      {
        line: split.line,
        evidence: `the values this expression matched:\n${JSON.stringify(structural, null, 2).slice(0, 4000)}`,
      },
    ),
  );

  const structuredHits = result.values.filter(
    (v) => Array.isArray(v) || isPlainObject(v),
  );
  if (structuredHits.length > 0) {
    const sample = structuredHits[0];
    findings.push(
      finding(
        "JSONPATH_GO_MAP_PRINTED",
        "medium",
        "The path stopped at an object, so the output is Go's map[...] syntax",
        expression,
        "The final value is printed with fmt.Fprint, which renders a mapping as map[key:value key:value] with the keys sorted and a list as [a b c]. It looks like a serialisation format and is not one: there is no quoting, so a value containing a space or a colon cannot be told from structure.",
        "Extend the path to the scalar you actually want, or use -o jsonpath-as-json if you need the object itself.",
        {
          line: split.line,
          evidence: `${goFormat(sample).slice(0, 600)}`,
        },
      ),
    );
  }

  if (result.mapExpanded) {
    findings.push(
      finding(
        "JSONPATH_MAP_ORDER",
        "medium",
        "A wildcard expanded a mapping, so the order of these values is not stable",
        expression,
        "Lists keep their order. Mappings do not: the evaluator iterates a Go map, and Go randomises map iteration order deliberately, so the same command against the same object prints the same values in a different order on the next run.",
        "Name the keys you want rather than starring a mapping, or sort the output downstream. Do not build a positional script on top of it.",
        { line: split.line },
      ),
    );
  }

  const nulls = result.values.filter((v) => v === null).length;
  if (nulls > 0) {
    findings.push(
      finding(
        "JSONPATH_NIL_PRINTED",
        "low",
        `${nulls === 1 ? "One matched value is" : `${nulls} matched values are`} JSON null, printed as <nil>`,
        expression,
        "A key that exists with a null value is a match, and it prints the literal string <nil> because that is how Go formats a nil interface. A key that does not exist prints nothing. Two different situations, and only one of them leaves a trace in the output.",
        "Treat <nil> in the output as a present-but-empty field rather than as an error string.",
        { line: split.line },
      ),
    );
  }

  const emptyOutput = result.output === "";

  return {
    verdict: {
      ok: true,
      title: emptyOutput
        ? `Matched ${matched} value${matched === 1 ? "" : "s"}, all of which print as nothing`
        : `kubectl would print ${result.output.length} character${result.output.length === 1 ? "" : "s"}`,
      detail: `${matched} value${matched === 1 ? "" : "s"} matched${
        result.literalGroups > 0
          ? `, plus ${result.literalGroups} literal separator${result.literalGroups === 1 ? "" : "s"} from the template`
          : ""
      }. ${
        emptyOutput
          ? "Every matched value is an empty string, so the command looks like it failed."
          : "The panel below is exactly what goes to stdout, byte for byte."
      }`,
      line: split.line,
    },
    findings,
    formatted: result.output,
    formattedLabel: "What kubectl prints",
    formattedApply: false,
    formattedNote: `${result.output.length} characters: ${
      (result.output.match(/\n/g) ?? []).length
    } newline${(result.output.match(/\n/g) ?? []).length === 1 ? "" : "s"}, ${
      (result.output.match(/\t/g) ?? []).length
    } tab${(result.output.match(/\t/g) ?? []).length === 1 ? "" : "s"}, ${
      result.output.endsWith("\n") ? "ends with a newline" : "no trailing newline"
    }. This is stdout, not JSON: -o jsonpath-as-json prints the matched values as a JSON array instead.${
      result.truncated ? " The output was truncated for display." : ""
    }`,
  };
};

/**
 * The workbench entry point. Wrapped, because the contract is that an analyzer
 * returns a failing verdict: a throw is caught by mountWorkbench and rendered
 * as "something went wrong while checking that input", which blames the site
 * and leaves the visitor with no answer at all.
 */
export const analyzeJsonPath = (src: string): AnalysisResult => {
  try {
    return analyze(src);
  } catch (err) {
    const verdict: Verdict = {
      ok: false,
      title: "Could not evaluate that expression",
      detail: `The expression and the document were read, and something in between went wrong: ${
        err instanceof Error ? err.message : String(err)
      }. That is a bug on this page rather than a problem with what you pasted.`,
    };
    return { verdict, findings: [] };
  }
};
