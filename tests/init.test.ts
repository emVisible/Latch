import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { InitError, initRepo } from "../shared/init.js";
import { cleanup, makeRepo } from "./helpers.js";

test("init writes policy once, keeps AGENTS.md, and registers the repo", async () => {
  const repo = await makeRepo({ config: "none" });
  const settings = path.join(os.tmpdir(), `latch-settings-${path.basename(repo)}.json`);
  const agentsBefore = await fs.readFile(path.join(repo, "AGENTS.md"), "utf8");
  try {
    const first = await initRepo(repo, { settingsPath: settings, moduleConstCase: "camel" });
    assert.equal(first.wrotePolicy, true);
    assert.equal(first.wroteAgents, false);
    assert.equal(first.targetCreated, true);
    assert.equal(first.target.skillDir, ".agents/skills");
    const config = JSON.parse(await fs.readFile(path.join(repo, "latch.json"), "utf8"));
    assert.equal(config.discipline.moduleConstCase, "camel");
    assert.equal(await fs.readFile(path.join(repo, "AGENTS.md"), "utf8"), agentsBefore);

    const second = await initRepo(repo, { settingsPath: settings });
    assert.equal(second.wrotePolicy, false);
    assert.equal(second.targetCreated, false);
    const saved = JSON.parse(await fs.readFile(settings, "utf8"));
    assert.equal(saved.targets.length, 1);
    assert.ok(first.lines.some((line) => line.includes("task open")));
    assert.equal(first.lines.join("\n").includes("npm run latch"), false);
  } finally {
    await fs.rm(settings, { force: true });
    await cleanup(repo);
  }
});

test("init refuses a non-git directory and a broken manifest", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "latch-not-git-"));
  const settings = path.join(dir, "settings.json");
  try {
    await assert.rejects(() => initRepo(dir, { settingsPath: settings }), InitError);
    const repo = await makeRepo({ config: "none" });
    try {
      await fs.writeFile(path.join(repo, "latch.json"), "{");
      await assert.rejects(() => initRepo(repo, { settingsPath: settings }), /JSON/);
    } finally {
      await cleanup(repo);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("init creates the machine config directory when it is missing", async () => {
  // Real failure: v5 moved the config to ~/.config/latch/config.json, whose
  // parent rarely exists. init wrote latch.json and AGENTS.md, then died on
  // ENOENT, leaving a half-initialized repo.
  const repo = await makeRepo({ config: "none" });
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "latch-home-"));
  const settings = path.join(home, ".config", "latch", "config.json");
  try {
    await initRepo(repo, { settingsPath: settings });
    const saved = JSON.parse(await fs.readFile(settings, "utf8"));
    assert.equal(saved.targets.length, 1);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
    await cleanup(repo);
  }
});
