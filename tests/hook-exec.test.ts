import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addTarget } from "../shared/init.js";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

/**
 * `latch hook exec` is what client adapters actually call. These tests drive the
 * real CLI with a real stdin, because the contract is "one JSON object out, exit
 * code decides".
 */

const CLI = path.join(process.cwd(), "cli/run.ts");
const TSX = path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs");

function hookExec(
  cwd: string,
  event: string,
  extra: string[] = [],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--import", TSX, CLI, "hook", "exec", "--stdin", ...extra],
      { cwd, env: { ...process.env } },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? (err as { code: number }).code
            : err
              ? 1
              : 0;
        resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
    child.stdin?.end(event);
  });
}

async function commit(repo: string): Promise<void> {
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync(
    "git",
    ["-C", repo, "-c", "user.email=p@l.test", "-c", "user.name=p", "commit", "-qm", "i"],
    { stdio: "ignore" },
  );
}

test("S1-T1 hook exec allows a clean repo and denies a violating diff", async () => {
  const repo = await makeRepo();
  // The gate is change-discipline, so the repo has to enable it and be clean.
  await writePolicy(repo);
  await commit(repo);
  const settings = await makeRepo({ config: "none" });
  try {
    const clean = await hookExec(repo, JSON.stringify({ repo, tool: "bash" }));
    assert.equal(clean.code, 0, clean.stderr);
    const cleanDecision = JSON.parse(clean.stdout) as { allow: boolean; route: string };
    assert.equal(cleanDecision.allow, true);
    assert.equal(cleanDecision.route, "change-discipline");

    await fs.writeFile(path.join(repo, "bad.tsx"), "const x = useEffect(() => {});\n");
    const denied = await hookExec(repo, JSON.stringify({ repo }));
    assert.equal(denied.code, 2, denied.stderr);
    const deniedDecision = JSON.parse(denied.stdout) as { allow: boolean; linkId: string };
    assert.equal(deniedDecision.allow, false);

    const broken = await hookExec(repo, "not json");
    assert.equal(broken.code, 2);
    const brokenDecision = JSON.parse(broken.stdout) as { allow: boolean; status: string };
    assert.equal(brokenDecision.allow, false);
    assert.equal(brokenDecision.status, "invalid-event");

    // A malformed event with flags still answers with one JSON object.
    const flagged = await hookExec(repo, "still not json", ["--route", "daily"]);
    assert.equal(flagged.code, 2);
    const flaggedDecision = JSON.parse(flagged.stdout) as { route: string; status: string };
    assert.equal(flaggedDecision.status, "invalid-event");
    assert.equal(flaggedDecision.route, "daily");
  } finally {
    await cleanup(settings);
    await cleanup(repo);
  }
});

test("S1-T2 hook exec applies the same repo scope as MCP", async () => {
  const workspace = await makeRepo();
  await writePolicy(workspace);
  await commit(workspace);
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "latch-outside-"));
  const registered = await makeRepo();
  await writePolicy(registered);
  await commit(registered);
  const uninitialized = await makeRepo({ config: "none" });
  try {
    const rejected = await hookExec(workspace, JSON.stringify({ repo: outside }));
    assert.equal(rejected.code, 2);
    const rejectedDecision = JSON.parse(rejected.stdout) as { allow: boolean; log: string[] };
    assert.equal(rejectedDecision.allow, false);
    assert.match(rejectedDecision.log.join("\n"), /未登记/);

    await addTarget(registered);
    const allowed = await hookExec(workspace, JSON.stringify({ repo: registered }));
    assert.equal(allowed.code, 0, allowed.stdout);

    await addTarget(uninitialized);
    const missing = await hookExec(workspace, JSON.stringify({ repo: uninitialized }));
    assert.equal(missing.code, 2);
    const missingDecision = JSON.parse(missing.stdout) as { allow: boolean; log: string[] };
    assert.match(missingDecision.log.join("\n"), /latch init/);
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
    await cleanup(uninitialized);
    await cleanup(registered);
    await cleanup(workspace);
  }
});
