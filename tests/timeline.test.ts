import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import {
  ancestry,
  foldRuns,
  linesOf,
  readTimeline,
  recordRun,
  verifyTimeline,
} from "../shared/timeline.js";
import {
  addDecision,
  chooseOption,
  reconcile,
  speculate,
  adoptLine,
} from "../shared/decisions.js";
import { buildBranchView } from "../shared/branchView.js";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

const OPTIONS = [
  {
    id: "keep-json",
    label: "继续用 JSON",
    assumption: { pins: { "policy.active": true } },
  },
  {
    id: "sqlite",
    label: "迁到 SQLite",
    assumption: {
      changedPaths: ["src/store.ts"],
      pins: { "policy.active": true },
    },
  },
];

async function decide(repo: string) {
  return addDecision(repo, {
    title: "存储选型",
    question: "这次要不要把笔记从 JSON 改成 SQLite？",
    route: "daily",
    options: OPTIONS,
  });
}

test("the timeline is an append-only log with a verifiable chain", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    const decision = await decide(repo);
    await chooseOption(repo, { decision: decision.id, option: "sqlite" });

    const timeline = await readTimeline(repo);
    assert.equal(timeline.nodes.length, 2);
    assert.equal(timeline.broken.length, 0);
    assert.deepEqual(verifyTimeline(timeline.nodes), []);

    // A branch is a parent pointer, not an overwrite.
    const [, choose] = timeline.nodes;
    assert.equal(choose.kind, "choose");
    assert.equal(choose.parent, decision.id);
  } finally {
    await cleanup(repo);
  }
});

test("a decision must have at least two options and they must be unique", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await assert.rejects(
      () =>
        addDecision(repo, {
          title: "单选项",
          question: "这算决定吗？",
          route: "daily",
          options: [{ id: "only", label: "只有一条", assumption: {} }],
        }),
      /至少两个选项/,
    );
    await assert.rejects(
      () =>
        addDecision(repo, {
          title: "重复",
          question: "重复 id",
          route: "daily",
          options: [
            { id: "a", label: "A", assumption: {} },
            { id: "a", label: "B", assumption: {} },
          ],
        }),
      /重复/,
    );
  } finally {
    await cleanup(repo);
  }
});

test("choosing an option twice is refused rather than silently re-rooted", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    const decision = await decide(repo);
    await chooseOption(repo, { decision: decision.id, option: "sqlite" });
    await assert.rejects(
      () => chooseOption(repo, { decision: decision.id, option: "keep-json" }),
      /已经选过/,
    );
  } finally {
    await cleanup(repo);
  }
});

test("runs are recorded as facts and fold when identical", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    const base = {
      route: "daily",
      window: "worktree",
      exitCode: 1,
      status: "blocked" as const,
      linkId: "absent",
      stage: "entry",
      snapshotHash: "snap1",
      routeHash: "route1",
      atomsHash: "atoms1",
    };
    await recordRun(repo, base);
    await recordRun(repo, base);
    await recordRun(repo, { ...base, exitCode: 0, status: "passed", linkId: "done" });

    const timeline = await readTimeline(repo);
    const folded = foldRuns(timeline.nodes);
    assert.equal(folded.length, 2);
    const first = folded[0];
    assert.equal(first.kind, "run");
    assert.equal("count" in first ? first.count : 0, 2);
  } finally {
    await cleanup(repo);
  }
});

test("a projection never gains verdict authority from adoption", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    const decision = await decide(repo);
    const choose = await chooseOption(repo, { decision: decision.id, option: "sqlite" });
    const timeline = await readTimeline(repo);
    const [decisionNode, chooseNode] = timeline.nodes;
    assert.equal(decisionNode.kind, "decision");
    assert.equal(chooseNode.kind, "choose");
    assert.equal(choose.id, chooseNode.id);

    // The encoded assumption is still an assumption: no run, no verdict.
    const view = await buildBranchView(repo, { project: false });
    const main = view.lines.find((line) => line.branch === null);
    assert.ok(main);
    assert.equal(main.ending.verdict, "unobserved");
    assert.equal(main.ending.realized, null);

    const branchLine = view.lines.find((line) => line.branch === choose.id);
    assert.ok(branchLine, "the chosen option must open a line");
    assert.equal(branchLine.ending.option, "sqlite");
    assert.equal(branchLine.ending.verdict, "unobserved");
  } finally {
    await cleanup(repo);
  }
});

test("prediction and reality are kept side by side when they diverge", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    const decision = await decide(repo);
    const choose = await chooseOption(repo, { decision: decision.id, option: "sqlite" });
    await recordRun(repo, {
      route: "daily",
      window: "worktree",
      exitCode: 1,
      status: "blocked",
      linkId: "stop-discipline",
      stage: "discipline",
      snapshotHash: "snap1",
      routeHash: "route1",
      atomsHash: "atoms1",
      branch: choose.id,
    });
    await reconcile(repo, {
      decision: decision.id,
      option: "sqlite",
      predicted: "passed:done",
      realized: "blocked:stop-discipline",
      note: "迁库时顺手带进了 useEffect",
    });

    const view = await buildBranchView(repo, { project: false });
    const branchLine = view.lines.find((line) => line.branch === choose.id);
    assert.ok(branchLine);
    assert.equal(branchLine.ending.verdict, "blocked");
    assert.equal(branchLine.ending.realized, "blocked:stop-discipline");
    assert.equal(branchLine.ending.diverged, false); // no projection was computed here
    assert.ok(branchLine.ending.reconcile);
    assert.equal(branchLine.ending.reconcile?.realized, "blocked:stop-discipline");
    assert.ok(branchLine.ending.reconcile?.note.includes("useEffect"));
  } finally {
    await cleanup(repo);
  }
});

test("speculation is stored but never counted as a verdict", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    const decision = await decide(repo);
    await speculate(repo, {
      decision: decision.id,
      option: "sqlite",
      text: "应该会把启动时间压到 200ms 以内",
      source: "model:test",
    });
    const timeline = await readTimeline(repo);
    const node = timeline.nodes.find((n) => n.kind === "speculation");
    assert.ok(node);
    assert.equal((node as { source: string }).source, "model:test");

    const view = await buildBranchView(repo, { project: false });
    assert.equal(view.lines.every((line) => line.ending.verdict !== "passed"), true);
    const speculation = view.lines.flatMap((line) => line.speculation);
    assert.equal(speculation.length, 1);
  } finally {
    await cleanup(repo);
  }
});

test("a line is a parent chain, and adopting switches which chain is read", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    await writePolicy(repo);
    const decision = await decide(repo);
    const choose = await chooseOption(repo, { decision: decision.id, option: "sqlite" });
    const timeline = await readTimeline(repo);
    const chain = ancestry(timeline.nodes, choose.id).map((n) => n.id);
    assert.deepEqual(chain, [decision.id, choose.id]);

    await recordRun(repo, {
      route: "daily",
      window: "worktree",
      exitCode: 0,
      status: "passed",
      linkId: "done",
      stage: "after-follow",
      snapshotHash: "snap2",
      routeHash: "route1",
      atomsHash: "atoms1",
      branch: choose.id,
    });

    const after = await readTimeline(repo);
    assert.equal(after.active, choose.id);
    const lines = linesOf(after.nodes);
    const branch = lines.find((l) => l.branch === choose.id);
    assert.ok(branch);
    assert.equal(branch.nodes.length, 2, "choose + run on the adopted line");
    assert.equal(branch.current?.kind, "run");

    await adoptLine(repo, null);
    const main = await readTimeline(repo);
    assert.equal(main.active, null, "adopting the mainline is explicit and reversible");
    const decisionOnly = linesOf(main.nodes).find((l) => l.branch === null);
    assert.ok(decisionOnly);
    assert.equal(decisionOnly.nodes.length, 1);
    assert.equal(path.basename(timelinePathOf(main.repo)), "timeline.jsonl");
  } finally {
    await cleanup(repo);
  }
});

function timelinePathOf(repo: string): string {
  return path.join(repo, ".latch", "timeline.jsonl");
}

test("a corrupt line is reported and does not take the rest of the file with it", async () => {
  const repo = await makeRepo({ agents: false });
  try {
    const decision = await decide(repo);
    const file = path.join(repo, ".latch", "timeline.jsonl");
    const fs = await import("node:fs/promises");
    await fs.appendFile(file, "{not json\n", "utf8");
    const timeline = await readTimeline(repo);
    assert.equal(timeline.nodes.length, 1);
    assert.equal(timeline.nodes[0].id, decision.id);
    assert.ok(timeline.broken.length > 0);
  } finally {
    await cleanup(repo);
  }
});
