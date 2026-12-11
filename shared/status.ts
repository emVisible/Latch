import path from "node:path";
import { readConfig } from "./config.js";
import { installedProviders } from "./hooks.js";
import { HOOK_PROVIDERS, type HookProvider } from "./schema.js";
import { loopView } from "./loopView.js";
import { CONFIG_FILE } from "./config.js";
import type { LatchConfig } from "./schema.js";

/**
 * The answer to "what state is this repo in".
 *
 * One shape, two surfaces: `latch status` renders it as text, the MCP `status`
 * tool returns it as JSON. Keeping it here is what stops the two from drifting
 * the next time a field is added.
 */
export type RepoStatus = {
  repo: string;
  config: string;
  discipline: LatchConfig["discipline"];
  hooks: { declared: HookProvider[]; installed: HookProvider[] };
  next: string;
  nextKind: string;
};

export async function repoStatus(repo: string): Promise<RepoStatus> {
  const config = await readConfig(repo);
  const installed = await installedProviders(repo);
  const declared = HOOK_PROVIDERS.filter(
    (provider) => config.hooks?.[provider] === true,
  );
  const view = await loopView(repo);
  return {
    repo,
    config: path.join(repo, CONFIG_FILE),
    discipline: config.discipline,
    hooks: { declared, installed },
    next: view.next,
    nextKind: view.nextKind,
  };
}

/** Declared and installed disagree in either direction. */
export function hooksDrifted(status: RepoStatus): boolean {
  const { declared, installed } = status.hooks;
  return (
    declared.length !== installed.length ||
    declared.some((provider) => !installed.includes(provider)) ||
    installed.some((provider) => !declared.includes(provider))
  );
}
