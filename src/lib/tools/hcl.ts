// A small, forgiving HCL2 parser, enough to reason about Terraform config.
//
// It is deliberately not a full HCL implementation: expressions are kept as
// raw source rather than evaluated, because the rules only ever need literal
// values (`acl = "public-read"`, `cidr_blocks = ["0.0.0.0/0"]`). Anything
// interpolated or computed is reported as "not a literal" so a rule can stay
// quiet instead of guessing, which is the right trade for a public tool: a
// false positive on someone's real infrastructure costs more trust than a
// missed finding costs.
//
// Handles: nested blocks, labels, comments (#, //, /* */), heredocs, lists,
// objects, and quoted strings with ${} interpolation.

export interface HclAttr {
  /** Source text of the right-hand side, trimmed. */
  raw: string;
  /**
   * The literal value when the expression is one (string, number, boolean,
   * null, or a list/object of literals). `undefined` for anything referencing
   * a variable, function or interpolation.
   */
  value: unknown;
  /** 1-based line of the attribute name. */
  line: number;
}

export interface HclBlock {
  /** `resource`, `data`, `module`, `variable`, `provider`, ... */
  type: string;
  /** e.g. `["aws_s3_bucket", "logs"]`. */
  labels: string[];
  attrs: Record<string, HclAttr>;
  /** Nested blocks, e.g. `ingress`, `root_block_device`. */
  blocks: HclBlock[];
  /** 1-based line of the block header. */
  line: number;
  /** Source slice covering the whole block, used for evidence snippets. */
  raw: string;
}

const IDENT = /[A-Za-z0-9_.\-*]/;

class Parser {
  private i = 0;
  private line = 1;

  constructor(private readonly src: string) {}

  private eof(): boolean {
    return this.i >= this.src.length;
  }

  private peek(offset = 0): string {
    return this.src[this.i + offset] ?? "";
  }

  /** Advance one character, keeping the line counter honest. */
  private next(): string {
    const ch = this.src[this.i++] ?? "";
    if (ch === "\n") this.line++;
    return ch;
  }

  private skipTrivia(stopAtNewline = false): void {
    for (;;) {
      const ch = this.peek();
      if (ch === "") return;

      if (ch === "\n" && stopAtNewline) return;
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        this.next();
        continue;
      }
      if (ch === "#" || (ch === "/" && this.peek(1) === "/")) {
        while (!this.eof() && this.peek() !== "\n") this.next();
        continue;
      }
      if (ch === "/" && this.peek(1) === "*") {
        this.next();
        this.next();
        while (!this.eof() && !(this.peek() === "*" && this.peek(1) === "/")) {
          this.next();
        }
        if (!this.eof()) {
          this.next();
          this.next();
        }
        continue;
      }
      return;
    }
  }

  private readIdent(): string {
    let out = "";
    while (!this.eof() && IDENT.test(this.peek())) out += this.next();
    return out;
  }

  /**
   * Read a double-quoted string. Returns the literal text, or `undefined` when
   * the string contains `${...}` interpolation (so it is not a known value).
   */
  private readString(): string | undefined {
    this.next(); // opening quote
    let out = "";
    let interpolated = false;

    while (!this.eof()) {
      const ch = this.peek();

      if (ch === "\\") {
        this.next();
        const escaped = this.next();
        const map: Record<string, string> = {
          n: "\n",
          t: "\t",
          r: "\r",
          '"': '"',
          "\\": "\\",
        };
        out += map[escaped] ?? escaped;
        continue;
      }

      if (ch === '"') {
        this.next();
        break;
      }

      // ${ ... }: skip the whole interpolation, tracking nested braces.
      if (ch === "$" && this.peek(1) === "{") {
        interpolated = true;
        this.next();
        this.next();
        let depth = 1;
        while (!this.eof() && depth > 0) {
          const inner = this.next();
          if (inner === "{") depth++;
          else if (inner === "}") depth--;
          else if (inner === '"') {
            while (!this.eof() && this.peek() !== '"') {
              if (this.peek() === "\\") this.next();
              this.next();
            }
            this.next();
          }
        }
        continue;
      }

      out += this.next();
    }

    return interpolated ? undefined : out;
  }

  /** `<<TAG` / `<<-TAG` through the terminating line. */
  private readHeredoc(): string {
    this.next(); // <
    this.next(); // <
    if (this.peek() === "-") this.next();
    const tag = this.readIdent();

    // Skip to the end of the opening line.
    while (!this.eof() && this.peek() !== "\n") this.next();
    if (!this.eof()) this.next();

    const lines: string[] = [];
    for (;;) {
      if (this.eof()) break;
      let current = "";
      while (!this.eof() && this.peek() !== "\n") current += this.next();
      if (!this.eof()) this.next();
      if (current.trim() === tag) break;
      lines.push(current);
    }

    // Heredocs are usually indented with the block; strip the common indent so
    // embedded JSON parses cleanly.
    const indents = lines
      .filter((l) => l.trim() !== "")
      .map((l) => l.length - l.trimStart().length);
    const strip = indents.length ? Math.min(...indents) : 0;
    return lines.map((l) => l.slice(strip)).join("\n");
  }

  private readList(): unknown {
    this.next(); // [
    const items: unknown[] = [];
    let literal = true;

    for (;;) {
      this.skipTrivia();
      if (this.eof()) break;
      if (this.peek() === "]") {
        this.next();
        break;
      }
      const item = this.parseValue();
      if (item.value === undefined) literal = false;
      items.push(item.value);
      this.skipTrivia();
      if (this.peek() === ",") this.next();
    }

    // A list is a known value only if every element is. Partially-known lists
    // would make `contains(x, "0.0.0.0/0")` style checks unreliable.
    return literal ? items : undefined;
  }

  private readObject(): unknown {
    this.next(); // {
    const out: Record<string, unknown> = {};
    let literal = true;

    for (;;) {
      this.skipTrivia();
      if (this.eof()) break;
      if (this.peek() === "}") {
        this.next();
        break;
      }

      const key =
        this.peek() === '"' ? (this.readString() ?? "") : this.readIdent();
      if (key === "") {
        this.next(); // never stall on unexpected input
        continue;
      }

      this.skipTrivia();
      if (this.peek() === "=" || this.peek() === ":") this.next();

      const value = this.parseValue();
      if (value.value === undefined) literal = false;
      out[key] = value.value;

      this.skipTrivia();
      if (this.peek() === ",") this.next();
    }

    return literal ? out : undefined;
  }

  /** Consume an expression we cannot evaluate, stopping at the right place. */
  private skipExpression(): void {
    let depth = 0;
    while (!this.eof()) {
      const ch = this.peek();

      if (ch === '"') {
        this.readString();
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") {
        depth++;
        this.next();
        continue;
      }
      if (ch === ")" || ch === "]" || ch === "}") {
        if (depth === 0) return;
        depth--;
        this.next();
        continue;
      }
      if (depth === 0 && (ch === "\n" || ch === ",")) return;
      if (ch === "#" || (ch === "/" && this.peek(1) === "/")) return;
      this.next();
    }
  }

  private parseValue(): { raw: string; value: unknown } {
    this.skipTrivia(true);
    const start = this.i;
    const ch = this.peek();
    let value: unknown;

    if (ch === '"') {
      value = this.readString();
    } else if (ch === "<" && this.peek(1) === "<") {
      value = this.readHeredoc();
    } else if (ch === "[") {
      value = this.readList();
    } else if (ch === "{") {
      value = this.readObject();
    } else {
      const word = /[A-Za-z0-9_.\-+]/.test(ch) ? this.peekWord() : "";
      if (word === "true" || word === "false") {
        this.i += word.length;
        value = word === "true";
      } else if (word === "null") {
        this.i += word.length;
        value = null;
      } else if (/^-?\d+(\.\d+)?$/.test(word) && word !== "") {
        this.i += word.length;
        value = Number(word);
      } else {
        this.skipExpression();
        value = undefined;
      }

      // A bare literal followed by an operator (`1 + 2`, `true && x`) is an
      // expression after all, so re-read it as one.
      if (value !== undefined) {
        const save = this.i;
        this.skipTrivia(true);
        if (/[+\-*/%?<>=!&|]/.test(this.peek())) {
          this.i = save;
          this.skipExpression();
          value = undefined;
        } else {
          this.i = save;
        }
      }
    }

    return { raw: this.src.slice(start, this.i).trim(), value };
  }

  /** The identifier-ish run at the cursor, without consuming it. */
  private peekWord(): string {
    let j = this.i;
    let out = "";
    while (j < this.src.length && /[A-Za-z0-9_.\-+]/.test(this.src[j]!)) {
      out += this.src[j];
      j++;
    }
    return out;
  }

  /** Parse a body up to (not including) `}` or EOF. */
  parseBody(): { attrs: Record<string, HclAttr>; blocks: HclBlock[] } {
    const attrs: Record<string, HclAttr> = {};
    const blocks: HclBlock[] = [];

    for (;;) {
      this.skipTrivia();
      if (this.eof() || this.peek() === "}") break;

      const startPos = this.i;
      const startLine = this.line;
      const name =
        this.peek() === '"' ? (this.readString() ?? "") : this.readIdent();

      if (name === "") {
        this.next(); // unrecognised character; keep moving
        continue;
      }

      this.skipTrivia(true);

      if (this.peek() === "=" && this.peek(1) !== "=") {
        this.next();
        const { raw, value } = this.parseValue();
        attrs[name] = { raw, value, line: startLine };
        continue;
      }

      // Otherwise it is a block: read labels until the opening brace.
      const labels: string[] = [];
      for (;;) {
        this.skipTrivia(true);
        const ch = this.peek();
        if (ch === "{" || ch === "" || ch === "\n") break;
        if (ch === '"') {
          labels.push(this.readString() ?? "");
          continue;
        }
        if (IDENT.test(ch)) {
          labels.push(this.readIdent());
          continue;
        }
        break;
      }

      this.skipTrivia();
      if (this.peek() !== "{") continue; // not a block after all; skip it

      this.next(); // {
      const body = this.parseBody();
      this.skipTrivia();
      if (this.peek() === "}") this.next();

      blocks.push({
        type: name,
        labels,
        attrs: body.attrs,
        blocks: body.blocks,
        line: startLine,
        raw: this.src.slice(startPos, this.i),
      });
    }

    return { attrs, blocks };
  }
}

/** Parse Terraform source into its top-level blocks. */
export const parseHcl = (src: string): HclBlock[] =>
  new Parser(src).parseBody().blocks;

// --- accessors ------------------------------------------------------------
// Rules read attributes through these so that "absent" and "not a literal"
// stay distinguishable from "present and false".

export const attr = (block: HclBlock, name: string): HclAttr | undefined =>
  block.attrs[name];

export const str = (block: HclBlock, name: string): string | undefined => {
  const value = block.attrs[name]?.value;
  return typeof value === "string" ? value : undefined;
};

export const bool = (block: HclBlock, name: string): boolean | undefined => {
  const value = block.attrs[name]?.value;
  return typeof value === "boolean" ? value : undefined;
};

export const num = (block: HclBlock, name: string): number | undefined => {
  const value = block.attrs[name]?.value;
  return typeof value === "number" ? value : undefined;
};

export const list = (block: HclBlock, name: string): unknown[] | undefined => {
  const value = block.attrs[name]?.value;
  return Array.isArray(value) ? value : undefined;
};

export const strList = (block: HclBlock, name: string): string[] | undefined =>
  list(block, name)?.filter((v): v is string => typeof v === "string");

/** Direct child blocks of a given type. */
export const children = (block: HclBlock, type: string): HclBlock[] =>
  block.blocks.filter((b) => b.type === type);

/** First direct child of a given type. */
export const child = (block: HclBlock, type: string): HclBlock | undefined =>
  block.blocks.find((b) => b.type === type);

/** Every descendant block of a given type, at any depth. */
export const descendants = (block: HclBlock, type: string): HclBlock[] => {
  const out: HclBlock[] = [];
  const walk = (b: HclBlock) => {
    for (const nested of b.blocks) {
      if (nested.type === type) out.push(nested);
      walk(nested);
    }
  };
  walk(block);
  return out;
};

/** `aws_s3_bucket.logs` for a resource, `data.aws_ami.x` for a data source. */
export const address = (block: HclBlock): string => {
  if (block.type === "resource") return block.labels.join(".");
  return [block.type, ...block.labels].join(".");
};

/** The `line`-th line of the source, trimmed, for evidence snippets. */
export const sourceLine = (src: string, line: number): string =>
  (src.split("\n")[line - 1] ?? "").trim();
