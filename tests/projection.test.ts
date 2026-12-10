import assert from "node:assert/strict";
import test from "node:test";
import { ENABLED_POLICY } from "./helpers.js";
import { simulateRoute, counterfactuals, diffEndings } from "../shared/projection.js";
import { readRoute } from "../shared/route.js";

const baseAtoms: Record<string, boolean> = {
  "task.present": false,
  "claim.unsourced": false,
  "claim.unresolved": false,
  "write.undeclared": false,
  "policy.active": false,
  "changes.present": false,
  "diff.useEffect": false,
  "diff.tabKeepalive": false,
  "diff.earlyReturnToTernary": false,
  "diff.moduleConstCase": false,
  "map.hit": false,
  "map.miss": false,
  "map.ambiguous": false,
};

test("a projection never executes and only reports table terminals", async () => {
  const route = await readRoute("daily");
  const result = simulateRoute(route, { atoms: baseAtoms, slots: {} });
  assert.ok(result.endings.length > 0);
  const first = result.endings[0];
  assert.equal(first.exit, 1);
  assert.equal(first.linkId, "absent");
  assert.equal(first.status, "blocked");
});

test("an answered slot changes the projected ending without running anything", async () => {
  const route = await readRoute("daily");
  const atoms = {
    ...baseAtoms,
    "task.present": true,
    "policy.active": true,
    "changes.present": true,
  };
  const pending = simulateRoute(route, { atoms, slots: {} });
  assert.ok(
    pending.endings.some((e) => e.exit === 5),
    `expected an awaiting-slot ending, got ${JSON.stringify(pending.endings.map((e) => e.linkId))}`,
  );

  const answered = simulateRoute(route, { atoms, slots: { "style-drift": "fail" } });
  assert.ok(
    answered.endings.some((e) => e.linkId === "slot-failed" || e.linkId === "discipline-failed"),
    `expected a failure ending, got ${JSON.stringify(answered.endings.map((e) => e.linkId))}`,
  );
});

test("a single atom flip is reported as a concrete counterfactual", async () => {
  const route = await readRoute("daily");
  const blocked = { ...baseAtoms, "task.present": true };
  const baseline = simulateRoute(route, { atoms: blocked, slots: {} });
  const pinned = simulateRoute(route, {
    atoms: { ...blocked, "map.miss": true },
    slots: {},
  });
  const diff = diffEndings(baseline, pinned);
  assert.ok(
    diff.removed.length + diff.added.length > 0,
    "changing a fact must change the reachable endings",
  );

  const report = await counterfactuals("daily", { atoms: blocked, slots: {}, k: 1 });
  assert.equal(report.route, "daily");
  for (const flip of report.flips) {
    assert.equal(typeof flip.atom, "string");
    assert.notEqual(flip.from, flip.to);
  }
});

test("the compiler refuses to project an indistinguishable table silently", async () => {
  const route = await readRoute("change-discipline");
  const result = simulateRoute(route, { atoms: {}, slots: {} });
  // Every feasible assignment must land on exactly one terminal or one wait.
  assert.ok(result.endings.length >= 1);
  assert.equal(
    result.warnings.some((w) => w.includes("同时命中")),
    false,
    `unexpected overlap: ${result.warnings.join("; ")}`,
  );
});

test("a permitted policy enables the discipline facts", async () => {
  const route = await readRoute("daily");
  const result = simulateRoute(route, {
    atoms: { ...baseAtoms, "task.present": true, "policy.active": true },
    slots: {},
  });
  assert.ok(result.endings.length > 0);
  assert.equal(ENABLED_POLICY.changeDiscipline.enabled, true);
});
