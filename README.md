# Latch

技能库中控。技能从这里挂载到 agent。哪些步骤不许临场发挥，由编译好的路由决定。

## 安装

开发机用源码，改完即生效（`bin/latch` 发现 `cli/` 就走 tsx）：

```bash
npm link
```

别的机器、或者要给 agent 用，走打包形态（只带 `dist/ library/ bin/`，不依赖 tsx）：

```bash
npm run build
npm pack
npm i -g ./latch-<version>.tgz
```

`npm test` 之外的安装验收是 `bash scripts/smoke-install.sh`：它把 tarball 装进临时 prefix，
跑一遍 `--version / init / status / doctor / daily`，不碰你的全局安装。运行时只要求 Node >= 20。

## 第一次使用

```bash
npm install
npm run dev            # API :8787（仅 127.0.0.1）+ Web :5173
```

:5173 的页面只是库，只读列出技能和静态域。agent 运行 `latch next`、`latch map`、`latch map add`、`latch task`、`latch prove`、`latch daily`。也可以直接用命令：

```bash
cd <repo>
latch init
latch status
latch task open --intent "看笔记" --durability once --writable NOTES.md
latch session open --target desk
latch session step --at NOTES.md --position NOTES.md --observe "打开笔记文件" --evidence NOTES.md
latch map desk --query "笔记"
latch route daily
```

**命令默认作用于当前目录，并向上找 git 根**，所以子目录里跑也不会多出 `.latch/`。`--cwd <repo>` 只给两种情况用：agent 或脚本不在仓库里，或者要操作另一个已登记的仓库。

一个仓库由两样东西描述：

```text
latch.json     入库，人写。纪律、hook、技能目录
.latch/        不入库，工具写。地图、任务、会话、租约、时间线、回执
```

本机登记过哪些仓库在 `~/.config/latch/config.json`（`LATCH_CONFIG` 可改），不再放在工具源码里。

`init` 写 `latch.json`、`.latch/map.json` 空模板、一份 `AGENTS.md` 空约定，把 `.latch/` 加进 `.git/info/exclude`，并登记本机配置。它不安装 hook。hook 会带上会话锁，直到 `latch session end`。等 `daily` 的退出码符合预期，再在 `latch.json` 里声明并同步：

```json
{ "hooks": { "claude": true, "cursor": true } }
```

```bash
latch sync --write      # 按清单安装/移除；不加 --write 只预演
```

`latch.json` 缺失时命令会拒绝运行并提示 `latch init`；旧仓库会提示 `latch migrate --write`。这是有意的：配置只有一处，不能两套格式并存。

被拦住时，日志里有一行「下一步」。改动纪律的开关和四条规则见 [docs/change-discipline.md](docs/change-discipline.md)。

## 开发

```bash
npm run typecheck
npm test
npm run build
```

方案、路线与历史文档见 [docs/README.md](docs/README.md)。

## 时间线

`latch timeline` 打开分支时间线：一条线是你走过的决定与门禁，旁边的线是
「如果当初选了另一条」的设想。投影由编译表按假设重算，标 `SPECULATIVE PROJECTION`；
判定只来自真实 run。

```bash
latch decide new                                    # 写一份决定文件模板
latch decide --file decision.json                   # 记录决定（≥2 个选项）
latch decide choose <decision> <option>             # 采纳，开一条新线
latch decide speculate <decision> <option> --text <设想>
latch decide reconcile <decision> <option> --predicted <sig> --realized <sig>

latch projected <route> [--pin <atom>=true] [--slot <id>=pass]
latch what-if <route> [--k 1|2]                     # 翻一个原子，看最近的替代结局
```

Web 默认落在 `/timeline`。它只有两个写入：记录决定、采纳选项；不能产生或修改判定。

## 给 agent 用：MCP

`latch mcp` 是 stdio 上的 MCP 服务器，暴露五个工具：`next`、`status`、`check`、`explain`、`run`。
它复用 CLI 的同一批实现，不另开一套逻辑；`run` 是唯一有副作用的工具（写回执、取租约）。

客户端配置（cwd 设成目标仓库，工具默认作用于当前工作区）：

```json
{
  "mcpServers": {
    "latch": { "command": "latch", "args": ["mcp"] }
  }
}
```

opencode / Claude Code / Cursor 的 `mcpServers` 形状一致；具体配置文件位置看各自文档。
工具可以显式传 `repo`，但只接受当前工作区或已登记仓库，其它路径会被拒绝。

## 客户端无关的门禁

不是每个 agent 都有 Claude/Cursor 那种 hook 协议。`latch hook exec` 只做一件事：从 stdin 读一个 JSON 事件，
跑一条路由，用一个 JSON 对象和退出码回答。

```bash
printf '{"repo":"%s","tool":"bash"}' "$PWD" | latch hook exec --stdin
```

```json
{ "allow": false, "exitCode": 1, "route": "change-discipline", "status": "blocked",
  "linkId": "stop-discipline", "next": null, "log": ["..."] }
```

- 退出码：`0` 放行，`2` 拦住（含坏事件、仓库不在白名单、路由异常）。
- 默认路由是 `change-discipline`。用 `daily` 当前置门禁会让每次工具调用都因「没有任务单」失败；
  需要更严的仓库可以传 `"route": "daily"`。
- `repo` 只接受当前工作区或已登记仓库，规则与 MCP 工具相同。

opencode 适配器由清单声明，`latch sync --write` 生成 `.opencode/plugins/latch/index.ts`：

```json
{ "hooks": { "opencode": true } }
```

**未验证**：opencode 文档只写了 `execute.before` 可以检查/替换工具输入，没写回调抛错能否终止调用。
所以生成器与命令都测过，但「真实 opencode 会被拦住」需要你亲手跑一次确认。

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
latch atoms --window worktree

# 只打印编译结果，不执行、不写回执
latch route change-discipline --print

# 日常入口：任务契约 →（policy 打开且有改动时）改动纪律 → 功能地图
latch route daily --window worktree

# 显式跑改动纪律（latch.json 里 discipline.enabled=false 时退出 1）
latch route change-discipline --window worktree

# 回答具名 slot（唯一的模型写入通道，绑定 snapshotHash / routeHash / atomsHash）
latch slot daily style-drift=pass

# 为什么命中这条 link
latch explain change-discipline

# 规则说明层必须点名路由
latch rule change-discipline --route daily

# 体检：挂载归属、发现检查、hook 状态、linkmap 新鲜度、规范校验
latch doctor

# 清单与磁盘对齐、当前状态、旧格式迁移
latch status
latch sync [--write]
latch migrate [--write]

# 机器人一轮：stdout 一条 JSON，只做下一行「下一步：」
latch bot next
```

以上都在目标仓库目录里跑。要操作另一个已登记的仓库，加 `--cwd <repo>`。

每个命令都支持 `<命令> --help`（例如 `latch map add --help`）。只读命令支持 `--json`，输出是可解析的单个对象；`latch bot next` 保留「JSON + 下一步」两行协议。
`--app` 指功能地图的 app 名，`--repo` 指已登记的仓库 id；两者的旧名都是 `--target`，仍然可用。

改动纪律由仓库根目录的 `latch.json` 决定：`discipline.enabled` 为真时 `daily` 会跑纪律，为假时跳过。没有 `latch.json` 时命令直接拒绝，不会静默跳过。说明见 [docs/change-discipline.md](docs/change-discipline.md)。本机登记的目标仓库在 `~/.config/latch/config.json`。

窗口 `--window`：`worktree`（含未跟踪新文件）| `staged` | `last-commit` | `range:<ref>` | `fixture:<file>`。

退出码：`0` 通过 / `1` 被闩住 / `2` 编译失败 / `3` 快照或原子不可用 / `4` 超出 `maxRounds` / `5` 等待 slot。

## 在 CI 里用 Latch

**Latch 自己**：`.github/workflows/ci.yml` 在 push 与 PR 上跑同一个本地入口——

```bash
bash scripts/ci.sh --smoke    # typecheck + 测试 + 安装冒烟
bash scripts/check-docs.sh    # 文档索引与链接
```

**目标仓库**：Latch 会把仓库当前 diff 当成要审的改动，所以 CI 里要给它 PR 的范围，而不是 worktree。

```yaml
# 先让 runner 有 latch（目前以 tarball 分发，或从你的内部产物安装）
- run: npm i -g ./latch-<version>.tgz
- run: latch route change-discipline --window range:origin/main...HEAD --json
```

退出码：

| 码 | 含义 | CI 里怎么处理 |
| --- | --- | --- |
| 0 | 通过 | 放行 |
| 1 | 被拦住（纪律/契约/地图） | 失败，日志里有一行「下一步」 |
| 2 | 编译失败或配置错误（缺 `latch.json`、旧格式、坏 JSON） | 失败 |
| 3 | 快照或原子不可用 | 失败 |
| 4 | 超出 maxRounds | 失败，通常说明路由有循环 |
| 5 | 等待 slot | 失败，除非你在 CI 里预先把 slot 答好 |

`--json` 给机器读；人读的日志在 stdout 之外不要依赖。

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

- 静态域 `change-discipline`：4 条原子 assert + 1 个 slot。是否生效由目标仓库的 `latch.json` 决定
- 路由 `change-discipline`：入口 19 种可行赋值，槽位阶段 6 种。`daily` 在契约之后接同一组检查；policy 没开或没有代码改动则跳到功能地图
- 网页只是库，只读。agent 运行 `latch next`、`latch map`、`latch map add`、`latch task`、`latch prove`、`latch daily`
- 测试覆盖快照、七项体检、slot 生命周期、hook fail-closed、初始化和日常回路，以 `npm test` 为准
