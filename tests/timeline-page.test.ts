import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("the timeline never lets the web assert a verdict", async () => {
  const page = await fs.readFile(path.join(root, "web/src/pages/TimelinePage.tsx"), "utf8");
  const server = await fs.readFile(path.join(root, "server/index.ts"), "utf8");

  // A verdict is written by the runner only. The page may not create runs,
  // answer slots, or post an exit code.
  for (const token of ["runRoute", "recordRun", "answerSlot", "exitCode:", "verdict:"]) {
    if (token === "verdict:") {
      // A local helper parameter is fine; posting a verdict is not.
      assert.doesNotMatch(page, /body:\s*JSON\.stringify\([^)]*verdict/);
      continue;
    }
    assert.equal(page.includes(token), false, `TimelinePage must not contain ${token}`);
  }
  // The web has exactly two writes: record a decision, adopt an option.
  const posts = [...server.matchAll(/app\.(post|put|patch|delete)\(\s*"([^"]+)"/g)].map(
    (m) => `${m[1]} ${m[2]}`,
  );
  assert.deepEqual(posts.sort(), [
    "delete /api/timeline/choose",
    "post /api/timeline/choose",
    "post /api/timeline/decision",
    "post /api/timeline/import",
  ]);
});

test("fact and hypothesis are separate DOM structures, not labels on one", async () => {
  const page = await fs.readFile(path.join(root, "web/src/pages/TimelinePage.tsx"), "utf8");
  assert.match(page, /className="ending-observed"/);
  assert.match(page, /className="ending-projection"/);
  // The projection tag must be rendered as its own element.
  assert.match(page, /projection-tag">SPECULATIVE PROJECTION</);
  // Verdict labels must exist as words, never as colour alone.
  for (const word of ["PASS", "BLOCKED", "FAILED", "NEEDS SLOT", "UNOBSERVED"]) {
    assert.ok(page.includes(word), `verdict word ${word} missing`);
  }
});

test("the branch lanes use a fixed spine, not a freeform canvas", async () => {
  const css = await fs.readFile(path.join(root, "web/src/index.css"), "utf8");
  assert.match(css, /\.lanes\s*\{/);
  assert.match(css, /grid-auto-flow:\s*column/);
  // No physics layout, no bundling, no radial default.
  assert.equal(css.includes("force-directed"), false);
  assert.equal(css.includes("edge-bundle"), false);
  // The projection must be a dashed inset, distinct from the observed card.
  assert.match(css, /\.ending-projection\s*\{[^}]*border:\s*1\.5px dashed/s);
});
