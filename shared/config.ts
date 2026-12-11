import fs from "node:fs/promises";
import path from "node:path";
import {
  canonicalConfig,
  configOfPolicy,
  policyOfConfig,
  validateConfig,
  validatePolicy,
  type LatchConfig,
  type LatchPolicy,
} from "./schema.js";

/**
 * Where a repo declares what Latch should do with it.
 *
 * v5 moved this out of `latch.policy.json` into `latch.json`. The old name is
 * still readable — but only by `latch migrate`, never by a normal command: a
 * repo running on the old file would otherwise keep working while its manifest
 * silently disagreed with the documentation.
 */
export const CONFIG_FILE = "latch.json";
export const LEGACY_POLICY_FILE = "latch.policy.json";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type ConfigState =
  | { state: "ok"; config: LatchConfig }
  | { state: "legacy"; policy: LatchPolicy }
  | { state: "missing" };

export const MISSING_CONFIG_HINT = `没有 ${CONFIG_FILE}：先运行 latch init`;
export const LEGACY_CONFIG_HINT = `这个仓库还是旧格式（${LEGACY_POLICY_FILE}）：运行 latch migrate --write`;

async function readJson(file: string): Promise<unknown> {
  const raw = await fs.readFile(file, "utf8");
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`${path.basename(file)} 不是 JSON：${String(e)}`);
  }
}

export async function readConfigState(repo: string): Promise<ConfigState> {
  const file = path.join(repo, CONFIG_FILE);
  try {
    const parsed = await readJson(file);
    const issues = validateConfig(parsed);
    if (issues.length) throw new ConfigError(issues.join("；"));
    return { state: "ok", config: canonicalConfig(parsed as LatchConfig) };
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new ConfigError(`无法读取 ${CONFIG_FILE}：${String(e)}`);
    }
  }

  const legacy = path.join(repo, LEGACY_POLICY_FILE);
  try {
    const parsed = await readJson(legacy);
    const issues = validatePolicy(parsed);
    if (issues.length) throw new ConfigError(issues.join("；"));
    return { state: "legacy", policy: parsed as LatchPolicy };
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new ConfigError(`无法读取 ${LEGACY_POLICY_FILE}：${String(e)}`);
    }
  }
  return { state: "missing" };
}

/** The manifest, or a ConfigError naming the exact command that fixes it. */
export async function readConfig(repo: string): Promise<LatchConfig> {
  const state = await readConfigState(repo);
  if (state.state === "ok") return state.config;
  if (state.state === "legacy") throw new ConfigError(LEGACY_CONFIG_HINT);
  throw new ConfigError(MISSING_CONFIG_HINT);
}

/** The discipline policy in snapshot shape. Strict: no manifest, no policy. */
export async function readPolicyStrict(repo: string): Promise<LatchPolicy> {
  return policyOfConfig(await readConfig(repo));
}

export async function writeConfig(repo: string, config: LatchConfig): Promise<void> {
  const canonical = canonicalConfig(config);
  const issues = validateConfig(canonical);
  if (issues.length) throw new ConfigError(issues.join("；"));
  await fs.writeFile(
    path.join(repo, CONFIG_FILE),
    `${JSON.stringify(canonical, null, 2)}\n`,
    "utf8",
  );
}

/** Add or replace one top-level block without disturbing the rest. */
export async function updateConfig(
  repo: string,
  patch: (current: LatchConfig) => LatchConfig,
): Promise<LatchConfig> {
  const next = canonicalConfig(patch(await readConfig(repo)));
  await writeConfig(repo, next);
  return next;
}

export type MigrationPlan = {
  from: string;
  config: LatchConfig;
  removeLegacy: boolean;
};

/**
 * One-way conversion. Pure read when `write` is false, so `latch migrate`
 * without flags can print exactly what it would do.
 */
export async function migrateRepo(
  repo: string,
  options: { write?: boolean; skillsDir?: string } = {},
): Promise<MigrationPlan | null> {
  const state = await readConfigState(repo);
  if (state.state !== "legacy") return null;
  const config = configOfPolicy(state.policy, {
    ...(options.skillsDir ? { skills: { dir: options.skillsDir } } : {}),
  });
  const plan: MigrationPlan = {
    from: path.join(repo, LEGACY_POLICY_FILE),
    config,
    removeLegacy: true,
  };
  if (options.write) {
    await writeConfig(repo, config);
    await fs.rm(plan.from, { force: true });
  }
  return plan;
}
