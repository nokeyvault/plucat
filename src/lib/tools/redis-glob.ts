// Redis glob matching, as used by KEYS, SCAN MATCH, PSUBSCRIBE and ACL key
// patterns.
//
// This is a direct port of `stringmatchlen_impl` from Redis's util.c, not a
// wrapper around minimatch or a regex translation. That choice is the whole
// point of the page: Redis implements its OWN matcher, and the differences
// from shell glob are exactly what people get caught by.
//
//   - **No `**`.** Redis collapses consecutive stars into one. `a**b` is `a*b`.
//     There is no "match across separators" concept because Redis keys have no
//     separators; `:` is a convention, not syntax.
//   - **No brace expansion.** `{a,b}` matches those five literal characters.
//     Braces mean hash tags in cluster mode, which is an unrelated mechanism.
//   - **`[` never fails.** An unterminated class is not an error; Redis walks
//     off the end and treats it as a class that ran to the end of the pattern.
//   - **Ranges auto-swap.** `[z-a]` is silently treated as `[a-z]`.
//   - **`\` escapes the next character anywhere**, including inside a class.
//
// Matching is on BYTES, matching Redis, which compares `char` values. For an
// ASCII pattern and key that is the same as comparing characters; for anything
// else it is not, and `?` in Redis matches one BYTE rather than one character,
// so `?` does not match `é`. That surprises people and is worth showing.
//
// The `skipLongerMatches` flag is carried over from the C. It is not an
// optimisation detail that can be dropped: without it a pattern like
// `a*a*a*a*b` against a long run of `a` takes exponential time, which on a page
// where a stranger types the pattern is a hang rather than a slow answer.

const encoder = new TextEncoder();

interface MatchState {
  skipLongerMatches: boolean;
  /** Guards against a pathological pattern hanging the page regardless. */
  steps: number;
}

/** Raised when a pattern is so pathological that it hit the step ceiling. */
export const MATCH_STEP_LIMIT = 2_000_000;

function impl(
  pattern: Uint8Array,
  p: number,
  string: Uint8Array,
  s: number,
  state: MatchState,
  nesting: number,
): boolean {
  while (p < pattern.length && s < string.length) {
    state.steps += 1;
    if (state.steps > MATCH_STEP_LIMIT) throw new RangeError("step limit");

    switch (pattern[p]) {
      case 0x2a: {
        // '*'  Collapse a run of stars, which is why ** is not special.
        while (p + 1 < pattern.length && pattern[p + 1] === 0x2a) p += 1;
        if (pattern.length - p === 1) return true; // trailing star matches the rest
        while (s < string.length) {
          if (impl(pattern, p + 1, string, s, state, nesting + 1)) return true;
          if (state.skipLongerMatches) return false;
          s += 1;
        }
        state.skipLongerMatches = true;
        return false;
      }
      case 0x3f: // '?'  one BYTE, not one character
        s += 1;
        break;
      case 0x5b: {
        // '['
        p += 1;
        const negate = pattern[p] === 0x5e; // '^'
        if (negate) p += 1;
        let match = false;
        for (;;) {
          // Branch order is taken from the C verbatim, including the fact that
          // the end-of-pattern check comes BEFORE the `]` check. In C the `]`
          // comparison reads one past the buffer when the pattern has run out;
          // ordering it this way means nothing here depends on what an
          // out-of-range index compares equal to.
          if (pattern.length - p >= 2 && pattern[p] === 0x5c) {
            p += 1;
            if (pattern[p] === string[s]) match = true;
          } else if (p >= pattern.length) {
            // Unterminated class. Redis steps back one and stops, which makes
            // the trailing `p += 1` below land exactly past the end, so the
            // pattern counts as fully consumed and the match can still succeed.
            p -= 1;
            break;
          } else if (pattern[p] === 0x5d) {
            break; // ']'
          } else if (pattern.length - p >= 3 && pattern[p + 1] === 0x2d) {
            let start = pattern[p];
            let end = pattern[p + 2];
            if (start > end) {
              const t = start;
              start = end;
              end = t;
            }
            p += 2;
            const c = string[s];
            if (c >= start && c <= end) match = true;
          } else if (pattern[p] === string[s]) {
            match = true;
          }
          p += 1;
        }
        if (negate) match = !match;
        if (!match) return false;
        s += 1;
        break;
      }
      case 0x5c: // '\'  escape, then fall through to the literal compare
        if (pattern.length - p >= 2) p += 1;
      // falls through
      default:
        if (pattern[p] !== string[s]) return false;
        s += 1;
        break;
    }
    p += 1;
    if (s === string.length) {
      // Any remaining stars can match the empty rest.
      while (p < pattern.length && pattern[p] === 0x2a) p += 1;
      break;
    }
  }
  return p === pattern.length && s === string.length;
}

export interface GlobResult {
  matched: boolean;
  /** Set when the pattern was too pathological to finish. */
  aborted?: boolean;
}

/** Does `pattern` match `key`, by Redis's rules? */
export function redisGlob(pattern: string, key: string): GlobResult {
  const p = encoder.encode(pattern);
  const k = encoder.encode(key);
  const state: MatchState = { skipLongerMatches: false, steps: 0 };
  try {
    return { matched: impl(p, 0, k, 0, state, 0) };
  } catch {
    return { matched: false, aborted: true };
  }
}

export interface PatternNote {
  title: string;
  detail: string;
}

/**
 * The things about a pattern that differ from what people expect.
 *
 * Reported as notes rather than errors, because none of them make the pattern
 * invalid. They make it match something other than the author intended, which
 * no error message would ever surface.
 */
export function explainPattern(pattern: string): PatternNote[] {
  const notes: PatternNote[] = [];

  if (pattern.includes("**")) {
    notes.push({
      title: "`**` is not special here",
      detail:
        "Redis collapses consecutive stars, so `**` behaves exactly like a single `*`. There is no recursive-descent star, because Redis keys have no path separators: the `:` in `user:1:name` is a naming convention, not syntax the matcher knows about.",
    });
  }
  if (/\{[^}]*,[^}]*\}/.test(pattern)) {
    notes.push({
      title: "Braces are not alternation",
      detail:
        "`{a,b}` matches those literal characters, not `a` or `b`. Redis has no brace expansion. In cluster mode braces mean a hash tag, which decides the slot and is unrelated to matching.",
    });
  }
  const open = (pattern.match(/(?<!\\)\[/g) ?? []).length;
  const close = (pattern.match(/(?<!\\)\]/g) ?? []).length;
  if (open > close) {
    notes.push({
      title: "Unterminated `[` is not an error",
      detail:
        "Redis does not reject this. The class runs to the end of the pattern and matching continues, so the pattern silently means something other than it looks like.",
    });
  }
  const range = /\[(?:\^)?([^\]])-([^\]])/.exec(pattern);
  if (range !== null && range[1] > range[2]) {
    notes.push({
      title: `Reversed range \`${range[1]}-${range[2]}\` is swapped, not rejected`,
      detail: `Redis silently treats it as \`${range[2]}-${range[1]}\`, so this matches the range you probably did not intend to write.`,
    });
  }
  if (/[^\x00-\x7f]/.test(pattern)) {
    notes.push({
      title: "This pattern contains non-ASCII characters",
      detail:
        "Redis matches bytes, not characters. `?` matches one byte, so it will not match a multi-byte character, and a range like `[à-ÿ]` compares the first byte of each. Anything relying on that is fragile.",
    });
  }
  if (pattern === "*") {
    notes.push({
      title: "`*` with KEYS scans the entire keyspace",
      detail:
        "KEYS is O(N) over every key and blocks the server for the whole scan, which on a large instance is a visible outage. Use SCAN with MATCH, which returns a cursor and does bounded work per call.",
    });
  }
  return notes;
}
