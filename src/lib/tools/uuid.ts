// UUID generation, v4 and v7.
//
// v7 is the reason this page is worth having. It is the version people
// increasingly want and the one most generators still do not offer: the first
// 48 bits are a millisecond timestamp, so v7 values sort chronologically. That
// matters because a v4 primary key is random, and random inserts into a B-tree
// index scatter writes across the whole tree instead of appending to the end of
// it. Swapping v4 for v7 is a routine fix for write amplification on a busy
// table, and it is hard to try if nothing will generate one for you.

export type UuidVersion = "v4" | "v7" | "nil";
export type UuidFormat = "standard" | "uppercase" | "compact" | "braces" | "urn";

export interface UuidSpec {
  version: UuidVersion;
  count: number;
  format: UuidFormat;
}

export const DEFAULT_UUID_SPEC: UuidSpec = {
  version: "v4",
  count: 5,
  format: "standard",
};

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** 16 bytes to canonical 8-4-4-4-12. */
const canonical = (bytes: Uint8Array): string => {
  const s = hex(bytes);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};

const randomBytes = (n: number): Uint8Array => {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
};

/**
 * RFC 9562 version 4: 122 random bits, with the version and variant fields
 * overwritten. crypto.randomUUID does exactly this, and is used when present
 * so the output comes from the platform rather than from us.
 */
const uuidV4 = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return canonical(bytes);
};

/**
 * RFC 9562 version 7. Layout: 48 bits of Unix time in milliseconds, 4 bits of
 * version, 12 random, 2 bits of variant, 62 random.
 *
 * No platform provides this yet, so it is built by hand. The counter field that
 * guarantees ordering *within* a single millisecond is deliberately left as
 * random bits: getting it right needs state across calls, and the note on the
 * page says so rather than implying a stronger guarantee than this has.
 */
const uuidV7 = (): string => {
  const bytes = randomBytes(16);
  const ms = Date.now();

  bytes[0] = Math.floor(ms / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(ms / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(ms / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(ms / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(ms / 2 ** 8) & 0xff;
  bytes[5] = ms & 0xff;

  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return canonical(bytes);
};

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

const applyFormat = (uuid: string, format: UuidFormat): string => {
  switch (format) {
    case "uppercase":
      return uuid.toUpperCase();
    case "compact":
      return uuid.replace(/-/g, "");
    case "braces":
      return `{${uuid}}`;
    case "urn":
      return `urn:uuid:${uuid}`;
    default:
      return uuid;
  }
};

export const generateUuids = (spec: UuidSpec): string[] => {
  const count = Math.min(Math.max(spec.count, 1), 500);
  const make =
    spec.version === "v7" ? uuidV7 : spec.version === "nil" ? () => NIL_UUID : uuidV4;

  return Array.from({ length: count }, () => applyFormat(make(), spec.format));
};

/** The embedded timestamp, so a v7 value can be read rather than trusted. */
export const uuidAnnotation = (value: string, spec: UuidSpec): string | null => {
  if (spec.version !== "v7") return null;

  const digits = value.replace(/[^0-9a-f]/gi, "").toLowerCase();
  if (digits.length < 12) return null;

  const ms = parseInt(digits.slice(0, 12), 16);
  if (!Number.isFinite(ms)) return null;

  return new Date(ms).toISOString().replace("T", " ").replace(".000Z", "Z");
};

export const uuidNotes = (spec: UuidSpec): string[] => {
  const notes: string[] = [];

  if (spec.version === "v4") {
    notes.push(
      "Version 4 is 122 random bits from the operating system's CSPRNG, via crypto.randomUUID where the browser has it. Collisions are not a practical concern: you would need to generate about a billion a second for 85 years to reach a 50% chance of one.",
    );
    notes.push(
      "As a database primary key, v4 has a real cost. Random values insert all over a B-tree index instead of appending at the end, which fragments pages and slows writes as the table grows. If that is what these are for, look at v7.",
    );
  }

  if (spec.version === "v7") {
    notes.push(
      "Version 7 puts a 48-bit millisecond timestamp first, so sorting the strings sorts them by creation time and inserts land at the end of the index. This is the version to reach for when a UUID is a primary key.",
    );
    notes.push(
      "The timestamp is readable by anyone holding the value, shown beside each one above. Do not use v7 where the creation time is itself sensitive, or where an ordered id lets someone count how many you have issued.",
    );
    notes.push(
      "Values generated inside the same millisecond are ordered by random bits rather than by a counter, so their relative order is arbitrary. Across milliseconds the ordering is exact. A server-side library that keeps a counter is stricter than this page can be.",
    );
  }

  if (spec.version === "nil") {
    notes.push(
      "The nil UUID is all zeros and is a valid, reserved value. It is useful as an explicit 'no id' sentinel, and worth avoiding as a default, because a nil that arrives by accident looks exactly like one that arrives on purpose.",
    );
  }

  if (spec.format === "compact") {
    notes.push(
      "Without hyphens this is 32 hex characters. Postgres accepts it into a uuid column and returns the canonical form; some other parsers reject it outright.",
    );
  }

  notes.push(
    "Generated in this tab with crypto.getRandomValues. Nothing was requested from a server, so these values have never existed anywhere else.",
  );

  return notes;
};
