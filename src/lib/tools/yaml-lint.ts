// YAML validation and linting: the "is this file actually valid, and where
// exactly is it broken" half of the Kubernetes tool.
//
// Two passes, deliberately independent:
//
//   1. Parse. js-yaml gives a line, a column and a reason, which becomes the
//      verdict. This is the answer people came for.
//   2. Lint the raw lines. These rules never parse anything, so they still
//      work on a file that failed step 1, which is exactly when you want
//      "you used a tab on line 12" rather than silence.
//
// The auto-fix is also line-based, for one reason: dumping the parsed tree
// back out would produce tidy YAML with every comment stripped, and nobody
// wants that trade. Fixing whitespace in place keeps the file yours.

import { loadAll, YAMLException } from "js-yaml";
import {
  buildExcerpt,
  type Finding,
  type Severity,
  type Verdict,
} from "./findings";

export interface YamlParseResult {
  verdict: Verdict;
  /** Parsed documents, empty when the file did not parse. */
  documents: unknown[];
}

// --- parsing ---------------------------------------------------------------

/** Turn js-yaml's terse reasons into something that says what to do. */
const explain = (reason: string, message: string): string => {
  const text = `${reason} ${message}`.toLowerCase();

  if (text.includes("tab")) {
    return "YAML does not allow tab characters for indentation anywhere, in any dialect. Replace the tabs on that line with spaces.";
  }
  if (text.includes("duplicated mapping key")) {
    return "The same key appears twice in one mapping. YAML rejects this rather than picking a winner, so one of the two has to go or move into a nested block.";
  }
  if (text.includes("bad indentation")) {
    return "A line is indented to a level that does not line up with the block it belongs to. Every key in the same mapping needs the same indentation, and nested values need more than their parent.";
  }
  if (text.includes("unexpected end of the stream") || text.includes("unexpected end of stream")) {
    return "The file ends in the middle of a structure, usually an unclosed quote, bracket or brace opened earlier.";
  }
  if (text.includes("end of the stream within a") || text.includes("unexpected end of the document")) {
    return "A quoted string or flow collection was opened and never closed before the file ended.";
  }
  if (text.includes("can not read a block mapping entry")) {
    return "This line looks like it should be a key and a value, but the parser cannot see the split. A missing space after the colon and a stray character at the start of the line are the two usual causes.";
  }
  if (text.includes("mapping values are not allowed")) {
    return "There is a colon in a place YAML reads as starting a new key. If this is a value that genuinely contains a colon, such as a URL or a time, wrap the whole value in quotes.";
  }
  if (text.includes("incomplete explicit mapping pair")) {
    return "A `?` explicit key was opened without its matching `:` value.";
  }
  if (text.includes("unidentified alias") || text.includes("unknown alias")) {
    return "This refers to an anchor (`*name`) that was never defined with `&name` earlier in the document.";
  }
  if (text.includes("deficient indentation")) {
    return "A nested block is indented less than the key that owns it. Nested content must be indented further than its parent.";
  }
  return `${reason || message}. Check the structure around that line: indentation, a missing space after a colon, and an unclosed quote are the three most common causes.`;
};

/**
 * Parse the input and produce the verdict. Never throws: a parse failure is a
 * result, not an exception, because the whole point of the tool is to report
 * it clearly.
 */
export const parseYaml = (src: string): YamlParseResult => {
  const documents: unknown[] = [];

  try {
    loadAll(src, (doc) => {
      documents.push(doc);
    });
  } catch (err) {
    if (err instanceof YAMLException) {
      const line = err.mark ? err.mark.line + 1 : undefined;
      const column = err.mark ? err.mark.column + 1 : undefined;
      return {
        verdict: {
          ok: false,
          title: "Invalid YAML",
          detail: explain(err.reason ?? "", err.message ?? ""),
          line,
          column,
          excerpt:
            line === undefined ? undefined : buildExcerpt(src, line, column),
        },
        documents: [],
      };
    }

    return {
      verdict: {
        ok: false,
        title: "Invalid YAML",
        detail: err instanceof Error ? err.message : String(err),
      },
      documents: [],
    };
  }

  const real = documents.filter((d) => d !== null && d !== undefined);
  return {
    verdict: {
      ok: true,
      title: "Valid YAML",
      detail:
        documents.length > 1
          ? `The file parses cleanly as ${documents.length} documents (${real.length} with content).`
          : real.length === 0
            ? "The file parses, but it is empty: there are no documents with content in it."
            : "The file parses cleanly as a single document.",
    },
    documents,
  };
};

// --- line-based lint rules -------------------------------------------------

interface Rule {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  fix: string;
}

/** YAML 1.1 reads these unquoted words as booleans. YAML 1.2 does not. */
const IMPLICIT_BOOLEANS = /^(y|n|yes|no|on|off|true|false)$/i;

/** Value position on a `key: value` line, ignoring comments and quotes. */
const splitKeyValue = (
  line: string,
): { indent: number; key: string; value: string; colonAt: number } | null => {
  const withoutComment = stripComment(line);
  const match = /^(\s*)(?:-\s+)?(["']?[\w.\-/]+["']?)\s*:(\s?)(.*)$/.exec(
    withoutComment,
  );
  if (!match) return null;
  return {
    indent: (match[1] ?? "").length,
    key: match[2] ?? "",
    value: (match[4] ?? "").trim(),
    colonAt: withoutComment.indexOf(":", (match[1] ?? "").length),
  };
};

/** Drop a trailing `# comment`, respecting quotes. */
const stripComment = (line: string): string => {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble) {
      // A comment needs whitespace before it, otherwise it is part of a value.
      if (i === 0 || /\s/.test(line[i - 1] ?? "")) return line.slice(0, i);
    }
  }
  return line;
};

const rule = (r: Rule, line: number, evidence?: string): Finding => ({
  id: r.id,
  severity: r.severity,
  lens: "validity",
  title: r.title,
  resource: `line ${line}`,
  line,
  detail: r.detail,
  fix: r.fix,
  evidence,
});

/**
 * Style and correctness checks that read the raw text. Safe to run on a file
 * that failed to parse.
 */
export const lintYamlLines = (src: string): Finding[] => {
  const findings: Finding[] = [];
  const rawLines = src.split("\n");

  // Detect the file's dominant indentation step so the indent rules judge it
  // against its own convention rather than an imposed one.
  const indents = rawLines
    .map((l) => (/^(\s*)\S/.exec(l)?.[1] ?? "").length)
    .filter((n) => n > 0);
  const steps = new Map<number, number>();
  for (const indent of indents) {
    for (const candidate of [2, 4]) {
      if (indent % candidate === 0) {
        steps.set(candidate, (steps.get(candidate) ?? 0) + 1);
      }
    }
  }
  const step = (steps.get(2) ?? 0) >= (steps.get(4) ?? 0) ? 2 : 4;

  if (src.charCodeAt(0) === 0xfeff) {
    findings.push(
      rule(
        {
          id: "YAML_BOM",
          severity: "medium",
          title: "File starts with a byte order mark",
          detail:
            "A UTF-8 BOM is invisible in most editors and is not part of the YAML document. Some parsers and kubectl versions treat it as content and fail on the first key.",
          fix: "Save the file as UTF-8 without a BOM.",
        },
        1,
      ),
    );
  }

  if (src.includes("\r\n")) {
    findings.push(
      rule(
        {
          id: "YAML_CRLF",
          severity: "low",
          title: "File uses Windows line endings",
          detail:
            "CRLF parses, but the carriage return is kept inside block scalars, so a script or certificate in a `|` block ends up with stray \\r characters that break it at runtime.",
          fix: "Convert the file to LF line endings, and set `* text=auto eol=lf` in .gitattributes so it stays that way.",
        },
        (src.slice(0, src.indexOf("\r\n")).match(/\n/g)?.length ?? 0) + 1,
      ),
    );
  }

  if (src !== "" && !src.endsWith("\n")) {
    findings.push(
      rule(
        {
          id: "YAML_NO_FINAL_NEWLINE",
          severity: "info",
          title: "File does not end with a newline",
          detail:
            "POSIX tools treat the last line as incomplete, which shows up as a noisy diff the next time anyone edits the end of the file.",
          fix: "Add a trailing newline.",
        },
        rawLines.length,
      ),
    );
  }

  let inBlockScalar = false;
  let blockScalarIndent = 0;
  let previousIndent = 0;
  let sawDocumentStart = false;
  let documentCount = 0;

  rawLines.forEach((raw, index) => {
    const number = index + 1;
    const line = raw.replace(/\r$/, "");
    const trimmed = line.trim();
    const indent = (/^(\s*)/.exec(line)?.[1] ?? "").length;

    if (/^---\s*(#.*)?$/.test(trimmed)) {
      documentCount++;
      if (number === 1 || documentCount === 1) sawDocumentStart = true;
      inBlockScalar = false;
      previousIndent = 0;
      return;
    }

    // Inside a `|` or `>` block, content is literal: no rule applies.
    if (inBlockScalar) {
      if (trimmed === "" || indent > blockScalarIndent) return;
      inBlockScalar = false;
    }

    // --- rules that apply to every line, comments included ----------------

    const tabMatch = /^\s*\t/.exec(line);
    if (tabMatch) {
      findings.push(
        rule(
          {
            id: "YAML_TAB_INDENT",
            severity: "critical",
            title: "Tab character used for indentation",
            detail:
              "YAML forbids tabs in indentation outright. This is not a style preference: the parser stops here, and the error it reports is often blamed on the line above.",
            fix: `Replace the leading tab with ${step} spaces. Most editors can do this with "convert indentation to spaces".`,
          },
          number,
          line.replace(/\t/g, "--->"),
        ),
      );
    } else if (line.includes("\t") && !inBlockScalar) {
      findings.push(
        rule(
          {
            id: "YAML_TAB_IN_LINE",
            severity: "low",
            title: "Tab character inside the line",
            detail:
              "A tab outside indentation is legal but renders differently for everyone who opens the file, and it hides alignment problems.",
            fix: "Replace it with spaces.",
          },
          number,
        ),
      );
    }

    if (/[ \t]+$/.test(line)) {
      findings.push(
        rule(
          {
            id: "YAML_TRAILING_WHITESPACE",
            severity: "low",
            title: "Trailing whitespace",
            detail:
              "Invisible in the editor, visible in every diff and in code review. After a `|` block indicator it also changes what the parser reads.",
            fix: "Strip the whitespace at the end of the line.",
          },
          number,
        ),
      );
    }

    if (trimmed === "") {
      return;
    }

    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(line)) {
      findings.push(
        rule(
          {
            id: "YAML_CONTROL_CHARACTER",
            severity: "high",
            title: "Non-printable control character in the line",
            detail:
              "YAML only permits a small set of control characters. One of these usually arrives by pasting from a terminal or a rich-text document, and it is invisible on screen.",
            fix: "Retype the line, or paste it through a plain-text editor first.",
          },
          number,
        ),
      );
    }

    if (/^\s*#[^\s#!]/.test(line)) {
      findings.push(
        rule(
          {
            id: "YAML_COMMENT_NO_SPACE",
            severity: "info",
            title: "Comment has no space after the #",
            detail:
              "Valid, but conventional YAML puts a space there, and the habit avoids confusion with directive-looking lines.",
            fix: "Write `# comment` rather than `#comment`.",
          },
          number,
        ),
      );
    }

    if (line.length > 160) {
      findings.push(
        rule(
          {
            id: "YAML_LONG_LINE",
            severity: "info",
            title: `Line is ${line.length} characters long`,
            detail:
              "Long lines are hard to review and produce unreadable diffs. Long command arguments and annotations are the usual source.",
            fix: "Use a `>-` folded block or a YAML list to break the value across lines.",
          },
          number,
        ),
      );
    }

    // --- indentation ------------------------------------------------------

    // Skip when the indent is tabs: YAML_TAB_INDENT already reports that, and
    // counting a tab as one "space" produces a misleading message.
    if (indent > 0 && indent % step !== 0 && !tabMatch) {
      findings.push(
        rule(
          {
            id: "YAML_INDENT_STEP",
            severity: "medium",
            title: `Indented ${indent} space${indent === 1 ? "" : "s"}, which is not a multiple of ${step}`,
            detail: `The rest of this file indents in steps of ${step}. An odd level parses when it happens to be deeper than its parent, and silently reparents the key when it does not.`,
            fix: `Indent this line to a multiple of ${step} spaces.`,
          },
          number,
        ),
      );
    }

    if (indent > previousIndent + step * 2 && !/^\s*-/.test(line)) {
      findings.push(
        rule(
          {
            id: "YAML_INDENT_JUMP",
            severity: "medium",
            title: `Indentation jumps ${indent - previousIndent} spaces from the line above`,
            detail:
              "A jump of more than one level usually means a key was deleted, or that this block is nested under something other than what it looks like on screen.",
            fix: "Check which key this belongs to and indent it one level deeper than that key.",
          },
          number,
        ),
      );
    }

    previousIndent = indent;

    // --- key and value ----------------------------------------------------

    const withoutComment = stripComment(line);

    // `key:value` with no space. YAML needs the space, so this becomes part of
    // a plain scalar and the key silently disappears.
    const noSpace = /^\s*(?:-\s+)?([\w.\-/]+):(?=[^\s:/])/.exec(withoutComment);
    if (noSpace && !/^\s*-?\s*\w+:\/\//.test(withoutComment)) {
      findings.push(
        rule(
          {
            id: "YAML_NO_SPACE_AFTER_COLON",
            severity: "critical",
            title: `No space after the colon in "${noSpace[1]}"`,
            detail:
              "YAML requires whitespace after the colon of a block mapping key. Without it the whole thing is read as one plain string, so the key does not exist and whatever consumes this file sees a missing field rather than an error.",
            fix: `Write "${noSpace[1]}: value" with a space after the colon.`,
          },
          number,
          withoutComment.trim(),
        ),
      );
    }

    const pair = splitKeyValue(line);
    if (pair && pair.value !== "") {
      const value = pair.value;
      const quoted = /^["']/.test(value);

      if (!quoted && IMPLICIT_BOOLEANS.test(value) && !/^(true|false)$/.test(value)) {
        findings.push(
          rule(
            {
              id: "YAML_IMPLICIT_BOOLEAN",
              severity: "medium",
              title: `"${value}" is read as a boolean, not as text`,
              detail:
                "YAML 1.1 treats y, n, yes, no, on and off as booleans. Parsers disagree about this and the country code NO is the classic casualty, so the value you get back depends on which library reads the file.",
              fix: `Quote it: ${pair.key}: "${value}".`,
            },
            number,
            withoutComment.trim(),
          ),
        );
      }

      if (!quoted && /^0[0-7]{2,}$/.test(value)) {
        findings.push(
          rule(
            {
              id: "YAML_OCTAL_VALUE",
              severity: "high",
              title: `"${value}" is parsed as an octal number`,
              detail:
                "A leading zero makes this octal, so 0644 arrives as 420. File modes and permission bits are where this bites, and the result is a file that is readable by the wrong people rather than an error.",
              fix: `Quote it: ${pair.key}: "${value}".`,
            },
            number,
            withoutComment.trim(),
          ),
        );
      }

      // Unquoted decimals are floats, and a float drops trailing zeros. That
      // is harmless for a timeout and destructive for a version or an image
      // tag, where 1.10 silently becomes 1.1.
      const versionKey = /version|tag|release|revision/i.test(pair.key);
      if (!quoted && /^\d+\.\d+0*$/.test(value)) {
        const losesDigits = /^\d+\.\d*0$/.test(value);
        if (losesDigits || versionKey) {
          findings.push(
            rule(
              {
                id: "YAML_NUMBER_LOSES_PRECISION",
                severity: losesDigits ? "high" : "medium",
                title: losesDigits
                  ? `"${value}" is a float and loses its trailing zero`
                  : `"${value}" is read as a number, not as a version string`,
                detail: losesDigits
                  ? `Unquoted, this parses as the number ${Number(value)}, so the value reaching your application is not the one written here. Chart versions and image tags are where this does real damage.`
                  : "Version-like values should be strings. As soon as one of them ends in a zero, or gains a third part, the type changes underneath you.",
                fix: `Quote it: ${pair.key}: "${value}".`,
              },
              number,
              withoutComment.trim(),
            ),
          );
        }
      } else if (!quoted && versionKey && /^\d+\.\d+\.\d+/.test(value)) {
        findings.push(
          rule(
            {
              id: "YAML_VERSION_UNQUOTED",
              severity: "info",
              title: `"${value}" is an unquoted version`,
              detail:
                "Three-part versions happen to stay strings, so this one is fine today. It stops being fine the moment someone shortens it to two parts.",
              fix: `Quote version numbers as a habit: ${pair.key}: "${value}".`,
            },
            number,
          ),
        );
      }

      if (/^[|>]/.test(value)) {
        inBlockScalar = true;
        blockScalarIndent = pair.indent;
      }
    }
  });

  // Document start, checked once we know whether this is a multi-doc file.
  if (documentCount > 0 && !sawDocumentStart) {
    findings.push(
      rule(
        {
          id: "YAML_NO_DOCUMENT_START",
          severity: "info",
          title: "Multi-document file does not begin with ---",
          detail:
            "Legal, and it makes the first document look different from the rest when you scan the file. Some tools that concatenate manifests also assume a leading separator.",
          fix: "Add a --- line at the top of the file.",
        },
        1,
      ),
    );
  }

  return findings;
};

// --- auto-fix --------------------------------------------------------------

/**
 * Conservative formatter: whitespace only, so comments, key order, quoting
 * and block scalars all survive exactly as written. Anything that would
 * require understanding the document is left alone on purpose.
 */
export const formatYaml = (src: string): string => {
  const step = 2;
  const withoutBom = src.replace(/^\uFEFF/, "");

  const fixed = withoutBom
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const leading = /^(\s*)/.exec(line)?.[1] ?? "";
      // Tabs in indentation become spaces; everything else is untouched.
      const rest = line.slice(leading.length);
      const expanded = leading.replace(/\t/g, " ".repeat(step));
      return `${expanded}${rest}`.replace(/[ \t]+$/, "");
    })
    .join("\n");

  return fixed.endsWith("\n") ? fixed : `${fixed}\n`;
};
