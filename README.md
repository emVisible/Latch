# Latch

技能库中控。技能从这里挂载到 agent。哪些步骤不许临场发挥，由编译好的路由决定。

## 第一次使用

```bash
npm install
npm run dev            # API :8787（仅 127.0.0.1）+ Web :5173
```

:5173 的页面只是库，只读列出技能和静态域。agent 运行 `latch next`、`latch map`、`latch map add`、`latch task`、`latch prove`、`latch daily`。也可以直接用命令：

```bash
latch init --cwd <repo>
latch task open --cwd <repo> --intent "看笔记" --durability once --writable NOTES.md
latch session open --cwd <repo> --target desk
latch session step --cwd <repo> --at NOTES.md --position NOTES.md --observe "打开笔记文件" --evidence NOTES.md
latch map desk --query "笔记" --cwd <repo>
latch route daily --cwd <repo>
```

`init` 会写入 `latch.policy.json`（还没有的话）、`.latch/map.json` 空模板（还没有的话）、一份 `AGENTS.md` 空约定（还没有的话），并把仓库登记进本机 `settings.json`。它不安装 hook。hook 会带上会话锁，直到 `latch session end`。等 `daily` 的退出码符合预期再装：

```bash
latch hooks install --target <id>
```

被拦住时，日志里有一行「下一步」。改动纪律的开关和四条规则见 [docs/change-discipline.md](docs/change-discipline.md)。

## 开发

```bash
npm run typecheck
npm test
npm run build
```

方案与调研见 [PLAN.md](PLAN.md)、[docs/v2-loop.md](docs/v2-loop.md)。下一版方向见 [docs/v3-direction.md](docs/v3-direction.md)。
分支时间线的设计与边界见 [docs/v4-branching.md](docs/v4-branching.md)。

## 时间线

`latch timeline --cwd <repo>` 打开分支时间线：一条线是你走过的决定与门禁，旁边的线是
「如果当初选了另一条」的设想。投影由编译表按假设重算，标 `SPECULATIVE PROJECTION`；
判定只来自真实 run。

```bash
latch decide new --cwd <repo>                        # 写一份决定文件模板
latch decide --cwd <repo> --file decision.json        # 记录决定（≥2 个选项）
latch decide choose <decision> <option> --cwd <repo>  # 采纳，开一条新线
latch decide speculate <decision> <option> --text <设想>
latch decide reconcile <decision> <option> --predicted <sig> --realized <sig>

latch projected <route> --cwd <repo> [--pin <atom>=true] [--slot <id>=pass]
latch what-if <route> --cwd <repo> [--k 1|2]         # 翻一个原子，看最近的替代结局
```

Web 默认落在 `/timeline`。它只有两个写入：记录决定、采纳选项；不能产生或修改判定。

## 谁在跑

多工作树多 agent 时，真正麻烦的不是端口被占，而是**进程活下来而你不知道**。`latch listen` 只读地对着机器做一次对账：

```bash
latch listen        # 开发服务器 + 没占端口的僵尸开发进程
latch listen --all  # 再加上应用、编辑器、数据库等其余监听者
latch listen --json # 同样的表，供脚本消费
```

它回答四个问题：谁在监听、在哪个目录、跑了多久、**是谁启动的**。最后一项来自内核的
`tty` 字段，不靠猜命令行：

```
*:8000   pid 8000   26m  终端已退出
~/orca/workspaces/chatreminder/earnings-cycle-backend
```

「终端已退出」表示它确实是从终端启动的，但那个终端已经不在了 —— 这正是需要一个对账
命令的情形，也是端口监控最容易漏掉的一类。它不杀进程、不绑端口、不写注册表：注册表会
过期并撒谎，内核的表不会。

三件已实测的事决定了它的形状，写在 `shared/listen.ts` 的文件头：

- 同一个端口号可以被 IPv6 和 IPv4 两个进程同时监听，彼此看不见；
- 端口探测与绑定之间有窗口，对 Node 更糟 —— libuv 把 `EADDRINUSE` 推迟到 `listen()`；
- 一个开发服务器可以完全不占端口，却仍然活着。

## 常用命令

```bash
# 编译体检：七项检查（覆盖/互斥/可达/引用/连通终止/孤儿/最小），写入 linkmap.json
latch check change-discipline
latch check daily

# 读取当前事实快照的原子真值
latch atoms --cwd <repo> --window worktree

# 只打印编译结果，不执行、不写回执
latch route change-discipline --cwd <repo> --print

# 日常入口：任务契约 →（policy 打开且有改动时）改动纪律 → 功能地图
latch route daily --cwd <repo> --window worktree

# 显式跑改动纪律（没有 latch.policy.json 时退出 1）
latch route change-discipline --cwd <repo> --window worktree

# 回答具名 slot（唯一的模型写入通道，绑定 snapshotHash / routeHash / atomsHash）
latch slot daily style-drift=pass --cwd <repo>

# 为什么命中这条 link
latch explain change-discipline --cwd <repo>

# 规则说明层必须点名路由
latch rule change-discipline --route daily

# 体检：挂载归属、发现检查、hook 状态、linkmap 新鲜度、规范校验
latch doctor

# 机器人一轮：stdout 一条 JSON，只做下一行「下一步：」
latch bot next --cwd <repo>
```

目标仓库要让改动纪律在 `daily` 里生效，在仓库根目录放 `latch.policy.json`。没有这份文件时，`daily` 跳过纪律。说明见 [docs/change-discipline.md](docs/change-discipline.md)。本机挂载目标写在 `settings.json`（不入库，从 `settings.example.json` 复制）。

窗口 `--window`：`worktree`（含未跟踪新文件）| `staged` | `last-commit` | `range:<ref>` | `fixture:<file>`。

退出码：`0` 通过 / `1` 被闩住 / `2` 编译失败 / `3` 快照或原子不可用 / `4` 超出 `maxRounds` / `5` 等待 slot。

## 目录

```text
library/
  atoms/index.mjs               # 共用原子：atom(snapshot) -> {value, hits}，纯函数
  skills/<name>/SKILL.md        # Agent Skills 规范
  domains/<name>/domain.json    # 直线静态域，assert 引用原子
  routes/<name>/route.json      # 分阶段决策表 + 分子 + 结果原子
  routes/<name>/linkmap.json    # 编译产物（--check 生成）
  routes/<name>/fixtures/*.json # 夹具
shared/                         # 快照、原子、分子、编译、journal、runner、hook、doctor
web/src/pages/LibraryPage.tsx   # 库，只读
目标仓库 .latch/last-route.json  # 追加式回执（由 .git/info/exclude 排除）
```

## 入口：hook 才是闩

`always-apply .mdc` 只是解释层。执行层由 `latch hooks install --target <id>` 生成：

- `.cursor/hooks.json`（`beforeSubmitPrompt` / `preToolUse`，`failClosed: true`）
- `.claude/settings.json`（`PreToolUse` / `UserPromptSubmit`，`onFailure: block`）
- `.git/hooks/pre-commit`（`--window staged`，与 agent 无关的最后一道）

**默认不会自动在 live 仓库激活**：hook 会阻断操作，请先跑 `latch doctor` 与计划书第 6.3 节验收，再显式执行安装。已存在的非 Latch `pre-commit` 不会被覆盖，会生成 `pre-commit.latch` 供手动合并。

## v1 状态

- 静态域 `change-discipline`：4 条原子 assert + 1 个 slot。是否生效由目标仓库的 `latch.policy.json` 决定
- 路由 `change-discipline`：入口 19 种可行赋值，槽位阶段 6 种。`daily` 在契约之后接同一组检查；policy 没开或没有代码改动则跳到功能地图
- 网页只是库，只读。agent 运行 `latch next`、`latch map`、`latch map add`、`latch task`、`latch prove`、`latch daily`
- 测试覆盖快照、七项体检、slot 生命周期、hook fail-closed、初始化和日常回路，以 `npm test` 为准
