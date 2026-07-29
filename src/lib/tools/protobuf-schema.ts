// The `.proto` schema model that the protobuf tools on this site read through.
//
// ## Why this is hand-written and `protobufjs` is not installed
//
// `protobufjs` was spiked and measured on 2026-07-29: 119 kB minified, 34.6 kB
// gzipped once a `.proto` is parsed, against under 1 kB for a typical tool chunk
// here. It runs in a browser and its reflection model is faithful to
// `descriptor.proto`, so weight alone would be arguable. Four things settled it,
// and the first two are the same argument that kept `avsc` out:
//
//   1. **The canonical proto3 JSON mapping is not implemented.** `toObject`
//      returns `{seconds, nanos}` for a `google.protobuf.Timestamp`, bytes as an
//      index-keyed object, and zero-valued fields that the mapping omits. RFC
//      3339 timestamps, `"3.5s"` durations, base64 bytes, wrapper unwrapping and
//      `Any`'s `@type` are all absent. That mapping IS the converter page, so it
//      had to be written by hand whatever else was imported, and it needs a
//      schema model to work over. Importing one as well would mean two models.
//   2. **A validator's product is its error message.** `protobufjs` reports
//      `required string a = 1;` in a proto3 file as `illegal token 'required'
//      (line 2)`. That is the single most common proto2-to-proto3 migration
//      mistake and it deserves to be named. A file with no `syntax` line gives
//      `illegal token 'string' (line 1)` rather than saying that a missing
//      `syntax` line means proto2 and the semantics differ.
//   3. **It accepts field numbers `protoc` rejects.** `string a = 19000;` parses
//      clean. 19000 to 19999 is reserved for the protobuf implementation and
//      `protoc` refuses it, so a schema that will not compile gets through
//      review.
//   4. **The well-known types do not resolve through `parse()` at all.** They
//      are bundled in `protobuf.common` but are only consulted on the async
//      `root.load()` path, which in a browser is a network fetch. Every schema
//      importing `google/protobuf/timestamp.proto` therefore needs hand-written
//      plumbing regardless, and those imports are everywhere in Kafka protobuf.
//
// So the model, the wire codec (`protobuf-wire.ts`) and the JSON mapping
// (`protobuf-json.ts`) are all ours. `protobufjs` is still used, in a scratch
// directory, as the oracle that generates the wire vectors in
// `__check-protobuf-wire.ts`: its encoder is conformance-tested even though its
// parser diagnostics are not what these pages need.
//
// ## The two-stage split, which is the house pattern
//
// `parseProto` answers "is this a `.proto`", once, with a line and a column.
// Everything `protoc` accepts and that still bites people is a **finding** from
// `lintProto` rather than a parse failure: a proto3 field with no presence, two
// enums in one message sharing a value name, an `int64` that becomes a string in
// JSON. Those are the reason the pages exist, and reporting them as syntax
// errors would be wrong about what `protoc` does.
//
// ## Name resolution follows protoc, including the part that surprises people
//
// `resolveTypeName` implements `DescriptorBuilder::LookupSymbol`: for a relative
// name, walk scopes innermost to outermost and match on the **first component**,
// then require the remainder to resolve inside whatever that found. This is not
// the same as trying the whole name in each scope, and the difference is the
// source of protobuf's most confusing resolution errors, so it is reproduced
// rather than simplified.

import type { Finding } from "./findings";
import { MAX_FIELD_NUMBER, MIN_FIELD_NUMBER, RESERVED_RANGE_START, RESERVED_RANGE_END } from "./protobuf-wire";

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

export type ProtoSyntax = "proto2" | "proto3";

export interface ProtoPos {
  line: number;
  column: number;
}

export type ScalarType =
  | "double" | "float"
  | "int32" | "int64" | "uint32" | "uint64"
  | "sint32" | "sint64"
  | "fixed32" | "fixed64" | "sfixed32" | "sfixed64"
  | "bool" | "string" | "bytes";

export const SCALAR_TYPES: readonly ScalarType[] = [
  "double", "float", "int32", "int64", "uint32", "uint64",
  "sint32", "sint64", "fixed32", "fixed64", "sfixed32", "sfixed64",
  "bool", "string", "bytes",
];

const SCALARS = new Set<string>(SCALAR_TYPES);

export const isScalar = (name: string): name is ScalarType => SCALARS.has(name);

/** Which wire type each scalar rides on. Drives the decoder's type checking. */
export const SCALAR_WIRE_TYPE: Record<ScalarType, number> = {
  double: 1, float: 5,
  int32: 0, int64: 0, uint32: 0, uint64: 0,
  sint32: 0, sint64: 0,
  fixed32: 5, fixed64: 1, sfixed32: 5, sfixed64: 1,
  bool: 0, string: 2, bytes: 2,
};

/**
 * Types a map key may take. Floating point, bytes, enums and messages are
 * excluded by the specification, and the exclusion of `bytes` is the one people
 * are surprised by.
 */
export const MAP_KEY_TYPES: readonly ScalarType[] = [
  "int32", "int64", "uint32", "uint64", "sint32", "sint64",
  "fixed32", "fixed64", "sfixed32", "sfixed64", "bool", "string",
];

const MAP_KEYS = new Set<string>(MAP_KEY_TYPES);

export type FieldLabel = "optional" | "required" | "repeated" | "singular";

export interface ProtoOption {
  name: string;
  /** True for `(custom.option)` form, which protoc resolves against extensions. */
  custom: boolean;
  value: OptionValue;
  pos: ProtoPos;
}

export type OptionValue =
  | { kind: "string"; value: string }
  | { kind: "number"; value: number; raw: string }
  | { kind: "bool"; value: boolean }
  | { kind: "ident"; value: string }
  | { kind: "aggregate"; value: string };

export interface ProtoField {
  name: string;
  /** protoc's ToJsonName, or the `json_name` option when one is given. */
  jsonName: string;
  number: number;
  /** The type exactly as written, before resolution. */
  typeName: string;
  label: FieldLabel;
  /** proto3 `optional`, which creates a synthetic one-of and restores presence. */
  proto3Optional: boolean;
  /** Set for `map<k, v>` fields. */
  map?: { keyType: string; valueType: string };
  /** Name of the containing oneof, synthetic ones included. */
  oneof?: string;
  options: ProtoOption[];
  /** proto2 `[default = ...]`. */
  defaultValue?: OptionValue;
  pos: ProtoPos;
  /** proto2 group bodies, which are a message and a field at once. */
  group?: ProtoMessage;
}

export interface ProtoOneof {
  name: string;
  /** True for the one-of proto3 `optional` generates behind the scenes. */
  synthetic: boolean;
  options: ProtoOption[];
  pos: ProtoPos;
}

export interface ProtoEnumValue {
  name: string;
  number: number;
  options: ProtoOption[];
  pos: ProtoPos;
}

export interface ProtoEnum {
  name: string;
  fullName: string;
  values: ProtoEnumValue[];
  allowAlias: boolean;
  reservedNumbers: Array<[number, number]>;
  reservedNames: string[];
  options: ProtoOption[];
  pos: ProtoPos;
}

export interface ProtoMessage {
  name: string;
  fullName: string;
  fields: ProtoField[];
  oneofs: ProtoOneof[];
  messages: ProtoMessage[];
  enums: ProtoEnum[];
  reservedNumbers: Array<[number, number]>;
  reservedNames: string[];
  extensionRanges: Array<[number, number]>;
  options: ProtoOption[];
  /** True for a proto2 `group`, which prints differently and is deprecated. */
  isGroup: boolean;
  pos: ProtoPos;
}

export interface ProtoMethod {
  name: string;
  inputType: string;
  outputType: string;
  clientStreaming: boolean;
  serverStreaming: boolean;
  options: ProtoOption[];
  pos: ProtoPos;
}

export interface ProtoService {
  name: string;
  fullName: string;
  methods: ProtoMethod[];
  options: ProtoOption[];
  pos: ProtoPos;
}

export interface ProtoImport {
  path: string;
  kind: "normal" | "public" | "weak";
  pos: ProtoPos;
}

export interface ProtoFile {
  syntax: ProtoSyntax;
  /** True when no `syntax` line was present, which means proto2 by definition. */
  syntaxImplicit: boolean;
  /** Set when the file declares `edition = "..."`, which is not supported here. */
  edition?: string;
  package: string;
  imports: ProtoImport[];
  messages: ProtoMessage[];
  enums: ProtoEnum[];
  services: ProtoService[];
  options: ProtoOption[];
}

/** Everything defined in the file, by fullname, for resolution and lookup. */
export type SymbolKind = "message" | "enum" | "service";

export interface ProtoSymbols {
  messages: Map<string, ProtoMessage>;
  enums: Map<string, ProtoEnum>;
  services: Map<string, ProtoService>;
  kinds: Map<string, SymbolKind>;
  /**
   * Every prefix of the package, as its own scope: `a.b.c` contributes `a`,
   * `a.b` and `a.b.c`.
   *
   * These have to be here for resolution to work. protoc registers package
   * components in the same symbol table as types, so `p.A` referenced from
   * inside `p.B` matches on the first component `p` finding the *package*, and
   * then resolves `p.A` within it. Without them the walk falls off the end and
   * reports a type that plainly exists as undefined, which is what this
   * implementation did until the differential run against `buf` caught it.
   */
  packages: Set<string>;
  /** Names declared more than once in one scope, which protoc refuses. */
  duplicates: Array<{ name: string; scope: string; line: number }>;
}

export interface ProtoParse {
  file: ProtoFile;
  symbols: ProtoSymbols;
}

export interface ProtoError {
  message: string;
  line: number;
  column: number;
}

export type ProtoParseResult =
  | ({ ok: true } & ProtoParse)
  | { ok: false; error: ProtoError };

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type TokenKind = "ident" | "number" | "string" | "symbol" | "eof";

interface Token {
  kind: TokenKind;
  text: string;
  /** Decoded value for a string literal, raw text otherwise. */
  value: string;
  line: number;
  column: number;
}

class ParseFailure extends Error {
  readonly line: number;
  readonly column: number;
  constructor(message: string, line: number, column: number) {
    super(message);
    this.name = "ParseFailure";
    this.line = line;
    this.column = column;
  }
}

const isIdentStart = (ch: string) => /[A-Za-z_]/.test(ch);
const isIdentPart = (ch: string) => /[A-Za-z0-9_]/.test(ch);
const isDigit = (ch: string) => ch >= "0" && ch <= "9";

const tokenize = (src: string): Token[] => {
  const tokens: Token[] = [];
  let pos = 0;
  let line = 1;
  let column = 1;

  const advance = (n: number) => {
    for (let i = 0; i < n; i++) {
      if (src[pos] === "\n") {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      pos += 1;
    }
  };

  while (pos < src.length) {
    const ch = src[pos]!;

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance(1);
      continue;
    }

    // Comments. A `/*` that never closes is a real and confusing failure, so it
    // is reported at the point it opened rather than at the end of the file.
    if (ch === "/" && src[pos + 1] === "/") {
      while (pos < src.length && src[pos] !== "\n") advance(1);
      continue;
    }
    if (ch === "/" && src[pos + 1] === "*") {
      const openLine = line;
      const openColumn = column;
      advance(2);
      let closed = false;
      while (pos < src.length) {
        if (src[pos] === "*" && src[pos + 1] === "/") {
          advance(2);
          closed = true;
          break;
        }
        advance(1);
      }
      if (!closed) {
        throw new ParseFailure(
          "block comment opened here and never closed, so the rest of the file was read as a comment",
          openLine,
          openColumn,
        );
      }
      continue;
    }

    const startLine = line;
    const startColumn = column;

    if (isIdentStart(ch)) {
      let text = "";
      while (pos < src.length && isIdentPart(src[pos]!)) {
        text += src[pos];
        advance(1);
      }
      tokens.push({ kind: "ident", text, value: text, line: startLine, column: startColumn });
      continue;
    }

    if (isDigit(ch) || (ch === "." && isDigit(src[pos + 1] ?? ""))) {
      let text = "";
      // Hex and octal, both of which appear in real field option values.
      if (ch === "0" && (src[pos + 1] === "x" || src[pos + 1] === "X")) {
        text = "0x";
        advance(2);
        while (pos < src.length && /[0-9a-fA-F]/.test(src[pos]!)) {
          text += src[pos];
          advance(1);
        }
      } else {
        while (pos < src.length && /[0-9.]/.test(src[pos]!)) {
          text += src[pos];
          advance(1);
        }
        if (pos < src.length && /[eE]/.test(src[pos]!)) {
          text += src[pos];
          advance(1);
          if (pos < src.length && /[+-]/.test(src[pos]!)) {
            text += src[pos];
            advance(1);
          }
          while (pos < src.length && isDigit(src[pos]!)) {
            text += src[pos];
            advance(1);
          }
        }
      }
      tokens.push({ kind: "number", text, value: text, line: startLine, column: startColumn });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      advance(1);
      let value = "";
      let closed = false;
      while (pos < src.length) {
        const c = src[pos]!;
        if (c === "\n") {
          throw new ParseFailure(
            "string literal is not closed before the end of the line",
            startLine,
            startColumn,
          );
        }
        if (c === "\\") {
          const esc = src[pos + 1] ?? "";
          advance(2);
          if (esc === "n") value += "\n";
          else if (esc === "t") value += "\t";
          else if (esc === "r") value += "\r";
          else if (esc === "\\") value += "\\";
          else if (esc === "'") value += "'";
          else if (esc === '"') value += '"';
          else if (esc === "a") value += "\x07";
          else if (esc === "b") value += "\b";
          else if (esc === "f") value += "\f";
          else if (esc === "v") value += "\v";
          else if (esc === "x" || esc === "X") {
            let hex = "";
            while (hex.length < 2 && pos < src.length && /[0-9a-fA-F]/.test(src[pos]!)) {
              hex += src[pos];
              advance(1);
            }
            value += String.fromCharCode(parseInt(hex || "0", 16));
          } else if (esc >= "0" && esc <= "7") {
            let oct = esc;
            while (oct.length < 3 && pos < src.length && src[pos]! >= "0" && src[pos]! <= "7") {
              oct += src[pos];
              advance(1);
            }
            value += String.fromCharCode(parseInt(oct, 8));
          } else {
            value += esc;
          }
          continue;
        }
        if (c === quote) {
          advance(1);
          closed = true;
          break;
        }
        value += c;
        advance(1);
      }
      if (!closed) {
        throw new ParseFailure("string literal is not closed", startLine, startColumn);
      }
      tokens.push({ kind: "string", text: quote + value + quote, value, line: startLine, column: startColumn });
      continue;
    }

    advance(1);
    tokens.push({ kind: "symbol", text: ch, value: ch, line: startLine, column: startColumn });
  }

  tokens.push({ kind: "eof", text: "", value: "", line, column });
  return tokens;
};

// ---------------------------------------------------------------------------
// protoc's ToJsonName
// ---------------------------------------------------------------------------

/**
 * The JSON name protoc derives for a field, which is what the canonical JSON
 * mapping emits and what nearly every hand-written JSON document gets wrong.
 *
 * This is protoc's `ToJsonName` exactly, and the surprising half is that it does
 * **not** lowercase the first letter: `FooBar` stays `FooBar`, while `foo_bar`
 * becomes `fooBar`. An implementation that lowercases first is wrong for every
 * field somebody named in PascalCase.
 */
export const toJsonName = (name: string): string => {
  let out = "";
  let capitalizeNext = false;
  for (const ch of name) {
    if (ch === "_") {
      capitalizeNext = true;
    } else if (capitalizeNext) {
      out += ch.toUpperCase();
      capitalizeNext = false;
    } else {
      out += ch;
    }
  }
  return out;
};

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

const KEYWORD_LABELS = new Set(["optional", "required", "repeated"]);

class Parser {
  private readonly tokens: Token[];
  private index = 0;
  private syntax: ProtoSyntax = "proto2";
  private packageName = "";

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)]!;
  }

  private next(): Token {
    const token = this.peek();
    if (token.kind !== "eof") this.index += 1;
    return token;
  }

  private at(text: string): boolean {
    return this.peek().text === text;
  }

  private fail(message: string, token = this.peek()): never {
    throw new ParseFailure(message, token.line, token.column);
  }

  private describe(token: Token): string {
    if (token.kind === "eof") return "the end of the file";
    return `\`${token.text}\``;
  }

  private expect(text: string, context: string): Token {
    if (!this.at(text)) {
      this.fail(`expected \`${text}\` ${context}, found ${this.describe(this.peek())}`);
    }
    return this.next();
  }

  private expectIdent(context: string): Token {
    const token = this.peek();
    if (token.kind !== "ident") {
      this.fail(`expected ${context}, found ${this.describe(token)}`);
    }
    return this.next();
  }

  /** A dotted name, optionally leading-dot qualified. */
  private typeReference(): string {
    let name = "";
    if (this.at(".")) {
      this.next();
      name = ".";
    }
    name += this.expectIdent("a type name").text;
    while (this.at(".")) {
      this.next();
      name += "." + this.expectIdent("a type name after `.`").text;
    }
    return name;
  }

  private intLiteral(context: string): { value: number; token: Token } {
    let negative = false;
    if (this.at("-")) {
      this.next();
      negative = true;
    }
    const token = this.peek();
    if (token.kind !== "number") {
      this.fail(`expected ${context}, found ${this.describe(token)}`);
    }
    this.next();
    const parsed = token.text.startsWith("0x") || token.text.startsWith("0X")
      ? parseInt(token.text, 16)
      : Number(token.text);
    if (!Number.isFinite(parsed)) {
      this.fail(`\`${token.text}\` is not a number`, token);
    }
    return { value: negative ? -parsed : parsed, token };
  }

  // -- entry point ---------------------------------------------------------

  parseFile(): ProtoFile {
    const file: ProtoFile = {
      syntax: "proto2",
      syntaxImplicit: true,
      package: "",
      imports: [],
      messages: [],
      enums: [],
      services: [],
      options: [],
    };

    // The syntax line, if present, must be first. protoc enforces that, and a
    // file whose syntax line is not first behaves as proto2 up to that point.
    if (this.at("syntax") || this.at("edition")) {
      const keyword = this.next();
      this.expect("=", "after the syntax declaration");
      const value = this.peek();
      if (value.kind !== "string") {
        this.fail(`expected \`"proto2"\` or \`"proto3"\` in quotes, found ${this.describe(value)}`);
      }
      this.next();
      this.expect(";", "after the syntax declaration");

      if (keyword.text === "edition") {
        file.edition = value.value;
        file.syntaxImplicit = false;
      } else if (value.value === "proto3" || value.value === "proto2") {
        file.syntax = value.value;
        file.syntaxImplicit = false;
      } else {
        this.fail(
          `\`${value.value}\` is not a syntax this understands. Write \`syntax = "proto2";\` or \`syntax = "proto3";\``,
          value,
        );
      }
    }

    this.syntax = file.syntax;

    while (this.peek().kind !== "eof") {
      if (this.at(";")) {
        this.next();
        continue;
      }
      if (this.at("package")) {
        const token = this.next();
        if (file.package !== "") {
          this.fail("a file may declare `package` only once", token);
        }
        file.package = this.typeReference().replace(/^\./, "");
        this.packageName = file.package;
        this.expect(";", "after the package name");
        continue;
      }
      if (this.at("import")) {
        file.imports.push(this.parseImport());
        continue;
      }
      if (this.at("option")) {
        file.options.push(this.parseOption());
        continue;
      }
      if (this.at("message")) {
        file.messages.push(this.parseMessage(this.packageName, false));
        continue;
      }
      if (this.at("enum")) {
        file.enums.push(this.parseEnum(this.packageName));
        continue;
      }
      if (this.at("service")) {
        file.services.push(this.parseService(this.packageName));
        continue;
      }
      if (this.at("extend")) {
        // Parsed and discarded: extensions are a proto2 feature these tools do
        // not model, and skipping the block is far better than failing the file.
        this.next();
        this.typeReference();
        this.skipBraced();
        continue;
      }

      const token = this.peek();
      if (file.syntaxImplicit && token.kind === "ident") {
        this.fail(
          `expected a top-level declaration, found ${this.describe(token)}. There is no \`syntax\` line, so this file is proto2, where every field needs an explicit \`optional\`, \`required\` or \`repeated\` label`,
          token,
        );
      }
      this.fail(
        `expected \`message\`, \`enum\`, \`service\`, \`import\`, \`package\` or \`option\`, found ${this.describe(token)}`,
        token,
      );
    }

    return file;
  }

  private parseImport(): ProtoImport {
    const start = this.next();
    let kind: ProtoImport["kind"] = "normal";
    if (this.at("public")) {
      this.next();
      kind = "public";
    } else if (this.at("weak")) {
      this.next();
      kind = "weak";
    }
    const path = this.peek();
    if (path.kind !== "string") {
      this.fail(`expected a quoted file path after \`import\`, found ${this.describe(path)}`);
    }
    this.next();
    this.expect(";", "after an import");
    return { path: path.value, kind, pos: { line: start.line, column: start.column } };
  }

  private parseOption(): ProtoOption {
    const start = this.next();
    let name = "";
    let custom = false;

    if (this.at("(")) {
      custom = true;
      this.next();
      name = "(" + this.typeReference() + ")";
      this.expect(")", "to close a custom option name");
    } else {
      name = this.expectIdent("an option name").text;
    }
    while (this.at(".")) {
      this.next();
      name += "." + this.expectIdent("an option name after `.`").text;
    }

    this.expect("=", `after option \`${name}\``);
    const value = this.parseOptionValue();
    this.expect(";", `after option \`${name}\``);
    return { name, custom, value, pos: { line: start.line, column: start.column } };
  }

  private parseOptionValue(): OptionValue {
    const token = this.peek();

    if (token.kind === "string") {
      this.next();
      // Adjacent string literals concatenate, the way they do in C.
      let value = token.value;
      while (this.peek().kind === "string") value += this.next().value;
      return { kind: "string", value };
    }
    if (token.text === "{") {
      // Aggregate option syntax. Captured as text rather than modelled: nothing
      // on this site reads inside one, and failing the file over it would be
      // wrong when protoc accepts it.
      return { kind: "aggregate", value: this.captureBraced() };
    }
    if (token.kind === "number" || token.text === "-" || token.text === "+") {
      const negative = token.text === "-";
      if (token.text === "-" || token.text === "+") this.next();
      const num = this.peek();
      if (num.kind === "number") {
        this.next();
        const raw = (negative ? "-" : "") + num.text;
        const parsed = num.text.startsWith("0x") || num.text.startsWith("0X")
          ? parseInt(num.text, 16)
          : Number(num.text);
        return { kind: "number", value: negative ? -parsed : parsed, raw };
      }
      // `-inf` is legal for a float option.
      if (num.kind === "ident") {
        this.next();
        return { kind: "ident", value: (negative ? "-" : "") + num.text };
      }
      this.fail(`expected a value, found ${this.describe(num)}`);
    }
    if (token.kind === "ident") {
      this.next();
      if (token.text === "true" || token.text === "false") {
        return { kind: "bool", value: token.text === "true" };
      }
      let value = token.text;
      while (this.at(".")) {
        this.next();
        value += "." + this.expectIdent("an option value after `.`").text;
      }
      return { kind: "ident", value };
    }

    this.fail(`expected an option value, found ${this.describe(token)}`);
  }

  /** Consume a `{ ... }` block, returning its text. Handles nesting. */
  private captureBraced(): string {
    let depth = 0;
    let text = "";
    do {
      const token = this.next();
      if (token.kind === "eof") this.fail("unclosed `{`", token);
      if (token.text === "{") depth += 1;
      if (token.text === "}") depth -= 1;
      text += token.kind === "string" ? token.text : token.text;
      if (depth > 0) text += " ";
    } while (depth > 0);
    return text;
  }

  private skipBraced(): void {
    this.expect("{", "to open a block");
    let depth = 1;
    while (depth > 0) {
      const token = this.next();
      if (token.kind === "eof") this.fail("unclosed `{`", token);
      if (token.text === "{") depth += 1;
      if (token.text === "}") depth -= 1;
    }
  }

  /** `[a = 1, b = 2]`, the field option list. */
  private parseFieldOptions(): { options: ProtoOption[]; defaultValue?: OptionValue; jsonName?: string } {
    const options: ProtoOption[] = [];
    let defaultValue: OptionValue | undefined;
    let jsonName: string | undefined;

    if (!this.at("[")) return { options };
    this.next();

    while (!this.at("]")) {
      const start = this.peek();
      let name: string;
      let custom = false;
      if (this.at("(")) {
        custom = true;
        this.next();
        name = "(" + this.typeReference() + ")";
        this.expect(")", "to close a custom option name");
      } else {
        name = this.expectIdent("a field option name").text;
      }
      while (this.at(".")) {
        this.next();
        name += "." + this.expectIdent("an option name after `.`").text;
      }

      this.expect("=", `after field option \`${name}\``);
      const value = this.parseOptionValue();

      if (name === "default") defaultValue = value;
      else if (name === "json_name" && value.kind === "string") jsonName = value.value;
      options.push({ name, custom, value, pos: { line: start.line, column: start.column } });

      if (this.at(",")) {
        this.next();
        continue;
      }
      break;
    }

    this.expect("]", "to close the field options");
    return { options, defaultValue, jsonName };
  }

  private parseReserved(numbers: Array<[number, number]>, names: string[]): void {
    this.next();
    if (this.peek().kind === "string") {
      while (this.peek().kind === "string") {
        names.push(this.next().value);
        if (this.at(",")) this.next();
      }
    } else {
      for (;;) {
        const low = this.intLiteral("a reserved field number").value;
        let high = low;
        if (this.at("to")) {
          this.next();
          if (this.at("max")) {
            this.next();
            high = MAX_FIELD_NUMBER;
          } else {
            high = this.intLiteral("the end of a reserved range").value;
          }
        }
        numbers.push([low, high]);
        if (this.at(",")) {
          this.next();
          continue;
        }
        break;
      }
    }
    this.expect(";", "after a `reserved` declaration");
  }

  private parseMessage(scope: string, isGroup: boolean): ProtoMessage {
    const start = this.next();
    const name = this.expectIdent("a message name").text;
    const fullName = scope === "" ? name : `${scope}.${name}`;

    const message: ProtoMessage = {
      name,
      fullName,
      fields: [],
      oneofs: [],
      messages: [],
      enums: [],
      reservedNumbers: [],
      reservedNames: [],
      extensionRanges: [],
      options: [],
      isGroup,
      pos: { line: start.line, column: start.column },
    };

    this.expect("{", `to open message \`${name}\``);

    while (!this.at("}")) {
      if (this.peek().kind === "eof") {
        this.fail(`message \`${name}\` is not closed before the end of the file`, start);
      }
      if (this.at(";")) {
        this.next();
        continue;
      }
      if (this.at("message")) {
        message.messages.push(this.parseMessage(fullName, false));
        continue;
      }
      if (this.at("enum")) {
        message.enums.push(this.parseEnum(fullName));
        continue;
      }
      if (this.at("option")) {
        message.options.push(this.parseOption());
        continue;
      }
      if (this.at("reserved")) {
        this.parseReserved(message.reservedNumbers, message.reservedNames);
        continue;
      }
      if (this.at("extensions")) {
        this.next();
        for (;;) {
          const low = this.intLiteral("an extension range start").value;
          let high = low;
          if (this.at("to")) {
            this.next();
            if (this.at("max")) {
              this.next();
              high = MAX_FIELD_NUMBER;
            } else {
              high = this.intLiteral("an extension range end").value;
            }
          }
          message.extensionRanges.push([low, high]);
          if (this.at(",")) {
            this.next();
            continue;
          }
          break;
        }
        if (this.at("[")) this.parseFieldOptions();
        this.expect(";", "after an `extensions` declaration");
        continue;
      }
      if (this.at("extend")) {
        this.next();
        this.typeReference();
        this.skipBraced();
        continue;
      }
      if (this.at("oneof")) {
        this.parseOneof(message, fullName);
        continue;
      }

      message.fields.push(this.parseField(message, fullName, undefined));
    }

    this.expect("}", `to close message \`${name}\``);
    return message;
  }

  private parseOneof(message: ProtoMessage, scope: string): void {
    const start = this.next();
    const name = this.expectIdent("a oneof name").text;
    message.oneofs.push({
      name,
      synthetic: false,
      options: [],
      pos: { line: start.line, column: start.column },
    });
    this.expect("{", `to open oneof \`${name}\``);

    while (!this.at("}")) {
      if (this.peek().kind === "eof") {
        this.fail(`oneof \`${name}\` is not closed before the end of the file`, start);
      }
      if (this.at(";")) {
        this.next();
        continue;
      }
      if (this.at("option")) {
        message.oneofs[message.oneofs.length - 1]!.options.push(this.parseOption());
        continue;
      }
      message.fields.push(this.parseField(message, scope, name));
    }

    this.expect("}", `to close oneof \`${name}\``);
  }

  private parseField(message: ProtoMessage, scope: string, oneof: string | undefined): ProtoField {
    const start = this.peek();
    let label: FieldLabel = "singular";
    let proto3Optional = false;

    if (start.kind === "ident" && KEYWORD_LABELS.has(start.text)) {
      // `optional` in proto3 is the presence marker and is legal from 3.15.
      // `required` in proto3 is not, and is reported by name rather than as a
      // stray token, because it is the commonest migration mistake there is.
      if (start.text === "required" && this.syntax === "proto3") {
        this.fail(
          "`required` does not exist in proto3. It was removed because a required field can never be safely removed later. Use `optional` if you need to tell an unset field from a default one, or drop the label entirely",
          start,
        );
      }
      this.next();
      label = start.text as FieldLabel;
      if (start.text === "optional" && this.syntax === "proto3") {
        proto3Optional = true;
        label = "optional";
      }
    }

    // `map<k, v>`
    if (this.at("map")) {
      const mapToken = this.next();
      this.expect("<", "after `map`");
      const keyType = this.typeReference();
      this.expect(",", "between the map key and value types");
      const valueType = this.typeReference();
      this.expect(">", "to close the map type");
      const name = this.expectIdent("a field name").text;
      this.expect("=", `after field \`${name}\``);
      const number = this.intLiteral(`a field number for \`${name}\``);
      const { options, jsonName } = this.parseFieldOptions();
      this.expect(";", `after field \`${name}\``);

      if (label === "repeated") {
        this.fail("a `map` field is already repeated, so it cannot be labelled `repeated`", mapToken);
      }

      return {
        name,
        jsonName: jsonName ?? toJsonName(name),
        number: number.value,
        typeName: `map<${keyType}, ${valueType}>`,
        label: "repeated",
        proto3Optional: false,
        map: { keyType, valueType },
        oneof,
        options,
        pos: { line: mapToken.line, column: mapToken.column },
      };
    }

    // proto2 `group`
    if (this.at("group")) {
      const groupToken = this.next();
      const name = this.expectIdent("a group name").text;
      this.expect("=", `after group \`${name}\``);
      const number = this.intLiteral(`a field number for group \`${name}\``);
      const body = this.parseGroupBody(scope, name, groupToken);
      return {
        name: name.charAt(0).toLowerCase() + name.slice(1),
        jsonName: toJsonName(name),
        number: number.value,
        typeName: name,
        label: label === "singular" ? "optional" : label,
        proto3Optional: false,
        oneof,
        options: [],
        pos: { line: groupToken.line, column: groupToken.column },
        group: body,
      };
    }

    const typeToken = this.peek();
    const typeName = this.typeReference();
    const nameToken = this.peek();
    if (nameToken.kind !== "ident") {
      // The most useful place to catch a proto2 file with no syntax line: the
      // field parsed as `<type> <name>` and there is only one identifier.
      this.fail(
        `expected a field name after the type \`${typeName}\`, found ${this.describe(nameToken)}`,
        nameToken,
      );
    }
    const name = this.next().text;
    this.expect("=", `after field \`${name}\``);
    const number = this.intLiteral(`a field number for \`${name}\``);
    const { options, defaultValue, jsonName } = this.parseFieldOptions();
    this.expect(";", `after field \`${name}\``);

    void message;

    return {
      name,
      jsonName: jsonName ?? toJsonName(name),
      number: number.value,
      typeName,
      label,
      proto3Optional,
      oneof,
      options,
      defaultValue,
      pos: { line: typeToken.line, column: typeToken.column },
    };
  }

  private parseGroupBody(scope: string, name: string, start: Token): ProtoMessage {
    const fullName = scope === "" ? name : `${scope}.${name}`;
    const body: ProtoMessage = {
      name,
      fullName,
      fields: [],
      oneofs: [],
      messages: [],
      enums: [],
      reservedNumbers: [],
      reservedNames: [],
      extensionRanges: [],
      options: [],
      isGroup: true,
      pos: { line: start.line, column: start.column },
    };
    this.expect("{", `to open group \`${name}\``);
    while (!this.at("}")) {
      if (this.peek().kind === "eof") {
        this.fail(`group \`${name}\` is not closed before the end of the file`, start);
      }
      if (this.at(";")) {
        this.next();
        continue;
      }
      if (this.at("message")) {
        body.messages.push(this.parseMessage(fullName, false));
        continue;
      }
      if (this.at("enum")) {
        body.enums.push(this.parseEnum(fullName));
        continue;
      }
      if (this.at("option")) {
        body.options.push(this.parseOption());
        continue;
      }
      body.fields.push(this.parseField(body, fullName, undefined));
    }
    this.expect("}", `to close group \`${name}\``);
    return body;
  }

  private parseEnum(scope: string): ProtoEnum {
    const start = this.next();
    const name = this.expectIdent("an enum name").text;
    const fullName = scope === "" ? name : `${scope}.${name}`;

    const node: ProtoEnum = {
      name,
      fullName,
      values: [],
      allowAlias: false,
      reservedNumbers: [],
      reservedNames: [],
      options: [],
      pos: { line: start.line, column: start.column },
    };

    this.expect("{", `to open enum \`${name}\``);

    while (!this.at("}")) {
      if (this.peek().kind === "eof") {
        this.fail(`enum \`${name}\` is not closed before the end of the file`, start);
      }
      if (this.at(";")) {
        this.next();
        continue;
      }
      if (this.at("option")) {
        const option = this.parseOption();
        node.options.push(option);
        if (option.name === "allow_alias" && option.value.kind === "bool") {
          node.allowAlias = option.value.value;
        }
        continue;
      }
      if (this.at("reserved")) {
        this.parseReserved(node.reservedNumbers, node.reservedNames);
        continue;
      }

      const valueToken = this.expectIdent("an enum value name");
      this.expect("=", `after enum value \`${valueToken.text}\``);
      const number = this.intLiteral(`a number for enum value \`${valueToken.text}\``);
      const { options } = this.parseFieldOptions();
      this.expect(";", `after enum value \`${valueToken.text}\``);
      node.values.push({
        name: valueToken.text,
        number: number.value,
        options,
        pos: { line: valueToken.line, column: valueToken.column },
      });
    }

    this.expect("}", `to close enum \`${name}\``);
    return node;
  }

  private parseService(scope: string): ProtoService {
    const start = this.next();
    const name = this.expectIdent("a service name").text;
    const fullName = scope === "" ? name : `${scope}.${name}`;
    const service: ProtoService = {
      name,
      fullName,
      methods: [],
      options: [],
      pos: { line: start.line, column: start.column },
    };

    this.expect("{", `to open service \`${name}\``);

    while (!this.at("}")) {
      if (this.peek().kind === "eof") {
        this.fail(`service \`${name}\` is not closed before the end of the file`, start);
      }
      if (this.at(";")) {
        this.next();
        continue;
      }
      if (this.at("option")) {
        service.options.push(this.parseOption());
        continue;
      }
      const rpcToken = this.expect("rpc", `inside service \`${name}\``);
      const methodName = this.expectIdent("an rpc name").text;
      this.expect("(", `after rpc \`${methodName}\``);
      let clientStreaming = false;
      if (this.at("stream")) {
        this.next();
        clientStreaming = true;
      }
      const inputType = this.typeReference();
      this.expect(")", "to close the rpc request type");
      this.expect("returns", `after the request type of rpc \`${methodName}\``);
      this.expect("(", `after \`returns\` in rpc \`${methodName}\``);
      let serverStreaming = false;
      if (this.at("stream")) {
        this.next();
        serverStreaming = true;
      }
      const outputType = this.typeReference();
      this.expect(")", "to close the rpc response type");

      const options: ProtoOption[] = [];
      if (this.at("{")) {
        this.next();
        while (!this.at("}")) {
          if (this.peek().kind === "eof") this.fail(`rpc \`${methodName}\` is not closed`, rpcToken);
          if (this.at(";")) {
            this.next();
            continue;
          }
          options.push(this.parseOption());
        }
        this.expect("}", `to close rpc \`${methodName}\``);
      } else {
        this.expect(";", `after rpc \`${methodName}\``);
      }

      service.methods.push({
        name: methodName,
        inputType,
        outputType,
        clientStreaming,
        serverStreaming,
        options,
        pos: { line: rpcToken.line, column: rpcToken.column },
      });
    }

    this.expect("}", `to close service \`${name}\``);
    return service;
  }
}

// ---------------------------------------------------------------------------
// Symbol table and name resolution
// ---------------------------------------------------------------------------

const collectSymbols = (file: ProtoFile): ProtoSymbols => {
  const symbols: ProtoSymbols = {
    messages: new Map(),
    enums: new Map(),
    services: new Map(),
    kinds: new Map(),
    packages: new Set(),
    duplicates: [],
  };

  if (file.package !== "") {
    const parts = file.package.split(".");
    for (let i = 1; i <= parts.length; i++) {
      symbols.packages.add(parts.slice(0, i).join("."));
    }
  }

  /**
   * Every name declared in a scope, so a second declaration can be reported.
   *
   * The subtle entry is the enum VALUE: its name is declared in the scope
   * enclosing its enum, not inside the enum, so it collides with messages and
   * enums as readily as with other enum values. That is C++ scoping and it is
   * why `message X {}` beside `enum E { X = 0; }` does not compile.
   */
  const declared = new Map<string, { line: number }>();
  const declare = (scope: string, name: string, line: number) => {
    const key = `${scope}\u0000${name}`;
    if (declared.has(key)) symbols.duplicates.push({ name, scope, line });
    else declared.set(key, { line });
  };

  const walkMessage = (message: ProtoMessage) => {
    symbols.messages.set(message.fullName, message);
    symbols.kinds.set(message.fullName, "message");
    declare(enclosingScope(message.fullName), message.name, message.pos.line);
    for (const nested of message.messages) walkMessage(nested);
    for (const e of message.enums) walkEnum(e);
    for (const field of message.fields) {
      if (field.group) walkMessage(field.group);
    }
  };

  const walkEnum = (e: ProtoEnum) => {
    symbols.enums.set(e.fullName, e);
    symbols.kinds.set(e.fullName, "enum");
    declare(enclosingScope(e.fullName), e.name, e.pos.line);
    for (const value of e.values) {
      declare(enclosingScope(e.fullName), value.name, value.pos.line);
    }
  };

  for (const message of file.messages) walkMessage(message);
  for (const e of file.enums) walkEnum(e);
  for (const s of file.services) {
    symbols.services.set(s.fullName, s);
    symbols.kinds.set(s.fullName, "service");
    declare(enclosingScope(s.fullName), s.name, s.pos.line);
  }

  return symbols;
};

/**
 * protoc's `LookupSymbol`, reproduced including the part that surprises people.
 *
 * For a relative name, walk scopes from innermost outward and match on the
 * **first component only**. Once a scope defines that first component, the
 * remainder must resolve inside it, and the search stops: it does not keep
 * walking outward looking for a scope where the whole dotted name resolves.
 *
 * That is why a message `Foo.Bar` at the top level becomes invisible from inside
 * a message that happens to contain anything called `Foo`, and why the resulting
 * error names a type the author never referred to.
 */
export const resolveTypeName = (
  name: string,
  scope: string,
  symbols: ProtoSymbols,
): { ok: true; fullName: string; kind: SymbolKind } | { ok: false; tried: string[] } => {
  if (name.startsWith(".")) {
    const full = name.slice(1);
    const kind = symbols.kinds.get(full);
    return kind ? { ok: true, fullName: full, kind } : { ok: false, tried: [full] };
  }

  const first = name.split(".")[0]!;
  const tried: string[] = [];
  let current = scope;

  for (;;) {
    const firstCandidate = current === "" ? first : `${current}.${first}`;
    // A package counts as a scope here, exactly as it does in protoc's symbol
    // table. Without this, `p.A` from inside `p.B` never matches its first
    // component and a type that plainly exists is reported as undefined.
    if (symbols.kinds.has(firstCandidate) || symbols.packages.has(firstCandidate)) {
      const full = current === "" ? name : `${current}.${name}`;
      tried.push(full);
      const kind = symbols.kinds.get(full);
      // The first component matched, so protoc commits to this scope. If the
      // rest does not resolve here it is an error, not a reason to keep looking.
      return kind ? { ok: true, fullName: full, kind } : { ok: false, tried };
    }
    tried.push(current === "" ? name : `${current}.${name}`);
    if (current === "") break;
    const cut = current.lastIndexOf(".");
    current = cut === -1 ? "" : current.slice(0, cut);
  }

  return { ok: false, tried };
};

/** Every message, at any depth, in declaration order. */
export const allMessages = (file: ProtoFile): ProtoMessage[] => {
  const out: ProtoMessage[] = [];
  const walk = (m: ProtoMessage) => {
    out.push(m);
    for (const nested of m.messages) walk(nested);
    for (const f of m.fields) if (f.group) walk(f.group);
  };
  for (const m of file.messages) walk(m);
  return out;
};

/** Every enum, at any depth. */
export const allEnums = (file: ProtoFile): ProtoEnum[] => {
  const out: ProtoEnum[] = [...file.enums];
  for (const m of allMessages(file)) out.push(...m.enums);
  return out;
};

/** The scope an enum value name actually occupies, which is not the enum. */
export const enclosingScope = (fullName: string): string => {
  const cut = fullName.lastIndexOf(".");
  return cut === -1 ? "" : fullName.slice(0, cut);
};

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export const parseProto = (source: string): ProtoParseResult => {
  try {
    const tokens = tokenize(source);
    const file = new Parser(tokens).parseFile();

    if (file.edition !== undefined) {
      return {
        ok: false,
        error: {
          message: `this file uses \`edition = "${file.edition}"\`. Editions replace the proto2 and proto3 syntax keywords and change the defaults these tools reason about, so they are not supported here. Convert to \`syntax = "proto3";\` to use this page`,
          line: 1,
          column: 1,
        },
      };
    }

    const symbols = collectSymbols(file);
    return { ok: true, file, symbols };
  } catch (error) {
    if (error instanceof ParseFailure) {
      return { ok: false, error: { message: error.message, line: error.line, column: error.column } };
    }
    return {
      ok: false,
      error: { message: `could not read this as a .proto file: ${String(error)}`, line: 1, column: 1 },
    };
  }
};

// ---------------------------------------------------------------------------
// Validation: the rules protoc enforces
// ---------------------------------------------------------------------------

const inRanges = (n: number, ranges: Array<[number, number]>): boolean =>
  ranges.some(([low, high]) => n >= low && n <= high);

const finding = (
  id: string,
  severity: Finding["severity"],
  lens: Finding["lens"],
  title: string,
  resource: string,
  detail: string,
  fix: string,
  line?: number,
  evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, line, evidence });

/**
 * The rules `protoc` itself refuses to compile. These are reported as findings
 * rather than as parse failures because the file *is* syntactically a `.proto`:
 * saying so and then listing what will not compile is more useful than one
 * error, and it lets the page show every problem in a pass.
 */
export const validateProto = (parse: ProtoParse): Finding[] => {
  const findings: Finding[] = [];
  const { file, symbols } = parse;

  for (const message of allMessages(file)) {
    const byNumber = new Map<number, ProtoField>();
    const byName = new Map<string, ProtoField>();

    for (const field of message.fields) {
      const where = `${message.fullName}.${field.name}`;

      if (field.number < MIN_FIELD_NUMBER || field.number > MAX_FIELD_NUMBER) {
        findings.push(finding(
          "PB001", "critical", "validity",
          `Field number ${field.number} is outside the legal range`,
          where,
          `Field numbers run from ${MIN_FIELD_NUMBER} to ${MAX_FIELD_NUMBER}. The tag is a varint holding the number shifted left by three bits to make room for the wire type, which is what caps it at 2^29 - 1.`,
          `Give \`${field.name}\` a number between 1 and ${MAX_FIELD_NUMBER}.`,
          field.pos.line,
        ));
      } else if (field.number >= RESERVED_RANGE_START && field.number <= RESERVED_RANGE_END) {
        findings.push(finding(
          "PB002", "critical", "validity",
          `Field number ${field.number} is in the range reserved for the protobuf implementation`,
          where,
          `${RESERVED_RANGE_START} to ${RESERVED_RANGE_END} is reserved for protobuf's own use and \`protoc\` refuses it. Some parsers accept it silently, so a schema using it can survive review and then fail to compile.`,
          `Move \`${field.name}\` to a number outside ${RESERVED_RANGE_START}-${RESERVED_RANGE_END}.`,
          field.pos.line,
        ));
      }

      const clash = byNumber.get(field.number);
      if (clash) {
        findings.push(finding(
          "PB003", "critical", "validity",
          `Field number ${field.number} is used twice`,
          where,
          `\`${clash.name}\` already uses ${field.number} in this message. Field numbers are the only thing on the wire, so two fields sharing one is unresolvable rather than merely ambiguous.`,
          `Give \`${field.name}\` a number no other field in \`${message.name}\` uses.`,
          field.pos.line,
        ));
      } else {
        byNumber.set(field.number, field);
      }

      if (byName.has(field.name)) {
        findings.push(finding(
          "PB004", "critical", "validity",
          `Field name \`${field.name}\` is declared twice`,
          where,
          "Two fields in one message may not share a name.",
          `Rename one of the two \`${field.name}\` fields.`,
          field.pos.line,
        ));
      } else {
        byName.set(field.name, field);
      }

      if (inRanges(field.number, message.reservedNumbers)) {
        findings.push(finding(
          "PB005", "critical", "validity",
          `Field number ${field.number} is reserved in this message`,
          where,
          "A reserved number was retired deliberately, usually because a deployed reader still remembers the old meaning. Reusing it makes old and new readers disagree about the same bytes.",
          `Pick a number outside the \`reserved\` ranges of \`${message.name}\`.`,
          field.pos.line,
        ));
      }
      if (message.reservedNames.includes(field.name)) {
        findings.push(finding(
          "PB006", "critical", "validity",
          `Field name \`${field.name}\` is reserved in this message`,
          where,
          "The name was retired deliberately. Reusing it breaks JSON readers and generated accessors that still expect the old meaning.",
          `Pick a name not listed in \`reserved\` on \`${message.name}\`.`,
          field.pos.line,
        ));
      }

      if (field.map) {
        if (!MAP_KEYS.has(field.map.keyType)) {
          findings.push(finding(
            "PB007", "critical", "validity",
            `\`${field.map.keyType}\` is not a legal map key type`,
            where,
            "A map key must be an integral type, `bool` or `string`. Floating point, `bytes`, enums and messages are all excluded, and `bytes` is the one people expect to work.",
            `Change the key of \`${field.name}\` to one of ${MAP_KEY_TYPES.join(", ")}.`,
            field.pos.line,
          ));
        }
        if (field.oneof) {
          findings.push(finding(
            "PB008", "critical", "validity",
            `Map field \`${field.name}\` cannot be inside a oneof`,
            where,
            "A map is a repeated field behind the scenes, and a oneof holds exactly one singular value, so the two cannot combine.",
            `Move \`${field.name}\` out of the oneof.`,
            field.pos.line,
          ));
        }
      }

      if (field.label === "repeated" && field.oneof && !field.map) {
        findings.push(finding(
          "PB009", "critical", "validity",
          `Repeated field \`${field.name}\` cannot be inside a oneof`,
          where,
          "A oneof holds exactly one singular value. Wrap the repeated field in its own message and put that in the oneof instead.",
          `Declare \`message ${field.name}List { repeated ... values = 1; }\` and use that as the oneof member.`,
          field.pos.line,
        ));
      }

      if (file.syntax === "proto3") {
        if (field.label === "required") {
          findings.push(finding(
            "PB010", "critical", "validity",
            `\`required\` does not exist in proto3`,
            where,
            "It was removed because a required field can never be removed later without breaking every existing reader.",
            `Drop the label, or use \`optional\` if you need to tell unset from default.`,
            field.pos.line,
          ));
        }
        if (field.defaultValue !== undefined) {
          findings.push(finding(
            "PB011", "critical", "validity",
            `Explicit defaults do not exist in proto3`,
            where,
            "proto3 fixes each type's default: 0, false, the empty string, the empty list. `[default = ...]` is a proto2 feature and `protoc` rejects it here.",
            `Remove the \`default\` option from \`${field.name}\` and handle the zero value in code.`,
            field.pos.line,
          ));
        }
        if (field.group) {
          findings.push(finding(
            "PB012", "critical", "validity",
            `Groups do not exist in proto3`,
            where,
            "The group syntax was removed in proto3. A nested message with a normal field is the replacement and encodes more predictably.",
            `Replace the group with a nested \`message\` and an ordinary field.`,
            field.pos.line,
          ));
        }
      } else if (field.label === "singular" && !field.map) {
        findings.push(finding(
          "PB013", "critical", "validity",
          `Field \`${field.name}\` has no label`,
          where,
          "proto2 requires every field to be labelled `optional`, `required` or `repeated`. A missing label is usually a proto3 file with no `syntax` line, which makes it proto2 by definition.",
          `Add \`optional\` to \`${field.name}\`, or add \`syntax = "proto3";\` as the first line of the file.`,
          field.pos.line,
        ));
      }

      // Type resolution, which is where protoc's scoping rules bite.
      if (!field.map && !field.group && !isScalar(field.typeName)) {
        checkTypeReference(findings, file, symbols, field.typeName, message.fullName, where, field.pos.line, "Type");
      }
      if (field.map && !isScalar(field.map.valueType)) {
        checkTypeReference(findings, file, symbols, field.map.valueType, message.fullName, where, field.pos.line, "Map value type");
      }
    }
  }

  // Enums.
  for (const node of allEnums(file)) {
    if (node.values.length === 0) {
      findings.push(finding(
        "PB015", "critical", "validity",
        `Enum \`${node.name}\` has no values`,
        node.fullName,
        "An enum must declare at least one value.",
        `Add a zero value to \`${node.name}\`.`,
        node.pos.line,
      ));
      continue;
    }

    if (file.syntax === "proto3" && node.values[0]!.number !== 0) {
      findings.push(finding(
        "PB016", "critical", "validity",
        `The first value of enum \`${node.name}\` must be zero in proto3`,
        node.fullName,
        "proto3 has no field presence for enums, so the zero value is what an absent field reads as. protoc requires the first declared value to be that zero.",
        `Add \`${screamingCase(node.name)}_UNSPECIFIED = 0;\` as the first value of \`${node.name}\`.`,
        node.values[0]!.pos.line,
      ));
    }

    const seenNumbers = new Map<number, string>();
    for (const value of node.values) {
      const clash = seenNumbers.get(value.number);
      if (clash !== undefined && !node.allowAlias) {
        findings.push(finding(
          "PB017", "critical", "validity",
          `Enum values \`${clash}\` and \`${value.name}\` share the number ${value.number}`,
          `${node.fullName}.${value.name}`,
          "Two enum values may only share a number when the enum sets `option allow_alias = true;`, because otherwise the reverse mapping from number to name is ambiguous.",
          `Give \`${value.name}\` its own number, or add \`option allow_alias = true;\` to \`${node.name}\`.`,
          value.pos.line,
        ));
      } else if (clash === undefined) {
        seenNumbers.set(value.number, value.name);
      }
      if (inRanges(value.number, node.reservedNumbers)) {
        findings.push(finding(
          "PB018", "critical", "validity",
          `Enum value ${value.number} is reserved in \`${node.name}\``,
          `${node.fullName}.${value.name}`,
          "A reserved enum number was retired deliberately, and reusing it makes old readers decode a different meaning.",
          `Give \`${value.name}\` a number outside the reserved ranges.`,
          value.pos.line,
        ));
      }
      if (node.reservedNames.includes(value.name)) {
        findings.push(finding(
          "PB018", "critical", "validity",
          `Enum value name \`${value.name}\` is reserved in \`${node.name}\``,
          `${node.fullName}.${value.name}`,
          "The name was retired deliberately.",
          `Pick a name not listed in \`reserved\`.`,
          value.pos.line,
        ));
      }
    }
  }

  // One name declared twice in one scope. Four things that look unrelated are
  // this same rule: two messages, two nested messages, an enum value colliding
  // with another enum's value, and an enum value colliding with a MESSAGE.
  //
  // The last is the one nobody expects, and it is why this rule is general.
  // Enum values are siblings of their enum rather than members of it, so
  // `message X {}` beside `enum E { X = 0; }` does not compile. The earlier
  // version compared enum values against enum values only and let the other
  // three through; the differential run against `buf` found all four.
  for (const dup of symbols.duplicates) {
    const scopeLabel = dup.scope === "" ? "the file scope" : `\`${dup.scope}\``;
    findings.push(finding(
      "PB019", "critical", "validity",
      `\`${dup.name}\` is declared more than once in ${dup.scope === "" ? "the file scope" : dup.scope}`,
      dup.scope === "" ? dup.name : `${dup.scope}.${dup.name}`,
      `Messages, enums, services and enum values share one namespace per scope. Enum values are the surprise: they are siblings of their enum, not members of it, so an enum value collides with a message or with another enum's value of the same name in ${scopeLabel}.`,
      "Rename one of them. Enum values are conventionally prefixed with their enum name to avoid exactly this.",
      dup.line,
    ));
  }

  // Oneofs. Both are parse errors in protoc and findings here, which reaches
  // the same verdict while letting the page show everything in one pass.
  for (const message of allMessages(file)) {
    for (const oneof of message.oneofs) {
      const members = message.fields.filter((f) => f.oneof === oneof.name);
      if (members.length === 0) {
        findings.push(finding(
          "PB021", "critical", "validity",
          `Oneof \`${oneof.name}\` has no members`,
          `${message.fullName}.${oneof.name}`,
          "A oneof must declare at least one field.",
          `Add a field to \`${oneof.name}\`, or remove the oneof.`,
          oneof.pos.line,
        ));
      }
      for (const member of members) {
        if (member.proto3Optional || member.label === "optional" || member.label === "required") {
          findings.push(finding(
            "PB022", "critical", "validity",
            `\`${member.name}\` cannot be labelled \`${member.label}\` inside a oneof`,
            `${message.fullName}.${member.name}`,
            "A oneof already gives every member presence: exactly one is set, and which one is readable. Labelling a member `optional` asks for presence on top of presence, and protoc refuses it.",
            `Remove the \`${member.label}\` label from \`${member.name}\`.`,
            member.pos.line,
          ));
        }
      }
    }
  }

  return findings;
};

const screamingCase = (name: string): string =>
  name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

/**
 * One type reference, checked the way protobuf checks it.
 *
 * A well-known type is only resolvable when its file is imported. Recognising
 * the name alone would accept a file `protoc` refuses:
 * `cannot find google.protobuf.Timestamp in this scope`. Verified against
 * `buf` 1.72.0, which is also where the missing-import case came from: this
 * function originally accepted any `google.protobuf.*` name outright.
 */
const checkTypeReference = (
  findings: Finding[],
  file: ProtoFile,
  symbols: ProtoSymbols,
  typeName: string,
  scope: string,
  where: string,
  line: number,
  label: string,
): void => {
  if (isWellKnown(typeName)) {
    if (!wellKnownImported(file, typeName)) {
      const needed = WELL_KNOWN_FILES[wellKnownName(typeName)]!;
      findings.push(finding(
        "PB020", "critical", "validity",
        `\`${wellKnownName(typeName)}\` is used without importing it`,
        where,
        `The well-known types are ordinary definitions in ordinary files, so they need an \`import\` like anything else. protoc reports this as \`cannot find ${wellKnownName(typeName)} in this scope\`, which reads like a typo rather than a missing import.`,
        `Add \`import "${needed}";\` above the first message.`,
        line,
      ));
    }
    return;
  }

  const resolved = resolveTypeName(typeName, scope, symbols);
  if (!resolved.ok) {
    findings.push(finding(
      "PB014", "critical", "validity",
      `${label} \`${typeName}\` is not defined in this file`,
      where,
      `Resolution walks outward from the enclosing scope matching the first component of the name, so the candidates tried were ${resolved.tried.map((t) => `\`${t}\``).join(", ")}. A type from another file needs its \`import\`, and this page reads one file at a time.`,
      `Define \`${typeName}\` in this file, or paste the imported definitions in alongside it.`,
      line,
    ));
  }
};

// ---------------------------------------------------------------------------
// The well-known types, bundled rather than fetched
// ---------------------------------------------------------------------------

/**
 * The `google.protobuf.*` types, recognised without an import being resolvable.
 *
 * These have to be built in. A browser cannot read
 * `google/protobuf/timestamp.proto` off a disk, and fetching it would be a
 * network call, which the client-side rule at the top of `README.md` does not
 * allow for something this routine. Every one of these is ubiquitous in Kafka
 * protobuf schemas, so treating them as undefined types would make the validator
 * useless on real input.
 */
export const WELL_KNOWN_TYPES: Record<string, string> = {
  "google.protobuf.Timestamp": "an instant, as seconds since the Unix epoch plus nanos",
  "google.protobuf.Duration": "a signed span, as seconds plus nanos",
  "google.protobuf.Any": "an arbitrary serialised message plus its type URL",
  "google.protobuf.Struct": "a JSON object",
  "google.protobuf.Value": "any JSON value",
  "google.protobuf.ListValue": "a JSON array",
  "google.protobuf.NullValue": "the JSON null",
  "google.protobuf.Empty": "no fields at all",
  "google.protobuf.FieldMask": "a set of field paths",
  "google.protobuf.DoubleValue": "a double that can be absent",
  "google.protobuf.FloatValue": "a float that can be absent",
  "google.protobuf.Int64Value": "an int64 that can be absent",
  "google.protobuf.UInt64Value": "a uint64 that can be absent",
  "google.protobuf.Int32Value": "an int32 that can be absent",
  "google.protobuf.UInt32Value": "a uint32 that can be absent",
  "google.protobuf.BoolValue": "a bool that can be absent",
  "google.protobuf.StringValue": "a string that can be absent",
  "google.protobuf.BytesValue": "bytes that can be absent",
};

/** The wrapper types, whose whole purpose is to restore presence in proto3. */
export const WRAPPER_TYPES: Record<string, ScalarType> = {
  "google.protobuf.DoubleValue": "double",
  "google.protobuf.FloatValue": "float",
  "google.protobuf.Int64Value": "int64",
  "google.protobuf.UInt64Value": "uint64",
  "google.protobuf.Int32Value": "int32",
  "google.protobuf.UInt32Value": "uint32",
  "google.protobuf.BoolValue": "bool",
  "google.protobuf.StringValue": "string",
  "google.protobuf.BytesValue": "bytes",
};

export const isWellKnown = (name: string): boolean =>
  Object.prototype.hasOwnProperty.call(WELL_KNOWN_TYPES, name.replace(/^\./, ""));

export const wellKnownName = (name: string): string => name.replace(/^\./, "");

/**
 * The file each well-known type lives in. A reference to one of these still
 * needs its `import`, and protobuf rejects the file without it:
 *
 *   input.proto:2:13: cannot find `google.protobuf.Timestamp` in this scope
 *
 * That was checked against `buf` 1.72.0 rather than assumed. Recognising the
 * type without requiring the import would make this page accept a file the real
 * compiler refuses, which is the exact failure the reserved-range rule exists to
 * avoid, so the import is required here too.
 */
export const WELL_KNOWN_FILES: Record<string, string> = {
  "google.protobuf.Timestamp": "google/protobuf/timestamp.proto",
  "google.protobuf.Duration": "google/protobuf/duration.proto",
  "google.protobuf.Any": "google/protobuf/any.proto",
  "google.protobuf.Struct": "google/protobuf/struct.proto",
  "google.protobuf.Value": "google/protobuf/struct.proto",
  "google.protobuf.ListValue": "google/protobuf/struct.proto",
  "google.protobuf.NullValue": "google/protobuf/struct.proto",
  "google.protobuf.Empty": "google/protobuf/empty.proto",
  "google.protobuf.FieldMask": "google/protobuf/field_mask.proto",
  "google.protobuf.DoubleValue": "google/protobuf/wrappers.proto",
  "google.protobuf.FloatValue": "google/protobuf/wrappers.proto",
  "google.protobuf.Int64Value": "google/protobuf/wrappers.proto",
  "google.protobuf.UInt64Value": "google/protobuf/wrappers.proto",
  "google.protobuf.Int32Value": "google/protobuf/wrappers.proto",
  "google.protobuf.UInt32Value": "google/protobuf/wrappers.proto",
  "google.protobuf.BoolValue": "google/protobuf/wrappers.proto",
  "google.protobuf.StringValue": "google/protobuf/wrappers.proto",
  "google.protobuf.BytesValue": "google/protobuf/wrappers.proto",
};

/** Whether the file imports what a reference to `name` requires. */
export const wellKnownImported = (file: ProtoFile, name: string): boolean => {
  const needed = WELL_KNOWN_FILES[name.replace(/^\./, "")];
  if (needed === undefined) return false;
  return file.imports.some((i) => i.path === needed);
};

// ---------------------------------------------------------------------------
// Lint: what protoc accepts and that still bites
// ---------------------------------------------------------------------------

/**
 * The findings that are the reason these pages exist. Everything here compiles.
 */
export const lintProto = (parse: ProtoParse): Finding[] => {
  const findings: Finding[] = [];
  const { file } = parse;

  if (file.syntaxImplicit) {
    findings.push(finding(
      "PBL001", "high", "validity",
      "No `syntax` line, so this file is proto2",
      "(file)",
      "protoc treats a file with no `syntax` line as proto2, silently. If this was meant to be proto3, every default, every presence rule and the JSON mapping differ from what you expect.",
      'Add `syntax = "proto3";` as the first non-comment line, or state `syntax = "proto2";` so the intent is explicit.',
      1,
    ));
  }

  if (file.package === "") {
    findings.push(finding(
      "PBL002", "medium", "reliability",
      "No `package` declared",
      "(file)",
      "Without a package every type sits in the global namespace, so two schemas that both define `Event` collide the moment they are compiled together, and the Schema Registry subject carries no namespace to tell them apart.",
      "Add a `package` line, conventionally your reversed domain plus the domain area.",
      1,
    ));
  }

  for (const message of allMessages(file)) {
    for (const field of message.fields) {
      const where = `${message.fullName}.${field.name}`;

      // Presence. The single most consequential proto3 behaviour.
      if (
        file.syntax === "proto3" &&
        field.label === "singular" &&
        !field.map &&
        !field.proto3Optional &&
        (isScalar(field.typeName) || isEnumLike(field, parse))
      ) {
        findings.push(finding(
          "PBL003", "medium", "reliability",
          `\`${field.name}\` cannot tell unset from its default`,
          where,
          `A singular proto3 scalar has no presence: ${defaultOf(field.typeName)} on the wire and "never set" are the same thing, and the field is not written at all when it holds its default. Anything that has to distinguish the two, a patch, a nullable column, a partial update, cannot.`,
          `Add \`optional\` to \`${field.name}\` if the difference matters, which restores presence via a synthetic oneof and costs nothing on the wire.`,
          field.pos.line,
        ));
      }

      // Field numbers past 15 cost an extra tag byte.
      if (field.number > 15 && field.number <= 2047 && field.label === "repeated") {
        findings.push(finding(
          "PBL004", "low", "cost",
          `Repeated field \`${field.name}\` uses number ${field.number}, a two-byte tag`,
          where,
          "Field numbers 1 to 15 encode their tag in one byte and 16 to 2047 in two. On a repeated field the tag is paid per element, so the extra byte multiplies.",
          `If \`${field.name}\` is the high-volume field in this message, move it into 1-15 while the schema is still young. Renumbering later is a breaking change.`,
          field.pos.line,
        ));
      }

      // 64-bit integers become strings in canonical JSON.
      if (["int64", "uint64", "sint64", "fixed64", "sfixed64"].includes(field.typeName)) {
        findings.push(finding(
          "PBL005", "low", "reliability",
          `\`${field.name}\` is a 64-bit integer, which becomes a JSON string`,
          where,
          "The canonical proto3 JSON mapping writes 64-bit integers as quoted strings, because IEEE 754 doubles cannot hold them exactly and JavaScript numbers are doubles. A consumer expecting a JSON number gets a string.",
          `Expect \`"${field.jsonName}": "123"\` rather than \`123\` in JSON, and parse it as a string on the JavaScript side.`,
          field.pos.line,
        ));
      }

      // Unsigned types have no equivalent in Java or Avro.
      if (["uint32", "uint64", "fixed32", "fixed64"].includes(field.typeName)) {
        findings.push(finding(
          "PBL006", "low", "reliability",
          `\`${field.name}\` is unsigned, which Java and Avro have no type for`,
          where,
          "Java has no unsigned integer types and neither does Avro, so a value past the signed maximum arrives as a negative number in a Java consumer and cannot be represented at all in a generated Avro schema.",
          `Use \`int64\` for \`${field.name}\` unless the full unsigned range is genuinely needed, and document the reading if it is.`,
          field.pos.line,
        ));
      }

      // A nested message field that is not optional still has presence, which is
      // worth saying because it contradicts the scalar rule above.
      if (
        file.syntax === "proto3" &&
        field.label === "singular" &&
        !field.map &&
        !isScalar(field.typeName) &&
        !isEnumLike(field, parse)
      ) {
        findings.push(finding(
          "PBL007", "info", "reliability",
          `\`${field.name}\` is a message field, so it does have presence`,
          where,
          "Message fields keep presence in proto3 even without `optional`: an unset message and a set-but-empty message are different on the wire. The rule that removes presence applies to scalars and enums only.",
          "No change needed. This is here because the scalar rule above reads as if it applied to every field.",
          field.pos.line,
        ));
      }
    }

    // A message with no fields is legal and is nearly always a mistake or a
    // placeholder, except when it is deliberately an empty marker.
    if (message.fields.length === 0 && message.messages.length === 0 && message.enums.length === 0) {
      findings.push(finding(
        "PBL008", "low", "validity",
        `Message \`${message.name}\` has no fields`,
        message.fullName,
        "An empty message encodes to zero bytes, so a reader cannot tell it was present at all unless it sits in a field that has presence.",
        `If \`${message.name}\` is a deliberate marker, prefer \`google.protobuf.Empty\`. Otherwise it is probably unfinished.`,
        message.pos.line,
      ));
    }
  }

  // Custom options, and the one place this page knowingly differs from protoc.
  //
  // `[(my.opt) = "x"]` names an extension of a descriptor message. protoc
  // resolves it and refuses the file when it is not defined:
  //   input.proto:2:28: cannot find `my.opt` in this scope
  //
  // This page reads ONE file, so it cannot tell an undefined extension from one
  // that a legitimate `import` defines, and custom options nearly always come
  // from an import: `(google.api.http)` and `(validate.rules)` are two everybody
  // has seen. Reporting it as critical would call working schemas broken, so it
  // is stated as a limit instead. That divergence is deliberate and is recorded
  // in `__check-protobuf-schema.ts` rather than left to be discovered.
  const customOptions = new Set<string>();
  const noteCustom = (options: ProtoOption[]) => {
    for (const option of options) if (option.custom) customOptions.add(option.name);
  };
  noteCustom(file.options);
  for (const message of allMessages(file)) {
    noteCustom(message.options);
    for (const field of message.fields) noteCustom(field.options);
  }
  for (const node of allEnums(file)) {
    noteCustom(node.options);
    for (const value of node.values) noteCustom(value.options);
  }
  if (customOptions.size > 0) {
    findings.push(finding(
      "PBL011", "info", "validity",
      `${customOptions.size} custom option${customOptions.size === 1 ? "" : "s"} could not be checked`,
      "(file)",
      `Custom options are extensions of protobuf's own descriptor messages, and protoc refuses a file whose custom option is not defined or imported. This page reads one file, so it cannot tell a missing definition from an imported one and does not judge either way.`,
      `Confirm that the import defining ${[...customOptions].join(", ")} is present before relying on a clean verdict here.`,
      1,
      [...customOptions].join("\n"),
    ));
  }

  for (const node of allEnums(file)) {
    const zero = node.values.find((v) => v.number === 0);
    if (zero && !/UNSPECIFIED$|UNKNOWN$|_NONE$/.test(zero.name)) {
      findings.push(finding(
        "PBL009", "low", "reliability",
        `The zero value of \`${node.name}\` is \`${zero.name}\`, which reads as a real value`,
        `${node.fullName}.${zero.name}`,
        "The zero value is what an unset field decodes to, so giving it a meaningful name makes an absent field indistinguishable from a deliberate one at every call site.",
        `Rename it to \`${screamingCase(node.name)}_UNSPECIFIED\` and add \`${zero.name}\` as a separate non-zero value.`,
        zero.pos.line,
      ));
    }

    for (const value of node.values) {
      if (!/^[A-Z0-9_]+$/.test(value.name)) {
        findings.push(finding(
          "PBL010", "info", "validity",
          `Enum value \`${value.name}\` is not in SCREAMING_SNAKE_CASE`,
          `${node.fullName}.${value.name}`,
          "The style guide asks for SCREAMING_SNAKE_CASE, and generated code in several languages derives constant names from it directly.",
          `Rename \`${value.name}\` to \`${screamingCase(value.name)}\`.`,
          value.pos.line,
        ));
      }
    }
  }

  return findings;
};

const isEnumLike = (field: ProtoField, parse: ProtoParse): boolean => {
  if (isScalar(field.typeName)) return false;
  const resolved = resolveTypeName(field.typeName, "", parse.symbols);
  if (resolved.ok) return resolved.kind === "enum";
  for (const message of allMessages(parse.file)) {
    const local = resolveTypeName(field.typeName, message.fullName, parse.symbols);
    if (local.ok) return local.kind === "enum";
  }
  return false;
};

const defaultOf = (type: string): string => {
  if (type === "string") return "the empty string";
  if (type === "bytes") return "no bytes";
  if (type === "bool") return "false";
  return "0";
};

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

/** `repeated string` / `map<string, int32>` / `optional Foo`, for a table. */
export const fieldTypeLabel = (field: ProtoField): string => {
  if (field.map) return field.typeName;
  const prefix =
    field.label === "repeated" ? "repeated " :
    field.label === "required" ? "required " :
    field.proto3Optional ? "optional " :
    field.label === "optional" ? "optional " : "";
  return prefix + field.typeName;
};

/** Look up a message by fullname or by the short name when it is unambiguous. */
export const findMessage = (parse: ProtoParse, name: string): ProtoMessage | undefined => {
  const direct = parse.symbols.messages.get(name.replace(/^\./, ""));
  if (direct) return direct;
  const matches = [...parse.symbols.messages.values()].filter((m) => m.name === name);
  return matches.length === 1 ? matches[0] : undefined;
};

/** Every message name, for a page's message picker. */
export const messageNames = (parse: ProtoParse): string[] =>
  [...parse.symbols.messages.keys()].sort();
