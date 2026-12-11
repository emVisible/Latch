#!/usr/bin/env npx tsx
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { evaluateAtoms, loadAtomRegistry } from "../shared/atoms.js";
import { botNext } from "../shared/bot.js";
import { examCard, promoteCard } from "../shared/card.js";
import { draftExam } from "../shared/examDraft.js";
import { captureNaive } from "../shared/naive.js";
import { addMapEntry, MAP_ADD_PROMPTS, readMapForRepo, resolveMap, writeResolution, type MapDocument } from "../shared/map.js";
import { MODULE_CONST_CASES, validateMap, validateTask, type ModuleConstCase, type TaskDocument } from "../shared/schema.js";
import { writeTaskFile } from "../shared/snapshot.js";
import { compileAlwaysApplyRule, readDomain } from "../shared/domain.js";
import { runDoctorReport } from "../shared/doctor.js";
import { installHooks } from "../shared/hooks.js";
import { formatCompileReport } from "../shared/linkmap.js";
import { collectSnapshot } from "../shared/snapshot.js";
import { addTarget, initRepo, InitError, useRepo } from "../shared/init.js";
import { gitRoot } from "../shared/lease.js";
import { LATCH_ROOT } from "../shared/paths.js";
import { addSessionStep, endSession, openSession, readSession, SessionError } from "../shared/session.js";
import { loadSettings } from "../shared/settings.js";
import { runDomain, formatRunOutput } from "../shared/runner.js";
import {
  addDecision,
  adoptLine,
  appendDecisionFile,
  chooseOption,
  DecisionError,
  reconcile,
  speculate,
  writeDecisionTemplate,
  ensureTimelineDir,
} from "../shared/decisions.js";
import { buildBranchView, timelineFacts } from "../shared/branchView.js";
import { counterfactuals, projectRoute } from "../shared/projection.js";
import { readTimeline, verifyTimeline } from "../shared/timeline.js";
import { isAlive, listenTable, type Listener, type ListenTable } from "../shared/listen.js";
import {
  CONFIG_FILE,
  LEGACY_CONFIG_HINT,
  LEGACY_POLICY_FILE,
  MISSING_CONFIG_HINT,
  migrateRepo,
  readConfig,
  readConfigState,
} from "../shared/config.js";
import { ConfigError } from "../shared/config.js";
import { applySync, planSync, setHookProvider } from "../shared/sync.js";
import { HOOK_PROVIDERS, type HookProvider } from "../shared/schema.js";
import { loopView } from "../shared/loopView.js";
import { hooksDrifted, repoStatus } from "../shared/status.js";
import { runMcpServer } from "../shared/mcp.js";
import { hookExitCode, runHookEvent } from "../shared/hookExec.js";
import {
  answerSlot,
  checkRoute,
  explainRoute,
  explainRouteReport,
  routeSummary,
  routeSummaryReport,
  runRoute,
} from "../shared/routeRunner.js";

/**
 * Per-command help, one source for `latch <cmd> --help` and for `help all`.
 *
 * The table is deliberately data, not prose: a test walks it and runs each
 * command's `--help`, so a stale entry fails the suite instead of misleading an
 * agent at 2am.
 */
const COMMAND_HELP: Record<
  string,
  { usage: string; flags?: string[]; aliasOf?: string; note?: string }
> = {
  init: { usage: "init [--cwd <repo>] [--case screaming-snake|camel|off]", flags: ["cwd", "case"], note: "写 latch.json、补 AGENTS.md、登记本机配置。不装 hook。" },
  status: { usage: "status [--cwd <repo>] [--json]", flags: ["cwd", "json"], note: "只读：清单、纪律、hook 声明与实装、下一步。" },
  sync: { usage: "sync [--write] [--cwd <repo>] [--route <name>] [--window <w>]", flags: ["write", "cwd", "route", "window"], note: "按 latch.json 的 hooks 对齐磁盘。默认只预演。" },
  migrate: { usage: "migrate [--write] [--cwd <repo>]", flags: ["write", "cwd"], note: "旧 latch.policy.json → latch.json。默认只预演。" },
  use: { usage: "use [<path>]", note: "把仓库设为本机默认目标；省略路径即当前目录。" },
  target: { usage: "target add [<path>] [--id <id>] [--skill-dir <dir>]", flags: ["id", "skill-dir"], note: "登记仓库，不初始化。" },
  task: { usage: 'task "<要做什么>" --once|--lasting [--writable <path>] [--fact <文字> --source <path>]', flags: ["once", "lasting", "writable", "fact", "source", "cwd", "window"] },
  "task open": { usage: 'task open --intent <text> --durability once|lasting [--writable <path>] [--fact <text> --source <path> --sha256 <hex>]', flags: ["intent", "durability", "writable", "fact", "source", "sha256", "cwd"] },
  "task check": { usage: "task check [--cwd <repo>] [--window <w>]", flags: ["cwd", "window"] },
  map: { usage: 'map "<说法>"   或   map <app> --query <text>', flags: ["query", "cwd"], note: "把一句说法解析到地图条目。" },
  "map add": { usage: "map add [--id <id> --aliases <a,b> --location <path> --observe <text>]", flags: ["id", "aliases", "location", "observe", "cwd"], note: "给仓库地图加一条。缺字段且是 TTY 会交互询问。" },
  prove: { usage: "prove --evidence <file> [--at <location>] [--app <app>] [--position <位置>] [--observe <文字>]", flags: ["evidence", "at", "app", "target", "position", "observe", "cwd"], note: "记录一条现场证据。地图未命中时按 --at 或证据路径回退定位。" },
  session: { usage: "session open|step|end --app <app> --at <location> --position <位置> --observe <文字> --evidence <文件>", flags: ["app", "target", "at", "position", "observe", "evidence", "cwd"], note: "现场核对。--app 是地图的 app 名；--target 是旧名。" },
  daily: { usage: "daily [--cwd <repo>] [--window <w>]", flags: ["cwd", "window"], aliasOf: "route daily", note: "日常入口：契约 →（启用时）改动纪律 → 地图。退出码即结论。" },
  next: { usage: "next [--cwd <repo>] [--json]", flags: ["cwd", "json"], note: "只给一个下一步。" },
  route: { usage: "route <name> [--cwd <repo>] [--window <w>] [--check] [--print] [--json]", flags: ["cwd", "window", "check", "print", "json"] },
  check: { usage: "check <name> [--json]", flags: ["json"], note: "编译体检。默认写入 linkmap.json；--json 只读，给 CI。" },
  explain: { usage: "explain <name> [--cwd] [--window] [--json]", flags: ["cwd", "window", "json"], note: "打印原子真值与各阶段命中的 link。" },
  slot: { usage: "slot <route> <slot>=pass|fail [--cwd] [--window]", flags: ["cwd", "window"], note: "回答具名 slot。绑定 snapshotHash / routeHash / atomsHash。" },
  run: { usage: "run <domain> [--cwd <repo>] [--window <w>] [--emit-read]", flags: ["cwd", "window", "emit-read"], note: "单域调试；slot 未答即失败。" },
  rule: { usage: "rule <domain> [--write --target <id>] [--route <name>]", flags: ["write", "target", "route"], note: "打印或写入说明层规则，必须点名路由。" },
  atoms: { usage: "atoms [--cwd] [--window] [--json]", flags: ["cwd", "window", "json"], note: "打印当前快照的原子真值。" },
  exam: { usage: "exam <card> [--cwd]   |   exam draft <card> [--cwd]", flags: ["cwd"] },
  card: { usage: "card capture-naive <card> --source <path>   |   card promote <card>", flags: ["source", "cwd"] },
  mcp: { usage: "mcp", note: "stdio 上的 MCP 服务器。工具：next / status / check / explain / run。" },
  hook: { usage: "hook exec [--stdin] [--route <name>] [--window <w>]", flags: ["stdin", "route", "window"], note: "客户端无关的门禁：读 stdin 的 JSON 事件，放行退 0，拦住退 2。默认路由 change-discipline。" },
  hooks: { usage: "hooks install|remove --target <id> [--route <name>] [--window <w>]", flags: ["target", "repo", "route", "window"], note: "声明 hooks 写进 latch.json，再按清单同步磁盘。" },
  bot: { usage: "bot next [--cwd <repo>]", flags: ["cwd"], note: "一轮只给一个下一步。stdout 先 JSON，再一行「下一步：」。" },
  decide: { usage: "decide --file <decision.json> | choose <d> <o> | adopt <id>|--main | speculate | reconcile | new", flags: ["file", "out", "rationale", "text", "predicted", "realized", "main", "cwd"], note: "记录决定与选项、采纳一条线。投影不是判定。" },
  timeline: { usage: "timeline [--cwd <repo>] [--json] [--verify]", flags: ["cwd", "json", "verify"], note: "看分支时间线；--verify 校验哈希链。" },
  listen: { usage: "listen [--json] [--all]", flags: ["json", "all"], note: "谁在跑：端口 → 进程 → 工作树。只读。" },
  doctor: { usage: "doctor [--json]", flags: ["json"], note: "挂载、hook、编译、规范、清单、地图体检。" },
  "what-if": { usage: "what-if <route> [--cwd] [--k 1|2] [--json]", flags: ["cwd", "k", "json"], note: "翻一个原子，看最近的替代结局。不执行、不写回执。" },
  projected: { usage: "projected <route> [--pin <atom>=true|false] [--slot <id>=pass|fail] [--json]", flags: ["pin", "slot", "json"], note: "给定假设，编译表会走到哪些结局。" },
  summary: { usage: "summary <route> [--json]", flags: ["json"], note: "打印一条路由的编译摘要。" },
  help: { usage: "help [all|<command>]", note: "打印总表；带命令名时等同该命令的 --help。" },
};

/** `map add --help` should describe `map add`, not `map`. */
function helpTopic(cmd: string, positional: string[]): string {
  const sub = positional[0];
  if (sub && COMMAND_HELP[`${cmd} ${sub}`]) return `${cmd} ${sub}`;
  return cmd;
}

function helpFor(cmd: string): string {
  const entry = COMMAND_HELP[cmd];
  if (!entry) return "";
  const lines = [`用法：latch ${entry.usage}`];
  if (entry.aliasOf) lines.push(`别名：等价于 latch ${entry.aliasOf}`);
  if (entry.flags?.length) lines.push(`flag：${entry.flags.map((f) => `--${f}`).join(" ")}`);
  if (entry.note) lines.push(entry.note);
  // `mcp` is a server the client launches; it takes repos per tool call, not --cwd.
  if (cmd !== "mcp" && cmd !== "hook") {
    lines.push("在别的目录里跑时加 --cwd <repo>；本命令默认作用于当前目录。");
  }
  return lines.join("\n");
}

function usage() {
  console.log(`Latch CLI · 静态域与链路路由

  latch route <name> [--cwd <repo>] [--window <w>] [--check] [--print] [--json]
  latch check <name>                       编译体检并写入 linkmap.json
  latch explain <name> [--cwd] [--window]  打印原子真值与各阶段命中
  latch slot <route> <slot>=pass|fail [--cwd] [--window]
  latch hooks install|remove --repo <id> [--route <name>] [--window <w>]   （旧名 --target）
  latch doctor                            挂载、hook、编译、规范体检
  latch init [--cwd <repo>] [--case screaming-snake|camel|off]
                                          写 latch.json、补 AGENTS.md、登记目标。不装 hook
  latch status [--json]                   清单、纪律、hook、下一步
  latch sync [--write] [--route <name>]   按 latch.json 的 hooks 安装/移除
  latch migrate [--write]                 旧 latch.policy.json → latch.json
  latch target add [<path>] [--id <id>] [--skill-dir <dir>]
  latch session open --app <app>
  latch session step --app <app> --at <location> --position <位置> --observe <文字> --evidence <文件>
  latch session end --app <app>    （--app 旧名 --target）
  latch run <domain> [--cwd <repo>]        单域调试（slot 未答即失败）
  latch rule <domain> [--write --repo <id>] [--route <name>]
  latch atoms [--cwd] [--window]          打印当前快照的原子真值
  latch task open --intent <text> --durability once|lasting
                   [--writable <path>] [--fact <text> --source <path> --sha256 <hex>]
  latch task check [--window <w>]
  latch map <app> --query <text>
  latch map add [--id <id> --aliases <a,b> --location <path> --observe <text>]
  latch exam <card>
  latch exam draft <card>
  latch card capture-naive <card> --source <path>
  latch card promote <card>
  latch decide --file <decision.json>
  latch decide new [--out <file>]
  latch decide choose <decision> <option> [--rationale <text>]
  latch decide adopt <choose-id>|--main
  latch decide speculate <decision> <option> --text <text>
  latch decide reconcile <decision> <option> --predicted <sig> --realized <sig>
  latch timeline [--json] [--verify]
  latch listen [--json] [--all]          谁在跑：端口 → 进程 → 工作树。只读
  latch mcp                               stdio MCP 服务器：next/status/check/explain/run
  latch hook exec [--stdin]               客户端无关门禁：JSON 事件进，放行/拦住出
  latch what-if <route> [--k 1|2] [--json]
  投影：给定假设前提，编译表会走到哪些结局。不执行、不写回执
  latch projected <route> [--pin <atom>=true|false] [--slot <id>=pass|fail] [--json]
  latch bot next [--cwd <repo>]           一轮只给一个下一步。JSON 后接「下一步：」

窗口 window：
  worktree（默认）| staged | last-commit | range:<ref> | fixture:<file> | evidence:<dir>

退出码：0 通过 / 1 被闩住 / 2 编译失败 / 3 快照或原子不可用 / 4 超出 maxRounds / 5 等待 slot
`);
}

function usageShort() {
  console.log(`Latch

  在仓库目录里直接运行，不需要 --cwd。命令会从当前目录向上找 git 根。
  一个仓库 = 一份 latch.json（入库）+ 一个 .latch/（本地状态）。

  latch init                              写 latch.json 并登记本仓库
  latch status                            清单、纪律、hook、下一步
  latch sync [--write]                    按 latch.json 的 hooks 对齐磁盘
  latch migrate [--write]                 旧 latch.policy.json → latch.json
  latch use                               把当前仓库设为默认目标
  latch task "<要做什么>" --once|--lasting [--writable <path>] [--fact <文字> --source <path>]
  latch map "<说法>"
  latch map add
  latch prove --evidence <file> [--at <location> --position <位置> --observe <文字>]
  latch decide --file <decision.json>     记录一个决定与它的选项
  latch decide choose <decision> <option> 采纳一条线
  latch timeline                          看分支时间线
  latch listen                            谁在跑、在哪个目录
  latch next
  latch daily
  latch help all    打印维护命令

  在别的目录里跑时再加 --cwd <repo>。
  latch <命令> --help    看单个命令的用法与 flag
  latch --version        版本`);
}

type Args = { positional: string[]; flags: Record<string, string | boolean> };

const BOOLEAN_FLAGS = new Set(["once", "lasting"]);

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function str(flags: Args["flags"], key: string, fallback = ""): string {
  const v = flags[key];
  return typeof v === "string" ? v : fallback;
}

/**
 * The repo a command means when `--cwd` is absent: where the caller stands.
 *
 * `--cwd` exists for agents and scripts that run from another directory. For a
 * person who has already `cd`-ed into the repo it is pure ceremony, so every
 * command that writes into a repo defaults to `.` and resolves the git root —
 * a subdirectory must not grow its own `.latch/`.
 */
function repoDir(flags: Args["flags"]): string {
  return gitRoot(path.resolve(str(flags, "cwd") || process.cwd()));
}

/**
 * `--target` used to mean two different things depending on the command: a
 * session's map app, and a registered repo id. Both now have a name of their
 * own; `--target` stays as the deprecated alias so old scripts keep working.
 */
function appFlag(flags: Args["flags"]): string {
  return str(flags, "app") || str(flags, "target");
}

function repoIdFlag(flags: Args["flags"]): string {
  return str(flags, "repo") || str(flags, "target");
}

/** Like repoDir, but refuses a repo that has no valid `latch.json`. */
async function managedDir(flags: Args["flags"]): Promise<string> {
  return requireConfig(repoDir(flags));
}

function flag(flags: Args["flags"], key: string): boolean {
  return flags[key] === true || typeof flags[key] === "string";
}

const NO_REPO = "先运行 latch use <path>，或这次加上 --cwd";

export class RepoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoError";
  }
}

function gitTop(cwd: string): string | null {
  const result = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

/**
 * Strict gate: a repo is usable only when `latch.json` exists and validates.
 * A legacy `latch.policy.json` is refused with the exact command that converts
 * it, so a repo cannot keep running on a format the docs no longer describe.
 */
async function requireConfig(repo: string): Promise<string> {
  const state = await readConfigState(repo);
  if (state.state === "legacy") throw new RepoError(LEGACY_CONFIG_HINT);
  if (state.state === "missing") throw new RepoError(MISSING_CONFIG_HINT);
  return repo;
}

/** --cwd, else a configured git root, else settings.current. */
export async function resolveRepo(flags: Args["flags"], cwd: string): Promise<string> {
  if ("cwd" in flags) {
    const explicit = flags.cwd;
    if (typeof explicit !== "string" || !explicit.trim()) throw new RepoError(NO_REPO);
    return requireConfig(gitRoot(path.resolve(cwd, explicit)));
  }
  const top = gitTop(cwd);
  if (top) {
    const state = await readConfigState(top);
    if (state.state === "legacy") throw new RepoError(LEGACY_CONFIG_HINT);
    if (state.state === "ok") return top;
  }
  const settings = await loadSettings();
  if (typeof settings.current === "string" && path.isAbsolute(settings.current)) {
    return requireConfig(gitRoot(settings.current));
  }
  if (top) throw new RepoError(MISSING_CONFIG_HINT);
  throw new RepoError(NO_REPO);
}

async function printNext(repo: string, asJson: boolean): Promise<number> {
  const result = await botNext(repo);
  if (asJson) {
    // Pure JSON: mixing a human line into machine output makes callers parse
    // stdout by line number. `latch bot next` keeps the two-line protocol.
    output(JSON.stringify(result));
    return result.exitCode;
  }
  const why =
    result.action === "done"
      ? "完成"
      : result.reason.replace(/\s+/g, " ").trim() || result.action;
  output(repo);
  output(why);
  // Printed even when empty: agents parse this line as a fixed protocol.
  output(`下一步：${result.next}`);
  return result.exitCode;
}

async function loadRepoMap(repo: string): Promise<MapDocument> {
  const file = path.join(repo, ".latch", "map.json");
  let app = "desk";
  try {
    const raw = JSON.parse(await fs.readFile(file, "utf8")) as { name?: unknown };
    if (typeof raw.name === "string" && raw.name.trim()) app = raw.name.trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return readMapForRepo(repo, app);
}

async function readOpenTask(repo: string): Promise<TaskDocument | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(repo, ".latch", "task.json"), "utf8"));
    if (validateTask(parsed).length) return null;
    return parsed as TaskDocument;
  } catch {
    return null;
  }
}

async function toolVersion(): Promise<string> {
  try {
    const raw = JSON.parse(
      await fs.readFile(path.join(LATCH_ROOT, "package.json"), "utf8"),
    ) as { version?: unknown };
    return typeof raw.version === "string" ? raw.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function output(text: string) {
  process.stdout.write(`${text.replace(/\s*$/, "")}\n`);
}

async function cmdRun(args: Args): Promise<number> {
  const domain = args.positional[0];
  if (!domain) return 2;
  const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
  const { atoms } = await loadAtomRegistry();
  const snapshot = await collectSnapshot(cwd, str(args.flags, "window", "worktree"));
  const evaluation = evaluateAtoms(Object.keys(atoms), snapshot, atoms);
  const result = await runDomain(domain, cwd, {
    atomValues: evaluation.values,
    slotPolicy: "strict",
    emitReadContent: flag(args.flags, "emit-read"),
  });
  output(formatRunOutput(result));
  return result.ok ? 0 : 1;
}

async function cmdRule(args: Args): Promise<number> {
  const domain = args.positional[0];
  if (!domain) return 2;
  const def = await readDomain(domain);
  const routeName = str(args.flags, "route");
  if (!routeName) {
    console.error("latch rule 需要 --route <name>");
    return 2;
  }
  const text = compileAlwaysApplyRule(def, routeName);
  if (!flag(args.flags, "write")) {
    process.stdout.write(text);
    return 0;
  }
  const targetId = repoIdFlag(args.flags);
  if (!targetId) {
    console.error("--write 需要 --repo（或旧名 --target）");
    return 2;
  }
  const settings = await loadSettings();
  const target = settings.targets.find((t) => t.id === targetId);
  if (!target) {
    console.error(`未知 target: ${targetId}`);
    return 2;
  }
  const dest = path.join(target.path, ".cursor", "rules", `latch-${domain}.mdc`);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, text, "utf8");
  output(`已写入 ${dest}`);
  return 0;
}

async function cmdRoute(args: Args): Promise<number> {
  const name = args.positional[0];
  if (!name) {
    usage();
    return 2;
  }
  if (flag(args.flags, "check")) {
    const { report, linkmapWritten } = await checkRoute(name, { write: true });
    output(formatCompileReport(report));
    if (linkmapWritten) output(`已写入 linkmap.json`);
    return report.ok ? 0 : 2;
  }
  const result = await runRoute(name, path.resolve(str(args.flags, "cwd", process.cwd())), {
    window: str(args.flags, "window", "worktree"),
    print: flag(args.flags, "print"),
    session: str(args.flags, "session") || undefined,
  });
  if (flag(args.flags, "json")) {
    output(JSON.stringify(result, null, 2));
  } else {
    output(result.log.join("\n"));
    output(`退出码 ${result.exitCode} · ${result.status}`);
  }
  return result.exitCode;
}

async function cmdCheck(args: Args): Promise<number> {
  const name = args.positional[0];
  if (!name) return 2;
  const asJson = flag(args.flags, "json");
  // `--json` is the CI/read-only mode: asking "does it compile" must not rewrite
  // a tracked artifact on every run. Text mode keeps its historical behavior.
  let report;
  let linkmapWritten: boolean;
  try {
    const result = await checkRoute(name, { write: !asJson });
    report = result.report;
    linkmapWritten = result.linkmapWritten;
  } catch (e) {
    // A missing or unreadable route is still an answer; CI must parse it rather
    // than receive a stack trace on stdout.
    const message = e instanceof Error ? e.message : String(e);
    if (asJson) {
      output(
        JSON.stringify(
          {
            ok: false,
            route: name,
            issues: [{ code: "unreadable", severity: "error", message }],
            linkmapWritten: false,
          },
          null,
          2,
        ),
      );
    } else {
      console.error(message);
    }
    return 2;
  }
  if (asJson) {
    // Field names are a contract; the heavy masks/linkmap stay out so a failing
    // compile does not flood a log with tables.
    output(
      JSON.stringify(
        { ok: report.ok, route: report.route, issues: report.issues, linkmapWritten },
        null,
        2,
      ),
    );
    return report.ok ? 0 : 2;
  }
  output(formatCompileReport(report));
  if (linkmapWritten) output(`已写入 linkmap.json`);
  return report.ok ? 0 : 2;
}

async function cmdExplain(args: Args): Promise<number> {
  const name = args.positional[0];
  if (!name) return 2;
  const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
  const window = str(args.flags, "window", "worktree");
  if (flag(args.flags, "json")) {
    output(JSON.stringify(await explainRouteReport(name, cwd, window), null, 2));
    return 0;
  }
  output(await explainRoute(name, cwd, window));
  return 0;
}

async function cmdSlot(args: Args): Promise<number> {
  const route = args.positional[0];
  const assignment = args.positional[1] ?? "";
  const m = assignment.match(/^([\w-]+)=(pass|fail)$/);
  if (!route || !m) {
    console.error("用法：latch slot <route> <slot>=pass|fail [--cwd <repo>]");
    return 2;
  }
  const res = await answerSlot(
    route,
    m[1],
    m[2] as "pass" | "fail",
    path.resolve(str(args.flags, "cwd", process.cwd())),
    str(args.flags, "window", "worktree"),
  );
  output(res.message);
  return res.ok ? 0 : 3;
}

async function cmdHooks(args: Args): Promise<number> {
  const action = args.positional[0];
  if (action !== "install" && action !== "remove") {
    console.error("用法：latch hooks install|remove --target <id> [--route <name>]");
    return 2;
  }
  const targetId = repoIdFlag(args.flags);
  const settings = await loadSettings();
  const target = settings.targets.find((t) => t.id === targetId);
  if (!target) {
    console.error(`未知 target: ${targetId}`);
    return 2;
  }
  // The manifest is the source of truth. `hooks install` now means "declare
  // these providers and apply", so the next reader sees intent in latch.json
  // instead of having to infer it from files another tool owns.
  const enable = action === "install";
  for (const provider of HOOK_PROVIDERS) {
    await setHookProvider(target.path, provider, enable);
  }
  const result = await applySync(target.path, {
    route: str(args.flags, "route", "daily"),
    window: str(args.flags, "window", "worktree"),
  });
  output(`清单：${CONFIG_FILE} 已更新 hooks = ${enable ? "true" : "false"}`);
  for (const f of result.written) output(`已写入 ${f}`);
  for (const f of result.removed) output(`已移除 ${f}`);
  for (const w of result.warnings) output(`注意：${w}`);
  if (enable) {
    output("提示：hook 会阻断操作。先用 latch route daily --print 看它会拦什么，再安装。");
  }
  return 0;
}

function formatPlan(plan: Awaited<ReturnType<typeof migrateRepo>>): string {
  if (!plan) return "没有可迁移的 " + LEGACY_POLICY_FILE;
  return [
    `从 ${LEGACY_POLICY_FILE} 迁移到 ${CONFIG_FILE}：`,
    JSON.stringify(plan.config, null, 2),
    plan.removeLegacy ? `将删除 ${LEGACY_POLICY_FILE}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function cmdMigrate(args: Args): Promise<number> {
  const repo = repoDir(args.flags);
  const write = flag(args.flags, "write");
  let skillsDir: string | undefined;
  const settings = await loadSettings();
  const target = settings.targets.find((t) => path.resolve(t.path) === path.resolve(repo));
  if (target) skillsDir = target.skillDir;
  const plan = await migrateRepo(repo, { write, skillsDir });
  if (!plan) {
    output(`没有可迁移的 ${LEGACY_POLICY_FILE}（已经使用 ${CONFIG_FILE}，或还没运行过 init）`);
    return 0;
  }
  output(formatPlan(plan));
  output(write ? `已写入 ${CONFIG_FILE}` : `这是预演。加 --write 落盘。`);
  return 0;
}

async function cmdSync(args: Args): Promise<number> {
  const repo = await managedDir(args.flags);
  const write = flag(args.flags, "write");
  const plan = await planSync(repo);
  const describe = (list: HookProvider[]) => (list.length ? list.join(", ") : "无");
  output(`Latch · sync ${repo}`);
  output(`清单声明：${describe([...plan.install, ...plan.already])}`);
  output(`磁盘已有：${describe([...plan.already, ...plan.undeclared])}`);
  output(`将安装：${describe(plan.install)}`);
  output(`将移除：${describe(plan.remove)}`);
  if (!write) {
    output("");
    output("这是预演。加 --write 落盘。");
    return 0;
  }
  const result = await applySync(repo, {
    route: str(args.flags, "route", "daily"),
    window: str(args.flags, "window", "worktree"),
  });
  for (const f of result.written) output(`已写入 ${f}`);
  for (const f of result.removed) output(`已移除 ${f}`);
  for (const k of result.kept) output(`保留：${k}`);
  for (const w of result.warnings) output(`注意：${w}`);
  return 0;
}

async function cmdStatus(args: Args): Promise<number> {
  const repo = await managedDir(args.flags);
  const status = await repoStatus(repo);
  if (flag(args.flags, "json")) {
    output(JSON.stringify(status, null, 2));
    return 0;
  }
  output(`Latch · status`);
  output(`仓库：${status.repo}`);
  output(`清单：${CONFIG_FILE}`);
  output(
    status.discipline.enabled
      ? `纪律：已启用 · moduleConstCase=${status.discipline.moduleConstCase}`
      : "纪律：未启用",
  );
  output(`hook 声明：${status.hooks.declared.length ? status.hooks.declared.join(", ") : "无"}`);
  output(`hook 已装：${status.hooks.installed.length ? status.hooks.installed.join(", ") : "无"}`);
  if (hooksDrifted(status)) output("  （与声明不一致，运行 latch sync 查看差异）");
  if (status.next) output(`下一步：${status.next}`);
  return 0;
}

async function cmdAtoms(args: Args): Promise<number> {
  const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
  const window = str(args.flags, "window", "worktree");
  const snapshot = await collectSnapshot(cwd, window);
  const { atoms } = await loadAtomRegistry();
  const evaluation = evaluateAtoms(Object.keys(atoms), snapshot, atoms);
  if (flag(args.flags, "json")) {
    const values: Record<string, { value: boolean; hits: string[] }> = {};
    for (const name of Object.keys(atoms)) {
      values[name] = { value: evaluation.values[name] === true, hits: evaluation.hits[name] ?? [] };
    }
    output(
      JSON.stringify(
        {
          window: snapshot.window,
          snapshotHash: snapshot.hash,
          gitHead: snapshot.gitHead,
          changedPaths: snapshot.changedPaths,
          atoms: values,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  const lines = [
    `Latch · atoms`,
    `window=${snapshot.window} snapshotHash=${snapshot.hash}`,
    `HEAD=${snapshot.gitHead ?? "(none)"}`,
    `changedPaths(${
      snapshot.changedPaths.length
    }): ${snapshot.changedPaths.slice(0, 12).join(", ") || "(none)"}${
      snapshot.changedPaths.length > 12 ? " …" : ""
    }`,
    "",
  ];
  for (const name of Object.keys(atoms)) {
    lines.push(`  ${name}=${evaluation.values[name] ? 1 : 0}`);
    for (const hit of evaluation.hits[name] ?? []) lines.push(`      ${hit}`);
  }
  output(lines.join("\n"));
  return 0;
}

async function cmdTaskShort(args: Args): Promise<number> {
  const repo = await resolveRepo(args.flags, process.cwd());
  const intent = args.positional[0] ?? "";
  const once = flag(args.flags, "once");
  const lasting = flag(args.flags, "lasting");
  if (!intent.trim() || once === lasting) {
    console.error(
      '用法：latch task "<要做什么>" --once|--lasting [--writable <path>] [--fact <文字> --source <path>]',
    );
    return 2;
  }
  if ("sha256" in args.flags) {
    console.error("不要手写 sha256。证据只来自 latch session step");
    return 2;
  }
  const writable = str(args.flags, "writable");
  const fact = str(args.flags, "fact");
  const source = str(args.flags, "source");
  const task: TaskDocument = {
    intent,
    durability: once ? "once" : "lasting",
    writable: writable ? writable.split(",").map((item) => item.trim()).filter(Boolean) : [],
    returns: fact ? [{ fact, ...(source ? { path: source } : {}) }] : [],
  };
  const issues = validateTask(task);
  if (issues.length) {
    console.error(issues.join("\n"));
    return 2;
  }
  await writeTaskFile(repo, task);
  output(`已写入 ${path.join(repo, ".latch", "task.json")}`);
  return 0;
}

async function cmdTask(args: Args): Promise<number> {
  const action = args.positional[0];
  if (action !== "check" && action !== "open") return cmdTaskShort(args);
  const cwd = await managedDir(args.flags);
  if (action === "check") {
    const result = await runRoute("task", cwd, {
      window: str(args.flags, "window", "worktree"),
      print: flag(args.flags, "print"),
    });
    output(result.log.join("\n"));
    output(`退出码 ${result.exitCode} · ${result.status}`);
    return result.exitCode;
  }
  const intent = str(args.flags, "intent");
  const durability = str(args.flags, "durability");
  if (!intent || (durability !== "once" && durability !== "lasting")) {
    console.error("task open 需要 --intent 与 --durability once|lasting");
    return 2;
  }
  const writable = str(args.flags, "writable");
  const fact = str(args.flags, "fact");
  const source = str(args.flags, "source");
  const sha256 = str(args.flags, "sha256");
  const task: TaskDocument = {
    intent,
    durability,
    writable: writable ? writable.split(",").map((item) => item.trim()).filter(Boolean) : [],
    returns: fact
      ? [{ fact, ...(source ? { path: source } : {}), ...(sha256 ? { sha256 } : {}) }]
      : [],
  };
  const issues = validateTask(task);
  if (issues.length) {
    console.error(issues.join("\n"));
    return 2;
  }
  await writeTaskFile(cwd, task);
  output(`已写入 ${path.join(cwd, ".latch/task.json")}`);
  return 0;
}

async function cmdMapShort(args: Args): Promise<number> {
  const query = args.positional[0] ?? "";
  if (!query.trim()) {
    console.error('用法：latch map "<说法>"');
    return 2;
  }
  const repo = await resolveRepo(args.flags, process.cwd());
  let map: MapDocument;
  try {
    map = await loadRepoMap(repo);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  const issues = validateMap(map);
  if (issues.length) {
    console.error(issues.join("\n"));
    return 2;
  }
  const resolved = resolveMap(map, query);
  const entry =
    resolved.state === "hit"
      ? map.entries.find((item) => item.id === resolved.entryIds[0])
      : undefined;
  await writeResolution(repo, {
    app: map.name,
    query,
    state: resolved.state,
    entryId: entry?.id ?? null,
    entryIds: resolved.entryIds,
    ...(entry ? { location: entry.location, observe: entry.observe } : {}),
  });
  if (resolved.state !== "hit" || !entry?.location) {
    output(resolved.state === "hit" ? "miss" : resolved.state);
    return 1;
  }
  output(entry.location);
  output(entry.observe);
  return 0;
}

function fieldText(flags: Args["flags"], key: string): string {
  const value = flags[key];
  return typeof value === "string" ? value.trim() : "";
}

async function askMissingMapFields(fields: {
  id: string;
  aliases: string;
  location: string;
  observe: string;
}): Promise<{ id: string; aliases: string; location: string; observe: string }> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const next = { ...fields };
    if (!next.id) next.id = (await rl.question(MAP_ADD_PROMPTS.id)).trim();
    if (!next.aliases) next.aliases = (await rl.question(MAP_ADD_PROMPTS.aliases)).trim();
    if (!next.location) next.location = (await rl.question(MAP_ADD_PROMPTS.location)).trim();
    if (!next.observe) next.observe = (await rl.question(MAP_ADD_PROMPTS.observe)).trim();
    return next;
  } finally {
    rl.close();
  }
}

async function cmdMapAdd(args: Args): Promise<number> {
  const repo = await resolveRepo(args.flags, process.cwd());
  let fields = {
    id: fieldText(args.flags, "id"),
    aliases: fieldText(args.flags, "aliases"),
    location: fieldText(args.flags, "location"),
    observe: fieldText(args.flags, "observe"),
  };
  if (!fields.id || !fields.aliases || !fields.location || !fields.observe) {
    if (!process.stdin.isTTY) {
      console.error(
        "用法：latch map add --id <id> --aliases <a,b> --location <path> --observe <text>",
      );
      return 2;
    }
    fields = await askMissingMapFields(fields);
  }
  const result = await addMapEntry(repo, fields);
  if ("issues" in result) {
    console.error(result.issues.join("\n"));
    return 2;
  }
  output(result.id);
  output(result.location);
  return 0;
}

async function cmdMap(args: Args): Promise<number> {
  if (args.positional[0] === "add") return cmdMapAdd(args);
  if (!str(args.flags, "query")) return cmdMapShort(args);
  const app = args.positional[0];
  const query = str(args.flags, "query");
  if (!app || !query) {
    console.error("用法：latch map <app> --query <text>");
    return 2;
  }
  const cwd = await managedDir(args.flags);
  const map = await readMapForRepo(cwd, app);
  const issues = validateMap(map);
  if (issues.length) {
    console.error(issues.join("\n"));
    return 2;
  }
  const resolved = resolveMap(map, query);
  await writeResolution(cwd, {
    app,
    query,
    state: resolved.state,
    entryId: resolved.state === "hit" ? resolved.entryIds[0] : null,
    entryIds: resolved.entryIds,
  });
  output(`${resolved.state} ${resolved.entryIds.join(", ") || "(none)"}`);
  return resolved.state === "hit" ? 0 : 1;
}

async function cmdExam(args: Args): Promise<number> {
  const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
  if (args.positional[0] === "draft") {
    const name = args.positional[1];
    if (!name) return 2;
    output(await draftExam(name, cwd));
    return 0;
  }
  const name = args.positional[0];
  if (!name) return 2;
  const res = await examCard(name, cwd);
  output(res.message);
  return res.exitCode;
}

async function cmdCard(args: Args): Promise<number> {
  if (args.positional[0] === "capture-naive" && args.positional[1]) {
    const source = str(args.flags, "source");
    const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
    if (!source) {
      console.error("用法：latch card capture-naive <card> --cwd <repo> --source <path>");
      return 2;
    }
    const captured = await captureNaive(cwd, args.positional[1], source);
    output(`${captured.path} ${captured.sha256}`);
    return 0;
  }
  if (args.positional[0] !== "promote" || !args.positional[1]) {
    console.error("用法：latch card promote <card> --cwd <repo>");
    return 2;
  }
  const res = await promoteCard(
    args.positional[1],
    path.resolve(str(args.flags, "cwd", process.cwd())),
  );
  output(res.message);
  return res.exitCode;
}

async function cmdSession(args: Args): Promise<number> {
  const action = args.positional[0];
  const cwd = await managedDir(args.flags);
  try {
    if (action === "open") {
      const doc = await openSession(path.resolve(cwd), appFlag(args.flags));
      output(`会话已打开：${doc.target}`);
      return 0;
    }
    if (action === "step") {
      const target = appFlag(args.flags);
      const step = await addSessionStep(
        path.resolve(cwd),
        str(args.flags, "at"),
        str(args.flags, "evidence"),
        {
          ...(target ? { target } : {}),
          position: str(args.flags, "position"),
          observe: str(args.flags, "observe"),
        },
      );
      output(`${step.target} ${step.position} ${step.observe} ${step.evidence} ${step.sha256}`);
      return 0;
    }
    if (action === "end") {
      await endSession(path.resolve(cwd));
      output("会话已结束");
      return 0;
    }
  } catch (e) {
    console.error(e instanceof SessionError ? e.message : String(e));
    return e instanceof SessionError ? 2 : 1;
  }
  console.error(
    "用法：latch session open|step|end --app <app> [--at <location> --position <位置> --observe <文字> --evidence <文件>]   （--app 旧名为 --target）",
  );
  return 2;
}

async function cmdProve(args: Args): Promise<number> {
  const repo = await resolveRepo(args.flags, process.cwd());
  const evidence = str(args.flags, "evidence");
  if (!evidence) {
    console.error("用法：latch prove --evidence <file> [--at <location>]");
    return 2;
  }
  let at = str(args.flags, "at");
  let target = appFlag(args.flags) || "desk";
  let observe = str(args.flags, "observe");
  let position = str(args.flags, "position");
  if (!at) {
    const task = await readOpenTask(repo);
    if (!task) {
      console.error("没有打开的任务。先 latch task，或加上 --at");
      return 2;
    }
    let map: MapDocument;
    try {
      map = await loadRepoMap(repo);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return 2;
    }
    const resolved = resolveMap(map, task.intent);
    let entry =
      resolved.state === "hit"
        ? map.entries.find((item) => item.id === resolved.entryIds[0])
        : undefined;
    // Intent is a sentence someone wrote; the evidence path is a fact. When the
    // sentence misses, locate the entry by the file being proven before giving
    // up — that was the failure mode when dogfooding on this repo.
    // Ambiguity is a different failure: two entries claim the intent, and
    // evidence must not silently break the tie.
    let locatedBy = "intent";
    if (!entry?.location && resolved.state === "miss") {
      const want = new Set(
        [evidence, str(args.flags, "at")]
          .filter(Boolean)
          .map((p) => path.normalize(p).replace(/^\.\//, "")),
      );
      const byPath = map.entries.find(
        (item) => item.location && want.has(path.normalize(item.location).replace(/^\.\//, "")),
      );
      if (byPath) {
        entry = byPath;
        locatedBy = "evidence";
      }
    }
    if (!entry?.location) {
      // Ambiguity is not a miss: say which state it is, and keep exit 1.
      if (resolved.state === "ambiguous") {
        console.error("ambiguous");
        return 1;
      }
      console.error(
        `地图未命中：intent「${task.intent}」与证据路径都不匹配任何条目。` +
          `先 latch map add，或用 --at <location> 显式指定。`,
      );
      return 2;
    }
    at = entry.location;
    target = map.name;
    if (!observe) observe = entry.observe;
    if (!position) position = entry.location;
    if (locatedBy === "evidence") {
      output(`按证据路径定位到 ${entry.id}（intent 未命中）`);
    }
  } else {
    try {
      const map = await loadRepoMap(repo);
      if (!appFlag(args.flags)) target = map.name;
      if (!observe || !position) {
        const entry = map.entries.find((item) => item.location === at);
        if (!observe && entry) observe = entry.observe;
        if (!position && entry) position = entry.location;
      }
    } catch {
      if (!str(args.flags, "target")) target = "desk";
    }
    if (!position) position = at;
  }
  try {
    const existing = await readSession(repo);
    if (!existing) await openSession(repo, target);
    const step = await addSessionStep(repo, at, evidence, { target, position, observe });
    output(`${step.target} ${step.position} ${step.observe} ${step.evidence} ${step.sha256}`);
    return 0;
  } catch (e) {
    console.error(e instanceof SessionError ? e.message : e instanceof Error ? e.message : String(e));
    return e instanceof SessionError ? 2 : 1;
  }
}

async function cmdDaily(args: Args): Promise<number> {
  const repo = await resolveRepo(args.flags, process.cwd());
  const result = await runRoute("daily", repo, {
    window: str(args.flags, "window", "worktree"),
    print: flag(args.flags, "print"),
    session: str(args.flags, "session") || undefined,
  });
  if (flag(args.flags, "json")) {
    output(JSON.stringify(result, null, 2));
  } else {
    output(result.log.join("\n"));
    output(`退出码 ${result.exitCode} · ${result.status}`);
  }
  return result.exitCode;
}

async function cmdUse(args: Args): Promise<number> {
  // `latch use` with no argument means "this directory", which is what someone
  // who just changed into the repo wants.
  const target = args.positional[0] ?? process.cwd();
  try {
    output(await useRepo(target));
    return 0;
  } catch (e) {
    console.error(e instanceof InitError ? e.message : String(e));
    return 2;
  }
}

async function cmdDecide(args: Args): Promise<number> {
  const action = args.positional[0];
  const cwd = await managedDir(args.flags);
  try {
    if (action === "new") {
      output(await writeDecisionTemplate(str(args.flags, "out") || undefined));
      return 0;
    }
    const repo = cwd;
    if (action === "choose") {
      const decision = args.positional[1];
      const option = args.positional[2];
      if (!decision || !option) {
        console.error("用法：latch decide choose <decision> <option> [--rationale <text>]");
        return 2;
      }
      const node = await chooseOption(repo, {
        decision,
        option,
        ...(str(args.flags, "rationale") ? { rationale: str(args.flags, "rationale") } : {}),
      });
      output(`已采纳 ${decision}/${option} → 新线 ${node.id}`);
      output(`真实 run 的结论尚未产生；投影不是判定。`);
      return 0;
    }
    if (action === "adopt") {
      const id = args.positional[1];
      if (!id && !flag(args.flags, "main")) {
        console.error("用法：latch decide adopt <choose-id> | --main");
        return 2;
      }
      await adoptLine(repo, id ?? null);
      output(id ? `已切换到线 ${id}` : "已切回主线");
      return 0;
    }
    if (action === "speculate") {
      const decision = args.positional[1];
      const option = args.positional[2];
      if (!decision || !option) return 2;
      const node = await speculate(repo, {
        decision,
        option,
        text: str(args.flags, "text"),
        source: str(args.flags, "source", "human"),
      });
      output(`已记录设想 ${node.id}（不是判定，不参与路由）`);
      return 0;
    }
    if (action === "reconcile") {
      const decision = args.positional[1];
      const option = args.positional[2];
      if (!decision || !option) return 2;
      await reconcile(repo, {
        decision,
        option,
        predicted: str(args.flags, "predicted"),
        realized: str(args.flags, "realized"),
        note: str(args.flags, "note"),
      });
      output("已记录分歧：预测与现实各自保留");
      return 0;
    }
    const file = str(args.flags, "file");
    if (!file) {
      console.error("用法：latch decide --file <decision.json>");
      return 2;
    }
    await ensureTimelineDir(repo);
    const node = await appendDecisionFile(repo, file);
    output(`已记录决定 ${node.id} · ${node.title}`);
    for (const option of node.options) output(`  ${option.id}  ${option.label}`);
    output("下一步：latch decide choose <decision> <option>");
    return 0;
  } catch (e) {
    console.error(e instanceof DecisionError ? e.message : e instanceof Error ? e.message : String(e));
    return e instanceof DecisionError ? 2 : 1;
  }
}

async function cmdTimeline(args: Args): Promise<number> {
  const repo = await managedDir(args.flags);
  const timeline = await readTimeline(repo);
  if (flag(args.flags, "verify")) {
    const issues = verifyTimeline(timeline.nodes);
    if (timeline.broken.length) {
      output(`时间线不完整：${timeline.broken.length} 处`);
      for (const item of timeline.broken) output(`  ${item.line || "-"} ${item.reason}`);
      return 1;
    }
    if (issues.length) {
      output(issues.join("\n"));
      return 1;
    }
    output(`时间线完整：${timeline.nodes.length} 个节点，head=${timeline.head ?? "(none)"}`);
    return 0;
  }
  const view = await buildBranchView(repo, { project: str(args.flags, "project", "1") !== "0" });
  if (flag(args.flags, "json")) {
    output(JSON.stringify({ ...view, timeline }, null, 2));
    return 0;
  }
  output(renderTimeline(timeline, view));
  return 0;
}

function renderTimeline(
  timeline: Awaited<ReturnType<typeof readTimeline>>,
  view: Awaited<ReturnType<typeof buildBranchView>>,
): string {
  const lines: string[] = ["Latch · timeline"];
  if (timeline.broken.length) {
    lines.push(`[时间线不完整] ${timeline.broken.length} 处`);
    for (const item of timeline.broken) lines.push(`  ${item.line || "-"} ${item.reason}`);
  }
  if (view.warnings.length) {
    lines.push("");
    for (const warning of view.warnings) lines.push(`[警告] ${warning}`);
  }
  if (timeline.nodes.length === 0) {
    lines.push("", "还没有决定。", '  latch decide new');
    return lines.join("\n");
  }
  for (const line of view.lines) {
    lines.push("", line.branch ? `● ${line.title}` : "● 主线");
    for (const node of line.nodes) {
      const mark = line.branch ? "│" : "│";
      if (node.kind === "decision") {
        lines.push(`${mark} ✦ ${node.title}`);
        const decision = line.decisions.find((d) => d.node.id === node.id);
        for (const option of decision?.options ?? []) {
          const chosen = decision?.chosen === option.id;
          const sig = option.signature ?? "(无投影)";
          lines.push(
            `${mark}   ${chosen ? "▶" : "·"} ${option.id} ${option.label} · 落点 ${sig} · ${option.evidence}`,
          );
          if (option.resolved?.assumed.length) {
            lines.push(
              `${mark}       假设为假：${option.resolved.assumed.join(", ")}`,
            );
          }
          if (option.resolved?.pendingSlot) {
            lines.push(`${mark}       停在 slot：${option.resolved.pendingSlot}`);
          }
          if (option.error) lines.push(`${mark}       ${option.error}`);
        }
        continue;
      }
      if (node.kind === "choose") {
        lines.push(`${mark} → 选择 ${node.option}`);
        continue;
      }
      if (node.kind === "run") {
        const verdict =
          node.exitCode === 0 ? "PASS" : node.exitCode === 1 ? "BLOCKED" : node.exitCode === 5 ? "NEEDS SLOT" : "FAILED";
        lines.push(`${mark} ${verdict} ${node.route} · ${node.linkId ?? "?"} · ${node.at}`);
        continue;
      }
      if (node.kind === "speculation") {
        lines.push(`${mark} ~ 设想（${node.source}）：${node.text}`);
        continue;
      }
      if (node.kind === "reconcile") {
        lines.push(`${mark} ! 分歧：预测 ${node.predicted} / 现实 ${node.realized}`);
      }
    }
    const ending = line.ending;
    lines.push(`${line.branch ? "└" : "└"} 结局 ${ending.verdict}${ending.predicted ? ` · 曾预测 ${ending.predicted}` : ""}${ending.diverged ? " · 分歧" : ""}`);
  }
  return lines.join("\n");
}

async function cmdWhatIf(args: Args): Promise<number> {
  const name = args.positional[0];
  if (!name) return 2;
  const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
  const repo = gitRoot(cwd);
  const report = await counterfactuals(name, {
    atoms: await currentAtoms(repo, name),
    slots: {},
    k: Number(str(args.flags, "k", "1")) === 2 ? 2 : 1,
  });
  if (flag(args.flags, "json")) {
    output(JSON.stringify(report, null, 2));
    return 0;
  }
  output(`Latch · what-if ${name}`);
  output(`当前结局 ${report.baseline.endings.map((e) => `${e.status}:${e.linkId}`).join(" 与 ") || "(无)"}`);
  for (const warning of report.baseline.warnings) output(`[警告] ${warning}`);
  if (!report.flips.length) {
    output("");
    output("翻任何一个原子都不改变结局：这条路由对当前事实不敏感。");
    return 0;
  }
  output("");
  output(`翻一个原子（k=${Number(str(args.flags, "k", "1"))}）：`);
  for (const flip of report.flips) {
    const opens = flip.diff.added.filter((s) => s.startsWith("passed:"));
    const closes = flip.diff.removed.filter((s) => s.startsWith("passed:"));
    const added = flip.diff.added.length;
    const removed = flip.diff.removed.length;
    const delta =
      added === 0 && removed === 1
        ? "只关掉了当前那条结局"
        : added === 0 && removed > 1
          ? `关掉 ${removed} 条结局`
          : removed === 0 && added > 0
            ? `打开 ${added} 条结局`
            : `结局变化 +${added} -${removed}`;
    const pass = closes.length && !opens.length ? "（会丢掉通过）" : opens.length ? "（可走到通过）" : "";
    output(`  ${flip.atom} ${flip.from} → ${flip.to}：${delta}${pass}`);
  }
  if (report.repairs.length) {
    output("");
    output("能解开当前拦截的单点改动：");
    for (const repair of report.repairs) output(`  ${repair.atom} ${repair.from} → ${repair.to}`);
  }
  return 0;
}

async function currentAtoms(repo: string, routeName: string): Promise<Record<string, boolean>> {
  const { loadAtomRegistry, evaluateAtoms } = await import("../shared/atoms.js");
  const { readRoute } = await import("../shared/route.js");
  const route = await readRoute(routeName);
  const registry = await loadAtomRegistry();
  const snapshot = await collectSnapshot(repo, "worktree");
  return evaluateAtoms(route.routingAtoms, snapshot, registry.atoms).values;
}

async function cmdProjected(args: Args): Promise<number> {
  const name = args.positional[0];
  if (!name) return 2;
  const cwd = path.resolve(str(args.flags, "cwd", process.cwd()));
  const pins: Record<string, boolean> = {};
  for (const entry of args.positional.slice(1)) {
    const m = entry.match(/^([\w.]+)=(true|false|1|0)$/);
    if (m) pins[m[1]] = m[2] === "true" || m[2] === "1";
  }
  const pinsFlag = str(args.flags, "pin");
  if (pinsFlag) {
    const m = pinsFlag.match(/^([\w.]+)=(true|false|1|0)$/);
    if (!m) {
      console.error("--pin 形如 --pin diff.useEffect=false");
      return 2;
    }
    pins[m[1]] = m[2] === "true" || m[2] === "1";
  }
  const slots: Record<string, "pass" | "fail"> = {};
  const slotFlag = str(args.flags, "slot");
  if (slotFlag) {
    const m = slotFlag.match(/^([\w.]+)=(pass|fail)$/);
    if (!m) {
      console.error("--slot 形如 --slot style-drift=fail");
      return 2;
    }
    slots[m[1]] = m[2] as "pass" | "fail";
  }
  const result = await projectRoute(name, {
    atoms: { ...(await currentAtoms(cwd, name)), ...pins },
    slots,
  });
  if (flag(args.flags, "json")) {
    output(JSON.stringify(result, null, 2));
    return 0;
  }
  output(`Latch · 投影 ${name}`);
  for (const ending of result.endings) {
    output(`  ${ending.status} exit=${ending.exit} ${ending.linkId}@${ending.stage} · ${ending.reason}`);
  }
  for (const warning of result.warnings) output(`[警告] ${warning}`);
  output("");
  output("投影不是判定：它没有执行任何域，也没有写回执。");
  return 0;
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function cmdHook(args: Args): Promise<number> {
  if (args.positional[0] !== "exec") {
    console.error("用法：latch hook exec [--stdin] [--route <name>] [--window <w>]");
    return 2;
  }
  const raw = await readStdinText();
  // Overrides are applied after parsing, never by re-encoding the event: a
  // malformed event must still answer with one JSON object, not a stack trace.
  const decision = await runHookEvent(raw.trim() ? raw : "{}", {
    route: str(args.flags, "route") || undefined,
    window: str(args.flags, "window") || undefined,
  });
  output(JSON.stringify(decision));
  return hookExitCode(decision);
}

async function cmdMcp(): Promise<number> {
  // Protocol only on stdout. Anything else the CLI prints would break framing.
  return runMcpServer();
}

async function cmdListen(args: Args): Promise<number> {
  const table = await listenTable();
  if (flag(args.flags, "json")) {
    output(JSON.stringify(table, null, 2));
    return table.error ? 2 : 0;
  }
  if (table.error) {
    console.error(table.error);
    return 2;
  }
  output(renderListen(table, flag(args.flags, "all")));
  return 0;
}

function sinceText(startedAt: string | null): string {
  if (!startedAt) return "?";
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return "?";
  const ms = Date.now() - started;
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.round((ms % 3_600_000) / 60_000);
  return minutes ? `${hours}h${minutes}m` : `${hours}h`;
}

function shortCwd(cwd: string | null): string {
  if (!cwd) return "(cwd 读不到)";
  const home = process.env.HOME ?? "";
  return home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;
}

function addressText(row: Listener): string {
  if (row.addresses.length === 0) return "—";
  return row.addresses
    .map((a) => `${a.host === "*" ? "*" : a.host}:${a.port}`)
    .sort()
    .join("  ");
}

/**
 * How a process got here, compressed to what changes a decision.
 *
 * The pair that matters is `terminal` + `ppid 1`: a terminal launched it and
 * nothing owns it any more. That is a dev server whose shell was closed without
 * the child dying — the case a port-only view loses once it stops listening.
 */
function originText(row: Listener): string {
  if (row.origin === "terminal") return row.ppid === 1 ? "终端已退出" : "终端";
  if (row.origin === "from-terminal") return "终端分离";
  if (row.origin === "daemon") return "守护进程";
  if (row.origin === "supervised") return "被托管";
  return "已退出";
}

function renderListen(table: ListenTable, showAll: boolean): string {
  const lines: string[] = [];
  lines.push("Latch · 谁在跑");
  lines.push("");

  const live = table.servers.filter((row) => isAlive(row.pid));
  const gone = table.servers.filter((row) => !isAlive(row.pid));

  if (live.length === 0) {
    lines.push("没有识别到正在监听的开发服务器。");
  } else {
    lines.push(`开发服务器（${live.length}）`);
    for (const row of live) {
      lines.push(
        `  ${addressText(row).padEnd(26)} pid ${String(row.pid).padEnd(7)} ${sinceText(row.startedAt).padStart(5)}  ${originText(row)}`,
      );
      lines.push(`  ${shortCwd(row.repo ?? row.cwd)}`);
      lines.push(`    ${row.command.slice(0, 110)}`);
    }
  }

  // A pid from `lsof` can be gone by the time we ask `ps` about it. Reporting it
  // as a server would be a stale claim; reporting nothing would hide a race.
  if (gone.length) {
    lines.push("");
    lines.push(`扫描期间退出的（${gone.length}）`);
    for (const row of gone) {
      lines.push(`  pid ${row.pid}  ${shortCwd(row.cwd)}`);
    }
  }

  if (table.idle.length) {
    lines.push("");
    lines.push(`没有占端口、但还活着的开发进程（${table.idle.length}）`);
    for (const row of table.idle) {
      lines.push(`  pid ${String(row.pid).padEnd(7)} ${sinceText(row.startedAt).padStart(5)}  ${originText(row)}`);
      lines.push(`  ${shortCwd(row.cwd)}`);
      lines.push(`    ${row.command.slice(0, 110)}`);
    }
  }

  if (table.sharedPorts.length) {
    lines.push("");
    lines.push("同一端口号被多个进程监听（地址族不同，互相看不见）");
    for (const item of table.sharedPorts) {
      lines.push(`  :${item.port}  pid ${item.holders.join(", ")}`);
    }
    lines.push("  结论：不要相信「这个端口是空的」这种判断。绑定要以地址族为准。");
  }

  if (showAll) {
    if (table.unknown.length) {
      lines.push("");
      lines.push(`其他监听（${table.unknown.length}）`);
      for (const row of table.unknown) {
        lines.push(`  ${addressText(row).padEnd(26)} pid ${String(row.pid).padEnd(7)} ${originText(row)}`);
        lines.push(`  ${shortCwd(row.cwd)}`);
        lines.push(`    ${row.command.slice(0, 110)}`);
      }
    }
    if (table.services.length) {
      lines.push("");
      lines.push(`服务（${table.services.length}）`);
      for (const row of table.services) {
        lines.push(`  ${addressText(row).padEnd(26)} ${row.name.padEnd(14)} pid ${row.pid}`);
      }
    }
  } else if (table.unknown.length) {
    lines.push("");
    lines.push(`另有 ${table.unknown.length} 个其他监听者，用 --all 查看。`);
  }

  lines.push("");
  lines.push("Latch 只读这张表：不杀进程、不绑端口、不写注册表。");
  return lines.join("\n");
}

async function cmdNext(args: Args): Promise<number> {
  const repo = await resolveRepo(args.flags, process.cwd());
  return printNext(repo, flag(args.flags, "json"));
}

async function cmdInit(args: Args): Promise<number> {
  const cwd = repoDir(args.flags);
  const mode = str(args.flags, "case", "screaming-snake");
  if (!(MODULE_CONST_CASES as readonly string[]).includes(mode)) {
    console.error("moduleConstCase 只能是 screaming-snake / camel / off");
    return 2;
  }
  try {
    const result = await initRepo(cwd, {
      moduleConstCase: mode as ModuleConstCase,
      // Hints can be pasted as-is when the caller is standing in the repo.
      absoluteHints: "cwd" in args.flags,
    });
    output(result.lines.join("\n"));
    return 0;
  } catch (e) {
    console.error(e instanceof InitError ? e.message : String(e));
    return 2;
  }
}

async function cmdBot(args: Args): Promise<number> {
  if (args.positional[0] !== "next") {
    console.error("用法：latch bot next [--cwd <repo>]");
    return 2;
  }
  const result = await botNext(await managedDir(args.flags));
  output(JSON.stringify(result));
  output(`下一步：${result.next}`);
  return result.exitCode;
}

async function cmdTarget(args: Args): Promise<number> {
  if (args.positional[0] !== "add") {
    console.error("用法：latch target add [<path>] [--id <id>] [--skill-dir <dir>]");
    return 2;
  }
  try {
    const { target, created } = await addTarget(args.positional[1] ?? process.cwd(), {
      id: str(args.flags, "id") || undefined,
      skillDir: str(args.flags, "skill-dir") || undefined,
    });
    output(
      created
        ? `已登记 ${target.id} → ${target.path}（${target.skillDir}）`
        : `已有 ${target.id} → ${target.path}`,
    );
    return 0;
  } catch (e) {
    console.error(e instanceof InitError ? e.message : String(e));
    return 2;
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const lead = argv[0];
  if (lead === "--version" || lead === "-v") {
    output(`latch ${await toolVersion()}`);
    return 0;
  }
  const cmd = lead && !lead.startsWith("--") ? lead : undefined;
  const args = parseArgs(cmd ? argv.slice(1) : argv);

  // `latch <cmd> --help` answers about that command, not the whole CLI.
  if (flag(args.flags, "help")) {
    if (!cmd) {
      usageShort();
      return 0;
    }
    const help = helpFor(helpTopic(cmd, args.positional));
    if (help) {
      output(help);
      return 0;
    }
  }

  switch (cmd) {
    case "run":
      return cmdRun(args);
    case "rule":
      return cmdRule(args);
    case "route":
      return cmdRoute(args);
    case "check":
      return cmdCheck(args);
    case "explain":
      return cmdExplain(args);
    case "slot":
      return cmdSlot(args);
    case "hooks":
      return cmdHooks(args);
    case "doctor": {
      const report = await runDoctorReport();
      if (flag(args.flags, "json")) output(JSON.stringify(report, null, 2));
      else output(report.lines.join("\n"));
      return 0;
    }
    case "init":
      return cmdInit(args);
    case "session":
      return cmdSession(args);
    case "target":
      return cmdTarget(args);
    case "atoms":
      return cmdAtoms(args);
    case "task":
      return cmdTask(args);
    case "map":
      return cmdMap(args);
    case "use":
      return cmdUse(args);
    case "prove":
      return cmdProve(args);
    case "daily":
      return cmdDaily(args);
    case "next":
      return cmdNext(args);
    case "help": {
      const topic = args.positional.join(" ");
      if (args.positional[0] === "all") usage();
      else if (topic && helpFor(topic)) output(helpFor(topic));
      else if (args.positional[0] && helpFor(args.positional[0])) {
        output(helpFor(args.positional[0]));
      } else usageShort();
      return 0;
    }
    case "exam":
      return cmdExam(args);
    case "card":
      return cmdCard(args);
    case "bot":
      return cmdBot(args);
    case "decide":
      return cmdDecide(args);
    case "timeline":
      return cmdTimeline(args);
    case "listen":
      return cmdListen(args);
    case "mcp":
      return cmdMcp();
    case "hook":
      return cmdHook(args);
    case "migrate":
      return cmdMigrate(args);
    case "sync":
      return cmdSync(args);
    case "status":
      return cmdStatus(args);
    case "what-if":
      return cmdWhatIf(args);
    case "projected":
      return cmdProjected(args);
    case "summary": {
      const name = args.positional[0];
      if (!name) return 2;
      if (flag(args.flags, "json")) output(JSON.stringify(await routeSummaryReport(name), null, 2));
      else output(await routeSummary(name));
      return 0;
    }
    default:
      if (!cmd) {
        try {
          const repo = await resolveRepo(args.flags, process.cwd());
          return printNext(repo, flag(args.flags, "json"));
        } catch (e) {
          if (e instanceof RepoError) {
            if (e.message === NO_REPO) {
              usageShort();
              return 0;
            }
            console.error(e.message);
            return 2;
          }
          throw e;
        }
      }
      usage();
      return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    if (e instanceof RepoError) {
      console.error(e.message);
      process.exit(2);
    }
    // A missing or legacy manifest is a configuration error, not a crash.
    if (e instanceof Error && (e.message === MISSING_CONFIG_HINT || e.message === LEGACY_CONFIG_HINT)) {
      console.error(e.message);
      process.exit(2);
    }
    // Broken JSON in a manifest or policy file is a configuration error too.
    if (e instanceof ConfigError) {
      console.error(e.message);
      process.exit(2);
    }
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
