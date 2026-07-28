// Confluent wire format harness.
//
// Five things here are worth pinning, because each one is a way to be wrong
// that still looks right on a screen:
//
//   1. the schema id is big-endian. Every vector below uses four bytes whose
//      little-endian reading is a completely different number, so a swapped
//      read fails the assertion instead of quietly agreeing with it.
//   2. the protobuf message-index array moves the payload offset. Confluent
//      writes a ZigZag varint count then that many ZigZag varint indexes,
//      with a single 0x00 byte as shorthand for [0]. Avro and JSON Schema
//      have no such array, so the same schema id means a different payload
//      offset depending on the serialiser.
//   3. a magic byte that is not 0x00 is reported, never decoded. A confident
//      wrong answer about somebody's production payload is the worst outcome
//      available to this tool.
//   4. base64, hex and a Java decimal byte array all arrive at the same bytes,
//      including the case where a string is legal hex and legal base64 at once.
//   5. every hostile input returns a verdict. mountWorkbench turns a throw
//      into "something went wrong while checking that input", which blames the
//      site and answers nothing.
//
// Run:
//   npx esbuild src/lib/tools/__check-confluent-wire.ts --bundle \
//     --platform=node --format=esm --define:import.meta.env='{}' \
//     --outfile="$TEMP/cw.mjs" && node "$TEMP/cw.mjs"

import {
  analyzeConfluentWire,
  identify,
  parseBytes,
  readMessageIndexes,
  readWireHeader,
} from "./confluent-wire";
import type { AnalysisResult } from "./findings";

let pass = 0;
const failures: string[] = [];

const check = (label: string, condition: boolean, detail?: string) => {
  if (condition) {
    pass += 1;
  } else {
    failures.push(detail ? `${label}\n       ${detail}` : label);
  }
};

const equal = (label: string, actual: unknown, expected: unknown) =>
  check(
    label,
    JSON.stringify(actual) === JSON.stringify(expected),
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );

/** Bytes to the base64 a visitor would paste. btoa rather than Buffer, so the
 *  harness leans on the same global the library does. */
const b64 = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));

/** Bytes to lowercase hex with no separators. */
const hexOf = (bytes: number[]): string =>
  bytes.map((b) => b.toString(16).padStart(2, "0")).join("");

const ids = (result: AnalysisResult): string[] => result.findings.map((f) => f.id);

const has = (result: AnalysisResult, id: string): boolean => ids(result).includes(id);

const finding = (result: AnalysisResult, id: string) =>
  result.findings.find((f) => f.id === id);

// --- vectors -----------------------------------------------------------------
//
// 00 00 04 d2 is 1234 big-endian and 3,523,215,360 little-endian, which is what
// makes the byte-order assertions able to fail.

/** Avro: magic, id 1234, then the Avro encoding of the string "Ada". */
const AVRO = [0x00, 0x00, 0x00, 0x04, 0xd2, 0x06, 0x41, 0x64, 0x61];

/** Protobuf, first message type: the 0x00 shorthand for indexes [0]. */
const PROTO_FIRST = [0x00, 0x00, 0x00, 0x00, 0x2a, 0x00, 0x0a, 0x03, 0x61, 0x62, 0x63];

/** Protobuf, second message type: count 1 then index 1, both ZigZag. */
const PROTO_SECOND = [0x00, 0x00, 0x00, 0x00, 0x2a, 0x02, 0x02, 0x0a, 0x03, 0x61, 0x62, 0x63];

/** Protobuf, a nested message: indexes [1, 0], so count 2 then 1 then 0. */
const PROTO_NESTED = [
  0x00, 0x00, 0x00, 0x00, 0x2a, 0x04, 0x02, 0x00, 0x0a, 0x03, 0x61, 0x62, 0x63,
];

/** JSON Schema: the same header, then ordinary UTF-8 JSON. */
const JSON_SCHEMA = [
  0x00, 0x00, 0x00, 0x00, 0x21, 0x7b, 0x22, 0x61, 0x22, 0x3a, 0x31, 0x7d,
];

// --- 1. the header, and big-endian actually being big-endian ------------------

console.log("\n1: the five bytes");

{
  const header = readWireHeader(Uint8Array.from(AVRO))!;
  equal("magic byte is 0x00", header.magic, 0x00);
  equal("schema id is 1234, big-endian", header.schemaId, 1234);
  equal(
    "the same bytes little-endian are a different number",
    header.schemaIdLittleEndian,
    3_523_477_504,
  );
  check(
    "the two readings differ, so the assertion can fail",
    header.schemaId !== header.schemaIdLittleEndian,
  );
  equal("payload is 4 bytes", header.payload.length, 4);
}

{
  // A signed reading of a top-bit-set id is what a Java client does, and it is
  // the difference between 4294967295 and -1.
  const header = readWireHeader(Uint8Array.from([0x00, 0xff, 0xff, 0xff, 0xff, 0x41]))!;
  equal("unsigned id keeps all 32 bits", header.schemaId, 4_294_967_295);
  equal("signed id is what Java reads", header.schemaIdSigned, -1);
}

{
  // 0x80 in the top byte is where a `<<` based reader goes negative.
  const header = readWireHeader(Uint8Array.from([0x00, 0x80, 0x00, 0x00, 0x01, 0x41]))!;
  equal("top bit set does not wrap to negative unsigned", header.schemaId, 2_147_483_649);
  equal("and the signed reading is negative", header.schemaIdSigned, -2_147_483_647);
}

equal("four bytes is not a header", readWireHeader(Uint8Array.from([0, 0, 0, 0])), null);

// --- 2. the protobuf message-index array -------------------------------------

console.log("\n2: the protobuf message-index array");

{
  const indexes = readMessageIndexes(Uint8Array.from(PROTO_FIRST), 5)!;
  equal("a single 0x00 means indexes [0]", indexes.indexes, [0]);
  equal("and it is one byte", indexes.length, 1);
  equal("and it is the shorthand form", indexes.optimised, true);
}

{
  const indexes = readMessageIndexes(Uint8Array.from(PROTO_SECOND), 5)!;
  equal("count 1 then index 1 gives [1]", indexes.indexes, [1]);
  equal("and takes two bytes", indexes.length, 2);
  equal("and is not the shorthand", indexes.optimised, false);
}

{
  const indexes = readMessageIndexes(Uint8Array.from(PROTO_NESTED), 5)!;
  equal("count 2 then 1 then 0 gives [1, 0]", indexes.indexes, [1, 0]);
  equal("and takes three bytes", indexes.length, 3);
}

// The payload offset is the whole point: 5 for Avro, 5 plus the array for
// protobuf. Getting this wrong by one byte is the garbage decode.
equal(
  "protobuf payload offset for the [0] shorthand is 6",
  5 + readMessageIndexes(Uint8Array.from(PROTO_FIRST), 5)!.length,
  6,
);
equal(
  "protobuf payload offset for [1] is 7",
  5 + readMessageIndexes(Uint8Array.from(PROTO_SECOND), 5)!.length,
  7,
);
equal(
  "protobuf payload offset for [1, 0] is 8",
  5 + readMessageIndexes(Uint8Array.from(PROTO_NESTED), 5)!.length,
  8,
);

// A JSON payload's first byte is `{`, which ZigZags to a negative count, so the
// array must not read at all. If it did, the tool would offer a protobuf offset
// for a payload that plainly is not protobuf.
equal(
  "a { payload does not read as a message-index array",
  readMessageIndexes(Uint8Array.from(JSON_SCHEMA), 5),
  null,
);
equal(
  "and neither does a buffer that stops at the id",
  readMessageIndexes(Uint8Array.from([0x00, 0x00, 0x00, 0x04, 0xd2]), 5),
  null,
);
// A truncated count: 0x04 says two indexes follow and only one does.
equal(
  "a truncated index array reads as nothing rather than as a short one",
  readMessageIndexes(Uint8Array.from([0, 0, 0, 0, 42, 0x04, 0x02]), 5),
  null,
);
// Six bytes is not a sint32, and this vector is chosen so that accepting a
// sixth byte would *succeed* rather than fail some later sanity check: five
// continuation bytes then a terminator decodes to count 0, which is the [0]
// shorthand, so a lax reader would report indexes [0] taking six bytes and put
// the payload six bytes too far in.
equal(
  "a varint longer than five bytes is refused",
  readMessageIndexes(Uint8Array.from([0, 0, 0, 0, 42, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00, 0x0a]), 5),
  null,
);

{
  // The offsets have to be reflected in what the visitor reads, not only in the
  // return value.
  const result = analyzeConfluentWire(b64(PROTO_FIRST));
  const offsets = finding(result, "CW_PAYLOAD_OFFSET_VARIES");
  check("the offset finding is always present", offsets !== undefined);
  check(
    "it names offset 5 for Avro and JSON Schema",
    (offsets?.evidence ?? "").includes("offset 5"),
    offsets?.evidence,
  );
  check(
    "it names offset 6 for protobuf",
    (offsets?.evidence ?? "").includes("offset 6"),
    offsets?.evidence,
  );
  check(
    "the formatted output carries the per-format offsets",
    (result.formatted ?? "").includes("Protobuf      offset 6"),
    result.formatted,
  );
  check(
    "and names the [0] shorthand rather than leaving it as a bare byte",
    (result.formatted ?? "").includes("shorthand"),
  );
}

{
  const result = analyzeConfluentWire(b64(PROTO_NESTED));
  check(
    "a nested message reports offset 8",
    (result.formatted ?? "").includes("Protobuf      offset 8"),
    result.formatted,
  );
  check(
    "and names the index path",
    (result.formatted ?? "").includes("[1, 0]"),
    result.formatted,
  );
}

// --- 3. a known-good payload decodes to the right id -------------------------

console.log("\n3: a known-good payload");

{
  const result = analyzeConfluentWire(b64(AVRO));
  equal("verdict passes", result.verdict.ok, true);
  check(
    "the verdict names schema id 1234",
    result.verdict.title.includes("1234"),
    result.verdict.title,
  );
  check(
    "the verdict does not name the little-endian reading",
    !result.verdict.title.includes("3523477504"),
    result.verdict.title,
  );
  check(
    "the byte layout annotates the magic byte",
    (result.formatted ?? "").includes("magic byte: Confluent wire format"),
  );
  check(
    "the byte layout annotates bytes 1-4 as the id",
    /1-4\s+00 00 04 d2\s+schema id 1234, 4-byte big-endian/.test(result.formatted ?? ""),
    result.formatted,
  );
  check(
    "the byte layout says where the payload starts",
    (result.formatted ?? "").includes("serialised payload, 4 bytes"),
    result.formatted,
  );
  check(
    "the payload byte count is in the verdict",
    result.verdict.detail.includes("4 bytes"),
    result.verdict.detail,
  );
  check("it says the id was not resolved", has(result, "CW_SCHEMA_NOT_RESOLVED"));
  check(
    "and gives the curl that would resolve it",
    (result.formatted ?? "").includes(
      "curl -s http://registry:8081/schemas/ids/1234",
    ),
  );
  check(
    "it never claims to have decoded the payload",
    result.verdict.detail.includes("not decoded here"),
    result.verdict.detail,
  );
  check(
    "the formatted panel is not offered as a replacement input",
    result.formattedApply === false,
  );
}

// --- 4. a magic byte that is not 0x00 is reported, not decoded ---------------

console.log("\n4: not this format");

{
  // {"a":1} with no framing at all.
  const result = analyzeConfluentWire(b64([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x31, 0x7d]));
  equal("plain JSON fails the verdict", result.verdict.ok, false);
  check(
    "the verdict names the byte it found",
    result.verdict.title.includes("0x7b"),
    result.verdict.title,
  );
  check("and reports the magic byte finding", has(result, "CW_MAGIC_BYTE_NOT_ZERO"));
  check(
    "and never invents a schema id",
    !has(result, "CW_SCHEMA_NOT_RESOLVED") && !/schema id \d/.test(result.verdict.detail),
    result.verdict.detail,
  );
  check(
    "and says it looks like JSON",
    result.verdict.detail.toLowerCase().includes("json"),
    result.verdict.detail,
  );
}

{
  // 0x0a is field 1, wire type 2: the commonest first byte of a protobuf
  // message, and the case where a bare protobuf value has lost its framing.
  const guess = identify(Uint8Array.from([0x0a, 0x03, 0x61, 0x62, 0x63, 0xff, 0x00, 0x91]));
  check(
    "0x0a reads as bare protobuf, field 1, wire type 2",
    guess.what.includes("field 1") && guess.what.includes("wire type 2"),
    guess.what,
  );
  check(
    "and is offered as a reading rather than a fact",
    guess.what.startsWith("possibly") && guess.detail.includes("not a certainty"),
    guess.what,
  );
}

{
  // AWS Glue frames with 18 bytes and a UUID, and the symptom is identical to
  // the Confluent one while the fix is not.
  const glue = [0x03, 0x00, ...Array.from({ length: 16 }, (_, i) => i), 0x0a, 0x01];
  const guess = identify(Uint8Array.from(glue));
  check("0x03 with 18 bytes reads as AWS Glue", guess.what.includes("Glue"), guess.what);
  check(
    "and prints the schema version UUID",
    guess.detail.includes("00010203-0405-0607-0809-0a0b0c0d0e0f"),
    guess.detail,
  );
}

{
  const guess = identify(Uint8Array.from([0x4f, 0x62, 0x6a, 0x01, 0x04, 0x14]));
  check("Obj\\x01 reads as an Avro container file", guess.what.includes("container file"), guess.what);
}
{
  const guess = identify(Uint8Array.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0xff]));
  check("1f 8b reads as gzip", guess.what.includes("gzip"), guess.what);
}
{
  // 0x8f is field 17 with wire type 7, and wire type 7 does not exist, so this
  // cannot be a protobuf tag and must not be offered as one.
  const guess = identify(Uint8Array.from([0x8f, 0x99, 0xfe, 0xdc, 0xba, 0x87]));
  check(
    "unrecognised bytes get no guess at all",
    guess.detail.includes("No guess is offered") && !guess.what.includes("protobuf"),
    `${guess.what} / ${guess.detail}`,
  );
}
{
  // Wire types 3 and 4 are the deprecated start-group and end-group pair.
  // protoc has not emitted them for years, so they are deliberately not
  // treated as evidence of protobuf.
  const guess = identify(Uint8Array.from([0x0b, 0x99, 0xfe, 0xdc, 0xba, 0x87]));
  check(
    "a deprecated group tag is not treated as protobuf evidence",
    !guess.what.includes("protobuf"),
    guess.what,
  );
}
{
  const guess = identify(
    Uint8Array.from("order-4711 shipped", (ch) => ch.charCodeAt(0)),
  );
  check("printable bytes read as plain text", guess.what === "plain text", guess.what);
}

// --- 5. hex, base64 and a decimal byte array all arrive ----------------------

console.log("\n5: what people actually paste");

const sameId = (label: string, input: string, expected: number) => {
  const result = analyzeConfluentWire(input);
  check(
    label,
    result.verdict.ok && result.verdict.title.includes(String(expected)),
    `${result.verdict.title}: ${result.verdict.detail}`,
  );
};

sameId("base64", b64(AVRO), 1234);
sameId("bare hex", hexOf(AVRO), 1234);
sameId("hex with 0x on every byte", AVRO.map((b) => `0x${b.toString(16).padStart(2, "0")}`).join(", "), 1234);
sameId("hex with a single 0x prefix", `0x${hexOf(AVRO)}`, 1234);
sameId("space separated hex", AVRO.map((b) => b.toString(16).padStart(2, "0")).join(" "), 1234);
sameId("colon separated hex", AVRO.map((b) => b.toString(16).padStart(2, "0")).join(":"), 1234);
sameId("dash separated uppercase hex", AVRO.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join("-"), 1234);
sameId("hex wrapped across lines", `${hexOf(AVRO).slice(0, 8)}\n  ${hexOf(AVRO).slice(8)}`, 1234);
sameId("base64 with whitespace in it", `${b64(AVRO).slice(0, 6)}\n${b64(AVRO).slice(6)}`, 1234);
// Java's Arrays.toString(byte[]), which is what lands in an exception message.
sameId("a Java decimal byte array with signed bytes", "[0, 0, 0, 4, -46, 6, 65, 100, 97]", 1234);
sameId("the same without brackets", "0, 0, 0, 4, -46, 6, 65, 100, 97", 1234);

equal(
  "the decimal reading is labelled as such",
  (parseBytes("[0, 0, 0, 4, -46, 6, 65, 100, 97]") as { encoding: string }).encoding,
  "decimal",
);
equal(
  "a two-digit-only list is read as hex, not as decimal",
  (parseBytes("00 00 00 04 d2") as { encoding: string }).encoding,
  "hex",
);

{
  // Every hex digit is also a base64 character, so this string is legal as
  // both, and the two readings give different bytes. The tie-break is the magic
  // byte: as hex this starts 0xaa, as base64 it starts 0x00.
  const parsed = parseBytes("AAAAABBB") as { encoding: string; bytes: Uint8Array };
  equal("an all-hex string that is better base64 is read as base64", parsed.encoding, "base64");
  equal("and gives the bytes base64 would", Array.from(parsed.bytes), [0, 0, 0, 0, 0x10, 0x41]);

  const result = analyzeConfluentWire("AAAAABBB");
  equal("so it decodes rather than being called garbage", result.verdict.ok, true);
  check("and the choice is reported rather than silent", has(result, "CW_ENCODING_AMBIGUOUS"));
  check(
    "and the rejected reading's first byte is named",
    (finding(result, "CW_ENCODING_AMBIGUOUS")?.detail ?? "").includes("0xaa"),
    finding(result, "CW_ENCODING_AMBIGUOUS")?.detail,
  );
}

{
  // The other way round: all-hex, and the hex reading is the one with the magic
  // byte, so hex wins.
  const parsed = parseBytes(hexOf(AVRO)) as { encoding: string; bytes: Uint8Array };
  equal("an all-hex string whose hex reading has the magic byte stays hex", parsed.encoding, "hex");
  equal("and gives the hex bytes", Array.from(parsed.bytes), AVRO);
}

{
  // An odd digit count has to be *named*, not quietly rounded down. A previous
  // version built a Uint8Array of length n/2, which ToIndex floors without
  // complaint, so `00000004d` became four bytes and reported "too short"
  // instead of "one character is missing".
  const odd = analyzeConfluentWire("00000004d");
  check(
    "odd hex digits are named rather than truncated",
    odd.verdict.title.includes("Odd number of hex digits: 9"),
    odd.verdict.title,
  );
  const marked = analyzeConfluentWire("0x00 0x00 0x0");
  check(
    "and so are odd digits in marked hex",
    marked.verdict.title.includes("Odd number of hex digits: 5"),
    marked.verdict.title,
  );
  // The dangerous version of the same mistake: a real payload with one
  // character lost off the end must not decode to a confident schema id.
  const lost = analyzeConfluentWire(`${hexOf(AVRO)}0`);
  check(
    "a real payload with a lost nibble does not decode anyway",
    !lost.verdict.ok && lost.verdict.title.includes("Odd number of hex digits"),
    lost.verdict.title,
  );
  equal("and parseBytes refuses it too", (parseBytes("00000004d") as { ok: boolean }).ok, false);

  // The exception, and the reason the odd branch is not simply an error: an
  // odd-length string of hex characters can be genuine base64, and when that
  // reading has the magic byte in front of it, it is the right one.
  const asB64 = parseBytes("AAAAABBBAAA") as { encoding: string; bytes: Uint8Array };
  equal("odd-length all-hex characters can still be base64", asB64.encoding, "base64");
  equal("and decode to real bytes", Array.from(asB64.bytes), [0, 0, 0, 0, 0x10, 0x41, 0, 0]);
  check(
    "and that reading is used",
    analyzeConfluentWire("AAAAABBBAAA").verdict.title.includes("schema id 16"),
    analyzeConfluentWire("AAAAABBBAAA").verdict.title,
  );
}

{
  // An explicit separator settles it with no tie-break at all.
  const parsed = parseBytes("aa:aa:ab:bb") as { encoding: string; bytes: Uint8Array };
  equal("marked hex is never reconsidered as base64", parsed.encoding, "hex");
  equal("and keeps its bytes", Array.from(parsed.bytes), [0xaa, 0xaa, 0xab, 0xbb]);
}

// --- 6. the schema id sanity checks -----------------------------------------

console.log("\n6: ids that cannot be real");

{
  const result = analyzeConfluentWire(b64([0x00, 0x00, 0x00, 0x00, 0x00, 0x0a, 0x01]));
  equal("id 0 does not pass", result.verdict.ok, false);
  check("and is reported", has(result, "CW_SCHEMA_ID_ZERO"));
  check(
    "and no curl is offered for id 0",
    !has(result, "CW_SCHEMA_NOT_RESOLVED") &&
      !(result.formatted ?? "").includes("schemas/ids/0"),
    result.formatted,
  );
}

{
  // Apicurio's default id handler writes an 8-byte long where Confluent writes
  // a 4-byte int, so a small Apicurio id reads as Confluent id 0 with the real
  // id in the next four bytes. The symptom looks exactly like corruption.
  const apicurio = [0x00, 0, 0, 0, 0, 0, 0, 0, 0x37, 0x0a, 0x03, 0x61, 0x62, 0x63];
  const result = analyzeConfluentWire(b64(apicurio));
  equal("an Apicurio payload does not pass as Confluent", result.verdict.ok, false);
  const zero = finding(result, "CW_SCHEMA_ID_ZERO");
  check(
    "and Apicurio's 8-byte global id is named as the cause",
    (zero?.detail ?? "").includes("Apicurio") && (zero?.detail ?? "").includes("55"),
    zero?.detail,
  );
}

{
  const result = analyzeConfluentWire(b64([0x00, 0xff, 0xff, 0xff, 0xff, 0x0a]));
  equal("a negative signed id does not pass", result.verdict.ok, false);
  check("and is reported as negative", has(result, "CW_SCHEMA_ID_NEGATIVE"));
  check(
    "and names what Java would ask the registry for",
    (finding(result, "CW_SCHEMA_ID_NEGATIVE")?.detail ?? "").includes("-1"),
    finding(result, "CW_SCHEMA_ID_NEGATIVE")?.detail,
  );
}

{
  // Id 1234 written little-endian by mistake: 00 00 04 d2 becomes d2 04 00 00.
  // Note where that lands: 0xd2 has its top bit set, so the id reads as a
  // negative int rather than as a huge one. Attaching the byte-order note only
  // to the huge-id branch would miss this, which is the commonest form of it.
  const swapped = [0x00, 0xd2, 0x04, 0x00, 0x00, 0x06, 0x41, 0x64, 0x61];
  const result = analyzeConfluentWire(b64(swapped));
  const negative = finding(result, "CW_SCHEMA_ID_NEGATIVE");
  check("a swapped small id is flagged", negative !== undefined, ids(result).join(", "));
  check(
    "and byte order is named as the specific cause",
    (negative?.detail ?? "").includes("1234") &&
      (negative?.detail ?? "").includes("big-endian"),
    negative?.detail,
  );
  check(
    "and the fix is to swap the order, not to hunt for the right offset",
    (negative?.fix ?? "").includes("BigEndian"),
    negative?.fix,
  );
  // A curl for an id that cannot exist reads as confidence about a lookup the
  // tool has just said will fail, so the one printed is for the other reading.
  check(
    "the curl uses the plausible reading, not the impossible one",
    (result.formatted ?? "").includes("schemas/ids/1234") &&
      !(result.formatted ?? "").includes("schemas/ids/3523477504"),
    result.formatted,
  );
}

{
  // Id 1 written little-endian is 01 00 00 00, which stays positive and lands
  // in the huge-id branch instead.
  const swapped = [0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x41];
  const implausible = finding(
    analyzeConfluentWire(b64(swapped)),
    "CW_SCHEMA_ID_IMPLAUSIBLE",
  );
  check(
    "a swapped id of 1 is flagged as implausible",
    implausible !== undefined,
  );
  check(
    "and names 1 as the reading the other way round",
    (implausible?.detail ?? "").includes("are 1, which is an ordinary id"),
    implausible?.detail,
  );
}

{
  // A big id whose reversed reading is no better must not blame byte order.
  const noisy = [0x00, 0x7a, 0x04, 0x11, 0x99, 0x06, 0x41];
  const implausible = finding(analyzeConfluentWire(b64(noisy)), "CW_SCHEMA_ID_IMPLAUSIBLE");
  check(
    "a huge id with no plausible reversed reading does not blame byte order",
    (implausible?.detail ?? "").includes("byte order is not the explanation"),
    implausible?.detail,
  );
}

{
  const result = analyzeConfluentWire(b64([0x00, 0x00, 0x00, 0x04, 0xd2]));
  equal("a header with no payload still passes the framing check", result.verdict.ok, true);
  check("and the empty payload is reported", has(result, "CW_PAYLOAD_EMPTY"));
  check(
    "and no protobuf offset is offered for it",
    (result.formatted ?? "").includes("Protobuf      not this"),
    result.formatted,
  );
}

// --- 7. what the payload looks like -----------------------------------------

console.log("\n7: the payload, described and not decoded");

{
  const result = analyzeConfluentWire(b64(JSON_SCHEMA));
  check("a { payload is recognised as JSON Schema framing", has(result, "CW_PAYLOAD_LOOKS_LIKE_JSON"));
  check(
    "and the text is shown as the bytes it already is",
    (result.formatted ?? "").includes('{"a":1}'),
    result.formatted,
  );
  check(
    "and it is labelled as unchanged bytes rather than a decode",
    (result.formatted ?? "").includes("unchanged"),
  );
}

{
  const result = analyzeConfluentWire(b64(PROTO_FIRST));
  check(
    "a 0x00 first payload byte is called ambiguous rather than decided",
    has(result, "CW_PAYLOAD_STARTS_ZERO"),
  );
  check(
    "and the Avro reading of that byte is named too",
    (finding(result, "CW_PAYLOAD_STARTS_ZERO")?.detail ?? "").includes("Avro"),
  );
}

{
  // An Avro payload must never be rendered as text. The hex dump's ASCII gutter
  // is the one exception and is deliberate: it is what a hex dump is, and it is
  // where a string field becomes visible. Everything before the dump has to be
  // free of it, which is what this asserts.
  const result = analyzeConfluentWire(b64(AVRO));
  const beforeDump = (result.formatted ?? "").split("Hex dump")[0];
  check(
    "an Avro payload is never rendered as text outside the hex dump",
    !beforeDump.includes("Ada"),
    beforeDump,
  );
  check(
    "and no payload-as-text block is offered for it",
    !(result.formatted ?? "").includes("Payload as UTF-8 text"),
  );
  check(
    "and the ASCII gutter of the dump still shows it",
    (result.formatted ?? "").includes("Ada"),
  );
}

// --- 8. every hostile input returns a verdict --------------------------------

console.log("\n8: hostile input still gets an answer");

const hostile: Array<[string, string]> = [
  ["empty", ""],
  ["whitespace only", "   \n\t  "],
  ["one hex digit", "0"],
  ["a bare 0x", "0x"],
  ["odd hex digits", "00000004d"],
  ["odd hex digits, marked", "0x00 0x00 0x0"],
  ["one byte", "00"],
  ["four bytes", "00000004"],
  ["four bytes, base64", b64([0, 0, 0, 4])],
  ["five zero bytes", "0000000000"],
  ["not an alphabet at all", "!!! ??? ***"],
  ["invalid base64 length", "AAAAA"],
  ["padding in the middle", "AAAA=AAAA"],
  ["only padding", "===="],
  ["a JSON object as text", '{"id": 7}'],
  ["a JSON array as text", "[1, 2, 3"],
  ["a log line with a prompt", "value: AAAAAAEK"],
  ["a Java exception message", "org.apache.kafka.common.errors.SerializationException: Unknown magic byte!"],
  ["a truncated base64 copy", b64(AVRO).slice(0, 5)],
  ["a decimal array with an out-of-range byte", "[0, 0, 0, 4, 999]"],
  ["a decimal array of one value", "[0]"],
  ["unicode", "payload: äöü 中文"],
  ["a very long run of A", "A".repeat(4096)],
  ["a lone minus sign", "-"],
  ["nul characters", "\u0000\u0000\u0000\u0000\u0000"],
  ["a full base64 alphabet sweep", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"],
];

for (const [label, input] of hostile) {
  try {
    const result = analyzeConfluentWire(input);
    const usable =
      !!result.verdict &&
      typeof result.verdict.ok === "boolean" &&
      typeof result.verdict.title === "string" &&
      result.verdict.title !== "" &&
      typeof result.verdict.detail === "string" &&
      result.verdict.detail !== "";
    check(`verdict  ${label}`, usable, `verdict was ${JSON.stringify(result.verdict)}`);
  } catch (err) {
    check(
      `verdict  ${label}`,
      false,
      `threw ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`,
    );
  }
}

{
  // A truncated buffer is the commonest hostile input, so every prefix of a
  // real payload has to produce an answer rather than a stack trace.
  let ok = true;
  for (let length = 0; length <= PROTO_NESTED.length; length++) {
    const prefix = PROTO_NESTED.slice(0, length);
    try {
      const result = analyzeConfluentWire(hexOf(prefix));
      if (typeof result.verdict.ok !== "boolean") ok = false;
    } catch {
      ok = false;
    }
  }
  check("every prefix of a real payload returns a verdict", ok);
}

{
  // Fuzz: random junk must never throw and never claim to be wire format
  // unless the first byte really is 0x00.
  let seed = 20260727;
  const random = () => {
    // xorshift, so the run is deterministic and a failure is reproducible.
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return Math.abs(seed) / 2 ** 31;
  };
  const alphabet = "0123456789abcdefABCDEFghijklmnopGHIJKLMNOP+/=:- \n{}[],\"'!é";
  let threw = 0;
  let lied = 0;

  for (let i = 0; i < 4000; i++) {
    let input = "";
    const length = Math.floor(random() * 40);
    for (let j = 0; j < length; j++) {
      input += alphabet[Math.floor(random() * alphabet.length)];
    }
    try {
      const result = analyzeConfluentWire(input);
      if (typeof result.verdict.ok !== "boolean") threw++;
      if (result.verdict.ok) {
        const parsed = parseBytes(input);
        if (!parsed.ok || parsed.bytes[0] !== 0x00) lied++;
      }
    } catch {
      threw++;
    }
  }

  equal("4000 random inputs, none without a verdict", threw, 0);
  equal("4000 random inputs, none passed without a 0x00 magic byte", lied, 0);
}

// --- result ------------------------------------------------------------------

console.log("");
if (failures.length === 0) {
  console.log(`${pass}/${pass} confluent wire checks passed`);
} else {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`\n${pass} passed, ${failures.length} FAILED`);
  process.exitCode = 1;
}
