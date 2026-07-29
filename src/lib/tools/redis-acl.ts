// Redis ACL rules.
//
// An ACL is a list of rules applied STRICTLY LEFT TO RIGHT, and that ordering
// is the whole difficulty. `+@all -@dangerous` and `-@dangerous +@all` are not
// the same user: the second grants everything, because `+@all` came last and
// overwrote the subtraction. Nothing in Redis warns about this, and `ACL GETUSER`
// shows the resulting permissions rather than the mistake, so a rule set that
// reads as restrictive can be fully privileged.
//
// The other trap is that key patterns, channel patterns and command permissions
// are three independent axes. A user with `+@all` and no `~` pattern can run
// every command and touch no keys, which produces a NOPERM error that names the
// key rather than the command and reads like the wrong thing is wrong.

export type AclRuleKind =
  | "enabled"
  | "password"
  | "keys"
  | "channels"
  | "commands"
  | "selector"
  | "reset"
  | "other";

export interface AclRule {
  raw: string;
  kind: AclRuleKind;
  /** True when this rule grants, false when it revokes, undefined when neither. */
  grants?: boolean;
  detail: string;
  index: number;
}

export interface AclUser {
  username?: string;
  rules: AclRule[];
  /** Resolved state after applying every rule in order. */
  enabled: boolean;
  nopass: boolean;
  passwordCount: number;
  keyPatterns: string[];
  channelPatterns: string[];
  /** Command grants and revocations in order, as written. */
  commandRules: string[];
  allCommands: boolean;
  errors: string[];
}

/**
 * The ACL categories Redis ships.
 *
 * Transcribed rather than guessed. A category this tool does not know is
 * reported as unrecognised instead of being silently accepted, because a typo
 * in a category name is a rule that does nothing and Redis rejects it at
 * ACL SETUSER time with an error most people never see in a config file.
 */
export const ACL_CATEGORIES: Record<string, string> = {
  keyspace: "Commands that operate on the keyspace as a whole, including KEYS, SCAN, DEL, EXPIRE and FLUSHDB",
  read: "Any command that reads a key's value",
  write: "Any command that writes a key's value",
  set: "Set commands",
  sortedset: "Sorted set commands",
  list: "List commands",
  hash: "Hash commands",
  string: "String commands",
  bitmap: "Bitmap commands",
  hyperloglog: "HyperLogLog commands",
  geo: "Geospatial commands",
  stream: "Stream commands",
  pubsub: "Pub/sub commands",
  admin: "Administrative commands, including CONFIG, SHUTDOWN, REPLICAOF, DEBUG and MODULE",
  fast: "Commands that are O(1) or close to it",
  slow: "Everything not in @fast. Note this includes many ordinary commands",
  blocking: "Commands that may block the client, such as BLPOP",
  dangerous: "Commands that can damage the instance or leak information: FLUSHALL, KEYS, CONFIG, SHUTDOWN, DEBUG and others",
  connection: "Connection handling: AUTH, HELLO, PING, SELECT, RESET",
  transaction: "MULTI, EXEC, DISCARD, WATCH",
  scripting: "EVAL, EVALSHA, FUNCTION and related",
};

const RESET_RULES = new Set(["reset", "resetpass", "resetkeys", "resetchannels", "clearselectors"]);

/** Parse one whitespace-separated ACL rule string. */
export function parseAclRules(input: string): AclUser {
  const errors: string[] = [];
  const rules: AclRule[] = [];

  const tokens = input.trim().split(/\s+/).filter((t) => t !== "");
  let username: string | undefined;
  let start = 0;

  // Accept a full `user <name> <rules...>` line as well as bare rules, since
  // both are what people have in front of them.
  if (tokens[0]?.toLowerCase() === "user" && tokens.length > 1) {
    username = tokens[1];
    start = 2;
  } else if (tokens[0]?.toLowerCase() === "acl" && tokens[1]?.toLowerCase() === "setuser") {
    username = tokens[2];
    start = 3;
  }

  const state: AclUser = {
    username,
    rules,
    enabled: false,
    nopass: false,
    passwordCount: 0,
    keyPatterns: [],
    channelPatterns: [],
    commandRules: [],
    allCommands: false,
    errors,
  };

  for (let i = start; i < tokens.length; i += 1) {
    const raw = tokens[i];
    const lower = raw.toLowerCase();
    const at = rules.length;

    if (lower === "on" || lower === "off") {
      state.enabled = lower === "on";
      rules.push({
        raw,
        kind: "enabled",
        grants: lower === "on",
        detail: lower === "on" ? "The user can authenticate." : "The user exists but cannot log in.",
        index: at,
      });
      continue;
    }
    if (lower === "nopass") {
      state.nopass = true;
      state.passwordCount = 0;
      rules.push({
        raw,
        kind: "password",
        grants: true,
        detail: "Any password is accepted, including none. This is not the same as being disabled.",
        index: at,
      });
      continue;
    }
    if (RESET_RULES.has(lower)) {
      if (lower === "reset") {
        state.enabled = false;
        state.nopass = false;
        state.passwordCount = 0;
        state.keyPatterns = [];
        state.channelPatterns = [];
        state.commandRules = [];
        state.allCommands = false;
      }
      if (lower === "resetpass") {
        state.passwordCount = 0;
        state.nopass = false;
      }
      if (lower === "resetkeys") state.keyPatterns = [];
      if (lower === "resetchannels") state.channelPatterns = [];
      rules.push({
        raw,
        kind: "reset",
        detail:
          lower === "reset"
            ? "Discards every rule set so far and returns the user to the default deny-everything state."
            : `Discards everything ${lower.slice(5)} related set so far.`,
        index: at,
      });
      continue;
    }
    if (raw.startsWith(">") || raw.startsWith("#")) {
      state.passwordCount += 1;
      state.nopass = false;
      rules.push({
        raw: raw.startsWith(">") ? ">..." : raw,
        kind: "password",
        grants: true,
        detail: raw.startsWith(">")
          ? "Adds a password, given in clear text. It will be stored hashed, but it is in clear text here and in any log or shell history that captured this line."
          : "Adds a password by its SHA-256 hash, which keeps the clear text out of the config file.",
        index: at,
      });
      continue;
    }
    if (raw.startsWith("<") || raw.startsWith("!")) {
      state.passwordCount = Math.max(0, state.passwordCount - 1);
      rules.push({ raw, kind: "password", grants: false, detail: "Removes a password.", index: at });
      continue;
    }
    if (lower === "allkeys" || raw === "~*") {
      state.keyPatterns = ["*"];
      rules.push({ raw, kind: "keys", grants: true, detail: "Full access to every key.", index: at });
      continue;
    }
    if (lower === "allchannels" || raw === "&*") {
      state.channelPatterns = ["*"];
      rules.push({ raw, kind: "channels", grants: true, detail: "Full access to every pub/sub channel.", index: at });
      continue;
    }
    if (raw.startsWith("~") || raw.startsWith("%")) {
      let pattern = raw;
      let mode = "read and write";
      const m = /^%(R|W|RW)~(.*)$/i.exec(raw);
      if (m !== null) {
        mode = m[1].toUpperCase() === "R" ? "read only" : m[1].toUpperCase() === "W" ? "write only" : "read and write";
        pattern = m[2];
      } else if (raw.startsWith("%")) {
        errors.push(`${raw} is not a valid key permission. Use %R~, %W~ or %RW~ followed by a pattern.`);
        continue;
      } else {
        pattern = raw.slice(1);
      }
      state.keyPatterns.push(pattern);
      rules.push({
        raw,
        kind: "keys",
        grants: true,
        detail: `Grants ${mode} access to keys matching ${pattern || "(empty pattern, which matches nothing)"}.`,
        index: at,
      });
      continue;
    }
    if (raw.startsWith("&")) {
      state.channelPatterns.push(raw.slice(1));
      rules.push({
        raw,
        kind: "channels",
        grants: true,
        detail: `Grants access to pub/sub channels matching ${raw.slice(1)}.`,
        index: at,
      });
      continue;
    }
    if (lower === "allcommands" || lower === "+@all") {
      state.allCommands = true;
      state.commandRules.push("+@all");
      rules.push({
        raw,
        kind: "commands",
        grants: true,
        detail: "Grants every command, including ones added by a future Redis version.",
        index: at,
      });
      continue;
    }
    if (lower === "nocommands" || lower === "-@all") {
      state.allCommands = false;
      state.commandRules.push("-@all");
      rules.push({ raw, kind: "commands", grants: false, detail: "Revokes every command.", index: at });
      continue;
    }
    if (raw.startsWith("+") || raw.startsWith("-")) {
      const grants = raw.startsWith("+");
      const body = raw.slice(1);
      state.commandRules.push(raw);
      if (body.startsWith("@")) {
        const category = body.slice(1).toLowerCase();
        if (ACL_CATEGORIES[category] === undefined) {
          errors.push(`@${category} is not a Redis ACL category. ACL SETUSER rejects the whole rule set on an unknown category.`);
        }
        rules.push({
          raw,
          kind: "commands",
          grants,
          detail: `${grants ? "Grants" : "Revokes"} the @${category} category. ${ACL_CATEGORIES[category] ?? "Unrecognised category."}`,
          index: at,
        });
        continue;
      }
      rules.push({
        raw,
        kind: "commands",
        grants,
        detail: `${grants ? "Grants" : "Revokes"} ${body.includes("|") ? `the ${body} subcommand` : `the ${body.toUpperCase()} command`}.`,
        index: at,
      });
      continue;
    }
    if (raw.startsWith("(")) {
      rules.push({
        raw,
        kind: "selector",
        detail:
          "A selector, added in Redis 7.0. It grants an additional independent set of permissions that apply only together, which is how you express read access to one key space and write access to another.",
        index: at,
      });
      continue;
    }
    if (lower === "sanitize-payload" || lower === "skip-sanitize-payload") {
      rules.push({ raw, kind: "other", detail: "Controls deep sanitisation of RESTORE payloads.", index: at });
      continue;
    }
    errors.push(`"${raw}" is not a rule Redis recognises.`);
  }

  return state;
}

export interface AclFinding {
  id: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  detail: string;
  fix: string;
}

/** The problems worth reporting about a rule set. */
export function auditAcl(user: AclUser, source: string): AclFinding[] {
  const findings: AclFinding[] = [];

  // Order sensitivity: a grant that undoes an earlier revocation.
  const commandOrder = user.commandRules;
  const lastAll = commandOrder.lastIndexOf("+@all");
  if (lastAll > 0) {
    const revokedBefore = commandOrder.slice(0, lastAll).filter((r) => r.startsWith("-"));
    if (revokedBefore.length > 0) {
      findings.push({
        id: "ACL-ORDER",
        severity: "critical",
        title: "+@all comes after a revocation, so the revocation does nothing",
        detail: `Rules are applied left to right. ${revokedBefore.join(", ")} appears before +@all, so it is overwritten and this user has every command. ACL GETUSER will show the final permissions rather than this mistake.`,
        fix: "Put +@all first and subtract afterwards: +@all -@dangerous, never -@dangerous +@all.",
      });
    }
  }

  if (user.nopass && user.enabled) {
    findings.push({
      id: "ACL-NOPASS",
      severity: "critical",
      title: "nopass means any password is accepted",
      detail:
        "This user authenticates with anything at all, including an empty string. It is not the same as having no access; it is unrestricted access for anyone who can reach the port.",
      fix: "Set a password with >password or #hash, or disable the user with off.",
    });
  }

  if (user.enabled && user.passwordCount === 0 && !user.nopass) {
    findings.push({
      id: "ACL-NOAUTH",
      severity: "high",
      title: "The user is enabled but has no password",
      detail:
        "An enabled user with no password and without nopass cannot authenticate at all, so every AUTH attempt fails. This is usually an incomplete rule set rather than an intentional lockout.",
      fix: "Add >password, or #hash for a config file, or remove the user.",
    });
  }

  if (source.includes(">")) {
    findings.push({
      id: "ACL-CLEARTEXT",
      severity: "high",
      title: "A password is written in clear text",
      detail:
        "The > form puts the password in the config file, in shell history if it was typed, and in any log that captured the command. Redis stores it hashed, but everything upstream of Redis saw it.",
      fix: "Use #<sha256hex> instead. ACL GETUSER shows the hash of an existing password, so you can convert without knowing the clear text.",
    });
  }

  const allKeys = user.keyPatterns.includes("*");
  if (allKeys && user.allCommands && user.enabled) {
    findings.push({
      id: "ACL-SUPERUSER",
      severity: "high",
      title: "This is a superuser",
      detail:
        "Every command on every key. If this is not the default administrative account, it defeats the purpose of defining an ACL at all.",
      fix: "Grant the categories the application actually uses. +@read +@write +@keyspace covers most application users, and ACL LOG shows what a user was denied so you can widen it from evidence.",
    });
  }

  if (user.enabled && user.keyPatterns.length === 0 && user.commandRules.length > 0) {
    findings.push({
      id: "ACL-NOKEYS",
      severity: "high",
      title: "Commands are granted but no key pattern is",
      detail:
        "Key access and command access are independent. A user with commands and no ~ pattern can run those commands and touch no keys, and the resulting NOPERM error names the key rather than the command, which sends people looking in the wrong place.",
      fix: "Add a key pattern such as ~app:* , or allkeys if the user genuinely needs everything.",
    });
  }

  if (user.channelPatterns.length === 0 && user.commandRules.some((r) => r.includes("pubsub"))) {
    findings.push({
      id: "ACL-NOCHANNELS",
      severity: "medium",
      title: "Pub/sub commands are granted but no channel pattern is",
      detail:
        "Since Redis 7.0 the default for acl-pubsub-default is resetchannels, so a new user has no channels unless one is granted. On 6.x the default was allchannels, which is why this breaks on upgrade.",
      fix: "Add &channel-pattern, or allchannels.",
    });
  }

  if (user.keyPatterns.some((p) => p === "")) {
    findings.push({
      id: "ACL-EMPTY-PATTERN",
      severity: "medium",
      title: "An empty key pattern matches nothing",
      detail: "A bare ~ with no pattern after it grants access to no keys, silently.",
      fix: "Write the pattern, for example ~cache:*.",
    });
  }

  return findings;
}
