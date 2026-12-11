import fsSync from "node:fs";
import path from "node:path";
import { readConfigState } from "./config.js";
import { gitRoot } from "./lease.js";
import { loadSettings } from "./settings.js";

/**
 * Which repo an external surface (MCP tool, hook event) is allowed to touch.
 *
 * Explicit `repo` must be the caller's workspace or a registered target. A
 * missing `repo` means the workspace. Anything else is refused by name, so a
 * stray path cannot make Latch read an unrelated tree.
 *
 * One copy for MCP and hook exec: two surfaces answering "is this repo mine"
 * differently is how a sandbox ends up with a hole.
 */
export class RepoScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoScopeError";
  }
}

function samePath(a: string, b: string): boolean {
  try {
    return fsSync.realpathSync(a) === fsSync.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

export async function resolveScopedRepo(input?: string): Promise<string> {
  const requested = typeof input === "string" && input.trim() ? input.trim() : null;
  const start = requested ? path.resolve(requested) : process.cwd();
  const root = gitRoot(start);
  const settings = await loadSettings();
  const registered = settings.targets.map((t) => path.resolve(t.path));
  const current = typeof settings.current === "string" ? path.resolve(settings.current) : null;
  const workspace = gitRoot(process.cwd());
  const allowed =
    registered.some((p) => samePath(p, root)) ||
    (current !== null && samePath(current, root)) ||
    samePath(workspace, root);
  if (!allowed) {
    throw new RepoScopeError(
      `仓库未登记：${root}。先在这个目录运行 latch init，或改传当前工作区。`,
    );
  }
  const state = await readConfigState(root);
  if (state.state === "legacy") {
    throw new RepoScopeError(`这个仓库还是旧格式（latch.policy.json）：运行 latch migrate --write`);
  }
  if (state.state === "missing") {
    throw new RepoScopeError(`没有 latch.json：在该仓库运行 latch init`);
  }
  return root;
}
