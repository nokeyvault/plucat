// Three tools about the build, rather than about the running container.
//
//   generateCacheMounts   - RUN --mount=type=cache. The payoff is large and the
//                           two things that stop it working are both invisible:
//                           Debian's apt hooks DELETE the cache directory, and
//                           the cache lives in the builder rather than in the
//                           image, so a fresh CI runner starts cold.
//   generateSecretMounts  - RUN --mount=type=secret. The point is that the value
//                           never enters a layer, which ARG and ENV cannot say.
//   testDockerignorePattern - Docker matches with Go's filepath.Match plus `**`
//                           and `!`, which is NOT the glob dialect a browser or
//                           a shell uses. The divergences are named rather than
//                           papered over.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const codeLines = (src: string): { text: string; line: number }[] =>
  src.split("\n").flatMap((raw, i) => {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) return [];
    return [{ text, line: i + 1 }];
  });

// ---------------------------------------------------------------------------
// 1. Cache mounts
// ---------------------------------------------------------------------------

interface CacheRecipe {
  match: RegExp;
  target: string;
  what: string;
  /** Extra lines the package manager needs before a cache mount does anything. */
  prelude?: string[];
  note?: string;
}

const CACHE_RECIPES: CacheRecipe[] = [
  {
    match: /\bapt-get\s+install\b/,
    target: "/var/cache/apt",
    what: "apt",
    prelude: ["RUN rm -f /etc/apt/apt.conf.d/docker-clean \\", "  && echo 'Binary::apt::APT::Keep-Downloaded-Packages \"true\";' > /etc/apt/apt.conf.d/keep-cache"],
    note:
      "The Debian and Ubuntu base images ship /etc/apt/apt.conf.d/docker-clean, which deletes the downloaded .deb files after every install. A cache mount over /var/cache/apt does nothing at all until that file is removed, which is why most attempts at this quietly have no effect.",
  },
  { match: /\bapk\s+add\b/, target: "/var/cache/apk", what: "apk", note: "Drop --no-cache when you add a cache mount: the two are opposites, and --no-cache wins." },
  { match: /\bpip\s+install\b/, target: "/root/.cache/pip", what: "pip", note: "Drop --no-cache-dir for the same reason." },
  { match: /\bnpm\s+(ci|install)\b/, target: "/root/.npm", what: "npm" },
  { match: /\byarn\s+install\b/, target: "/usr/local/share/.cache/yarn", what: "yarn" },
  { match: /\bgo\s+(build|mod|install|test)\b/, target: "/root/.cache/go-build", what: "the Go build cache" },
  { match: /\bcargo\s+(build|install|fetch)\b/, target: "/usr/local/cargo/registry", what: "cargo" },
  { match: /\bmvn\b/, target: "/root/.m2", what: "Maven" },
  { match: /\bgradle\b/, target: "/root/.gradle", what: "Gradle" },
  { match: /\bcomposer\s+install\b/, target: "/root/.composer/cache", what: "Composer" },
];

export const generateCacheMounts = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("generate", "Paste the RUN lines that install dependencies.");
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];
  let matched = 0;

  for (const { text, line } of codeLines(src)) {
    if (!/^RUN\b/i.test(text)) continue;
    const recipe = CACHE_RECIPES.find((r) => r.match.test(text));
    if (recipe === undefined) continue;

    matched++;
    const body = text.replace(/^RUN\s+/i, "");
    const id = recipe.what.replace(/[^a-z]/gi, "").toLowerCase();

    if (recipe.prelude !== undefined) out.push(...recipe.prelude, "");
    out.push(
      `RUN --mount=type=cache,target=${recipe.target},sharing=locked,id=${id} \\`,
      `    ${body}`,
      "",
    );

    if (recipe.note !== undefined) {
      add({
        id: recipe.prelude === undefined ? "DOCKER_CACHE_FLAG_CONFLICT" : "DOCKER_CACHE_APT_CLEAN",
        severity: recipe.prelude === undefined ? "high" : "critical",
        lens: "reliability",
        title:
          recipe.prelude === undefined
            ? `The no-cache flag on this ${recipe.what} command defeats the cache mount`
            : "The Debian base images delete the apt cache after every install",
        resource: recipe.what,
        line,
        detail: recipe.note,
        fix:
          recipe.prelude === undefined
            ? `Remove the no-cache flag from the ${recipe.what} command when you add the mount.`
            : "The two lines added above the RUN turn that off. Without them the mount is there and holds nothing.",
        evidence: buildExcerpt(src, line),
      });
    }
  }

  if (matched === 0) {
    return {
      verdict: {
        ok: false,
        title: "No package manager commands found",
        detail:
          "Looking for a RUN line using apt-get, apk, pip, npm, yarn, go, cargo, mvn, gradle or composer. A cache mount is only worth adding where a tool downloads the same things every build.",
      },
      findings,
    };
  }

  add({
    id: "DOCKER_CACHE_NOT_IN_IMAGE",
    severity: "high",
    lens: "reliability",
    title: "A cache mount lives in the BUILDER, not in the image and not in the layer",
    resource: "type=cache",
    detail:
      "Nothing written to the mount is in the built image, which is the point: the downloads never become a layer. It also means the cache belongs to the machine that ran the build. A fresh CI runner starts cold every time, so the speed-up you measured locally is not the speed-up CI gets.",
    fix:
      "For CI, use a persistent builder, or export the cache with --cache-to and --cache-from to a registry. A cache mount alone does nothing for an ephemeral runner.",
  });

  add({
    id: "DOCKER_CACHE_SHARING_MODE",
    severity: "medium",
    lens: "reliability",
    title: "sharing=locked serialises concurrent builds through this mount",
    resource: "sharing",
    detail:
      "The default is shared, which lets parallel builds write the same directory at once. Most package managers are not safe under that and produce corrupt partial downloads that then persist in the cache. locked makes the second build wait; private gives each its own copy.",
    fix:
      "Keep locked for anything with a package database. Use shared only where the tool is documented as safe for concurrent writers.",
  });

  add({
    id: "DOCKER_CACHE_ID_SCOPING",
    severity: "info",
    lens: "reliability",
    title: "id= is what separates one project's cache from another's",
    resource: "id",
    detail:
      "Without an id, the cache key is the target path, so every image built on that machine with a /root/.npm mount shares one directory. That is usually fine and occasionally not, when two projects need different registries or different lockfile states.",
    fix: "Give the id a project prefix when the builder is shared across unrelated repositories.",
  });

  add({
    id: "DOCKER_CACHE_NEEDS_BUILDKIT",
    severity: "info",
    lens: "validity",
    title: "This needs BuildKit, which has been the default since Docker 23",
    resource: "BuildKit",
    detail:
      "On an older daemon, or with DOCKER_BUILDKIT=0, the --mount flag is a syntax error rather than an ignored option, so the build fails outright. A # syntax=docker/dockerfile:1 line at the top pins the frontend and makes the requirement explicit.",
    fix: "Add # syntax=docker/dockerfile:1 as the first line of the Dockerfile.",
  });

  return {
    verdict: {
      ok: findings.every((f) => f.severity !== "critical"),
      title: `${matched} command${matched === 1 ? "" : "s"} worth caching`,
      detail:
        "The cache is per-builder, so measure the effect where the build actually runs rather than on your laptop.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "With cache mounts",
    formattedNote: "Nothing written to a cache mount ends up in the image.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Secret mounts
// ---------------------------------------------------------------------------

const SECRET_HINT =
  /(token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|npmrc|netrc|pip\.conf)/i;

export const generateSecretMounts = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "Paste the ARG, ENV or RUN lines that currently carry a credential into the build.",
    );
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];
  const secrets = new Set<string>();

  for (const { text, line } of codeLines(src)) {
    const argOrEnv = /^(ARG|ENV)\s+([A-Za-z_][\w]*)\s*(=.*)?$/i.exec(text);
    if (argOrEnv !== null && SECRET_HINT.test(argOrEnv[2]!)) {
      const name = argOrEnv[2]!;
      secrets.add(name);
      add({
        id: argOrEnv[1]!.toUpperCase() === "ARG" ? "DOCKER_SECRET_ARG_IN_HISTORY" : "DOCKER_SECRET_ENV_IN_IMAGE",
        severity: "critical",
        lens: "security",
        title:
          argOrEnv[1]!.toUpperCase() === "ARG"
            ? `ARG ${name} is recorded in the image history`
            : `ENV ${name} is in the image and in every container from it`,
        resource: name,
        line,
        detail:
          argOrEnv[1]!.toUpperCase() === "ARG"
            ? "A build argument's value is stored in the image metadata, so docker history shows it to anybody who can pull the image. Deleting the file it wrote in a later layer changes nothing, because the ARG itself is the record."
            : "An ENV is baked into the image config, readable with docker inspect and present in the environment of every container started from it. There is no later instruction that removes it.",
        fix: `Use RUN --mount=type=secret,id=${name.toLowerCase()} instead. The value is a file inside that one RUN and is in no layer and no metadata.`,
        // The line itself, redacted. An excerpt here would put the credential
        // straight back into the output of a tool about not leaking it.
        evidence: `${argOrEnv[1]!.toUpperCase()} ${name}=<redacted>`,
      });
      continue;
    }

    // A RUN that reads a credential-shaped file or env var.
    if (/^RUN\b/i.test(text)) {
      for (const m of text.matchAll(/\$\{?([A-Za-z_][\w]*)\}?/g)) {
        if (SECRET_HINT.test(m[1]!)) secrets.add(m[1]!);
      }
      if (/\.npmrc|\.netrc|id_rsa|\.pem\b/.test(text)) secrets.add("credentials_file");
    }
  }

  if (secrets.size === 0) {
    return {
      verdict: {
        ok: true,
        title: "Nothing here looks like a build-time credential",
        detail:
          "Looking for an ARG or ENV whose name suggests a secret, or a RUN reading one. If a build needs a credential and none of those match, name it here and the mount below is the shape to use.",
      },
      findings,
      formatted: `# The general shape:\nRUN --mount=type=secret,id=mytoken \\\n    TOKEN="$(cat /run/secrets/mytoken)" ./do-the-thing\n\n# Then build with:\n#   docker build --secret id=mytoken,src=./token.txt .\n#   docker build --secret id=mytoken,env=TOKEN .`,
      formattedLabel: "Secret mount",
      formattedApply: false,
    };
  }

  for (const name of secrets) {
    const id = name.toLowerCase();
    out.push(
      `RUN --mount=type=secret,id=${id} \\`,
      `    ${name}="$(cat /run/secrets/${id})" \\`,
      `    && your-command-here`,
      "",
    );
  }
  out.push(
    "# Build with either of:",
    ...[...secrets].map((n) => `#   docker build --secret id=${n.toLowerCase()},src=./${n.toLowerCase()}.txt .`),
    ...[...secrets].map((n) => `#   docker build --secret id=${n.toLowerCase()},env=${n} .`),
  );

  add({
    id: "DOCKER_SECRET_MOUNT_PATH",
    severity: "info",
    lens: "validity",
    title: "The secret appears at /run/secrets/ID, not as an environment variable",
    resource: "/run/secrets",
    detail:
      "It is a file, present only for the duration of that one RUN instruction. Reading it into a shell variable inside the same RUN is fine; exporting it, or writing it anywhere under the build context, puts it straight back into a layer.",
    fix:
      "Read it where it is used and let it go out of scope with the instruction. Never cat it into a file the build then copies.",
  });

  add({
    id: "DOCKER_SECRET_ROTATE_ANYWAY",
    severity: "high",
    lens: "security",
    title: "Anything already built with the value in an ARG or ENV is leaked",
    resource: "rotation",
    detail:
      "Changing the Dockerfile does not change the images already pushed. Every tag built while the credential was in the history still carries it, and registry garbage collection does not remove a manifest anybody has pulled.",
    fix: "Rotate the credential, then rebuild. Fixing the Dockerfile is the second step, not the first.",
  });

  add({
    id: "DOCKER_SECRET_NEEDS_BUILDKIT",
    severity: "info",
    lens: "validity",
    title: "This needs BuildKit, and fails loudly without it",
    resource: "BuildKit",
    detail:
      "With DOCKER_BUILDKIT=0 the --mount flag is a syntax error, so the build stops rather than silently building without the secret. That is the good failure mode.",
    fix: "Add # syntax=docker/dockerfile:1 at the top of the Dockerfile.",
  });

  return {
    verdict: {
      ok: false,
      title: `${secrets.size} build-time credential${secrets.size === 1 ? "" : "s"}`,
      detail:
        "A secret mount keeps the value out of every layer and out of the image metadata. It does nothing about images already built.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "With secret mounts",
    formattedNote: "The value exists as a file only during that one RUN.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. .dockerignore pattern matching
// ---------------------------------------------------------------------------

/**
 * Compile one .dockerignore pattern to a regex, following Go's filepath.Match
 * as moby/patternmatcher extends it:
 *
 *   *   any run of characters EXCEPT the separator
 *   ?   exactly one character except the separator
 *   **  any number of path segments, separator included
 *   []  a character class, as in Go
 *
 * Brace expansion, {a,b}, is NOT supported, which is the divergence people hit
 * because most shells and most JavaScript glob libraries do support it.
 */
export const compilePattern = (pattern: string): RegExp | undefined => {
  // A leading slash is stripped: every pattern is relative to the context root.
  let p = pattern.replace(/^\/+/, "").replace(/\/+$/, "");
  let out = "";
  let i = 0;
  while (i < p.length) {
    const ch = p[i]!;
    if (p.startsWith("**", i)) {
      // `**/` matches zero or more segments; a trailing `**` matches the rest.
      if (p.startsWith("**/", i)) {
        out += "(?:[^/]*/)*";
        i += 3;
        continue;
      }
      out += ".*";
      i += 2;
      continue;
    }
    if (ch === "*") {
      out += "[^/]*";
      i++;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    if (ch === "[") {
      const close = p.indexOf("]", i + 1);
      if (close === -1) return undefined; // Go rejects an unterminated class.
      out += p.slice(i, close + 1).replace(/\\/g, "\\\\");
      i = close + 1;
      continue;
    }
    out += ch.replace(/[.+^${}()|\\]/g, "\\$&");
    i++;
  }
  try {
    // A pattern matches the path itself and, if it names a directory, its
    // children. That is why the trailing group is here.
    return new RegExp(`^${out}(?:/.*)?$`);
  } catch {
    return undefined;
  }
};

export const testDockerignorePattern = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "test",
      "Put the .dockerignore patterns above a line of three dashes, and one file path per line below it.",
    );
  }

  const lines = src.split("\n");
  const at = lines.findIndex((l) => l.trim() === "---");
  if (at === -1) {
    return {
      verdict: {
        ok: false,
        title: "No separator",
        detail:
          "Put the patterns above a line containing only three dashes, and the paths you want to test below it.",
      },
      findings: [],
    };
  }

  const patterns = lines
    .slice(0, at)
    .map((raw, i) => ({ text: raw.trim(), line: i + 1 }))
    .filter((p) => p.text !== "" && !p.text.startsWith("#"));
  const paths = lines
    .slice(at + 1)
    .map((raw) => raw.trim().replace(/^\.\//, ""))
    .filter((p) => p !== "" && !p.startsWith("#"));

  if (patterns.length === 0 || paths.length === 0) {
    return {
      verdict: {
        ok: false,
        title: patterns.length === 0 ? "No patterns" : "No paths to test",
        detail: "Both halves are needed: patterns above the separator, paths below.",
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  const compiled = patterns.map((p) => {
    const negated = p.text.startsWith("!");
    const body = negated ? p.text.slice(1) : p.text;
    const re = compilePattern(body);
    if (re === undefined) {
      add({
        id: "DOCKERIGNORE_PATTERN_INVALID",
        severity: "high",
        lens: "validity",
        title: `${p.text} is not a pattern Docker can compile`,
        resource: p.text,
        line: p.line,
        detail:
          "Go's filepath.Match rejects an unterminated character class outright, and Docker reports the whole file as invalid rather than skipping the line.",
        fix: "Close the bracket, or escape it if a literal bracket was meant.",
      });
    }
    if (/\{.*,.*\}/.test(body)) {
      add({
        id: "DOCKERIGNORE_NO_BRACE_EXPANSION",
        severity: "high",
        lens: "validity",
        title: `${p.text} uses brace expansion, which .dockerignore does not support`,
        resource: p.text,
        line: p.line,
        detail:
          "Your shell expands {a,b} and so do most JavaScript glob libraries, so the pattern looks right everywhere except where it runs. Docker matches the braces literally, so this excludes a file whose name actually contains them, which is to say nothing.",
        fix: "Write one line per alternative.",
      });
    }
    if (/\*\*/.test(body) === false && body.includes("/") === false && body.includes("*")) {
      // A bare `*.log` does NOT match `sub/dir/app.log`, which surprises people.
      add({
        id: "DOCKERIGNORE_STAR_DOES_NOT_RECURSE",
        severity: "medium",
        lens: "validity",
        title: `${p.text} matches only at the top level`,
        resource: p.text,
        line: p.line,
        detail:
          "A single star never crosses a slash, and a pattern with no slash is anchored at the context root. So *.log matches app.log and not logs/app.log, which is the opposite of how the same string behaves in .gitignore.",
        fix: `Write **/${body} to match at any depth.`,
      });
    }
    return { ...p, negated, re };
  });

  const rows: string[] = [];
  for (const path of paths) {
    let excluded = false;
    let decidedBy = "(nothing matched)";
    for (const c of compiled) {
      if (c.re === undefined || !c.re.test(path)) continue;
      excluded = !c.negated;
      decidedBy = c.text;
    }
    rows.push(
      `${excluded ? "EXCLUDED" : "sent    "}  ${path.padEnd(38)} ${decidedBy}`,
    );
  }

  const sentCount = rows.filter((r) => r.startsWith("sent")).length;

  add({
    id: "DOCKERIGNORE_LAST_MATCH_WINS",
    severity: "info",
    lens: "validity",
    title: "The LAST pattern that matches decides, which is why order matters",
    resource: "ordering",
    detail:
      "Unlike .gitignore, Docker evaluates every pattern against every path rather than skipping the contents of an excluded directory. So a negation after a directory exclusion does re-include the file, and the same two lines in the other order do not.",
    fix: "Read the file top to bottom as a sequence. The decided-by column above names the line that won.",
  });

  add({
    id: "DOCKERIGNORE_GO_DIALECT",
    severity: "info",
    lens: "validity",
    title: "This is Go's glob dialect, not your shell's",
    resource: "filepath.Match",
    detail:
      "Docker uses Go's filepath.Match with ** and ! added. This page implements the same rules, and the places it can diverge from the real matcher are unusual character classes and escaping. Where an answer matters, confirm it by building with --progress=plain and reading what was transferred.",
    fix: "Nothing to change. Treat this as an explanation rather than as the authority.",
  });

  return {
    verdict: {
      ok: true,
      title: `${sentCount} of ${paths.length} path${paths.length === 1 ? "" : "s"} would be sent to the daemon`,
      detail:
        "Everything sent is uploaded on every build and is available to COPY. Everything excluded is neither.",
    },
    findings,
    formatted: rows.join("\n"),
    formattedLabel: "Per path",
    formattedNote: "The right-hand column is the last pattern that matched.",
    formattedApply: false,
  };
};
