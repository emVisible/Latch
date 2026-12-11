import {
  installHooks,
  installedProviders,
  removeHooks,
  type HookProvider,
} from "./hooks.js";
import { readConfig, updateConfig } from "./config.js";
import type { LatchConfig, LatchHooks } from "./schema.js";

/**
 * `latch sync`: make the disk match the manifest.
 *
 * The manifest declares which hook providers this repo wants; the files on disk
 * are a derived artifact. That inversion is the point — `latch hooks install`
 * used to be the only way to express intent, which meant the truth lived in
 * `.claude/settings.json` rather than in something a reviewer reads.
 *
 * Sync is never implicit: it reports what it would change, and `--write` is the
 * only way it touches another tool's config files.
 */

export const HOOK_PROVIDERS: HookProvider[] = ["claude", "cursor", "git"];

export type SyncPlan = {
  repo: string;
  install: HookProvider[];
  remove: HookProvider[];
  /** Declared true, already present. */
  already: HookProvider[];
  /** Present on disk but not declared, so sync would remove them. */
  undeclared: HookProvider[];
};

function declared(config: LatchConfig): HookProvider[] {
  const hooks: LatchHooks = config.hooks ?? {};
  return HOOK_PROVIDERS.filter((p) => hooks[p] === true);
}

export async function planSync(repo: string): Promise<SyncPlan> {
  const config = await readConfig(repo);
  const want = new Set(declared(config));
  const have = new Set(await installedProviders(repo));
  return {
    repo,
    install: [...want].filter((p) => !have.has(p)),
    remove: [...have].filter((p) => !want.has(p)),
    already: [...want].filter((p) => have.has(p)),
    undeclared: [...have].filter((p) => !want.has(p)),
  };
}

export type SyncResult = SyncPlan & {
  written: string[];
  removed: string[];
  kept: string[];
  warnings: string[];
};

export async function applySync(
  repo: string,
  options: { route?: string; window?: string } = {},
): Promise<SyncResult> {
  const plan = await planSync(repo);
  const route = options.route ?? "daily";
  const written: string[] = [];
  const warnings: string[] = [];

  if (plan.install.length) {
    const result = await installHooks(repo, route, {
      window: options.window ?? "worktree",
      providers: plan.install,
    });
    written.push(...result.written);
    warnings.push(...result.warnings);
  }

  const removal = plan.remove.length
    ? await removeHooks(repo, plan.remove)
    : { removed: [], kept: [] };

  return { ...plan, written, removed: removal.removed, kept: removal.kept, warnings };
}

/** Flip one provider in the manifest. Used by `latch hooks install/remove`. */
export async function setHookProvider(
  repo: string,
  provider: HookProvider,
  enabled: boolean,
): Promise<LatchConfig> {
  return updateConfig(repo, (current) => ({
    ...current,
    hooks: { ...(current.hooks ?? {}), [provider]: enabled },
  }));
}
