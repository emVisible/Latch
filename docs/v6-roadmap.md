# Latch v6 · 方向规划

日期：2026-12-10
地位：规划。v5 之后不加新语义，只加**可达性**。

## 0. 一句话

**功能面已经不缺，缺的是「进得来、叫得动、守得住」。**

- 进得来：换一台机器装不上。`bin/latch` 依赖 devDependency 的 `tsx`，全局安装会坏。
- 叫得动：31 个命令里 0 个支持 `--help`，只有 9 个支持 `--json`，agent 只能解析人话。
- 守得住：没有 CI 用法，门禁只在人和 agent「愿意跑」的时候存在。

下一阶段这三件优先于任何新功能。

## 1. 现状（实测）

| 面 | 数字 | 备注 |
| --- | --- | --- |
| CLI 命令 | 31 | `latch route daily` 与 `latch daily` 仍是两套写法 |
| `--json` 覆盖 | 9 / 31 | 只读命令不全，脚本化困难 |
| 单命令 `--help` | 0 | 只有 `latch help` / `help all` 两张长表 |
| 产物 | 9.7k 行 shared+cli | 测试 3.9k 行、145 条用例 |
| Web | 2 页 | 库（只读）、时间线 |
| Server | 14 路由 | 仅 127.0.0.1 |
| hook 提供方 | claude / cursor / git | 没有 codex、opencode、paseo |
| 安装 | `npm link` 软链 | `private: true`，无 `files` / `engines` |
| 自用 | 本仓库没有 `latch.json` | 还没有自己吃自己的狗粮 |

已验证的两条关键事实：

1. **`node dist/cli/run.js` 能在任意目录跑通**，`doctor` 无阻塞。所以「可安装」差的不是架构，是打包与入口。
2. 现有 `bin/latch` 走 `tsx` + `cli/run.ts`。发布后 `tsx` 不在 dependencies 里，装出来就是坏的。

## 2. 判断：瓶颈不在功能

v1–v5 已经把「技能库 → 编译门禁 → 日常回路 → 分支时间线 → 单一清单」这条主线做完。
继续在语义上加东西，收益递减，因为：

- 时间线要人主动记录决定才有的看。这是流程问题，不是功能问题。
- 门禁的价值取决于它是否**必然发生**。本地 hook 可以被绕过，CI 不行。
- agent 的调用面是「给我下一步」，不是「我来拼命令参数」。stdout 协议够用，但 MCP 更顺。

所以 v6 的四个阶段按「解锁下一层」排序，不按功能重要度排序。

## 3. 阶段

### A. 收尾 v5（S）

v5 留下的不一致会持续摩擦每一次使用，先清掉：

- 每个命令 `--help`（至少用法行 + 该命令的 flag）。
- 只读命令补齐 `--json`，写命令保持人话默认。
- 统一 `latch run <route>`，`daily` 与 `route daily` 保留为别名并在 help 里标「别名」。
- `doctor` 增两项：清单 schema 版本、本机配置文件路径与是否回退到旧位置。
- 决定是否给 Latch 自己加 `latch.json`（吃自己的狗粮）。

验收：`latch help all` 里没有一行是「只能靠猜」的；`latch <cmd> --json` 至少有稳定字段。

### B. 可安装（M）

- `bin/latch` 改为跑 `dist/cli/run.js`，发布物只带 `dist/`、`library/`、`bin/`、README。
- `package.json` 补 `files`、`engines`、`description`、`license`、`repository`。
- `prepublishOnly` 跑 typecheck + test + build。
- 冒烟脚本：`npm pack` → 在临时目录 `npm i -g ./latch-*.tgz` → `latch init/status/daily` 全通。
- `latch doctor` 增加「安装完整性」：lib 能找到、bin 能跑、版本可知。

验收：**换一台干净机器，一条 `npm i -g` 之后能完整跑通 daily。** 这是「npm/git 式」的真正门槛。

### C. Agent 接入（L）

按「便利层 → 强制层」的顺序：

1. **MCP server**：把 `next` / `status` / `run` / `check` / `explain` 暴露成工具，agent 不用拼命令。
2. **更多 hook 提供方**：codex、opencode 等。`latch.json` 的 `hooks` 已经是声明式的，加一个 provider 就是加一份计划。
3. 一个通用兜底：`latch hook exec --stdin`，让没有官方 hook 协议的 agent 也能接。

验收：一个没读过 AGENTS.md 的 agent，也会被拦在提交前。

### D. 守得住（M，二选一）

取决于使用形态：

- **团队/CI 向**：`latch run --json` 的退出码与字段稳定化；GitHub Action 示例；`doctor --strict` 在 CI 里检查配置漂移。
- **本机多 agent 向**：`latch serve start` 受管启动（租约 + 端口 + 孤儿回收），把 `listen` 从「看得见」变成「管得住」。

前者把 Latch 变成保证，后者把 Latch 变成日常工具。选哪个取决于你下个月更常遇到哪种痛。

### 不做（现在）

- 多仓库汇总仪表盘：`listen` 已经回答了「这台机器上谁在跑」，跨机器是另一个产品。
- IDE / 编辑器内嵌：Copilot Workspace 的教训。
- 重跑式 replay：投影已经是不付执行成本的那条路。
- 端口分配与 `~/.latch/ports.json`：v4 之前调研过，注册表会过期并撒谎。
- 插件系统：等 MCP 接入稳定之后再说。

## 4. 依赖关系

```text
A 收尾 v5 ──► B 可安装 ──► C MCP 接入 ──► D 守得住
                  │
                  └─ 没有 B，C 只能在你这一台机器上成立
```

B 在 C 之前，不是因为 B 更重要，而是因为 MCP 要在「别的机器、别的 agent」上成立。
D 放最后，因为它依赖前面三者提供的稳定命令面与安装形态。

## 5. 时间线日常化（延后）

`decide` / `reconcile` / 时间线 UI 的下一步不是加交互，而是先看真实使用数据：

- 如果一周里几乎没有 `decide` 记录 → 说明它不是日常动作，不要为它造 UI。
- 如果有记录但从不 reconcile → 说明「预测 vs 现实」的对照成本太高，先降成本。

在没有这两个数据之前动时间线，是在为不存在的流程写代码。

## 6. 已定：自己先吃

本仓库已经加上 `latch.json` 与 `AGENTS.md`，`daily` 会跑在自己身上。第一次完整跑通的记录：

```text
latch task open --intent "方向规划" --durability once --writable PLAN.md
latch map "方向规划"          → docs/v6-roadmap.md · 读方向规划
latch session open --target latch
latch session step --at docs/v6-roadmap.md ... --observe 读方向规划
latch prove --evidence docs/v6-roadmap.md
latch daily                   → 退出码 5，等 style-drift
latch slot daily style-drift=pass
latch daily                   → 退出码 0 · passed
```

### 第一次实测暴露的四件事

1. **半初始化**：本机配置父目录不存在时 `addTarget` 写失败，`latch.json` 和 `AGENTS.md`
   已经落盘。已修（`writeSettings` 先 `mkdir`），并补了测试。
2. **`target` 有三个意思**：注册仓库的 id、`session` 的 target、地图的 app 名。第一次跑
   我把 `--target planning`（条目 id）传给 session，而 snapshot 比的是地图名 `latch`，
   结果 `claim.unresolved` 一直为真。这是 A 阶段该收口的命名问题。
3. **`prove` 靠 task intent 找地图**：intent 写成「在 PLAN 记 v6 方向」时匹配不到
   alias「方向」，`prove` 直接 miss。按 evidence 路径定位更可靠。
4. **地图是入场费**：没有对应的地图条目，daily 会在 `map/miss` 停住。对代码仓库来说，
   这意味着每次要碰新功能，先得写一条 location/observe。这是 dogfood 的主要摩擦点。

### 对阶段 A 的补充

- 统一 `target` 的三个含义（建议：仓库用 `repo`，会话用 `app`，地图条目只用 `id`）。
- `prove` 在 intent 未命中时回退到 `--at` 或 evidence 路径，不再直接 miss。
- `doctor` 对自己也跑一遍：清单、地图条目、hook 声明与实装是否一致。

## 7. 待定

1. **发行范围**：公开 npm / 私有 tarball / 只本机。决定 B 的验收线是「别人能装」还是「我换机能装」。
2. **C 的第一步**：MCP server 还是先加 hook provider。前者省 agent 的解析，后者让门禁不可绕过。
3. **D 的形态**：CI 守门 vs 受管启动。决定下个月的痛点押注。
