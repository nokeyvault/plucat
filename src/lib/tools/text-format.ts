// Pretty-printing for the workbench Format button.
//
// This lives here rather than inside `workbench.ts` so it can be asserted. The
// first version was inline DOM code and shipped a real bug that no check could
// have caught: it guarded on `source.trim()` and then parsed the UNTRIMMED
// `source`, so a file with a byte order mark reported "not valid" on JSON that
// was perfectly correct.
//
// That is the same BOM trap already recorded for the Kafka properties parser.
// It reaches JSON here by a very ordinary route: a Windows editor saving as
// "UTF-8 with BOM", or a file dropped onto the upload target.

/**
 * Remove a leading byte order mark.
 *
 * `String.prototype.trim` removes U+FEFF because the specification counts it as
 * whitespace, which is exactly why the original bug was invisible: the empty
 * check passed and the parse then failed on a character the check had already
 * discarded.
 */
export const stripBom = (text: string): string =>
  text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

export interface FormatResult {
  ok: boolean;
  /** The formatted document. Absent when `ok` is false. */
  text?: string;
  /** One short line naming the problem, for the button. */
  reason?: string;
}

/** Turn a parser's character offset into a line and column a human can use. */
const positionOf = (source: string, message: string): string => {
  const at = /position (\d+)/.exec(message);
  if (at === null) return "";
  const offset = Math.min(Number(at[1]), source.length);
  const before = source.slice(0, offset);
  const line = before.split("\n").length;
  const column = offset - before.lastIndexOf("\n");
  return ` line ${line}`;
};

export const formatJson = (source: string): FormatResult => {
  const text = stripBom(source);
  if (text.trim() === "") return { ok: false, reason: "Nothing to format" };
  try {
    return { ok: true, text: JSON.stringify(JSON.parse(text), null, 2) + "\n" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // The reason names WHERE, because "not valid" on its own sends people
    // looking at the wrong end of a long document.
    return { ok: false, reason: `Not valid JSON${positionOf(text, message)}` };
  }
};

/**
 * YAML needs `js-yaml`, which is a 44 kB chunk, so the caller imports it and
 * passes the two functions in. That keeps this module free of the dependency
 * and keeps the chunk off any page whose button is never pressed.
 */
export const formatYaml = (
  source: string,
  loadAll: (src: string, cb: (doc: unknown) => void) => void,
  dump: (doc: unknown, opts: Record<string, unknown>) => string,
): FormatResult => {
  const text = stripBom(source);
  if (text.trim() === "") return { ok: false, reason: "Nothing to format" };
  try {
    const docs: unknown[] = [];
    // A multi-document file is normal in Kubernetes and has to survive the
    // round trip, separators and all.
    loadAll(text, (doc) => docs.push(doc));

    // A file that is only comments, or only `---`, parses to a list of nulls.
    // Dumping that would replace what the visitor wrote with the literal text
    // `null`, which is data loss rather than formatting. Refuse instead.
    //
    // A `docs.length === 0` check was here first and was dead code: js-yaml
    // yields at least one document for any non-empty input. A mutation test
    // found the dead branch, and this is the real case behind it.
    if (docs.every((doc) => doc === null || doc === undefined)) {
      return { ok: false, reason: "Nothing but comments" };
    }

    return {
      ok: true,
      text: docs
        .map((doc) => dump(doc, { indent: 2, lineWidth: 100, noRefs: true }))
        .join("---\n"),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // js-yaml reports its own line number in the message, one-based already.
    const line = /at line (\d+)/.exec(message);
    return { ok: false, reason: `Not valid YAML${line === null ? "" : ` line ${line[1]}`}` };
  }
};
