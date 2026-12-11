import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SETTINGS_PATH } from "./paths.js";
import type { MountTarget } from "./mount.js";

export type SettingsFile = { targets: MountTarget[]; current?: string };

/**
 * Machine-level config: which repos this user registered, and which one is
 * current. It is not project config and must not live inside the installed
 * tool — a global install would lose it on upgrade.
 *
 * Precedence: LATCH_SETTINGS (tests) > LATCH_CONFIG > XDG_CONFIG_HOME > ~/.config.
 * The old in-repo `settings.json` is still read when the new file is absent, so
 * an existing machine keeps its targets; the next write lands in the new place.
 */
export function settingsFilePath(): string {
  const override = process.env.LATCH_SETTINGS;
  if (typeof override === "string" && override.trim()) return path.resolve(override);
  const explicit = process.env.LATCH_CONFIG;
  if (typeof explicit === "string" && explicit.trim()) return path.resolve(explicit);
  const xdg = process.env.XDG_CONFIG_HOME;
  const base =
    typeof xdg === "string" && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config");
  return path.join(base, "latch", "config.json");
}

function legacySettingsPath(): string {
  return SETTINGS_PATH;
}

export async function loadSettings(): Promise<SettingsFile> {
  for (const file of [settingsFilePath(), legacySettingsPath()]) {
    try {
      const raw = await fs.readFile(file, "utf8");
      return JSON.parse(raw) as SettingsFile;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      return { targets: [] };
    }
  }
  return { targets: [] };
}

export async function saveSettings(settings: SettingsFile): Promise<void> {
  const file = settingsFilePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

