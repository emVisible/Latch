import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { runDoctorReport } from "../shared/doctor.js";
import { HOOK_TEMPLATE_VERSION } from "../shared/hooks.js";
import { addTarget } from "../shared/init.js";
import { applySync } from "../shared/sync.js";
import { cleanup, makeRepo, writePolicy } from "./helpers.js";

/**
 * A hook file that exists but predates the current contract is the worst kind
 * of gate: it looks installed. doctor must say so.
 */
test("S1-T1 doctor reports an installed hook whose generated content is stale", async () => {
  const repo = await makeRepo();
  try {
    await writePolicy(repo, {
      version: 1,
      changeDiscipline: { enabled: true, moduleConstCase: "camel" },
      hooks: { claude: true, opencode: true },
    });
    await applySync(repo, { route: "daily" });

    const script = path.join(repo, ".claude/hooks/latch-route-prompt.sh");
    const plugin = path.join(repo, ".opencode/plugins/latch/index.ts");
    assert.match(await fs.readFile(script, "utf8"), new RegExp(`latch-hook-version: ${HOOK_TEMPLATE_VERSION}`));
    assert.match(await fs.readFile(plugin, "utf8"), new RegExp(`latch-hook-version: ${HOOK_TEMPLATE_VERSION}`));

    await addTarget(repo);
    const fresh = await runDoctorReport();
    const freshText = fresh.lines.join("\n");
    assert.match(freshText, /hook claude：已安装/);
    assert.equal(freshText.includes("脚本过期"), false, freshText);

    // The pre-v6 contract: tsx + source, no version marker.
    await fs.writeFile(script, "#!/bin/sh\nnode --import tsx ./cli/run.ts route daily\n");
    const stale = await runDoctorReport();
    const staleText = stale.lines.join("\n");
    assert.match(staleText, /hook claude：脚本过期/);
    assert.match(staleText, /latch sync --write/);
    assert.equal(stale.ok, false);

    // Re-syncing restores the contract and clears the finding.
    await applySync(repo, { route: "daily" });
    const restored = await runDoctorReport();
    assert.equal(restored.lines.join("\n").includes("脚本过期"), false);
  } finally {
    await cleanup(repo);
  }
});
