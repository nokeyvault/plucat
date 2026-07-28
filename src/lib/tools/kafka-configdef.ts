// Reads the versioned Kafka ConfigDef dataset built by
// scripts/scrape-kafka-configdef.mjs from Kafka's own generated documentation.
//
// This module holds no data. Each page imports the one kind it needs
// (`src/data/kafka-configdef/producer.json`) and passes it in, the same shape
// `manifest-diff.ts` uses for its comparison function. That is what keeps a
// producer linter from shipping all 930 settings and every description.
//
// The question every caller is really asking is "what does this setting do in
// the version I run", and the answer is version-dependent for more settings
// than people expect: `acks` defaulted to 1 until 3.0 and to `all` after,
// `enable.idempotence` flipped in the same release, and `zookeeper.connect`
// stopped existing in 4.0.

// --- the stored shape -----------------------------------------------------

/** A field that changed over time: [version, value] pairs, each in force until
 *  the next. A field that never changed is stored as the bare value instead. */
export type ChangeList = Array<[string, string]>;
export type StoredField = string | ChangeList;

export interface StoredSetting {
  /** First version in the dataset that carries this setting. */
  since: string;
  /** Last version that carries it, or null if it is in the newest version. */
  until: string | null;
  /** Versions between `since` and `until` where it is absent. Almost always
   *  omitted. Present because a setting removed and reinstated cannot be
   *  described by a since/until pair, and guessing across the gap would make
   *  the deprecation checker wrong about the versions in between. */
  gaps?: string[];
  type?: StoredField;
  default?: StoredField;
  /** Kafka's own human reading of a duration or size default, as published
   *  from 2.6 onward: "7 days" for 604800000. Split off the default rather than
   *  left in it, because a config saying `604800000` must compare equal to the
   *  default, and because leaving it in made 110 settings look like they
   *  changed default in 2.6 when only the documentation did. */
  defaultReading?: StoredField;
  validValues?: StoredField;
  importance?: StoredField;
  /** Topic settings only: the broker setting that supplies the default. */
  serverDefault?: StoredField;
  /** Broker settings only: read-only, per-broker or cluster-wide. */
  updateMode?: StoredField;
  /**
   * The setting's own documentation says the setting itself is deprecated.
   *
   * `ConfigDef` has no deprecation flag, so this is read out of the prose by a
   * deliberately narrow pattern. The `sasl.oauthbearer.*` family is why: its
   * description says a JAAS *option* is deprecated, and the setting carrying
   * that sentence is the replacement. Fifteen settings would be flagged
   * backwards by a looser rule.
   */
  deprecated?: true;
  /** The version the documentation says it will be removed in, when it names
   *  one. Only read once `deprecated` is established, so a neighbouring
   *  sentence about something else is never attributed here. */
  removalAnnounced?: string;
}

export interface ConfigDefSet {
  meta: {
    kind: string;
    source: string;
    generatedBy: string;
    /** Every version in the dataset, in release order. */
    versions: string[];
  };
  settings: Record<string, StoredSetting>;
}

/**
 * Adopts an imported JSON dataset as a `ConfigDefSet`.
 *
 * A cast is needed rather than being avoidable: TypeScript infers the change
 * lists in the JSON as `string[][]`, which is not assignable to the
 * `[string, string][]` tuple the type wants, so every call site would otherwise
 * carry its own cast. The shape check is here so a truncated or wrong file
 * fails at the point it is loaded, naming the file, instead of surfacing later
 * as a setting that mysteriously has no default.
 */
export function asConfigDefSet(raw: unknown, label = "dataset"): ConfigDefSet {
  const set = raw as ConfigDefSet;
  if (!set || typeof set !== "object" || !set.meta || !set.settings) {
    throw new Error(`${label}: not a ConfigDef dataset`);
  }
  if (!Array.isArray(set.meta.versions) || set.meta.versions.length === 0) {
    throw new Error(`${label}: no versions`);
  }
  return set;
}

// --- the description half -------------------------------------------------

/**
 * A description is blocks rather than a string because several of the longest
 * ones carry their meaning in a list. `partitioner.class` is the worst case: a
 * two-item list where the first item has its own nested steps, which flattens
 * into an unreadable run-on sentence.
 *
 * Nothing here is HTML. The scraper strips every tag, so a renderer builds
 * elements and sets `textContent`, which is what the house rule about never
 * putting derived content through `innerHTML` requires.
 */
export type DescriptionBlock =
  | { kind: "p"; text: string }
  | { kind: "ul" | "ol"; items: string[] };

export interface SettingDescription {
  /** The version this wording was taken from, which is the newest version the
   *  setting exists in. Kafka rewords these constantly and storing every
   *  revision multiplied the file by four, so a page showing the text should
   *  say which release it came from rather than implying it is version-neutral. */
  version: string;
  blocks: DescriptionBlock[];
}

export interface ConfigDefDocs {
  meta: ConfigDefSet["meta"];
  descriptions: Record<string, SettingDescription>;
}

/** Adopts an imported `<kind>.docs.json`. Same reason for the cast as
 *  `asConfigDefSet`: the block union does not survive JSON inference. */
export function asConfigDefDocs(raw: unknown, label = "docs"): ConfigDefDocs {
  const docs = raw as ConfigDefDocs;
  if (!docs || typeof docs !== "object" || !docs.meta || !docs.descriptions) {
    throw new Error(`${label}: not a ConfigDef description set`);
  }
  return docs;
}

/** The description for one setting, or null when the kind does not carry it. */
export function describe(docs: ConfigDefDocs, name: string): SettingDescription | null {
  return docs.descriptions[name] ?? null;
}

export type ConfigField =
  | "type"
  | "default"
  | "defaultReading"
  | "validValues"
  | "importance"
  | "serverDefault"
  | "updateMode";

const FIELDS: ConfigField[] = [
  "type",
  "default",
  "defaultReading",
  "validValues",
  "importance",
  "serverDefault",
  "updateMode",
];

// --- versions -------------------------------------------------------------

/**
 * Compares two Kafka version strings numerically, so "3.10" would sort after
 * "3.9" rather than before it the way a string compare does. Kafka has not
 * shipped a 3.10, which is exactly why this is easy to get wrong and never
 * notice.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Reduces a version to the major.minor line the dataset is keyed by.
 *
 * This matters for every lifecycle comparison. `zookeeper.connect` has
 * `until: "3.9"`, and a caller asking about 3.9.1 must be told the setting
 * exists: comparing the full strings makes 3.9.1 greater than 3.9 and reports
 * a setting that is plainly there as removed. Kafka publishes generated docs
 * per minor release only, so treating a patch release as its minor line is the
 * accurate reading, not a shortcut.
 */
export function minorLine(version: string): string {
  const [major = "0", minor = "0"] = version.split(".");
  return `${parseInt(major, 10) || 0}.${parseInt(minor, 10) || 0}`;
}

// --- presence -------------------------------------------------------------

/** Whether the setting exists in this version at all. */
export function presentIn(entry: StoredSetting, version: string): boolean {
  const line = minorLine(version);
  if (compareVersions(line, entry.since) < 0) return false;
  if (entry.until !== null && compareVersions(line, entry.until) > 0) return false;
  return !(entry.gaps ?? []).some((gap) => compareVersions(gap, line) === 0);
}

/**
 * The value of one field in one version, or null when the setting does not
 * exist there or the field was never set.
 *
 * Returns null rather than the nearest value on purpose. A default read from
 * the wrong version is worse than no default, because it looks like an answer.
 */
export function fieldAt(
  entry: StoredSetting,
  field: ConfigField,
  version: string
): string | null {
  if (!presentIn(entry, version)) return null;
  const stored = entry[field];
  if (stored === undefined) return null;
  if (typeof stored === "string") return stored;

  const line = minorLine(version);
  let value: string | null = null;
  for (const [at, candidate] of stored) {
    if (compareVersions(at, line) > 0) break;
    value = candidate;
  }
  return value;
}

/** Every change point for a field, as [version, value]. One entry means it
 *  never changed. This is what turns "the default moved in 3.0" into a fact
 *  the dataset states rather than something a caller has to diff for itself. */
export function changesFor(entry: StoredSetting, field: ConfigField): ChangeList {
  const stored = entry[field];
  if (stored === undefined) return [];
  if (typeof stored === "string") return [[entry.since, stored]];
  return stored;
}

// --- resolving a whole setting -------------------------------------------

export interface ResolvedSetting {
  name: string;
  /** The version this was resolved for, reduced to its minor line. */
  version: string;
  type: string | null;
  default: string | null;
  defaultReading: string | null;
  validValues: string | null;
  importance: string | null;
  serverDefault: string | null;
  updateMode: string | null;
  since: string;
  until: string | null;
  /** True when the setting is absent from the newest version in the dataset. */
  removed: boolean;
}

/**
 * Everything known about one setting in one version, or null when the setting
 * is unknown to this kind or absent from that version. Callers that need to
 * tell those two cases apart should ask `lookup` and `presentIn` separately:
 * "not a producer setting" and "removed in 4.0" are different findings.
 */
export function resolve(
  set: ConfigDefSet,
  name: string,
  version: string
): ResolvedSetting | null {
  const entry = set.settings[name];
  if (!entry || !presentIn(entry, version)) return null;
  const resolved: Partial<ResolvedSetting> = {
    name,
    version: minorLine(version),
    since: entry.since,
    until: entry.until,
    removed: entry.until !== null,
  };
  for (const field of FIELDS) {
    resolved[field] = fieldAt(entry, field, version);
  }
  return resolved as ResolvedSetting;
}

/** The stored lifecycle entry, whatever version it applies to. */
export function lookup(set: ConfigDefSet, name: string): StoredSetting | null {
  return set.settings[name] ?? null;
}

export function isKnown(set: ConfigDefSet, name: string): boolean {
  return name in set.settings;
}

/** Every setting name this kind has ever carried, sorted. */
export function allNames(set: ConfigDefSet): string[] {
  return Object.keys(set.settings).sort();
}

/** The newest version in the dataset, which is what "current" means here. */
export function newestVersion(set: ConfigDefSet): string {
  return set.meta.versions[set.meta.versions.length - 1];
}

// --- lifecycle queries ----------------------------------------------------

/** Settings that exist in `from` and not in `to`. The deprecated-config
 *  checker's core question: what does this file carry that the version being
 *  upgraded to no longer accepts. */
export function removedBetween(
  set: ConfigDefSet,
  from: string,
  to: string
): string[] {
  return allNames(set).filter((name) => {
    const entry = set.settings[name];
    return presentIn(entry, from) && !presentIn(entry, to);
  });
}

/** Settings that exist in `to` and not in `from`. */
export function addedBetween(
  set: ConfigDefSet,
  from: string,
  to: string
): string[] {
  return allNames(set).filter((name) => {
    const entry = set.settings[name];
    return !presentIn(entry, from) && presentIn(entry, to);
  });
}

export interface FieldChange {
  name: string;
  field: ConfigField;
  from: string | null;
  to: string | null;
}

/**
 * Every field that has a different value in `to` than in `from`, for settings
 * present in both. This is the other half of an upgrade report: a setting that
 * survived but whose default moved silently changes behaviour, which is harder
 * to notice than one that stopped being accepted.
 */
export function changedBetween(
  set: ConfigDefSet,
  from: string,
  to: string,
  fields: ConfigField[] = ["default", "type", "validValues"]
): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const name of allNames(set)) {
    const entry = set.settings[name];
    if (!presentIn(entry, from) || !presentIn(entry, to)) continue;
    for (const field of fields) {
      const before = fieldAt(entry, field, from);
      const after = fieldAt(entry, field, to);
      if (before !== after) changes.push({ name, field, from: before, to: after });
    }
  }
  return changes;
}

// --- defaults -------------------------------------------------------------

/**
 * Interprets a stored default the way ConfigDef means it, because the
 * documentation writes several different things that all mean "no value".
 *
 * `null` is the string ConfigDef prints for a null default. An empty cell is
 * what it prints for a required setting with no default at all, and those are
 * not the same thing: `bootstrap.servers` has no default and must be supplied,
 * while `client.id` defaults to the empty string. A literal `""` appears too,
 * which is the documentation quoting an empty string rather than a default of
 * two quote characters. Getting that wrong makes a linter report
 * `process.roles=""` as configured when it is not.
 */
export interface DefaultValue {
  /** The value as ConfigDef documents it, unchanged. */
  raw: string | null;
  /** True when the default is null. */
  isNull: boolean;
  /** True when the setting has no documented default and must be supplied. */
  isRequired: boolean;
  /** The effective value as a string, with documentation quoting removed.
   *  Null when there is no value. */
  value: string | null;
}

export function defaultAt(
  entry: StoredSetting,
  version: string
): DefaultValue {
  const raw = fieldAt(entry, "default", version);
  if (raw === null || raw === "") {
    // An absent Default row and an empty one both arrive here. Neither is a
    // value, and both mean the caller must supply one.
    return { raw, isNull: false, isRequired: true, value: null };
  }
  if (raw === "null") return { raw, isNull: true, isRequired: false, value: null };
  // `""` in the documentation is a quoted empty string, not two characters.
  const unquoted = raw === '""' || raw === "''" ? "" : raw;
  return { raw, isNull: false, isRequired: false, value: unquoted };
}

/** Whether a configured value matches the default for that version, so a
 *  linter can say "this line has no effect". Compares as ConfigDef would,
 *  after trimming, which is what `parseType` does before parsing. */
export function isDefaultValue(
  entry: StoredSetting,
  version: string,
  configured: string
): boolean {
  const resolved = defaultAt(entry, version);
  if (resolved.value === null) return false;
  return resolved.value === configured.trim();
}

// --- typo suggestions -----------------------------------------------------

// Bounded Levenshtein. Returns `limit + 1` as soon as it is clear the distance
// exceeds the limit, so scanning 365 broker settings stays cheap.
function distanceWithin(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      if (current[j] < best) best = current[j];
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

/**
 * The nearest known setting name to an unknown one, or null when nothing is
 * close enough to be worth saying.
 *
 * Deliberately tight. `bootstrap.server` for `bootstrap.servers` is the
 * mistake worth catching, and the house rule is that a false positive costs
 * more trust than ten true ones earn, so anything beyond a small edit distance
 * is reported as unknown with no guess attached. The threshold scales with
 * length because one wrong character in `acks` is a different claim from one
 * wrong character in `transaction.timeout.ms`.
 */
export function suggestName(set: ConfigDefSet, name: string): string | null {
  const limit = name.length <= 8 ? 1 : name.length <= 20 ? 2 : 3;
  let best: string | null = null;
  let bestDistance = limit + 1;
  for (const candidate of Object.keys(set.settings)) {
    const distance = distanceWithin(name, candidate, limit);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return bestDistance <= limit ? best : null;
}
