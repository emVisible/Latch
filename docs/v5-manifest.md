# Latch v5 · 一个清单文件

日期：2026-12-10
地位：已落地（v0.5.0）。不改 v1–v4 的路由语义，只重排「配置住在哪」和「命令长什么样」。

## 0. 结论

**推荐「一份清单 + 一个运行时目录 + 一份用户配置」。**

```text
<repo>/latch.json              # 入库，人写，少改
<repo>/.latch/                 # 不入库，工具写，随时可删
~/.config/latch/config.json    # 本机，登记过哪些仓库
```

现在的形态是四层配置、九个落盘位置，而且**用户配置住在工具源码里**。这不是命名问题，是
安装方式问题：`settings.json` 由 `shared/paths.ts` 定位到 `LATCH_ROOT`，也就是工具自己的
checkout。今天这台机器上它是 `npm link` 出来的软链，所以看不出毛病；一旦走真正的全局安装，
它就会落在 `node_modules/latch/settings.json`，升级即丢，安装目录通常也不可写。

旁证：根 `package.json` 没有 `version`、没有 `files`，`npm pack --dry-run` 直接失败
（`Invalid package, must have name and version`）。也就是说这个仓库现在只有「clone + link」
一种安装形态，还没有可发布包该有的清单字段。

## 1. 现状盘点

`latch init` 之后，目标仓库里有四个东西在描述「这个仓库该怎么被管」：

| 位置 | 谁写 | 入库 | 内容 |
| --- | --- | --- | --- |
| `latch.policy.json` | 人（init 生成一次） | 是 | `changeDiscipline.enabled` / `moduleConstCase` |
| `.latch/map.json` | `latch map add` | 否（懒排除） | 功能地图条目 |
| `.latch/*` 其余 | 运行时 | 否 | task / session / lease / timeline / last-route / hook-session / sightings / map-candidates / map-resolution |
| `settings.json`（在工具仓库里） | `latch init` | 否 | 本机登记的目标仓库与 current |

另外 `library/maps/<app>/map.json` 是内置样例，`readMapForRepo` 在本地没有时才回退到它。
所以「地图」有四个可能的位置。

再把 `latch hooks install` 算上，一个仓库会多出：

```text
.claude/settings.json  .claude/hooks/latch-route-{prompt,tool}.sh
.cursor/hooks.json     .cursor/hooks/latch-route-{prompt,tool}.sh
.git/hooks/pre-commit
```

九处落盘、四种命名风格（`latch.*` / `.latch/` / `settings.json` / `library/`）。

实测补充：`latch init` 本身**不写** `.git/info/exclude`，排除是在第一次 route 运行时由
`shared/journal.ts` 加的。所以在 init 与第一次 daily 之间，`.latch/` 会被当成未跟踪文件，
而 init 的输出正好在说「先提交刚写入的文件」。两句话互相打架。

命令面：28 个命令、30 个 flag，只有 8 处支持 `--json`，没有 `--version`，没有单命令
`--help`。`latch daily` 与 `latch route daily`、`latch map "x"` 与 `latch map desk --query x`
是同义两套写法。

## 2. 参照

CLI Guidelines（clig.dev）给的分层是按**变化频率与共享范围**切，不是按功能切：

- 每次调用都可能变 → flag；
- 每台机器不同、每个用户不同 → 用户级配置（XDG，`~/.config`）；
- 在一个项目里对所有用户稳定 → 入库的命令专用文件。

优先级：flag > 环境变量 > 项目配置 > 用户配置 > 系统配置。

npm 的对应物是 `package.json`（入库）+ `node_modules`（本地）+ `~/.npmrc`（本机）；
git 是仓库里的 `.git/`（本地）+ `.gitconfig`（本机），且 `git config --local/--global` 明确分家。
共同点：**一份入库清单负责「声明」，一个隐藏目录负责「状态」，一份用户配置负责「这台机器」。**

Latch 现在的形状把「本机」塞进了「产品安装目录」，是唯一明显偏离这条线的地方。

## 3. 三个方案

### A. 保持多文件，只统一命名与帮助

`latch.policy.json` → `latch.json`，补 `--help` / `--version` / `--json`，`settings.json` 不动。

- 利：零迁移，一周能做完。
- 弊：`settings.json` 仍住在源码里，全局安装即坏；`.latch/` 仍混着「项目配置」和「运行时」；
  回答「这个仓库告诉 Latch 什么」仍要看两个文件。
- 适合：只关心命令手感，不关心安装形态。

### B. 清单 + 运行时 + 用户配置（推荐）

`latch.json` 承载**声明**，`.latch/` 只承载**状态**，`~/.config/latch/config.json` 承载**本机**。

- 利：一处声明；安装方式无关；升级不丢配置；和 npm/git 的心智完全对齐；
  `latch sync` 可以做成「读清单 → 对齐磁盘」，把「装 hook」从动作变成声明。
- 弊：schema 迁移；Web/API/测试要跟着读新文件；迁移期两套格式并存。
- 风险：中等，可控（见第 7 节：哈希不受影响）。

### C. 全部塞进一个文件（连 timeline 一起）

- 利：真的是一个文件。
- 弊：`timeline.jsonl` 是追加式哈希链，JSON 数组无法安全追加；每次运行时写入都会弄脏
  入库文件，制造合并冲突；`changes.present` 会把工具自己的写入算成用户改动。
- 结论：不做。

| | A | B | C |
| --- | --- | --- | --- |
| 迁移成本 | 低 | 中 | 高 |
| 全局安装可用 | 否 | 是 | 是 |
| 一处声明 | 否 | 是 | 是 |
| 运行时安全 | 是 | 是 | 否 |
| 与 npm/git 对齐 | 部分 | 强 | 过强 |

## 4. 清单的形状

```json
{
  "$schema": "https://latch.dev/schema/v1.json",
  "version": 1,
  "discipline": {
    "enabled": true,
    "moduleConstCase": "screaming-snake"
  },
  "hooks": {
    "claude": true,
    "cursor": true,
    "git": false
  },
  "skills": {
    "dir": ".agents/skills"
  }
}
```

字段取舍的三条判据：

1. **能被工具写的一律不进清单。** 地图、任务、会话、时间线都在 `.latch/`。
2. **能在一台机器上不同的不进清单。** 登记了哪些仓库、current 指向谁，属于
   `~/.config/latch/config.json`。
3. **改了要触发纪律检查的才进清单。** `discipline` 改一次就该被审一次，这正是入库的意义。

`hooks` 从「动作」变成「声明」：`latch sync` 读它，缺什么补什么，多的（清单里没有但磁盘上
有、且带 Latch 标记）删掉。CLI Guidelines 明确要求「自动修改别人的配置文件时要告知并提供
同意」，清单就是那份同意书，`latch sync` 打印它动了哪几行。

`skills.dir` 现在由 `addTarget` 猜（git 仓库用 `.agents/skills`，否则 `skills`），猜的结果
只能从 `settings.json` 里看到。放进清单后，「技能装在哪」成为仓库自己的一部分。

地图保留在 `.latch/map.json`，理由见第 5 节。

## 5. 一条硬约束：入库文件不能被工具写

`library/atoms/index.mjs` 的 `changes.present` 只忽略 `.latch/` 开头的路径：

```js
const paths = (snapshot.changedPaths ?? []).filter(
  (p) => p && !p.startsWith(".latch/"),
);
```

也就是说，**任何入库文件的修改都会变成 daily 要审的改动**。这既是对的方向（改了代码就该
被审），也是一条设计红线：**如果 `latch map add` 写的是入库文件，它每次都在制造需要纪律
检查的改动，而纪律检查又可能要求人先去改地图——自指循环。**

所以地图留在被忽略的 `.latch/`，清单只放低频、人工、需要留痕的声明。这也解释了为什么
`latch.policy.json` 今天确实会被算进 `changes.present`：它是入库的，改它本来就该被审。

推论：**`latch sync` 必须只写被忽略的路径，或者写之前要求确认**。它写 `.claude/`、`.cursor/`、
`.git/hooks/` 都会弄脏 worktree。这不该偷偷干。建议 `sync` 默认打印将改动的文件列表，
`--write` 才落盘，并把这三类路径记进 `.git/info/exclude` 之外的地方说明清楚（它们本来就
通常被各工具自己忽略，但不总是）。

## 6. 命令面

保留 28 个命令的语义，收敛成三组，补四条通用约定：

```text
声明与对齐
  latch init                 建 latch.json / .latch/ / AGENTS.md，登记本机配置
  latch sync [--write]       按清单对齐 hook 与技能目录（取代 hooks install）
  latch status               只读：清单、路由、下一步（一条命令回答「现在什么状态」）
  latch migrate [--write]    旧 policy → latch.json

判断
  latch next | daily | run [route] | check <route> | explain <route>
  latch decide … | timeline | what-if | projected

外部世界
  latch listen | doctor | add <path> --id | use [path]
```

通用约定（现在缺的）：

1. `latch --version`（现在没有），版本取自 `package.json`。
2. `latch <cmd> --help`，每个命令自己的用法，不再只有 `help all` 一张长表。
3. 每个只读命令都支持 `--json`（现在 28 个里只有 8 处）。
4. `--dry-run` 覆盖所有会写盘的动作：`sync`、`migrate`、`hooks`、`decide`。

命名保持 git 风格：名词 + 动词用于有多个实体的（`target add`、`decide choose`），
扁平动词用于每天要敲的（`init`、`next`、`run`、`status`、`doctor`）。不再新增同义两套写法；
`latch daily` 保留为 `latch run daily` 的别名，不删。

## 7. 深度：哪些不能动

1. **`snapshotHash` 不含文件路径。** 它哈希的是 `canonicalPolicy(policy)` 对象
   （`shared/snapshot.ts:91`），所以 `latch.policy.json` → `latch.json` 的搬迁**不改变任何
   已有快照哈希**，历史回执仍然可校验。这是 B 方案成本可控的关键。
   前提是 canonical 之后的对象逐字段相同，迁移必须验证这一点。
2. **时间线只追加。** `timeline.jsonl` + `prevHash` 链，任何「整理进 JSON 数组」的念头都会
   毁掉可验证性。清单永远不碰它。
3. **原子语义不变。** `policy.active` 读的是「策略是否启用」，换文件名可以，改含义不行。
   迁移后必须跑 `latch check` 全绿、`latch doctor` 无阻塞。
4. **`.latch/` 前缀是契约。** 它被原子硬编码忽略。新增任何本地状态都必须落在这个前缀下，
   否则会开始污染 `changes.present`。
5. **注册表永远不是事实源。** 这是 `listen` 那一层的教训，同样适用于 `config.json`：
   它记录「我登记过谁」，不记录「谁还活着」。doctor 负责对账。

## 8. 广度：要动的面

| 面 | 具体 | 规模 |
| --- | --- | --- |
| 路径 | `shared/paths.ts` 的 `SETTINGS_PATH` → 用户配置解析（env > XDG > 旧位置） | 1 文件 |
| schema | `validatePolicy` 增加 `discipline` 键；保留旧键读取 | 1 文件 |
| 读写 | `snapshot.readPolicy` 双读；`init` 写新格式 | 3 文件 |
| 原子 | 无改动（只换来源） | 0 |
| CLI | `init/sync/status/migrate/--version/--help/--json` | `cli/run.ts` 28 命令外壳 |
| Server/Web | `repos` 读新配置位置；`policy` 展示改字段名 | 3 文件 |
| 文档 | README 第一次使用、PLAN、本文件 | 4 文件 |
| 测试 | `latch.policy.json` 出现在 5 个测试文件里（全仓 37 处引用），需加迁移与双读用例 | ~10 |

排序建议：路径 → schema 双读 → init 写新格式 → migrate → sync → status → 文档。
每一步都可独立回滚，前四步做完系统已经能跑，`sync/status` 是手感优化。

## 9. 明确不做

- **不做 `latch.json` 里的 `scripts`。** npm 那套是任务运行器，Latch 的路由已经是任务系统，
  两套并存会让人不知道哪套在管。
- **不做多清单合并（monorepo 继承）。** 没有真实需求之前，父目录继承只会制造「配置从哪来」。
- **不做配置改动的热加载。** 每次命令读一遍就够，文件很小。
- **不把 hook 的生成脚本放进清单。** 清单声明「要 claude hook」，脚本内容属于产品版本，
  否则升级 Latch 时旧脚本会一直生效。

## 10. 已定

1. 清单名：**`latch.json`**。
2. 本机配置：**`~/.config/latch/config.json`**（`LATCH_CONFIG` 可覆盖，`LATCH_SETTINGS` 供测试）。
3. **严格**：没有 `latch.json` 时命令退出 2 并提示 `latch init`；仍是 `latch.policy.json` 的
   仓库退出 2 并提示 `latch migrate --write`。不再有「缺失即跳过纪律」的默认值。

## 11. 落地情况（v0.5.0）

| 项 | 状态 | 位置 |
| --- | --- | --- |
| 清单读写与校验 | 完成 | `shared/config.ts`、`shared/schema.ts` |
| 严格门禁 | 完成 | `cli/run.ts` 的 `requireConfig` / `resolveRepo` |
| `latch migrate` | 完成，默认预演 | `cli/run.ts` |
| `latch sync` | 完成，声明式，默认预演 | `shared/sync.ts`、`shared/hooks.ts` |
| `latch status` | 完成，支持 `--json` | `cli/run.ts` |
| `latch --version` | 完成（`package.json` 补了 version） | `cli/run.ts` |
| hook 双向 | 完成：`hooks install` 写清单再同步；新增 `hooks remove` | `shared/hooks.ts` |
| 本机配置迁移 | 完成：新路径优先，旧 `settings.json` 只读回退 | `shared/settings.ts` |
| `.latch/` 排除 | 完成：`init` 当场写入，不再等到第一次 route | `shared/init.ts` |
| 迁移哈希不变 | 有测试锁住（`tests/config.test.ts`） | — |

未做：单命令 `--help`、只读命令统一 `--json` 的剩余项、`skills.dir` 的自动挂载。
这些不阻塞清单落地，按需再补。
