// A strict JSON parser that reports where the problem is and what it probably
// was.
//
// Why not JSON.parse: its error messages are not a stable interface. Node 22
// dropped the character offset from several of them, V8 phrases the same fault
// differently across versions, and none of them ever say "you left a trailing
// comma". For a tool whose entire job is telling someone which line is wrong,
// borrowing that is not good enough.
//
// So this is a small recursive-descent parser that tracks line and column and
// names the specific mistake. It accepts exactly what RFC 8259 accepts, which
// matters here: AWS will reject a policy this parser rejects.

import { buildExcerpt, type Finding, type Verdict } from "./findings";

interface JsonError {
  message: string;
  line: number;
  column: number;
}

export interface JsonParseResult {
  verdict: Verdict;
  /** The parsed value, when parsing succeeded. */
  value?: unknown;
  /** Non-fatal problems, e.g. duplicate keys. */
  findings: Finding[];
}

const IDENT_START = /[A-Za-z_$]/;

class JsonParser {
  private i = 0;
  private line = 1;
  private column = 1;
  readonly duplicates: Array<{ key: string; line: number }> = [];

  constructor(private readonly src: string) {}

  private fail(message: string): never {
    throw { message, line: this.line, column: this.column } satisfies JsonError;
  }

  private eof(): boolean {
    return this.i >= this.src.length;
  }

  private peek(offset = 0): string {
    return this.src[this.i + offset] ?? "";
  }

  private next(): string {
    const ch = this.src[this.i++] ?? "";
    if (ch === "\n") {
      this.line++;
      this.column = 1;
    } else {
      this.column++;
    }
    return ch;
  }

  private expect(ch: string, what: string): void {
    if (this.peek() !== ch) this.fail(what);
    this.next();
  }

  private ws(): void {
    for (;;) {
      const ch = this.peek();

      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        this.next();
        continue;
      }

      // Comments are the single most common thing people paste in by accident,
      // usually from a Terraform file or a doc example.
      if (ch === "/" && (this.peek(1) === "/" || this.peek(1) === "*")) {
        this.fail(
          "JSON does not support comments. Terraform, YAML and JavaScript all allow them, so they arrive here by copy and paste. Delete the comment, or move it into a Sid.",
        );
      }

      return;
    }
  }

  /** Entry point: a single value, then nothing but whitespace. */
  parse(): unknown {
    this.ws();
    if (this.eof()) {
      this.fail("The input is empty.");
    }
    const value = this.parseValue();
    this.ws();
    if (!this.eof()) {
      this.fail(
        "There is more content after the end of the document. A JSON file holds exactly one value, so if you pasted two policies, check them one at a time.",
      );
    }
    return value;
  }

  private parseValue(): unknown {
    const ch = this.peek();

    if (ch === "{") return this.parseObject();
    if (ch === "[") return this.parseArray();
    if (ch === '"') return this.parseString();

    if (ch === "'") {
      this.fail(
        "JSON strings must use double quotes. Single quotes are valid in JavaScript, Python and YAML, and rejected here.",
      );
    }

    if (ch === "-" || (ch >= "0" && ch <= "9")) return this.parseNumber();

    if (this.src.startsWith("true", this.i)) return this.literal("true", true);
    if (this.src.startsWith("false", this.i)) return this.literal("false", false);
    if (this.src.startsWith("null", this.i)) return this.literal("null", null);

    for (const [word, advice] of [
      ["True", 'JSON booleans are lowercase: write true, not True.'],
      ["False", "JSON booleans are lowercase: write false, not False."],
      ["TRUE", "JSON booleans are lowercase: write true, not TRUE."],
      ["FALSE", "JSON booleans are lowercase: write false, not FALSE."],
      ["None", "JSON has no None. Write null."],
      ["undefined", "JSON has no undefined. Write null, or remove the key."],
      ["NaN", "JSON has no NaN. Numbers must be finite."],
      ["Infinity", "JSON has no Infinity. Numbers must be finite."],
    ] as const) {
      if (this.src.startsWith(word, this.i)) this.fail(advice);
    }

    if (ch === "") {
      this.fail(
        "The document ends here, in the middle of a value. Something opened earlier was never closed.",
      );
    }

    if (IDENT_START.test(ch)) {
      this.fail(
        `A bare word starts here. Every JSON string, including every key, has to be wrapped in double quotes.`,
      );
    }

    this.fail(`Unexpected character "${ch}".`);
  }

  private literal<T>(word: string, value: T): T {
    for (let n = 0; n < word.length; n++) this.next();
    return value;
  }

  private parseObject(): Record<string, unknown> {
    this.next(); // {
    const out: Record<string, unknown> = {};
    this.ws();

    if (this.peek() === "}") {
      this.next();
      return out;
    }

    for (;;) {
      this.ws();

      if (this.peek() === "}") {
        this.fail(
          "There is a comma before this closing brace with no entry after it. JSON does not allow trailing commas, unlike JavaScript, Python and HCL.",
        );
      }

      if (this.peek() === "'") {
        this.fail(
          "Keys must be wrapped in double quotes. Single quotes are not valid JSON.",
        );
      }

      if (this.peek() !== '"') {
        if (IDENT_START.test(this.peek())) {
          this.fail(
            "This key is not quoted. Unlike JavaScript object literals, every JSON key must be a double-quoted string.",
          );
        }
        this.fail("A double-quoted key was expected here.");
      }

      const keyLine = this.line;
      const key = this.parseString();

      if (Object.prototype.hasOwnProperty.call(out, key)) {
        this.duplicates.push({ key, line: keyLine });
      }

      this.ws();
      if (this.peek() !== ":") {
        this.fail(
          `A colon was expected after the key "${key}". A comma here instead usually means a key and its value got separated.`,
        );
      }
      this.next();

      this.ws();
      out[key] = this.parseValue();

      this.ws();
      const ch = this.peek();

      if (ch === ",") {
        this.next();
        continue;
      }
      if (ch === "}") {
        this.next();
        return out;
      }
      if (ch === "") {
        this.fail(
          "The document ends before this object is closed. A closing brace is missing.",
        );
      }
      this.fail(
        ch === '"'
          ? "A new key starts here, but the previous entry was never closed off with a comma."
          : `A comma or a closing brace was expected here, but "${ch}" was found. A missing comma between two entries is the usual cause.`,
      );
    }
  }

  private parseArray(): unknown[] {
    this.next(); // [
    const out: unknown[] = [];
    this.ws();

    if (this.peek() === "]") {
      this.next();
      return out;
    }

    for (;;) {
      this.ws();

      if (this.peek() === "]") {
        this.fail(
          "There is a comma before this closing bracket with no value after it. JSON does not allow trailing commas, unlike JavaScript, Python and HCL.",
        );
      }

      out.push(this.parseValue());
      this.ws();
      const ch = this.peek();

      if (ch === ",") {
        this.next();
        continue;
      }
      if (ch === "]") {
        this.next();
        return out;
      }
      if (ch === "") {
        this.fail(
          "The document ends before this array is closed. A closing bracket is missing.",
        );
      }
      this.fail(
        `A comma or a closing bracket was expected here, but "${ch}" was found. A missing comma between two items is the usual cause.`,
      );
    }
  }

  private parseString(): string {
    this.next(); // opening quote
    let out = "";

    for (;;) {
      const ch = this.peek();

      if (ch === "") {
        this.fail(
          "The document ends inside a string. The opening quote was never closed.",
        );
      }

      if (ch === "\n") {
        this.fail(
          "A string cannot span lines. Use \\n inside the string for a line break.",
        );
      }

      if (ch === '"') {
        this.next();
        return out;
      }

      if (ch === "\\") {
        this.next();
        const escape = this.peek();
        const simple: Record<string, string> = {
          '"': '"',
          "\\": "\\",
          "/": "/",
          b: "\b",
          f: "\f",
          n: "\n",
          r: "\r",
          t: "\t",
        };

        if (simple[escape] !== undefined) {
          this.next();
          out += simple[escape];
          continue;
        }

        if (escape === "u") {
          this.next();
          let hex = "";
          for (let n = 0; n < 4; n++) {
            const digit = this.peek();
            if (!/[0-9a-fA-F]/.test(digit)) {
              this.fail("\\u must be followed by exactly four hex digits.");
            }
            hex += this.next();
          }
          out += String.fromCharCode(parseInt(hex, 16));
          continue;
        }

        this.fail(
          `"\\${escape}" is not a valid escape. JSON allows \\" \\\\ \\/ \\b \\f \\n \\r \\t and \\uXXXX. A Windows path needs its backslashes doubled.`,
        );
      }

      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        this.fail(
          "There is an unescaped control character in this string. A literal tab or newline has to be written as \\t or \\n.",
        );
      }

      out += this.next();
    }
  }

  private parseNumber(): number {
    const start = this.i;

    if (this.peek() === "-") this.next();

    if (this.peek() === "0") {
      this.next();
      if (/[0-9]/.test(this.peek())) {
        this.fail(
          "A number cannot have a leading zero in JSON. If this is meant to be text, such as a file mode or an account id, wrap it in quotes.",
        );
      }
    } else if (/[1-9]/.test(this.peek())) {
      while (/[0-9]/.test(this.peek())) this.next();
    } else {
      this.fail("A digit was expected here.");
    }

    if (this.peek() === ".") {
      this.next();
      if (!/[0-9]/.test(this.peek())) {
        this.fail("A decimal point has to be followed by at least one digit.");
      }
      while (/[0-9]/.test(this.peek())) this.next();
    }

    if (this.peek() === "e" || this.peek() === "E") {
      this.next();
      if (this.peek() === "+" || this.peek() === "-") this.next();
      if (!/[0-9]/.test(this.peek())) {
        this.fail("An exponent has to be followed by at least one digit.");
      }
      while (/[0-9]/.test(this.peek())) this.next();
    }

    return Number(this.src.slice(start, this.i));
  }
}

const isJsonError = (value: unknown): value is JsonError =>
  !!value &&
  typeof value === "object" &&
  typeof (value as JsonError).message === "string" &&
  typeof (value as JsonError).line === "number";

/**
 * Validate and parse. A syntax error is returned as a failing verdict with a
 * line, a column and an excerpt, never thrown.
 */
export const parseJson = (src: string): JsonParseResult => {
  const parser = new JsonParser(src);

  try {
    const value = parser.parse();

    const findings: Finding[] = parser.duplicates.map((entry) => ({
      id: "JSON_DUPLICATE_KEY",
      severity: "high",
      lens: "validity",
      title: `The key "${entry.key}" appears more than once`,
      resource: `line ${entry.line}`,
      line: entry.line,
      detail:
        "JSON parsers are allowed to disagree here, and they do: most keep the last occurrence and silently discard the first. Whichever one you meant, only one of them takes effect.",
      fix: `Remove or rename one of the "${entry.key}" entries.`,
    }));

    return {
      verdict: {
        ok: true,
        title: "Valid JSON",
        detail: "The document is well-formed and parses cleanly.",
      },
      value,
      findings,
    };
  } catch (err) {
    if (isJsonError(err)) {
      return {
        verdict: {
          ok: false,
          title: "Invalid JSON",
          detail: err.message,
          line: err.line,
          column: err.column,
          excerpt: buildExcerpt(src, err.line, err.column),
        },
        findings: [],
      };
    }

    return {
      verdict: {
        ok: false,
        title: "Invalid JSON",
        detail: err instanceof Error ? err.message : String(err),
      },
      findings: [],
    };
  }
};
