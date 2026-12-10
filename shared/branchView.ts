import { listCards, readCard } from "./card.js";
import { evaluateAtoms, loadAtomRegistry } from "./atoms.js";
import { readJournal } from "./journal.js";
import { hashRoute } from "./linkmap.js";
import {
  propagateConstraints,
  resolveRoute,
  simulateRoute,
  violatedConstraints,
  type Projection,
  type ResolvedEnding,
  type SlotAnswer,
} from "./projection.js";
import { readRoute } from "./route.js";
import { collectSnapshot } from "./snapshot.js";
import {
  ancestry,
  foldRuns,
  linesOf,
  readTimeline,
  type DecisionNode,
  type FoldedRun,
  type Timeline,
  type TimelineNode,
} from "./timeline.js";

/**
 * The read model behind the timeline screen. It only re-derives projections
 * from stored derivation inputs and attaches the deterministic verdicts that
 * belong to each line. Nothing here writes, and nothing here decides.
 */

export type Verdict = "passed" | "blocked" | "failed" | "awaiting-slot";

export type OptionView = {
  id: string;
  label: string;
  evidence: "recomputed" | "pins-only" | "empty";
  /** Where this option resolves to. This is what the decision "leads to". */
  resolved: {
    exit: number;
    reason: string;
    linkId: string;
    status: Verdict;
    pendingSlot: string | null;
    path: string[];
    assumed: string[];
  } | null;
  /** The whole feasible set, if the caller asked for it. */
  projection: Projection | null;
  /** `verdict:linkId` of the resolved walk. */
  signature: string | null;
  error: string | null;
};

export type DecisionView = {
  node: DecisionNode;
  options: OptionView[];
  chosen: string | null;
};

export type GateView = {
  node: FoldedRun;
  verdict: Verdict;
  label: string;
};

export type EndingView = {
  branch: string | null;
  decision: string | null;
  option: string | null;
  /** Verdict the runner actually produced on this line. */
  verdict: Verdict | "unobserved";
  /** What the chosen option was projected to reach. */
  predicted: string | null;
  /** What the last recorded run on this line reached. */
  realized: string | null;
  diverged: boolean;
  reconcile: { predicted: string; realized: string; note: string } | null;
};

export type LineView = {
  branch: string | null;
  title: string;
  openedAt: string | null;
  nodes: TimelineNode[];
  gates: GateView[];
  decisions: DecisionView[];
  /** The decision this line was opened from, even though its node sits on the mainline. */
  origin: DecisionView | null;
  speculation: { decision: string; option: string; text: string; source: string; at: string }[];
  ending: EndingView;
  current: TimelineNode | null;
};

export type BranchView = {
  repo: string;
  head: string | null;
  lines: LineView[];
  /** Ancestors of head, root first. The currently read path. */
  mainline: string[];
  warnings: string[];
  broken: Timeline["broken"];
};

export function verdictOf(exitCode: number): Verdict {
  if (exitCode === 0) return "passed";
  if (exitCode === 1) return "blocked";
  if (exitCode === 5) return "awaiting-slot";
  return "failed";
}

/** Constraints that both sides can be decided are violated by these facts. */
function signatureOf(resolved: ResolvedEnding | null): string | null {
  if (!resolved) return null;
  return `${resolved.status}:${resolved.linkId}`;
}

function gateLabels(node: FoldedRun): string {
  return `${node.route} · ${node.linkId ?? "?"}`;
}

async function readAtoms(repo: string, routeName: string): Promise<Record<string, boolean>> {
  const route = await readRoute(routeName);
  const registry = await loadAtomRegistry();
  const snapshot = await collectSnapshot(repo, "worktree");
  return evaluateAtoms(route.routingAtoms, snapshot, registry.atoms).values;
}

function evidenceOf(option: DecisionNode["options"][number]): OptionView["evidence"] {
  if (option.assumption.added || option.assumption.removed || option.assumption.changedPaths) {
    return "recomputed";
  }
  if (Object.keys(option.assumption.pins ?? {}).length) return "pins-only";
  if (Object.keys(option.assumption.slots ?? {}).length) return "pins-only";
  return "empty";
}

async function projectOptions(
  repo: string,
  node: DecisionNode,
  slots: Record<string, SlotAnswer>,
  full: boolean,
): Promise<OptionView[]> {
  let atoms: Record<string, boolean> = {};
  let error: string | null = null;
  try {
    atoms = await readAtoms(repo, node.route);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const route = error ? null : await readRoute(node.route).catch(() => null);

  return node.options.map((option) => {
    const evidence = evidenceOf(option);
    if (error || !route) {
      return {
        id: option.id,
        label: option.label,
        evidence,
        resolved: null,
        projection: null,
        signature: null,
        error: error ?? `路由 ${node.route} 不可读`,
      };
    }
    const merged = propagateConstraints(
      route,
      { ...atoms, ...(option.assumption.pins ?? {}) },
      new Set(Object.keys(option.assumption.pins ?? {})),
    );
    const mergedSlots: Record<string, SlotAnswer> = {
      ...slots,
      ...(option.assumption.slots ?? {}),
    };
    const violated = violatedConstraints(route, merged);
    if (violated.length) {
      return {
        id: option.id,
        label: option.label,
        evidence,
        resolved: null,
        projection: null,
        signature: null,
        error: `假设与路由约束冲突：${violated.join("；")}。这个选项在当前事实下不可行。`,
      };
    }
    const resolved = resolveRoute(route, { atoms: merged, slots: mergedSlots });
    return {
      id: option.id,
      label: option.label,
      evidence,
      resolved,
      projection: full ? simulateRoute(route, { atoms: merged, slots: mergedSlots }) : null,
      signature: signatureOf(resolved),
      error: null,
    };
  });
}

function endOfLine(
  line: { branch: string | null; openedBy: { decision: string; option: string; predicted?: string } | null },
  decisions: DecisionView[],
  gates: GateView[],
  reconciles: Map<string, { predicted: string; realized: string; note: string }>,
  origin: DecisionView | null,
): EndingView {
  const decision = line.openedBy?.decision ?? null;
  const option = line.openedBy?.option ?? null;
  // A branch line does not contain its own decision node; look on `origin` too.
  const pools = origin ? [...decisions, origin] : decisions;
  const optionView = decision
    ? pools.find((d) => d.node.id === decision)?.options.find((o) => o.id === option)
    : null;
  const last = gates[gates.length - 1] ?? null;
  const predicted = optionView?.signature ?? line.openedBy?.predicted ?? null;
  const realized = last ? `${last.verdict}:${last.node.linkId ?? "?"}` : null;
  return {
    branch: line.branch,
    decision,
    option,
    verdict: last?.verdict ?? "unobserved",
    predicted,
    realized,
    diverged: Boolean(predicted && realized && predicted !== realized),
    reconcile: decision && option ? reconciles.get(`${decision}:${option}`) ?? null : null,
  };
}

export async function buildBranchView(
  repo: string,
  options: { project?: boolean; slots?: Record<string, SlotAnswer>; full?: boolean } = {},
): Promise<BranchView> {
  const timeline = await readTimeline(repo);
  const warnings: string[] = [...timeline.broken.map((b) => b.reason)];

  const journal = await readJournal(repo);
  const slots: Record<string, SlotAnswer> = {};
  for (const [id, answer] of Object.entries(journal?.slotAnswers ?? {})) {
    if (answer === "pass" || answer === "fail") slots[id] = answer;
  }
  Object.assign(slots, options.slots ?? {});

  const decisionNodes = timeline.nodes.filter((n): n is DecisionNode => n.kind === "decision");
  const reconciles = new Map<string, { predicted: string; realized: string; note: string }>();
  for (const node of timeline.nodes) {
    if (node.kind !== "reconcile") continue;
    reconciles.set(`${node.decision}:${node.option}`, {
      predicted: node.predicted,
      realized: node.realized,
      note: node.note,
    });
  }

  const decisions = new Map<string, DecisionView>();
  for (const node of decisionNodes) {
    const chosen = timeline.nodes.find(
      (n) => n.kind === "choose" && n.decision === node.id,
    ) as { option?: string } | undefined;
    const options_ =
      options.project === false
        ? node.options.map((o) => ({
            id: o.id,
            label: o.label,
            evidence: evidenceOf(o),
            resolved: null,
            projection: null,
            signature: null,
            error: null as string | null,
          }))
        : await projectOptions(repo, node, slots, options.full === true);
    const signatures = options_
      .map((o) => o.signature)
      .filter((s): s is string => Boolean(s));
    if (node.options.length > 1 && signatures.length === node.options.length) {
      const distinct = new Set(signatures);
      if (distinct.size === 1) {
        warnings.push(
          `决定「${node.title}」的 ${node.options.length} 个选项在给定前提下落点相同（${[...distinct][0]}）：当前假设不足以区分它们`,
        );
      }
    }
    decisions.set(node.id, { node, options: options_, chosen: chosen?.option ?? null });
  }

  for (const name of new Set(decisionNodes.map((d) => d.route))) {
    try {
      const route = await readRoute(name);
      if (route.policy === "unique") {
        const probe = simulateRoute(route, { atoms: {}, slots: {} });
        const overlap = probe.warnings.find((w) => w.includes("同时命中"));
        if (overlap) warnings.push(`路由 ${name} 的表不唯一：${overlap}`);
      }
    } catch (e) {
      warnings.push(`路由 ${name} 不可读：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const lines: LineView[] = linesOf(timeline.nodes).map((line) => {
    const folded = foldRuns(line.nodes);
    const gates: GateView[] = folded
      .filter((n): n is FoldedRun => n.kind === "run")
      .map((node) => ({ node, verdict: verdictOf(node.exitCode), label: gateLabels(node) }))
      .sort((a, b) => a.node.at.localeCompare(b.node.at));
    const speculation = line.nodes
      .filter((n) => n.kind === "speculation")
      .map((n) => ({
        decision: (n as { decision: string }).decision,
        option: (n as { option: string }).option,
        text: (n as { text: string }).text,
        source: (n as { source: string }).source,
        at: n.at,
      }));
    const lineDecisions = [...decisions.values()].filter((d) =>
      line.nodes.some((n) => n.id === d.node.id),
    );
    const origin = line.openedBy ? decisions.get(line.openedBy.decision) ?? null : null;
    const ending = endOfLine(line, lineDecisions, gates, reconciles, origin);
    return {
      branch: line.branch,
      title: line.openedBy ? `选择 ${line.openedBy.option}` : line.nodes.length ? "主线" : "空线",
      openedAt: line.nodes[0]?.at ?? null,
      nodes: line.nodes,
      gates,
      decisions: lineDecisions,
      origin,
      speculation,
      ending,
      current: line.current,
    };
  });

  return {
    repo,
    head: timeline.head,
    lines,
    mainline: ancestry(timeline.nodes, timeline.head ?? "").map((n) => n.id),
    warnings: [...new Set(warnings)],
    broken: timeline.broken,
  };
}

/** Deterministic facts a reader needs before trusting a line. */
export async function timelineFacts(repo: string): Promise<{
  routeHashes: Record<string, string>;
  cards: { name: string; status: string }[];
  hasJournal: boolean;
  journalStatus: string | null;
}> {
  const timeline = await readTimeline(repo);
  const routeHashes: Record<string, string> = {};
  for (const node of timeline.nodes) {
    if (node.kind !== "decision" && node.kind !== "run") continue;
    if (routeHashes[node.route]) continue;
    try {
      routeHashes[node.route] = hashRoute(await readRoute(node.route));
    } catch {
      routeHashes[node.route] = "missing";
    }
  }
  const cards: { name: string; status: string }[] = [];
  for (const name of await listCards()) {
    try {
      const card = await readCard(name);
      cards.push({ name: card.name, status: card.status });
    } catch {
      /* doctor reports broken cards */
    }
  }
  const journal = await readJournal(repo);
  return {
    routeHashes,
    cards,
    hasJournal: Boolean(journal),
    journalStatus: journal?.status ?? null,
  };
}
