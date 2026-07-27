// HCL syntax checking and `terraform fmt` style formatting.
//
// This is the half of the Terraform tool that answers "will this even parse,
// and is it formatted the way terraform fmt would write it". It works on
// lines rather than on a syntax tree, which is what makes it useful on a file
// that does not parse: an unclosed brace on line 40 is reported at line 40,
// not as a bare "unexpected end of file".
//
// The formatter reproduces the parts of terraform fmt people actually notice:
// two-space indentation per nesting level, `=` aligned within runs of
// consecutive single-line attributes, no tabs, no trailing whitespace, a
// final newline. It does not rewrap expressions or reorder anything, so the
// output stays recognisably the file you pasted.

import {
  buildExcerpt,
  type Finding,
  type Severity,
  type Verdict,
} from "./findings";

// --- stateful line scanner -------------------------------------------------

interface ScanState {
  inBlockComment: boolean;
  /** Heredoc terminator we are waiting for, or null. */
  heredocTag: string | null;
  /** The line the current heredoc was opened on, for error reporting. */
  heredocLine: number;
}

interface ScannedLine {
  /**
   * The line with strings, comments and heredoc bodies blanked out, so that
   * counting braces on it is safe.
   */
  masked: string;
  /** A quote opened on this line and never closed before the newline. */
  unterminatedStringAt?: number;
  /** This line is heredoc body or terminator: leave it alone entirely. */
  isHeredocBody: boolean;
  openedHeredoc: boolean;
}

const freshState = (): ScanState => ({
  inBlockComment: false,
  heredocTag: null,
  heredocLine: 0,
});

const scanLine = (
  line: string,
  lineNumber: number,
  state: ScanState,
): ScannedLine => {
  // Inside a heredoc nothing is code until the terminator shows up.
  if (state.heredocTag !== null) {
    if (line.trim() === state.heredocTag) {
      state.heredocTag = null;
    }
    return { masked: "", isHeredocBody: true, openedHeredoc: false };
  }

  let masked = "";
  let openedHeredoc = false;
  let unterminatedStringAt: number | undefined;
  let i = 0;

  const blank = (count: number) => {
    masked += " ".repeat(count);
  };

  while (i < line.length) {
    const ch = line[i]!;
    const next = line[i + 1];

    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        blank(2);
        i += 2;
      } else {
        blank(1);
        i++;
      }
      continue;
    }

    if (ch === "#" || (ch === "/" && next === "/")) {
      blank(line.length - i);
      break;
    }

    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      blank(2);
      i += 2;
      continue;
    }

    // Heredoc opener: <<TAG or <<-TAG. The body starts on the next line.
    if (ch === "<" && next === "<") {
      const match = /^<<-?([A-Za-z_][A-Za-z0-9_]*)/.exec(line.slice(i));
      if (match) {
        state.heredocTag = match[1]!;
        state.heredocLine = lineNumber;
        openedHeredoc = true;
        blank(line.length - i);
        break;
      }
    }

    if (ch === '"') {
      const start = i;
      i++;
      blank(1);
      let closed = false;
      while (i < line.length) {
        const inner = line[i]!;
        if (inner === "\\") {
          blank(Math.min(2, line.length - i));
          i += 2;
          continue;
        }
        if (inner === '"') {
          blank(1);
          i++;
          closed = true;
          break;
        }
        blank(1);
        i++;
      }
      if (!closed) unterminatedStringAt = start + 1;
      continue;
    }

    masked += ch;
    i++;
  }

  return { masked, unterminatedStringAt, isHeredocBody: false, openedHeredoc };
};

// --- syntax check ----------------------------------------------------------

const CLOSER: Record<string, string> = { "{": "}", "[": "]", "(": ")" };
const NAMES: Record<string, string> = {
  "{": "brace",
  "[": "bracket",
  "(": "parenthesis",
};

/**
 * Structural validation. Returns a verdict, never throws: a broken file is a
 * result to report, not an exception.
 */
export const checkHclSyntax = (src: string): Verdict => {
  const lines = src.split("\n");
  const state = freshState();
  const stack: Array<{ char: string; line: number; column: number }> = [];
  let sawContent = false;

  for (let index = 0; index < lines.length; index++) {
    const number = index + 1;
    const scanned = scanLine(lines[index] ?? "", number, state);

    if (scanned.unterminatedStringAt !== undefined) {
      return {
        ok: false,
        title: "Invalid Terraform",
        detail:
          "A double-quoted string is opened here and never closed before the end of the line. HCL strings cannot span lines: use a heredoc (<<-EOT ... EOT) for multi-line text.",
        line: number,
        column: scanned.unterminatedStringAt,
        excerpt: buildExcerpt(src, number, scanned.unterminatedStringAt),
      };
    }

    if (scanned.masked.trim() !== "") sawContent = true;

    for (let column = 0; column < scanned.masked.length; column++) {
      const ch = scanned.masked[column]!;

      if (CLOSER[ch]) {
        stack.push({ char: ch, line: number, column: column + 1 });
        continue;
      }

      if (ch === "}" || ch === "]" || ch === ")") {
        const open = stack.pop();
        if (!open) {
          return {
            ok: false,
            title: "Invalid Terraform",
            detail: `There is a closing ${NAMES[ch === "}" ? "{" : ch === "]" ? "[" : "("]} here with no matching opening one. Usually this means a block above was closed one time too many.`,
            line: number,
            column: column + 1,
            excerpt: buildExcerpt(src, number, column + 1),
          };
        }
        if (CLOSER[open.char] !== ch) {
          return {
            ok: false,
            title: "Invalid Terraform",
            detail: `A ${NAMES[open.char]} opened on line ${open.line} is closed here with "${ch}". Delimiters have to nest: close the inner one before the outer.`,
            line: number,
            column: column + 1,
            excerpt: buildExcerpt(src, number, column + 1),
          };
        }
      }
    }
  }

  if (state.heredocTag !== null) {
    return {
      ok: false,
      title: "Invalid Terraform",
      detail: `The heredoc opened on line ${state.heredocLine} is never closed. Its terminator (${state.heredocTag}) has to be on a line of its own, with nothing else on it.`,
      line: state.heredocLine,
      excerpt: buildExcerpt(src, state.heredocLine),
    };
  }

  if (state.inBlockComment) {
    return {
      ok: false,
      title: "Invalid Terraform",
      detail: "A /* block comment is opened and never closed with */.",
      line: lines.length,
    };
  }

  const unclosed = stack[0];
  if (unclosed) {
    return {
      ok: false,
      title: "Invalid Terraform",
      detail: `The ${NAMES[unclosed.char]} opened on line ${unclosed.line} is never closed. ${stack.length > 1 ? `${stack.length} delimiters are left open in total.` : ""}`.trim(),
      line: unclosed.line,
      column: unclosed.column,
      excerpt: buildExcerpt(src, unclosed.line, unclosed.column),
    };
  }

  if (!sawContent) {
    return {
      ok: false,
      title: "Nothing to check",
      detail:
        "The input has no Terraform code in it, only whitespace or comments.",
    };
  }

  return {
    ok: true,
    title: "Valid Terraform syntax",
    detail:
      "Every block, bracket, string and heredoc is balanced. Note that this checks structure, not whether the resource types and arguments exist: `terraform validate` does that against the real provider schemas.",
  };
};

// --- formatter -------------------------------------------------------------

/** Is this line a single-line attribute assignment we can align? */
const assignmentAt = (line: string, masked: string): number => {
  // Reject ==, !=, >=, <=, => and anything inside a nested structure.
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== "=") continue;
    if (masked[i + 1] === "=" || masked[i - 1] === "=") return -1;
    if ("!<>+-*/%".includes(masked[i - 1] ?? "")) return -1;
    if (masked[i + 1] === ">") return -1;
    // Must look like `name =` or `"name" =`.
    return /^\s*(?:[A-Za-z_][\w.-]*|"[^"]*")\s*$/.test(line.slice(0, i))
      ? i
      : -1;
  }
  return -1;
};

/**
 * Reformat to terraform fmt conventions. Whitespace only: no expression
 * rewriting, no reordering, comments preserved in place.
 */
export const formatHcl = (src: string): string => {
  const lines = src.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
  const state = freshState();
  const out: string[] = [];
  // One entry per output line: the name width to pad to and the nesting depth,
  // or null for a line that cannot take part in an alignment run.
  const alignable: Array<{ index: number; width: number; depth: number } | null> =
    [];

  let depth = 0;

  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? "";
    const scanned = scanLine(raw, index + 1, state);

    if (scanned.isHeredocBody) {
      out.push(raw.replace(/[ \t]+$/, ""));
      alignable.push(null);
      continue;
    }

    const content = raw.trim().replace(/[ \t]+$/, "");
    if (content === "") {
      out.push("");
      alignable.push(null);
      continue;
    }

    let opens = 0;
    let closes = 0;
    for (const ch of scanned.masked) {
      if (CLOSER[ch]) opens++;
      else if (ch === "}" || ch === "]" || ch === ")") closes++;
    }

    // A line that starts by closing a block dedents itself.
    const leadingCloses = /^[}\])]/.test(scanned.masked.trim()) ? 1 : 0;
    const indent = Math.max(0, depth - leadingCloses);
    const formatted = `${"  ".repeat(indent)}${content}`;

    out.push(formatted);

    const at = assignmentAt(
      formatted,
      `${" ".repeat(indent * 2)}${scanned.masked.trim()}`,
    );
    if (at === -1) {
      alignable.push(null);
    } else {
      // Normalise the line to exactly one space either side of `=` first, so
      // the alignment pass starts from a known state and is idempotent.
      const name = formatted.slice(0, at).trimEnd();
      const rest = formatted.slice(at + 1).trimStart();
      out[out.length - 1] = `${name} = ${rest}`;
      alignable.push({ index: out.length - 1, width: name.length, depth: indent });
    }

    depth = Math.max(0, depth + opens - closes);
  }

  // Align `=` within runs of consecutive single-line arguments at the same
  // nesting depth, the way terraform fmt does. A blank line, a comment, a
  // block header or a change of depth all end a run, which is why `tags = {`
  // does not get aligned with the keys inside it.
  let run: Array<{ index: number; width: number; depth: number }> = [];

  const flush = () => {
    if (run.length >= 2) {
      const target = Math.max(...run.map((entry) => entry.width));
      for (const entry of run) {
        const line = out[entry.index]!;
        const split = line.indexOf(" = ");
        const name = line.slice(0, split);
        const rest = line.slice(split + 3);
        out[entry.index] = `${name.padEnd(target)} = ${rest}`;
      }
    }
    run = [];
  };

  for (const entry of alignable) {
    if (entry === null || (run[0] && run[0].depth !== entry.depth)) {
      flush();
      if (entry !== null) run.push(entry);
      continue;
    }
    run.push(entry);
  }
  flush();

  const joined = out.join("\n").replace(/\n{3,}/g, "\n\n");
  return joined.endsWith("\n") ? joined : `${joined}\n`;
};

// --- formatting findings ---------------------------------------------------

const finding = (
  id: string,
  severity: Severity,
  title: string,
  detail: string,
  fix: string,
  line: number,
  evidence?: string,
): Finding => ({
  id,
  severity,
  lens: "validity",
  title,
  resource: `line ${line}`,
  line,
  detail,
  fix,
  evidence,
});

/**
 * Compare the input against its formatted form and report the differences by
 * category rather than line by line, so a badly indented file produces one
 * actionable finding instead of ninety.
 */
export const lintHclFormat = (src: string, formatted: string): Finding[] => {
  const findings: Finding[] = [];
  const original = src.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
  const fixed = formatted.split("\n");

  if (src.startsWith("﻿")) {
    findings.push(
      finding(
        "TF_FMT_BOM",
        "medium",
        "File starts with a byte order mark",
        "The BOM is invisible in most editors and is not valid at the start of an HCL file. Terraform reports it as an unexpected character on line 1.",
        "Save the file as UTF-8 without a BOM.",
        1,
      ),
    );
  }

  if (src.includes("\r\n")) {
    findings.push(
      finding(
        "TF_FMT_CRLF",
        "low",
        "File uses Windows line endings",
        "terraform fmt rewrites the whole file to LF, so every line shows as changed in the next diff even though nothing was edited.",
        "Convert to LF line endings and add `*.tf text eol=lf` to .gitattributes.",
        1,
      ),
    );
  }

  const tabs: number[] = [];
  const trailing: number[] = [];
  const indentIssues: number[] = [];
  const alignIssues: number[] = [];

  for (let index = 0; index < original.length; index++) {
    const before = original[index] ?? "";
    const after = fixed[index];
    if (after === undefined) break;

    if (/^\s*\t|\t/.test(before)) tabs.push(index + 1);
    if (/[ \t]+$/.test(before)) trailing.push(index + 1);
    if (before === after) continue;

    const beforeIndent = (/^(\s*)/.exec(before)?.[1] ?? "").length;
    const afterIndent = (/^(\s*)/.exec(after)?.[1] ?? "").length;

    if (beforeIndent !== afterIndent) {
      indentIssues.push(index + 1);
    } else if (before.trim() !== after.trim() && before.includes("=")) {
      alignIssues.push(index + 1);
    }
  }

  const summarise = (
    lines: number[],
    id: string,
    severity: Severity,
    title: (n: number) => string,
    detail: string,
    fix: string,
  ) => {
    if (lines.length === 0) return;
    findings.push(
      finding(
        id,
        severity,
        title(lines.length),
        detail,
        fix,
        lines[0]!,
        `Lines: ${lines.slice(0, 12).join(", ")}${lines.length > 12 ? `, and ${lines.length - 12} more` : ""}`,
      ),
    );
  };

  summarise(
    tabs,
    "TF_FMT_TABS",
    "medium",
    (n) => `Tab characters on ${n} line${n === 1 ? "" : "s"}`,
    "HCL accepts tabs, but terraform fmt converts every one of them to spaces. Leaving them in means the first person to run fmt produces a diff touching lines they never edited.",
    "Set your editor to insert two spaces for .tf files, then run terraform fmt once.",
  );

  summarise(
    trailing,
    "TF_FMT_TRAILING_WHITESPACE",
    "low",
    (n) => `Trailing whitespace on ${n} line${n === 1 ? "" : "s"}`,
    "Invisible while editing, visible in every diff and review.",
    "Strip trailing whitespace, or turn on your editor's trim-on-save.",
  );

  summarise(
    indentIssues,
    "TF_FMT_INDENT",
    "medium",
    (n) => `Indentation differs from terraform fmt on ${n} line${n === 1 ? "" : "s"}`,
    "terraform fmt indents two spaces per nesting level. Files that drift from this produce noisy diffs and often fail a `terraform fmt -check` step in CI.",
    "Run `terraform fmt` on the file, or copy the formatted version below.",
  );

  summarise(
    alignIssues,
    "TF_FMT_ALIGN",
    "info",
    (n) => `Assignment alignment differs on ${n} line${n === 1 ? "" : "s"}`,
    "terraform fmt lines up the = signs of consecutive single-line arguments. It is cosmetic, and it is also what `terraform fmt -check` enforces in CI.",
    "Run `terraform fmt`, or copy the formatted version below.",
  );

  if (src !== "" && !src.endsWith("\n")) {
    findings.push(
      finding(
        "TF_FMT_FINAL_NEWLINE",
        "info",
        "File does not end with a newline",
        "terraform fmt always writes one, so the file will change the first time anyone runs it.",
        "Add a trailing newline.",
        original.length,
      ),
    );
  }

  return findings;
};
