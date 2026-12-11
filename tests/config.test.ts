import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  LEGACY_CONFIG_HINT,
  MISSING_CONFIG_HINT,
  migrateRepo,
  readConfig,
  readConfigState,
  writeConfig,
} from "../shared/config.js";
import { collectSnapshot } from "../shared/snapshot.js";
import { policyOfConfig } from "../shared/schema.js";
import { applySync, planSync } from "../shared/sync.js";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

test("a repo with no manifest is refused by name", async () => {
  const repo = await makeRepo({ config: "none" });
  try {
    const state = await readConfigState(repo);
    assert.equal(state.state, "missing");
    await assert.rejects(() => readConfig(repo), new RegExp(MISSING_CONFIG_HINT));
    await assert.rejects(() => collectSnapshot(repo, "worktree"), /没有 latch\.json/);
  } finally {
    await cleanup(repo);
  }
});

test("a legacy policy is refused until it is migrated", async () => {
  const repo = await makeRepo({ config: "none" });
  try {
    await fs.writeFile(
      path.join(repo, "latch.policy.json"),
      `${JSON.stringify({ version: 1, changeDiscipline: { enabled: true, moduleConstCase: "camel" } })}\n`,
    );
    const state = await readConfigState(repo);
    assert.equal(state.state, "legacy");
    await assert.rejects(() => readConfig(repo), new RegExp("latch migrate"));
    await assert.rejects(() => collectSnapshot(repo, "worktree"), new RegExp("latch migrate"));

    const dry = await migrateRepo(repo);
    assert.ok(dry);
    assert.equal(dry.config.discipline.moduleConstCase, "camel");
    assert.ok(await fs.stat(path.join(repo, "latch.policy.json")), "dry run must not delete");

    const plan = await migrateRepo(repo, { write: true });
    assert.ok(plan);
    await assert.rejects(() => fs.stat(path.join(repo, "latch.policy.json")), /ENOENT/);
    assert.equal((await readConfig(repo)).discipline.moduleConstCase, "camel");
  } finally {
    await cleanup(repo);
  }
});

test("migration keeps the snapshot hash: the hash never saw the file name", async () => {
  const repo = await makeRepo({ config: "none" });
  try {
    await fs.writeFile(
      path.join(repo, "latch.policy.json"),
      `${JSON.stringify({ version: 1, changeDiscipline: { enabled: true, moduleConstCase: "camel" } })}\n`,
    );
    const legacy = { version: 1 as const, changeDiscipline: { enabled: true, moduleConstCase: "camel" as const } };
    await migrateRepo(repo, { write: true });
    const config = await readConfig(repo);
    // The migration must be content-preserving at the policy level; this is the
    // property that lets existing receipts keep verifying.
    assert.deepEqual(policyOfConfig(config), legacy);
  } finally {
    await cleanup(repo);
  }
});

test("an invalid manifest fails closed with the field name", async () => {
  const repo = await makeRepo({ config: "none" });
  try {
    await fs.writeFile(
      path.join(repo, "latch.json"),
      `${JSON.stringify({ version: 1, discipline: { enabled: "yes" } })}\n`,
    );
    await assert.rejects(() => readConfig(repo), /discipline\.enabled/);
  } finally {
    await cleanup(repo);
  }
});

test("discipline must name a case when enabled", async () => {
  const repo = await makeRepo({ config: "none" });
  try {
    await assert.rejects(
      () => writeConfig(repo, { version: 1, discipline: { enabled: true } }),
      /moduleConstCase/,
    );
    await writeConfig(repo, { version: 1, discipline: { enabled: false } });
  } finally {
    await cleanup(repo);
  }
});

test("sync installs what the manifest declares and removes what it dropped", async () => {
  const repo = await makeRepo();
  try {
    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { claude: true },
    });
    const first = await planSync(repo);
    assert.deepEqual(first.install, ["claude"]);

    const applied = await applySync(repo, { route: "daily" });
    assert.ok(applied.written.some((f) => f.endsWith(".claude/settings.json")));
    assert.deepEqual((await planSync(repo)).already, ["claude"]);

    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { claude: false },
    });
    const removal = await applySync(repo, { route: "daily" });
    assert.ok(removal.removed.some((f) => f.endsWith(".claude/settings.json")));
    await assert.rejects(() => fs.stat(path.join(repo, ".claude")), /ENOENT/);
  } finally {
    await cleanup(repo);
  }
});

test("machine config defaults to ~/.config and honours LATCH_CONFIG", async () => {
  const { settingsFilePath } = await import("../shared/settings.js");
  const previous = { ...process.env };
  try {
    delete process.env.LATCH_SETTINGS;
    delete process.env.LATCH_CONFIG;
    delete process.env.XDG_CONFIG_HOME;
    assert.equal(
      settingsFilePath(),
      path.join(os.homedir(), ".config", "latch", "config.json"),
    );

    const custom = path.join(os.tmpdir(), "latch-custom-config.json");
    process.env.LATCH_CONFIG = custom;
    assert.equal(settingsFilePath(), custom);

    process.env.XDG_CONFIG_HOME = "/tmp/xdg-test";
    delete process.env.LATCH_CONFIG;
    assert.equal(settingsFilePath(), "/tmp/xdg-test/latch/config.json");
  } finally {
    process.env = previous;
  }
});
