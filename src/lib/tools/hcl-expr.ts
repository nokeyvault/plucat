// An evaluator for HCL expressions, which is what Terraform's `console` is and
// what no browser has had.
//
// Scope, stated plainly because a half-honest evaluator is worse than none:
//
//   IN     literals, lists, objects, arithmetic, comparison, logic, the
//          conditional operator, indexing, attribute access, splats, string
//          templates with ${ }, `for` expressions over lists and maps, and the
//          pure built-in functions.
//
//   OUT    anything that reads the world or the clock: file, fileexists,
//          templatefile, timestamp, plantimestamp, uuid, bcrypt, and the hash
//          functions. These are REFUSED BY NAME with a reason, never
//          approximated, because a wrong answer from a calculator is worse than
//          no answer.
//
// The one place this cannot be exact is `regex` and `regexall`. Terraform uses
// Go's RE2 and a browser has JavaScript's engine. Patterns that mean different
// things in the two are flagged rather than silently evaluated, and that is
// documented on the pages that use this.

import { intToIpv4, ipv4ToInt } from "./terraform-refs";

export type Value =
  | string
  | number
  | boolean
  | null
  | Value[]
  | { [key: string]: Value };

export interface Scope {
  [key: string]: Value;
}

export interface EvalOutcome {
  value?: Value;
  /** Human-readable reason, phrased the way Terraform phrases it where possible. */
  error?: string;
  /** Notes that do not make the result wrong, e.g. the RE2 caveat. */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type TokKind = "num" | "str" | "ident" | "op" | "eof";

interface Tok {
  kind: TokKind;
  text: string;
  /** For a string token: the pieces, alternating literal and expression. */
  parts?: { literal?: string; expr?: string }[];
  pos: number;
}

const OPS3 = ["..."];
const OPS2 = ["==", "!=", "<=", ">=", "&&", "||", "=>"];
const OPS1 = "+-*/%<>!?:()[]{},.=".split("");

/** Split a quoted string body into literal and ${ } pieces. */
const templateParts = (body: string): { literal?: string; expr?: string }[] => {
  const parts: { literal?: string; expr?: string }[] = [];
  let literal = "";
  let i = 0;
  while (i < body.length) {
    if (body.startsWith("$${", i)) {
      literal += "${";
      i += 3;
      continue;
    }
    if (body.startsWith("%%{", i)) {
      literal += "%{";
      i += 3;
      continue;
    }
    if (body.startsWith("${", i)) {
      if (literal !== "") {
        parts.push({ literal });
        literal = "";
      }
      let depth = 1;
      let j = i + 2;
      let quoted = false;
      while (j < body.length && depth > 0) {
        const ch = body[j]!;
        if (ch === '"' && body[j - 1] !== "\\") quoted = !quoted;
        if (!quoted && ch === "{") depth++;
        if (!quoted && ch === "}") depth--;
        if (depth === 0) break;
        j++;
      }
      parts.push({ expr: body.slice(i + 2, j) });
      i = j + 1;
      continue;
    }
    if (body[i] === "\\") {
      const next = body[i + 1];
      literal +=
        next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next ?? "";
      i += 2;
      continue;
    }
    literal += body[i];
    i++;
  }
  if (literal !== "" || parts.length === 0) parts.push({ literal });
  return parts;
};

const tokenize = (src: string): { toks: Tok[]; error?: string } => {
  const toks: Tok[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i]!;

    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "#" || (ch === "/" && src[i + 1] === "/")) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) return { toks, error: "Unterminated block comment." };
      i = end + 2;
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      let body = "";
      while (j < src.length) {
        if (src[j] === "\\") {
          body += src[j]! + (src[j + 1] ?? "");
          j += 2;
          continue;
        }
        // An interpolation may contain its own quoted strings, so copy it
        // through whole rather than letting the first inner quote end the
        // outer one. `"nested ${upper("a")}"` is ordinary HCL.
        if (src.startsWith("${", j)) {
          let depth = 1;
          let k = j + 2;
          let inner = false;
          while (k < src.length && depth > 0) {
            const c = src[k]!;
            if (c === "\\") {
              k += 2;
              continue;
            }
            if (c === '"') inner = !inner;
            if (!inner && c === "{") depth++;
            if (!inner && c === "}") depth--;
            if (depth === 0) break;
            k++;
          }
          if (depth !== 0) return { toks, error: "Unterminated ${ } in a string." };
          body += src.slice(j, k + 1);
          j = k + 1;
          continue;
        }
        if (src[j] === '"') break;
        body += src[j];
        j++;
      }
      if (j >= src.length) return { toks, error: "Unterminated string." };
      toks.push({ kind: "str", text: body, parts: templateParts(body), pos: i });
      i = j + 1;
      continue;
    }

    if (/\d/.test(ch)) {
      const m = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      toks.push({ kind: "num", text: m[0], pos: i });
      i += m[0].length;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i))!;
      toks.push({ kind: "ident", text: m[0], pos: i });
      i += m[0].length;
      continue;
    }

    const three = src.slice(i, i + 3);
    if (OPS3.includes(three)) {
      toks.push({ kind: "op", text: three, pos: i });
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) {
      toks.push({ kind: "op", text: two, pos: i });
      i += 2;
      continue;
    }
    if (OPS1.includes(ch)) {
      toks.push({ kind: "op", text: ch, pos: i });
      i++;
      continue;
    }

    return { toks, error: `Unexpected character ${JSON.stringify(ch)} at position ${i + 1}.` };
  }

  toks.push({ kind: "eof", text: "", pos: src.length });
  return { toks };
};

// ---------------------------------------------------------------------------
// AST
// ---------------------------------------------------------------------------

type Node =
  | { t: "lit"; v: Value }
  | { t: "tpl"; parts: { literal?: string; node?: Node }[] }
  | { t: "list"; items: Node[] }
  | { t: "obj"; entries: { key: Node; value: Node }[] }
  | { t: "ref"; path: string[] }
  | { t: "index"; on: Node; idx: Node }
  | { t: "attr"; on: Node; name: string }
  | { t: "splat"; on: Node; tail: string[] }
  | { t: "call"; name: string; args: Node[]; expand: boolean }
  | { t: "un"; op: string; on: Node }
  | { t: "bin"; op: string; l: Node; r: Node }
  | { t: "cond"; c: Node; a: Node; b: Node }
  | {
      t: "for";
      kind: "list" | "obj";
      keyVar?: string;
      valVar: string;
      over: Node;
      keyExpr?: Node;
      valExpr: Node;
      cond?: Node;
      group: boolean;
    };

const BIN_PREC: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "%": 6,
};

class Parser {
  private i = 0;
  constructor(private toks: Tok[]) {}

  private peek(k = 0): Tok {
    return this.toks[Math.min(this.i + k, this.toks.length - 1)]!;
  }
  private next(): Tok {
    return this.toks[this.i++] ?? this.toks[this.toks.length - 1]!;
  }
  private eat(text: string): boolean {
    if (this.peek().kind === "op" && this.peek().text === text) {
      this.i++;
      return true;
    }
    return false;
  }
  private expect(text: string): void {
    if (!this.eat(text)) {
      throw new Error(
        `Expected ${JSON.stringify(text)} but found ${
          this.peek().kind === "eof" ? "the end of the expression" : JSON.stringify(this.peek().text)
        }.`,
      );
    }
  }

  atEnd(): boolean {
    return this.peek().kind === "eof";
  }

  parse(): Node {
    const n = this.conditional();
    return n;
  }

  private conditional(): Node {
    const c = this.binary(0);
    if (this.eat("?")) {
      const a = this.conditional();
      this.expect(":");
      const b = this.conditional();
      return { t: "cond", c, a, b };
    }
    return c;
  }

  private binary(min: number): Node {
    let left = this.unary();
    for (;;) {
      const tok = this.peek();
      if (tok.kind !== "op") break;
      const prec = BIN_PREC[tok.text];
      if (prec === undefined || prec < min) break;
      this.next();
      const right = this.binary(prec + 1);
      left = { t: "bin", op: tok.text, l: left, r: right };
    }
    return left;
  }

  private unary(): Node {
    if (this.eat("!")) return { t: "un", op: "!", on: this.unary() };
    if (this.eat("-")) return { t: "un", op: "-", on: this.unary() };
    return this.postfix(this.primary());
  }

  private postfix(on: Node): Node {
    let node = on;
    for (;;) {
      if (this.peek().kind === "op" && this.peek().text === ".") {
        // `.*` is a splat; `.0` is a legacy index; `.name` is an attribute.
        const after = this.peek(1);
        if (after.kind === "op" && after.text === "*") {
          this.next();
          this.next();
          const tail: string[] = [];
          while (this.peek().kind === "op" && this.peek().text === ".") {
            this.next();
            tail.push(this.next().text);
          }
          node = { t: "splat", on: node, tail };
          continue;
        }
        this.next();
        const name = this.next();
        if (name.kind === "num") {
          node = { t: "index", on: node, idx: { t: "lit", v: Number(name.text) } };
          continue;
        }
        node = { t: "attr", on: node, name: name.text };
        continue;
      }
      if (this.peek().kind === "op" && this.peek().text === "[") {
        this.next();
        if (this.eat("*")) {
          this.expect("]");
          const tail: string[] = [];
          while (this.peek().kind === "op" && this.peek().text === ".") {
            this.next();
            tail.push(this.next().text);
          }
          node = { t: "splat", on: node, tail };
          continue;
        }
        const idx = this.conditional();
        this.expect("]");
        node = { t: "index", on: node, idx };
        continue;
      }
      break;
    }
    return node;
  }

  private primary(): Node {
    const tok = this.peek();

    if (tok.kind === "num") {
      this.next();
      return { t: "lit", v: Number(tok.text) };
    }

    if (tok.kind === "str") {
      this.next();
      const parts = (tok.parts ?? []).map((p) =>
        p.expr === undefined
          ? { literal: p.literal ?? "" }
          : { node: parseExpression(p.expr) },
      );
      if (parts.length === 1 && parts[0]!.literal !== undefined) {
        return { t: "lit", v: parts[0]!.literal };
      }
      return { t: "tpl", parts };
    }

    if (tok.kind === "ident") {
      if (tok.text === "true" || tok.text === "false") {
        this.next();
        return { t: "lit", v: tok.text === "true" };
      }
      if (tok.text === "null") {
        this.next();
        return { t: "lit", v: null };
      }
      // A function call, or a reference path.
      if (this.peek(1).kind === "op" && this.peek(1).text === "(") {
        const name = this.next().text;
        this.next(); // (
        const args: Node[] = [];
        let expand = false;
        while (!(this.peek().kind === "op" && this.peek().text === ")")) {
          args.push(this.conditional());
          if (this.eat("...")) expand = true;
          if (!this.eat(",")) break;
        }
        this.expect(")");
        return { t: "call", name, args, expand };
      }
      const path = [this.next().text];
      return { t: "ref", path };
    }

    if (tok.kind === "op" && tok.text === "(") {
      this.next();
      const inner = this.conditional();
      this.expect(")");
      return inner;
    }

    if (tok.kind === "op" && tok.text === "[") {
      this.next();
      if (this.peek().kind === "ident" && this.peek().text === "for") {
        return this.forExpr("list");
      }
      const items: Node[] = [];
      while (!(this.peek().kind === "op" && this.peek().text === "]")) {
        items.push(this.conditional());
        if (!this.eat(",")) break;
      }
      this.expect("]");
      return { t: "list", items };
    }

    if (tok.kind === "op" && tok.text === "{") {
      this.next();
      if (this.peek().kind === "ident" && this.peek().text === "for") {
        return this.forExpr("obj");
      }
      const entries: { key: Node; value: Node }[] = [];
      while (!(this.peek().kind === "op" && this.peek().text === "}")) {
        // A bare identifier key is a string, unless wrapped in parentheses.
        let key: Node;
        if (this.peek().kind === "ident" && !(this.peek(1).kind === "op" && this.peek(1).text === "(")) {
          key = { t: "lit", v: this.next().text };
        } else {
          key = this.conditional();
        }
        if (!this.eat("=") && !this.eat(":")) this.expect("=");
        entries.push({ key, value: this.conditional() });
        if (!this.eat(",")) {
          if (this.peek().kind === "op" && this.peek().text === "}") break;
        }
      }
      this.expect("}");
      return { t: "obj", entries };
    }

    throw new Error(
      tok.kind === "eof"
        ? "The expression ends before it is complete."
        : `Unexpected ${JSON.stringify(tok.text)}.`,
    );
  }

  private forExpr(kind: "list" | "obj"): Node {
    this.next(); // for
    const first = this.next().text;
    let keyVar: string | undefined;
    let valVar = first;
    if (this.eat(",")) {
      keyVar = first;
      valVar = this.next().text;
    }
    const inTok = this.next();
    if (inTok.text !== "in") throw new Error('A for expression needs "in" after its variables.');
    const over = this.conditional();
    this.expect(":");

    let keyExpr: Node | undefined;
    let valExpr = this.conditional();
    let group = false;
    if (kind === "obj") {
      this.expect("=>");
      keyExpr = valExpr;
      valExpr = this.conditional();
      if (this.eat("...")) group = true;
    }

    let cond: Node | undefined;
    if (this.peek().kind === "ident" && this.peek().text === "if") {
      this.next();
      cond = this.conditional();
    }

    this.expect(kind === "list" ? "]" : "}");
    return { t: "for", kind, keyVar, valVar, over, keyExpr, valExpr, cond, group };
  }
}

const parseExpression = (src: string): Node => {
  const { toks, error } = tokenize(src);
  if (error !== undefined) throw new Error(error);
  const p = new Parser(toks);
  const node = p.parse();
  if (!p.atEnd()) throw new Error("There is unexpected text after the expression.");
  return node;
};

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

/** Refused deliberately, with the reason. Never approximated. */
export const REFUSED: Record<string, string> = {
  file: "reads a file from disk, which a page in your browser has no access to",
  fileexists: "reads the filesystem",
  filebase64: "reads a file from disk",
  fileset: "walks a directory on disk",
  templatefile: "reads a template from disk. The templatefile tester takes the template as text instead",
  timestamp: "returns the current time, so its result changes every run and is not something to test",
  plantimestamp: "returns the plan's start time",
  uuid: "returns a new random value every call, which is why Terraform docs warn against using it in configuration",
  uuidv5: "is deterministic and needs a SHA-1 implementation this page does not carry",
  bcrypt: "generates a salted hash, and a new salt every call",
  md5: "needs a hash implementation this page does not carry",
  sha1: "needs a hash implementation this page does not carry",
  sha256: "needs a hash implementation this page does not carry",
  sha512: "needs a hash implementation this page does not carry",
  base64sha256: "needs a hash implementation this page does not carry",
  base64sha512: "needs a hash implementation this page does not carry",
  filemd5: "reads a file from disk and hashes it",
  filesha256: "reads a file from disk and hashes it",
  rsadecrypt: "needs a full RSA implementation and a private key",
  sensitive: "marks a value for Terraform's own output handling, which has no meaning here",
  nonsensitive: "removes that marking, which has no meaning here",
  cidrsubnets: "is the multi-prefix form. Use the cidrsubnet calculator, which shows the arithmetic",
};

const isObj = (v: Value): v is { [k: string]: Value } =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const typeName = (v: Value): string =>
  v === null
    ? "null"
    : Array.isArray(v)
      ? "list"
      : typeof v === "object"
        ? "object"
        : typeof v === "string"
          ? "string"
          : typeof v === "number"
            ? "number"
            : "bool";

const asNum = (v: Value, fn: string): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  throw new Error(`${fn}: cannot use a ${typeName(v)} as a number.`);
};

const asStr = (v: Value, fn: string): string => {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  throw new Error(`${fn}: cannot use a ${typeName(v)} as a string.`);
};

const asList = (v: Value, fn: string): Value[] => {
  if (Array.isArray(v)) return v;
  throw new Error(`${fn}: expected a list or set, got a ${typeName(v)}.`);
};

/** Terraform's `format` verbs, the subset that appears in real configuration. */
const formatValue = (spec: string, args: Value[], fn: string): string => {
  let argIndex = 0;
  return spec.replace(
    /%(?:(\d+)\$)?([-+ 0#]*)(\d+)?(?:\.(\d+))?([dsfgtqvbxXeE%])/g,
    (_all, explicit, flags, width, precision, verb) => {
      if (verb === "%") return "%";
      const v = explicit !== undefined ? args[Number(explicit) - 1] : args[argIndex++];
      if (v === undefined) throw new Error(`${fn}: not enough arguments for ${spec}.`);
      let out: string;
      switch (verb) {
        case "d":
          out = String(Math.trunc(asNum(v, fn)));
          break;
        case "f":
          out = asNum(v, fn).toFixed(precision === undefined ? 6 : Number(precision));
          break;
        case "e":
        case "E": {
          const s = asNum(v, fn).toExponential(precision === undefined ? 6 : Number(precision));
          out = verb === "E" ? s.toUpperCase() : s;
          break;
        }
        case "g":
          out = String(asNum(v, fn));
          break;
        case "t":
          out = v === true ? "true" : "false";
          break;
        case "q":
          out = JSON.stringify(asStr(v, fn));
          break;
        case "b":
          out = Math.trunc(asNum(v, fn)).toString(2);
          break;
        case "x":
          out = Math.trunc(asNum(v, fn)).toString(16);
          break;
        case "X":
          out = Math.trunc(asNum(v, fn)).toString(16).toUpperCase();
          break;
        case "v":
          out = typeof v === "string" ? v : JSON.stringify(v);
          break;
        default:
          out =
            precision !== undefined && typeof v === "string"
              ? v.slice(0, Number(precision))
              : asStr(v, fn);
      }
      if (width !== undefined) {
        const w = Number(width);
        out = flags.includes("-")
          ? out.padEnd(w)
          : flags.includes("0") && "dfgeExXb".includes(verb)
            ? out.padStart(w, "0")
            : out.padStart(w);
      }
      return out;
    },
  );
};

const compareValues = (a: Value, b: Value): number => {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
};

interface Ctx {
  warn: (message: string) => void;
}

type Fn = (args: Value[], ctx: Ctx) => Value;

/** Every implemented function, with its Terraform name. */
export const FUNCTIONS: Record<string, Fn> = {
  // --- collections ---------------------------------------------------------
  length: ([v]) => {
    if (v === undefined) throw new Error("length: needs one argument.");
    if (typeof v === "string") return [...v].length;
    if (Array.isArray(v)) return v.length;
    if (isObj(v)) return Object.keys(v).length;
    throw new Error(`length: cannot take the length of a ${typeName(v!)}.`);
  },
  concat: (args) => args.flatMap((a) => asList(a, "concat")),
  contains: ([list, item]) =>
    asList(list!, "contains").some((v) => JSON.stringify(v) === JSON.stringify(item)),
  distinct: ([list]) => {
    const seen = new Set<string>();
    return asList(list!, "distinct").filter((v) => {
      const k = JSON.stringify(v);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  },
  element: ([list, idx]) => {
    const l = asList(list!, "element");
    if (l.length === 0) throw new Error("element: cannot use an empty list.");
    const i = asNum(idx!, "element");
    if (i < 0) throw new Error("element: the index cannot be negative.");
    return l[Math.trunc(i) % l.length]!;
  },
  index: ([list, item]) => {
    const at = asList(list!, "index").findIndex(
      (v) => JSON.stringify(v) === JSON.stringify(item),
    );
    if (at === -1) throw new Error("index: the item is not in the list.");
    return at;
  },
  flatten: ([list]) => {
    const walk = (v: Value[]): Value[] =>
      v.flatMap((x) => (Array.isArray(x) ? walk(x) : [x]));
    return walk(asList(list!, "flatten"));
  },
  keys: ([obj]) => {
    if (!isObj(obj!)) throw new Error(`keys: expected an object, got a ${typeName(obj!)}.`);
    return Object.keys(obj).sort();
  },
  values: ([obj]) => {
    if (!isObj(obj!)) throw new Error(`values: expected an object, got a ${typeName(obj!)}.`);
    return Object.keys(obj)
      .sort()
      .map((k) => obj[k]!);
  },
  lookup: ([obj, key, fallback], ctx) => {
    if (!isObj(obj!)) throw new Error(`lookup: expected a map, got a ${typeName(obj!)}.`);
    const k = asStr(key!, "lookup");
    if (k in obj) return obj[k]!;
    if (fallback !== undefined) return fallback;
    ctx.warn(
      "lookup with two arguments is deprecated, and it errors when the key is missing rather than returning a default. Pass a third argument, or use map[\"key\"] when the key must exist.",
    );
    throw new Error(`lookup: the key ${JSON.stringify(k)} is not in the map and no default was given.`);
  },
  merge: (args) => {
    const out: { [k: string]: Value } = {};
    for (const a of args) {
      if (!isObj(a)) throw new Error(`merge: expected objects, got a ${typeName(a)}.`);
      Object.assign(out, a);
    }
    return out;
  },
  one: ([list]) => {
    const l = asList(list!, "one");
    if (l.length === 0) return null;
    if (l.length === 1) return l[0]!;
    throw new Error(`one: the list has ${l.length} elements, and one() accepts zero or one.`);
  },
  range: (args) => {
    const nums = args.map((a) => asNum(a, "range"));
    const [a = 0, b, c] = nums;
    const start = nums.length === 1 ? 0 : a;
    const limit = nums.length === 1 ? a : b!;
    const step = nums.length >= 3 ? c! : limit < start ? -1 : 1;
    if (step === 0) throw new Error("range: the step cannot be zero.");
    const out: Value[] = [];
    for (let v = start; step > 0 ? v < limit : v > limit; v += step) {
      out.push(v);
      if (out.length > 10000) throw new Error("range: produced more than 10000 elements.");
    }
    return out;
  },
  reverse: ([list]) => [...asList(list!, "reverse")].reverse(),
  slice: ([list, from, to]) => {
    const l = asList(list!, "slice");
    const a = asNum(from!, "slice");
    const b = asNum(to!, "slice");
    if (a < 0 || b > l.length || a > b) {
      throw new Error(`slice: ${a} to ${b} is outside a list of ${l.length}.`);
    }
    return l.slice(a, b);
  },
  sort: ([list]) => [...asList(list!, "sort")].map((v) => asStr(v, "sort")).sort(),
  // The accumulator is annotated because reduce otherwise infers it from the
  // array's Value element type, and `Value + number` does not typecheck.
  sum: ([list]) => asList(list!, "sum").reduce((n: number, v) => n + asNum(v, "sum"), 0),
  zipmap: ([keys, vals]) => {
    const k = asList(keys!, "zipmap");
    const v = asList(vals!, "zipmap");
    if (k.length !== v.length) {
      throw new Error(`zipmap: ${k.length} keys and ${v.length} values.`);
    }
    const out: { [key: string]: Value } = {};
    k.forEach((key, i) => {
      out[asStr(key, "zipmap")] = v[i]!;
    });
    return out;
  },
  chunklist: ([list, size]) => {
    const l = asList(list!, "chunklist");
    const n = Math.trunc(asNum(size!, "chunklist"));
    if (n < 1) throw new Error("chunklist: the size must be at least 1.");
    const out: Value[] = [];
    for (let i = 0; i < l.length; i += n) out.push(l.slice(i, i + n));
    return out;
  },
  compact: ([list]) =>
    asList(list!, "compact").filter((v) => v !== null && v !== ""),
  coalesce: (args) => {
    for (const a of args) if (a !== null && a !== "") return a;
    throw new Error("coalesce: every argument was null or empty.");
  },
  alltrue: ([list]) => asList(list!, "alltrue").every((v) => v === true),
  anytrue: ([list]) => asList(list!, "anytrue").some((v) => v === true),
  setunion: (args) =>
    FUNCTIONS.distinct!([args.flatMap((a) => asList(a, "setunion"))], { warn: () => {} }),
  setintersection: (args) => {
    const [first, ...rest] = args.map((a) => asList(a, "setintersection"));
    return (first ?? []).filter((v) =>
      rest.every((r) => r.some((x) => JSON.stringify(x) === JSON.stringify(v))),
    );
  },
  setsubtract: ([a, b]) => {
    const rem = asList(b!, "setsubtract").map((v) => JSON.stringify(v));
    return asList(a!, "setsubtract").filter((v) => !rem.includes(JSON.stringify(v)));
  },

  // --- conversion ----------------------------------------------------------
  tostring: ([v]) => (v === null ? null : asStr(v!, "tostring")),
  tonumber: ([v]) => (v === null ? null : asNum(v!, "tonumber")),
  tobool: ([v]) => {
    if (typeof v === "boolean") return v;
    if (v === "true") return true;
    if (v === "false") return false;
    throw new Error(`tobool: cannot convert ${JSON.stringify(v)} to a bool.`);
  },
  tolist: ([v]) => (Array.isArray(v) ? v : isObj(v!) ? Object.values(v) : [v!]),
  toset: ([v], ctx) => {
    const l = Array.isArray(v) ? v : [v!];
    const out = FUNCTIONS.distinct!([l], ctx) as Value[];
    if (out.length !== l.length) {
      ctx.warn(
        `toset: ${l.length - out.length} duplicate element${
          l.length - out.length === 1 ? " was" : "s were"
        } collapsed. A set has no duplicates and no order, so a for_each over this produces fewer instances than the list has elements.`,
      );
    }
    return [...out].sort(compareValues);
  },
  tomap: ([v]) => {
    if (isObj(v!)) return v;
    throw new Error(`tomap: expected an object, got a ${typeName(v!)}.`);
  },

  // --- strings -------------------------------------------------------------
  upper: ([v]) => asStr(v!, "upper").toUpperCase(),
  lower: ([v]) => asStr(v!, "lower").toLowerCase(),
  title: ([v]) =>
    asStr(v!, "title").replace(/\b[a-z]/g, (c) => c.toUpperCase()),
  trim: ([v, cut]) => {
    const chars = [...asStr(cut!, "trim")];
    let s = asStr(v!, "trim");
    while (s.length > 0 && chars.includes(s[0]!)) s = s.slice(1);
    while (s.length > 0 && chars.includes(s[s.length - 1]!)) s = s.slice(0, -1);
    return s;
  },
  trimspace: ([v]) => asStr(v!, "trimspace").trim(),
  trimprefix: ([v, p]) => {
    const s = asStr(v!, "trimprefix");
    const prefix = asStr(p!, "trimprefix");
    return s.startsWith(prefix) ? s.slice(prefix.length) : s;
  },
  trimsuffix: ([v, p]) => {
    const s = asStr(v!, "trimsuffix");
    const suffix = asStr(p!, "trimsuffix");
    return suffix !== "" && s.endsWith(suffix) ? s.slice(0, -suffix.length) : s;
  },
  chomp: ([v]) => asStr(v!, "chomp").replace(/\r?\n$/, ""),
  strrev: ([v]) => [...asStr(v!, "strrev")].reverse().join(""),
  join: ([sep, ...lists]) =>
    lists
      .flatMap((l) => asList(l, "join"))
      .map((v) => asStr(v, "join"))
      .join(asStr(sep!, "join")),
  split: ([sep, s]) => {
    const str = asStr(s!, "split");
    const separator = asStr(sep!, "split");
    return separator === "" ? [...str] : str.split(separator);
  },
  replace: ([s, find, repl], ctx) => {
    const str = asStr(s!, "replace");
    const f = asStr(find!, "replace");
    const r = asStr(repl!, "replace");
    if (f.startsWith("/") && f.endsWith("/") && f.length > 1) {
      ctx.warn(
        "replace treats a /pattern/ argument as a regular expression, in Go's RE2 dialect. This page uses the browser's engine, which differs on lookahead, backreferences and some character classes.",
      );
      return str.replace(new RegExp(f.slice(1, -1), "g"), r);
    }
    return str.split(f).join(r);
  },
  substr: ([s, off, len]) => {
    const chars = [...asStr(s!, "substr")];
    let start = Math.trunc(asNum(off!, "substr"));
    if (start < 0) start = chars.length + start;
    const length = Math.trunc(asNum(len!, "substr"));
    if (length < 0) return chars.slice(start).join("");
    if (start + length > chars.length) {
      throw new Error(
        `substr: offset ${off} with length ${len} runs past the end of a ${chars.length} character string.`,
      );
    }
    return chars.slice(start, start + length).join("");
  },
  startswith: ([s, p]) => asStr(s!, "startswith").startsWith(asStr(p!, "startswith")),
  endswith: ([s, p]) => asStr(s!, "endswith").endsWith(asStr(p!, "endswith")),
  strcontains: ([s, p]) => asStr(s!, "strcontains").includes(asStr(p!, "strcontains")),
  indent: ([n, s]) => {
    const pad = " ".repeat(Math.trunc(asNum(n!, "indent")));
    return asStr(s!, "indent").split("\n").join(`\n${pad}`);
  },
  format: ([spec, ...args]) => formatValue(asStr(spec!, "format"), args, "format"),
  formatlist: ([spec, ...args]) => {
    const s = asStr(spec!, "formatlist");
    // Non-list arguments repeat. List arguments must all be the same length:
    // Terraform does NOT broadcast a one-element list across a longer one.
    const lists = args.map((a) => (Array.isArray(a) ? a : null));
    const lengths = lists.flatMap((l) => (l === null ? [] : [l.length]));
    if (new Set(lengths).size > 1) {
      throw new Error(
        `formatlist: every list argument must be the same length, and these are ${lengths.join(", ")}.`,
      );
    }
    const n = lengths[0] ?? 1;
    return Array.from({ length: n }, (_, i) =>
      formatValue(
        s,
        args.map((a, j) => (lists[j] === null ? a : lists[j]![i]!)),
        "formatlist",
      ),
    );
  },
  regex: ([pattern, s], ctx) => {
    const p = asStr(pattern!, "regex");
    warnRe2(p, ctx);
    const m = new RegExp(p).exec(asStr(s!, "regex"));
    if (m === null) throw new Error("regex: the pattern did not match.");
    if (m.groups !== undefined && Object.keys(m.groups).length > 0) {
      return Object.fromEntries(
        Object.entries(m.groups).map(([k, v]) => [k, v ?? null]),
      ) as Value;
    }
    if (m.length > 1) return m.slice(1).map((g) => g ?? null);
    return m[0]!;
  },
  regexall: ([pattern, s], ctx) => {
    const p = asStr(pattern!, "regexall");
    warnRe2(p, ctx);
    return [...asStr(s!, "regexall").matchAll(new RegExp(p, "g"))].map((m) =>
      m.length > 1 ? m.slice(1).map((g) => g ?? null) : m[0]!,
    );
  },

  // --- numbers -------------------------------------------------------------
  abs: ([v]) => Math.abs(asNum(v!, "abs")),
  ceil: ([v]) => Math.ceil(asNum(v!, "ceil")),
  floor: ([v]) => Math.floor(asNum(v!, "floor")),
  max: (args) => Math.max(...args.map((a) => asNum(a, "max"))),
  min: (args) => Math.min(...args.map((a) => asNum(a, "min"))),
  pow: ([a, b]) => asNum(a!, "pow") ** asNum(b!, "pow"),
  signum: ([v]) => Math.sign(asNum(v!, "signum")),
  log: ([v, base]) => Math.log(asNum(v!, "log")) / Math.log(asNum(base!, "log")),
  parseint: ([v, base]) => {
    const n = Number.parseInt(asStr(v!, "parseint"), Math.trunc(asNum(base!, "parseint")));
    if (Number.isNaN(n)) throw new Error(`parseint: cannot read ${JSON.stringify(v)} in that base.`);
    return n;
  },

  // --- encoding ------------------------------------------------------------
  jsonencode: ([v]) => JSON.stringify(v ?? null),
  jsondecode: ([v]) => {
    try {
      return JSON.parse(asStr(v!, "jsondecode")) as Value;
    } catch (e) {
      throw new Error(`jsondecode: ${e instanceof Error ? e.message : String(e)}`);
    }
  },
  base64encode: ([v]) => {
    const s = asStr(v!, "base64encode");
    const bytes = new TextEncoder().encode(s);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  },
  base64decode: ([v]) => {
    try {
      const bin = atob(asStr(v!, "base64decode"));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch {
      throw new Error("base64decode: not valid base64.");
    }
  },
  urlencode: ([v]) => encodeURIComponent(asStr(v!, "urlencode")).replace(/%20/g, "+"),

  // --- network -------------------------------------------------------------
  cidrhost: ([prefix, host]) => {
    const { base, len } = parsePrefix(asStr(prefix!, "cidrhost"), "cidrhost");
    const size = len === 32 ? 1 : 2 ** (32 - len);
    const raw = Math.trunc(asNum(host!, "cidrhost"));
    const idx = raw < 0 ? size + raw : raw;
    if (idx < 0 || idx >= size) {
      throw new Error(`cidrhost: ${raw} is outside a /${len}, which holds ${size} addresses.`);
    }
    return intToIpv4((base + idx) >>> 0);
  },
  cidrnetmask: ([prefix]) => {
    const { len } = parsePrefix(asStr(prefix!, "cidrnetmask"), "cidrnetmask");
    return intToIpv4(len === 0 ? 0 : ((0xffffffff << (32 - len)) >>> 0));
  },
  cidrsubnet: ([prefix, newbits, netnum]) => {
    const { base, len } = parsePrefix(asStr(prefix!, "cidrsubnet"), "cidrsubnet");
    const nb = Math.trunc(asNum(newbits!, "cidrsubnet"));
    const nn = Math.trunc(asNum(netnum!, "cidrsubnet"));
    const resultLen = len + nb;
    if (resultLen > 32) {
      throw new Error(
        `cidrsubnet: newbits is ADDED to the prefix, and ${len} + ${nb} is ${resultLen}. For a /${nb} out of a /${len}, newbits is ${nb - len}.`,
      );
    }
    const count = 2 ** nb;
    if (nn >= count || nn < -count) {
      throw new Error(`cidrsubnet: ${nb} newbits gives ${count} subnets, numbered 0 to ${count - 1}.`);
    }
    const idx = nn < 0 ? count + nn : nn;
    return `${intToIpv4((base + idx * 2 ** (32 - resultLen)) >>> 0)}/${resultLen}`;
  },
};

const parsePrefix = (text: string, fn: string): { base: number; len: number } => {
  const [network, lenText] = text.split("/");
  const base = ipv4ToInt(network ?? "");
  const len = Number(lenText);
  if (base === undefined || !/^\d{1,2}$/.test(lenText ?? "") || len > 32) {
    if (text.includes(":")) {
      throw new Error(`${fn}: this page does the arithmetic for IPv4 only, and ${text} is IPv6.`);
    }
    throw new Error(`${fn}: ${JSON.stringify(text)} is not a valid IPv4 prefix.`);
  }
  const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
  return { base: (base & mask) >>> 0, len };
};

/** Patterns whose meaning differs between Go's RE2 and JavaScript. */
const warnRe2 = (pattern: string, ctx: Ctx): void => {
  if (/\(\?[=!]/.test(pattern)) {
    ctx.warn(
      "This pattern uses lookahead. RE2, which Terraform uses, does not support lookahead at all, so Terraform will reject the pattern even though it evaluates here.",
    );
  }
  if (/\\[1-9]/.test(pattern)) {
    ctx.warn(
      "This pattern uses a backreference. RE2 does not support backreferences, so Terraform will reject the pattern even though it evaluates here.",
    );
  }
  if (/\(\?P?</.test(pattern) && !/\(\?</.test(pattern.replace(/\(\?P</g, "(?<"))) {
    ctx.warn("RE2 spells a named group (?P<name>...); JavaScript spells it (?<name>...).");
  }
};

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

const truthy = (v: Value, what: string): boolean => {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  throw new Error(`${what} needs a bool, got a ${typeName(v)}.`);
};

const evalNode = (node: Node, scope: Scope, ctx: Ctx): Value => {
  switch (node.t) {
    case "lit":
      return node.v;

    case "tpl":
      return node.parts
        .map((p) =>
          p.literal !== undefined
            ? p.literal
            : stringifyForTemplate(evalNode(p.node!, scope, ctx)),
        )
        .join("");

    case "list":
      return node.items.map((n) => evalNode(n, scope, ctx));

    case "obj": {
      const out: { [k: string]: Value } = {};
      for (const e of node.entries) {
        out[asStr(evalNode(e.key, scope, ctx), "object key")] = evalNode(e.value, scope, ctx);
      }
      return out;
    }

    case "ref": {
      const name = node.path[0]!;
      if (!(name in scope)) {
        throw new Error(
          `There is no ${JSON.stringify(name)} in scope. Define it under Variables, or check the spelling.`,
        );
      }
      return scope[name]!;
    }

    case "attr": {
      const on = evalNode(node.on, scope, ctx);
      if (isObj(on)) {
        if (!(node.name in on)) {
          throw new Error(
            `This object has no attribute ${JSON.stringify(node.name)}. It has ${
              Object.keys(on).length === 0 ? "no attributes" : Object.keys(on).join(", ")
            }.`,
          );
        }
        return on[node.name]!;
      }
      if (Array.isArray(on)) {
        throw new Error(
          `Cannot read ${JSON.stringify(node.name)} from a list. A list needs an index, or a [*] splat to read the attribute from every element.`,
        );
      }
      throw new Error(`Cannot read an attribute from a ${typeName(on)}.`);
    }

    case "index": {
      const on = evalNode(node.on, scope, ctx);
      const idx = evalNode(node.idx, scope, ctx);
      if (Array.isArray(on)) {
        const i = Math.trunc(asNum(idx, "index"));
        if (i < 0 || i >= on.length) {
          throw new Error(
            `Index ${i} is out of range for a list of ${on.length} element${on.length === 1 ? "" : "s"}.`,
          );
        }
        return on[i]!;
      }
      if (isObj(on)) {
        const k = asStr(idx, "index");
        if (!(k in on)) {
          throw new Error(`The key ${JSON.stringify(k)} is not in this map.`);
        }
        return on[k]!;
      }
      throw new Error(`Cannot index a ${typeName(on)}.`);
    }

    case "splat": {
      const on = evalNode(node.on, scope, ctx);
      // A splat on a non-list wraps it, which is why `x[*].id` works on a
      // single object and is the source of a lot of confusion.
      const list = Array.isArray(on) ? on : on === null ? [] : [on];
      if (!Array.isArray(on) && on !== null) {
        ctx.warn(
          "A splat applied to something that is not a list wraps it in a single-element list first. That is why [*] appears to work on one object.",
        );
      }
      return list.map((item) => {
        let v = item;
        for (const name of node.tail) {
          if (!isObj(v)) throw new Error(`Cannot read ${JSON.stringify(name)} from a ${typeName(v)}.`);
          if (!(name in v)) throw new Error(`An element has no attribute ${JSON.stringify(name)}.`);
          v = v[name]!;
        }
        return v;
      });
    }

    case "call": {
      // try and can have to catch a failure that happens WHILE their argument
      // is evaluated, which a plain entry in the function table cannot do,
      // because its arguments are already evaluated by the time it is called.
      // Handling them here rather than at the top level means they work at any
      // depth, including inside a list or a for expression.
      if (node.name === "try" || node.name === "can") {
        for (const arg of node.args) {
          try {
            const v = evalNode(arg, scope, ctx);
            return node.name === "can" ? true : v;
          } catch {
            continue;
          }
        }
        if (node.name === "can") return false;
        throw new Error("try: every expression failed.");
      }
      const refused = REFUSED[node.name];
      if (refused !== undefined) {
        throw new Error(`${node.name} ${refused}.`);
      }
      const fn = FUNCTIONS[node.name];
      if (fn === undefined) {
        throw new Error(
          `There is no function called ${JSON.stringify(node.name)}. Check the spelling against Terraform's function list.`,
        );
      }
      let args = node.args.map((a) => evalNode(a, scope, ctx));
      if (node.expand) {
        const last = args.pop();
        args = [...args, ...asList(last!, node.name)];
      }
      return fn(args, ctx);
    }

    case "un":
      if (node.op === "!") return !truthy(evalNode(node.on, scope, ctx), "The ! operator");
      return -asNum(evalNode(node.on, scope, ctx), "The - operator");

    case "bin": {
      if (node.op === "&&" || node.op === "||") {
        const l = truthy(evalNode(node.l, scope, ctx), `The ${node.op} operator`);
        if (node.op === "&&" && !l) return false;
        if (node.op === "||" && l) return true;
        return truthy(evalNode(node.r, scope, ctx), `The ${node.op} operator`);
      }
      const l = evalNode(node.l, scope, ctx);
      const r = evalNode(node.r, scope, ctx);
      switch (node.op) {
        case "==":
          return JSON.stringify(l) === JSON.stringify(r);
        case "!=":
          return JSON.stringify(l) !== JSON.stringify(r);
        case "<":
          return asNum(l, "<") < asNum(r, "<");
        case "<=":
          return asNum(l, "<=") <= asNum(r, "<=");
        case ">":
          return asNum(l, ">") > asNum(r, ">");
        case ">=":
          return asNum(l, ">=") >= asNum(r, ">=");
        case "+": {
          // Terraform has NO string concatenation operator. This is the single
          // commonest expression mistake, so the error says so rather than
          // quietly converting.
          if (typeof l === "string" || typeof r === "string") {
            const looksNumeric = (v: Value) =>
              typeof v !== "string" || (v.trim() !== "" && !Number.isNaN(Number(v)));
            if (!looksNumeric(l) || !looksNumeric(r)) {
              throw new Error(
                'The + operator is arithmetic only. Terraform has no string concatenation operator: use an interpolation, "${a}${b}", or join("", [a, b]).',
              );
            }
          }
          return asNum(l, "+") + asNum(r, "+");
        }
        case "-":
          return asNum(l, "-") - asNum(r, "-");
        case "*":
          return asNum(l, "*") * asNum(r, "*");
        case "/": {
          const d = asNum(r, "/");
          if (d === 0) throw new Error("Division by zero.");
          return asNum(l, "/") / d;
        }
        case "%": {
          const d = asNum(r, "%");
          if (d === 0) throw new Error("Division by zero.");
          return asNum(l, "%") % d;
        }
        default:
          throw new Error(`Unsupported operator ${node.op}.`);
      }
    }

    case "cond": {
      const c = truthy(evalNode(node.c, scope, ctx), "A conditional");
      return evalNode(c ? node.a : node.b, scope, ctx);
    }

    case "for": {
      const over = evalNode(node.over, scope, ctx);
      const pairs: [Value, Value][] = Array.isArray(over)
        ? over.map((v, i) => [i, v])
        : isObj(over)
          ? Object.keys(over)
              .sort()
              .map((k) => [k, over[k]!])
          : (() => {
              throw new Error(
                `A for expression needs a list, set or map to iterate. This is a ${typeName(over)}.`,
              );
            })();

      const results: { key: Value; value: Value }[] = [];
      for (const [k, v] of pairs) {
        const inner: Scope = { ...scope, [node.valVar]: v };
        if (node.keyVar !== undefined) inner[node.keyVar] = k;
        if (node.cond !== undefined && !truthy(evalNode(node.cond, inner, ctx), "A for condition")) {
          continue;
        }
        results.push({
          key: node.keyExpr === undefined ? k : evalNode(node.keyExpr, inner, ctx),
          value: evalNode(node.valExpr, inner, ctx),
        });
      }

      if (node.kind === "list") return results.map((r) => r.value);

      const out: { [key: string]: Value } = {};
      for (const r of results) {
        const key = asStr(r.key, "a for expression key");
        if (node.group) {
          const existing = out[key];
          out[key] = Array.isArray(existing) ? [...existing, r.value] : [r.value];
          continue;
        }
        if (key in out) {
          throw new Error(
            `Two elements produced the key ${JSON.stringify(key)}. Add the ... grouping symbol after the value to collect them into a list, or pick a key that is unique.`,
          );
        }
        out[key] = r.value;
      }
      return out;
    }
  }
};

/** How Terraform renders a value inside a string template. */
const stringifyForTemplate = (v: Value): string => {
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  throw new Error(
    `Cannot put a ${typeName(v)} into a string. Use jsonencode() if you meant to embed it, or join() for a list of strings.`,
  );
};

/** Evaluate one expression against a scope. */
export const evaluateExpression = (src: string, scope: Scope = {}): EvalOutcome => {
  const warnings: string[] = [];
  const ctx: Ctx = {
    warn: (m) => {
      if (!warnings.includes(m)) warnings.push(m);
    },
  };

  if (src.trim() === "") return { error: "Nothing to evaluate.", warnings };

  let node: Node;
  try {
    node = parseExpression(src);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), warnings };
  }

  try {
    return { value: evalNode(node, scope, ctx), warnings };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), warnings };
  }
};

// ---------------------------------------------------------------------------
// Template rendering, for templatefile
// ---------------------------------------------------------------------------

/**
 * Render a Terraform template: `${ }` interpolation plus the `%{ if }`,
 * `%{ for }` and `%{ endif }` directives, including the `~` whitespace
 * trimming markers.
 */
export const renderTemplate = (
  template: string,
  vars: Scope,
): { output?: string; error?: string; warnings: string[] } => {
  const warnings: string[] = [];
  interface Frame {
    kind: "if" | "for";
    /** Emitting, for an if that has not matched yet. */
    active: boolean;
    /** For a for loop: the remaining work. */
    body?: string;
    start?: number;
    keyVar?: string;
    valVar?: string;
    over?: [Value, Value][];
  }

  // Tokenise into text, ${...} and %{...} pieces, honouring $$ and %% escapes.
  type Piece = { text?: string; expr?: string; directive?: string; trimL?: boolean; trimR?: boolean };
  const pieces: Piece[] = [];
  let buf = "";
  let i = 0;
  while (i < template.length) {
    if (template.startsWith("$${", i)) {
      buf += "${";
      i += 3;
      continue;
    }
    if (template.startsWith("%%{", i)) {
      buf += "%{";
      i += 3;
      continue;
    }
    const isExpr = template.startsWith("${", i);
    const isDir = template.startsWith("%{", i);
    if (!isExpr && !isDir) {
      buf += template[i];
      i++;
      continue;
    }
    if (buf !== "") {
      pieces.push({ text: buf });
      buf = "";
    }
    let depth = 1;
    let j = i + 2;
    let quoted = false;
    while (j < template.length && depth > 0) {
      const ch = template[j]!;
      if (ch === '"' && template[j - 1] !== "\\") quoted = !quoted;
      if (!quoted && ch === "{") depth++;
      if (!quoted && ch === "}") depth--;
      if (depth === 0) break;
      j++;
    }
    if (depth !== 0) {
      return { error: `Unterminated ${isExpr ? "${" : "%{"} starting at position ${i + 1}.`, warnings };
    }
    let body = template.slice(i + 2, j);
    const trimL = body.startsWith("~");
    const trimR = body.endsWith("~");
    if (trimL) body = body.slice(1);
    if (trimR) body = body.slice(0, -1);
    pieces.push(isExpr ? { expr: body.trim(), trimL, trimR } : { directive: body.trim(), trimL, trimR });
    i = j + 1;
  }
  if (buf !== "") pieces.push({ text: buf });

  // Apply the ~ markers now, on the neighbouring TEXT pieces, which is where
  // the whitespace actually lives. Doing it later on the joined output cannot
  // work, because by then the whitespace around a directive is indistinguishable
  // from whitespace the template meant to keep.
  for (let p = 0; p < pieces.length; p++) {
    const piece = pieces[p]!;
    if (piece.trimL === true) {
      const prev = pieces[p - 1];
      if (prev?.text !== undefined) prev.text = prev.text.replace(/[ \t]*\r?\n?[ \t]*$/, "");
    }
    if (piece.trimR === true) {
      const next = pieces[p + 1];
      if (next?.text !== undefined) next.text = next.text.replace(/^[ \t]*\r?\n?/, "");
    }
  }

  // Walk the pieces with a stack for if/for.
  const out: string[] = [];
  const stack: Frame[] = [];
  const emitting = () => stack.every((f) => f.active);

  const evalIn = (expr: string, extra: Scope): Value => {
    const r = evaluateExpression(expr, { ...vars, ...extra });
    for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
    if (r.error !== undefined) throw new Error(r.error);
    return r.value!;
  };

  let scopeExtra: Scope = {};

  try {
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p]!;

      if (piece.text !== undefined) {
        if (emitting()) out.push(piece.text);
        continue;
      }

      if (piece.expr !== undefined) {
        if (emitting()) out.push(stringifyForTemplate(evalIn(piece.expr, scopeExtra)));
        continue;
      }

      const d = piece.directive!;
      const ifMatch = /^if\s+([\s\S]+)$/.exec(d);
      const elseIfMatch = /^else\s*if\s+([\s\S]+)$/.exec(d);
      const forMatch = /^for\s+([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?\s+in\s+([\s\S]+)$/.exec(d);

      if (elseIfMatch) {
        const frame = stack[stack.length - 1];
        if (frame === undefined || frame.kind !== "if") {
          throw new Error("An else if with no matching if.");
        }
        frame.active =
          !frame.active && stack.slice(0, -1).every((f) => f.active)
            ? truthy(evalIn(elseIfMatch[1]!, scopeExtra), "A template if")
            : false;
        continue;
      }
      if (ifMatch) {
        stack.push({
          kind: "if",
          active: emitting() && truthy(evalIn(ifMatch[1]!, scopeExtra), "A template if"),
        });
        continue;
      }
      if (d === "else") {
        const frame = stack[stack.length - 1];
        if (frame === undefined || frame.kind !== "if") throw new Error("An else with no matching if.");
        frame.active = !frame.active && stack.slice(0, -1).every((f) => f.active);
        continue;
      }
      if (d === "endif") {
        if (stack.pop()?.kind !== "if") throw new Error("An endif with no matching if.");
        continue;
      }
      if (forMatch) {
        const over = evalIn(forMatch[3]!, scopeExtra);
        const pairs: [Value, Value][] = Array.isArray(over)
          ? over.map((v, n) => [n, v])
          : isObj(over)
            ? Object.keys(over).sort().map((k) => [k, over[k]!])
            : (() => {
                throw new Error(
                  `A template for needs a list or map, not a ${typeName(over)}.`,
                );
              })();
        stack.push({
          kind: "for",
          active: emitting() && pairs.length > 0,
          start: p,
          keyVar: forMatch[2] === undefined ? undefined : forMatch[1]!,
          valVar: forMatch[2] ?? forMatch[1]!,
          over: pairs,
        });
        const frame = stack[stack.length - 1]!;
        if (frame.over!.length > 0) {
          const [k, v] = frame.over![0]!;
          scopeExtra = { ...scopeExtra, [frame.valVar!]: v };
          if (frame.keyVar !== undefined) scopeExtra[frame.keyVar] = k;
        }
        continue;
      }
      if (d === "endfor") {
        const frame = stack[stack.length - 1];
        if (frame === undefined || frame.kind !== "for") {
          throw new Error("An endfor with no matching for.");
        }
        frame.over!.shift();
        if (frame.over!.length > 0 && stack.slice(0, -1).every((f) => f.active)) {
          const [k, v] = frame.over![0]!;
          scopeExtra = { ...scopeExtra, [frame.valVar!]: v };
          if (frame.keyVar !== undefined) scopeExtra[frame.keyVar] = k;
          p = frame.start!;
          continue;
        }
        stack.pop();
        continue;
      }

      throw new Error(
        `%{ ${d} } is not a template directive. The directives are if, else, else if, endif, for and endfor.`,
      );
    }

    if (stack.length > 0) {
      throw new Error(
        `A %{ ${stack[stack.length - 1]!.kind} } directive is never closed. Add %{ end${
          stack[stack.length - 1]!.kind
        } }.`,
      );
    }

    return { output: out.join(""), warnings };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), warnings };
  }
};
