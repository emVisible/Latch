import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

/**
 * These drive the real CLI. `shared/config.ts` and `shared/sync.ts` already have
 * unit tests; what was untested is the wiring: flags, exit codes, and whether a
 * dry run really writes nothing.
 */

const CLI = path.join(process.cwd(), "cli/run.ts");
const TSX = path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs");

function run(cwd: string, args: string[]): Promise<{
  code: number;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", TSX, CLI, ...args],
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
  });
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.stat(file);
    return true;
  } catch {
    return false;
  }
}

test("S1-T1 latch migrate previews, writes, is idempotent, and refuses broken input", async () => {
  const repo = await makeRepo({ config: "none" });
  try {
    await fs.writeFile(
      path.join(repo, "latch.policy.json"),
      `${JSON.stringify({ version: 1, changeDiscipline: { enabled: true, moduleConstCase: "camel" } })}\n`,
    );

    const dry = await run(repo, ["migrate"]);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /迁移到 latch\.json/);
    assert.match(dry.stdout, /这是预演/);
    assert.equal(await exists(path.join(repo, "latch.policy.json")), true);
    assert.equal(await exists(path.join(repo, "latch.json")), false);

    const written = await run(repo, ["migrate", "--write"]);
    assert.equal(written.code, 0, written.stderr);
    assert.equal(await exists(path.join(repo, "latch.policy.json")), false);
    const config = JSON.parse(await fs.readFile(path.join(repo, "latch.json"), "utf8"));
    assert.equal(config.discipline.moduleConstCase, "camel");

    const again = await run(repo, ["migrate"]);
    assert.equal(again.code, 0);
    assert.match(again.stdout, /没有可迁移/);

    // Broken legacy input is a config error (2), not a crash (1).
    const broken = await makeRepo({ config: "none" });
    try {
      await fs.writeFile(path.join(broken, "latch.policy.json"), "{");
      const out = await run(broken, ["migrate", "--write"]);
      assert.equal(out.code, 2, `${out.code}: ${out.stderr}`);
      assert.match(out.stderr, /JSON/);
    } finally {
      await cleanup(broken);
    }
  } finally {
    await cleanup(repo);
  }
});

test("S1-T2 latch sync previews, installs, removes, and re-installs stale hooks", async () => {
  const repo = await makeRepo();
  try {
    const dry = await run(repo, ["sync"]);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /将安装：无/);
    assert.equal(await exists(path.join(repo, ".claude")), false, "dry run must not write");

    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { claude: true },
    });
    const planned = await run(repo, ["sync"]);
    assert.equal(planned.code, 0, planned.stderr);
    assert.match(planned.stdout, /将安装：claude/);
    assert.equal(await exists(path.join(repo, ".claude")), false);

    const applied = await run(repo, ["sync", "--write"]);
    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(await exists(path.join(repo, ".claude/hooks/latch-route-prompt.sh")), true);

    const settled = await run(repo, ["sync"]);
    assert.match(settled.stdout, /将安装：无/);

    // An old generated script counts as work to do, not as done.
    await fs.writeFile(
      path.join(repo, ".claude/hooks/latch-route-prompt.sh"),
      "#!/bin/sh\nnode --import tsx ./cli/run.ts route daily\n",
    );
    const stale = await run(repo, ["sync"]);
    assert.match(stale.stdout, /将安装：claude/);

    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { claude: false },
    });
    const removed = await run(repo, ["sync", "--write"]);
    assert.equal(removed.code, 0, removed.stderr);
    assert.match(removed.stdout, /已移除/);
    assert.equal(await exists(path.join(repo, ".claude")), false);
  } finally {
    await cleanup(repo);
  }
});
