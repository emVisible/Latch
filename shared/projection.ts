import { evaluateAtoms, loadAtomRegistry } from "./atoms.js";
import { feasibleAssignment, hashRoute, parseConstraint } from "./linkmap.js";
import { evalExpr } from "./molecule.js";
import { readRoute, type RouteDefinition } from "./route.js";
import { projectSnapshot, type Snapshot } from "./snapshot.js";

/**
 * A projection is a deterministic replay of the compiled decision table under a
 * hypothetical set of facts. It never executes a domain, never touches the
 * journal, and carries no verdict authority. `Run` records do; see timeline.ts.
 */

export type SlotAnswer = "pass" | "fail";

export type ProjectionInput = {
  atoms: Record<string, boolean>;
  slots: Record<string, SlotAnswer>;
  limit?: number;
};

export type ProjectedEnding = {
  exit: number;
  reason: string;
  linkId: string;
  stage: string;
  path: string[];
  values: Record<string, boolean>;
  status: "passed" | "blocked" | "failed" | "awaiting-slot";
};

export type Projection = {
  route: string;
  ok: boolean;
  endings: ProjectedEnding[];
  warnings: string[];
  truncated: boolean;
  states: number;
};

const DEFAULT_LIMIT = 64;
const MAX_UNKNOWN = 8;

function statusOf(exit: number): ProjectedEnding["status"] {
  if (exit === 0) return "passed";
  if (exit === 5) return "awaiting-slot";
  if (exit === 1) return "blocked";
  return "failed";
}

function resultAtomValues(
  route: RouteDefinition,
  values: Record<string, boolean>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [name, spec] of Object.entries(route.resultAtoms ?? {})) {
    if (!(name in values)) continue;
    out[name] = values[name];
  }
  return out;
}

function slotState(
  route: RouteDefinition,
  slotId: string,
  values: Record<string, boolean>,
): "pass" | "fail" | "unanswered" {
  let answered = false;
  let pass = false;
  for (const [name, spec] of Object.entries(route.resultAtoms ?? {})) {
    if (spec.from !== "slot" || spec.slot !== slotId) continue;
    if (spec.field === "answered") answered = values[name] === true;
    if (spec.field === "pass") pass = values[name] === true;
  }
  if (!answered) return "unanswered";
  return pass ? "pass" : "fail";
}

/** Restrict a constraints list to the atoms this stage actually observes. */
function localConstraints(route: RouteDefinition, scope: string[]): [string, string][] {
  const set = new Set(scope);
  return (route.constraints ?? [])
    .map(parseConstraint)
    .filter((c): c is [string, string] => c !== null)
    .filter(([a, b]) => set.has(a) && set.has(b.replace(/^!/, "")));
}

export function simulateRoute(
  route: RouteDefinition,
  input: ProjectionInput,
): Projection {
  const limit = input.limit ?? DEFAULT_LIMIT;
  const endings: ProjectedEnding[] = [];
  const warnings: string[] = [];
  let truncated = false;
  let states = 0;
  const seen = new Set<string>();

  function record(exit: number, reason: string, linkId: string, stage: string, trail: string[], values: Record<string, boolean>) {
    if (endings.length >= limit) {
      truncated = true;
      return;
    }
    const signature = `${exit}:${linkId}:${stage}:${JSON.stringify(values)}`;
    if (endings.some((e) => `${e.exit}:${e.linkId}:${e.stage}:${JSON.stringify(e.values)}` === signature)) return;
    endings.push({
      exit,
      reason,
      linkId,
      stage,
      path: trail,
      values,
      status: statusOf(exit),
    });
  }

  function walk(
    stageId: string,
    values: Record<string, boolean>,
    trail: string[],
    rounds: number,
  ): void {
    if (truncated) return;
    if (rounds >= route.maxRounds) {
      record(4, `超过 maxRounds=${route.maxRounds}，链路未到达 stop`, "max-rounds", stageId, trail, values);
      return;
    }
    const stage = route.stages[stageId];
    if (!stage) {
      warnings.push(`未知阶段 ${stageId}`);
      record(2, `未知阶段 ${stageId}`, "unknown-stage", stageId, trail, values);
      return;
    }
    states++;
    if (states > 4096) {
      truncated = true;
      warnings.push("状态数超过 4096，投影已截断");
      return;
    }

    const scopeSignature = stage.scope.map((name) => `${name}=${values[name] ? 1 : 0}`).join(",");
    const key = `${stageId}|${scopeSignature}|${rounds}`;
    if (seen.has(key)) {
      warnings.push(`阶段 ${stageId} 在相同取值上重复出现，已停止`);
      return;
    }
    seen.add(key);

    const unknown = stage.scope.filter((name) => !(name in values));
    if (unknown.length > MAX_UNKNOWN) {
      truncated = true;
      warnings.push(`阶段 ${stageId} 有 ${unknown.length} 个未知原子，超过 ${MAX_UNKNOWN} 个，已截断`);
      return;
    }

    const constraints = localConstraints(route, stage.scope);
    const total = 1 << unknown.length;
    for (let mask = 0; mask < total; mask++) {
      if (truncated) return;
      const merged = { ...values };
      unknown.forEach((name, i) => {
        merged[name] = (mask & (1 << i)) !== 0;
      });
      if (!feasibleAssignment(merged, constraints)) continue;

      const hits = stage.links.filter((link) => {
        try {
          return evalExpr(link.when, merged, route.molecules ?? {});
        } catch {
          return false;
        }
      });
      if (hits.length === 0) {
        warnings.push(`阶段 ${stageId} 无 link 命中：${JSON.stringify(Object.fromEntries(stage.scope.map((n) => [n, merged[n]])))}`);
        record(2, "没有 link 命中", "no-link", stageId, trail, merged);
        continue;
      }
      const link = route.policy === "first" || route.policy === "priority" ? hits[0] : hits[0];
      if (hits.length > 1 && route.policy === "unique") {
        warnings.push(`阶段 ${stageId} 同时命中 ${hits.map((h) => h.id).join(" 与 ")}，投影按第一条前进`);
      }

      const to = link.to;
      const nextTrail = [...trail, link.id];
      if (to.kind === "stop") {
        record(to.exit, to.reason, link.id, stageId, nextTrail, merged);
        continue;
      }
      if (to.kind === "ask") {
        const state = slotState(route, to.slot, merged);
        if (state === "unanswered") {
          record(5, `等待 slot ${to.slot}`, link.id, stageId, nextTrail, merged);
          continue;
        }
        walk(to.then, merged, nextTrail, rounds + 1);
        continue;
      }
      walk(to.then, merged, nextTrail, rounds + 1);
    }
  }

  walk("entry", { ...input.atoms }, [], 0);

  return {
    route: route.name,
    ok: !truncated && warnings.length === 0,
    endings,
    warnings,
    truncated,
    states,
  };
}

export async function projectRoute(
  routeName: string,
  input: ProjectionInput,
): Promise<Projection> {
  return simulateRoute(await readRoute(routeName), input);
}

/**
 * Constraints are facts about the world, so a hypothetical must satisfy them.
 * Pinned atoms are authoritative and never rewritten; every other atom is
 * derived from them. This is what keeps `map.hit => !map.miss` true without
 * discarding the fact the option actually changed.
 */
export function propagateConstraints(
  route: RouteDefinition,
  atoms: Record<string, boolean>,
  locked: Set<string>,
): Record<string, boolean> {
  const out = { ...atoms };
  const edges = (route.constraints ?? [])
    .map(parseConstraint)
    .filter((c): c is [string, string] => c !== null);

  for (let round = 0; round < edges.length + 2; round++) {
    let changed = false;
    for (const [a, b] of edges) {
      const neg = b.startsWith("!");
      const target = neg ? b.slice(1) : b;
      if (!(a in out) || !(target in out)) continue;

      // `a => target` (or `a => !target`) holds. When one side is pinned, the
      // other side follows; when both are pinned and disagree, nothing can be
      // derived and violatedConstraints reports it.
      const aLocked = locked.has(a);
      const tLocked = locked.has(target);

      // a is true: target must hold.
      if (out[a]) {
        const want = !neg;
        if (out[target] !== want) {
          if (tLocked) {
            // Cannot satisfy the constraint by touching the pinned side.
            if (!aLocked) {
              out[a] = false;
              changed = true;
            }
          } else {
            out[target] = want;
            changed = true;
          }
        }
      }

      // target does not hold: a must be false (contrapositive).
      const holds = neg ? !out[target] : out[target];
      if (!holds && out[a]) {
        if (aLocked) {
          if (!tLocked) {
            out[target] = !neg;
            changed = true;
          }
        } else {
          out[a] = false;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return out;
}

/** Constraints that both sides can be decided are violated by these facts. */
export function violatedConstraints(
  route: RouteDefinition,
  atoms: Record<string, boolean>,
): string[] {
  const out: string[] = [];
  for (const raw of route.constraints ?? []) {
    const [a, b] = parseConstraint(raw) ?? [];
    if (!a || !b) continue;
    const neg = b.startsWith("!");
    const target = neg ? b.slice(1) : b;
    if (!(a in atoms) || !(target in atoms)) continue;
    const holds = neg ? !(atoms[a] && atoms[target]) : atoms[a] ? atoms[target] : true;
    if (!holds) out.push(raw);
  }
  return out;
}

export type ResolvedEnding = {
  exit: number;
  reason: string;
  linkId: string;
  stage: string;
  path: string[];
  status: ProjectedEnding["status"];
  /** Atoms the walk needed but was not given. Treated as false, and reported. */
  assumed: string[];
  /** The slot the walk stopped at, if it stopped on one. */
  pendingSlot: string | null;
};

/**
 * Walk the table once. Given facts are used as they are; an atom that was not
 * supplied is treated as false but named in `assumed`. This is what a decision
 * projection wants: "if I choose this, where does it end", not "which endings
 * are still open".
 */
export function resolveRoute(
  route: RouteDefinition,
  input: ProjectionInput,
): ResolvedEnding {
  const values: Record<string, boolean> = {};
  for (const name of route.routingAtoms ?? []) {
    if (typeof input.atoms[name] === "boolean") values[name] = input.atoms[name];
  }
  for (const [name, value] of Object.entries(input.atoms)) values[name] = value;
  const slots = { ...input.slots };
  const assumed = new Set<string>();
  const trail: string[] = [];

  function finish(
    exit: number,
    reason: string,
    linkId: string,
    stage: string,
    pendingSlot: string | null = null,
  ): ResolvedEnding {
    return {
      exit,
      reason,
      linkId,
      stage,
      path: trail,
      status: statusOf(exit),
      assumed: [...assumed].sort(),
      pendingSlot,
    };
  }

  let stageId = "entry";
  for (let round = 0; round < route.maxRounds; round++) {
    const stage = route.stages[stageId];
    if (!stage) return finish(2, `未知阶段 ${stageId}`, "unknown-stage", stageId);
    // Any scope atom we were not given is a genuine unknown for this walk.
    for (const name of stage.scope) {
      if (!(name in values)) assumed.add(name);
    }

    const hits = stage.links.filter((link) => {
      try {
        return evalExpr(link.when, values, route.molecules ?? {});
      } catch {
        return false;
      }
    });
    const link = hits[0];
    if (!link) {
      return finish(2, "没有 link 命中", "no-link", stageId);
    }
    trail.push(link.id);

    const to = link.to;
    if (to.kind === "stop") return finish(to.exit, to.reason, link.id, stageId);
    if (to.kind === "ask") {
      if (slots[to.slot] === undefined) {
        return finish(5, `等待 slot ${to.slot}`, link.id, stageId, to.slot);
      }
      // Answering a slot produces its result atoms for the next round.
      const answered = true;
      const passed = slots[to.slot] === "pass";
      for (const [name, spec] of Object.entries(route.resultAtoms ?? {})) {
        if (spec.from !== "slot" || spec.slot !== to.slot) continue;
        values[name] = spec.field === "answered" ? answered : passed;
      }
      stageId = to.then;
      continue;
    }
    if (to.kind === "goto") {
      stageId = to.then;
      continue;
    }
    // `run`: the domains are not executed. Their result atoms are unknown, so
    // the walk treats them as false and names them, rather than guessing ok.
    for (const name of Object.keys(route.resultAtoms ?? {})) {
      const spec = route.resultAtoms[name];
      if (spec.from === "domain" && spec.domain === to.domain && !(name in values)) {
        assumed.add(name);
      }
    }
    stageId = to.then;
  }

  return finish(4, `超过 maxRounds=${route.maxRounds}`, "max-rounds", stageId);
}

export type EndingDiff = {
  added: string[];
  removed: string[];
  kept: string[];
};

export function endingSignature(ending: ProjectedEnding): string {
  return `${ending.status}:${ending.exit}:${ending.linkId}@${ending.stage}`;
}

export function diffEndings(before: Projection, after: Projection): EndingDiff {
  const a = new Set(before.endings.map(endingSignature));
  const b = new Set(after.endings.map(endingSignature));
  return {
    added: [...b].filter((x) => !a.has(x)).sort(),
    removed: [...a].filter((x) => !b.has(x)).sort(),
    kept: [...a].filter((x) => b.has(x)).sort(),
  };
}

export type Counterfactual = {
  atom: string;
  from: boolean;
  to: boolean;
  diff: EndingDiff;
  projection: Projection;
};

export type CounterfactualReport = {
  route: string;
  baseline: Projection;
  flips: Counterfactual[];
  /** Single flips that turn every blocked baseline ending into a passing one. */
  repairs: Counterfactual[];
  warnings: string[];
};

/**
 * Nearest alternatives: flip one routing atom and replay the table. This is the
 * mechanically honest form of "如果当初选择的是这么走".
 */
export async function counterfactuals(
  routeName: string,
  options: { atoms?: Record<string, boolean>; slots?: Record<string, SlotAnswer>; k?: number } = {},
): Promise<CounterfactualReport> {
  const route = await readRoute(routeName);
  const registry = await loadAtomRegistry();
  const baseAtoms = options.atoms ?? {};
  const slots = options.slots ?? {};
  const baseline = simulateRoute(route, { atoms: baseAtoms, slots });
  const k = Math.max(1, Math.min(2, options.k ?? 1));
  const candidates = (route.routingAtoms ?? []).filter((name) => typeof baseAtoms[name] === "boolean");
  const warnings: string[] = [];

  const flips: Counterfactual[] = [];
  const repairs: Counterfactual[] = [];

  if (k === 1) {
    for (const atom of candidates) {
      const from = baseAtoms[atom];
      const next = { ...baseAtoms, [atom]: !from };
      const projection = simulateRoute(route, { atoms: next, slots });
      const diff = diffEndings(baseline, projection);
      if (diff.added.length === 0 && diff.removed.length === 0) continue;
      const item: Counterfactual = { atom, from, to: !from, diff, projection };
      flips.push(item);
      const baselineAllBlocked = baseline.endings.length > 0 && baseline.endings.every((e) => e.exit !== 0);
      const nowPassing = projection.endings.some((e) => e.exit === 0);
      if (baselineAllBlocked && nowPassing) repairs.push(item);
    }
  } else {
    const names = candidates.slice(0, 10);
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const next = {
          ...baseAtoms,
          [names[i]]: !baseAtoms[names[i]],
          [names[j]]: !baseAtoms[names[j]],
        };
        const projection = simulateRoute(route, { atoms: next, slots });
        const diff = diffEndings(baseline, projection);
        if (diff.added.length === 0 && diff.removed.length === 0) continue;
        flips.push({ atom: `${names[i]}+${names[j]}`, from: baseAtoms[names[i]], to: !baseAtoms[names[i]], diff, projection });
      }
    }
    if (candidates.length > names.length) warnings.push(`只枚举了前 ${names.length} 个原子`);
  }

  return { route: routeName, baseline, flips, repairs, warnings };
}

export type OptionAssumption = {
  added?: string[];
  removed?: string[];
  changedPaths?: string[];
  pins?: Record<string, boolean>;
  slots?: Record<string, SlotAnswer>;
};

export type OptionProjection = {
  assumption: OptionAssumption;
  atoms: Record<string, boolean>;
  slots: Record<string, SlotAnswer>;
  /** The walk this option resolves to. This is the decision's projection. */
  resolved: ResolvedEnding;
  /** The whole feasible set, for the "not this world either" question. */
  projection: Projection;
  evidence: "recomputed" | "pins-only" | "empty";
  snapshotHash: string;
  routeHash: string;
  atomsHash: string;
  computedAt: string;
};

/**
 * Recompute atoms on a hypothetical snapshot. Real atom code, hypothetical
 * facts: a projection may be deterministic without ever being observed.
 */
export async function projectOption(
  repo: string,
  routeName: string,
  assumption: OptionAssumption,
  base: Snapshot,
): Promise<OptionProjection> {
  const registry = await loadAtomRegistry();
  const route = await readRoute(routeName);
  const mutated =
    assumption.added || assumption.removed || assumption.changedPaths
      ? projectSnapshot(base, {
          added: assumption.added,
          removed: assumption.removed,
          changedPaths: assumption.changedPaths,
        })
      : base;
  const evaluation = evaluateAtoms(route.routingAtoms, mutated, registry.atoms);
  const atoms = { ...evaluation.values };
  for (const [name, value] of Object.entries(assumption.pins ?? {})) atoms[name] = value;
  const slots = { ...(assumption.slots ?? {}) };
  const projection = simulateRoute(route, { atoms, slots });
  const resolved = resolveRoute(route, { atoms, slots });
  const patched = Boolean(assumption.added || assumption.removed || assumption.changedPaths);
  const evidence: OptionProjection["evidence"] =
    patched ? "recomputed" : Object.keys(assumption.pins ?? {}).length || Object.keys(slots).length ? "pins-only" : "empty";
  return {
    assumption,
    atoms,
    slots,
    resolved,
    projection,
    evidence,
    snapshotHash: mutated.hash,
    routeHash: hashRoute(route),
    atomsHash: registry.hash,
    computedAt: new Date().toISOString(),
  };
}

