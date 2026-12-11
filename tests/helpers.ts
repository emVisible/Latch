import { addSessionStep, openSession, readSession } from "../shared/session.js";
import { execFileSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Tests must never read the developer's real machine config.
 *
 * Since v5 that config lives in `~/.config/latch/config.json`, so a normal
 * `latch init` on this very repo would otherwise leak a target into every
 * test run. A per-process temp file keeps the suite hermetic without asking
 * each file to repeat the override.
 */
if (!process.env.LATCH_SETTINGS && !process.env.LATCH_CONFIG) {
  const isolated = path.join(os.tmpdir(), `latch-test-settings-${process.pid}.json`);
  fsSync.writeFileSync(isolated, `${JSON.stringify({ targets: [] })}\n`);
  process.env.LATCH_SETTINGS = isolated;
}

export const ENABLED_POLICY = {
  version: 1,
  changeDiscipline: { enabled: true, moduleConstCase: "screaming-snake" as const },
};

export async function coverSession(
  repo: string,
  at: string,
  evidence: string,
  fields: { target?: string; position?: string; observe?: string } = {},
): Promise<void> {
  const target = fields.target ?? "desk";
  if (!(await readSession(repo))) await openSession(repo, target);
  await addSessionStep(repo, at, evidence, {
    target,
    position: fields.position ?? at,
    observe: fields.observe ?? "打开笔记文件",
  });
}

/**
 * Tests speak the current format. `latch.json` maps the discipline block one
 * level shallower than the legacy policy; passing a legacy-shaped object here
 * is still accepted so old fixtures keep working without edits.
 */
export async function writePolicy(
  repo: string,
  policy: unknown = ENABLED_POLICY,
): Promise<void> {
  const input = policy as {
    discipline?: unknown;
    changeDiscipline?: unknown;
    hooks?: unknown;
    skills?: unknown;
  };
  const discipline = input.discipline ?? input.changeDiscipline;
  const config = {
    version: 1,
    discipline,
    ...(input.hooks !== undefined ? { hooks: input.hooks } : {}),
    ...(input.skills !== undefined ? { skills: input.skills } : {}),
  };
  await fs.writeFile(
    path.join(repo, "latch.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
}

/**
 * A throwaway repo. Since v5 a repo needs `latch.json` to be usable at all, so
 * the default is a committed manifest with discipline off — the same behavior
 * the old "no policy file" case had. Tests that exercise init itself pass
 * `config: "none"`; tests that want discipline on call `writePolicy`.
 */
export async function makeRepo(
  options: { agents?: boolean; config?: "disabled" | "none" } = {},
): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "latch-test-"));
  if (options.agents !== false) {
    await fs.writeFile(path.join(dir, "AGENTS.md"), "# Rules\nKeep it clean.\n");
  } else {
    await fs.writeFile(path.join(dir, ".gitkeep"), "");
  }
  if (options.config !== "none") {
    await writePolicy(dir, { version: 1, changeDiscipline: { enabled: false } });
  }
  execFileSync("git", ["-C", dir, "init", "-q"]);
  execFileSync("git", ["-C", dir, "add", "."]);
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.email=probe@latch.test",
      "-c",
      "user.name=latch",
      "commit",
      "-qm",
      "init",
    ],
    { stdio: "ignore" },
  );
  return dir;
}

export async function cleanup(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true });
}

export function fixture(name: string): string {
  return path.join(
    process.cwd(),
    "library",
    "routes",
    "change-discipline",
    "fixtures",
    `${name}.json`,
  );
}

export function fixtureWindow(name: string): string {
  return `fixture:${fixture(name)}`;
}
