import assert from "node:assert/strict";
import test from "node:test";
import { addDecision, chooseOption } from "../shared/decisions.js";
import { buildBranchView } from "../shared/branchView.js";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

async function decide(repo: string, options: Parameters<typeof addDecision>[1]["options"]) {
  return addDecision(repo, {
    title: "存储选型",
    question: "笔记要不要换 SQLite？",
    route: "daily",
    options,
  });
}

test("a branch line still knows which decision opened it", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    const decision = await decide(repo, [
      { id: "keep-json", label: "继续用 JSON", assumption: { pins: { "policy.active": true } } },
      { id: "sqlite", label: "迁到 SQLite", assumption: { pins: { "policy.active": true } } },
    ]);
    const choose = await chooseOption(repo, { decision: decision.id, option: "sqlite" });

    const view = await buildBranchView(repo);
    const branch = view.lines.find((line) => line.branch === choose.id);
    assert.ok(branch);
    assert.equal(branch.ending.decision, decision.id);
    assert.equal(branch.ending.option, "sqlite");
    // The decision node lives on the mainline; the branch must still resolve it.
    assert.ok(branch.origin);
    assert.equal(branch.origin?.node.id, decision.id);
    assert.ok(branch.ending.predicted, "a branch must carry the projection it was chosen for");
  } finally {
    await cleanup(repo);
  }
});

test("options that project identically are reported, not rendered as a real fork", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    await decide(repo, [
      { id: "a", label: "A", assumption: { pins: { "policy.active": true } } },
      { id: "b", label: "B", assumption: { pins: { "policy.active": true } } },
    ]);
    const view = await buildBranchView(repo);
    assert.ok(
      view.warnings.some((w) => w.includes("落点相同")),
      `expected an indistinguishable-options warning, got ${JSON.stringify(view.warnings)}`,
    );
  } finally {
    await cleanup(repo);
  }
});

test("options that contradict the route constraints are refused, not resolved", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    // daily declares `map.hit => !map.miss`; pinning both is an impossible world.
    await decide(repo, [
      {
        id: "impossible",
        label: "同时命中又未命中",
        assumption: { pins: { "task.present": true, "map.hit": true, "map.miss": true } },
      },
      {
        id: "possible",
        label: "只未命中",
        assumption: { pins: { "task.present": true, "map.miss": true } },
      },
    ]);
    const view = await buildBranchView(repo);
    const options = view.lines[0].decisions[0].options;
    const impossible = options.find((o) => o.id === "impossible");
    assert.ok(impossible);
    assert.match(impossible.error ?? "", /约束冲突/);
    assert.equal(impossible.resolved, null);
    const possible = options.find((o) => o.id === "possible");
    assert.ok(possible);
    assert.equal(possible.error, null);
  } finally {
    await cleanup(repo);
  }
});

test("options that actually diverge are not warned about", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    await decide(repo, [
      {
        id: "hit",
        label: "地图命中",
        assumption: {
          pins: { "task.present": true, "run.contract.ok": true, "policy.active": false, "map.hit": true },
        },
      },
      {
        id: "miss",
        label: "地图未命中",
        assumption: {
          pins: { "task.present": true, "run.contract.ok": true, "policy.active": false, "map.miss": true },
        },
      },
    ]);
    const view = await buildBranchView(repo);
    assert.equal(
      view.warnings.some((w) => w.includes("落点相同")),
      false,
      `unexpected warning: ${JSON.stringify(view.warnings)}`,
    );
  } finally {
    await cleanup(repo);
  }
});
