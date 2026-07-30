// Five tools over hcl-expr.ts.
//
// All five share one input convention, because it is the one people already
// know: top-level `name = expression` assignments build a scope, and each can
// reference the ones above it, exactly like a `locals` block. The last line
// that is not an assignment is the thing being asked about.
//
// So `var = { name = "web" }` then `upper(var.name)` works, and so does
// `zones = ["a", "b"]` then `zones[0]`.

import { type AnalysisResult, type Finding } from "./findings";
import {
  evaluateExpression,
  renderTemplate,
  FUNCTIONS,
  REFUSED,
  type Scope,
  type Value,
} from "./hcl-expr";
import { parseHcl, attr, descendants, type HclBlock } from "./hcl";

/** Names that are shell variables far more often than they are template inputs. */
const SHELLISH = new Set(["HOME", "PATH", "USER", "PWD", "SHELL", "HOSTNAME", "TERM", "LANG"]);

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

// ---------------------------------------------------------------------------
// The shared input model
// ---------------------------------------------------------------------------

interface Statement {
  name?: string;
  expr: string;
  line: number;
}

/**
 * Split the input into assignments and a trailing expression. An assignment
 * runs until its brackets balance, so a multi-line list or object is one
 * statement rather than several broken ones.
 */
export const readStatements = (src: string): Statement[] => {
  const lines = src.split("\n");
  const out: Statement[] = [];

  const depth = (text: string) => {
    let d = 0;
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      if (ch === '"' && text[i - 1] !== "\\") quoted = !quoted;
      if (quoted) continue;
      if (ch === "[" || ch === "{" || ch === "(") d++;
      if (ch === "]" || ch === "}" || ch === ")") d--;
    }
    return d;
  };

  for (let i = 0; i < lines.length; i++) {
    let text = lines[i]!.trim();
    if (text === "" || text.startsWith("#") || text.startsWith("//")) continue;

    const start = i + 1;
    let d = depth(text);
    while (d > 0 && i + 1 < lines.length) {
      i++;
      text += `\n${lines[i]}`;
      d += depth(lines[i]!);
    }

    // `name = ...`, but not `==`, and not a bare expression starting with an
    // operator that happens to contain an equals sign.
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*([\s\S]+)$/.exec(text);
    if (m) out.push({ name: m[1], expr: m[2]!, line: start });
    else out.push({ expr: text, line: start });
  }

  return out;
};

interface Prepared {
  scope: Scope;
  /** Bindings that evaluated, in order, for the workings panel. */
  steps: { name: string; rendered: string }[];
  /** The trailing expression, if there is one. */
  target?: Statement;
  findings: Finding[];
  warnings: string[];
}

const render = (v: Value): string =>
  typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "null";

const prepare = (src: string): Prepared => {
  const statements = readStatements(src);
  const scope: Scope = {};
  const steps: { name: string; rendered: string }[] = [];
  const findings: Finding[] = [];
  const warnings: string[] = [];
  let target: Statement | undefined;

  for (const s of statements) {
    if (s.name === undefined) {
      // A later bare expression replaces an earlier one: the last is the target.
      if (target !== undefined) {
        findings.push({
          id: "TF_EXPR_MULTIPLE_TARGETS",
          severity: "medium",
          lens: "validity",
          title: "More than one line is a bare expression, so only the last is evaluated",
          resource: target.expr.slice(0, 60),
          line: target.line,
          detail:
            "Every other line has to be an assignment to be part of the scope. A bare expression that is not the last one is simply ignored, which looks like the tool skipping your input.",
          fix: `Give it a name: something = ${target.expr.split("\n")[0]!.slice(0, 40)}`,
        });
      }
      target = s;
      continue;
    }

    const r = evaluateExpression(s.expr, scope);
    for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
    if (r.error !== undefined) {
      findings.push({
        id: "TF_EXPR_BINDING_FAILED",
        severity: "high",
        lens: "validity",
        title: `${s.name} could not be evaluated`,
        resource: s.name,
        line: s.line,
        detail: r.error,
        fix: "Fix this line first. Anything referring to it fails as a missing name rather than as this error.",
      });
      continue;
    }
    scope[s.name] = r.value!;
    steps.push({ name: s.name, rendered: render(r.value!) });
  }

  return { scope, steps, target, findings, warnings };
};

/** Turn the evaluator's warnings into findings, once, with stable ids. */
const warningFindings = (warnings: string[]): Finding[] =>
  warnings.map((w) => ({
    id: w.includes("RE2") || w.includes("lookahead") || w.includes("backreference")
      ? "TF_EXPR_RE2_DIALECT"
      : w.includes("duplicate element")
        ? "TF_EXPR_SET_COLLAPSE"
        : w.includes("single-element list")
          ? "TF_EXPR_SPLAT_WRAP"
          : w.includes("two arguments is deprecated")
            ? "TF_EXPR_LOOKUP_DEPRECATED"
            : "TF_EXPR_NOTE",
    severity: "medium" as const,
    lens: "validity" as const,
    title: w.split(".")[0]!.slice(0, 110),
    resource: "expression",
    detail: w,
    fix: "This does not make the result below wrong. It makes it different from what the expression looks like it does.",
  }));

const workings = (p: Prepared): string | undefined =>
  p.steps.length === 0
    ? undefined
    : p.steps.map((s) => `${s.name} = ${s.rendered}`).join("\n\n");

// ---------------------------------------------------------------------------
// 1. The function playground
// ---------------------------------------------------------------------------

export const evaluateHclExpression = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "evaluate",
      'Paste an expression, e.g. join("-", ["a", "b"]). Assign values above it to use as variables.',
    );
  }

  const p = prepare(src);
  const findings = [...p.findings];

  if (p.target === undefined) {
    return {
      verdict: {
        ok: false,
        title:
          p.steps.length > 0
            ? `${p.steps.length} value${p.steps.length === 1 ? "" : "s"} bound, and nothing to evaluate`
            : "Nothing to evaluate",
        detail:
          "Every line here is an assignment. Add a line that is just the expression you want the answer to.",
      },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  const r = evaluateExpression(p.target.expr, p.scope);
  for (const w of r.warnings) if (!p.warnings.includes(w)) p.warnings.push(w);
  findings.push(...warningFindings(p.warnings));

  if (r.error !== undefined) {
    // Name the likeliest cause where the message alone would send someone the
    // wrong way.
    const refusedName = Object.keys(REFUSED).find((n) => r.error!.startsWith(`${n} `));
    findings.push({
      id: refusedName !== undefined ? "TF_EXPR_REFUSED_FUNCTION" : "TF_EXPR_FAILED",
      severity: refusedName !== undefined ? "info" : "high",
      lens: "validity",
      title:
        refusedName !== undefined
          ? `${refusedName} is deliberately not implemented here`
          : "The expression could not be evaluated",
      resource: p.target.expr.slice(0, 60),
      line: p.target.line,
      detail: r.error,
      fix:
        refusedName !== undefined
          ? "Everything on this page runs in your browser with no filesystem, no clock and no network. Approximating these would give an answer that looks right and is not."
          : "Terraform's own message for the same expression is usually shorter and less specific than this one.",
    });
    return {
      verdict: {
        ok: false,
        title: refusedName !== undefined ? `${refusedName} is not available here` : "Could not evaluate",
        detail: r.error,
      },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  const value = r.value!;
  const typeOf = (v: Value): string =>
    v === null
      ? "null"
      : Array.isArray(v)
        ? `list(${v.length})`
        : typeof v === "object"
          ? `object(${Object.keys(v).length})`
          : typeof v;

  return {
    verdict: {
      ok: true,
      title: `${typeOf(value)}`,
      detail:
        "Everything is evaluated in your browser. Nothing is sent anywhere, which is why a state file or a secret is safe to paste into the bindings.",
    },
    findings,
    formatted:
      p.steps.length === 0
        ? render(value)
        : `${workings(p)}\n\n${"-".repeat(40)}\n\n${render(value)}`,
    formattedLabel: "Result",
    formattedNote:
      "A string is shown as itself. Everything else is shown as JSON, which is not how Terraform would print it.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. for expressions
// ---------------------------------------------------------------------------

export const testForExpression = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      'Bind a collection, then write a for expression: items = ["a","b"] then [for i in items : upper(i)]',
    );
  }

  const p = prepare(src);
  const findings = [...p.findings];

  if (p.target === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No for expression",
        detail: "Add a line holding the for expression you want to try.",
      },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  const expr = p.target.expr;
  const isFor = /\bfor\b/.test(expr) && (expr.trim().startsWith("[") || expr.trim().startsWith("{"));
  if (!isFor) {
    findings.push({
      id: "TF_FOR_NOT_A_FOR",
      severity: "medium",
      lens: "validity",
      title: "This is not a for expression",
      resource: expr.slice(0, 60),
      line: p.target.line,
      detail:
        "A for expression is wrapped in brackets or braces: [for x in c : e] produces a list or set, { for k, v in c : k => v } produces a map. It is still evaluated below.",
      fix: "For anything else, the function playground is the page you want.",
    });
  }

  const r = evaluateExpression(expr, p.scope);
  for (const w of r.warnings) if (!p.warnings.includes(w)) p.warnings.push(w);
  findings.push(...warningFindings(p.warnings));

  if (r.error !== undefined) {
    findings.push({
      id: r.error.includes("Two elements produced the key")
        ? "TF_FOR_DUPLICATE_KEY"
        : "TF_FOR_FAILED",
      severity: "high",
      lens: "validity",
      title: r.error.includes("Two elements produced the key")
        ? "Two elements produced the same key"
        : "The expression could not be evaluated",
      resource: expr.slice(0, 60),
      line: p.target.line,
      detail: r.error.includes("Two elements produced the key")
        ? `${r.error} This is the commonest failure in a for expression that builds a map, and it appears only when the data contains a collision, so it survives testing on a small sample.`
        : r.error,
      fix: r.error.includes("Two elements produced the key")
        ? "Either add ... after the value to collect the collisions into a list, or key by something guaranteed unique."
        : "Check the collection type first: a for expression needs a list, set or map.",
    });
    return {
      verdict: { ok: false, title: "Could not evaluate", detail: r.error },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  const value = r.value!;
  const producedMap = value !== null && !Array.isArray(value) && typeof value === "object";
  const count = Array.isArray(value) ? value.length : producedMap ? Object.keys(value).length : 1;

  // Compare against the input size, since a for_each over the result is the
  // usual next step and a shrink there means missing resources.
  // exec returns null, not undefined.
  const overMatch = /\bin\s+([A-Za-z_][\w.]*)/.exec(expr);
  const source = overMatch === null ? undefined : p.scope[overMatch[1]!.split(".")[0]!];
  const sourceSize =
    source === undefined
      ? undefined
      : Array.isArray(source)
        ? source.length
        : typeof source === "object" && source !== null
          ? Object.keys(source).length
          : undefined;

  if (sourceSize !== undefined && count < sourceSize && !/\bif\b/.test(expr)) {
    findings.push({
      id: "TF_FOR_SHRANK",
      severity: "high",
      lens: "reliability",
      title: `${sourceSize} in, ${count} out, with no if filter`,
      resource: expr.slice(0, 60),
      detail:
        "Elements were lost without a condition asking for it. In a map, two elements produced the same key and the later one won. In a set, duplicates collapsed. Used as a for_each, this creates fewer resources than the input has entries and nothing reports it.",
      fix: "Key by something unique, or add ... after the value to keep the collisions as a list.",
    });
  }

  if (producedMap) {
    findings.push({
      id: "TF_FOR_MAP_KEYS_ARE_ADDRESSES",
      severity: "info",
      lens: "reliability",
      title: "These keys become resource addresses if this feeds a for_each",
      resource: "keys",
      detail:
        "Each key appears in state as resource[\"key\"], in every plan line, and in every terraform state command anyone types. A key derived from something that changes, such as an index or a timestamp, destroys and recreates the resource when it changes.",
      fix: "Key by something stable and meaningful: a name, a region, an environment.",
    });
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high" && f.severity !== "critical"),
      title: producedMap
        ? `A map with ${count} key${count === 1 ? "" : "s"}`
        : Array.isArray(value)
          ? `A list of ${count}`
          : "A single value",
      detail: producedMap
        ? "Square brackets around a for expression give a list; braces with => give a map. Only the map form can key a for_each meaningfully."
        : "Iteration over a map is by sorted key, which is why the output order may not match the order you wrote the input in.",
    },
    findings,
    formatted:
      p.steps.length === 0
        ? render(value)
        : `${workings(p)}\n\n${"-".repeat(40)}\n\n${render(value)}`,
    formattedLabel: "Result",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Interpolation and type conversion
// ---------------------------------------------------------------------------

export const testInterpolation = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      'Bind values, then write the string: name = "web" then "${name}-server"',
    );
  }

  const p = prepare(src);
  const findings = [...p.findings];

  if (p.target === undefined) {
    return {
      verdict: {
        ok: false,
        title: "No string to interpolate",
        detail: 'Add a line holding the quoted string, e.g. "prefix-${name}".',
      },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  const expr = p.target.expr.trim();
  const interpolations = [...expr.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]!.trim());

  if (!expr.startsWith('"')) {
    findings.push({
      id: "TF_INTERP_NOT_A_STRING",
      severity: "medium",
      lens: "validity",
      title: "This is not a quoted string",
      resource: expr.slice(0, 60),
      line: p.target.line,
      detail:
        "Interpolation happens inside a string. A bare expression is evaluated directly and needs no ${ } at all, which is the point of the next finding.",
      fix: 'Wrap it in quotes to see the interpolation, or drop the ${ } entirely if the whole value is the expression.',
    });
  } else if (interpolations.length === 1 && /^"\$\{[^}]*\}"$/.test(expr)) {
    findings.push({
      id: "TF_INTERP_REDUNDANT",
      severity: "medium",
      lens: "validity",
      title: "The whole string is one interpolation, so the quotes do nothing but convert",
      resource: expr.slice(0, 60),
      line: p.target.line,
      detail:
        'Since 0.12 the expression can be written bare. Wrapping it converts the result to a string, so a number becomes text and a list fails outright, and the type error appears wherever the value is used rather than here.',
      fix: `Write ${interpolations[0]} without the quotes and the ${"${ }"}.`,
    });
  }

  const r = evaluateExpression(expr, p.scope);
  for (const w of r.warnings) if (!p.warnings.includes(w)) p.warnings.push(w);
  findings.push(...warningFindings(p.warnings));

  if (r.error !== undefined) {
    const concat = r.error.includes("no string concatenation operator");
    findings.push({
      id: concat ? "TF_INTERP_NO_CONCAT" : "TF_INTERP_FAILED",
      severity: "high",
      lens: "validity",
      title: concat
        ? "Terraform has no string concatenation operator"
        : "The expression could not be evaluated",
      resource: expr.slice(0, 60),
      line: p.target.line,
      detail: concat
        ? "The + operator is arithmetic only. It is the single commonest expression mistake, because almost every other language uses + for strings and Terraform's error talks about types rather than about concatenation."
        : r.error,
      fix: concat
        ? 'Use an interpolation: "${a}${b}". For a list of parts, join("", [a, b]) is clearer than a chain.'
        : r.error,
    });
    return {
      verdict: { ok: false, title: "Could not evaluate", detail: r.error },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  // Report each interpolation's own type, which is what the conversion acts on.
  const pieces: string[] = [];
  for (const inner of interpolations) {
    const one = evaluateExpression(inner, p.scope);
    if (one.error !== undefined) continue;
    const v = one.value!;
    const t =
      v === null
        ? "null"
        : Array.isArray(v)
          ? "list"
          : typeof v === "object"
            ? "object"
            : typeof v;
    pieces.push(
      `\${${inner}}  is a ${t}  ->  ${
        v === null ? "(empty string)" : typeof v === "string" ? v : JSON.stringify(v)
      }`,
    );
    if (v === null) {
      findings.push({
        id: "TF_INTERP_NULL_IS_EMPTY",
        severity: "medium",
        lens: "validity",
        title: `\${${inner}} is null, which renders as an empty string`,
        resource: inner,
        detail:
          "Terraform does not print the word null or fail. It puts nothing there, so a missing value becomes a silently shorter string, which is how a resource ends up named prefix-- or a URL loses a path segment.",
        fix: `Guard it: \${${inner} == null ? "default" : ${inner}}, or use coalesce().`,
      });
    }
  }

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high" && f.severity !== "critical"),
      title:
        interpolations.length === 0
          ? "No interpolation in this string"
          : `${interpolations.length} interpolation${interpolations.length === 1 ? "" : "s"}`,
      detail:
        "Every interpolation is converted to a string on the way in. A number and a bool convert; null becomes empty; a list or an object is an error.",
    },
    findings,
    formatted: [
      ...(p.steps.length > 0 ? [workings(p)!, "-".repeat(40)] : []),
      ...(pieces.length > 0 ? [pieces.join("\n"), "-".repeat(40)] : []),
      render(r.value!),
    ].join("\n\n"),
    formattedLabel: "Result",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. templatefile
// ---------------------------------------------------------------------------

export const testTemplateFile = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "render",
      'Put the variables above a line of three dashes, and the template below it.',
    );
  }

  const lines = src.split("\n");
  const at = lines.findIndex((l) => l.trim() === "---");
  const varsText = at === -1 ? "" : lines.slice(0, at).join("\n");
  const template = at === -1 ? src : lines.slice(at + 1).join("\n");

  const findings: Finding[] = [];
  const p = prepare(varsText);
  findings.push(...p.findings);

  if (at === -1) {
    findings.push({
      id: "TF_TPL_NO_VARS",
      severity: "info",
      lens: "validity",
      title: "No variables given, so the whole input is treated as the template",
      resource: "---",
      detail:
        "Put the variables above a line containing only three dashes and the template below it. templatefile takes exactly the map you pass and nothing else: the configuration's variables and locals are not visible inside a template.",
      fix: 'name = "web"\n---\nHello ${name}',
    });
  }

  const r = renderTemplate(template, p.scope);
  for (const w of r.warnings) if (!p.warnings.includes(w)) p.warnings.push(w);
  findings.push(...warningFindings(p.warnings));

  if (r.error !== undefined) {
    const scopeError = /no "(.+)" in scope/.exec(r.error);
    findings.push({
      id: scopeError !== null ? "TF_TPL_MISSING_VAR" : "TF_TPL_FAILED",
      severity: "high",
      lens: "validity",
      title:
        scopeError !== null
          ? `The template uses ${scopeError[1]}, which is not in the variables map`
          : "The template could not be rendered",
      resource: scopeError?.[1] ?? "template",
      detail:
        scopeError !== null
          ? "A template sees only what templatefile is given. Variables, locals and resources from the surrounding configuration are not in scope, which is the difference people trip over when moving an inline string into a template file."
          : r.error,
      fix:
        scopeError !== null
          ? `Add ${scopeError[1]} to the map you pass, above the --- line.`
          : "Check the directive spelling: the set is if, else, else if, endif, for and endfor.",
    });

    // A missing name that looks like a shell variable is almost always a shell
    // script or a compose file pasted in whole, not a forgotten map entry. This
    // lives here rather than after a successful render because the render is
    // exactly what fails in that case.
    const name = scopeError?.[1];
    if (name !== undefined && (/^[A-Z][A-Z0-9_]*$/.test(name) || SHELLISH.has(name))) {
      findings.push({
        id: "TF_TPL_SHELL_COLLISION",
        severity: "high",
        lens: "validity",
        title: `\${${name}} looks like shell syntax rather than a template variable`,
        resource: name,
        detail:
          "A shell script, a Docker Compose file or a systemd unit in a template is the usual cause. ${HOME} means one thing to the shell and another to Terraform, which tries to resolve it as a template variable and fails before the file is ever written.",
        fix: `Escape it as $$\{${name}\}, which passes a literal \${${name}} through to the rendered output for the shell to expand later.`,
      });
    }

    return {
      verdict: { ok: false, title: "Could not render", detail: r.error },
      findings,
      formatted: workings(p),
      formattedLabel: "Variables",
      formattedApply: false,
    };
  }

  const usedDirectives = [...template.matchAll(/%\{\s*~?\s*(\w+)/g)].map((m) => m[1]!);
  if (usedDirectives.includes("for") && !template.includes("~")) {
    findings.push({
      id: "TF_TPL_NO_TRIM",
      severity: "medium",
      lens: "validity",
      title: "A for directive with no ~ leaves a blank line for every iteration",
      resource: "%{ for }",
      detail:
        "The newline after %{ for ... } is part of the template, so it is emitted on every pass. In a generated config file that is a blank line between every entry, and in a JSON document it is usually a syntax error.",
      fix: "Write %{ for x in xs ~} so the directive's own line is removed, and %{ endfor ~} likewise.",
    });
  }

  // There is deliberately no shell-collision check here. If the name is not in
  // the map the render has already failed, and that branch reports it; if the
  // name IS in the map it is a template variable rather than a collision. A
  // check in this position could never fire.

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "high" && f.severity !== "critical"),
      title: `${r.output!.split("\n").length} line${r.output!.split("\n").length === 1 ? "" : "s"} rendered`,
      detail:
        "This is exactly what templatefile would produce for the same template and map. Nothing was read from disk, because there is no disk here.",
    },
    findings,
    formatted: r.output!,
    formattedLabel: "Rendered",
    formattedNote:
      "Trailing whitespace is preserved. If the output looks wrong by one newline, the ~ markers are what control that.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 5. count and for_each expansion
// ---------------------------------------------------------------------------

export const calculateExpansion = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "calculate",
      "Paste resource or module blocks that use count or for_each, with any variables they need bound above.",
    );
  }

  // Anything before the first block header is treated as bindings.
  const firstBlock = src.search(/^\s*(resource|data|module)\s+"/m);
  const bindings = firstBlock === -1 ? "" : src.slice(0, firstBlock);
  const config = firstBlock === -1 ? src : src.slice(firstBlock);

  const p = prepare(bindings);
  const findings: Finding[] = [...p.findings];

  const blocks: HclBlock[] = [];
  for (const top of parseHcl(config)) {
    for (const type of ["resource", "data", "module"]) {
      if (top.type === type) blocks.push(top);
      blocks.push(...descendants(top, type).filter((b) => b !== top));
    }
  }

  const expanded = blocks.filter(
    (b) => attr(b, "count") !== undefined || attr(b, "for_each") !== undefined,
  );

  if (expanded.length === 0) {
    return {
      verdict: {
        ok: false,
        title: blocks.length === 0 ? "No blocks found" : "Nothing uses count or for_each",
        detail:
          blocks.length === 0
            ? "Paste resource, data or module blocks. Bindings for any variables they use go above them."
            : `${blocks.length} block${blocks.length === 1 ? "" : "s"} found and none is expanded, so each creates exactly one object.`,
      },
      findings,
      formatted: workings(p),
      formattedLabel: "Bound values",
      formattedApply: false,
    };
  }

  const rows: string[] = [];
  let total = 0;
  let unknown = 0;

  for (const b of expanded) {
    const address =
      b.type === "module"
        ? `module.${b.labels[0] ?? "?"}`
        : `${b.type === "data" ? "data." : ""}${b.labels[0] ?? "?"}.${b.labels[1] ?? "?"}`;
    const countAttr = attr(b, "count");
    const forEach = attr(b, "for_each");
    const meta = countAttr ?? forEach!;
    const kind = countAttr !== undefined ? "count" : "for_each";

    const r = evaluateExpression(meta.raw, p.scope);
    for (const w of r.warnings) if (!p.warnings.includes(w)) p.warnings.push(w);

    if (r.error !== undefined) {
      unknown++;
      rows.push(`${address.padEnd(44)} ${kind.padEnd(9)} ?`);
      findings.push({
        id: "TF_EXPANSION_UNKNOWN",
        severity: "medium",
        lens: "validity",
        title: `${address}: the ${kind} expression cannot be worked out from what is bound`,
        resource: address,
        line: b.line,
        detail: `${r.error} In a real plan this is what "known after apply" means: Terraform cannot count the instances either, so it cannot tell you what it will do until it applies.`,
        fix: "Bind the values it depends on above the blocks, if you want the number here.",
      });
      continue;
    }

    const v = r.value!;
    let n: number;
    if (kind === "count") {
      if (typeof v !== "number") {
        unknown++;
        findings.push({
          id: "TF_EXPANSION_COUNT_TYPE",
          severity: "high",
          lens: "validity",
          title: `${address}: count is not a number`,
          resource: address,
          line: b.line,
          detail: `count evaluated to ${JSON.stringify(v)}. Terraform requires a whole number, and a bool is not converted for you.`,
          fix: "Use count = condition ? 1 : 0 for the conditional form.",
        });
        rows.push(`${address.padEnd(44)} ${kind.padEnd(9)} ?`);
        continue;
      }
      n = v;
    } else if (Array.isArray(v)) {
      n = v.length;
    } else if (v !== null && typeof v === "object") {
      n = Object.keys(v).length;
    } else {
      unknown++;
      findings.push({
        id: "TF_EXPANSION_FOREACH_TYPE",
        severity: "high",
        lens: "validity",
        title: `${address}: for_each needs a map or a set of strings`,
        resource: address,
        line: b.line,
        detail: `for_each evaluated to ${JSON.stringify(v)}. A list is rejected outright, because a list has positions rather than keys, and positions are what for_each exists to avoid.`,
        fix: "Wrap a list in toset(), or build a map with a for expression.",
      });
      rows.push(`${address.padEnd(44)} ${kind.padEnd(9)} ?`);
      continue;
    }

    total += n;
    rows.push(`${address.padEnd(44)} ${kind.padEnd(9)} ${n}`);

    if (n === 0) {
      findings.push({
        id: "TF_EXPANSION_ZERO",
        severity: "medium",
        lens: "reliability",
        title: `${address} expands to nothing`,
        resource: address,
        line: b.line,
        detail:
          "That is legal and it means the resource is not created. If instances already exist, this plan destroys all of them, which is the shape of an accidental teardown when a variable comes through empty.",
        fix: "Check the value it depends on is what you meant, especially in CI where a missing variable can arrive as an empty collection.",
      });
    }
  }

  findings.push(...warningFindings(p.warnings));

  if (total > 100) {
    findings.push({
      id: "TF_EXPANSION_LARGE",
      severity: "medium",
      lens: "cost",
      title: `${total} instances from ${expanded.length} block${expanded.length === 1 ? "" : "s"}`,
      resource: "total",
      detail:
        "Terraform applies ten resources at a time by default. At this size the apply is bounded by that and by the provider's API rate limit, and a single failure part-way leaves the rest un-applied.",
      fix:
        "Raise -parallelism only after checking the provider's rate limits, since the usual result of raising it is throttling and retries rather than speed.",
    });
  }

  return {
    verdict: {
      ok: unknown === 0 && findings.every((f) => f.severity !== "high"),
      title: `${total} instance${total === 1 ? "" : "s"} from ${expanded.length} block${
        expanded.length === 1 ? "" : "s"
      }${unknown > 0 ? `, ${unknown} unknown` : ""}`,
      detail:
        "This is the number of objects the plan creates, which is what apply time and the blast radius both follow, not the number of blocks in the file.",
    },
    findings,
    formatted: [
      ...(p.steps.length > 0 ? [workings(p)!, "-".repeat(40)] : []),
      `address${" ".repeat(37)} meta      instances`,
      ...rows,
    ].join("\n"),
    formattedLabel: "Expansion",
    formattedApply: false,
  };
};

/** Exported for the page that lists what the playground can do. */
export const FUNCTION_NAMES = Object.keys(FUNCTIONS).sort();
