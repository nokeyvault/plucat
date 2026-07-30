// Two Docker tools that the linter deliberately does not cover.
//
// `dockerfile.ts` answers "is this Dockerfile going to hurt me", one rule at a
// time. These two answer questions about STRUCTURE instead, where the useful
// output is a picture of how the pieces relate rather than a list of rules:
//
//   analyzeMultiStage  - the stage graph. Which stages reach the final image,
//                        which are dead, and which COPY --from targets do not
//                        resolve. The build error for a bad --from names the
//                        stage, not the line, which is why a graph helps.
//   analyzeDockerignore - .dockerignore is NOT .gitignore. The two files look
//                        identical and differ in the one place people rely on:
//                        re-including a path under an excluded directory.
//
// Neither runs Docker and neither reads your context directory. Everything is
// derived from the text pasted in, in the browser.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseDockerfile, toStages, type Stage } from "./dockerfile";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

// ---------------------------------------------------------------------------
// Multi-stage build analyzer
// ---------------------------------------------------------------------------

/** Every `--from=X` in an instruction's arguments. */
const copyFroms = (args: string): string[] =>
  [...args.matchAll(/--from=([^\s]+)/g)].map((m) => m[1]!);

/** A --from target that is a registry image rather than a stage name. */
const looksLikeImage = (target: string): boolean =>
  target.includes("/") || target.includes(":") || target === "scratch";

/** Which stages does this stage depend on, by name or by index? */
const dependsOn = (stage: Stage, byName: Map<string, number>): Set<number> => {
  const out = new Set<number>();
  const consider = (target: string) => {
    const named = byName.get(target.toLowerCase());
    if (named !== undefined) out.add(named);
    else if (/^\d+$/.test(target)) out.add(Number(target));
  };
  // A stage inherits from its own base image when that base is another stage.
  consider(stage.from.split(/\s/)[0] ?? "");
  for (const instruction of stage.instructions) {
    for (const target of copyFroms(instruction.args)) consider(target);
    // RUN --mount=from=builder is the same dependency by a different spelling.
    for (const m of instruction.args.matchAll(/--mount=[^\s]*\bfrom=([^\s,]+)/g)) {
      consider(m[1]!);
    }
  }
  return out;
};

export const analyzeMultiStage = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("analyze", "Paste a Dockerfile with more than one FROM.");
  }

  const { instructions, error } = parseDockerfile(src);
  if (error) {
    return {
      verdict: {
        ok: false,
        title: "No instructions found",
        detail: "Every line is blank or a comment. A Dockerfile needs a FROM.",
      },
      findings: [],
    };
  }

  const stages = toStages(instructions);
  if (stages.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No FROM instruction",
        detail:
          "There are instructions but no FROM, so there are no build stages to graph.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const byName = new Map<string, number>();
  for (const [i, stage] of stages.entries()) {
    // A stage whose name is just its index has no alias.
    if (stage.name !== String(i)) {
      if (byName.has(stage.name.toLowerCase())) {
        add({
          id: "DOCKER_STAGE_NAME_REUSED",
          severity: "high",
          lens: "validity",
          title: `Two stages are both named ${stage.name}`,
          resource: `stage ${i}`,
          line: stage.line,
          detail:
            "A COPY --from that names this stage resolves to one of them and nothing tells you which. Docker does not reject the file, so the build succeeds and copies from a stage you did not mean.",
          fix: "Give each stage a distinct alias.",
          evidence: buildExcerpt(src, stage.line),
        });
      }
      byName.set(stage.name.toLowerCase(), i);
    }
  }

  const deps = stages.map((s) => dependsOn(s, byName));

  // --- unresolved --from targets -------------------------------------------

  for (const [i, stage] of stages.entries()) {
    for (const instruction of stage.instructions) {
      for (const target of copyFroms(instruction.args)) {
        const asName = byName.get(target.toLowerCase());
        const asIndex = /^\d+$/.test(target) ? Number(target) : undefined;
        const resolved = asName ?? asIndex;

        if (resolved === undefined) {
          if (looksLikeImage(target)) continue; // --from=nginx:alpine is legal.
          add({
            id: "DOCKER_COPY_FROM_UNKNOWN",
            severity: "critical",
            lens: "validity",
            title: `COPY --from=${target} names no stage in this file`,
            resource: `stage ${stage.name}`,
            line: instruction.line,
            detail:
              "Docker treats an unrecognised --from as an image reference and tries to pull it, so the error you get is a registry failure rather than a typo report. That sends people looking at their credentials instead of at the stage name.",
            fix: `Check the alias against the FROM lines. Stage names here: ${
              [...byName.keys()].join(", ") || "none, only indices"
            }.`,
            evidence: buildExcerpt(src, instruction.line),
          });
          continue;
        }

        if (resolved >= i) {
          add({
            id: "DOCKER_COPY_FROM_FORWARD",
            severity: "critical",
            lens: "validity",
            title:
              resolved === i
                ? `Stage ${stage.name} copies from itself`
                : `Stage ${stage.name} copies from a stage defined below it`,
            resource: `stage ${stage.name}`,
            line: instruction.line,
            detail:
              "A stage can only copy from a stage that appears earlier in the file. Ordering is not inferred from the dependency, it is the file order.",
            fix: "Move the stage being copied from above this one.",
            evidence: buildExcerpt(src, instruction.line),
          });
        }
      }
    }
  }

  // --- reachability from the final stage -----------------------------------

  const last = stages.length - 1;
  const reachable = new Set<number>([last]);
  const queue = [last];
  while (queue.length > 0) {
    const at = queue.pop()!;
    for (const dep of deps[at] ?? []) {
      if (dep >= 0 && dep < stages.length && !reachable.has(dep)) {
        reachable.add(dep);
        queue.push(dep);
      }
    }
  }

  for (const [i, stage] of stages.entries()) {
    if (reachable.has(i)) continue;
    add({
      id: "DOCKER_STAGE_UNREACHABLE",
      severity: "medium",
      lens: "cost",
      title: `Stage ${stage.name} is never used`,
      resource: `stage ${stage.name}`,
      line: stage.line,
      detail:
        "Nothing copies from it and the final stage does not build on it. With BuildKit it is skipped entirely, so it costs nothing at build time and is dead weight in the file. Without BuildKit, or with --target set past it, it does get built.",
      fix:
        "Delete it, or if it is a --target used by CI, say so in a comment so the next reader does not delete it.",
      evidence: buildExcerpt(src, stage.line),
    });
  }

  // --- secrets in a discarded stage ----------------------------------------
  //
  // The point of this finding is the opposite of the obvious one. An ARG or ENV
  // secret in a stage that never reaches the final image is NOT in the shipped
  // image, and telling people it is would be wrong. What is true is narrower
  // and less known: it is in the build cache, and `--target` reaches it.

  // No word boundary on the left: the names people actually use are NPM_TOKEN
  // and AWS_SECRET_ACCESS_KEY, and `\btoken\b` matches neither, because an
  // underscore is a word character so there is no boundary before TOKEN.
  const SECRET = /(pass(word|wd)?|secret|token|api[_-]?key|private[_-]?key|credential)/i;
  for (const [i, stage] of stages.entries()) {
    if (i === last) continue; // The linter already covers the final image.
    for (const instruction of stage.instructions) {
      if (instruction.name !== "ARG" && instruction.name !== "ENV") continue;
      // No value means it is passed at build time, which is the correct shape.
      if (!instruction.args.includes("=")) continue;
      // Test the KEYS only. Testing the whole argument would trip on a value
      // that happens to contain the word, and the value is the thing we most
      // want to keep out of the finding.
      const keys = [...instruction.args.matchAll(/(?:^|\s)([A-Za-z_][\w.-]*)=/g)]
        .map((m) => m[1]!);
      if (!keys.some((k) => SECRET.test(k))) continue;
      const key = keys.find((k) => SECRET.test(k))!;
      add({
        id: "DOCKER_SECRET_IN_BUILDER",
        severity: "high",
        lens: "security",
        // The key, never the value. The same rule as the linter: an excerpt
        // here would put the credential straight back into the output.
        title: `${instruction.name} ${key} in stage ${stage.name}, which is discarded`,
        resource: key,
        line: instruction.line,
        detail:
          "This stage is not in the final image, so the value is not shipped. It is still written to the build cache layer, and anyone who runs the build with --target on this stage gets a runnable image containing it.",
        fix:
          "Use RUN --mount=type=secret so the value is never written to a layer at all, rather than relying on the stage being thrown away.",
        evidence: `${instruction.name} ${key}=<redacted>`,
      });
      break; // One per stage. The point is made.
    }
  }

  const dead = stages.length - reachable.size;
  const chain = [...reachable].sort((a, b) => a - b).map((i) => stages[i]!.name);

  return {
    verdict:
      stages.length === 1
        ? {
            ok: true,
            title: "Single-stage build",
            detail:
              "One FROM, so there is no stage graph. A second stage is worth adding when the build needs a compiler or a package manager that the runtime does not.",
          }
        : {
            ok: findings.every((f) => f.severity !== "critical"),
            title: `${stages.length} stages, ${reachable.size} reach the final image`,
            detail:
              dead === 0
                ? `Build chain: ${chain.join(" -> ")}. Every stage contributes.`
                : `Build chain: ${chain.join(" -> ")}. ${dead} stage${
                    dead === 1 ? " is" : "s are"
                  } not reached from the final stage.`,
          },
    findings,
    formatted: stages
      .map((s, i) => {
        const marks = [
          i === last ? "final" : reachable.has(i) ? "used" : "unused",
          ...[...(deps[i] ?? [])]
            .filter((d) => d >= 0 && d < stages.length)
            .map((d) => `from ${stages[d]!.name}`),
        ];
        return `${i}  ${s.name.padEnd(14)} ${s.from.padEnd(28)} (${marks.join(", ")})`;
      })
      .join("\n"),
    formattedLabel: "Stage graph",
    formattedNote:
      "Read top to bottom. A stage can only copy from one above it.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// .dockerignore checker
// ---------------------------------------------------------------------------

/**
 * The rule that makes .dockerignore different from .gitignore.
 *
 * git will not look inside an excluded directory, so `!secrets/keep.txt` after
 * `secrets/` does nothing. Docker evaluates every pattern against every path
 * and takes the LAST match, so the same pair does re-include the file. People
 * carry the git habit across and are surprised in both directions.
 */
export const analyzeDockerignore = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("check", "Paste a .dockerignore file.");
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  interface Pat {
    text: string;
    negated: boolean;
    line: number;
  }

  const patterns: Pat[] = [];
  src.split("\n").forEach((raw, i) => {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) return;
    patterns.push({
      text: text.startsWith("!") ? text.slice(1) : text,
      negated: text.startsWith("!"),
      line: i + 1,
    });
  });

  if (patterns.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No patterns",
        detail:
          "Every line is blank or a comment, so the whole build context is sent to the daemon.",
      },
      findings: [],
    };
  }

  const literal = new Set(patterns.filter((p) => !p.negated).map((p) => p.text));
  const norm = (t: string) => t.replace(/^\.\//, "").replace(/\/+$/, "");
  const covered = new Set([...literal].map(norm));

  for (const p of patterns) {
    // --- a leading slash is not an anchor here ------------------------------
    if (p.text.startsWith("/")) {
      add({
        id: "DOCKERIGNORE_LEADING_SLASH",
        severity: "medium",
        lens: "validity",
        title: `A leading slash on ${p.text} does not anchor the pattern`,
        resource: p.text,
        line: p.line,
        detail:
          "Every .dockerignore pattern is already relative to the context root, and the leading slash is stripped before matching. In .gitignore it means something, which is where the habit comes from.",
        fix: `Write ${p.text.replace(/^\/+/, "")}.`,
      });
    }

    // --- a negation that no earlier pattern excludes ------------------------
    if (p.negated) {
      const earlier = patterns.filter(
        (q) => !q.negated && q.line < p.line,
      );
      const path = norm(p.text);
      const shadowed = earlier.some((q) => {
        const base = norm(q.text);
        return (
          base === path ||
          path.startsWith(`${base}/`) ||
          base === "*" ||
          base === "**"
        );
      });
      if (!shadowed) {
        add({
          id: "DOCKERIGNORE_NEGATION_NO_MATCH",
          severity: "low",
          lens: "validity",
          title: `!${p.text} re-includes something nothing excluded`,
          resource: `!${p.text}`,
          line: p.line,
          detail:
            "Order decides the result and the last matching pattern wins, so a negation only does work when an exclusion above it matched the same path. This one has nothing above it to undo.",
          fix:
            "Either remove the line, or move it below the exclusion it is meant to undo.",
        });
      }
    }
  }

  // --- the two entries almost every context wants ---------------------------

  const has = (name: string) =>
    [...covered].some((c) => c === name || c === `**/${name}`);

  if (!has(".git")) {
    add({
      id: "DOCKERIGNORE_NO_GIT",
      severity: "medium",
      lens: "cost",
      title: ".git is not excluded",
      resource: ".git",
      detail:
        "The whole history is uploaded to the daemon on every build, which is usually the largest single thing in the context and is never needed inside the image. On a repository with any age it dominates the build's upload time.",
      fix: "Add a .git line.",
    });
  }

  if (!has("node_modules") && !literal.has("**/node_modules")) {
    add({
      id: "DOCKERIGNORE_NO_NODE_MODULES",
      severity: "low",
      lens: "cost",
      title: "node_modules is not excluded",
      resource: "node_modules",
      detail:
        "If the project is not a Node project this does not apply. If it is, a local node_modules is both slow to upload and wrong to copy, because it may hold binaries built for a different platform than the image.",
      fix: "Add node_modules, and install inside the build instead.",
    });
  }

  // --- excluding the Dockerfile itself --------------------------------------

  for (const p of patterns) {
    if (p.negated) continue;
    const base = norm(p.text).toLowerCase();
    if (base === "dockerfile" || base === "*" || base === "**") {
      add({
        id: "DOCKERIGNORE_EXCLUDES_DOCKERFILE",
        severity:
          base === "dockerfile" ? "medium" : "high",
        lens: "validity",
        title:
          base === "dockerfile"
            ? "The Dockerfile itself is excluded"
            : `${p.text} excludes everything, including the Dockerfile`,
        resource: p.text,
        line: p.line,
        detail:
          "The classic builder always reads the Dockerfile regardless, so this looks harmless. BuildKit honours the exclusion for COPY, so any instruction that copies the Dockerfile in fails with a file-not-found that names a file you can see in the directory.",
        fix:
          base === "dockerfile"
            ? "Remove the line unless you are certain nothing copies it."
            : `Follow ${p.text} with the negations for what the build actually needs, and check that the Dockerfile is among them if anything copies it.`,
      });
      break;
    }
  }

  const negations = patterns.filter((p) => p.negated).length;

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical" && f.severity !== "high"),
      title: `${patterns.length} pattern${patterns.length === 1 ? "" : "s"}, ${negations} negation${
        negations === 1 ? "" : "s"
      }`,
      detail:
        negations > 0
          ? "The last pattern that matches a path decides. Unlike .gitignore, a negation can re-include a file inside an excluded directory."
          : "No negations, so every pattern is a plain exclusion and order does not matter.",
    },
    findings,
    formatted: patterns
      .map(
        (p, i) =>
          `${String(i + 1).padStart(3)}  ${p.negated ? "include" : "exclude"}  ${p.text}`,
      )
      .join("\n"),
    formattedLabel: "Patterns in evaluation order",
    formattedNote: "Last match wins, so a later line overrides an earlier one.",
    formattedApply: false,
  };
};
