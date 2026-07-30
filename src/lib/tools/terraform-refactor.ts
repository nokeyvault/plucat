// Four tools about MOVING things that already exist.
//
// Everything here shares one problem: the configuration change is easy and the
// state consequence is not. Renaming a resource, converting `count` to
// `for_each`, or splitting a module all change the ADDRESS of an object that is
// already running, and Terraform's default answer to an address it no longer
// recognises is to destroy it and create a replacement.
//
//   convertCountToForEach  - the rewrite plus the `moved` blocks that make it
//                            survive. Refuses to convert the conditional
//                            `count = var.enabled ? 1 : 0` idiom, where
//                            for_each is worse.
//   generateMovedBlocks    - `moved` blocks from old/new pairs, with the cycle,
//                            type-change and whole-module rules checked.
//   buildStateMvCommands   - the imperative path, for pre-1.1 and for moves
//                            between state files, which `moved` cannot do.
//   buildTargetFlags       - `-target` and `-replace`, correctly quoted, with
//                            the reason Terraform calls targeting an escape
//                            hatch.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseHcl, attr, descendants, type HclBlock } from "./hcl";

const empty = (what: string, hint: string): AnalysisResult => ({
  verdict: { ok: false, title: `Nothing to ${what}`, detail: hint },
  findings: [],
});

const codeLines = (src: string): { text: string; line: number }[] =>
  src.split("\n").flatMap((raw, i) => {
    const text = raw.trim();
    if (text === "" || text.startsWith("#") || text.startsWith("//")) return [];
    return [{ text, line: i + 1 }];
  });

/** Every resource, data and module block, including nested ones. */
const addressable = (src: string): HclBlock[] => {
  const out: HclBlock[] = [];
  for (const top of parseHcl(src)) {
    for (const type of ["resource", "data", "module"]) {
      if (top.type === type) out.push(top);
      out.push(...descendants(top, type).filter((b) => b !== top));
    }
  }
  return out;
};

const addressOf = (b: HclBlock): string => {
  if (b.type === "module") return `module.${b.labels[0] ?? "?"}`;
  if (b.type === "data") return `data.${b.labels[0] ?? "?"}.${b.labels[1] ?? "?"}`;
  return `${b.labels[0] ?? "?"}.${b.labels[1] ?? "?"}`;
};

// ---------------------------------------------------------------------------
// 1. count to for_each
// ---------------------------------------------------------------------------

/** The `count = cond ? 1 : 0` shape, which must NOT be converted. */
const isConditionalCount = (raw: string): boolean =>
  /\?\s*(1|0)\s*:\s*(0|1)\s*$/.test(raw.trim());

/** `length(var.zones)` and `length(local.x)` give up their collection. */
const collectionFromLength = (raw: string): string | undefined =>
  /^length\s*\(\s*(.+?)\s*\)$/.exec(raw.trim())?.[1];

export const convertCountToForEach = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("convert", "Paste the resource or module blocks that use count.");
  }

  const blocks = addressable(src);
  const withCount = blocks.filter((b) => attr(b, "count") !== undefined);

  if (withCount.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No count found",
        detail:
          blocks.length === 0
            ? "No resource, data or module blocks here at all."
            : `${blocks.length} block${blocks.length === 1 ? "" : "s"} found and none uses count, so there is nothing to convert.`,
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const out: string[] = [];
  let converted = 0;

  for (const b of withCount) {
    const address = addressOf(b);
    const countRaw = attr(b, "count")!.raw;

    // --- the case that must be left alone -----------------------------------

    if (isConditionalCount(countRaw)) {
      add({
        id: "TF_REFACTOR_CONDITIONAL_COUNT",
        severity: "info",
        lens: "reliability",
        title: `${address} uses count for conditional creation, which is the right tool`,
        resource: address,
        line: b.line,
        detail:
          "count = condition ? 1 : 0 creates the resource or does not. for_each expresses the same thing as a set that is empty or has one member, which is longer, harder to read, and gives the instance a key nobody needs. This is the one count that should stay.",
        fix: "Leave it. If the zero-or-one instance is referenced elsewhere, remember the reference needs the [0] index or one(...) around it.",
        evidence: buildExcerpt(src, b.line),
      });
      continue;
    }

    const collection = collectionFromLength(countRaw);
    const literal = /^\d+$/.test(countRaw.trim());

    if (literal) {
      add({
        id: "TF_REFACTOR_NO_COLLECTION",
        severity: "medium",
        lens: "reliability",
        title: `${address} has count = ${countRaw.trim()}, so there is nothing to key by`,
        resource: address,
        line: b.line,
        detail:
          "for_each needs a set or a map. A bare number carries no identity, so converting it means inventing keys, and inventing keys is only worth it if the keys mean something. Three servers called 0, 1 and 2 in a map are no better off than a count.",
        fix: `Decide what distinguishes the instances and use those as keys: for_each = toset(["a", "b", "c"]). If nothing distinguishes them, keep count.`,
        evidence: buildExcerpt(src, b.line),
      });
      continue;
    }

    converted++;
    const forEach =
      collection === undefined
        ? `toset(${countRaw.trim()})  # check this: count was ${countRaw.trim()}`
        : `toset(${collection})`;

    // Rewrite the block body: count -> for_each, count.index -> each.key, and
    // any `collection[count.index]` -> each.value.
    const body = b.raw
      .split("\n")
      .map((line) => {
        if (/^\s*count\s*=/.test(line)) {
          return line.replace(/count\s*=.*$/, `for_each = ${forEach}`);
        }
        let out = line;
        if (collection !== undefined) {
          const esc = collection.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          out = out.replace(new RegExp(`${esc}\\s*\\[\\s*count\\.index\\s*\\]`, "g"), "each.value");
        }
        return out.replace(/\bcount\.index\b/g, "each.key");
      })
      .join("\n");

    out.push(body, "");

    // --- the moved blocks, which are the whole point ------------------------

    out.push(
      `# ${address}: every instance address changes, so one moved block per`,
      `# instance is required or Terraform destroys and recreates all of them.`,
    );
    if (collection !== undefined) {
      out.push(
        `# The keys come from ${collection}. One block per element:`,
        `moved {`,
        `  from = ${address}[0]`,
        `  to   = ${address}["FIRST_ELEMENT"]`,
        `}`,
        ``,
      );
    } else {
      out.push(`moved {`, `  from = ${address}[0]`, `  to   = ${address}["KEY"]`, `}`, ``);
    }

    add({
      id: "TF_REFACTOR_STATE_MOVES",
      severity: "critical",
      lens: "reliability",
      title: `${address}: every instance address changes from [0] to a key`,
      resource: address,
      line: b.line,
      detail:
        "count instances are stored at [0], [1] and so on. for_each instances are stored at their key. Terraform sees the indexed addresses disappear and the keyed addresses appear, so without a moved block for each one it destroys every existing instance and creates a replacement. On anything holding data that is the end of the data.",
      fix:
        "Write one moved block per instance before applying, then run plan and confirm it reports zero changes. If the plan shows destroys, the moved blocks are wrong or incomplete: stop.",
      evidence: buildExcerpt(src, b.line),
    });

    if (collection !== undefined) {
      add({
        id: "TF_REFACTOR_TOSET_ORDER",
        severity: "medium",
        lens: "validity",
        title: `toset(${collection}) needs unique strings and discards the order`,
        resource: address,
        line: b.line,
        detail:
          "A set has no order and no duplicates. Duplicate entries silently collapse into one instance, so a list with a repeat produces fewer resources than the count did, and nothing reports it. If the elements are objects rather than strings, toset will not do at all.",
        fix: `For objects, build the map explicitly and pick the key yourself: for_each = { for item in ${collection} : item.name => item }.`,
      });
    }
  }

  // --- indexed references elsewhere in the file ----------------------------

  const converting = new Set(
    withCount
      .filter(
        (b) => !isConditionalCount(attr(b, "count")!.raw) && !/^\d+$/.test(attr(b, "count")!.raw.trim()),
      )
      .map(addressOf),
  );
  for (const { text, line } of codeLines(src)) {
    for (const m of text.matchAll(/([a-z][\w.]*\.[\w-]+)\[(\d+)\]/g)) {
      if (!converting.has(m[1]!)) continue;
      add({
        id: "TF_REFACTOR_INDEX_REFERENCE",
        severity: "high",
        lens: "validity",
        title: `${m[0]} is an index reference to a resource that is becoming keyed`,
        resource: m[1]!,
        line,
        detail:
          "Once the resource uses for_each, there is no [0]. Terraform reports that the resource has no index, which does not say that the collection type changed.",
        fix: `Reference it by key, or use values(${m[1]})[0] when you genuinely want an arbitrary one.`,
        evidence: buildExcerpt(src, line),
      });
    }
  }

  add({
    id: "TF_REFACTOR_MOVED_VERSION",
    severity: "info",
    lens: "reliability",
    title: "moved blocks need Terraform 1.1 or later",
    resource: "moved",
    detail:
      "Before 1.1 the only route is terraform state mv, run once by one person against one state, with no plan and no record in the repository. Everyone else's state has to be moved the same way by hand.",
    fix: "On 1.1 or later, use moved blocks: they are reviewable, they run for everybody, and they work in CI where nobody can type a state command.",
  });

  return {
    verdict: {
      ok: false, // A conversion always needs review before it is applied.
      title: `${withCount.length} block${withCount.length === 1 ? "" : "s"} use count, ${converted} worth converting`,
      detail:
        converted === 0
          ? "Nothing here benefits from for_each. Conditional counts and bare numbers are better left as they are."
          : "The rewrite is below with the moved blocks it needs. Apply nothing until a plan reports zero changes.",
    },
    findings,
    formatted: out.join("\n").trimEnd(),
    formattedLabel: "Rewrite, with the moved blocks it needs",
    formattedNote:
      "Fill in the real keys. A plan that shows destroys means the moved blocks are wrong, not that the conversion is unsafe.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// Shared: old/new address pairs
// ---------------------------------------------------------------------------

export interface Pair {
  from: string;
  to: string;
  line: number;
}

/** Read `old -> new`, `old => new`, `old,new` or `old new` from each line. */
export const readAddressPairs = (
  src: string,
): { pairs: Pair[]; bad: { text: string; line: number }[] } => {
  const pairs: Pair[] = [];
  const bad: { text: string; line: number }[] = [];

  for (const { text, line } of codeLines(src)) {
    const m = /^(.+?)\s*(?:->|=>|,|\s)\s*(\S.*)$/.exec(text);
    const from = m?.[1]?.trim();
    const to = m?.[2]?.trim();
    const looksLikeAddress = (s: string | undefined) =>
      s !== undefined && /^[a-z_][\w-]*(\.[\w-]+|\["[^"]*"\]|\[\d+\])+$/i.test(s);

    if (looksLikeAddress(from) && looksLikeAddress(to)) {
      pairs.push({ from: from!, to: to!, line });
    } else {
      bad.push({ text, line });
    }
  }

  return { pairs, bad };
};

/** The resource type a `from`/`to` address ends in, ignoring module steps. */
const resourceTypeOf = (address: string): string | undefined => {
  const parts = address.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === "module") { i++; continue; }
    if (parts[i] === "data") continue;
    return parts[i]!.replace(/\[.*$/, "");
  }
  return undefined;
};

const isModuleOnly = (address: string): boolean =>
  /^module\.[\w-]+(\["[^"]*"\]|\[\d+\])?$/.test(address);

// ---------------------------------------------------------------------------
// 2. moved blocks
// ---------------------------------------------------------------------------

export const generateMovedBlocks = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty(
      "generate",
      "One move per line: aws_instance.old -> aws_instance.new",
    );
  }

  const { pairs, bad } = readAddressPairs(src);
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  for (const b of bad) {
    add({
      id: "TF_MOVED_UNREADABLE",
      severity: "high",
      lens: "validity",
      title: `Cannot read a pair of addresses from "${b.text}"`,
      resource: b.text.slice(0, 60),
      line: b.line,
      detail:
        "Each line needs an old address and a new one. An arrow, a comma or a space between them all work; anything that is not two addresses does not.",
      fix: "Write it as aws_instance.old -> aws_instance.new.",
    });
  }

  if (pairs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No moves found",
        detail: "Give one old and one new address per line.",
      },
      findings,
    };
  }

  const froms = new Map(pairs.map((p) => [p.from, p]));
  const tos = new Map(pairs.map((p) => [p.to, p]));

  for (const p of pairs) {
    // --- from and to identical ---------------------------------------------
    if (p.from === p.to) {
      add({
        id: "TF_MOVED_SAME_ADDRESS",
        severity: "high",
        lens: "validity",
        title: `${p.from} moves to itself`,
        resource: p.from,
        line: p.line,
        detail:
          "Terraform rejects a moved block whose from and to are the same address, because it cannot mean anything.",
        fix: "Remove the line, or correct whichever side is wrong.",
      });
      continue;
    }

    // --- a type change is not a move ---------------------------------------
    const fromType = resourceTypeOf(p.from);
    const toType = resourceTypeOf(p.to);
    if (
      fromType !== undefined &&
      toType !== undefined &&
      fromType !== toType &&
      !isModuleOnly(p.from) &&
      !isModuleOnly(p.to)
    ) {
      add({
        id: "TF_MOVED_TYPE_CHANGE",
        severity: "critical",
        lens: "validity",
        title: `${fromType} cannot move to ${toType}`,
        resource: `${p.from} -> ${p.to}`,
        line: p.line,
        detail:
          "A moved block renames an object; it does not convert one. The stored attributes belong to the old type's schema and mean nothing to the new one, so Terraform refuses rather than trying.",
        fix:
          "Remove the old resource and import the object as the new type instead, accepting that Terraform will want to destroy the old one first unless you remove it from state.",
      });
      continue;
    }

    // --- a cycle -----------------------------------------------------------
    if (tos.has(p.from) && froms.get(p.to)?.to === p.from) {
      add({
        id: "TF_MOVED_CYCLE",
        severity: "critical",
        lens: "validity",
        title: `${p.from} and ${p.to} move to each other`,
        resource: `${p.from} <-> ${p.to}`,
        line: p.line,
        detail:
          "Terraform resolves moves transitively, so a cycle has no end state and is rejected. Two resources genuinely swapping names need a third, temporary name in between, applied in two steps.",
        fix:
          "Move the first to a temporary address and apply, then move both to their final addresses and apply again.",
      });
      continue;
    }

    // --- a chain, which is legal and worth knowing about --------------------
    if (froms.has(p.to)) {
      add({
        id: "TF_MOVED_CHAIN",
        severity: "info",
        lens: "reliability",
        title: `${p.from} moves to ${p.to}, which itself moves on`,
        resource: `${p.from} -> ${p.to}`,
        line: p.line,
        detail:
          "Terraform follows chains, so the object ends up at the final address in one apply. This is what accumulates when a resource is renamed twice over several releases, and it stays correct as long as no link is deleted.",
        fix: "Nothing to change. Keep the whole chain until every state has applied it.",
      });
    }

    if (isModuleOnly(p.from) !== isModuleOnly(p.to)) {
      add({
        id: "TF_MOVED_MODULE_MISMATCH",
        severity: "high",
        lens: "validity",
        title: `${p.from} and ${p.to} are not the same kind of thing`,
        resource: `${p.from} -> ${p.to}`,
        line: p.line,
        detail:
          "One side addresses a whole module and the other addresses a single object. A moved block moves like for like.",
        fix:
          "To rename a module, write one moved block for module.old -> module.new. Everything inside it follows automatically.",
      });
    }
  }

  const moduleMoves = pairs.filter((p) => isModuleOnly(p.from) && isModuleOnly(p.to));
  const insideRenamedModule = pairs.filter((p) =>
    moduleMoves.some(
      (m) => p.from.startsWith(`${m.from}.`) && p.to.startsWith(`${m.to}.`),
    ),
  );
  if (insideRenamedModule.length > 0) {
    add({
      id: "TF_MOVED_REDUNDANT_INSIDE_MODULE",
      severity: "medium",
      lens: "reliability",
      title: `${insideRenamedModule.length} move${
        insideRenamedModule.length === 1 ? " is" : "s are"
      } inside a module that is already being moved`,
      resource: insideRenamedModule.map((p) => p.from).join(", ").slice(0, 120),
      detail:
        "Renaming a module moves everything inside it, so the per-resource blocks are doing nothing. They are not harmful and they are noise that hides the one block that matters.",
      fix: "Keep the module-level move and delete the ones inside it.",
    });
  }

  add({
    id: "TF_MOVED_KEEP_UNTIL_APPLIED",
    severity: "high",
    lens: "reliability",
    title: "These blocks must stay until every state has applied them",
    resource: "moved",
    detail:
      "A moved block is instructions for a state that has not caught up yet. Delete it before some workspace or some environment has applied it, and that state still holds the old address, which no longer exists in the configuration, so the next apply destroys the object and creates a new one.",
    fix:
      "Leave them in for at least one full pass through every environment. Removing them after that is safe, and leaving them forever costs nothing except reading.",
  });

  const blocks = pairs
    .filter((p) => p.from !== p.to)
    .map((p) => `moved {\n  from = ${p.from}\n  to   = ${p.to}\n}`)
    .join("\n\n");

  const blocking = findings.filter((f) => f.severity === "critical");
  return {
    verdict: {
      ok: blocking.length === 0,
      title: `${pairs.length} move${pairs.length === 1 ? "" : "s"} read${
        blocking.length > 0 ? `, ${blocking.length} that Terraform will reject` : ""
      }`,
      detail:
        "Put these in any .tf file in the module that now owns the new addresses. Run plan first: it should report a move and no changes.",
    },
    findings,
    formatted: blocks,
    formattedLabel: "moved blocks",
    formattedNote: "A plan that shows a destroy means a from address is wrong.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 3. terraform state mv
// ---------------------------------------------------------------------------

export const buildStateMvCommands = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("build", "One move per line: aws_instance.old -> aws_instance.new");
  }

  const { pairs, bad } = readAddressPairs(src);
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  if (pairs.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No moves found",
        detail:
          bad.length > 0
            ? "Each line needs an old address and a new one."
            : "Give one old and one new address per line.",
      },
      findings,
    };
  }

  add({
    id: "TF_STATEMV_NO_PLAN",
    severity: "critical",
    lens: "reliability",
    title: "state mv writes to state immediately, with no plan and no undo",
    resource: "terraform state mv",
    detail:
      "There is nothing to review and nothing to confirm. A wrong address leaves state describing something that is not there, and the only recovery is the backup, which the command writes locally for a local backend and does not for a remote one.",
    fix:
      "Take your own copy first: terraform state pull > backup.tfstate. If it goes wrong, terraform state push backup.tfstate puts it back.",
  });

  add({
    id: "TF_STATEMV_PREFER_MOVED",
    severity: "high",
    lens: "reliability",
    title: "On Terraform 1.1 or later, moved blocks are the better tool",
    resource: "moved",
    detail:
      "state mv runs once, against one state, on one person's machine, and leaves no record in the repository. A moved block is reviewed in a pull request, applies to every workspace and every environment, and works in CI where nobody can type a state command. The two cases state mv still wins are a Terraform older than 1.1, and moving between two different state files.",
    fix:
      "Use moved blocks unless you are on the old version or crossing state files.",
  });

  const commands = pairs
    .filter((p) => p.from !== p.to)
    .map((p) => `terraform state mv '${p.from}' '${p.to}'`);

  if (pairs.some((p) => p.from.includes("[") || p.to.includes("["))) {
    add({
      id: "TF_STATEMV_QUOTING",
      severity: "high",
      lens: "validity",
      title: "An address with brackets must be quoted or the shell mangles it",
      resource: "quoting",
      detail:
        "zsh treats the brackets as a glob and fails before Terraform runs. bash strips the double quotes around a for_each key, so Terraform receives an address with an unquoted key and reports that it cannot parse it.",
      fix: "The commands below are already wrapped in single quotes. Keep them that way.",
    });
  }

  if (pairs.length > 1) {
    add({
      id: "TF_STATEMV_ORDER_MATTERS",
      severity: "medium",
      lens: "reliability",
      title: "Each command runs against the result of the last one",
      resource: "ordering",
      detail:
        "There is no batch mode and no transaction. Moving A to B and then B to C moves the original A all the way to C, which is probably not what a list of independent renames meant. A failure halfway leaves the earlier moves applied.",
      fix:
        "Check for an address that appears as both a source and a destination, and use a temporary name to break it.",
    });
  }

  add({
    id: "TF_STATEMV_LOCK",
    severity: "info",
    lens: "reliability",
    title: "It takes the state lock, so it cannot run alongside a plan",
    resource: "locking",
    detail:
      "That is the behaviour you want: it stops two people rewriting state at once. It also means a stuck lock from a cancelled CI job blocks it, and force-unlock is how people get around that, which is how two writers happen anyway.",
    fix: "Check nothing else is running rather than reaching for force-unlock.",
  });

  return {
    verdict: {
      ok: false, // Always worth a second look before running.
      title: `${commands.length} command${commands.length === 1 ? "" : "s"}, to run in this order`,
      detail:
        "Back up state first. These take effect the moment they run, with no plan in between.",
    },
    findings,
    formatted: ["terraform state pull > backup.tfstate", "", ...commands].join("\n"),
    formattedLabel: "Commands",
    formattedNote:
      "The backup line is first for a reason: for a remote backend, nothing else writes one.",
    formattedApply: false,
  };
};

// ---------------------------------------------------------------------------
// 4. -target and -replace
// ---------------------------------------------------------------------------

export const buildTargetFlags = (src: string): AnalysisResult => {
  if (src.trim() === "") {
    return empty("build", "One address per line, e.g. aws_instance.web");
  }

  const lines = codeLines(src);
  if (lines.length === 0) return empty("build", "Every line is blank or a comment.");

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);
  const good: string[] = [];

  for (const { text, line } of lines) {
    if (!/^[a-z_][\w-]*(\.[\w-]+|\["[^"]*"\]|\[\d+\])+$/i.test(text)) {
      add({
        id: "TF_TARGET_NOT_AN_ADDRESS",
        severity: "high",
        lens: "validity",
        title: `"${text}" is not a resource address`,
        resource: text.slice(0, 60),
        line,
        detail:
          "-target takes an address, not a type, a file name or a tag. Terraform reports that it found no matching resources, which reads like the resource is missing rather than like the argument being the wrong kind of thing.",
        fix: "Use TYPE.NAME, data.TYPE.NAME, or module.NAME, optionally with an index or key.",
      });
      continue;
    }
    good.push(text);
  }

  if (good.length === 0) {
    return {
      verdict: { ok: false, title: "No addresses found", detail: "One address per line." },
      findings,
    };
  }

  add({
    id: "TF_TARGET_ESCAPE_HATCH",
    severity: "high",
    lens: "reliability",
    title: "Targeting is an escape hatch, and Terraform says so in the plan output",
    resource: "-target",
    detail:
      "A targeted plan includes the target and what it depends on, and excludes everything else, so the result is a state that has never been reconciled against the whole configuration. Terraform prints a warning that the plan was targeted and that it may be incomplete. Used regularly it hides drift, because the untargeted resources keep diverging and nothing looks at them.",
    fix:
      "Use it to break a genuine dependency deadlock or to recover from a failed apply, then run an untargeted plan straight afterwards and read it.",
  });

  if (good.length > 5) {
    add({
      id: "TF_TARGET_TOO_MANY",
      severity: "medium",
      lens: "reliability",
      title: `${good.length} targets is a sign the root module is too big`,
      resource: "-target",
      detail:
        "Needing to name this many resources to get a manageable plan means the state contains things with unrelated lifecycles. The targeting is treating the symptom, and it has to be repeated by everybody, every time.",
      fix:
        "Split the configuration so the thing you keep targeting is its own root module with its own state.",
    });
  }

  const modules = good.filter((a) => isModuleOnly(a));
  if (modules.length > 0) {
    add({
      id: "TF_TARGET_WHOLE_MODULE",
      severity: "medium",
      lens: "reliability",
      title: `${modules.join(", ")} pulls in everything the module declares`,
      resource: modules.join(", "),
      detail:
        "A module address targets every resource inside it, however many that is, plus their dependencies. For a module of any size that is most of the configuration, which defeats the point of targeting.",
      fix: "Name the specific resource inside the module if that is what you meant.",
    });
  }

  if (good.some((a) => a.includes("["))) {
    add({
      id: "TF_TARGET_QUOTING",
      severity: "high",
      lens: "validity",
      title: "An address with brackets must be quoted",
      resource: "quoting",
      detail:
        "zsh fails on the glob before Terraform starts; bash strips the double quotes around a for_each key. The commands below are single-quoted, which handles both.",
      fix: "Keep the single quotes.",
    });
  }

  add({
    id: "TF_TARGET_REPLACE_INSTEAD",
    severity: "info",
    lens: "reliability",
    title: "To recreate a resource, -replace is the flag, not -target",
    resource: "-replace",
    detail:
      "-replace=ADDRESS plans a destroy and a create for that one resource and leaves the rest of the plan intact, so you still see everything else. It replaced terraform taint, which marked state and gave you no plan to look at first.",
    fix: "Use the replace command below when the goal is to recreate rather than to narrow.",
  });

  const targets = good.map((a) => `-target='${a}'`).join(" ");
  const replaces = good.map((a) => `-replace='${a}'`).join(" ");

  return {
    verdict: {
      ok: false,
      title: `${good.length} address${good.length === 1 ? "" : "es"}`,
      detail:
        "Run the untargeted plan afterwards. A targeted apply leaves state that has not been checked against the whole configuration.",
    },
    findings,
    formatted: [
      "# Narrow the plan to these and their dependencies:",
      `terraform plan ${targets}`,
      `terraform apply ${targets}`,
      "",
      "# Or, to recreate them and still see the whole plan:",
      `terraform apply ${replaces}`,
      "",
      "# Then, either way:",
      "terraform plan",
    ].join("\n"),
    formattedLabel: "Commands",
    formattedNote:
      "The last line is not optional. It is the only thing that tells you what the targeted run left behind.",
    formattedApply: false,
  };
};
