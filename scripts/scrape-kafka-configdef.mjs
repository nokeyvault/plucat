// Builds the versioned Kafka ConfigDef dataset from Kafka's own generated
// documentation, which is emitted by ConfigDef itself at release time and is
// therefore the primary source rather than a transcription of one.
//
// Output, written to src/data/kafka-configdef/:
//   <kind>.json        facts only: type, default, valid values, importance
//   <kind>.docs.json   descriptions, as a block model
//
// Facts and descriptions are separate files, per kind, because Astro splits per
// page and the config linters need the facts without shipping every description
// to the browser. One combined file would put ~500 kB on every page that reads
// any part of it.
//
// Run:  node scripts/scrape-kafka-configdef.mjs
// Add --offline to reuse the HTML cached under $TEMP from a previous run.

import { writeFileSync, mkdirSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// 2.5 is the oldest version whose generated docs use the <h4> plus <table>
// shape. 2.4 alone uses an earlier "horizontal-list" markup, and it is
// deliberately not supported: it would need a second parser, verified against
// a single release that reached end of life in 2019, to answer only "did this
// setting exist before 2.5". Every question the tools actually ask is about
// defaults that moved in 3.0 and removals that landed in 4.0.
const VERSIONS = [
  "2.5", "2.6", "2.7", "2.8",
  "3.0", "3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9",
  "4.0", "4.1",
];

// The key is ours and is what the tools reference; the value is the filename
// Kafka publishes. `admin` and `connect` are included because the scrape is the
// same code, and the Connect and Streams tools on the roadmap will want them.
const KINDS = {
  broker: "kafka_config",
  topic: "topic_config",
  producer: "producer_config",
  consumer: "consumer_config",
  streams: "streams_config",
  admin: "admin_client_config",
  connect: "connect_config",
};

const OFFLINE = process.argv.includes("--offline");
const CACHE = join(tmpdir(), "cloudopstoolkit-kafka-configdef-cache");
const OUT_DIR = new URL("../src/data/", import.meta.url);

const docSlug = (version) => version.replace(".", "");
const url = (version, kind) =>
  `https://kafka.apache.org/${docSlug(version)}/generated/${KINDS[kind]}.html`;

// --- fetching -------------------------------------------------------------

async function fetchDoc(version, kind) {
  if (!existsSync(CACHE)) mkdirSync(CACHE, { recursive: true });
  const cached = join(CACHE, `${docSlug(version)}-${kind}.html`);
  if (existsSync(cached)) return readFileSync(cached, "utf8");
  if (OFFLINE) throw new Error(`--offline but no cache for ${version}/${kind}`);

  const target = url(version, kind);
  const res = await fetch(target);
  if (!res.ok) throw new Error(`${res.status} for ${target}`);
  const html = await res.text();
  // A soft 404 would otherwise be parsed as a document with zero settings,
  // which reads downstream as "this kind did not exist in this version".
  if (!html.includes("config-list")) {
    throw new Error(`no config-list in ${target}, got ${html.length} bytes`);
  }
  writeFileSync(cached, html, "utf8");
  return html;
}

// --- HTML to text ---------------------------------------------------------

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  hellip: "...", mdash: "—", ndash: "–", rsquo: "'", lsquo: "'",
  ldquo: '"', rdquo: '"',
};

// The trailing semicolon is optional, which is not pedantry: Kafka's own
// documentation ships `&lt;application.id&gt-&lt;random-UUID&gt` and
// `&lt;client-id&gt quotas`, nine occurrences across five files. HTML5 renders
// a semicolon-less `&gt` for exactly this legacy reason, so a browser shows
// `<random-UUID>` while a strict decoder leaves `<random-UUID&gt` in the text.
// The lookahead is what keeps `&ampersand` from decoding as `&` plus "ersand".
function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);?/g, (whole, body) => {
    const bare = !whole.endsWith(";");
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (!(body in ENTITIES)) return whole;
    // Only the short legacy names are recognised without their semicolon.
    if (bare && !["lt", "gt", "amp", "quot"].includes(body)) return whole;
    return ENTITIES[body];
  });
}

// House style bans em dashes in anything this site renders, and Kafka's wording
// carries a few. They are all parenthetical or an elaboration ("artificial
// delay, that is, rather than", "or, for improved security, restart"), so a
// comma is the correct substitute in every case present. Checked by reading
// each one rather than assumed, and the harness pins that none survive.
//
// An en dash between digits is a range, where a comma would be wrong, so that
// case becomes "to" instead.
function normalizeProse(s) {
  return s
    .replace(/(\d)\s*–\s*(\d)/g, "$1 to $2")
    .replace(/\s*[—–]\s*/g, ", ")
    // Upstream has eight instances of a space before a comma, which is the
    // exact damage the repo's own house-style sweep looks for.
    .replace(/([^\s]) +([,.;:])/g, "$1$2")
    // A comma substituted next to existing punctuation would otherwise double
    // it up ("delay,, that is").
    .replace(/,\s*([,.;:])/g, "$1")
    .replace(/,\s*,/g, ",");
}

// Tags are dropped rather than rendered, so an inline <code> or <a> leaves its
// text behind. Block tags are turned into a space first: without that,
// "...enabled)</p><p>Note that..." concatenates into one word.
//
// Entities are decoded after tags are stripped, never before. The other order
// turns `&lt;user&gt;` into a literal `<user>` and the tag stripper then eats
// it, silently deleting the placeholder the sentence is about.
function toText(html) {
  return normalizeProse(
    decodeEntities(
      html
        .replace(/<\/(p|li|td|th|tr|div|h[1-6])>/gi, " ")
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]*>/g, "")
    )
  )
    .replace(/\s+/g, " ")
    .trim();
}

// The description is kept as blocks rather than a flat string because several
// of the longest ones (partitioner.class, sasl.jaas.config) carry their meaning
// in a list, and flattening turns them into an unreadable run-on sentence.
// Rendering is the page's job; nothing here emits HTML.
function toBlocks(html) {
  const blocks = [];
  let cursor = 0;
  const listRe = /<(ul|ol)\b[^>]*>([\s\S]*?)<\/\1>/gi;

  const pushProse = (chunk) => {
    // A description can hold several <p> elements, and Kafka's own markup
    // leaves some of them unclosed, so splitting on the opening tag is what
    // survives both. Empty fragments are dropped.
    for (const part of chunk.split(/<p\b[^>]*>/i)) {
      const text = toText(part);
      if (text) blocks.push({ kind: "p", text });
    }
  };

  for (let m = listRe.exec(html); m; m = listRe.exec(html)) {
    pushProse(html.slice(cursor, m.index));
    // Only top-level items: a nested <ul> or <ol> inside an item is flattened
    // into that item's text. Two levels deep happens exactly once (in
    // partitioner.class) and a nested model is not worth carrying for it.
    const items = splitTopLevelItems(m[2]).map(toText).filter(Boolean);
    if (items.length) blocks.push({ kind: m[1].toLowerCase(), items });
    cursor = m.index + m[0].length;
  }
  pushProse(html.slice(cursor));
  return blocks;
}

// Splits list-item markup on its own <li> boundaries while stepping over any
// nested list, so an inner item is never promoted to a top-level one.
function splitTopLevelItems(inner) {
  const items = [];
  const tagRe = /<(\/?)(ul|ol|li)\b[^>]*>/gi;
  let depth = 0;
  let start = -1;
  for (let m = tagRe.exec(inner); m; m = tagRe.exec(inner)) {
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (tag === "ul" || tag === "ol") {
      depth += closing ? -1 : 1;
      continue;
    }
    if (depth > 0) continue; // an <li> belonging to a nested list
    if (!closing) {
      if (start >= 0) items.push(inner.slice(start, m.index));
      start = m.index + m[0].length;
    } else if (start >= 0) {
      items.push(inner.slice(start, m.index));
      start = -1;
    }
  }
  if (start >= 0) items.push(inner.slice(start));
  return items;
}

// --- deprecation, read out of the description ------------------------------
//
// `ConfigDef` has no deprecation flag, so the only signal is the prose. A naive
// /deprecat/i scan is actively harmful here: of the sixteen still-present
// settings whose description mentions deprecation, fifteen are the
// `sasl.oauthbearer.*` family, and every one of those is the **replacement**.
// Their text reads "the clientId JAAS option can still be used, but it is
// deprecated", so the deprecated thing is a JAAS option and the setting itself
// is what you are supposed to move to. Flagging those would be fifteen false
// positives against one true one, on settings the tool would be telling people
// to stop using precisely when they should start.
//
// So the pattern is anchored on the setting being its own subject. Today that
// matches exactly one setting, `log.cleaner.enable`. That is worth having rather
// than not, because Kafka is marking things for 5.0 now and this grows on its
// own, and because the alternative was going to be wrong 94% of the time.
const SELF_DEPRECATED = [
  /\bthis (?:config(?:uration)?|property|setting|option) (?:has been|had been|is|was) deprecated\b/i,
  /^deprecated[.:;\s]/i,
];

// Only read once a self-referential deprecation is established, so the JAAS
// family's "will be removed in a future version" is never attributed to the
// setting that replaced it.
const ANNOUNCED_REMOVAL = /\bremoved in (?:Kafka |version )?(\d+\.\d+)\b/i;

function readDeprecation(blocks) {
  const text = blocks
    .map((b) => (b.kind === "p" ? b.text : b.items.join(" ")))
    .join(" ");
  if (!SELF_DEPRECATED.some((re) => re.test(text))) return {};
  const announced = ANNOUNCED_REMOVAL.exec(text);
  return announced
    ? { deprecated: true, removalAnnounced: announced[1] }
    : { deprecated: true };
}

// --- parsing one document -------------------------------------------------

const ROW_FIELDS = {
  "Type": "type",
  "Default": "default",
  "Valid Values": "validValues",
  "Importance": "importance",
  "Server Default Property": "serverDefault",
  "Update Mode": "updateMode",
};

// Anchored on <h4> and <table> rather than on <li>, because descriptions
// contain their own <li> elements and splitting on those loses settings. In
// 4.1 the producer document has 135 <li> and only 112 settings.
function parseDoc(html, where) {
  const settings = new Map();
  // The name is inside the h4 as one or two anchors. The first `id` is the bare
  // setting name; a second, prefixed anchor ("producerconfigs_acks") was added
  // later, so the last link text is the reliable place to read the name from.
  const headingRe = /<h4\b[^>]*>([\s\S]*?)<\/h4>/gi;
  const heads = [];
  for (let m = headingRe.exec(html); m; m = headingRe.exec(html)) {
    heads.push({ inner: m[1], start: m.index, end: m.index + m[0].length });
  }

  heads.forEach((head, i) => {
    const name = toText(head.inner);
    const body = html.slice(head.end, i + 1 < heads.length ? heads[i + 1].start : html.length);

    const tableAt = body.search(/<table\b/i);
    if (tableAt < 0) throw new Error(`no table for ${name} in ${where}`);
    const tableEnd = body.toLowerCase().indexOf("</table>", tableAt);
    const table = body.slice(tableAt, tableEnd);

    const facts = {};
    const rowRe = /<tr>\s*<th>([^<]*?):?<\/th>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/gi;
    for (let r = rowRe.exec(table); r; r = rowRe.exec(table)) {
      const label = decodeEntities(r[1]).trim();
      const field = ROW_FIELDS[label];
      if (!field) throw new Error(`unknown row "${label}" for ${name} in ${where}`);
      facts[field] = toText(r[2]);
    }
    if (!facts.type) throw new Error(`no Type row for ${name} in ${where}`);

    // From 2.6 onward Kafka annotates duration and size defaults with a human
    // reading: "10000 (10 seconds)", "1073741824 (1 gibibyte)". Left in place
    // this is a bug rather than a nicety. It made 110 settings appear to change
    // their default in 2.6 when only the documentation changed, and it broke
    // every "is this line the default" comparison, because a config saying
    // 30000 does not equal the string "30000 (30 seconds)".
    //
    // The split is safe rather than a guess: all 197 annotated values across
    // the whole dataset match a bare number followed by one parenthesis, and no
    // default anywhere contains a parenthesis in any other form. The rule is
    // deliberately anchored on the number so it can never touch a class name,
    // a list or an enum.
    if (facts.default) {
      const annotated = /^(-?\d+) \(([^()]*)\)$/.exec(facts.default);
      if (annotated) {
        facts.default = annotated[1];
        facts.defaultReading = annotated[2];
      }
    }

    if (settings.has(name)) throw new Error(`duplicate setting ${name} in ${where}`);
    settings.set(name, { facts, blocks: toBlocks(body.slice(0, tableAt)) });
  });

  if (!settings.size) throw new Error(`parsed zero settings from ${where}`);
  return settings;
}

// --- collapsing a per-version series into change points -------------------

// A field becomes a list of [version, value] pairs, each meaning "from this
// version onward, until the next pair". One pair means it never changed. This
// is what makes "the default moved in 3.0" a fact the dataset states rather
// than something a caller has to diff for itself.
//
// A change point means the value changed, and nothing else. An earlier version
// of this also emitted one wherever the setting resumed after an absence, on
// the reasoning that a caller must not be handed a value from across the gap.
// That was wrong twice over. `presentIn` already refuses every version inside a
// gap, so it protected nothing, and it manufactured claims that were false:
// `remote.storage.enable` came out carrying `type: boolean` at 3.0 and again at
// 3.6, which any page rendering a history reads as the type having changed.
// The absence is recorded in `gaps` instead, which is the one place it belongs.
function changePoints(present, valueAt) {
  const points = [];
  let previous;
  let first = true;
  for (const version of present) {
    const value = valueAt(version);
    if (first || value !== previous) points.push([version, value ?? null]);
    previous = value;
    first = false;
  }
  return points;
}

// A field constant across the whole life of the setting collapses to a bare
// value; only one that moved keeps the pair list. Callers go through one
// accessor, so the two shapes cost nothing at the call site and save ~40% of
// the file.
const collapse = (points) =>
  points.length === 1 ? points[0][1] : points;

// --- main -----------------------------------------------------------------

const FIELDS = [
  "type", "default", "defaultReading", "validValues",
  "importance", "serverDefault", "updateMode",
];

async function main() {
  const facts = {};
  const docs = {};
  const stats = [];

  for (const kind of Object.keys(KINDS)) {
    // version -> Map(name -> {facts, blocks})
    const byVersion = new Map();
    for (const version of VERSIONS) {
      const html = await fetchDoc(version, kind);
      byVersion.set(version, parseDoc(html, `${version}/${kind}`));
      process.stderr.write(`  ${kind} ${version}: ${byVersion.get(version).size}\n`);
    }

    const names = [...new Set(VERSIONS.flatMap((v) => [...byVersion.get(v).keys()]))].sort();
    facts[kind] = {};
    docs[kind] = {};

    for (const name of names) {
      const present = VERSIONS.filter((v) => byVersion.get(v).has(name));
      const entry = {
        since: present[0],
        until: present[present.length - 1] === VERSIONS[VERSIONS.length - 1]
          ? null
          : present[present.length - 1],
      };
      // Recorded rather than inferred. A setting removed and reinstated cannot
      // be described by a since/until pair, and silently flattening it would
      // make the deprecation checker wrong about the versions in between.
      const gaps = VERSIONS.filter(
        (v) => !present.includes(v)
          && VERSIONS.indexOf(v) > VERSIONS.indexOf(present[0])
          && VERSIONS.indexOf(v) < VERSIONS.indexOf(present[present.length - 1])
      );
      if (gaps.length) entry.gaps = gaps;

      for (const field of FIELDS) {
        const points = changePoints(present, (v) => byVersion.get(v).get(name).facts[field]);
        const anySet = points.some(([, value]) => value !== null && value !== undefined);
        if (anySet) entry[field] = collapse(points);
      }
      facts[kind][name] = entry;

      // The description is the wording from the newest version the setting
      // exists in, not a per-version series. Kafka rewords these constantly
      // and storing every revision multiplied the file by four for prose no
      // page shows. The tools state which version the text came from.
      const newest = present[present.length - 1];
      const blocks = byVersion.get(newest).get(name).blocks;
      docs[kind][name] = { version: newest, blocks };

      // Deprecation lives in the facts file even though it is read out of the
      // prose, because the tools that need it (the upgrade checker) must not
      // have to load every description to find out.
      Object.assign(facts[kind][name], readDeprecation(blocks));
    }

    stats.push({
      kind,
      settings: names.length,
      latest: byVersion.get(VERSIONS[VERSIONS.length - 1]).size,
    });
  }

  // One file per kind, per half. A producer linter imports producer.json and
  // ships 17 kB; a single combined file would put all seven kinds and every
  // description on that page, which is 500 kB for data it never reads. Astro
  // splits per page, so the split here is what makes that splitting useful.
  mkdirSync(new URL("kafka-configdef/", OUT_DIR), { recursive: true });
  const write = (name, body) => {
    const target = new URL(`kafka-configdef/${name}`, OUT_DIR);
    writeFileSync(target, JSON.stringify(body) + "\n");
    return statSync(target).size;
  };

  for (const s of stats) {
    const meta = {
      kind: s.kind,
      source: `https://kafka.apache.org/<version>/generated/${KINDS[s.kind]}.html`,
      generatedBy: "scripts/scrape-kafka-configdef.mjs",
      versions: VERSIONS,
    };
    s.factBytes = write(`${s.kind}.json`, { meta, settings: facts[s.kind] });
    s.docBytes = write(`${s.kind}.docs.json`, { meta, descriptions: docs[s.kind] });
  }

  const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
  for (const s of stats) {
    console.log(
      `${s.kind.padEnd(9)} ${String(s.settings).padStart(4)} settings ever, ` +
      `${String(s.latest).padStart(4)} in ${VERSIONS[VERSIONS.length - 1]}, ` +
      `facts ${kb(s.factBytes).padStart(8)}, docs ${kb(s.docBytes).padStart(8)}`
    );
  }
  console.log(`\n${VERSIONS.length} versions, ${VERSIONS[0]} to ${VERSIONS[VERSIONS.length - 1]}, ` +
    `${stats.reduce((a, s) => a + s.settings, 0)} settings total`);
}

await main();
