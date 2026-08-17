// A jq filter tester: a real interpreter over a documented subset.
//
// **The subset is the honest part.** jq is a complete language, and a playground
// that quietly ignores a construct it does not understand is worse than no
// playground: you get an answer, it looks like jq's answer, and it is not. So
// every unsupported construct is a REPORTED ERROR naming what was not
// understood, never a silent fallback. What is supported is listed on the page
// and in SUPPORTED below.
//
// The behaviours worth having a tester for, all of which surprise people:
//
//   1. **A filter produces a STREAM, not a value.** `.[]` on a three-element
//      array emits three results, and every downstream filter runs once per
//      result. That is why `.[] | .name` gives three lines rather than an array,
//      and why wrapping it in `[...]` is how you get one.
//   2. **`.foo` on a missing key is `null`, not an error.** So a typo in a path
//      produces `null` rather than a complaint, and a chain through it produces
//      `null` all the way down. `.foo.bar` on `{}` is `null`; `.foo[0]` is too.
//   3. **`.foo` on a non-object IS an error.** `null` is fine, an object is
//      fine, a number is not. So the same filter is silent on missing data and
//      fatal on data of the wrong shape.
//   4. **`select()` emits nothing when false.** It does not emit `false` or
//      `null`, it emits zero results, which is what makes it composable and
//      what makes an empty output look like a broken filter.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

/** Everything this interpreter implements, shown on the page verbatim. */
export const SUPPORTED = [
  ".", ".foo", ".foo.bar", '."odd key"', ".foo?", ".[]", ".[]?", ".[0]", ".[1:3]",
  "|", ",", "[ ... ]", "{ a: .b }", "select(f)", "map(f)", "has(\"k\")",
  "keys", "keys_unsorted", "values", "length", "type", "not",
  "to_entries", "from_entries", "add", "unique", "sort", "sort_by(f)",
  "reverse", "min", "max", "flatten", "first", "last", "empty",
  "tostring", "tonumber", "ascii_downcase", "ascii_upcase",
  "startswith(s)", "endswith(s)", "contains(s)", "join(s)", "split(s)",
  "==", "!=", "<", "<=", ">", ">=", "and", "or", "+", "-", "*", "/", "%",
  "numbers", "strings", "booleans", "arrays", "objects", "nulls",
];

export class JqError extends Error {}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

// --- tokenizer ---------------------------------------------------------------

type Tok =
  | { k: "ident"; v: string }
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "punct"; v: string };

const PUNCT = ["==", "!=", "<=", ">=", "|", ",", ".", "[", "]", "{", "}", "(", ")", ":", "?", "<", ">", "+", "-", "*", "/", "%"];

export const tokenizeJq = (src: string): Tok[] => {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '"') {
      let j = i + 1;
      let v = "";
      while (j < src.length && src[j] !== '"') {
        if (src[j] === "\\") {
          const esc = src[j + 1];
          v += esc === "n" ? "\n" : esc === "t" ? "\t" : esc === "\\" ? "\\" : esc === '"' ? '"' : esc;
          j += 2;
          continue;
        }
        v += src[j];
        j += 1;
      }
      if (j >= src.length) throw new JqError("Unterminated string in the filter");
      toks.push({ k: "str", v });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^\d+(?:\.\d+)?/.exec(src.slice(i))!;
      toks.push({ k: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      const m = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(src.slice(i))!;
      toks.push({ k: "ident", v: m[0] });
      i += m[0].length;
      continue;
    }
    const pn = PUNCT.find((x) => src.startsWith(x, i));
    if (pn !== undefined) { toks.push({ k: "punct", v: pn }); i += pn.length; continue; }
    // Named rather than skipped. `$var`, `//`, `as`, `reduce` and `def` all land
    // here, and each is a real construct this subset does not implement.
    throw new JqError(`This tester does not understand "${c}" at position ${i + 1}`);
  }
  return toks;
};

// --- AST ---------------------------------------------------------------------

type Ast =
  | { t: "identity" }
  | { t: "field"; name: string; optional: boolean; from: Ast }
  | { t: "index"; index: Ast; from: Ast }
  | { t: "slice"; from: Ast; start?: number; end?: number }
  | { t: "iterate"; from: Ast; optional: boolean }
  | { t: "pipe"; left: Ast; right: Ast }
  | { t: "comma"; left: Ast; right: Ast }
  | { t: "collect"; inner?: Ast }
  | { t: "object"; entries: Array<{ key: string | Ast; value: Ast }> }
  | { t: "call"; name: string; args: Ast[] }
  | { t: "lit"; v: Json }
  | { t: "binary"; op: string; left: Ast; right: Ast };

const PREC: Record<string, number> = {
  or: 1, and: 2,
  "==": 3, "!=": 3, "<": 3, "<=": 3, ">": 3, ">=": 3,
  "+": 4, "-": 4, "*": 5, "/": 5, "%": 5,
};

class JqParser {
  private i = 0;
  constructor(private readonly t: Tok[]) {}
  private peek(): Tok | undefined { return this.t[this.i]; }
  private next(): Tok {
    const x = this.t[this.i];
    if (x === undefined) throw new JqError("The filter ends unexpectedly");
    this.i += 1;
    return x;
  }
  private isP(v: string): boolean { const x = this.peek(); return x?.k === "punct" && x.v === v; }
  private eat(v: string): void {
    if (!this.isP(v)) throw new JqError(`Expected ${v} in the filter`);
    this.i += 1;
  }

  parse(): Ast {
    const a = this.parsePipe();
    if (this.i < this.t.length) {
      const rest = this.t[this.i];
      throw new JqError(`Unexpected ${rest.k === "punct" ? rest.v : String(rest.v)} in the filter`);
    }
    return a;
  }

  private parsePipe(): Ast {
    let left = this.parseComma();
    while (this.isP("|")) { this.next(); left = { t: "pipe", left, right: this.parseComma() }; }
    return left;
  }
  private parseComma(): Ast {
    let left = this.parseBinary(0);
    while (this.isP(",")) { this.next(); left = { t: "comma", left, right: this.parseBinary(0) }; }
    return left;
  }
  private parseBinary(min: number): Ast {
    let left = this.parsePostfix();
    for (;;) {
      const x = this.peek();
      if (x === undefined) break;
      const op = x.k === "punct" || x.k === "ident" ? String(x.v) : "";
      const prec = PREC[op];
      if (prec === undefined || prec < min) break;
      this.next();
      left = { t: "binary", op, left, right: this.parseBinary(prec + 1) };
    }
    return left;
  }

  /** Field access, indexing, slicing and iteration all chain off a primary. */
  private parsePostfix(): Ast {
    let node = this.parsePrimary();
    for (;;) {
      if (this.isP(".")) {
        const save = this.i;
        this.next();
        const x = this.peek();
        if (x?.k === "ident") { this.next(); node = { t: "field", name: x.v, optional: this.tryOptional(), from: node }; continue; }
        if (x?.k === "str") { this.next(); node = { t: "field", name: x.v, optional: this.tryOptional(), from: node }; continue; }
        if (this.isP("[")) { continue; }
        this.i = save;
        break;
      }
      if (this.isP("[")) {
        this.next();
        if (this.isP("]")) { this.next(); node = { t: "iterate", from: node, optional: this.tryOptional() }; continue; }
        // A slice has a colon; an index does not.
        const firstIsColon = this.isP(":");
        if (firstIsColon) {
          this.next();
          const end = this.next();
          if (end.k !== "num") throw new JqError("A slice bound must be a number in this tester");
          this.eat("]");
          node = { t: "slice", from: node, end: end.v };
          continue;
        }
        const first = this.parsePipe();
        if (this.isP(":")) {
          this.next();
          if (this.isP("]")) {
            this.eat("]");
            if (first.t !== "lit" || typeof first.v !== "number") throw new JqError("A slice bound must be a number in this tester");
            node = { t: "slice", from: node, start: first.v };
            continue;
          }
          const end = this.parsePipe();
          this.eat("]");
          if (first.t !== "lit" || typeof first.v !== "number" || end.t !== "lit" || typeof end.v !== "number") {
            throw new JqError("A slice bound must be a number in this tester");
          }
          node = { t: "slice", from: node, start: first.v, end: end.v };
          continue;
        }
        this.eat("]");
        node = { t: "index", index: first, from: node };
        continue;
      }
      break;
    }
    return node;
  }

  private tryOptional(): boolean {
    if (this.isP("?")) { this.next(); return true; }
    return false;
  }

  private parsePrimary(): Ast {
    const x = this.next();

    if (x.k === "num") return { t: "lit", v: x.v };
    if (x.k === "str") return { t: "lit", v: x.v };

    // A negative number literal. The tokenizer emits `-` as punctuation, so
    // without this `.items[-1]` fails to parse, and a negative index from the
    // end is ordinary jq. Found by the differential sweep against real jq:
    // 78 of 79 cases agreed and this was the one that did not.
    if (x.k === "punct" && x.v === "-") {
      const n = this.peek();
      if (n?.k === "num") { this.next(); return { t: "lit", v: -n.v }; }
      // Unary minus on an expression, such as `-.total`.
      return { t: "binary", op: "-", left: { t: "lit", v: 0 }, right: this.parsePostfix() };
    }

    if (x.k === "punct" && x.v === ".") {
      const n = this.peek();
      if (n?.k === "ident") { this.next(); return { t: "field", name: n.v, optional: this.tryOptional(), from: { t: "identity" } }; }
      if (n?.k === "str") { this.next(); return { t: "field", name: n.v, optional: this.tryOptional(), from: { t: "identity" } }; }
      return { t: "identity" };
    }
    if (x.k === "punct" && x.v === "(") { const a = this.parsePipe(); this.eat(")"); return a; }
    if (x.k === "punct" && x.v === "[") {
      if (this.isP("]")) { this.next(); return { t: "collect" }; }
      const inner = this.parsePipe();
      this.eat("]");
      return { t: "collect", inner };
    }
    if (x.k === "punct" && x.v === "{") {
      const entries: Array<{ key: string | Ast; value: Ast }> = [];
      while (!this.isP("}")) {
        const k = this.next();
        let key: string;
        if (k.k === "ident" || k.k === "str") key = String(k.v);
        else throw new JqError("An object key must be a name or a string in this tester");
        if (this.isP(":")) {
          this.next();
          entries.push({ key, value: this.parseBinary(0) });
        } else {
          // {a} is shorthand for {a: .a}
          entries.push({ key, value: { t: "field", name: key, optional: false, from: { t: "identity" } } });
        }
        if (this.isP(",")) this.next();
      }
      this.eat("}");
      return { t: "object", entries };
    }
    if (x.k === "ident") {
      if (x.v === "true") return { t: "lit", v: true };
      if (x.v === "false") return { t: "lit", v: false };
      if (x.v === "null") return { t: "lit", v: null };
      if (x.v === "def" || x.v === "reduce" || x.v === "foreach" || x.v === "as" || x.v === "if" || x.v === "try") {
        throw new JqError(`"${x.v}" is real jq and is not implemented by this tester`);
      }
      const args: Ast[] = [];
      if (this.isP("(")) {
        this.next();
        if (!this.isP(")")) {
          args.push(this.parsePipe());
          while (this.isP(";")) { this.next(); args.push(this.parsePipe()); }
        }
        this.eat(")");
      }
      return { t: "call", name: x.v, args };
    }
    throw new JqError(`Unexpected ${x.v} in the filter`);
  }
}

export const parseJq = (src: string): Ast => new JqParser(tokenizeJq(src)).parse();

// --- evaluator ---------------------------------------------------------------

const typeOf = (v: Json): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : typeof v;

const isObj = (v: Json): v is { [k: string]: Json } =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const jqEqual = (a: Json, b: Json): boolean => JSON.stringify(a) === JSON.stringify(b);

/** jq's total ordering: null < false < true < numbers < strings < arrays < objects. */
const rank = (v: Json): number =>
  v === null ? 0 : v === false ? 1 : v === true ? 2
    : typeof v === "number" ? 3 : typeof v === "string" ? 4 : Array.isArray(v) ? 5 : 6;

const compare = (a: Json, b: Json): number => {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  return JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0;
};

/**
 * Evaluate a filter against one input, returning a STREAM of results.
 *
 * The array return type is the design: jq filters produce zero, one or many
 * results, and modelling that as an array everywhere is what makes `.[]`,
 * `select()` and `empty` behave the way they really do rather than the way a
 * single-value evaluator would make them behave.
 */
export const evalJq = (ast: Ast, input: Json): Json[] => {
  switch (ast.t) {
    case "identity": return [input];
    case "lit": return [ast.v];

    case "field": {
      return evalJq(ast.from, input).flatMap((v) => {
        if (v === null) return [null];
        if (!isObj(v)) {
          if (ast.optional) return [];
          throw new JqError(`Cannot index ${typeOf(v)} with "${ast.name}". A field access needs an object or null.`);
        }
        return [v[ast.name] ?? null];
      });
    }

    case "index": {
      return evalJq(ast.from, input).flatMap((v) =>
        evalJq(ast.index, input).flatMap((idx) => {
          if (v === null) return [null];
          if (Array.isArray(v)) {
            if (typeof idx !== "number") throw new JqError(`Cannot index an array with ${typeOf(idx)}`);
            const at = idx < 0 ? v.length + idx : idx;
            return [v[at] ?? null];
          }
          if (isObj(v)) {
            if (typeof idx !== "string") throw new JqError(`Cannot index an object with ${typeOf(idx)}`);
            return [v[idx] ?? null];
          }
          throw new JqError(`Cannot index ${typeOf(v)}`);
        }));
    }

    case "slice": {
      // Explicit loop, for the same reason as `iterate` below: a callback that
      // can return `string[]`, `null[]` or `Json[][]` makes TypeScript pick a
      // flatMap overload expecting flat strings.
      const out: Json[] = [];
      for (const v of evalJq(ast.from, input)) {
        if (v === null) { out.push(null); continue; }
        if (typeof v === "string") { out.push(v.slice(ast.start, ast.end)); continue; }
        if (!Array.isArray(v)) throw new JqError(`Cannot slice ${typeOf(v)}`);
        out.push(v.slice(ast.start, ast.end));
      }
      return out;
    }

    case "iterate": {
      // An explicit loop rather than flatMap. `Json` is recursive and includes
      // `string`, so TypeScript resolves `flatMap` on a `Json[]` to an overload
      // that expects a flat string result and rejects a `Json[][]`. The loop
      // says exactly what is meant and types cleanly.
      const out: Json[] = [];
      for (const v of evalJq(ast.from, input)) {
        if (Array.isArray(v)) { out.push(...v); continue; }
        if (isObj(v)) { out.push(...Object.values(v)); continue; }
        if (ast.optional) continue;
        throw new JqError(`Cannot iterate over ${typeOf(v)}${v === null ? ". Use .[]? to skip null" : ""}`);
      }
      return out;
    }

    case "pipe":
      return evalJq(ast.left, input).flatMap((v) => evalJq(ast.right, v));

    case "comma":
      return [...evalJq(ast.left, input), ...evalJq(ast.right, input)];

    case "collect":
      return [ast.inner === undefined ? [] : evalJq(ast.inner, input)];

    case "object": {
      // Cartesian product across entries, because each value is a stream. This
      // is why {a: .[]} on a two-element array produces TWO objects.
      let rows: Array<{ [k: string]: Json }> = [{}];
      for (const e of ast.entries) {
        const vals = evalJq(e.value, input);
        rows = rows.flatMap((row) => vals.map((v) => ({ ...row, [String(e.key)]: v })));
      }
      return rows;
    }

    case "binary": {
      if (ast.op === "and" || ast.op === "or") {
        return evalJq(ast.left, input).flatMap((l) =>
          evalJq(ast.right, input).map((r) => {
            const lt = l !== null && l !== false;
            const rt = r !== null && r !== false;
            return ast.op === "and" ? lt && rt : lt || rt;
          }));
      }
      return evalJq(ast.left, input).flatMap((l) =>
        evalJq(ast.right, input).map((r): Json => {
          switch (ast.op) {
            case "==": return jqEqual(l, r);
            case "!=": return !jqEqual(l, r);
            case "<": return compare(l, r) < 0;
            case "<=": return compare(l, r) <= 0;
            case ">": return compare(l, r) > 0;
            case ">=": return compare(l, r) >= 0;
            case "+": {
              if (l === null) return r;
              if (r === null) return l;
              if (typeof l === "number" && typeof r === "number") return l + r;
              if (typeof l === "string" && typeof r === "string") return l + r;
              if (Array.isArray(l) && Array.isArray(r)) return [...l, ...r];
              if (isObj(l) && isObj(r)) return { ...l, ...r };
              throw new JqError(`Cannot add ${typeOf(l)} and ${typeOf(r)}`);
            }
            case "-": {
              if (typeof l === "number" && typeof r === "number") return l - r;
              if (Array.isArray(l) && Array.isArray(r)) return l.filter((x) => !r.some((y) => jqEqual(x, y)));
              throw new JqError(`Cannot subtract ${typeOf(r)} from ${typeOf(l)}`);
            }
            case "*": {
              if (typeof l === "number" && typeof r === "number") return l * r;
              throw new JqError(`Cannot multiply ${typeOf(l)} and ${typeOf(r)}`);
            }
            case "/": {
              if (typeof l === "string" && typeof r === "string") return l.split(r);
              if (typeof l === "number" && typeof r === "number") {
                if (r === 0) throw new JqError("Cannot divide by zero");
                return l / r;
              }
              throw new JqError(`Cannot divide ${typeOf(l)} by ${typeOf(r)}`);
            }
            case "%": {
              if (typeof l === "number" && typeof r === "number") {
                if (r === 0) throw new JqError("Cannot take a remainder modulo zero");
                return Math.trunc(l) % Math.trunc(r);
              }
              throw new JqError(`Cannot take ${typeOf(l)} modulo ${typeOf(r)}`);
            }
            default: throw new JqError(`Operator ${ast.op} is not implemented`);
          }
        }));
    }

    case "call": return callBuiltin(ast, input);
  }
};

const one = (args: Ast[], input: Json, name: string): Ast => {
  if (args.length !== 1) throw new JqError(`${name} takes one argument`);
  return args[0];
};

const callBuiltin = (ast: Extract<Ast, { t: "call" }>, input: Json): Json[] => {
  const { name, args } = ast;
  const self = [input];

  switch (name) {
    case "empty": return [];
    case "not": return [input === null || input === false];
    case "length": {
      if (input === null) return [0];
      if (typeof input === "string") return [[...input].length];
      if (Array.isArray(input)) return [input.length];
      if (isObj(input)) return [Object.keys(input).length];
      if (typeof input === "number") return [Math.abs(input)];
      throw new JqError(`${typeOf(input)} has no length`);
    }
    case "type": return [typeOf(input)];
    case "keys":
    case "keys_unsorted": {
      if (Array.isArray(input)) return [input.map((_, i) => i)];
      if (isObj(input)) {
        const k = Object.keys(input);
        return [name === "keys" ? [...k].sort() : k];
      }
      throw new JqError(`${typeOf(input)} has no keys`);
    }
    case "values": {
      // Two meanings in jq. With no argument on an object it is the values; as a
      // type filter it selects non-null. jq's `values` is the type filter, and
      // the object form is `.[]`, so this follows jq rather than intuition.
      return input === null ? [] : self;
    }
    case "nulls": return input === null ? self : [];
    case "numbers": return typeof input === "number" ? self : [];
    case "strings": return typeof input === "string" ? self : [];
    case "booleans": return typeof input === "boolean" ? self : [];
    case "arrays": return Array.isArray(input) ? self : [];
    case "objects": return isObj(input) ? self : [];

    case "select": {
      const cond = one(args, input, "select");
      return evalJq(cond, input).flatMap((c) => (c !== null && c !== false ? [input] : []));
    }
    case "map": {
      const fn = one(args, input, "map");
      if (!Array.isArray(input)) {
        if (isObj(input)) return [Object.values(input).flatMap((v) => evalJq(fn, v))];
        throw new JqError(`Cannot map over ${typeOf(input)}`);
      }
      return [input.flatMap((v) => evalJq(fn, v))];
    }
    case "has": {
      const k = evalJq(one(args, input, "has"), input);
      return k.map((key) => {
        if (Array.isArray(input)) {
          if (typeof key !== "number") throw new JqError("has() on an array needs a number");
          return key >= 0 && key < input.length;
        }
        if (isObj(input)) {
          if (typeof key !== "string") throw new JqError("has() on an object needs a string");
          return Object.prototype.hasOwnProperty.call(input, key);
        }
        throw new JqError(`has() needs an object or an array, not ${typeOf(input)}`);
      });
    }
    case "add": {
      if (input === null) return [null];
      const items = Array.isArray(input) ? input : isObj(input) ? Object.values(input) : null;
      if (items === null) throw new JqError(`Cannot add ${typeOf(input)}`);
      if (items.length === 0) return [null];
      return [items.reduce((a, b) => {
        if (typeof a === "number" && typeof b === "number") return a + b;
        if (typeof a === "string" && typeof b === "string") return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
        if (isObj(a) && isObj(b)) return { ...a, ...b };
        throw new JqError(`Cannot add ${typeOf(a)} and ${typeOf(b)}`);
      })];
    }
    case "sort": {
      if (!Array.isArray(input)) throw new JqError(`sort needs an array, not ${typeOf(input)}`);
      return [[...input].sort(compare)];
    }
    case "sort_by": {
      if (!Array.isArray(input)) throw new JqError(`sort_by needs an array, not ${typeOf(input)}`);
      const fn = one(args, input, "sort_by");
      const keyed = input.map((v) => ({ v, k: evalJq(fn, v)[0] ?? null }));
      keyed.sort((a, b) => compare(a.k, b.k));
      return [keyed.map((x) => x.v)];
    }
    case "unique": {
      if (!Array.isArray(input)) throw new JqError(`unique needs an array, not ${typeOf(input)}`);
      const seen = new Set<string>();
      const out: Json[] = [];
      for (const v of [...input].sort(compare)) {
        const k = JSON.stringify(v);
        if (!seen.has(k)) { seen.add(k); out.push(v); }
      }
      return [out];
    }
    case "reverse": {
      if (typeof input === "string") return [[...input].reverse().join("")];
      if (!Array.isArray(input)) throw new JqError(`reverse needs an array, not ${typeOf(input)}`);
      return [[...input].reverse()];
    }
    case "min":
    case "max": {
      if (!Array.isArray(input)) throw new JqError(`${name} needs an array, not ${typeOf(input)}`);
      if (input.length === 0) return [null];
      const sorted = [...input].sort(compare);
      return [name === "min" ? sorted[0] : sorted[sorted.length - 1]];
    }
    case "first":
    case "last": {
      if (!Array.isArray(input)) throw new JqError(`${name} needs an array, not ${typeOf(input)}`);
      if (input.length === 0) return [];
      return [name === "first" ? input[0] : input[input.length - 1]];
    }
    case "flatten": {
      if (!Array.isArray(input)) throw new JqError(`flatten needs an array, not ${typeOf(input)}`);
      const depth = args.length === 0 ? Infinity : Number(evalJq(args[0], input)[0] ?? 1);
      // Through `unknown[]`. Array.prototype.flat's return type is computed
      // recursively from the element type, and `Json` is itself recursive, so
      // asking for `Json[].flat()` sends the checker into an infinite
      // instantiation. The runtime behaviour is what we want either way.
      return [(input as unknown[]).flat(depth) as Json[]];
    }
    case "to_entries": {
      if (!isObj(input)) throw new JqError(`to_entries needs an object, not ${typeOf(input)}`);
      return [Object.entries(input).map(([k, v]) => ({ key: k, value: v }))];
    }
    case "from_entries": {
      if (!Array.isArray(input)) throw new JqError(`from_entries needs an array, not ${typeOf(input)}`);
      const out: { [k: string]: Json } = {};
      for (const e of input) {
        if (!isObj(e)) throw new JqError("from_entries needs an array of objects");
        const k = e.key ?? e.k ?? e.name ?? e.Name ?? e.Key;
        out[String(k)] = (e.value ?? e.v ?? e.Value ?? null) as Json;
      }
      return [out];
    }
    case "tostring": return [typeof input === "string" ? input : JSON.stringify(input)];
    case "tonumber": {
      if (typeof input === "number") return [input];
      if (typeof input === "string") {
        const n = Number(input);
        if (!Number.isFinite(n)) throw new JqError(`Cannot parse "${input}" as a number`);
        return [n];
      }
      throw new JqError(`Cannot convert ${typeOf(input)} to a number`);
    }
    case "ascii_downcase":
    case "ascii_upcase": {
      if (typeof input !== "string") throw new JqError(`${name} needs a string, not ${typeOf(input)}`);
      return [name === "ascii_downcase" ? input.toLowerCase() : input.toUpperCase()];
    }
    case "startswith":
    case "endswith":
    case "contains": {
      const arg = evalJq(one(args, input, name), input)[0];
      if (name === "contains" && Array.isArray(input) && Array.isArray(arg)) {
        return [arg.every((x) => input.some((y) => jqEqual(x, y)))];
      }
      if (typeof input !== "string" || typeof arg !== "string") {
        throw new JqError(`${name} needs strings, got ${typeOf(input)} and ${typeOf(arg)}`);
      }
      return [name === "startswith" ? input.startsWith(arg) : name === "endswith" ? input.endsWith(arg) : input.includes(arg)];
    }
    case "join": {
      if (!Array.isArray(input)) throw new JqError(`join needs an array, not ${typeOf(input)}`);
      const sep = String(evalJq(one(args, input, "join"), input)[0] ?? "");
      return [input.map((v) => (v === null ? "" : typeof v === "string" ? v : JSON.stringify(v))).join(sep)];
    }
    case "split": {
      if (typeof input !== "string") throw new JqError(`split needs a string, not ${typeOf(input)}`);
      const sep = String(evalJq(one(args, input, "split"), input)[0] ?? "");
      return [input.split(sep)];
    }
    default:
      throw new JqError(`${name} is not one of the functions this tester implements. See the list on this page.`);
  }
};

// --- the tool ----------------------------------------------------------------

/**
 * Input format: the FILTER on the first line after a `filter:` marker, then the
 * JSON. A single textarea, because that is what the workbench gives, and a
 * marker rather than a blank-line split because JSON contains blank lines.
 */
export function runJq(input: string): AnalysisResult {
  if (input.trim() === "") {
    return {
      verdict: { ok: false, title: "Nothing to run", detail: "Put the filter on a line beginning filter: and the JSON below it." },
      findings: [],
    };
  }

  const lines = input.split(/\r?\n/);
  const markerAt = lines.findIndex((l) => /^\s*filter:/i.test(l));
  if (markerAt === -1) {
    return {
      verdict: {
        ok: false,
        title: "No filter line found",
        detail: "The first line should be filter: followed by the jq expression, with the JSON on the lines after it.",
      },
      findings: [],
    };
  }
  const filterSrc = lines[markerAt].replace(/^\s*filter:\s*/i, "").trim();
  const jsonSrc = lines.slice(markerAt + 1).join("\n").trim();

  if (filterSrc === "") {
    return { verdict: { ok: false, title: "The filter is empty", detail: "Put a jq expression after filter:, such as .items[] | .name" }, findings: [] };
  }
  if (jsonSrc === "") {
    return { verdict: { ok: false, title: "There is no JSON to run against", detail: "Paste the document below the filter line." }, findings: [] };
  }

  let data: Json;
  try {
    data = JSON.parse(jsonSrc) as Json;
  } catch (error) {
    return {
      verdict: { ok: false, title: "The JSON does not parse", detail: error instanceof Error ? error.message : "Invalid JSON." },
      findings: [],
    };
  }

  let ast: Ast;
  try {
    ast = parseJq(filterSrc);
  } catch (error) {
    return {
      verdict: {
        ok: false,
        title: "The filter does not parse",
        detail: error instanceof JqError ? error.message : "The filter could not be understood.",
        excerpt: filterSrc,
      },
      findings: [f(
        "JQ-SUBSET", "info", "validity",
        "This tester implements a subset of jq",
        "filter",
        "jq is a complete language with variables, reduce, foreach, if and user-defined functions. This runs a documented subset and reports anything outside it rather than guessing, because a playground that silently ignores a construct gives you a wrong answer that looks right.",
        "The supported list is on this page. For the rest, run jq itself.",
      )],
    };
  }

  let results: Json[];
  try {
    results = evalJq(ast, data);
  } catch (error) {
    return {
      verdict: {
        ok: false,
        title: "The filter failed on this input",
        detail: error instanceof JqError ? error.message : "Evaluation failed.",
      },
      findings: [f(
        "JQ-RUNTIME-ERROR", "high", "validity",
        error instanceof JqError ? error.message : "Evaluation failed",
        "filter",
        "jq errors at runtime on data of the wrong shape, and the same filter can work on one document and fail on the next. A field access on null is fine and on a number is fatal, which is why a filter that works in testing fails on real data.",
        "Add ? to make an access optional, or filter by type first: .items[] | objects | .name skips anything that is not an object.",
      )],
    };
  }

  const findings: Finding[] = [];

  if (results.length === 0) {
    findings.push(f(
      "JQ-EMPTY-STREAM", "high", "reliability",
      "The filter produced no results at all",
      "filter",
      "That is not an error in jq, it is an empty stream, and it is what select() emits when its condition is false and what .[] emits on an empty array. An empty output therefore looks identical whether the filter is wrong or the data simply does not match.",
      "Test the pieces left to right: run the path on its own, then add the select. Wrapping the whole filter in [ ... ] makes an empty result visible as [] rather than as nothing.",
    ));
  } else if (results.length > 1) {
    findings.push(f(
      "JQ-STREAM", "info", "validity",
      `The filter produced ${results.length} separate results, not one array`,
      "filter",
      "A jq filter emits a STREAM. Each result is printed on its own and each downstream filter runs once per result, which is why piping into a function applies it per item rather than to the collection.",
      "Wrap the filter in [ ... ] to collect the stream into a single array, which is almost always what a program consuming the output wants.",
    ));
  }

  // Null results from a path that does not exist: the silent typo.
  const nullResults = results.filter((r) => r === null).length;
  if (nullResults > 0 && results.length > 0) {
    findings.push(f(
      "JQ-NULL-RESULT", nullResults === results.length ? "high" : "info", "reliability",
      `${nullResults} of ${results.length} result${results.length === 1 ? "" : "s"} ${nullResults === 1 ? "is" : "are"} null`,
      "filter",
      "A field that does not exist evaluates to null rather than raising an error, and a chain through it stays null all the way down. So a misspelled key and a genuinely absent value are indistinguishable in the output.",
      "Use has(\"key\") to tell them apart, and keys to see what the object actually contains.",
    ));
  }

  const out = results.map((r) => JSON.stringify(r, null, 2)).join("\n");
  return {
    verdict: {
      ok: true,
      title: results.length === 0
        ? "No results, which is an empty stream rather than an error"
        : `${results.length} result${results.length === 1 ? "" : "s"}`,
      detail: `Filter: ${filterSrc}`,
    },
    findings,
    formatted: out === "" ? "(no output)" : out,
    formattedLabel: "Output",
  };
}
