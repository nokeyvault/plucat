// Form schema for the generators.
//
// The first four generators each hand-wrote their form: ToolGenerator.astro is
// 296 lines of markup, and CronGenerator and S3PolicyGenerator are much the
// same file with different fields. That was fine for four and is the wrong
// shape for twenty, because it is 250 lines of near-identical HTML per tool
// and every accessibility or styling fix has to be made in each copy.
//
// So a generator's form is described here as data, and `SpecForm.astro`
// renders it. Nothing about the engine changes: `mountFormGenerator` reads the
// form with `new FormData(form)` by field name and hides fields by the
// `data-field` attribute, and the rendered markup provides both. The existing
// hand-written forms keep working untouched, because there is no benefit in
// rewriting four working pages to prove a point.

export interface SpecOption {
  value: string;
  label: string;
}

export interface SpecField {
  /** Form field name. This is the key `readSpec` reads. */
  name: string;
  label: string;
  type?: "text" | "number" | "select" | "checkbox" | "textarea";
  /** Initial value. For a checkbox use `checked`. */
  value?: string | number;
  checked?: boolean;
  /** Bare strings become options whose value and label are the same. */
  options?: Array<string | SpecOption>;
  /** One line under the field. This is where the trap gets named. */
  hint?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  rows?: number;
  /** Span the full width of the two-column grid. */
  wide?: boolean;
}

export interface SpecSection {
  legend: string;
  /** Optional line under the legend. */
  hint?: string;
  fields: SpecField[];
}

// --- FormData helpers ------------------------------------------------------
//
// A form gives back strings, and every generator was writing the same three
// coercions. An unchecked checkbox is absent from FormData rather than false,
// which is the one that bites.

/**
 * A single-line value.
 *
 * Newlines are collapsed to a space, because this reads a single-line control
 * and one cannot contain a newline. That is not defensive tidying: generators
 * put these values into `# comment` lines and into YAML keys, and a value with
 * a newline in it escapes both, producing a document that does not parse. A
 * fuzz found exactly that on two generators. Fixing it here rather than at
 * every call site means a new generator cannot reintroduce it.
 *
 * A genuinely multi-line value belongs in `readMultiline`, `readList` or
 * `readPairs`.
 */
export const readText = (data: FormData, name: string, fallback = ""): string => {
  const value = data.get(name);
  const text = value === null ? "" : String(value).replace(/\s*\r?\n\s*/g, " ").trim();
  return text === "" ? fallback : text;
};

/**
 * A value that is allowed to span lines, for the few fields where that is
 * real: a PEM block, or the JSON key file a Google registry takes as its
 * password. Anything using this is responsible for emitting it as a block
 * scalar or a properly escaped string.
 */
export const readMultiline = (data: FormData, name: string, fallback = ""): string => {
  const value = data.get(name);
  const text = value === null ? "" : String(value).replace(/\r\n/g, "\n").trim();
  return text === "" ? fallback : text;
};

export const readBool = (data: FormData, name: string): boolean => data.get(name) !== null;

/**
 * A number, or the fallback. Rejects NaN and empty strings, and allows zero,
 * which matters: `startingDeadlineSeconds: 0` and `minAvailable: 0` are both
 * meaningful values that a truthiness check would silently discard.
 */
export const readNumber = (data: FormData, name: string, fallback: number): number => {
  const raw = String(data.get(name) ?? "").trim();
  if (raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/** Split a textarea or comma-separated field into trimmed, non-empty items. */
export const readList = (data: FormData, name: string): string[] =>
  String(data.get(name) ?? "")
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== "");

/** `key=value` lines into pairs, keeping order and dropping malformed lines. */
export const readPairs = (data: FormData, name: string): Array<[string, string]> =>
  readList(data, name)
    .map((line) => {
      const eq = line.indexOf("=");
      if (eq === -1) return null;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      return key === "" ? null : ([key, value] as [string, string]);
    })
    .filter((pair): pair is [string, string] => pair !== null);

// --- YAML emission ---------------------------------------------------------

/**
 * Emit a string as a YAML scalar, quoting whenever leaving it bare would
 * change its type or break the parse.
 *
 * Generators emit YAML by hand, so this is the single place that decides
 * quoting, and it is written as an **allow-list** rather than a list of
 * dangerous characters. The previous version was a deny-list and leaked twice:
 * a value starting with `- ` was read as a nested sequence, and a value
 * containing a newline in the middle broke the document outright. Two separate
 * generator fuzzes found those independently, which is the argument for the
 * inversion: a deny-list is only as good as the last person's imagination,
 * and the cost of over-quoting is a pair of quote characters.
 *
 * Left bare only when the value is unambiguously a plain scalar: starts with a
 * letter or underscore, and contains nothing but letters, digits and the four
 * punctuation characters that carry no meaning to a YAML parser in that
 * position. Everything else is double-quoted and escaped.
 *
 * The boolean check stays because the allow-list would otherwise pass `no` and
 * `off` through bare, and the Go parser Kubernetes uses follows YAML 1.1,
 * where those are booleans. That is the Norway problem.
 */
const PLAIN_SCALAR = /^[A-Za-z_][A-Za-z0-9_./-]*$/;
const YAML_BOOLEAN = /^(y|n|yes|no|on|off|true|false|null|~)$/i;

/**
 * The characters that get a named escape. A lookup table rather than a chain
 * of comparisons so the control-character branch below stays the only place
 * that reasons about code points.
 */
const ESCAPES: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

const escapeDoubleQuoted = (value: string): string => {
  let out = "";
  for (const ch of value) {
    const known = ESCAPES[ch];
    if (known !== undefined) {
      out += known;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    out +=
      code < 0x20 || code === 0x7f
        ? `\\x${code.toString(16).padStart(2, "0")}`
        : ch;
  }
  return out;
};

export const yamlScalar = (value: string): string => {
  if (value !== "" && PLAIN_SCALAR.test(value) && !YAML_BOOLEAN.test(value)) {
    return value;
  }
  return `"${escapeDoubleQuoted(value)}"`;
};

/** A `key: value` map block at the given indent, or nothing when empty. */
export const yamlMap = (pairs: Array<[string, string]>, indent: string): string[] =>
  pairs.map(([key, value]) => `${indent}${key}: ${yamlScalar(value)}`);

// --- adapting a form back to a `key: value` document ------------------------
//
// Fourteen generators shipped with a textarea when their input is a plain list
// of answers: `redis-conf-generator` asked you to type `role: cache` and
// `maxmemory: 4gb` into a free-text box, which is a form with no labels, no
// validation and no discoverable options. They were converted on 2026-08-01.
//
// Their engines already parse that `key: value` text and are well tested, so
// this serialises a SpecForm back INTO it rather than rewriting fourteen
// engines. The conversion is then a schema plus four one-line adapters per tool,
// and every existing engine test keeps its meaning.
//
// It is driven by the same SECTIONS the form was rendered from, which is what
// makes it safe: a field cannot be serialised under a name the form does not
// have, and adding a field to the schema wires it with no second edit. The field
// NAME is therefore also the parameter key, deliberately.

/**
 * Serialise the current form state as the `key: value` lines the parsers accept.
 *
 * An unchecked checkbox is ABSENT from FormData rather than false, which is the
 * coercion that bites: without the schema to tell us the field exists, an
 * unchecked box and a missing field are indistinguishable, and the engine would
 * fall back to its default instead of seeing an explicit "no". Checkboxes are
 * therefore always emitted, as yes or no.
 *
 * Empty non-checkbox fields are OMITTED rather than sent as an empty value, so
 * the engine applies its own documented default. Sending `maxmemory:` with
 * nothing after it would parse as a value and defeat that.
 */
export const paramsFromForm = (data: FormData, sections: SpecSection[]): string => {
  const lines: string[] = [];
  for (const section of sections) {
    for (const field of section.fields) {
      const raw = data.get(field.name);
      if (field.type === "checkbox") {
        lines.push(`${field.name}: ${raw === null ? "no" : "yes"}`);
        continue;
      }
      const value = String(raw ?? "").trim();
      if (value !== "") lines.push(`${field.name}: ${value}`);
    }
  }
  return lines.join("\n");
};

/**
 * The four adapters every converted generator needs, built from its engine.
 *
 * `analyze` is the engine exactly as the textarea version called it, so the
 * generated text and the findings both come from one call per render.
 */
export const formGeneratorFor = (
  sections: SpecSection[],
  analyze: (input: string) => {
    formatted?: string;
    findings: Array<{ severity: string; title: string; fix?: string }>;
  },
) => ({
  readSpec: (data: FormData): string => paramsFromForm(data, sections),
  generate: (spec: string): string => analyze(spec).formatted ?? "",
  notes: (spec: string): string[] =>
    analyze(spec)
      .findings.filter((f) => f.severity !== "ok")
      .map((f) => (f.fix === undefined ? f.title : `${f.title}. ${f.fix}`)),
  // The engine IS the analyzer here: it returns findings alongside the text it
  // generated, so validation re-reads the same call rather than parsing the
  // output back.
  //
  // `ok` means THE OUTPUT IS WELL FORMED, and nothing else. It does not mean
  // "no findings". mountFormGenerator renders `ok: false` as "the generated
  // output did not parse, that is a bug on our side, please tell us", so
  // returning false for a high-severity finding would blame the site for the
  // visitor's own choice: picking bind 0.0.0.0 is a critical finding and a
  // perfectly well-formed redis.conf. The count carries the findings; the
  // strip already says "N findings from the options you chose".
  validate: (output: string, spec: string): { ok: boolean; findings: number } => ({
    ok: output.trim() !== "",
    findings: analyze(spec).findings.filter((f) => f.severity !== "ok").length,
  }),
});
