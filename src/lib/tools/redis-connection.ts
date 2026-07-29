// Redis connection URLs and stream IDs.
//
// Two small parsers that share a page shape, kept together because neither is
// big enough to earn a file and both are "paste the string, get the parts".
//
// The URL scheme is IANA-registered and the shape is
// `redis://[[user][:password]@]host[:port][/db]`, with `rediss://` for TLS and
// `unix://` for a socket. The parts that catch people:
//
//   - **The path is the DATABASE NUMBER**, not a path. `/0` is db 0. A trailing
//     slash with nothing after it means db 0 as well, and a non-numeric path is
//     an error rather than something to ignore.
//   - **The password can be in the userinfo with an empty username**, which is
//     the `redis://:secret@host` form, and it is percent-encoded. A password
//     containing `@` or `/` that was not encoded produces a URL that parses
//     into something else entirely rather than failing.
//   - **`rediss` with two s is TLS.** A single `s` typo silently gives you a
//     plaintext connection, which is a security bug that no error reports.

export interface RedisUrlParts {
  scheme: string;
  tls: boolean;
  host: string;
  port: number;
  db: number;
  username?: string;
  password?: string;
  /** True when the password was carried in the userinfo section. */
  passwordInUrl: boolean;
  socketPath?: string;
  params: Array<[string, string]>;
}

export interface RedisUrlResult {
  parts?: RedisUrlParts;
  error?: string;
  warnings: string[];
}

const DEFAULT_PORT = 6379;

export function parseRedisUrl(input: string): RedisUrlResult {
  const text = input.trim();
  const warnings: string[] = [];
  if (text === "") return { error: "Enter a connection URL.", warnings };

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(text);
  if (schemeMatch === null) {
    return {
      error: "No scheme. A Redis URL starts with redis://, rediss:// or unix://.",
      warnings,
    };
  }
  const scheme = schemeMatch[1].toLowerCase();
  if (!["redis", "rediss", "unix"].includes(scheme)) {
    return {
      error: `"${scheme}" is not a Redis scheme. Use redis, rediss for TLS, or unix for a socket.`,
      warnings,
    };
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: "That is not a parseable URL.", warnings };
  }

  const params: Array<[string, string]> = [...url.searchParams.entries()];

  if (scheme === "unix") {
    const dbParam = url.searchParams.get("db");
    return {
      parts: {
        scheme,
        tls: false,
        host: "",
        port: 0,
        db: dbParam === null ? 0 : Number(dbParam),
        socketPath: url.pathname,
        password: url.password === "" ? undefined : decodeURIComponent(url.password),
        username: url.username === "" ? undefined : decodeURIComponent(url.username),
        passwordInUrl: url.password !== "",
        params,
      },
      warnings,
    };
  }

  // The path is a database number and nothing else.
  const path = url.pathname.replace(/^\//, "");
  let db = 0;
  if (path !== "") {
    if (!/^\d+$/.test(path)) {
      return {
        error: `The path is the database number, and "${path}" is not a number. A Redis URL has no path component beyond the db index.`,
        warnings,
      };
    }
    db = Number(path);
    if (db > 15) {
      warnings.push(
        `Database ${db} is above the default limit. Redis ships with 16 databases, 0 to 15, and a higher index needs the \`databases\` directive raised. Redis Cluster supports database 0 only.`,
      );
    }
  }

  const port = url.port === "" ? DEFAULT_PORT : Number(url.port);

  if (scheme === "redis") {
    warnings.push(
      "This is a plaintext connection. `rediss://` with two s is the TLS scheme, and a single s means the password below crosses the network in the clear.",
    );
  }
  if (url.password !== "") {
    warnings.push(
      "The password is in the URL. It will appear in shell history, process listings and any log that records the connection string. Prefer supplying it separately where the client allows it.",
    );
  }
  if (url.username !== "" && url.password === "") {
    warnings.push(
      "A username with no password. Redis 6 ACLs use both; a username alone authenticates nothing.",
    );
  }
  if (url.hostname === "") {
    return { error: "No host in the URL.", warnings };
  }

  return {
    parts: {
      scheme,
      tls: scheme === "rediss",
      host: url.hostname,
      port,
      db,
      username: url.username === "" ? undefined : decodeURIComponent(url.username),
      password: url.password === "" ? undefined : decodeURIComponent(url.password),
      passwordInUrl: url.password !== "",
      params,
    },
    warnings,
  };
}

// --- stream IDs -------------------------------------------------------------

export interface StreamId {
  ms: number;
  seq: number;
  /** The special forms, which are not IDs at all. */
  special?: "min" | "max" | "last" | "new" | "auto";
  /** True when the sequence was not written and Redis will fill it in. */
  seqImplied?: boolean;
  error?: string;
}

/**
 * Parse a stream ID.
 *
 * `ms-seq`, where ms is a Unix millisecond timestamp and seq disambiguates
 * entries written in the same millisecond. The special forms matter as much as
 * the numeric ones, because using the wrong one is the classic XREAD mistake:
 * `$` means "entries added after this call", `>` means "entries never delivered
 * to this consumer group", and `0` means "everything from the beginning".
 * Passing `0` where `>` was meant re-reads the entire pending list.
 */
export function parseStreamId(input: string, context: "start" | "end" = "start"): StreamId {
  const text = input.trim();
  if (text === "") return { ms: 0, seq: 0, error: "Enter an ID." };

  if (text === "-") return { ms: 0, seq: 0, special: "min" };
  if (text === "+") return { ms: Number.MAX_SAFE_INTEGER, seq: Number.MAX_SAFE_INTEGER, special: "max" };
  if (text === "$") return { ms: 0, seq: 0, special: "last" };
  if (text === ">") return { ms: 0, seq: 0, special: "new" };
  if (text === "*") return { ms: 0, seq: 0, special: "auto" };

  // Exclusive ranges, added in 6.2, are written with a leading (
  const exclusive = text.startsWith("(");
  const body = exclusive ? text.slice(1) : text;

  const parts = body.split("-");
  if (parts.length > 2) {
    return { ms: 0, seq: 0, error: `"${text}" has more than one dash. An ID is ms-seq.` };
  }
  if (!/^\d+$/.test(parts[0])) {
    return {
      ms: 0,
      seq: 0,
      error: `"${parts[0]}" is not a millisecond timestamp. An ID is ms-seq, or one of - + $ > *.`,
    };
  }
  const ms = Number(parts[0]);

  if (parts.length === 1) {
    // A bare ms means seq 0 at the start of a range and the maximum at the end.
    return {
      ms,
      seq: context === "end" ? Number.MAX_SAFE_INTEGER : 0,
      seqImplied: true,
    };
  }
  if (parts[1] === "*") return { ms, seq: 0, special: "auto" };
  if (!/^\d+$/.test(parts[1])) {
    return { ms, seq: 0, error: `"${parts[1]}" is not a sequence number.` };
  }
  return { ms, seq: Number(parts[1]) };
}

export const STREAM_SPECIALS: Record<string, string> = {
  min: "`-` is the smallest possible ID. In XRANGE it means start at the very first entry.",
  max: "`+` is the largest possible ID. In XRANGE it means run to the newest entry.",
  last: "`$` means the last ID currently in the stream, so XREAD returns only entries added AFTER this call. It is not valid for XREADGROUP, where `>` is the equivalent.",
  new: "`>` means entries never delivered to any consumer in this group. This is the one XREADGROUP normally wants: any other ID returns that consumer's PENDING entries instead, which is how a consumer ends up re-reading the same messages forever.",
  auto: "`*` asks the server to generate the ID from its own clock. This is what XADD normally takes, and it guarantees IDs increase.",
};
