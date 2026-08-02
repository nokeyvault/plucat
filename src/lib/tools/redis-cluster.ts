// CLUSTER NODES output.
//
// The format is one line per node, space separated:
//
//   <id> <ip:port@cport[,hostname]> <flags> <master> <ping-sent> <pong-recv>
//   <config-epoch> <link-state> <slot> <slot> ...
//
// The parts worth getting right:
//
//   - **`myself` is a flag, not a field.** It appears combined with the real
//     role, as `myself,master`, so splitting flags on the comma is required and
//     matching the whole string against "master" fails.
//   - **A slot entry can be a range** (`0-5460`), a single slot (`5461`), or a
//     migration marker in brackets (`[15495-<-id]` importing, `[15495->-id]`
//     exporting). The bracket forms are NOT owned slots and counting them as
//     coverage hides a resharding in progress.
//   - **Coverage is the question people actually have.** A cluster missing even
//     one slot refuses to serve, and the answer is a set difference over 16,384
//     entries, which is precisely what nobody wants to do by eye.

export interface ClusterNode {
  id: string;
  endpoint: string;
  host: string;
  port: number;
  busPort?: number;
  hostname?: string;
  flags: string[];
  isMyself: boolean;
  isMaster: boolean;
  isReplica: boolean;
  isFailed: boolean;
  isFailing: boolean;
  isHandshake: boolean;
  primaryId?: string;
  configEpoch: number;
  linkState: string;
  /** Owned slot ranges, inclusive. */
  slots: Array<[number, number]>;
  slotCount: number;
  importing: string[];
  migrating: string[];
  line: number;
}

export interface ClusterParse {
  nodes: ClusterNode[];
  errors: Array<{ line: number; message: string }>;
}

export function parseClusterNodes(input: string): ClusterParse {
  const nodes: ClusterNode[] = [];
  const errors: ClusterParse["errors"] = [];

  for (const [index, rawLine] of input.split("\n").entries()) {
    const line = index + 1;
    const text = rawLine.trim();
    if (text === "" || text.startsWith("#")) continue;

    const parts = text.split(/\s+/);
    if (parts.length < 8) {
      errors.push({
        line,
        message: `Expected at least 8 fields, found ${parts.length}. A CLUSTER NODES line is id, endpoint, flags, primary, ping-sent, pong-recv, epoch, link-state, then slots.`,
      });
      continue;
    }

    const [id, endpoint, flagText, primary, , , epochText, linkState] = parts;
    const flags = flagText.split(",").filter((f) => f !== "");

    // endpoint is ip:port@busport[,hostname]
    const [addressPart, hostname] = endpoint.split(",");
    const at = addressPart.lastIndexOf("@");
    const address = at === -1 ? addressPart : addressPart.slice(0, at);
    const busPort = at === -1 ? undefined : Number(addressPart.slice(at + 1));
    const colon = address.lastIndexOf(":");
    const host = colon === -1 ? address : address.slice(0, colon);
    const port = colon === -1 ? 0 : Number(address.slice(colon + 1));

    const slots: Array<[number, number]> = [];
    const importing: string[] = [];
    const migrating: string[] = [];

    for (const token of parts.slice(8)) {
      if (token.startsWith("[")) {
        // [slot-<-nodeid] is importing, [slot->-nodeid] is exporting.
        if (token.includes("-<-")) importing.push(token);
        else if (token.includes("->-")) migrating.push(token);
        continue;
      }
      const dash = token.indexOf("-");
      if (dash === -1) {
        const s = Number(token);
        if (Number.isInteger(s) && s >= 0 && s <= 16383) slots.push([s, s]);
        else errors.push({ line, message: `"${token}" is not a valid slot.` });
        continue;
      }
      const from = Number(token.slice(0, dash));
      const to = Number(token.slice(dash + 1));
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to > 16383 ||
        from > to
      ) {
        errors.push({ line, message: `"${token}" is not a valid slot range.` });
        continue;
      }
      slots.push([from, to]);
    }

    nodes.push({
      id,
      endpoint,
      host,
      port,
      busPort: Number.isFinite(busPort) ? busPort : undefined,
      hostname,
      flags,
      isMyself: flags.includes("myself"),
      isMaster: flags.includes("master"),
      isReplica: flags.includes("slave") || flags.includes("replica"),
      isFailed: flags.includes("fail"),
      isFailing: flags.includes("fail?"),
      isHandshake: flags.includes("handshake"),
      primaryId: primary === "-" ? undefined : primary,
      configEpoch: Number(epochText),
      linkState,
      slots,
      slotCount: slots.reduce((n, [a, b]) => n + (b - a + 1), 0),
      importing,
      migrating,
      line,
    });
  }

  return { nodes, errors };
}

export interface ClusterHealth {
  totalCovered: number;
  /** Slot ranges nobody owns. */
  gaps: Array<[number, number]>;
  /** Slots claimed by more than one node. */
  overlaps: Array<{ slot: number; nodes: string[] }>;
  masters: ClusterNode[];
  replicas: ClusterNode[];
  mastersWithoutReplica: ClusterNode[];
  orphanReplicas: ClusterNode[];
  resharding: boolean;
}

export function assessCluster(nodes: ClusterNode[]): ClusterHealth {
  // Push into the existing array rather than rebuilding it. Spreading into a
  // fresh array per claim copies every id already recorded for that slot, so a
  // slot claimed k times costs O(k^2). That is invisible on a healthy paste,
  // where each slot is claimed once, but a paste that repeats a slot range
  // hundreds of times turned this loop into billions of copies and blocked the
  // thread for twenty seconds. Appending is O(1) and builds the same arrays.
  const owner = new Map<number, string[]>();
  for (const node of nodes) {
    if (!node.isMaster) continue;
    for (const [from, to] of node.slots) {
      for (let s = from; s <= to; s += 1) {
        const claimed = owner.get(s);
        if (claimed === undefined) owner.set(s, [node.id]);
        else claimed.push(node.id);
      }
    }
  }

  // Walk the slot space once, collecting runs of unowned slots. The loop stops
  // at 16383 and the trailing run is closed afterwards; an earlier version ran
  // one extra iteration with `covered` forced false, which did nothing the tail
  // did not already do and only made the bound look meaningful.
  const gaps: Array<[number, number]> = [];
  let runStart: number | null = null;
  for (let s = 0; s < 16384; s += 1) {
    if (owner.has(s)) {
      if (runStart !== null) {
        gaps.push([runStart, s - 1]);
        runStart = null;
      }
    } else if (runStart === null) {
      runStart = s;
    }
  }
  if (runStart !== null) gaps.push([runStart, 16383]);

  const overlaps = [...owner.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([slot, ids]) => ({ slot, nodes: ids }));

  const masters = nodes.filter((n) => n.isMaster);
  const replicas = nodes.filter((n) => n.isReplica);
  const replicaCount = new Map<string, number>();
  for (const r of replicas) {
    if (r.primaryId !== undefined) {
      replicaCount.set(r.primaryId, (replicaCount.get(r.primaryId) ?? 0) + 1);
    }
  }

  const masterIds = new Set(masters.map((m) => m.id));

  return {
    totalCovered: owner.size,
    gaps,
    overlaps,
    masters,
    replicas,
    mastersWithoutReplica: masters.filter(
      (m) => m.slotCount > 0 && (replicaCount.get(m.id) ?? 0) === 0,
    ),
    orphanReplicas: replicas.filter(
      (r) => r.primaryId === undefined || !masterIds.has(r.primaryId),
    ),
    resharding: nodes.some((n) => n.importing.length > 0 || n.migrating.length > 0),
  };
}

/** Render slot ranges compactly, since 16,384 of anything is unreadable. */
export function formatRanges(ranges: Array<[number, number]>, limit = 6): string {
  if (ranges.length === 0) return "none";
  const shown = ranges
    .slice(0, limit)
    .map(([a, b]) => (a === b ? String(a) : `${a}-${b}`))
    .join(", ");
  return ranges.length > limit ? `${shown}, and ${ranges.length - limit} more` : shown;
}
