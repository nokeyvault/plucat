import { TOOLS, type Tool } from "./tools";

/**
 * Which sibling tools to show under a tool page, and in what order.
 *
 * The strip used to render EVERY live sibling in the category, in registry
 * order. On a Kafka page that is 72 cards, identical on all 73 Kafka pages, so
 * the strip said the same thing everywhere: these tools are all equally related
 * to each other, which is false and is the only claim a flat list can make. It
 * was also most of why a Kafka tool page emitted 132 internal links.
 *
 * Discovery does not depend on this strip. /tools lists all 312 and every
 * category page lists its own in full, both linked from here, so cutting the
 * strip to the closest few removes no path to any page. What it adds is a
 * relevance signal on the links that remain.
 *
 * The ranking is IDF over the category, not raw token overlap. Inside Kubernetes
 * roughly half the tools have "validator" somewhere in the slug, so matching on
 * it says almost nothing, while sharing "taint" or "jsonpath" is close to an
 * exact topical match. Weighting each shared token by how RARE it is in the
 * category is what separates those two cases, and it needs no hand-maintained
 * related list that would rot as tools are added.
 */

/**
 * Words carrying no topical signal. The platform names are here because every
 * sibling is in the same category by construction, so "kafka" is shared by all
 * 72 candidates and can only add a constant. IDF would drive them to nearly
 * zero anyway; listing them makes the intent explicit and keeps a one-tool
 * category from dividing by a log of one.
 */
const STOPWORDS = new Set([
  "a", "an", "and", "the", "to", "for", "from", "of", "in", "on", "or", "with",
  "your", "what", "is", "it", "you", "into", "that", "this", "free", "online",
  "tool", "kubernetes", "k8s", "kafka", "terraform", "docker", "redis", "mcp",
  "aws", "amp",
]);

const tokenize = (value: string): string[] =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !STOPWORDS.has(word));

/**
 * The slug and the keyword, not the description. Both are short and deliberate:
 * the slug is the URL somebody would guess and the keyword is the search intent
 * the page was written for. Descriptions are prose and would swamp the signal
 * with whatever phrasing that author happened to use.
 */
const tokensOf = (tool: Tool): Set<string> =>
  new Set([...tokenize(tool.slug), ...tokenize(tool.keyword)]);

export interface RelatedTools {
  /** The closest siblings, most related first. */
  related: Tool[];
  /** Live siblings in the same category, including the ones not shown. */
  siblingCount: number;
}

export const relatedTools = (slug: string, limit = 6): RelatedTools => {
  const tool = TOOLS.find((t) => t.slug === slug);
  if (tool === undefined) return { related: [], siblingCount: 0 };

  const siblings = TOOLS.filter(
    (t) => t.slug !== slug && t.status === "live" && t.category === tool.category,
  );
  if (siblings.length === 0) return { related: [], siblingCount: 0 };

  // Document frequency across the category, the current tool included: it is
  // one of the documents the rarity of a word is being judged against.
  const documents = [tool, ...siblings].map(tokensOf);
  const frequency = new Map<string, number>();
  for (const document of documents) {
    for (const token of document) {
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
    }
  }

  const own = tokensOf(tool);
  const total = documents.length;

  const scored = siblings.map((sibling, index) => {
    let score = 0;
    for (const token of tokensOf(sibling)) {
      if (!own.has(token)) continue;
      // +1 inside the log so a token every tool shares scores 0 rather than
      // negative, which would make a common word actively push a tool DOWN.
      score += Math.log(total / (frequency.get(token) ?? 1)) + 0.01;
    }
    return { sibling, score, index };
  });

  // Registry order breaks ties, because it is curated rather than alphabetical
  // and is already how the hub chooses what to lead with. Sorting has to be
  // total and deterministic: two tools with equal scores must not reorder
  // between builds, or every page's diff churns for no reason.
  scored.sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score));

  return {
    related: scored.slice(0, limit).map((entry) => entry.sibling),
    siblingCount: siblings.length,
  };
};
