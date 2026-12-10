import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ensureLatchGitignore, readJournal, type Journal } from "./journal.js";
import { repoLatch } from "./paths.js";
import type { OptionAssumption } from "./projection.js";

/**
 * Append-only branch timeline.
 *
 * Two structures share one file, and the distinction matters:
 *
 * - `prevHash`/`hash` chain every line in write order. That is log integrity:
 *   a broken chain means somebody edited the file after the fact.
 * - `parent` names the previous node *of the same line*. That is the tree.
 *   Branching therefore never rewrites or deletes a line.
 *
 * What is stored is a derivation input, never a rendered view: a decision, the
 * assumption behind an option, the run that actually happened. Projections are
 * recomputed from those on read (see projection.ts), so a stale view cannot be
 * persisted. Speculation is stored, but typed as such, and is never consulted
 * for a verdict.
 *
 * One JSON object per line (JSONL): a crashed write can at worst lose its last
 * line, never the file.
 */

export const TIMELINE_KINDS = [
  "decision",
  "choose",
  "run",
  "speculation",
  "reconcile",
] as const;

export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export type DecisionOption = {
  id: string;
  label: string;
  assumption: OptionAssumption;
};

type NodeBase = {
  id: string;
  at: string;
  kind: TimelineKind;
  /** Previous node on the same line. null only for the very first node. */
  parent: string | null;
  /** The `choose` node that opened this line. null on the mainline. */
  branch: string | null;
  prevHash: string;
  hash: string;
};

export type DecisionNode = NodeBase & {
  kind: "decision";
  title: string;
  question: string;
  rationale?: string;
  route: string;
  options: DecisionOption[];
};

export type ChooseNode = NodeBase & {
  kind: "choose";
  decision: string;
  option: string;
  rationale?: string;
  /** Ending signature observed when the choice was made, if any. */
  predicted?: string;
};

export type RunNode = NodeBase & {
  kind: "run";
  route: string;
  window: string;
  exitCode: number;
  status: Journal["status"];
  linkId: string | null;
  stage: string | null;
  snapshotHash: string;
  routeHash: string;
  atomsHash: string;
  journalHash: string | null;
};

export type SpeculationNode = NodeBase & {
  kind: "speculation";
  decision: string;
  option: string;
  text: string;
  source: string;
};

export type ReconcileNode = NodeBase & {
  kind: "reconcile";
  decision: string;
  option: string;
  /** The projected signature that did not hold. */
  predicted: string;
  /** The signature that actually happened. */
  realized: string;
  note: string;
};

export type TimelineNode =
  | DecisionNode
  | ChooseNode
  | RunNode
  | SpeculationNode
  | ReconcileNode;

export type Timeline = {
  version: 1;
  repo: string;
  nodes: TimelineNode[];
  /** Last written node. Runs and decisions advance it; it is not a verdict. */
  head: string | null;
  /** The line the user adopted. null means the mainline. */
  active: Branch;
  broken: { line: number; reason: string }[];
};

const GENESIS = "0".repeat(64);

export function timelinePath(repo: string): string {
  return repoLatch(repo, "timeline.jsonl");
}

export function timelineHeadPath(repo: string): string {
  return repoLatch(repo, "timeline-head.json");
}

function digest(node: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(node)).digest("hex");
}

function nodeId(kind: string): string {
  return `${kind}-${crypto.randomBytes(6).toString("hex")}`;
}

export function verifyTimeline(nodes: TimelineNode[]): string[] {
  const issues: string[] = [];
  let prev = GENESIS;
  const ids = new Set<string>();
  const byId = new Map<string, TimelineNode>();
  for (const [i, node] of nodes.entries()) {
    const { hash, prevHash, ...rest } = node;
    if (ids.has(node.id)) issues.push(`第 ${i + 1} 行节点 id 重复：${node.id}`);
    ids.add(node.id);
    if (prevHash !== prev) issues.push(`第 ${i + 1} 行 prevHash 与上一行不接`);
    if (digest(rest) !== hash) issues.push(`第 ${i + 1} 行内容与 hash 不符`);
    if (node.parent !== null && !byId.has(node.parent)) {
      issues.push(`第 ${i + 1} 行 parent ${node.parent} 指向不存在的节点`);
    }
    if (node.branch !== null && node.branch !== node.id && !byId.has(node.branch)) {
      issues.push(`第 ${i + 1} 行 branch ${node.branch} 指向不存在的 choose 节点`);
    }
    byId.set(node.id, node);
    prev = hash;
  }
  return issues;
}

export async function readTimeline(repo: string): Promise<Timeline> {
  let raw = "";
  try {
    raw = await fs.readFile(timelinePath(repo), "utf8");
  } catch {
    return { version: 1, repo, nodes: [], head: null, active: null, broken: [] };
  }
  const nodes: TimelineNode[] = [];
  const broken: Timeline["broken"] = [];
  for (const [i, line] of raw.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as TimelineNode;
      if (!TIMELINE_KINDS.includes(parsed.kind)) {
        throw new Error(`未知类型 ${String(parsed.kind)}`);
      }
      nodes.push(parsed);
    } catch (e) {
      broken.push({ line: i + 1, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  for (const reason of verifyTimeline(nodes)) broken.push({ line: 0, reason });
  const head = await readHead(repo);
  const resolved = head.head && nodes.some((n) => n.id === head.head) ? head.head : nodes[nodes.length - 1]?.id ?? null;
  const active =
    head.active === null || head.active === undefined
      ? null
      : nodes.some((n) => n.id === head.active) ? head.active : null;
  return { version: 1, repo, nodes, head: resolved, active, broken };
}

export type Head = { head: string | null; active: Branch };

export async function readHead(repo: string): Promise<Head> {
  try {
    const parsed = JSON.parse(await fs.readFile(timelineHeadPath(repo), "utf8")) as {
      head?: unknown;
      active?: unknown;
    };
    return {
      head: typeof parsed.head === "string" ? parsed.head : null,
      active: typeof parsed.active === "string" ? parsed.active : null,
    };
  } catch {
    return { head: null, active: null };
  }
}

export type Branch = string | null;

export type AppendInput = {
  kind: TimelineKind;
  branch?: Branch;
  /** Explicit parent, used when a decision must hang off a specific node. */
  parent?: string | null;
} & Record<string, unknown>;

type Tail = { prevHash: string; last: TimelineNode | null; lastOnLine: TimelineNode | null };

async function readTail(repo: string, branch: Branch): Promise<Tail> {
  let raw = "";
  try {
    raw = await fs.readFile(timelinePath(repo), "utf8");
  } catch {
    return { prevHash: GENESIS, last: null, lastOnLine: null };
  }
  let prevHash = GENESIS;
  let last: TimelineNode | null = null;
  let lastOnLine: TimelineNode | null = null;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const node = JSON.parse(line) as TimelineNode;
      prevHash = node.hash;
      last = node;
      if ((node.branch ?? null) === branch) lastOnLine = node;
    } catch {
      /* a corrupt line cannot be chained onto */
    }
  }
  return { prevHash, last, lastOnLine };
}

export async function appendTimeline(
  repo: string,
  input: AppendInput,
): Promise<TimelineNode> {
  await ensureLatchGitignore(repo);
  await fs.mkdir(path.dirname(timelinePath(repo)), { recursive: true });
  const id = nodeId(input.kind);
  // A `choose` node opens a line named after itself; every later node on that
  // line points back at it through `branch`.
  const branch = input.kind === "choose" ? id : input.branch ?? null;
  const { prevHash, last, lastOnLine } = await readTail(repo, branch);
  const parent =
    input.parent !== undefined
      ? input.parent
      : (lastOnLine?.id ?? (branch === null ? null : last?.id ?? null));
  const base = {
    ...input,
    id,
    at: new Date().toISOString(),
    parent,
    branch,
  };
  const node = {
    ...base,
    prevHash,
    hash: digest(base),
  } as unknown as TimelineNode;
  await fs.appendFile(timelinePath(repo), `${JSON.stringify(node)}\n`, "utf8");
  // `head` follows the latest write; `active` is the user's adoption and only
  // `choose` / `adopt` may change it. A run never silently switches lines.
  const current = await readHead(repo);
  await writeHead(repo, {
    head: node.id,
    active: input.kind === "choose" ? branch : current.active,
  });
  return node;
}

export async function writeHead(repo: string, head: Head): Promise<void> {
  const file = timelineHeadPath(repo);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(head, null, 2)}\n`, "utf8");
}

/** Fold consecutive identical runs so a chatty hook cannot flood the view. */
export type FoldedRun = RunNode & { count: number; firstAt: string; lastAt: string };

export function foldRuns(nodes: TimelineNode[]): (TimelineNode | FoldedRun)[] {
  const out: (TimelineNode | FoldedRun)[] = [];
  for (const node of nodes) {
    const last = out[out.length - 1];
    if (
      node.kind === "run" &&
      last &&
      last.kind === "run" &&
      last.route === node.route &&
      last.snapshotHash === node.snapshotHash &&
      last.routeHash === node.routeHash &&
      last.exitCode === node.exitCode &&
      last.linkId === node.linkId
    ) {
      if ("count" in last) {
        last.count += 1;
        last.lastAt = node.at;
      }
      continue;
    }
    if (node.kind === "run") {
      out.push({ ...node, count: 1, firstAt: node.at, lastAt: node.at });
      continue;
    }
    out.push(node);
  }
  return out;
}

export type Line = {
  /** null is the mainline. */
  branch: Branch;
  /** The choose node that opened this line. */
  openedBy: ChooseNode | null;
  nodes: TimelineNode[];
  /** Last node on this line: what the line currently reads as. */
  current: TimelineNode | null;
};

export function linesOf(nodes: TimelineNode[]): Line[] {
  const chooseById = new Map<string, ChooseNode>();
  for (const node of nodes) {
    if (node.kind === "choose") chooseById.set(node.id, node);
  }
  const map = new Map<string, Line>();
  for (const node of nodes) {
    const key = node.branch ?? "main";
    const line = map.get(key) ?? {
      branch: node.branch,
      openedBy: node.branch ? chooseById.get(node.branch) ?? null : null,
      nodes: [],
      current: null,
    };
    line.nodes.push(node);
    line.current = node;
    map.set(key, line);
  }
  const all = [...map.values()];
  all.sort((a, b) => {
    if (a.branch === null) return -1;
    if (b.branch === null) return 1;
    return (a.nodes[0]?.at ?? "").localeCompare(b.nodes[0]?.at ?? "");
  });
  return all;
}

/** Ancestors of a node, root first. Used for focus and for comparing lines. */
export function ancestry(nodes: TimelineNode[], id: string): TimelineNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const trail: TimelineNode[] = [];
  const seen = new Set<string>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    trail.unshift(cur);
    cur = cur.parent ? byId.get(cur.parent) : undefined;
  }
  return trail;
}

export async function latestJournalHash(repo: string): Promise<string | null> {
  const journal = await readJournal(repo);
  if (!journal) return null;
  return digest(journal).slice(0, 16);
}

export type RecordRunInput = {
  route: string;
  window: string;
  exitCode: number;
  status: Journal["status"];
  linkId?: string | null;
  stage?: string | null;
  snapshotHash: string;
  routeHash: string;
  atomsHash: string;
  branch?: Branch;
};

/**
 * A run is the only node with verdict authority. Recording it never changes the
 * route: it is the observation against which a projection is later compared.
 */
export async function recordRun(repo: string, input: RecordRunInput): Promise<TimelineNode> {
  return appendTimeline(repo, {
    kind: "run",
    branch: input.branch ?? null,
    route: input.route,
    window: input.window,
    exitCode: input.exitCode,
    status: input.status,
    linkId: input.linkId ?? null,
    stage: input.stage ?? null,
    snapshotHash: input.snapshotHash,
    routeHash: input.routeHash,
    atomsHash: input.atomsHash,
    journalHash: await latestJournalHash(repo),
  });
}
