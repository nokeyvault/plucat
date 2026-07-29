// Redis Cluster hash slots.
//
// HASH_SLOT = CRC16(key) & 16383, using the XMODEM variant of CRC16:
// polynomial 0x1021, initial value 0x0000, no reflection, no final XOR. Redis
// ships its own table-driven copy of this in crc16.c; the bitwise form below is
// the same function and is short enough to read.
//
// The rule people actually arrive looking for is the hash tag. If a key
// contains `{` followed later by `}` with at least one byte between them, ONLY
// that inner substring is hashed. That is how `{user1}:profile` and
// `{user1}:sessions` are guaranteed to land on the same node, which is what
// makes multi-key operations legal across them.
//
// Three details of that rule are where implementations go wrong, and all three
// are transcribed straight from Redis's own keyHashSlot():
//
//   1. It is the FIRST `{`, and then the FIRST `}` after it. Not the last, and
//      not balanced or nested in any way. `{a}{b}` hashes `a`.
//   2. An EMPTY tag does not count. `{}foo` hashes the whole key, because the
//      `}` is at s+1. This is the one that surprises people.
//   3. A `{` with no following `}` does not count either. `{foo` hashes whole.
//
// Keys are BYTES, not characters. A key with a multi-byte character in it must
// be hashed as UTF-8 or the slot is wrong, so everything here goes through
// TextEncoder rather than iterating a JavaScript string.

/** Redis Cluster is fixed at 16384 slots, 0 to 16383. */
export const SLOT_COUNT = 16384;

/**
 * CRC16/XMODEM over raw bytes.
 *
 * Kept bitwise rather than table-driven: the table is 256 entries of noise to
 * review, and this runs once per key on a page where the key count is measured
 * in hundreds.
 */
export function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc;
}

export interface HashTag {
  /** The substring that will actually be hashed. */
  hashed: string;
  /** True when a hash tag applied, so `hashed` is narrower than the key. */
  tagged: boolean;
  /** Byte offset of the opening brace, when one was used. */
  start?: number;
  /** Byte offset of the closing brace, when one was used. */
  end?: number;
  /**
   * Set when the key contains braces that did NOT form a usable tag, which is
   * almost always a bug in the caller's key design rather than an intention.
   */
  note?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Work out which part of a key gets hashed.
 *
 * Operates on bytes and returns byte offsets, because the brace search in
 * Redis is a byte scan. Decoding the slice back to a string for display is
 * safe here: braces are ASCII, so a slice between two of them can never split
 * a multi-byte sequence.
 */
export function hashTag(key: string): HashTag {
  const bytes = encoder.encode(key);
  const OPEN = 0x7b; // {
  const CLOSE = 0x7d; // }

  let start = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === OPEN) {
      start = i;
      break;
    }
  }
  if (start === -1) return { hashed: key, tagged: false };

  let end = -1;
  for (let i = start + 1; i < bytes.length; i += 1) {
    if (bytes[i] === CLOSE) {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return {
      hashed: key,
      tagged: false,
      note: "There is a { with no } after it, so the whole key is hashed.",
    };
  }
  if (end === start + 1) {
    return {
      hashed: key,
      tagged: false,
      note: "The braces are empty, so the whole key is hashed. {} is not a tag.",
    };
  }

  return {
    hashed: decoder.decode(bytes.slice(start + 1, end)),
    tagged: true,
    start,
    end,
  };
}

export interface SlotResult {
  key: string;
  /** The slot Redis will actually use, 0 to 16383. */
  slot: number;
  /** The slot the key would have had with no hash tag, for comparison. */
  rawSlot: number;
  tag: HashTag;
}

/** Which slot a key lands in, and which it would have without its tag. */
export function hashSlot(key: string): SlotResult {
  const tag = hashTag(key);
  return {
    key,
    slot: crc16(encoder.encode(tag.hashed)) & (SLOT_COUNT - 1),
    rawSlot: crc16(encoder.encode(key)) & (SLOT_COUNT - 1),
    tag,
  };
}

/**
 * Which node owns a slot, given an even split across N primaries.
 *
 * Deliberately the even split rather than a real topology: without talking to a
 * cluster there is no way to know the actual slot ranges, and this page cannot
 * talk to anything. Anyone who needs the truth has CLUSTER NODES output, which
 * the cluster nodes parser reads. Stated on the page rather than implied.
 */
export function evenSplitOwner(slot: number, primaries: number): number | null {
  if (!Number.isInteger(primaries) || primaries < 1) return null;
  const per = SLOT_COUNT / primaries;
  return Math.min(primaries - 1, Math.floor(slot / per));
}

/**
 * Whether a set of keys can be used in one multi-key command.
 *
 * Redis rejects a multi-key command whose keys span slots with CROSSSLOT, and
 * that is a slot check rather than a node check: two slots that happen to live
 * on the same node today still fail, because the answer must survive a
 * resharding. That distinction is the whole reason hash tags exist.
 */
export interface CrossSlotResult {
  ok: boolean;
  slots: SlotResult[];
  distinct: number[];
}

export function crossSlotCheck(keys: string[]): CrossSlotResult {
  const slots = keys.map(hashSlot);
  const distinct = [...new Set(slots.map((s) => s.slot))].sort((a, b) => a - b);
  return { ok: distinct.length <= 1, slots, distinct };
}
