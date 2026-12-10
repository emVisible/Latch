# Latch v4 · 分支时间线

日期：2026-12-07
地位：在 v3 之上增加「决定 → 选项 → 投影 → 采纳 → 现实」的时间线。不替换 v3 的三件，
只把「门禁」放进一个用户能感知的结局结构里。

## 0. 一句话

**一个分支不是一次执行，而是一次赋值查询。**

Latch 已经有「有限布尔原子空间 + 编译期穷举过的决策表」。在这个结构里，
`(snapshotHash, atomsHash, routeHash, assignment)` 四个值唯一确定一条结局。
所以分叉是 O(1) 查表，不是重跑 agent、不是建 worktree、不是复制 VM。

这是 LangGraph（重跑，官方承认 replay 不可复现）、Temporal（新 run + 51,200 事件硬墙）、
Cursor / Claude Code（只覆盖自己编辑工具碰过的文件）、Devin / Replit（复制 VM）
都在为一件事付执行成本，而 Latch 不必付的原因。

## 1. 三种产物，三种类型

| 类型 | 谁产生 | 有判定权 | 存哪 |
| --- | --- | --- | --- |
| `Run` | runner 实际执行 | **是** | `timeline.jsonl`，`kind:"run"` |
| `Projection` | 编译表按假设重算 | 否 | 不存。读时从四元组重算 |
| `Speculation` | 人或模型写的叙述 | 否 | `timeline.jsonl`，`kind:"speculation"` |

关键规则：**只有 adopt 能产生新线，但 adopt 本身不产生判定。**
判定永远来自一次真实的 `run`。永远不能把一条投影追溯性地「祝福」成判定。

这条规则不是文案，是类型：`Projection` 没有 `exitCode` 字段，
`recordRun` 是唯一写 `exitCode` 的函数。

## 2. 「如果当初选了另一条」

有两种形式，共同点是都不用模型猜：

### 2.1 单点反事实（编译表的副产品）

`latch what-if <route>` 翻转一个路由原子，重放决策表，列出最近的替代结局。

这是「你被拦住了，改哪一条就能过」——原本只能靠人想，现在是确定的。
Distance 1 起步；`--k 2` 是显式开关，因为可读性在这个场景比覆盖更重要。

### 2.2 选项投影（决定的后果）

一个决策有 N 个选项。每个选项声明它改变了什么，Latch 在这些假设上**如实重算原子**：

```json
{
  "id": "sqlite",
  "label": "迁到 SQLite",
  "assumption": {
    "changedPaths": ["src/store.ts"],
    "added": ["+import { Database } from \"bun:sqlite\";"],
    "pins": { "policy.active": true }
  }
}
```

证据等级是可见的，不能混着展示：

| evidence | 含义 |
| --- | --- |
| `recomputed` | 有假设 diff，原子在假设快照上真实重算 |
| `pins-only` | 只有原子 pin，没有 patch。精确但覆盖不了「用 SQLite 还是 JSON」这类决策 |
| `empty` | 没有假设，投影即当前事实的投影 |

为什么必须分层：现有原子全是扫 diff 行的
（`diff.useEffect`、`diff.tabKeepalive`、`diff.moduleConstEarly`、`paths.charts`）。
「用 SQLite 还是 JSON」映射不到任何原子 pin 上，只有「假设这次 diff 里没有新增 useEffect」吃得下 pin。
所以投影的基底必须能接受**假设 diff**，否则这个功能只能装下极窄的一类决策。

## 3. 数据模型

```text
<repo>/.latch/
  last-route.json      # 不变。当前活动头的运行时游标
  timeline.jsonl       # 新增。追加式，一行一节点
  timeline-head.json   # 新增。{ head, active }
```

`timeline.jsonl` 里两个结构共用一份文件，区别很重要：

- `prevHash` / `hash` 链住**写入顺序**。这是日志完整性：链断了就是事后被人改过。
- `parent` 指向**同一条线**的上一个节点。这是树。所以分叉从不重写、从不删除。
- `branch` 指向开启这条线的 `choose` 节点；主线为 `null`。

五种节点：

| kind | 作用 | 判定权 |
| --- | --- | --- |
| `decision` | 标题、问题、路由、≥2 个选项（每个带 assumption） | 无 |
| `choose` | 采纳一个选项，开一条新线 | 无（只是开线） |
| `run` | 真实执行的一次结果 | **有** |
| `speculation` | 模型或人写的设想，带 source | 无 |
| `reconcile` | 预测与现实不一致时的显式记录 | 无 |

`choose` 只能发生一次：重复采纳被拒绝，而不是静默重挂。
撤销不在数据模型里——时间线是追加式的，要改就记录一条新决定。

## 4. 两个读模型

### 4.1 分支视图（`buildBranchView`）

给时间线页面用。它做两件事，而且只做两件事：

1. 把每条线上存下的 assumption 重新投影（**不存视图，存推导**）
2. 把 runner 产生的判定挂到每条线的结局上

结局卡因此有两段，且是**两个结构**而不是一个加标签：

```text
┌──────────────────────────────┐
│ [PASS]  Observed   passed:done│   ← 实线，判定来自真实 run
├┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┤
┆ SPECULATIVE PROJECTION        ┆   ← 虚线内嵌面板
┆ 曾预测 blocked:absent         ┆
└┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┘
```

为什么是两个结构：虚线 + 文字标签 + 内嵌面板三重冗余，让「事实 / 假设」
在灰度、色盲、截图转发三种情况下都不失效。调研里 confirm：
cone of uncertainty 被误读成危险边界、模糊/模糊度信号太弱，都是同一类失败。

### 4.2 结局签名

一条线的结局签名是**整张可达结局集合**，不是第一个叶：

```text
blocked:absent | awaiting-slot:slot-pending | passed:done
```

原因：两个选项可能共享第一个终止点，却导向不同的世界。
只比第一个叶会把「有分叉」变成假象。

同理，如果一个决定的全部选项投影到同一签名，视图会报警
`选项在当前事实下不可区分`——而不是渲染成看起来不同的两条线。

### 4.3 默认拒绝渲染不唯一的表

`policy: "unique"` 的路由如果存在重叠（同一赋值命中两条 link），
时间线会把它作为警告顶出来。排序会把歧义藏起来，而游戏化 UI 放大了这一点：
玩家默认分支互斥。

## 5. 命令

```bash
latch decide new                                   # 写一份决定文件模板
latch decide --cwd <repo> --file decision.json      # 记录决定
latch decide choose <decision> <option> --cwd <repo>  # 采纳，开一条线
latch decide adopt <choose-id>|--main --cwd <repo>    # 切换读哪条线
latch decide speculate <decision> <option> --text <t> # 记录设想
latch decide reconcile <decision> <option> \
  --predicted <sig> --realized <sig> --cwd <repo>     # 记录分歧

latch timeline --cwd <repo> [--json] [--project]
latch timeline --cwd <repo> --verify                 # 校验哈希链

latch projected <route> --cwd <repo> [--pin <atom>=true] [--slot <id>=pass]
latch what-if <route> --cwd <repo> [--k 1|2]
```

`--print` / `projected` / `what-if` 都不占租约、不写回执、不执行域。

## 6. Web

默认落在 `/timeline`。布局是调研后的结论，不是审美：

- **Spine & Lanes**：左侧固定竖直轨道，一个节点一行，节点是**宽的文本卡**，
  不是二维空间里的盒子。自由画布（Twine）在规模化后退化成「群岛 + 意大利面」，
  这是有实据的失败模式。
- **分支是直角侧栏**，不是贝塞尔曲线。曲线读起来像装饰，且更难追踪。
- **门禁是横穿轨道的判定带**（地铁换乘站），不是节点。它天然把线切成阶段。
- **结局是双段卡**：上半 `Observed`，下半虚线 `SPECULATIVE PROJECTION`。
- **结论用形状 + 文字 + 颜色三重编码**（✓ / ■ / ? / ! + PASS / BLOCKED / NEEDS SLOT）。
  只靠颜色的判定对色盲失效。

Web 只有两个写入：记录决定、采纳选项。**它不能产生判定，也不能改判定。**
这条由 `tests/timeline-page.test.ts` 用源码断言守住。

## 7. 明确不做

都有失败先例：

- **worktree 式分支**（每个分支一个 checkout）：相对路径会坏，20 个就 GC，
  合并是两个问题叠在一起。
- **靠重跑做 replay**：LangGraph 官方承认它不可复现，副作用会重复支付。
- **staged 编辑 IDE**：Copilot Workspace 有最好的 spec→plan→implement 界面，
  十四个月就被砍了；活下来的是 plan 文件和 PR。
- **给结局加置信度分数**：那是把「不可验证」伪装成「可比较」。
- **给时间线做 undo/redo**：追加式日志的正确用法是读旧位置，不是改旧位置。

## 8. 迁移

全部是**新增**，现有行为不变：

| 文件 | 变更 | 风险 |
| --- | --- | --- |
| `shared/projection.ts` | 新增。模拟器 + 反事实 | 低 |
| `shared/timeline.ts` | 新增。JSONL、哈希链、fold、调色板 | 低 |
| `shared/decisions.ts` | 新增。五种节点的唯一写入口 | 低 |
| `shared/branchView.ts` | 新增。读模型 | 低 |
| `shared/snapshot.ts` | 加 `projectSnapshot`（纯函数） | 低 |
| `shared/linkmap.ts` | `parseConstraint` / `feasibleAssignment` 导出（原为私有） | 低 |
| `shared/schema.ts` | 加 `validateDecision` / `validateDecisionOptions` | 低 |
| `shared/routeRunner.ts` | 运行结束后追加一条 `run` 节点；`branch` 选项 | **中**：写失败只记日志，不影响退出码 |
| `server/index.ts` | 时间线 API + 仓库白名单 | 中：只读已登记的 target |
| `web/` | 新页面、路由、样式 | 低 |
| `cli/run.ts` | `decide` / `timeline` / `what-if` / `projected` | 低 |

`journal.ts` **没有被改**。这是有意的：`last-route.json` 仍是「当前活动头」，
时间线是它旁边的追加式历史。这样 lease、单写者、单 session、card 门禁
全部保持原语义，不会把这次升级变成重写运行时。

## 9. 已知边界

- `run` 节点写入失败只记日志。理由：时间线是观察，不应该让一次成功的
  路由因为日志写失败而变成失败。代价是时间线可能缺一条。
- 投影在有 `constraints` 排除的组合上做穷举；每阶段未知原子 ≤ 8 个，
  超过则截断并标 `truncated`。不静默切换成采样。
- `signatureOf` 用整张可达集合，因此长签名在 UI 里会被截断显示，
  完整值在 `--json` 里。
- 现有的 `what-if` 只翻 `routingAtoms` 里的原子。类型化原子（enum / number）
  不在这一版范围内。
