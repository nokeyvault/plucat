// Harness for the protobuf wire format.
//
// **This format has published vectors and they are used.** The protobuf
// encoding documentation works four examples all the way through, and they are
// pinned below before anything else, because every other assertion here rests
// on the varint being right:
//
//   Test1 { int32 a = 1; }              a = 150        -> 08 96 01
//   Test2 { string b = 2; }             b = "testing"  -> 12 07 74 65 73 74 69 6e 67
//   Test3 { Test1 c = 3; }              c = {a:150}    -> 1a 03 08 96 01
//   Test4 { repeated int32 d = 4 [packed=true]; }
//                                       d = [3,270,86942] -> 22 06 03 8e 02 9e a7 05
//
// Every byte string in this file was produced independently of this repository,
// by protobuf's own documentation for the four above and by protobufjs's
// `Writer` for the rest. protobufjs is **not a dependency of this site**: it was
// installed in a scratch directory, used to emit the vectors, and the vectors
// were pasted here. Its encoder is conformance-tested and is a legitimate
// oracle; its `.proto` parser is not used here at all, for the reasons in the
// header of `protobuf-schema.ts`.
//
// What is pinned, and why each is here rather than obvious:
//
//   1. the varint ladder            every power-of-128 boundary, where an
//                                    off-by-one in the shift first shows
//   2. sign extension               int32 -1 is TEN bytes, not five, because it
//                                    is widened to 64 bits before encoding. A
//                                    reader that stops at five is the single
//                                    most common wire-format bug
//   3. the zigzag table             sint32/sint64 only. Reading a zigzag value
//                                    as int64 halves it and flips odd signs
//   4. exactness past 2^53          9007199254740993 survives, which it does
//                                    not if the reader uses a JS number
//   5. little-endian fixed widths   protobuf is little-endian and most network
//                                    formats are not
//   6. the ambiguity of wire type 2 the whole reason the decoder page exists:
//                                    08 96 01 is BOTH a message and a byte
//                                    string, and both readings are returned
//   7. truncation                   stopping early is the diagnosis, not a
//                                    crash, and the remaining count is the
//                                    signal that an offset was wrong
//   8. hostile input                nothing throws out of decodeMessage
//
// Run:
//   npx esbuild src/lib/tools/__check-protobuf-wire.ts --bundle --platform=node \
//     --format=esm --define:import.meta.env='{}' --outfile="$TEMP/pb-wire.mjs" \
//     && node "$TEMP/pb-wire.mjs"

import {
  asDouble,
  asFloat,
  asSigned32,
  asSigned64,
  decodeMessage,
  fixed32Readings,
  fixed64Readings,
  MAX_FIELD_NUMBER,
  parseWireBytes,
  readVarint,
  toHex,
  varintReadings,
  WIRE_I32,
  WIRE_I64,
  WIRE_LEN,
  WIRE_VARINT,
  zigzagDecode,
  zigzagEncode,
  type LenReading,
  type WireField,
} from "./protobuf-wire";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) pass += 1;
  else failures.push(detail === undefined ? label : `${label}\n       ${detail}`);
};

const same = (label: string, actual: unknown, expected: unknown) =>
  check(label, actual === expected, `got ${String(actual)}, expected ${String(expected)}`);

/** `08 96 01` -> bytes. The harness writes vectors the way the docs print them. */
const bytesOf = (hex: string): Uint8Array => {
  const parts = hex.trim().split(/\s+/).filter((p) => p !== "");
  return new Uint8Array(parts.map((p) => parseInt(p, 16)));
};

const varintOf = (hex: string): bigint => readVarint(bytesOf(hex), 0).value;

// ---------------------------------------------------------------------------
// 1. The varint ladder, every base-128 boundary
// ---------------------------------------------------------------------------

const VARINTS: Array<[string, bigint]> = [
  ["00", 0n],
  ["01", 1n],
  ["7f", 127n],
  ["80 01", 128n],
  ["96 01", 150n],
  ["ac 02", 300n],
  ["ff 7f", 16383n],
  ["80 80 01", 16384n],
  ["ff ff 7f", 2097151n],
  ["80 80 80 01", 2097152n],
  ["ff ff ff 7f", 268435455n],
  ["80 80 80 80 01", 268435456n],
  ["ff ff ff ff ff ff ff ff ff 01", 18446744073709551615n],
];

for (const [hex, expected] of VARINTS) {
  same(`varint ${hex} reads as ${expected}`, varintOf(hex), expected);
}

same("a varint reports the bytes it consumed", readVarint(bytesOf("96 01"), 0).size, 2);
same("a varint reports where it ended", readVarint(bytesOf("96 01 ff"), 0).next, 2);

// A padded varint is legal to read and no conformant writer emits one, so it is
// evidence that the offset is wrong rather than that the data is unusual.
same("a padded varint still reads correctly", varintOf("81 80 80 00"), 1n);

// Ten bytes is the maximum: nine groups of seven bits plus one. An eleven-byte
// varint is malformed and must be refused rather than read and masked, because
// masking turns "these bytes are not a varint" into a plausible small number.
// Added after a mutation raising the limit to eleven survived: the harness had
// no eleven-byte vector at all, only a run of non-terminating bytes.
{
  let refused = false;
  try {
    readVarint(bytesOf("80 80 80 80 80 80 80 80 80 80 01"), 0);
  } catch {
    refused = true;
  }
  check("an eleven-byte varint is refused", refused);
}
same("a full ten-byte varint is still accepted", readVarint(bytesOf("ff ff ff ff ff ff ff ff ff 01"), 0).size, 10);
check("a padded varint is reported as non-canonical", readVarint(bytesOf("81 80 80 00"), 0).nonCanonical);
check("a tight varint is not reported as non-canonical", !readVarint(bytesOf("96 01"), 0).nonCanonical);
check("a single zero byte is not reported as non-canonical", !readVarint(bytesOf("00"), 0).nonCanonical);

// ---------------------------------------------------------------------------
// 2. Sign extension. int32 -1 is ten bytes, not five.
// ---------------------------------------------------------------------------

const SIGN_EXTENDED: Array<[string, string, number]> = [
  ["ff ff ff ff ff ff ff ff ff 01", "-1", -1],
  ["fe ff ff ff ff ff ff ff ff 01", "-2", -2],
  ["80 ff ff ff ff ff ff ff ff 01", "-128", -128],
  ["80 80 80 80 f8 ff ff ff ff 01", "-2147483648", -2147483648],
];

for (const [hex, label, expected] of SIGN_EXTENDED) {
  same(`int32 ${label} occupies ten bytes`, readVarint(bytesOf(hex), 0).size, 10);
  same(`int32 ${label} reads back`, varintReadings(varintOf(hex)).int32, expected);
}

same(
  "int64 -9223372036854775808 round trips",
  varintReadings(varintOf("80 80 80 80 80 80 80 80 80 01")).int64,
  -9223372036854775808n,
);

// The same ten bytes are 18446744073709551615 as a uint64 and -1 as an int64.
// Nothing in the buffer chooses, which is the point of returning both.
same("ff*9 01 as uint64", varintReadings(varintOf("ff ff ff ff ff ff ff ff ff 01")).uint64, 18446744073709551615n);
same("ff*9 01 as int64", varintReadings(varintOf("ff ff ff ff ff ff ff ff ff 01")).int64, -1n);

// int32 is the LOW 32 BITS of the value, not the value. Every genuinely
// sign-extended int32 above reads the same whether or not the narrowing
// happens, so those vectors cannot see it. This is what a wide value read as
// int32 does, which is exactly the wrong-type case the decoder page is about.
// Added after a mutation dropping the narrowing survived the four above.
same("2^32 read as int32 narrows to 0", varintReadings(0x100000000n).int32, 0);
same("2^32 read as uint64 is unchanged", varintReadings(0x100000000n).uint64, 4294967296n);
same("2^33 - 1 read as int32 narrows to -1", varintReadings(0x1ffffffffn).int32, -1);
same("int64 max read as int32 narrows to -1", varintReadings(0x7fffffffffffffffn).int32, -1);

// The out-of-range refusal is what the equivalent-mutant note in the module
// points at. `>> 63n` may be any shift of 63 or more without changing an
// in-range answer, so this is the assertion with teeth.
{
  let refused = 0;
  for (const v of [1n << 63n, -(1n << 63n) - 1n, 1n << 100n]) {
    try {
      zigzagEncode(v);
    } catch {
      refused += 1;
    }
  }
  same("zigzagEncode refuses values outside the signed 64-bit range", refused, 3);
  same("and still accepts both edges of it", zigzagEncode(-(1n << 63n)), 18446744073709551615n);
}

// ---------------------------------------------------------------------------
// 3. Zigzag, which is sint32 and sint64 only
// ---------------------------------------------------------------------------

const ZIGZAG: Array<[string, bigint]> = [
  ["00", 0n],
  ["01", -1n],
  ["02", 1n],
  ["03", -2n],
  ["04", 2n],
  ["fe ff ff ff 0f", 2147483647n],
  ["ff ff ff ff 0f", -2147483648n],
  ["fe ff ff ff ff ff ff ff ff 01", 9223372036854775807n],
  ["ff ff ff ff ff ff ff ff ff 01", -9223372036854775808n],
];

for (const [hex, expected] of ZIGZAG) {
  same(`sint64 ${hex} reads as ${expected}`, zigzagDecode(varintOf(hex)), expected);
}

// Round trip over every edge, because the shift for negatives is the half that
// an implementation without the table gets wrong.
let zigzagRoundTrips = 0;
for (const v of [0n, 1n, -1n, 2n, -2n, 63n, -64n, 2147483647n, -2147483648n, 9223372036854775807n, -9223372036854775808n]) {
  if (zigzagDecode(zigzagEncode(v)) === v) zigzagRoundTrips += 1;
}
same("zigzag round trips at every edge", zigzagRoundTrips, 11);

// Reading a zigzag value as a plain int64 is the mistake this pairing exists to
// make visible: it halves the magnitude and flips the sign of odd values.
same("sint64 -1 read as int64 is 1, not -1", varintReadings(varintOf("01")).int64, 1n);

// ---------------------------------------------------------------------------
// 4. Exactness past 2^53
// ---------------------------------------------------------------------------

same(
  "9007199254740993 survives, which a JS number does not",
  varintOf("81 80 80 80 80 80 80 10"),
  9007199254740993n,
);
check(
  "and it is genuinely past the safe integer range",
  Number(9007199254740993n) === 9007199254740992,
  "the vector no longer demonstrates what it is here for",
);

// ---------------------------------------------------------------------------
// 5. Little-endian fixed widths
// ---------------------------------------------------------------------------

const decodeOne = (hex: string): WireField => {
  const result = decodeMessage(bytesOf(hex));
  if (result.fields.length !== 1) throw new Error(`expected one field from ${hex}`);
  return result.fields[0]!;
};

same("fixed32 1 is little-endian", fixed32Readings(decodeOne("0d 01 00 00 00").bits!).unsigned, 1n);
same("sfixed32 -2", fixed32Readings(decodeOne("0d fe ff ff ff").bits!).signed, -2n);
same("fixed64 1 is little-endian", fixed64Readings(decodeOne("09 01 00 00 00 00 00 00 00").bits!).unsigned, 1n);
same("float 1.5", asFloat(decodeOne("0d 00 00 c0 3f").bits!), 1.5);
same("double 1.5", asDouble(decodeOne("09 00 00 00 00 00 00 f8 3f").bits!), 1.5);
check("float -0.0 keeps its sign", Object.is(asFloat(bytesToBits("00 00 00 80", 4)), -0));
check("double NaN decodes as NaN", Number.isNaN(asDouble(bytesToBits("00 00 00 00 00 00 f8 7f", 8))));

function bytesToBits(hex: string, width: number): bigint {
  const b = bytesOf(hex);
  let v = 0n;
  for (let i = width - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]!);
  return v;
}

same("asSigned32 at the boundary", asSigned32(0x80000000n), -2147483648n);
same("asSigned64 at the boundary", asSigned64(1n << 63n), -9223372036854775808n);

// ---------------------------------------------------------------------------
// 6. The documentation's four worked examples, decoded whole
// ---------------------------------------------------------------------------

{
  const r = decodeMessage(bytesOf("08 96 01"));
  same("Test1 has one field", r.fields.length, 1);
  same("Test1 field number is 1", r.fields[0]!.number, 1);
  same("Test1 wire type is varint", r.fields[0]!.wireType, WIRE_VARINT);
  same("Test1 a = 150", r.fields[0]!.bits, 150n);
  check("Test1 is not truncated", !r.truncated);
}

{
  const r = decodeMessage(bytesOf("12 07 74 65 73 74 69 6e 67"));
  same("Test2 field number is 2", r.fields[0]!.number, 2);
  same("Test2 wire type is length-delimited", r.fields[0]!.wireType, WIRE_LEN);
  const str = r.fields[0]!.readings!.find((x) => x.kind === "string");
  same("Test2 b = testing", str && str.kind === "string" ? str.text : undefined, "testing");
}

{
  const r = decodeMessage(bytesOf("1a 03 08 96 01"));
  same("Test3 field number is 3", r.fields[0]!.number, 3);
  const msg = r.fields[0]!.readings!.find((x) => x.kind === "message");
  check("Test3 reads as an embedded message", msg !== undefined);
  if (msg && msg.kind === "message") {
    same("Test3's embedded field is 1", msg.fields[0]!.number, 1);
    same("Test3's embedded value is 150", msg.fields[0]!.bits, 150n);
  }
  // The embedded message ranks above the byte reading, and both are offered.
  same("message is the first reading offered", r.fields[0]!.readings![0]!.kind, "message");
}

{
  const r = decodeMessage(bytesOf("22 06 03 8e 02 9e a7 05"));
  same("Test4 field number is 4", r.fields[0]!.number, 4);
  const packed = r.fields[0]!.readings!.find(
    (x): x is Extract<LenReading, { kind: "packed" }> => x.kind === "packed" && x.of === "varint",
  );
  check("Test4 reads as packed varints", packed !== undefined);
  same("Test4 d = [3, 270, 86942]", packed ? packed.values.join(",") : "", "3,270,86942");
}

// Unpacked repeated is the same field number appearing more than once, which is
// legal and is how proto2 and any `[packed=false]` field arrives.
{
  const r = decodeMessage(bytesOf("28 03 28 8e 02"));
  same("an unpacked repeated field appears twice", r.fields.length, 2);
  same("both carry field number 5", `${r.fields[0]!.number},${r.fields[1]!.number}`, "5,5");
  same("the values are 3 and 270", `${r.fields[0]!.bits},${r.fields[1]!.bits}`, "3,270");
}

// ---------------------------------------------------------------------------
// 7. The ambiguity of wire type 2, which is the reason the page exists
// ---------------------------------------------------------------------------

{
  // These three bytes are a well-formed message AND a perfectly ordinary byte
  // string. A decoder that reports only one of those is guessing.
  const r = decodeMessage(bytesOf("0a 03 08 96 01"));
  const kinds = r.fields[0]!.readings!.map((x) => x.kind);
  check("a message-shaped payload also offers bytes", kinds.includes("bytes"));
  check("a message-shaped payload offers message", kinds.includes("message"));
  check("more than one reading is returned", r.fields[0]!.readings!.length > 1, `got ${kinds.join(", ")}`);
}

{
  // "testing" is valid UTF-8 and does not parse as a message, so string leads.
  const r = decodeMessage(bytesOf("12 07 74 65 73 74 69 6e 67"));
  same("plain text leads with the string reading", r.fields[0]!.readings![0]!.kind, "string");
}

{
  // Invalid UTF-8 must not be offered as a string. Protobuf requires strings to
  // be UTF-8, so a byte run that is not UTF-8 is definitively not a string.
  const r = decodeMessage(bytesOf("0a 02 ff fe"));
  const kinds = r.fields[0]!.readings!.map((x) => x.kind);
  check("invalid UTF-8 is never offered as a string", !kinds.includes("string"), `got ${kinds.join(", ")}`);
  check("but it is still offered as bytes", kinds.includes("bytes"));
}

{
  // Valid UTF-8 carrying control characters is not text. Without this, almost
  // every embedded message would be ranked as a string, because short byte runs
  // decode as UTF-8 by accident.
  const r = decodeMessage(bytesOf("0a 03 01 02 03"));
  const kinds = r.fields[0]!.readings!.map((x) => x.kind);
  check("control characters disqualify the string reading", !kinds.includes("string"), `got ${kinds.join(", ")}`);
}

{
  // An empty length-delimited field is every one of those things at once, and
  // there is genuinely no way to tell. Offering bytes only would be a lie.
  const r = decodeMessage(bytesOf("0a 00"));
  same("an empty payload still decodes", r.fields.length, 1);
  same("an empty payload declares zero bytes", r.fields[0]!.value.length, 0);
  check("an empty payload is not truncated", !r.truncated);
}

// A packed fixed32 reading needs a length divisible by four, and fixed64 by
// eight, so an eight-byte payload offers both and a six-byte payload neither.
{
  const eight = decodeMessage(bytesOf("0a 08 01 00 00 00 02 00 00 00")).fields[0]!;
  const kinds = eight.readings!.filter((x) => x.kind === "packed").map((x) => (x as { of: string }).of);
  check("an eight-byte payload offers packed fixed32", kinds.includes("fixed32"));
  check("an eight-byte payload offers packed fixed64", kinds.includes("fixed64"));

  const six = decodeMessage(bytesOf("0a 06 01 00 00 00 02 00")).fields[0]!;
  const sixKinds = six.readings!.filter((x) => x.kind === "packed").map((x) => (x as { of: string }).of);
  check("a six-byte payload offers neither fixed packing", !sixKinds.includes("fixed32") && !sixKinds.includes("fixed64"));
}

// ---------------------------------------------------------------------------
// 8. Truncation and bad offsets, which is the diagnosis rather than a crash
// ---------------------------------------------------------------------------

{
  // A length that runs past the end. This is what reading a protobuf payload
  // from offset 5 looks like when Confluent's message-index array is still in
  // front of it: a plausible tag, then a length nothing can satisfy.
  const r = decodeMessage(bytesOf("12 20 74 65 73 74"));
  check("an over-long length truncates rather than throwing", r.truncated);
  same("nothing is reported as decoded", r.fields.length, 0);
  check("the reason names the shortfall", (r.error?.message ?? "").includes("only 4"), r.error?.message);
}

{
  // Fields before the fault are kept. A partial answer plus where it stopped is
  // far more use than nothing at all.
  const r = decodeMessage(bytesOf("08 96 01 12 20 74"));
  same("fields before the fault are kept", r.fields.length, 1);
  check("and it is still reported as truncated", r.truncated);
  same("the remaining count is the bytes from the fault", r.remaining, 3);
}

{
  const r = decodeMessage(bytesOf("00 01"));
  check("field number 0 is refused", r.truncated);
  check("the reason names field number 0", (r.error?.message ?? "").includes("field number 0"), r.error?.message);
}

{
  const r = decodeMessage(bytesOf("2c 01"));
  check("a bare end-group marker is refused", r.truncated);
  check("the reason names the missing start", (r.error?.message ?? "").includes("no matching start"), r.error?.message);
}

{
  const r = decodeMessage(bytesOf("08"));
  check("a tag with no value truncates", r.truncated);
  same("and reports one byte outstanding", r.remaining, 1);
}

check(
  "a varint that never terminates is refused rather than read forever",
  decodeMessage(bytesOf("08 ff ff ff ff ff ff ff ff ff ff ff")).truncated,
);

same("the maximum field number is 2^29 - 1", MAX_FIELD_NUMBER, 536870911);

// ---------------------------------------------------------------------------
// 9. Input parsing
// ---------------------------------------------------------------------------

{
  const spaced = parseWireBytes("08 96 01");
  const tight = parseWireBytes("089601");
  const prefixed = parseWireBytes("0x08 0x96 0x01");
  check("spaced hex parses", spaced.ok && toHex(spaced.bytes) === "08 96 01");
  check("unspaced hex parses", tight.ok && toHex(tight.bytes) === "08 96 01");
  check("0x-prefixed hex parses", prefixed.ok && toHex(prefixed.bytes) === "08 96 01");
  const b64 = parseWireBytes("CJYB");
  check("base64 parses", b64.ok && toHex(b64.bytes) === "08 96 01", b64.ok ? toHex(b64.bytes) : b64.error);
  const odd = parseWireBytes("08 96 0");
  check("odd-length hex is rejected with a reason", !odd.ok);
  check("an empty paste is rejected", !parseWireBytes("   ").ok);
}

// ---------------------------------------------------------------------------
// 10. Hostile input: nothing throws out of decodeMessage
// ---------------------------------------------------------------------------

const HOSTILE = [
  "",
  "ff",
  "ff ff ff ff ff ff ff ff ff ff ff ff",
  "0a ff ff ff ff 07",
  "08 80 80 80 80 80 80 80 80 80 80 80",
  "0a 01",
  "23",
  "2b 08 96 01",
  "0a 7f " + "0a 7f ".repeat(60),
  "13 13 13 13 13 13 13 13 13 13",
  "00 00 00 00",
  "0a 02 0a 00",
];

let survived = 0;
for (const hex of HOSTILE) {
  try {
    const r = decodeMessage(bytesOf(hex));
    void r.fields.length;
    survived += 1;
  } catch (error) {
    failures.push(`hostile bytes threw: ${hex.slice(0, 40)}\n       ${String(error)}`);
  }
}
same("every hostile buffer returns rather than throwing", survived, HOSTILE.length);

// Deep nesting must be BOUNDED, not merely survivable. Every length-delimited
// field is speculatively re-read as a message, so an unguarded walk recurses
// once per level and a hostile payload chooses the level count.
//
// The first version of this check built 200 levels and asserted only that the
// call returned. It proved nothing twice over: the builder wrote the nested
// length into a single byte, so past 255 bytes it wrapped and the buffer stopped
// growing, and "it returned" is true for any depth limit at all. A mutation
// raising the guard from 64 to 100000 survived it.
//
// The observable property is that the reading tree stops at MAX_DEPTH however
// deep the input goes, so that is what is asserted.
{
  /** A length as a base-128 varint, so nesting is not capped at 127 bytes. */
  const varintBytes = (n: number): number[] => {
    const out: number[] = [];
    let v = n;
    do {
      let byte = v & 0x7f;
      v >>>= 7;
      if (v > 0) byte |= 0x80;
      out.push(byte);
    } while (v > 0);
    return out;
  };

  /**
   * Nest `levels` messages, each wrapping the last as field 1.
   *
   * The length MUST be a varint. Writing it as a single byte caps the buffer at
   * 127 bytes, which is 63 levels, which is below the guard: the first two
   * attempts at this check both tested the builder rather than the guard.
   */
  const nest = (levels: number): Uint8Array => {
    let inner = new Uint8Array([]);
    for (let i = 0; i < levels; i++) {
      const len = varintBytes(inner.length);
      const wrapped = new Uint8Array(1 + len.length + inner.length);
      wrapped[0] = 0x0a;
      wrapped.set(len, 1);
      wrapped.set(inner, 1 + len.length);
      inner = wrapped;
    }
    return inner;
  };

  /** How deep the returned reading tree actually goes. */
  const treeDepth = (bytes: Uint8Array): number => {
    let depth = 0;
    let field: WireField | undefined = decodeMessage(bytes).fields[0];
    while (field) {
      depth += 1;
      // Annotated explicitly: `field` is assigned from a value derived from
      // itself, so inference walks in a circle and lands on `any`.
      const nested: Extract<LenReading, { kind: "message" }> | undefined =
        field.readings?.find(
          (r): r is Extract<LenReading, { kind: "message" }> => r.kind === "message",
        );
      field = nested?.fields[0];
    }
    return depth;
  };

  // 65 rather than 64: the top-level walk runs at depth 0 and `tryMessage`
  // refuses at `depth >= MAX_DEPTH`, so the deepest speculative re-read happens
  // at depth 63 and reports two levels below itself.
  const CAP = 65;

  same("nesting below the guard is reported in full", treeDepth(nest(60)), 60);
  same("nesting just below the cap is reported in full", treeDepth(nest(64)), 64);
  same("nesting at the cap is reported in full", treeDepth(nest(CAP)), CAP);
  same("nesting past the guard is capped, not followed", treeDepth(nest(70)), CAP);
  same("and the cap does not move with the input", treeDepth(nest(300)), CAP);
  check("the deep buffer really did carry 300 levels", nest(300).length > 800);
}

// ---------------------------------------------------------------------------

console.log("");
for (const failure of failures) console.log(`  FAIL  ${failure}`);
console.log(
  failures.length === 0
    ? `${pass}/${pass} protobuf wire checks passed`
    : `${pass}/${pass + failures.length} protobuf wire checks passed, ${failures.length} FAILED`,
);
if (failures.length > 0) process.exitCode = 1;
