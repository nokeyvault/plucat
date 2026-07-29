// Go `text/template` with the Sprig functions Helm charts actually use.
//
// ## The honest scope, stated first because it is the whole risk here
//
// This is **a subset**, and the roadmap declined a Go template tester twice on
// the grounds that Go templates plus Sprig is a language runtime rather than a
// parser. That objection is correct in general and was overridden deliberately
// by the owner on 2026-07-29, with best-effort-with-warnings as the agreed
// shape. So the rule this file lives by is:
//
//   **Anything it does not implement is reported by name, at the position it
//   appeared, and never silently ignored.**
//
// A template engine that quietly drops a construct produces output that looks
// complete and is wrong, which is the single worst failure available to a tool
// like this. `unsupported` in the result is therefore not a footnote: the page
// leads with it.
//
// ## What is implemented
//
//   - actions: `{{ ... }}`, with `{{-` and `-}}` whitespace trimming
//   - pipelines: `{{ .Values.x | default "y" | quote }}`
//   - field access: `.Values.image.tag`, `.Chart.Name`, `$.Release.Name`
//   - variables: `{{ $x := .Values.a }}` and `{{ $x }}`
//   - `if` / `else if` / `else` / `end`, with Go's truthiness
//   - `range` over lists and maps, with `{{ range $k, $v := ... }}`
//   - `with`, which rebinds dot and skips on empty
//   - `define` / `template` / `include`, because every chart has a `_helpers.tpl`
//   - comparison and logic: eq ne lt le gt ge and or not
//   - about forty Sprig functions, listed in `SPRIG`
//
// ## What is not, and why each matters
//
//   - `printf` with Go's verb set beyond `%s` `%d` `%v` `%q`
//   - `tpl`, which evaluates a string as a template at render time
//   - `lookup`, which queries a live cluster and cannot work here at all
//   - `.Files`, which needs the chart's other files
//   - `block`, `range` over channels, and the reflection-shaped Sprig helpers
//
// `lookup` is the interesting one: it is not unimplemented, it is
// **unimplementable** in a browser with no cluster, and Helm itself returns an
// empty map for it during `helm template`. That is reported as its own kind of
// gap rather than as a missing feature.

import type { Finding } from "./findings";

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

export type TemplateValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | TemplateValue[]
  | { [key: string]: TemplateValue };

export interface RenderResult {
  output: string;
  /** Constructs this engine does not implement, by name and position. */
  unsupported: Array<{ what: string; line: number; detail: string }>;
  /** Fatal problems: the template could not be rendered past this point. */
  error?: { message: string; line: number };
}

// ---------------------------------------------------------------------------
// Go's truthiness, which is not JavaScript's
// ---------------------------------------------------------------------------

/**
 * Go's `text/template` treats these as false: false, 0, any nil pointer or
 * interface, and any array, slice, map or string of length zero.
 *
 * The difference from JavaScript that bites: an **empty map or slice is false**
 * in Go and `{}` and `[]` are both truthy in JavaScript. A Helm chart guarding
 * `{{ if .Values.resources }}` around a block relies on Go's rule, and getting
 * it wrong renders a block that should have been skipped.
 */
export const isTruthy = (value: TemplateValue): boolean => {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return Object.keys(value).length > 0;
};

// ---------------------------------------------------------------------------
// Sprig, the subset charts actually use
// ---------------------------------------------------------------------------

const toYamlValue = (value: TemplateValue, indent = 0): string => {
  const pad = " ".repeat(indent);
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") {
    // Quote where a bare scalar would be read as something else.
    if (value === "" || /^[\s]|[\s]$|^[-?:,[\]{}#&*!|>'"%@`]|: |^(true|false|null|yes|no|on|off)$|^-?\d/i.test(value)) {
      return JSON.stringify(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        const rendered = toYamlValue(item, indent + 2);
        return typeof item === "object" && item !== null
          ? `${pad}-\n${rendered}`
          : `${pad}- ${rendered}`;
      })
      .join("\n");
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  return entries
    .map(([key, item]) => {
      if (item !== null && typeof item === "object") {
        const rendered = toYamlValue(item, indent + 2);
        return Array.isArray(item) && item.length > 0
          ? `${pad}${key}:\n${rendered}`
          : `${pad}${key}:\n${rendered}`;
      }
      return `${pad}${key}: ${toYamlValue(item, 0)}`;
    })
    .join("\n");
};

const asString = (value: TemplateValue): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
};

const asNumber = (value: TemplateValue): number => {
  if (typeof value === "number") return value;
  const parsed = Number(asString(value));
  return Number.isFinite(parsed) ? parsed : 0;
};

/** A thrown template error, carrying the message Go would print. */
class TemplateError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(message);
    this.name = "TemplateError";
    this.line = line;
  }
}

export const SPRIG: Record<string, (args: TemplateValue[]) => TemplateValue> = {
  // strings
  upper: ([s]) => asString(s).toUpperCase(),
  lower: ([s]) => asString(s).toLowerCase(),
  title: ([s]) => asString(s).replace(/\b\w/g, (c) => c.toUpperCase()),
  trim: ([s]) => asString(s).trim(),
  trimAll: ([cut, s]) => asString(s).split(asString(cut)).join(""),
  trimPrefix: ([p, s]) => (asString(s).startsWith(asString(p)) ? asString(s).slice(asString(p).length) : asString(s)),
  trimSuffix: ([p, s]) => (asString(s).endsWith(asString(p)) ? asString(s).slice(0, -asString(p).length) : asString(s)),
  contains: ([sub, s]) => asString(s).includes(asString(sub)),
  hasPrefix: ([p, s]) => asString(s).startsWith(asString(p)),
  hasSuffix: ([p, s]) => asString(s).endsWith(asString(p)),
  replace: ([from, to, s]) => asString(s).split(asString(from)).join(asString(to)),
  repeat: ([n, s]) => asString(s).repeat(Math.max(0, Math.min(asNumber(n), 10000))),
  // `quote` wraps in double quotes; `squote` in single. Both are everywhere in
  // charts because an unquoted YAML scalar can change type.
  quote: (args) => args.map((a) => JSON.stringify(asString(a))).join(" "),
  squote: (args) => args.map((a) => `'${asString(a)}'`).join(" "),
  // The two indent helpers, and the difference that catches people: `nindent`
  // prepends a newline and `indent` does not.
  indent: ([n, s]) => asString(s).split("\n").map((l) => " ".repeat(asNumber(n)) + l).join("\n"),
  nindent: ([n, s]) => "\n" + asString(s).split("\n").map((l) => " ".repeat(asNumber(n)) + l).join("\n"),
  // `trunc` with a negative count takes from the end, which is how the 63-char
  // name helpers in every chart work.
  trunc: ([n, s]) => {
    const count = asNumber(n);
    const text = asString(s);
    return count < 0 ? text.slice(count) : text.slice(0, count);
  },
  substr: ([start, end, s]) => asString(s).slice(asNumber(start), asNumber(end)),
  split: ([sep, s]) => {
    const parts = asString(s).split(asString(sep));
    const out: Record<string, TemplateValue> = {};
    parts.forEach((p, i) => (out[`_${i}`] = p));
    return out;
  },
  splitList: ([sep, s]) => asString(s).split(asString(sep)),
  join: ([sep, list]) => (Array.isArray(list) ? list.map(asString).join(asString(sep)) : ""),
  cat: (args) => args.map(asString).join(" "),

  // defaults and emptiness, which is where Go's truthiness shows through
  default: ([fallback, value]) => (isTruthy(value) ? value : fallback),
  empty: ([value]) => !isTruthy(value),
  coalesce: (args) => args.find((a) => isTruthy(a)) ?? null,
  ternary: ([whenTrue, whenFalse, cond]) => (isTruthy(cond) ? whenTrue : whenFalse),
  required: ([message, value]) => {
    if (!isTruthy(value)) throw new TemplateError(asString(message), 0);
    return value;
  },

  // numbers
  add: (args) => args.reduce((sum: number, a) => sum + asNumber(a), 0),
  sub: ([a, b]) => asNumber(a) - asNumber(b),
  mul: (args) => args.reduce((product: number, a) => product * asNumber(a), 1),
  div: ([a, b]) => (asNumber(b) === 0 ? 0 : Math.trunc(asNumber(a) / asNumber(b))),
  mod: ([a, b]) => (asNumber(b) === 0 ? 0 : asNumber(a) % asNumber(b)),
  max: (args) => Math.max(...args.map(asNumber)),
  min: (args) => Math.min(...args.map(asNumber)),
  int: ([a]) => Math.trunc(asNumber(a)),
  float64: ([a]) => asNumber(a),

  // lists and maps
  first: ([list]) => (Array.isArray(list) && list.length > 0 ? list[0]! : null),
  last: ([list]) => (Array.isArray(list) && list.length > 0 ? list[list.length - 1]! : null),
  len: ([v]) =>
    v === null || v === undefined ? 0
      : typeof v === "string" ? v.length
        : Array.isArray(v) ? v.length
          : typeof v === "object" ? Object.keys(v).length : 0,
  keys: ([m]) => (m && typeof m === "object" && !Array.isArray(m) ? Object.keys(m).sort() : []),
  list: (args) => args,
  dict: (args) => {
    const out: Record<string, TemplateValue> = {};
    for (let i = 0; i + 1 < args.length; i += 2) out[asString(args[i])] = args[i + 1]!;
    return out;
  },
  get: ([m, key]) => (m && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, TemplateValue>)[asString(key)] ?? "" : ""),
  hasKey: ([m, key]) => Boolean(m && typeof m === "object" && !Array.isArray(m) && asString(key) in m),
  // `merge` is right-biased in Sprig: the FIRST argument wins, which is the
  // opposite of what most people assume from Object.assign.
  merge: (args) => {
    const out: Record<string, TemplateValue> = {};
    for (let i = args.length - 1; i >= 0; i--) {
      const a = args[i];
      if (a && typeof a === "object" && !Array.isArray(a)) Object.assign(out, a);
    }
    return out;
  },

  // encoding
  b64enc: ([s]) => btoa(unescape(encodeURIComponent(asString(s)))),
  b64dec: ([s]) => {
    try {
      return decodeURIComponent(escape(atob(asString(s))));
    } catch {
      return "";
    }
  },
  toJson: ([v]) => JSON.stringify(v ?? null),
  toPrettyJson: ([v]) => JSON.stringify(v ?? null, null, 2),
  toYaml: ([v]) => toYamlValue(v ?? null),

  // paths and names
  base: ([s]) => asString(s).split("/").pop() ?? "",
  dir: ([s]) => asString(s).split("/").slice(0, -1).join("/") || "/",
  kebabcase: ([s]) => asString(s).replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[_\s]+/g, "-").toLowerCase(),
  snakecase: ([s]) => asString(s).replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[-\s]+/g, "_").toLowerCase(),
  camelcase: ([s]) => asString(s).replace(/[-_\s]+(.)?/g, (_, c) => (c ? c.toUpperCase() : "")).replace(/^(.)/, (c) => c.toUpperCase()),
};

// `toString` is added through the index rather than as a property, because both
// as a key in the object literal and as a dotted assignment TypeScript resolves
// it against `Object.prototype.toString` and rejects the signature. Sprig really
// does provide it, so it belongs in the table.
(SPRIG as Record<string, (args: TemplateValue[]) => TemplateValue>)["toString"] =
  (args) => asString(args[0]);

/** Functions Helm provides that this engine cannot implement, and why. */
export const UNIMPLEMENTABLE: Record<string, string> = {
  lookup:
    "queries a live cluster, so it cannot work in a browser. Helm itself returns an empty map for it during `helm template`, so a chart depending on it renders differently under `template` and `install`.",
  tpl: "evaluates a string as a template at render time, which needs the full engine recursively over data this page does not have.",
  Files:
    "reads the chart's other files, and this page has one template rather than a chart directory.",
  getHostByName: "resolves DNS, which is a network call.",
  randAlphaNum: "is random, so its output would differ from the real render every time.",
  randAlpha: "is random, so its output would differ from the real render every time.",
  randNumeric: "is random, so its output would differ from the real render every time.",
  uuidv4: "is random, so its output would differ from the real render every time.",
  now: "reads the clock, so its output would differ from the real render every time.",
  genCA: "generates a certificate, which is both random and slow.",
  genSelfSignedCert: "generates a certificate, which is both random and slow.",
};

// ---------------------------------------------------------------------------
// Lexing
// ---------------------------------------------------------------------------

interface Chunk {
  kind: "text" | "action";
  text: string;
  line: number;
  trimLeft: boolean;
  trimRight: boolean;
}

const lex = (source: string): Chunk[] => {
  const chunks: Chunk[] = [];
  let pos = 0;
  let line = 1;

  while (pos < source.length) {
    const open = source.indexOf("{{", pos);
    if (open === -1) {
      chunks.push({ kind: "text", text: source.slice(pos), line, trimLeft: false, trimRight: false });
      break;
    }

    if (open > pos) {
      const text = source.slice(pos, open);
      chunks.push({ kind: "text", text, line, trimLeft: false, trimRight: false });
      line += (text.match(/\n/g) ?? []).length;
    }

    // A `{{/* ... */}}` comment.
    const close = source.indexOf("}}", open);
    if (close === -1) {
      throw new TemplateError("`{{` with no matching `}}`", line);
    }

    let body = source.slice(open + 2, close);
    const trimLeft = body.startsWith("-") && /^-\s/.test(body);
    const trimRight = body.endsWith("-") && /\s-$/.test(body);
    if (trimLeft) body = body.slice(1);
    if (trimRight) body = body.slice(0, -1);

    const actionLine = line;
    line += (source.slice(open, close + 2).match(/\n/g) ?? []).length;

    chunks.push({ kind: "action", text: body.trim(), line: actionLine, trimLeft, trimRight });
    pos = close + 2;
  }

  // Apply whitespace trimming, which is `{{-` eating preceding whitespace and
  // `-}}` eating following whitespace. Charts rely on this constantly to keep
  // generated YAML indented correctly.
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (chunk.kind !== "action") continue;
    if (chunk.trimLeft && i > 0 && chunks[i - 1]!.kind === "text") {
      chunks[i - 1]!.text = chunks[i - 1]!.text.replace(/\s+$/, "");
    }
    if (chunk.trimRight && i + 1 < chunks.length && chunks[i + 1]!.kind === "text") {
      chunks[i + 1]!.text = chunks[i + 1]!.text.replace(/^\s+/, "");
    }
  }

  return chunks;
};

// ---------------------------------------------------------------------------
// Expression evaluation
// ---------------------------------------------------------------------------

/** Split a pipeline on `|` that is not inside quotes or parentheses. */
const splitPipeline = (expr: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) {
      current += ch;
      if (ch === quote && expr[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "|" && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
};

/** Split arguments on whitespace outside quotes and parentheses. */
const splitArgs = (expr: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) {
      current += ch;
      if (ch === quote && expr[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      current += ch;
      continue;
    }
    if (/\s/.test(ch) && depth === 0) {
      if (current !== "") parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current !== "") parts.push(current);
  return parts;
};

interface Scope {
  dot: TemplateValue;
  root: TemplateValue;
  vars: Map<string, TemplateValue>;
  defines: Map<string, Chunk[]>;
}

const lookupPath = (base: TemplateValue, path: string[]): TemplateValue => {
  let current: TemplateValue = base;
  for (const segment of path) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, TemplateValue>)[segment];
  }
  return current;
};

const evaluateTerm = (
  term: string,
  scope: Scope,
  line: number,
  unsupported: RenderResult["unsupported"],
): TemplateValue => {
  const text = term.trim();
  if (text === "") return undefined;

  // Parenthesised sub-expression.
  if (text.startsWith("(") && text.endsWith(")")) {
    return evaluateExpression(text.slice(1, -1), scope, line, unsupported);
  }

  // Literals.
  if (/^"([^"\\]|\\.)*"$/.test(text)) return JSON.parse(text);
  if (/^`[^`]*`$/.test(text)) return text.slice(1, -1);
  if (/^'([^'\\]|\\.)*'$/.test(text)) return text.slice(1, -1);
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d*\.\d+$/.test(text)) return Number(text);
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "nil") return null;

  // `.` alone is dot itself.
  if (text === ".") return scope.dot;

  // `$` is the root, `$.Values.x` walks from it.
  if (text === "$") return scope.root;
  if (text.startsWith("$.")) return lookupPath(scope.root, text.slice(2).split("."));

  // A named variable, `$name` or `$name.field`.
  if (text.startsWith("$")) {
    const [name, ...rest] = text.slice(1).split(".");
    const base = scope.vars.get(name!);
    return rest.length === 0 ? base : lookupPath(base, rest);
  }

  // A field path from dot.
  if (text.startsWith(".")) return lookupPath(scope.dot, text.slice(1).split("."));

  // Otherwise a bare identifier: a function with no arguments, or unknown.
  return callFunction(text, [], scope, line, unsupported);
};

const callFunction = (
  name: string,
  args: TemplateValue[],
  scope: Scope,
  line: number,
  unsupported: RenderResult["unsupported"],
): TemplateValue => {
  // Comparison and logic, which are builtins rather than Sprig.
  switch (name) {
    case "eq": return args.slice(1).some((a) => asString(a) === asString(args[0]));
    case "ne": return asString(args[0]) !== asString(args[1]);
    case "lt": return asNumber(args[0]) < asNumber(args[1]);
    case "le": return asNumber(args[0]) <= asNumber(args[1]);
    case "gt": return asNumber(args[0]) > asNumber(args[1]);
    case "ge": return asNumber(args[0]) >= asNumber(args[1]);
    case "and": return args.every(isTruthy) ? args[args.length - 1]! : args.find((a) => !isTruthy(a)) ?? false;
    case "or": return args.find(isTruthy) ?? args[args.length - 1] ?? false;
    case "not": return !isTruthy(args[0]);
    case "printf": return goPrintf(args, unsupported, line);
    case "include":
    case "template": {
      const target = asString(args[0]);
      const body = scope.defines.get(target);
      if (!body) {
        unsupported.push({
          what: `include "${target}"`,
          line,
          detail: `No \`{{ define "${target}" }}\` in this template. In a real chart it would come from another file, usually \`_helpers.tpl\`, which this page cannot see.`,
        });
        return "";
      }
      const inner = renderChunks(body, { ...scope, dot: args[1] ?? scope.dot }, unsupported);
      return inner;
    }
    default: break;
  }

  if (SPRIG[name]) {
    try {
      return SPRIG[name]!(args);
    } catch (error) {
      // `required` throws by design. It is constructed without a line, because a
      // Sprig function has no idea where it was called from, so the position is
      // attached here where it is known. Without this the page reports the
      // chart author's own error message at line 0.
      if (error instanceof TemplateError) throw new TemplateError(error.message, line);
      throw error;
    }
  }

  if (UNIMPLEMENTABLE[name]) {
    unsupported.push({ what: name, line, detail: `\`${name}\` ${UNIMPLEMENTABLE[name]}` });
    return "";
  }

  unsupported.push({
    what: name,
    line,
    detail: `\`${name}\` is not one of the roughly forty Sprig functions this engine implements. Its result is rendered as empty, so the output below is missing whatever it would have produced.`,
  });
  return "";
};

/** Go's printf, for the four verbs that cover nearly every chart. */
const goPrintf = (
  args: TemplateValue[],
  unsupported: RenderResult["unsupported"],
  line: number,
): string => {
  const format = asString(args[0]);
  const rest = args.slice(1);
  let index = 0;

  return format.replace(/%[sdvq%]/g, (verb) => {
    if (verb === "%%") return "%";
    const value = rest[index++];
    if (verb === "%q") return JSON.stringify(asString(value));
    if (verb === "%d") return String(Math.trunc(asNumber(value)));
    return asString(value);
  }).replace(/%[^sdvq%\s]/g, (verb) => {
    unsupported.push({
      what: `printf ${verb}`,
      line,
      detail: `This engine implements \`%s\`, \`%d\`, \`%v\` and \`%q\`. \`${verb}\` is rendered as itself.`,
    });
    return verb;
  });
};

const evaluateExpression = (
  expr: string,
  scope: Scope,
  line: number,
  unsupported: RenderResult["unsupported"],
): TemplateValue => {
  const stages = splitPipeline(expr);
  let carried: TemplateValue | undefined;
  let first = true;

  for (const stage of stages) {
    const parts = splitArgs(stage);
    if (parts.length === 0) continue;

    const head = parts[0]!;
    const argTerms = parts.slice(1);

    // A pipeline stage that is a bare value rather than a call.
    const isCall =
      !head.startsWith(".") && !head.startsWith("$") && !head.startsWith("(") &&
      !/^["'`]/.test(head) && !/^-?\d/.test(head) &&
      (argTerms.length > 0 || !first || SPRIG[head] !== undefined || UNIMPLEMENTABLE[head] !== undefined ||
        ["eq", "ne", "lt", "le", "gt", "ge", "and", "or", "not", "printf", "include", "template"].includes(head));

    if (!isCall) {
      carried = evaluateTerm(stage, scope, line, unsupported);
      first = false;
      continue;
    }

    const args = argTerms.map((t) => evaluateTerm(t, scope, line, unsupported));
    // In a pipeline the carried value becomes the LAST argument, which is why
    // `default` and `quote` read the way they do: `.x | default "y"` is
    // `default "y" .x`.
    if (!first) args.push(carried as TemplateValue);
    carried = callFunction(head, args, scope, line, unsupported);
    first = false;
  }

  return carried;
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Find the index of the matching `end`, respecting nesting. */
const matchEnd = (chunks: Chunk[], start: number): number => {
  let depth = 0;
  for (let i = start; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (chunk.kind !== "action") continue;
    const head = chunk.text.split(/\s+/)[0];
    if (head === "if" || head === "range" || head === "with" || head === "define" || head === "block") depth += 1;
    if (head === "end") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/** Split an if-block into its condition arms at the top level. */
const splitArms = (chunks: Chunk[]): Array<{ condition?: string; body: Chunk[] }> => {
  const arms: Array<{ condition?: string; body: Chunk[] }> = [];
  let depth = 0;
  let current: Chunk[] = [];
  let condition: string | undefined = undefined;

  for (const chunk of chunks) {
    if (chunk.kind === "action") {
      const head = chunk.text.split(/\s+/)[0];
      if (head === "if" || head === "range" || head === "with" || head === "define" || head === "block") depth += 1;
      if (head === "end") depth -= 1;

      if (depth === 1 && (head === "else")) {
        arms.push({ condition, body: current });
        current = [];
        const rest = chunk.text.slice(4).trim();
        condition = rest.startsWith("if") ? rest.slice(2).trim() : undefined;
        continue;
      }
    }
    current.push(chunk);
  }
  arms.push({ condition, body: current });
  return arms;
};

const renderChunks = (
  chunks: Chunk[],
  scope: Scope,
  unsupported: RenderResult["unsupported"],
): string => {
  let out = "";
  let i = 0;

  while (i < chunks.length) {
    const chunk = chunks[i]!;

    if (chunk.kind === "text") {
      out += chunk.text;
      i += 1;
      continue;
    }

    const body = chunk.text;
    const head = body.split(/\s+/)[0] ?? "";

    if (body.startsWith("/*")) {
      i += 1;
      continue;
    }

    if (head === "if" || head === "with" || head === "range" || head === "define" || head === "block") {
      const end = matchEnd(chunks, i);
      if (end === -1) throw new TemplateError(`\`${head}\` with no matching \`end\``, chunk.line);
      const inner = chunks.slice(i + 1, end);

      if (head === "define") {
        const name = evaluateTerm(body.slice(6).trim(), scope, chunk.line, unsupported);
        scope.defines.set(asString(name), inner);
        i = end + 1;
        continue;
      }

      if (head === "block") {
        unsupported.push({
          what: "block",
          line: chunk.line,
          detail: "`block` defines and immediately executes a template. This engine renders its body once and does not register it for later override.",
        });
        out += renderChunks(inner, scope, unsupported);
        i = end + 1;
        continue;
      }

      if (head === "if") {
        const arms = splitArms(chunks.slice(i, end + 1));
        // The first arm's chunks still carry the `if` action itself.
        arms[0]!.body = arms[0]!.body.slice(1);
        arms[0]!.condition = body.slice(2).trim();
        let rendered = false;
        for (const arm of arms) {
          const holds =
            arm.condition === undefined
              ? true
              : isTruthy(evaluateExpression(arm.condition, scope, chunk.line, unsupported));
          if (holds) {
            out += renderChunks(arm.body, scope, unsupported);
            rendered = true;
            break;
          }
        }
        void rendered;
        i = end + 1;
        continue;
      }

      if (head === "with") {
        const value = evaluateExpression(body.slice(4).trim(), scope, chunk.line, unsupported);
        const arms = splitArms(chunks.slice(i, end + 1));
        arms[0]!.body = arms[0]!.body.slice(1);
        if (isTruthy(value)) {
          out += renderChunks(arms[0]!.body, { ...scope, dot: value }, unsupported);
        } else if (arms.length > 1) {
          out += renderChunks(arms[1]!.body, scope, unsupported);
        }
        i = end + 1;
        continue;
      }

      // range
      let expr = body.slice(5).trim();
      let keyVar: string | undefined;
      let valueVar: string | undefined;
      const assign = /^(\$[A-Za-z_][A-Za-z0-9_]*)(?:\s*,\s*(\$[A-Za-z_][A-Za-z0-9_]*))?\s*:=\s*(.+)$/.exec(expr);
      if (assign) {
        if (assign[2]) {
          keyVar = assign[1]!.slice(1);
          valueVar = assign[2]!.slice(1);
        } else {
          valueVar = assign[1]!.slice(1);
        }
        expr = assign[3]!;
      }

      const collection = evaluateExpression(expr, scope, chunk.line, unsupported);
      const arms = splitArms(chunks.slice(i, end + 1));
      arms[0]!.body = arms[0]!.body.slice(1);

      const items: Array<[TemplateValue, TemplateValue]> =
        Array.isArray(collection)
          ? collection.map((v, index) => [index, v])
          : collection && typeof collection === "object"
            ? Object.entries(collection).sort(([a], [b]) => a.localeCompare(b))
            : [];

      if (items.length === 0 && arms.length > 1) {
        out += renderChunks(arms[1]!.body, scope, unsupported);
      } else {
        for (const [key, value] of items) {
          const vars = new Map(scope.vars);
          if (keyVar) vars.set(keyVar, key);
          if (valueVar) vars.set(valueVar, value);
          out += renderChunks(arms[0]!.body, { ...scope, dot: value, vars }, unsupported);
        }
      }
      i = end + 1;
      continue;
    }

    if (head === "end" || head === "else") {
      i += 1;
      continue;
    }

    // A variable assignment, which produces no output.
    const assignment = /^(\$[A-Za-z_][A-Za-z0-9_]*)\s*:?=\s*(.+)$/.exec(body);
    if (assignment) {
      scope.vars.set(
        assignment[1]!.slice(1),
        evaluateExpression(assignment[2]!, scope, chunk.line, unsupported),
      );
      i += 1;
      continue;
    }

    out += asString(evaluateExpression(body, scope, chunk.line, unsupported));
    i += 1;
  }

  return out;
};

export interface RenderInput {
  template: string;
  /** The `.Values` tree. */
  values: TemplateValue;
  /** `.Release`, `.Chart` and `.Capabilities`. */
  context?: Record<string, TemplateValue>;
}

export const renderTemplate = (input: RenderInput): RenderResult => {
  const unsupported: RenderResult["unsupported"] = [];

  const root: Record<string, TemplateValue> = {
    Values: input.values ?? {},
    Release: { Name: "release-name", Namespace: "default", Service: "Helm", IsInstall: true, IsUpgrade: false },
    Chart: { Name: "chart", Version: "0.1.0", AppVersion: "1.0.0" },
    Capabilities: { KubeVersion: { Version: "v1.29.0", Major: "1", Minor: "29" } },
    ...(input.context ?? {}),
  };

  try {
    const chunks = lex(input.template);
    const scope: Scope = { dot: root, root, vars: new Map(), defines: new Map() };

    // A first pass registers every `define`, so a `_helpers.tpl` pasted below
    // the template that uses it still resolves. Helm does the same.
    let index = 0;
    while (index < chunks.length) {
      const chunk = chunks[index]!;
      if (chunk.kind === "action" && chunk.text.startsWith("define")) {
        const end = matchEnd(chunks, index);
        if (end !== -1) {
          const name = evaluateTerm(chunk.text.slice(6).trim(), scope, chunk.line, unsupported);
          scope.defines.set(asString(name), chunks.slice(index + 1, end));
          index = end + 1;
          continue;
        }
      }
      index += 1;
    }

    const output = renderChunks(chunks, scope, unsupported);
    return { output, unsupported };
  } catch (error) {
    if (error instanceof TemplateError) {
      return { output: "", unsupported, error: { message: error.message, line: error.line } };
    }
    return {
      output: "",
      unsupported,
      error: { message: `Could not render this template: ${String(error)}`, line: 1 },
    };
  }
};

/** Findings for the constructs that were skipped. */
export const unsupportedFindings = (result: RenderResult): Finding[] =>
  result.unsupported.map((item, index) => ({
    id: `GT${String(index + 1).padStart(3, "0")}`,
    severity: UNIMPLEMENTABLE[item.what.split(" ")[0]!] ? "high" : "medium",
    lens: "validity",
    title: `\`${item.what}\` was not evaluated`,
    resource: `line ${item.line}`,
    line: item.line,
    detail: item.detail,
    fix: "The output below is missing whatever this would have produced. Render with `helm template` to see the real result.",
  }));
