import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildHookPlan } from "../shared/hooks.js";
import { runDoctorReport } from "../shared/doctor.js";
import { cleanup, makeRepo } from "./helpers.js";

/**
 * The bin is the only entry point an installed tool has. These tests pin both
 * install forms to the same file so a packaged tarball cannot silently depend
 * on the source checkout it was built from.
 */

const REPO = process.cwd();
const BIN = path.join(REPO, "bin", "latch");

/**
 * A packaged layout needs a real dist/. CI runs tests before building, so make
 * one on demand instead of depending on a previous local build.
 */
async function ensureDist(): Promise<void> {
  try {
    await fs.stat(path.join(REPO, "dist", "cli", "run.js"));
    return;
  } catch {
    /* build it */
  }
  execFileSync(path.join(REPO, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.server.json"], {
    cwd: REPO,
    stdio: "ignore",
  });
}

function runBin(file: string, args: string[], cwd: string): Promise<{
  code: number;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd }, (err, stdout, stderr) => {
      const code =
        err && typeof (err as { code?: unknown }).code === "number"
          ? (err as { code: number }).code
          : err
            ? 1
            : 0;
      resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}

test("S1-T1 the same bin serves a source checkout and a packaged layout", async () => {
  const source = await runBin(BIN, ["--version"], os.tmpdir());
  assert.equal(source.code, 0, source.stderr);
  assert.match(source.stdout, /^latch \d+\.\d+\.\d+/);

  await ensureDist();

  // A packaged install has no cli/ and no node_modules/tsx; only dist/.
  const pkg = await fs.mkdtemp(path.join(os.tmpdir(), "latch-pkg-"));
  try {
    await fs.mkdir(path.join(pkg, "bin"), { recursive: true });
    await fs.copyFile(BIN, path.join(pkg, "bin", "latch"));
    await fs.chmod(path.join(pkg, "bin", "latch"), 0o755);
    await fs.symlink(path.join(REPO, "dist"), path.join(pkg, "dist"));
    await fs.symlink(path.join(REPO, "library"), path.join(pkg, "library"));
    await fs.symlink(path.join(REPO, "package.json"), path.join(pkg, "package.json"));

    await assert.rejects(() => fs.stat(path.join(pkg, "cli")), /ENOENT/);
    const packaged = await runBin(path.join(pkg, "bin", "latch"), ["--version"], os.tmpdir());
    assert.equal(packaged.code, 0, packaged.stderr);
    assert.equal(packaged.stdout, source.stdout);
  } finally {
    await fs.rm(pkg, { recursive: true, force: true });
  }
});

test("S1-T4 generated hooks call bin/latch, and doctor names the install form", async () => {
  const repo = await makeRepo();
  try {
    const plan = await buildHookPlan(repo, "daily", { window: "worktree" });
    const scripts = plan.files.filter((file) => file.path.endsWith(".sh"));
    assert.ok(scripts.length >= 4, "expected prompt/tool scripts for cursor and claude");
    for (const script of scripts) {
      assert.match(script.content, /\$LATCH_ROOT\/bin\/latch/);
      assert.equal(script.content.includes("tsx"), false, script.path);
    }
  } finally {
    await cleanup(repo);
  }

  const report = await runDoctorReport();
  assert.ok(report.lines.some((line) => line.startsWith("安装形态：")), report.lines.join("\n"));
});
