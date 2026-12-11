import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { parse as parseYaml } from "yaml";
// Side effect: isolate LATCH_SETTINGS so tests never read the developer machine.
import "./helpers.js";

/**
 * CI support: the JSON contract `latch check --json` exposes, and the workflow
 * that runs the same script a developer runs. The workflow is checked as data,
 * not executed — GitHub is the only real runner.
 */

const CLI = path.join(process.cwd(), "cli/run.ts");
const TSX = path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs");

function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", TSX, CLI, ...args],
      { cwd: process.cwd(), env: { ...process.env } },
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
  });
}

test("S1-T1 latch check --json is a parseable contract that agrees with the exit code", async () => {
  const out = await run(["check", "daily", "--json"]);
  assert.equal(out.code, 0, out.stderr);
  const parsed = JSON.parse(out.stdout) as {
    ok: boolean;
    route: string;
    issues: unknown[];
    linkmapWritten: boolean;
  };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.route, "daily");
  assert.deepEqual(parsed.issues, []);
  assert.equal(typeof parsed.linkmapWritten, "boolean");
  assert.equal("masks" in parsed, false, "the compile tables must not flood CI logs");
  assert.equal("linkmap" in parsed, false);

  // Failure side of the same contract: an unreadable route is still JSON, exit 2.
  const missing = await run(["check", "no-such-route", "--json"]);
  assert.equal(missing.code, 2, missing.stdout);
  const missingParsed = JSON.parse(missing.stdout) as { ok: boolean; issues: { code: string }[] };
  assert.equal(missingParsed.ok, false);
  assert.equal(missingParsed.issues[0]?.code, "unreadable");
});

test("S1-T3 the workflow triggers on push and PR and calls scripts/ci.sh --smoke", async () => {
  const raw = await fs.readFile(path.join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
  const doc = parseYaml(raw) as Record<string, unknown>;
  const on = doc.on as Record<string, unknown>;
  assert.ok(on && typeof on === "object", "workflow must declare triggers");
  assert.ok("push" in on, "missing push trigger");
  assert.ok("pull_request" in on, "missing pull_request trigger");

  const jobs = doc.jobs as Record<string, { "runs-on": string; steps: { run?: string }[] }>;
  const steps = Object.values(jobs).flatMap((job) => job.steps);
  const runs = steps.map((step) => step.run ?? "").join("\n");
  assert.match(runs, /scripts\/ci\.sh --smoke/);
  assert.match(runs, /scripts\/check-docs\.sh/);
});
