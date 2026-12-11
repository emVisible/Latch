import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initRepo } from "../shared/init.js";
import { repoLatch } from "../shared/paths.js";
import { validateSettings } from "../shared/schema.js";
import { cleanup, makeRepo } from "./helpers.js";

const CLI = path.join(process.cwd(), "cli/run.ts");
const TSX = path.join(process.cwd(), "node_modules/tsx/dist/loader.mjs");

function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.NO_COLOR;
  delete next.FORCE_COLOR;
  return next;
}

function commitAll(repo: string) {
  execFileSync("git", ["-C", repo, "add", "-A"]);
  execFileSync(
    "git",
    ["-C", repo, "-c", "user.email=probe@latch.test", "-c", "user.name=latch", "commit", "-qm", "latch init"],
    { stdio: "ignore" },
  );
}

function runCli(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", TSX, CLI, ...args],
      { cwd, env: childEnv(env) },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? (err as { code: number }).code
            : err
              ? 1
              : 0;
        resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

async function isolatedSettings(): Promise<{
  dir: string;
  file: string;
  env: NodeJS.ProcessEnv;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "latch-settings-"));
  const file = path.join(dir, "settings.json");
  await fs.writeFile(file, `${JSON.stringify({ targets: [] }, null, 2)}\n`);
  return { dir, file, env: { ...process.env, LATCH_SETTINGS: file } };
}

function nextLine(stdout: string): string {
  const line = stdout.split("\n").find((item) => item.startsWith("下一步："));
  assert.ok(line, stdout);
  return line;
}

test("settings current must be an absolute path when present", () => {
  assert.deepEqual(validateSettings({ targets: [] }), []);
  assert.deepEqual(validateSettings({ targets: [], current: "/tmp/latch-repo" }), []);
  assert.ok(validateSettings({ targets: [], current: "repo" }).length > 0);
});

test("latch in an inited repo asks for a task, then advances", async () => {
  const repo = await makeRepo({ config: "none" });
  const settings = await isolatedSettings();
  try {
    await initRepo(repo, { settingsPath: settings.file });
    commitAll(repo);
    const first = await runCli(repo, [], settings.env);
    assert.equal(first.code, 1, `${first.stderr}\n${first.stdout}`);
    const lines = first.stdout.trimEnd().split("\n");
    assert.equal(lines.length, 3);
    assert.ok(path.isAbsolute(lines[0]));
    assert.match(lines[0], new RegExp(path.basename(repo)));
    assert.match(lines[1], /没有合法任务/);
    const asked = nextLine(first.stdout);
    assert.match(asked, /latch task/);
    assert.equal(asked.includes("--cwd"), false);

    const refused = await runCli(
      repo,
      ["task", "看笔记", "--once", "--sha256", "ab".repeat(32)],
      settings.env,
    );
    assert.equal(refused.code, 2, refused.stderr);
    await assert.rejects(fs.access(repoLatch(repo, "task.json")));

    const opened = await runCli(repo, ["task", "看笔记", "--once"], settings.env);
    assert.equal(opened.code, 0, opened.stderr);
    const task = JSON.parse(await fs.readFile(repoLatch(repo, "task.json"), "utf8")) as {
      intent: string;
      durability: string;
      returns: { sha256?: string }[];
    };
    assert.equal(task.intent, "看笔记");
    assert.equal(task.durability, "once");
    assert.equal(task.returns.some((item) => item.sha256), false);

    const second = await runCli(repo, [], settings.env);
    assert.equal(second.code, 1, `${second.stderr}\n${second.stdout}`);
    assert.equal(second.stdout.includes("没有合法任务"), false);
    assert.equal(nextLine(second.stdout), "下一步：latch map add");
    const map = JSON.parse(await fs.readFile(repoLatch(repo, "map.json"), "utf8")) as {
      entries: unknown[];
    };
    assert.equal(map.entries.length, 0);

    const daily = await runCli(repo, ["daily"], settings.env);
    assert.match(daily.stdout, /退出码/);
    assert.ok([0, 1, 2, 3, 4, 5].includes(daily.code), daily.stderr);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("latch use is what a command outside any repo uses", async () => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "latch-outside-"));
  const repo = await makeRepo({ config: "none" });
  const plain = await makeRepo({ config: "none" });
  const settings = await isolatedSettings();
  try {
    await initRepo(repo, { settingsPath: settings.file });
    const missing = await runCli(outside, ["next"], settings.env);
    assert.equal(missing.code, 2, missing.stdout);
    assert.deepEqual(missing.stderr.trim().split("\n"), [
      "先运行 latch use <path>，或这次加上 --cwd",
    ]);

    // Strict since v5: a repo without latch.json is refused by name, not by
    // falling back to "run latch use".
    const unmarked = await runCli(plain, ["task", "看笔记", "--once"], settings.env);
    assert.equal(unmarked.code, 2, unmarked.stdout);
    assert.match(unmarked.stderr, /没有 latch\.json/);
    assert.match(unmarked.stderr, /latch init/);
    assert.equal(unmarked.stderr.trim().split("\n").length, 1);

    const used = await runCli(outside, ["use", repo], settings.env);
    assert.equal(used.code, 0, used.stderr);
    const saved = JSON.parse(await fs.readFile(settings.file, "utf8")) as {
      current?: string;
      targets: unknown[];
    };
    assert.equal(saved.current, await fs.realpath(repo));
    assert.equal(path.isAbsolute(saved.current), true);
    assert.equal(saved.targets.length, 1);

    const next = await runCli(outside, ["next", "--json"], settings.env);
    assert.equal(next.code, 1, next.stderr);
    const json = JSON.parse(next.stdout) as { action: string; next: string };
    assert.equal(json.action, "ask-durability");
    assert.match(json.next, /latch task/);
    assert.equal(json.next.includes("--cwd"), false);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
    await cleanup(repo);
    await cleanup(plain);
  }
});

test("latch help prints the repo flow and bare latch without a repo prints it", async () => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "latch-outside-"));
  const settings = await isolatedSettings();
  try {
    const help = await runCli(outside, ["help"], settings.env);
    const bare = await runCli(outside, [], settings.env);
    assert.equal(help.code, 0, help.stderr);
    assert.equal(bare.code, 0, bare.stderr);
    assert.equal(bare.stdout, help.stdout);
    assert.equal(help.stdout.includes("latch route"), false);
    for (const command of ["latch use", "latch task", "latch map", "latch prove", "latch next", "latch daily", "latch help all"]) {
      assert.match(help.stdout, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    const all = await runCli(outside, ["help", "all"], settings.env);
    assert.equal(all.code, 0, all.stderr);
    for (const command of ["latch route", "latch slot", "latch exam", "latch card", "latch doctor", "latch hooks"]) {
      assert.match(all.stdout, new RegExp(command));
    }
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("bot next --cwd still prints one JSON object", async () => {
  const repo = await makeRepo();
  try {
    const bot = await runCli(process.cwd(), ["bot", "next", "--cwd", repo]);
    const next = await runCli(os.tmpdir(), ["next", "--cwd", repo, "--json"]);
    const bare = await runCli(os.tmpdir(), ["--cwd", repo, "--json"]);
    assert.equal(bot.code, 1, bot.stderr);
    assert.equal(next.code, bot.code);
    const lines = bot.stdout.replace(/\n$/, "").split("\n");
    assert.equal(lines.length, 2);
    const json = JSON.parse(lines[0]) as { action: string; exitCode: number; next: string; reason: string };
    assert.equal(lines[1], `下一步：${json.next}`);
    assert.deepEqual(Object.keys(json), ["action", "exitCode", "next", "reason"]);
    // `--json` is machine output only; the two-line form belongs to `bot next`.
    assert.equal(next.stdout, `${JSON.stringify(json)}\n`);
    assert.equal(bare.stdout, next.stdout);
    assert.equal(json.action, "ask-durability");
    assert.match(json.next, /latch task/);
    assert.equal(json.next.includes("--cwd"), false);
    assert.equal(json.next.includes("npm run latch"), false);
  } finally {
    await cleanup(repo);
  }
});

test("latch map does not guess and prove hashes the open task", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  const notes = "notes\n";
  try {
    await initRepo(repo, { settingsPath: settings.file });
    await fs.writeFile(path.join(repo, "NOTES.md"), notes);
    const both = {
      name: "desk",
      entries: [
        {
          id: "notes",
          aliases: ["笔记"],
          location: "NOTES.md",
          observe: "打开笔记",
          steps: [{ id: "read-notes", kind: "read", paths: ["NOTES.md"] }],
        },
        {
          id: "charts",
          aliases: ["笔记", "图表"],
          location: "src/charts/",
          observe: "图表刻度",
          steps: [{ id: "read-charts", kind: "read", paths: ["AGENTS.md"] }],
        },
      ],
    };
    await fs.writeFile(repoLatch(repo, "map.json"), `${JSON.stringify(both, null, 2)}\n`);
    const opened = await runCli(repo, ["task", "看笔记", "--once"], settings.env);
    assert.equal(opened.code, 0, opened.stderr);

    const ambiguous = await runCli(repo, ["map", "看笔记"], settings.env);
    assert.equal(ambiguous.code, 1, ambiguous.stderr);
    assert.equal(ambiguous.stdout.trim(), "ambiguous");
    assert.equal(ambiguous.stdout.includes("NOTES.md"), false);

    const provedEarly = await runCli(repo, ["prove", "--evidence", "NOTES.md"], settings.env);
    assert.equal(provedEarly.code, 1, provedEarly.stderr);
    assert.equal(provedEarly.stderr.trim(), "ambiguous");
    await assert.rejects(fs.access(repoLatch(repo, "session.json")));

    both.entries = [both.entries[0]];
    await fs.writeFile(repoLatch(repo, "map.json"), `${JSON.stringify(both, null, 2)}\n`);
    const hit = await runCli(repo, ["map", "看笔记"], settings.env);
    assert.equal(hit.code, 0, hit.stderr);
    assert.deepEqual(hit.stdout.trimEnd().split("\n"), ["NOTES.md", "打开笔记"]);

    const missed = await runCli(repo, ["map", "没有这个功能"], settings.env);
    assert.equal(missed.code, 1);
    assert.equal(missed.stdout.trim(), "miss");

    const legacy = await runCli(repo, ["map", "desk", "--query", "笔记", "--cwd", repo]);
    assert.equal(legacy.code, 0, legacy.stderr);
    assert.match(legacy.stdout, /^hit notes/);

    const proved = await runCli(repo, ["prove", "--evidence", "NOTES.md"], settings.env);
    assert.equal(proved.code, 0, proved.stderr);
    const hash = crypto.createHash("sha256").update(notes).digest("hex");
    assert.match(proved.stdout, new RegExp(hash));
    const session = JSON.parse(await fs.readFile(repoLatch(repo, "session.json"), "utf8")) as {
      target: string;
      steps: { at: string; evidence: string; sha256: string }[];
    };
    assert.equal(session.target, "desk");
    assert.equal(session.steps[0].at, "NOTES.md");
    assert.equal(session.steps[0].sha256, hash);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("every repo command works from inside the repo without --cwd", async () => {
  // `--cwd` is for agents and scripts running elsewhere. A person who has
  // already cd-ed in must not have to repeat the path on every command.
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    const init = await runCli(repo, ["init"], settings.env);
    assert.equal(init.code, 0, init.stderr);
    assert.ok(await fs.stat(path.join(repo, "latch.json")));

    // The hints init prints are meant to be pasted; after running in place they
    // must not smuggle an absolute path back in.
    assert.equal(init.stdout.includes("--cwd"), false, init.stdout);

    const task = await runCli(repo, ["task", "看笔记", "--once"], settings.env);
    assert.equal(task.code, 0, task.stderr);

    const timeline = await runCli(repo, ["timeline"], settings.env);
    assert.equal(timeline.code, 0, timeline.stderr);
    assert.match(timeline.stdout, /还没有决定|决定|线/);

    const session = await runCli(repo, ["session", "open", "--target", "desk"], settings.env);
    assert.equal(session.code, 0, session.stderr);

    const bot = await runCli(repo, ["bot", "next"], settings.env);
    assert.equal(bot.code, 1, bot.stderr);
    assert.match(bot.stdout, /下一步：/);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("init from outside the repo still prints pasteable --cwd hints", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    const out = await runCli(settings.dir, ["init", "--cwd", repo], settings.env);
    assert.equal(out.code, 0, out.stderr);
    // The CLI resolves symlinks (/var vs /private/var on macOS) before printing.
    const real = await fs.realpath(repo);
    assert.ok(out.stdout.includes(`--cwd ${real}`), out.stdout);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("a subdirectory writes to the repo root, not a stray .latch", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    await runCli(repo, ["init"], settings.env);
    const nested = path.join(repo, "deep", "nested");
    await fs.mkdir(nested, { recursive: true });
    const decision = path.join(repo, "d.json");
    await fs.writeFile(
      decision,
      JSON.stringify({
        title: "存储选型",
        question: "用哪个？",
        route: "daily",
        options: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      }),
    );
    const out = await runCli(nested, ["decide", "--file", decision], settings.env);
    assert.equal(out.code, 0, out.stderr);
    await assert.rejects(() => fs.stat(path.join(nested, ".latch")), /ENOENT/);
    const rootTimeline = await fs.readFile(repoLatch(repo, "timeline.jsonl"), "utf8");
    assert.match(rootTimeline, /decision/);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("hints carry --cwd only when the caller stands outside the repo", async () => {
  // Two audiences, one rule: someone already in the repo gets a pasteable
  // command; a hook or agent that ran from elsewhere still gets an address.
  const repo = await makeRepo();
  const other = await fs.mkdtemp(path.join(os.tmpdir(), "latch-elsewhere-"));
  const lease = path.join(process.cwd(), "shared/lease.ts");
  try {
    const probe = (cwd: string) =>
      new Promise<string>((resolve, reject) => {
        execFile(
          process.execPath,
          [
            "--import",
            TSX,
            "--input-type=module",
            "-e",
            `import { cwdFlag } from ${JSON.stringify(lease)};` +
              `process.stdout.write(cwdFlag(${JSON.stringify(repo)}) + "|" + cwdFlag(${JSON.stringify(other)}));`,
          ],
          { cwd },
          (err, stdout) => (err ? reject(err) : resolve(stdout)),
        );
      });
    // Standing in the repo: no flag for it, flag for the other repo.
    assert.equal(await probe(repo), `| --cwd ${other}`);
    // Standing elsewhere: both need an address.
    assert.equal(await probe(other), ` --cwd ${repo}|`);
  } finally {
    await fs.rm(other, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("S1-T1 every entry point answers --help about itself", async () => {
  // The list is the switch in cli/run.ts. If a command is added without help,
  // this fails — which is the point.
  const commands = [
    "run", "rule", "route", "check", "explain", "slot", "hooks", "doctor",
    "init", "session", "target", "atoms", "task", "map", "use", "prove",
    "daily", "next", "help", "exam", "card", "bot", "decide", "timeline",
    "listen", "migrate", "sync", "status", "what-if", "projected", "summary", "mcp",
  ];
  assert.equal(commands.length, 32);
  const results = await Promise.all(
    commands.map(async (cmd) => ({ cmd, out: await runCli(process.cwd(), [cmd, "--help"], process.env) })),
  );
  for (const { cmd, out } of results) {
    assert.equal(out.code, 0, `${cmd}: ${out.stderr}`);
    const first = out.stdout.split("\n")[0] ?? "";
    assert.match(first, new RegExp(`^用法：latch ${cmd.replace("-", "\\-")}`), `${cmd}: ${first}`);
  }

  // Subcommands answer about themselves, and `help <cmd> <sub>` agrees.
  for (const [args, expect] of [
    [["map", "add", "--help"], "用法：latch map add"],
    [["task", "open", "--help"], "用法：latch task open"],
    [["help", "task", "open"], "用法：latch task open"],
  ] as [string[], string][]) {
    const out = await runCli(process.cwd(), args, process.env);
    assert.equal(out.code, 0, out.stderr);
    assert.ok(out.stdout.startsWith(expect), `${args.join(" ")}: ${out.stdout.split("\n")[0]}`);
  }
});

test("S1-T2 read-only commands answer --json with one parseable object", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    await runCli(repo, ["init"], settings.env);
    // `listen` reads lsof, which only exists on macOS; on Linux it answers with
    // a JSON error and exit 2, which is correct behavior, not a parse failure.
    const cases: { args: string[] }[] = [
      { args: ["next", "--json"] },
      { args: ["status", "--json"] },
      ...(process.platform === "darwin" ? [{ args: ["listen", "--json"] }] : []),
      { args: ["timeline", "--json"] },
      { args: ["atoms", "--json"] },
      { args: ["explain", "daily", "--json"] },
      { args: ["doctor", "--json"] },
      { args: ["projected", "daily", "--json"] },
      { args: ["what-if", "daily", "--json"] },
      { args: ["summary", "daily", "--json"] },
    ];
    for (const item of cases) {
      const out = await runCli(repo, item.args, settings.env);
      // `next` exits 1 by protocol when a task is missing; the rest are 0.
      assert.ok(out.code === 0 || out.code === 1, `${item.args.join(" ")}: ${out.stderr}`);
      const parsed = JSON.parse(out.stdout.trim()) as unknown;
      assert.equal(typeof parsed, "object", `${item.args.join(" ")}: ${out.stdout.slice(0, 120)}`);
      assert.notEqual(parsed, null);
      assert.equal(Array.isArray(parsed), false, `${item.args.join(" ")} returned an array`);
    }
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("S1-T3 --app and --repo exist, --target remains an alias", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    await runCli(repo, ["init"], settings.env);
    const target = JSON.parse(await fs.readFile(settings.file, "utf8")).targets[0] as { id: string };

    const open = await runCli(repo, ["session", "open", "--app", "desk"], settings.env);
    assert.equal(open.code, 0, open.stderr);
    const old = await runCli(repo, ["session", "open", "--target", "desk"], settings.env);
    assert.equal(old.code, 0, old.stderr);

    // hooks reads a repo id, so it should accept --repo; --target still works.
    const viaRepo = await runCli(repo, ["hooks", "remove", "--repo", target.id], settings.env);
    assert.equal(viaRepo.code, 0, viaRepo.stderr);
    const viaTarget = await runCli(repo, ["hooks", "remove", "--target", target.id], settings.env);
    assert.equal(viaTarget.code, 0, viaTarget.stderr);

    const help = await runCli(repo, ["session", "--help"], settings.env);
    assert.match(help.stdout, /--app/);
    assert.match(help.stdout, /旧名/);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("S1-T4 prove falls back to the evidence path when intent misses", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    await runCli(repo, ["init"], settings.env);
    await fs.writeFile(path.join(repo, "docs-x.md"), "x\n");
    const map = await runCli(
      repo,
      ["map", "add", "--id", "planning", "--aliases", "规划", "--location", "docs-x.md", "--observe", "读规划"],
      settings.env,
    );
    assert.equal(map.code, 0, map.stderr);

    // Intent shares no word with the alias; the evidence path is the fact that
    // still locates the entry.
    const task = await runCli(
      repo,
      ["task", "open", "--intent", "记一条方向", "--durability", "once"],
      settings.env,
    );
    assert.equal(task.code, 0, task.stderr);

    const byEvidence = await runCli(
      repo,
      ["prove", "--evidence", "docs-x.md"],
      settings.env,
    );
    assert.equal(byEvidence.code, 0, byEvidence.stderr);
    assert.match(byEvidence.stdout, /按证据路径定位到 planning/);

    // Neither intent nor path matches: refuse loudly with the fix.
    const miss = await runCli(repo, ["prove", "--evidence", "nothing.md"], settings.env);
    assert.equal(miss.code, 2, miss.stdout);
    assert.match(miss.stderr, /地图未命中/);
    assert.match(miss.stderr, /latch map add/);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});

test("S1-T5 doctor reports declared-but-missing hooks and broken maps", async () => {
  const repo = await makeRepo();
  const settings = await isolatedSettings();
  try {
    await runCli(repo, ["init"], settings.env);
    // Declare claude without installing it.
    const manifest = JSON.parse(await fs.readFile(path.join(repo, "latch.json"), "utf8"));
    manifest.hooks = { claude: true };
    await fs.writeFile(path.join(repo, "latch.json"), `${JSON.stringify(manifest, null, 2)}\n`);

    const declared = await runCli(repo, ["doctor"], settings.env);
    assert.equal(declared.code, 0, declared.stderr);
    assert.match(declared.stdout, /hook claude：声明了但未安装/);

    // A structurally broken map must name the field, not just fail.
    await fs.writeFile(
      repoLatch(repo, "map.json"),
      `${JSON.stringify({ name: "desk", entries: [{ id: "x" }] })}\n`,
    );
    const broken = await runCli(repo, ["doctor"], settings.env);
    assert.match(broken.stdout, /地图：/);
    assert.match(broken.stdout, /id|aliases|location|observe/);
  } finally {
    await fs.rm(settings.dir, { recursive: true, force: true });
    await cleanup(repo);
  }
});
