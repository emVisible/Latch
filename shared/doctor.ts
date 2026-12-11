import fs from "node:fs/promises";
import path from "node:path";
import { atomNames, loadAtomRegistry } from "./atoms.js";
import { cardProblems, listCards } from "./card.js";
import { listDomains, readDomain } from "./domain.js";
import {
  HOOK_TEMPLATE_VERSION,
  hookFileFor,
  hookFileVersion,
  hookStatus,
  installedProviders,
} from "./hooks.js";
import { cwdFlag } from "./lease.js";
import { LATCH_ROOT } from "./paths.js";
import { hashRoute } from "./linkmap.js";
import { scanMounts } from "./mount.js";
import { readLinkmap, listRoutes, readRoute } from "./route.js";
import { checkRoute } from "./routeRunner.js";
import { HOOK_PROVIDERS, validateDomain, validateMap, validateRoute, validateSettings } from "./schema.js";
import { loadSettings } from "./settings.js";
import { inspectPolicy } from "./snapshot.js";
import { readConfig } from "./config.js";
import { repoLatch } from "./paths.js";
import { listSkills, readSkill } from "./skill.js";

export type DoctorReport = {
  ok: boolean;
  problems: number;
  lines: string[];
};

/**
 * Structured doctor. `runDoctor` keeps returning text so existing callers and
 * tests do not change; `--json` reads this instead of re-parsing the text.
 */
export async function runDoctorReport(
  options: { cardsRoot?: string } = {},
): Promise<DoctorReport> {
  const lines: string[] = ["Latch · doctor", ""];
  let problems = 0;
  const note = (ok: boolean, text: string) => {
    if (!ok) problems++;
    lines.push(`${ok ? "ok " : "!! "} ${text}`);
  };

  // Which form is running matters when a hook misbehaves: a packaged install
  // cannot see source edits, and a source checkout cannot be fixed by reinstalling.
  try {
    await fs.access(path.join(LATCH_ROOT, "cli", "run.ts"));
    lines.push("安装形态：源码（tsx）");
  } catch {
    lines.push("安装形态：打包（dist）");
  }

  const registry = await loadAtomRegistry();
  const names = await atomNames();
  note(names.length > 0, `原子注册表：${names.length} 个原子 · hash=${registry.hash}`);

  const settings = await loadSettings();
  const settingsIssues = validateSettings(settings);
  note(settingsIssues.length === 0, `settings.json：${settingsIssues.length ? settingsIssues.join("；") : "合法"}`);
  if (settings.targets.length === 0) {
    lines.push("--  还没有挂载目标：进到目标仓库里运行 latch init");
  }

  const skills = await listSkills();
  for (const name of skills) {
    try {
      const record = await readSkill(name);
      note(record.issues.length === 0, `skill ${name}：${record.issues.length ? record.issues.join("；") : "规范通过"}`);
    } catch (e) {
      note(false, `skill ${name} 读取失败：${String(e)}`);
    }
  }

  const domains = await listDomains();
  for (const name of domains) {
    try {
      const def = await readDomain(name);
      const issues = validateDomain(def);
      note(issues.length === 0, `domain ${name}：${issues.length ? issues.join("；") : "结构合法"}`);
    } catch (e) {
      note(false, `domain ${name} 读取失败：${String(e)}`);
    }
  }

  for (const name of await listCards(options.cardsRoot)) {
    const issues = await cardProblems(name, options.cardsRoot);
    note(issues.length === 0, `card ${name}：${issues.length ? issues.join("；") : "原子与 skill 成对"}`);
  }

  const routes = await listRoutes();
  for (const name of routes) {
    try {
      const route = await readRoute(name);
      const schema = validateRoute(route);
      const check = await checkRoute(name);
      note(schema.length === 0 && check.report.ok, `route ${name}：${check.report.ok ? "编译通过" : `${check.report.issues.length} 个问题`}`);
      const linkmap = await readLinkmap(name);
      const fresh =
        linkmap !== null &&
        linkmap.routeHash === hashRoute(route) &&
        linkmap.atomsHash === registry.hash;
      note(fresh, `route ${name} linkmap：${fresh ? "与当前路由/原子一致" : "缺失或已过期，运行 latch check <name>"}`);
    } catch (e) {
      note(false, `route ${name} 读取失败：${String(e)}`);
    }
  }

  for (const target of settings.targets) {
    try {
      await fs.access(target.path);
      note(true, `target ${target.id} 路径存在：${target.path}`);
    } catch {
      note(false, `target ${target.id} 路径不存在：${target.path}`);
      continue;
    }
    const policy = await inspectPolicy(target.path);
    note(policy.ok, `target ${target.id} 清单：${policy.text}`);
    if (policy.state === "missing") {
      lines.push(`    下一步：latch init${cwdFlag(target.path)}`);
    }
    if (policy.state === "legacy") {
      lines.push(`    下一步：latch migrate --write${cwdFlag(target.path)}`);
    }
    // Declared vs installed. A manifest that says `hooks.claude: true` while
    // nothing is on disk means the gate the reader believes in is not there.
    if (policy.state === "ok") {
      const config = await readConfig(target.path);
      const declared = HOOK_PROVIDERS.filter(
        (p) => config.hooks?.[p] === true,
      );
      const installed = await installedProviders(target.path);
      for (const provider of declared) {
        note(
          installed.includes(provider),
          `target ${target.id} hook ${provider}：${installed.includes(provider) ? "已安装" : "声明了但未安装，运行 latch sync --write"}`,
        );
      }
      for (const provider of installed) {
        if (!declared.includes(provider)) {
          lines.push(`    --  target ${target.id} hook ${provider}：已安装但清单未声明（latch sync 会移除）`);
        }
      }
      // Presence is not freshness: an old generated script still runs, just not
      // the gate the reader thinks it runs.
      for (const provider of installed) {
        const rel = hookFileFor(provider);
        try {
          const text = await fs.readFile(path.join(target.path, rel), "utf8");
          const version = hookFileVersion(text);
          if (version !== HOOK_TEMPLATE_VERSION) {
            note(
              false,
              `target ${target.id} hook ${provider}：脚本过期（${version ?? "无版本标记"}，当前 ${HOOK_TEMPLATE_VERSION}），运行 latch sync --write`,
            );
          }
        } catch {
          note(false, `target ${target.id} hook ${provider}：读不到 ${rel}`);
        }
      }
    }

    // The map is local state, but an invalid one makes daily stop at map/miss
    // for a reason nobody can see without this check.
    try {
      const parsed = JSON.parse(await fs.readFile(repoLatch(target.path, "map.json"), "utf8")) as unknown;
      const issues = validateMap(parsed);
      note(issues.length === 0, `target ${target.id} 地图：${issues.length ? issues[0] : "结构合法"}`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        lines.push(`    --  target ${target.id} 地图：尚未创建（latch map add）`);
      } else {
        note(false, `target ${target.id} 地图：${e instanceof Error ? e.message : String(e)}`);
      }
    }

    for (const skill of skills) {
      const [status] = await scanMounts(skill, [target]);
      if (!status.exists) continue;
      note(
        status.owned && status.valid && status.discovered,
        `挂载 ${skill}@${target.id}：owned=${status.owned} valid=${status.valid} discovered=${status.discovered}`,
      );
    }
    let isGit = false;
    try {
      await fs.stat(path.join(target.path, ".git"));
      isGit = true;
    } catch {
      isGit = false;
    }
    if (isGit) {
      let ignored = false;
      for (const rel of [".gitignore", ".git/info/exclude"]) {
        try {
          const text = await fs.readFile(path.join(target.path, rel), "utf8");
          if (text.split("\n").some((l) => l.trim() === ".latch/" || l.trim() === ".latch")) {
            ignored = true;
            break;
          }
        } catch {
          /* try the next location */
        }
      }
      lines.push(
        `    ${ignored ? "ok" : "--"}  回执排除：${ignored ? "已配置" : "未配置（首次 route 运行会自动写入 .git/info/exclude）"}`,
      );
      for (const h of await hookStatus(target.path)) lines.push(`    ${h}`);
    } else {
      lines.push(`    ${target.id} 不是 git 仓库，跳过 hook / 排除检查`);
    }
  }

  lines.push("", problems === 0 ? "结论：无阻塞项" : `结论：${problems} 项需要处理`);
  return { ok: problems === 0, problems, lines };
}

export async function runDoctor(options: { cardsRoot?: string } = {}): Promise<string> {
  return (await runDoctorReport(options)).lines.join("\n");
}
