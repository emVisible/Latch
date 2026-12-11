import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { runDoctorReport } from "../shared/doctor.js";
import { addTarget } from "../shared/init.js";
import { installedProviders } from "../shared/hooks.js";
import { repoStatus } from "../shared/status.js";
import { applySync } from "../shared/sync.js";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

const PLUGIN = path.join(".opencode", "plugins", "latch", "index.ts");

test("S1-T3 sync installs and removes the opencode adapter declared in the manifest", async () => {
  const repo = await makeRepo();
  try {
    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { opencode: true },
    });

    const installed = await applySync(repo, { route: "daily" });
    assert.ok(installed.written.some((f) => f.endsWith(PLUGIN)), installed.written.join("\n"));
    assert.deepEqual(await installedProviders(repo), ["opencode"]);
    assert.deepEqual((await repoStatus(repo)).hooks.declared, ["opencode"]);

    // doctor must account for the declared provider, not just report files.
    await addTarget(repo);
    const report = await runDoctorReport();
    assert.match(
      report.lines.join("\n"),
      /hook opencode：已安装/,
      report.lines.join("\n"),
    );

    const content = await fs.readFile(path.join(repo, PLUGIN), "utf8");
    assert.match(content, /id: "latch"/);
    assert.match(content, /latch hook exec --stdin/);
    assert.equal(
      content.split("\n").some((line) => line.trimStart().startsWith("import ")),
      false,
      "generated plugin must not import a package",
    );

    // Flip the declaration; sync must remove what it created.
    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { opencode: false },
    });
    const removed = await applySync(repo, { route: "daily" });
    assert.ok(removed.removed.some((f) => f.endsWith(PLUGIN)));
    await assert.rejects(() => fs.stat(path.join(repo, ".opencode")), /ENOENT/);
    assert.deepEqual(await installedProviders(repo), []);
  } finally {
    await cleanup(repo);
  }
});
